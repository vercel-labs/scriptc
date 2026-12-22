/* node:querystring (scr_runtime.h has the API contract): Node v24's
 * legacy query-string codec — NOT URLSearchParams (the escaping and '+'
 * rules differ; that surface lives in scr_url_params.c). LINK-GATED:
 * compiled into the binary only when the IR uses the qs surface
 * (moduleUsesQs — the scr_url_params gating precedent), so qs-free
 * programs pay zero bytes. querystring.escape never reaches this unit at
 * all: Node's qsEscape encodes exactly the component unreserved set, so
 * the frontend lowers it to the always-linked scr_qs_escape.
 *
 * Everything here is a quirk-faithful port of lib/querystring.js (Node is
 * the oracle): parse's interleaved sep/eq scan with its naive
 * partial-match resets and the encodeCheck fast path, unescapeBuffer's
 * UTF-16-code-unit byte truncation, and stringify's encodeStringified
 * value rules. parse's scan runs byte-wise over the runtime's UTF-8
 * storage while both sequences are ASCII — there the machine only assigns
 * meaning to ASCII ('%', '+', hex, and the sequences positionally), and an
 * ASCII sequence cannot begin inside a multibyte character — and over
 * UTF-16 code units otherwise: two characters may share their UTF-8 lead
 * byte ('é' C3 A9 and 'è' C3 A8) while staying distinct code units to
 * Node's scan. Both decoders are length-bounded — a string may come from
 * outside the process (a POSIX environment variable is raw OS bytes) and
 * end inside a sequence, which becomes U+FFFD — and the wide scan decodes
 * the query string only as far as it scans. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ── a tiny growable byte buffer (scr_url_params.c's, redeclared) ────── */

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} QsBuf;

static void qb_init(QsBuf *b) {
  b->cap = 64;
  b->len = 0;
  b->data = malloc(b->cap);
  if (!b->data) {
    fputs("scriptc: out of memory\n", stderr);
    abort();
  }
}

static void qb_append(QsBuf *b, const char *bytes, size_t n) {
  if (b->len + n > b->cap) {
    while (b->len + n > b->cap) b->cap *= 2;
    char *grown = realloc(b->data, b->cap);
    if (!grown) {
      fputs("scriptc: out of memory\n", stderr);
      abort();
    }
    b->data = grown;
  }
  memcpy(b->data + b->len, bytes, n);
  b->len += n;
}

static void qb_append_str(QsBuf *b, const ScrStr *s) {
  qb_append(b, s->data, s->len);
}

static ScrStr *qb_take(QsBuf *b) {
  ScrStr *s = scr_str_new(b->data, b->len);
  free(b->data);
  return s;
}

/* ── shared scan helpers ─────────────────────────────────────────────── */

static int qs_unhex(unsigned c) {
  if (c >= '0' && c <= '9') return (int)(c - '0');
  if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
  if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
  return -1;
}

/* One code point from the at most `len` bytes at p, with its byte length in
 * *adv (always 1..len). The runtime's storage is canonical WTF-8, so a lone
 * surrogate decodes to itself when `surrogates` is set. A string that came
 * from outside the process is not guaranteed to hold that — a POSIX
 * environment variable is raw OS bytes (scr_env_get) — so a malformed or
 * truncated sequence yields U+FFFD and consumes its maximal subpart, and no
 * read ever goes past the supplied length. */
static inline uint32_t qs_utf8_next(const unsigned char *p, size_t len, bool surrogates,
                             size_t *adv) {
  unsigned char b0 = p[0];
  if (b0 < 0x80) {
    *adv = 1;
    return b0;
  }
  int need;
  unsigned lo = 0x80, hi = 0xBF;
  if (b0 >= 0xC2 && b0 <= 0xDF) {
    need = 1;
  } else if (b0 == 0xE0) {
    need = 2;
    lo = 0xA0; /* no overlong */
  } else if (b0 == 0xED && !surrogates) {
    need = 2;
    hi = 0x9F; /* UTF-8: a surrogate is not text */
  } else if (b0 >= 0xE1 && b0 <= 0xEF) {
    need = 2;
  } else if (b0 == 0xF0) {
    need = 3;
    lo = 0x90; /* no overlong */
  } else if (b0 == 0xF4) {
    need = 3;
    hi = 0x8F; /* nothing above U+10FFFF */
  } else if (b0 >= 0xF1 && b0 <= 0xF3) {
    need = 3;
  } else { /* a continuation byte, an overlong lead, or 0xF5..0xFF */
    *adv = 1;
    return 0xFFFD;
  }
  uint32_t cp = b0 & (uint32_t)(0xFFu >> (need + 2));
  size_t j = 1;
  for (int k = 0; k < need; k++, j++) {
    if (j >= len) { /* truncated: the consumed prefix is one maximal subpart */
      *adv = j;
      return 0xFFFD;
    }
    unsigned c = p[j];
    unsigned clo = (k == 0) ? lo : 0x80, chi = (k == 0) ? hi : 0xBF;
    if (c < clo || c > chi) { /* rescan at the offending byte */
      *adv = j;
      return 0xFFFD;
    }
    cp = (cp << 6) | (c & 0x3Fu);
  }
  *adv = j;
  return cp;
}

static void qs_utf8_encode(QsBuf *b, uint32_t cp) {
  char tmp[4];
  if (cp < 0x80) {
    tmp[0] = (char)cp;
    qb_append(b, tmp, 1);
  } else if (cp < 0x800) {
    tmp[0] = (char)(0xC0 | (cp >> 6));
    tmp[1] = (char)(0x80 | (cp & 0x3F));
    qb_append(b, tmp, 2);
  } else if (cp < 0x10000) {
    tmp[0] = (char)(0xE0 | (cp >> 12));
    tmp[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[2] = (char)(0x80 | (cp & 0x3F));
    qb_append(b, tmp, 3);
  } else {
    tmp[0] = (char)(0xF0 | (cp >> 18));
    tmp[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
    tmp[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[3] = (char)(0x80 | (cp & 0x3F));
    qb_append(b, tmp, 4);
  }
}

/* ── unescape (Node's qsUnescape) ────────────────────────────────────── */

/* A string's UTF-16 code units (astral chars split into surrogate pairs)
 * — unescapeBuffer's scan is defined over these, byte-truncation quirk
 * included, and the wide parse uses them for the short sequences and for
 * as much of the query string as it scans. Caller frees. */
static uint16_t *qs_utf16_units(const char *data, size_t len, size_t *out_n) {
  /* One unit per byte is a safe cap (ASCII 1:1; anything else shrinks,
   * a replacement consumes at least one byte as well). */
  uint16_t *units = malloc(sizeof(uint16_t) * (len ? len : 1));
  if (!units) {
    fputs("scriptc: out of memory\n", stderr);
    abort();
  }
  size_t n = 0, i = 0;
  while (i < len) {
    size_t adv;
    uint32_t cp = qs_utf8_next((const unsigned char *)data + i, len - i, true, &adv);
    i += adv;
    if (cp >= 0x10000) {
      cp -= 0x10000;
      units[n++] = (uint16_t)(0xD800 + (cp >> 10));
      units[n++] = (uint16_t)(0xDC00 + (cp & 0x3FF));
    } else {
      units[n++] = (uint16_t)cp;
    }
  }
  *out_n = n;
  return units;
}

/* ── the wide scan's query-string units, decoded on demand ───────────── */

/* The wide parse compares the query string's UTF-16 code units, but it
 * stops at the pair budget, so decoding the whole string up front would
 * cost up to twice its byte length even when the first pair ends the scan.
 * This reads the units a chunk at a time, as the scan reaches them, into a
 * sliding window: a refill first drops the units before the earliest one
 * the scan can still slice, so a scan holds only the pending key or value
 * span plus one chunk, however many pairs it has already finished. */
#define QS_UNIT_CHUNK 256

#ifdef SCR_QS_TEST
/* Units the wide scan decoded from the query string, and the largest unit
 * window it allocated, for the bounded-decode and bounded-window tests
 * (never compiled into a normal build). */
size_t scr_qs_test_units_decoded;
size_t scr_qs_test_units_peak_cap;
#endif

typedef struct {
  const unsigned char *bytes;
  size_t len; /* bytes */
  size_t pos; /* next byte to decode */
  uint16_t *units; /* units[k] is the unit at index base + k */
  size_t base; /* index of the first retained unit */
  size_t have; /* index one past the last decoded unit */
  size_t cap;  /* window capacity, in units */
} QsUnitSrc;

/* The unit at index `index`, which the window holds. */
static inline uint16_t qs_unit_at(const QsUnitSrc *s, size_t index) {
  return s->units[index - s->base];
}

/* Makes unit `index` available; false when the string ends before it.
 * Units before `keep` are no longer read and may be dropped. */
static bool qs_unit_src_ensure(QsUnitSrc *s, size_t index, size_t keep) {
  while (s->have <= index && s->pos < s->len) {
    /* Room for a whole chunk, plus the pair that may straddle its end. */
    if (s->cap - (s->have - s->base) < QS_UNIT_CHUNK + 2) {
      if (keep > s->base) { /* slide: drop what the scan is past */
        size_t drop = (keep < s->have ? keep : s->have) - s->base;
        memmove(s->units, s->units + drop, sizeof(uint16_t) * (s->have - s->base - drop));
        s->base += drop;
      }
      size_t used = s->have - s->base;
      if (s->cap - used < QS_UNIT_CHUNK + 2) {
        size_t cap = s->cap ? s->cap * 2 : QS_UNIT_CHUNK * 2;
        if (cap < used + QS_UNIT_CHUNK + 2) cap = used + QS_UNIT_CHUNK + 2;
        uint16_t *grown = realloc(s->units, sizeof(uint16_t) * cap);
        if (!grown) {
          fputs("scriptc: out of memory\n", stderr);
          abort();
        }
        s->units = grown;
        s->cap = cap;
#ifdef SCR_QS_TEST
        if (cap > scr_qs_test_units_peak_cap) scr_qs_test_units_peak_cap = cap;
#endif
      }
    }
    size_t stop = s->have + QS_UNIT_CHUNK;
    const unsigned char *bytes = s->bytes;
    uint16_t *units = s->units; /* unit `have` goes to units[have - base] */
    size_t pos = s->pos, have = s->have, len = s->len, base = s->base;
    while (pos < len && have < stop) {
      size_t adv;
      uint32_t cp = qs_utf8_next(bytes + pos, len - pos, true, &adv);
      pos += adv;
      if (cp >= 0x10000) {
        cp -= 0x10000;
        units[have++ - base] = (uint16_t)(0xD800 + (cp >> 10));
        units[have++ - base] = (uint16_t)(0xDC00 + (cp & 0x3FF));
      } else {
        units[have++ - base] = (uint16_t)cp;
      }
    }
    s->pos = pos;
    s->have = have;
  }
#ifdef SCR_QS_TEST
  scr_qs_test_units_decoded = s->have;
#endif
  return index < s->have;
}

/* Appends the window's units [from, to) to the runtime's WTF-8 storage: a
 * surrogate pair joins into one 4-byte sequence, a lone unit keeps its
 * three bytes (a separator ending between the halves of a pair splits it,
 * and Node's slice does the same). */
static void qs_units_append(QsBuf *b, const QsUnitSrc *s, size_t from, size_t to) {
  size_t i = from;
  while (i < to) {
    uint32_t cp = qs_unit_at(s, i);
    if (cp >= 0xD800 && cp < 0xDC00 && i + 1 < to) {
      uint32_t lo = qs_unit_at(s, i + 1);
      if (lo >= 0xDC00 && lo < 0xE000) {
        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
        i++;
      }
    }
    i++;
    char encoded[4];
    size_t k = scr_wtf8_put(encoded, cp);
    qb_append(b, encoded, k);
  }
}

/* Appends the source slice [from, to): its UTF-8 bytes, or (src non-NULL)
 * its code units re-encoded to the runtime's WTF-8 storage. */
static void qs_slice_append(QsBuf *b, const char *bytes, const QsUnitSrc *src,
                            size_t from, size_t to) {
  if (to <= from) return;
  if (src) qs_units_append(b, src, from, to);
  else qb_append(b, bytes + from, to - from);
}

/* WHATWG UTF-8 decode with replacement (maximal subpart) — the semantics
 * of Buffer.prototype.toString('utf8') the fallback path ends with. A lone
 * surrogate is not UTF-8, so it is one more thing that decodes to U+FFFD. */
static ScrStr *qs_utf8_replace_decode(const unsigned char *p, size_t n) {
  QsBuf out;
  qb_init(&out);
  size_t i = 0;
  while (i < n) {
    size_t adv;
    uint32_t cp = qs_utf8_next(p + i, n - i, false, &adv);
    i += adv;
    qs_utf8_encode(&out, cp);
  }
  return qb_take(&out);
}

/* Node's unescapeBuffer(s, decodeSpaces) over the UTF-16 units: the byte
 * buffer and its length. Caller frees *out. */
static unsigned char *qs_unescape_bytes(const ScrStr *s, bool decode_spaces, size_t *out_len) {
  size_t n;
  uint16_t *units = qs_utf16_units(s->data, s->len, &n);
  unsigned char *out = malloc(n ? n : 1);
  if (!out) {
    fputs("scriptc: out of memory\n", stderr);
    abort();
  }
  size_t w = 0, index = 0;
  /* maxLength = s.length - 2 as a signed comparison (n < 2 must refuse
   * every escape, matching Node's `index < maxLength` on negatives). */
  while (index < n) {
    unsigned cur = units[index];
    if (cur == '%' && n >= 3 && index < n - 2) {
      unsigned c1 = units[index + 1];
      int hexHigh = (c1 < 256) ? qs_unhex(c1) : -1;
      if (hexHigh < 0) {
        out[w++] = '%';
        index++;
        continue;
      }
      unsigned c2 = units[index + 2];
      int hexLow = (c2 < 256) ? qs_unhex(c2) : -1;
      if (hexLow < 0) {
        out[w++] = '%';
        index++; /* Node: ++index then index-- — net one step */
        continue;
      }
      cur = (unsigned)(hexHigh * 16 + hexLow);
      index += 2;
    } else if (decode_spaces && cur == '+') {
      cur = ' ';
    }
    out[w++] = (unsigned char)(cur & 0xFF); /* Buffer write truncates */
    index++;
  }
  free(units);
  *out_len = w;
  return out;
}

/* unescapeBuffer(s).toString(): the replacement decode of the bytes. */
static ScrStr *qs_unescape_buffer(const ScrStr *s, bool decode_spaces) {
  size_t w;
  unsigned char *out = qs_unescape_bytes(s, decode_spaces, &w);
  ScrStr *res = qs_utf8_replace_decode(out, w);
  free(out);
  return res;
}

ScrBytes *scr_qs_unescape_buffer(const ScrStr *s, bool decode_spaces) {
  size_t w;
  unsigned char *out = qs_unescape_bytes(s, decode_spaces, &w);
  ScrBytes *buf = scr_buffer_alloc((double)w);
  if (buf && w) memcpy(buf->data, out, w);
  free(out);
  return buf;
}

ScrStr *scr_qs_unescape(const ScrStr *s) {
  ScrStr *strict = scr_str_decode_uri_component_try((ScrStr *)s);
  if (strict) return strict;
  return qs_unescape_buffer(s, false);
}

/* qsUnescape(s, true), parse's fallback when a custom decoder throws. */
static ScrStr *qs_unescape_spaces(const ScrStr *s) {
  ScrStr *strict = scr_str_decode_uri_component_try((ScrStr *)s);
  if (strict) return strict;
  return qs_unescape_buffer(s, true);
}

/* ── parse ───────────────────────────────────────────────────────────── */

/* Where parse's pairs land: the typed ParsedUrlQuery dictionary's overflow
 * map (its string and string[] union tags), or a checked-dynamic
 * null-prototype object (url.parse's parsed query). */
typedef struct {
  ScrMap *map;
  uint32_t str_tag, arr_tag;
  ScrDyn *obj;
  /* A custom decodeURIComponent (a function), or NULL for the default. */
  const ScrDyn *decoder;
} QsSink;

/* decodeStr(s, decoder): the decoder's string, or qsUnescape(s, true) when
 * it throws. A decoder that answers another value has no lowering (the
 * dictionary holds strings): NULL with SC2020 pending. */
static ScrStr *qs_decode_custom(const ScrDyn *decoder, ScrStr *s) {
  ScrDyn *arg = scr_dyn_new_str(s);
  ScrDyn *result = scr_dyn_call(decoder, &arg, 1, "decodeURIComponent");
  scr_dyn_release(arg);
  if (!result) {
    scr_exc_clear();
    ScrStr *fallback = qs_unescape_spaces(s);
    scr_str_release(s);
    return fallback;
  }
  scr_str_release(s);
  if (result->kind != SCR_DYN_STR) {
    scr_dyn_release(result);
    static const char message[] =
        "querystring.parse with a decodeURIComponent that answers a value that is not a string has no lowering";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return NULL;
  }
  ScrStr *text = scr_str_retain(result->v.str);
  scr_dyn_release(result);
  return text;
}

/* addKeyVal's tail: decode-if-encoded, then group (first value = a
 * string; a repeat REPLACES it with a two-element string array; later
 * repeats push). key/value move in. False with an exception pending. */
static bool qs_add_key_val(QsSink *out, ScrStr *key, ScrStr *value,
                           bool key_encoded, bool val_encoded) {
  if (key->len > 0 && key_encoded) {
    ScrStr *dec = out->decoder ? qs_decode_custom(out->decoder, scr_str_retain(key)) : scr_qs_unescape(key);
    scr_str_release(key);
    if (!dec) {
      scr_str_release(value);
      return false;
    }
    key = dec;
  }
  if (value->len > 0 && val_encoded) {
    ScrStr *dec = out->decoder ? qs_decode_custom(out->decoder, scr_str_retain(value)) : scr_qs_unescape(value);
    scr_str_release(value);
    if (!dec) {
      scr_str_release(key);
      return false;
    }
    value = dec;
  }
  if (out->obj) {
    ScrDyn *cur = scr_dyn_obj_get(out->obj, key->data, key->len);
    ScrDyn *boxed = scr_dyn_new_str(value);
    scr_str_release(value);
    if (!cur) {
      scr_dyn_obj_set(out->obj, key->data, key->len, boxed);
    } else if (cur->kind == SCR_DYN_STR) {
      ScrDyn *rows = scr_dyn_new_arr();
      scr_dyn_arr_push(rows, scr_dyn_retain(cur));
      scr_dyn_arr_push(rows, boxed);
      scr_dyn_obj_set(out->obj, key->data, key->len, rows);
    } else {
      scr_dyn_arr_push(cur, boxed);
    }
    scr_str_release(key);
    return true;
  }
  uint32_t str_tag = out->str_tag, arr_tag = out->arr_tag;
  ScrUnion *cell = scr_map_get_str_ref(out->map, key);
  if (!cell) {
    scr_map_set_str_ref(out->map, key,
                        scr_union_new_ref(str_tag, value, &scr_str_retain_v,
                                          &scr_str_release_v, NULL));
    scr_str_release(key);
    return true;
  }
  if (cell->tag == str_tag) {
    /* obj[key] = [curValue, value] */
    ScrArr *rows = scr_arr_new(SCR_ELEM_STR, 2);
    scr_arr_push_ref(rows, scr_str_retain_v(scr_union_peek(cell)));
    scr_arr_push_ref(rows, value);
    scr_map_set_str_ref(out->map, key,
                        scr_union_new_ref(arr_tag, rows, &scr_arr_retain_v,
                                          &scr_arr_release_v, NULL));
  } else {
    scr_arr_push_ref((ScrArr *)scr_union_peek(cell), value);
  }
  scr_union_release(cell);
  scr_str_release(key);
  return true;
}

/* A sep/eq argument: a string's fixed text, or the value Node converts —
 * String(value) once for parse, `fields += sep` at each append for
 * stringify — with the default text standing in for a false value. */
typedef struct {
  const ScrStr *fixed;
  const ScrDyn *live;
  const char *dflt;
  size_t dflt_len;
} QsSep;

typedef enum { QS_TEXT_CONSTRUCTOR, QS_TEXT_CONCAT } QsTextForm;

typedef struct {
  QsSep sep;
  QsSep eq;
} QsSepPair;

static QsSepPair qs_fixed_pair(const ScrStr *sep, const ScrStr *eq) {
  return (QsSepPair){.sep = {.fixed = sep, .dflt = "&", .dflt_len = 1},
                     .eq = {.fixed = eq, .dflt = "=", .dflt_len = 1}};
}

static QsSepPair qs_live_pair(const ScrDyn *sep, const ScrDyn *eq) {
  return (QsSepPair){.sep = {.live = sep, .dflt = "&", .dflt_len = 1},
                     .eq = {.live = eq, .dflt = "=", .dflt_len = 1}};
}

/* JS `'' + value` (Node's `fields += sep`), +1, or NULL with its throw pending. */
static ScrStr *qs_concat_text(const ScrDyn *value) {
  ScrStr *empty = scr_str_empty_value();
  ScrDyn *base = scr_dyn_new_str(empty);
  scr_str_release(empty);
  ScrDyn *text = base ? scr_dyn_add(base, value) : NULL;
  scr_dyn_release(base);
  if (!text) return NULL;
  ScrStr *out = scr_str_retain(text->v.str);
  scr_dyn_release(text);
  return out;
}

/* The text one sep/eq conversion appends, *owned getting the conversion's
 * string to release. */
static bool qs_sep_text(const QsSep *s, QsTextForm form, const char **bytes, size_t *len,
                        ScrStr **owned) {
  *owned = NULL;
  if (!s->live) {
    *bytes = s->fixed ? s->fixed->data : s->dflt;
    *len = s->fixed ? s->fixed->len : s->dflt_len;
    return true;
  }
  if (!scr_dyn_truthy(s->live)) {
    *bytes = s->dflt;
    *len = s->dflt_len;
    return true;
  }
  if (s->live->kind == SCR_DYN_STR) {
    *bytes = s->live->v.str->data;
    *len = s->live->v.str->len;
    return true;
  }
  ScrStr *text = form == QS_TEXT_CONSTRUCTOR ? scr_dyn_string_constructor(s->live)
                                             : qs_concat_text(s->live);
  if (!text) return false;
  *owned = text;
  *bytes = text->data;
  *len = text->len;
  return true;
}

/* One query-string scan, instantiated once per symbol representation: with
 * `wide` false it reads UTF-8 bytes (Node's fast path), with `wide` true
 * the string's UTF-16 code units. Both call sites pass a literal and the
 * function is inlined, so each instantiation reads its symbols with no
 * branch of its own. */
static inline __attribute__((always_inline)) void qs_parse_impl(
    QsSink *out, const ScrStr *qs, const char *sep_b, size_t sep_len,
    const char *eq_b, size_t eq_len, double max_keys, bool wide) {
  /* pairs: Node's `maxKeys > 0 ? maxKeys : -1` as a double so Infinity
   * decrements forever, exactly like Node's -1 sentinel. */
  double pairs = max_keys > 0 ? max_keys : -1;

  /* The symbols the scan compares: the query string's UTF-8 bytes, or its
   * UTF-16 code units (astral characters as surrogate pairs) when a
   * sequence is not ASCII, which are the units lib/querystring.js compares.
   * The short sequences decode here; the query string decodes as the scan
   * reaches it. Caller frees everything decoded. */
  size_t n = qs->len;
  const char *src_b = qs->data;
  QsUnitSrc src = {0};
  const uint16_t *sep_u = NULL, *eq_u = NULL;
  uint16_t *sep_units = NULL, *eq_units = NULL;
  if (wide) {
    size_t sep_n = 0, eq_n = 0;
    src.bytes = (const unsigned char *)qs->data;
    src.len = qs->len;
    sep_units = qs_utf16_units(sep_b, sep_len, &sep_n);
    eq_units = qs_utf16_units(eq_b, eq_len, &eq_n);
    sep_len = sep_n;
    eq_len = eq_n;
    sep_u = sep_units;
    eq_u = eq_units;
  }

  const QsUnitSrc *src_w = wide ? &src : NULL;
  QsBuf key, value;
  qb_init(&key);
  qb_init(&value);
  size_t last_pos = 0, sep_idx = 0, eq_idx = 0;
  /* A custom decoder decodes every key and value, and '+' reads as "%20"
   * for it to decode. */
  const bool custom = out->decoder != NULL;
  const char *plus = custom ? "%20" : " ";
  const size_t plus_len = custom ? 3 : 1;
  bool key_encoded = custom, val_encoded = custom;
  int encode_check = 0;
  bool returned = false;

  for (size_t i = 0;; ++i) {
    uint32_t code;
    if (wide) {
      /* Decodes from the string only as far as the scan has reached, so a
       * scan that ends at the pair budget leaves the rest undecoded. */
      /* Every later slice starts at last_pos, and the scan reads on from i. */
      if (!qs_unit_src_ensure(&src, i, last_pos < i ? last_pos : i)) break;
      code = qs_unit_at(&src, i);
    } else {
      if (i >= n) break;
      code = (unsigned char)src_b[i];
    }

    /* Try matching the pair separator (e.g. '&'). */
    if (sep_len > 0 &&
        code == (wide ? (uint32_t)sep_u[sep_idx] : (uint32_t)(unsigned char)sep_b[sep_idx])) {
      if (++sep_idx == sep_len) {
        /* Key/value pair separator match. */
        size_t end = i - sep_idx + 1;
        if (eq_idx < eq_len) {
          /* No (entire) key/value separator seen. */
          if (last_pos < end) {
            qs_slice_append(&key, src_b, src_w, last_pos, end);
          } else if (key.len == 0) {
            /* An empty substring between separators. */
            if (--pairs == 0) { returned = true; break; }
            last_pos = i + 1;
            sep_idx = eq_idx = 0;
            continue;
          }
        } else if (last_pos < end) {
          qs_slice_append(&value, src_b, src_w, last_pos, end);
        }

        if (!qs_add_key_val(out, scr_str_new(key.data, key.len),
                            scr_str_new(value.data, value.len), key_encoded,
                            val_encoded)) {
          returned = true;
          break;
        }

        if (--pairs == 0) { returned = true; break; }
        key_encoded = val_encoded = custom;
        key.len = value.len = 0;
        encode_check = 0;
        last_pos = i + 1;
        sep_idx = eq_idx = 0;
      }
    } else {
      sep_idx = 0;
      /* Try matching the key/value separator (e.g. '=') if we haven't. */
      if (eq_idx < eq_len) {
        if (code == (wide ? (uint32_t)eq_u[eq_idx] : (uint32_t)(unsigned char)eq_b[eq_idx])) {
          if (++eq_idx == eq_len) {
            /* Key/value separator match. */
            size_t end = i - eq_idx + 1;
            if (last_pos < end) qs_slice_append(&key, src_b, src_w, last_pos, end);
            encode_check = 0;
            last_pos = i + 1;
          }
          continue;
        }
        eq_idx = 0;
        if (!key_encoded) {
          /* Match a valid encoded byte once, to minimize decode calls. */
          if (code == '%') {
            encode_check = 1;
            continue;
          } else if (encode_check > 0) {
            if (qs_unhex(code) >= 0) {
              if (++encode_check == 3) key_encoded = true;
              continue;
            } else {
              encode_check = 0;
            }
          }
        }
        if (code == '+') {
          if (last_pos < i) qs_slice_append(&key, src_b, src_w, last_pos, i);
          qb_append(&key, plus, plus_len);
          last_pos = i + 1;
          continue;
        }
        /* Key characters must not feed the value's encode check: keyEncoded
         * and valEncoded are separate, but they share encode_check, and
         * Node skips the value branch for every key character. */
        continue;
      }
      if (code == '+') {
        if (last_pos < i) qs_slice_append(&value, src_b, src_w, last_pos, i);
        qb_append(&value, plus, plus_len);
        last_pos = i + 1;
      } else if (!val_encoded) {
        if (code == '%') {
          encode_check = 1;
        } else if (encode_check > 0) {
          if (qs_unhex(code) >= 0) {
            if (++encode_check == 3) val_encoded = true;
          } else {
            encode_check = 0;
          }
        }
      }
    }
  }

  /* A scan that ran to the end decoded the whole string. */
  if (wide) n = src.have;

  if (!returned) {
    /* Leftover key or value data. */
    bool ended_empty = false;
    if (last_pos < n) {
      if (eq_idx < eq_len) qs_slice_append(&key, src_b, src_w, last_pos, n);
      else if (sep_idx < sep_len) qs_slice_append(&value, src_b, src_w, last_pos, n);
    } else if (eq_idx == 0 && key.len == 0) {
      ended_empty = true; /* ended on an empty substring */
    }
    if (!ended_empty) {
      (void)qs_add_key_val(out, scr_str_new(key.data, key.len),
                           scr_str_new(value.data, value.len), key_encoded,
                           val_encoded);
    }
  }
  free(key.data);
  free(value.data);
  free(src.units);
  free(sep_units);
  free(eq_units);
}

/* Whether a sequence holds a byte that is not ASCII: only then does the
 * byte scan disagree with Node's code-unit scan (see qs_parse). */
static bool qs_seq_wide(const char *seq, size_t len) {
  for (size_t i = 0; i < len; i++) {
    if ((unsigned char)seq[i] >= 0x80) return true;
  }
  return false;
}

/* Node converts the separators with String(value) once, after the empty-query
 * check, so a throw there leaves the empty result it already answered. */
static void qs_parse(QsSink *out, const ScrStr *qs, const QsSepPair *args, double max_keys) {
  if (qs->len == 0) return;
  const char *sep_b;
  size_t sep_len;
  const char *eq_b;
  size_t eq_len;
  ScrStr *sep_owned, *eq_owned;
  if (!qs_sep_text(&args->sep, QS_TEXT_CONSTRUCTOR, &sep_b, &sep_len, &sep_owned)) return;
  if (!qs_sep_text(&args->eq, QS_TEXT_CONSTRUCTOR, &eq_b, &eq_len, &eq_owned)) {
    scr_str_release(sep_owned);
    return;
  }
  /* lib/querystring.js compares UTF-16 code units, and UTF-8 bytes agree
   * with them only for ASCII: 'é' (C3 A9) and 'è' (C3 A8) share their lead
   * byte, so a byte scan matching 'é' as the sep steps over the 'C3' of
   * 'è' and never lets 'è' match as the eq. An ASCII sep/eq keeps the byte
   * fast path, and a scan of either kind is one inlined instantiation. */
  if (qs_seq_wide(sep_b, sep_len) || qs_seq_wide(eq_b, eq_len)) {
    qs_parse_impl(out, qs, sep_b, sep_len, eq_b, eq_len, max_keys, true);
  } else {
    qs_parse_impl(out, qs, sep_b, sep_len, eq_b, eq_len, max_keys, false);
  }
  scr_str_release(sep_owned);
  scr_str_release(eq_owned);
}

void scr_qs_parse_into(ScrMap *out, const ScrStr *qs, const ScrStr *sep,
                       const ScrStr *eq, double max_keys, uint32_t str_tag,
                       uint32_t arr_tag) {
  QsSink sink = {.map = out, .str_tag = str_tag, .arr_tag = arr_tag};
  const QsSepPair args = qs_fixed_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
}

void scr_qs_parse_into_custom(ScrMap *out, const ScrStr *qs, const ScrStr *sep,
                              const ScrStr *eq, double max_keys, const ScrDyn *decoder,
                              uint32_t str_tag, uint32_t arr_tag) {
  QsSink sink = {.map = out, .str_tag = str_tag, .arr_tag = arr_tag,
                 .decoder = decoder->kind == SCR_DYN_FUNC ? decoder : NULL};
  const QsSepPair args = qs_fixed_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
}

void scr_qs_parse_into_live(ScrMap *out, const ScrStr *qs, const ScrDyn *sep,
                            const ScrDyn *eq, double max_keys, uint32_t str_tag,
                            uint32_t arr_tag) {
  QsSink sink = {.map = out, .str_tag = str_tag, .arr_tag = arr_tag};
  const QsSepPair args = qs_live_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
}

void scr_qs_parse_into_live_custom(ScrMap *out, const ScrStr *qs, const ScrDyn *sep,
                                   const ScrDyn *eq, double max_keys, const ScrDyn *decoder,
                                   uint32_t str_tag, uint32_t arr_tag) {
  QsSink sink = {.map = out, .str_tag = str_tag, .arr_tag = arr_tag,
                 .decoder = decoder->kind == SCR_DYN_FUNC ? decoder : NULL};
  const QsSepPair args = qs_live_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
}

/* The parsed dictionary as the checked-dynamic object the mapping keeps for
 * a query dictionary: the same parse rules as scr_qs_parse_into, one object
 * the program can alias, delete from and grow in place. */
static ScrDyn *qs_dyn_build(QsSink *sink) {
  /* Rebuild in JS own-key order (array-index keys ascending first), the
   * order Node's object holds them in. */
  ScrDyn *keys = scr_dyn_obj_keys(sink->obj);
  ScrDyn *out = scr_dyn_new_obj_null_proto();
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    const ScrStr *k = keys->v.arr.items[i]->v.str;
    ScrDyn *v = scr_dyn_obj_get(sink->obj, k->data, k->len);
    scr_dyn_obj_set(out, k->data, k->len, scr_dyn_retain(v));
  }
  scr_dyn_release(keys);
  scr_dyn_release(sink->obj);
  return out;
}

ScrDyn *scr_qs_parse_dyn(const ScrStr *qs, const ScrStr *sep, const ScrStr *eq,
                         double max_keys) {
  QsSink sink = {.obj = scr_dyn_new_obj_null_proto()};
  const QsSepPair args = qs_fixed_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
  return qs_dyn_build(&sink);
}

ScrDyn *scr_qs_parse_dyn_custom(const ScrStr *qs, const ScrStr *sep, const ScrStr *eq,
                                double max_keys, const ScrDyn *decoder) {
  QsSink sink = {.obj = scr_dyn_new_obj_null_proto(),
                 .decoder = decoder->kind == SCR_DYN_FUNC ? decoder : NULL};
  const QsSepPair args = qs_fixed_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
  return qs_dyn_build(&sink);
}

ScrDyn *scr_qs_parse_dyn_live(const ScrStr *qs, const ScrDyn *sep, const ScrDyn *eq,
                              double max_keys) {
  QsSink sink = {.obj = scr_dyn_new_obj_null_proto()};
  const QsSepPair args = qs_live_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
  return qs_dyn_build(&sink);
}

ScrDyn *scr_qs_parse_dyn_live_custom(const ScrStr *qs, const ScrDyn *sep, const ScrDyn *eq,
                                     double max_keys, const ScrDyn *decoder) {
  QsSink sink = {.obj = scr_dyn_new_obj_null_proto(),
                 .decoder = decoder->kind == SCR_DYN_FUNC ? decoder : NULL};
  const QsSepPair args = qs_live_pair(sep, eq);
  qs_parse(&sink, qs, &args, max_keys);
  return qs_dyn_build(&sink);
}

/* ── stringify ───────────────────────────────────────────────────────── */

/* Node's encodeStringified over one dyn value: strings escape, finite
 * numbers render then escape, bigints and booleans are bare, everything
 * else is the empty value. Appends to b. */
static void qs_stringify_value(QsBuf *b, const ScrDyn *v) {
  switch (v->kind) {
    case SCR_DYN_STR: {
      ScrStr *enc = scr_qs_escape(v->v.str);
      qb_append_str(b, enc);
      scr_str_release(enc);
      return;
    }
    case SCR_DYN_NUM: {
      if (!isfinite(v->v.num)) return;
      ScrStr *num = scr_f64_to_scrstr(v->v.num);
      ScrStr *enc = scr_str_encode_uri_component(num);
      qb_append_str(b, enc);
      scr_str_release(enc);
      scr_str_release(num);
      return;
    }
    case SCR_DYN_BIGINT: {
      ScrStr *text = scr_bigint_to_string(v->v.bigint, 10);
      qb_append_str(b, text);
      scr_str_release(text);
      return;
    }
    case SCR_DYN_BOOL:
      if (v->v.b) qb_append(b, "true", 4);
      else qb_append(b, "false", 5);
      return;
    default:
      return; /* null/undefined/symbols/objects/arrays/functions → '' */
  }
}

/* obj[k] (+1), read as Node's `const v = obj[k]` reads it: an array's
 * elements by index and its named properties by name, undefined for a key
 * removed after ObjectKeys. A capsule answers from its native value as it
 * is now, as the dynamic keyed read does. NULL with an exception pending
 * (a throwing getter). */
static ScrDyn *qs_read(const ScrDyn *obj, const ScrStr *k) {
  if (obj->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *fast = scr_dyn_typed_ref_own_get(obj, k);
    if (fast) return fast;
    ScrDyn *view = scr_dyn_typed_ref_materialize(obj);
    ScrDyn *v = view && !scr_exc_pending() ? qs_read(view, k) : NULL;
    scr_dyn_release(view);
    return v;
  }
  ScrDyn *v = scr_dyn_obj_read(obj, k->data, k->len);
  if (!v) return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  return v;
}

/* v[index] (+1) for an array or an array capsule; a hole reads undefined. */
static ScrDyn *qs_element(const ScrDyn *v, size_t index) {
  if (v->kind == SCR_DYN_ARR) return scr_dyn_arr_at(v, (double)index);
  char text[32];
  int length = snprintf(text, sizeof text, "%zu", index);
  ScrStr *key = scr_str_new(text, (size_t)length);
  ScrDyn *item = qs_read(v, key);
  scr_str_release(key);
  return item;
}

/* Appends one `sep` at the point Node's loop appends it. */
static bool qs_append_sep(QsBuf *fields, const QsSep *sep) {
  const char *sep_b;
  size_t sep_len;
  ScrStr *sep_owned;
  if (!qs_sep_text(sep, QS_TEXT_CONCAT, &sep_b, &sep_len, &sep_owned)) return false;
  qb_append(fields, sep_b, sep_len);
  scr_str_release(sep_owned);
  return true;
}

/* Appends this field's `ks + eq`, which Node's loop converts per key. */
static void qs_append_field(QsBuf *fields, const ScrStr *ks, const char *eq_b, size_t eq_len) {
  qb_append_str(fields, ks);
  qb_append(fields, eq_b, eq_len);
}

static bool qs_sep_plain_primitive(const ScrDyn *d) {
  return d->kind == SCR_DYN_NUM || d->kind == SCR_DYN_BOOL || d->kind == SCR_DYN_BIGINT ||
         d->kind == SCR_DYN_STR;
}

/* Node's encodeStringified loop over one object: a capsule's keys come from
 * a view and its values from the capsule as the loop reaches them, with an
 * array's length read after the key's eq conversion and before the first
 * separator that can change it. +1, or NULL with the exception pending. */
static ScrStr *qs_stringify_run(const ScrDyn *obj, const QsSepPair *args) {
  ScrDyn *view = NULL;
  const ScrDyn *keys_from = obj;
  if (obj && obj->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize(obj);
    if (!view || scr_exc_pending()) {
      scr_dyn_release(view);
      return NULL;
    }
    if (view->kind != SCR_DYN_OBJ && view->kind != SCR_DYN_ARR) {
      scr_dyn_release(view);
      return scr_str_new("", 0);
    }
    keys_from = view;
  } else if (!obj || (obj->kind != SCR_DYN_OBJ && obj->kind != SCR_DYN_ARR)) {
    return scr_str_new("", 0);
  }

  const bool live_sep =
      (args->sep.live && scr_dyn_truthy(args->sep.live) && !qs_sep_plain_primitive(args->sep.live)) ||
      (args->eq.live && scr_dyn_truthy(args->eq.live) && !qs_sep_plain_primitive(args->eq.live));
  const ScrDyn *read_from = live_sep ? obj : keys_from;
  if (live_sep && view != NULL) {
    static const char message[] =
        "querystring.stringify with a separator that can run code over a native value has no lowering";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    scr_dyn_release(view);
    return NULL;
  }
  QsBuf fields;
  qb_init(&fields);
  /* JS own-key order (array-index keys ascending first) — ObjectKeys. An
   * array's keys are the indices of its present elements. */
  ScrDyn *keys = scr_dyn_obj_keys((ScrDyn *)keys_from);
  if (!keys) {
    free(fields.data);
    scr_dyn_release(view);
    return NULL;
  }
  bool failed = false;
  for (size_t i = 0; !failed && i < keys->v.arr.len; i++) {
    const ScrStr *k = keys->v.arr.items[i]->v.str;
    const char *eq_b = NULL;
    size_t eq_len = 0;
    bool array = false;
    size_t vlen = 0;
    ScrDyn *v = qs_read(read_from, k);
    ScrDyn *member_view = NULL;
    ScrStr *ks = NULL, *eq_owned = NULL;
    if (!v) {
      failed = true;
      goto key_done;
    }
    /* A lone surrogate in the key raises URIError [ERR_INVALID_URI] here:
     * Node never reaches the next key's read, so stop before any getter
     * for a later key runs. */
    ks = scr_qs_escape((ScrStr *)k);
    if (scr_exc_pending() || !qs_sep_text(&args->eq, QS_TEXT_CONCAT, &eq_b, &eq_len, &eq_owned)) {
      failed = true;
      goto key_done;
    }
    if (v->kind == SCR_DYN_TYPED_REF) {
      if (live_sep) {
        static const char message[] =
            "querystring.stringify with a separator that can run code over a native value has no lowering";
        scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
        failed = true;
        goto key_done;
      }
      member_view = scr_dyn_typed_ref_materialize(v);
      if (!member_view || scr_exc_pending()) {
        failed = true;
        goto key_done;
      }
      array = member_view->kind == SCR_DYN_ARR;
      vlen = array ? member_view->v.arr.len : 0;
    } else if (v->kind == SCR_DYN_ARR) {
      array = true;
      vlen = v->v.arr.len;
    }
    if (array) {
      if (vlen != 0) {
        if (fields.len && !qs_append_sep(&fields, &args->sep)) {
          failed = true;
          goto key_done;
        }
        for (size_t j = 0; j < vlen; j++) {
          if (j && !qs_append_sep(&fields, &args->sep)) {
            failed = true;
            goto key_done;
          }
          qs_append_field(&fields, ks, eq_b, eq_len);
          ScrDyn *item = live_sep ? qs_element(v, j)
                                  : scr_dyn_arr_at(member_view ? member_view : v, (double)j);
          qs_stringify_value(&fields, item);
          scr_dyn_release(item);
          if (scr_exc_pending()) {
            failed = true;
            goto key_done;
          }
        }
      }
    } else {
      if (fields.len && !qs_append_sep(&fields, &args->sep)) {
        failed = true;
        goto key_done;
      }
      qs_append_field(&fields, ks, eq_b, eq_len);
      qs_stringify_value(&fields, v);
      /* A lone surrogate in the value raises URIError: Node stops before
       * reading the next key. */
      if (scr_exc_pending()) {
        failed = true;
        goto key_done;
      }
    }
  key_done:
    scr_str_release(eq_owned);
    scr_str_release(ks);
    scr_dyn_release(member_view);
    scr_dyn_release(v);
  }
  scr_dyn_release(keys);
  scr_dyn_release(view);
  if (failed || scr_exc_pending()) {
    free(fields.data);
    return NULL;
  }
  return qb_take(&fields);
}

ScrStr *scr_qs_stringify(const ScrDyn *obj, const ScrStr *sep, const ScrStr *eq) {
  const QsSepPair args = qs_fixed_pair(sep, eq);
  return qs_stringify_run(obj, &args);
}

ScrStr *scr_qs_stringify_live(const ScrDyn *obj, const ScrDyn *sep, const ScrDyn *eq) {
  const QsSepPair args = qs_live_pair(sep, eq);
  return qs_stringify_run(obj, &args);
}

/* stringify with a custom encodeURIComponent: Node's
 * encodeStringifiedCustom, encode(stringifyPrimitive(v)), over each key
 * (once per key, empty arrays included) and each value, in that order. The
 * encoder's answers append with `+`, as Node's `fields +=` does. +1, or NULL
 * with the encoder's exception pending. */
static ScrDyn *qs_primitive_text(const ScrDyn *v) {
  switch (v->kind) {
    case SCR_DYN_STR:
      return scr_dyn_retain((ScrDyn *)v);
    case SCR_DYN_NUM:
      if (isfinite(v->v.num)) {
        ScrStr *num = scr_f64_to_scrstr(v->v.num);
        ScrDyn *out = scr_dyn_new_str(num);
        scr_str_release(num);
        return out;
      }
      break;
    case SCR_DYN_BIGINT: {
      ScrStr *text = scr_bigint_to_string(v->v.bigint, 10);
      ScrDyn *out = scr_dyn_new_str(text);
      scr_str_release(text);
      return out;
    }
    case SCR_DYN_BOOL: {
      ScrStr *text = v->v.b ? scr_str_new("true", 4) : scr_str_new("false", 5);
      ScrDyn *out = scr_dyn_new_str(text);
      scr_str_release(text);
      return out;
    }
    default:
      break;
  }
  ScrStr *empty = scr_str_new("", 0);
  ScrDyn *out = scr_dyn_new_str(empty);
  scr_str_release(empty);
  return out;
}

/* fields + encode(text): the encoder's answer appended with `+`. */
static ScrDyn *qs_append_encoded(ScrDyn *fields, const ScrDyn *encoder, const ScrDyn *value) {
  ScrDyn *text = qs_primitive_text(value);
  ScrDyn *encoded = scr_dyn_call(encoder, &text, 1, "encodeURIComponent");
  scr_dyn_release(text);
  if (!encoded) {
    scr_dyn_release(fields);
    return NULL;
  }
  ScrDyn *joined = scr_dyn_add(fields, encoded);
  scr_dyn_release(encoded);
  scr_dyn_release(fields);
  return joined;
}

static ScrDyn *qs_append_text(ScrDyn *fields, const char *bytes, size_t len) {
  ScrStr *text = scr_str_new(bytes, len);
  ScrDyn *piece = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *joined = scr_dyn_add(fields, piece);
  scr_dyn_release(piece);
  scr_dyn_release(fields);
  return joined;
}

/* lhs + a separator argument (Node's `+=` over dyn values): the default for
 * a false value, else the argument's own `+` conversion. Consumes lhs; +1,
 * or NULL with the exception pending. */
static ScrDyn *qs_concat_sep(ScrDyn *lhs, const QsSep *s) {
  if (!s->live)
    return qs_append_text(lhs, s->fixed ? s->fixed->data : s->dflt,
                          s->fixed ? s->fixed->len : s->dflt_len);
  if (!scr_dyn_truthy(s->live)) return qs_append_text(lhs, s->dflt, s->dflt_len);
  ScrDyn *joined = scr_dyn_add(lhs, s->live);
  scr_dyn_release(lhs);
  return joined;
}

static ScrStr *qs_stringify_custom_run(const ScrDyn *obj, const QsSepPair *args,
                                       const ScrDyn *encoder) {
  if (encoder->kind != SCR_DYN_FUNC) return qs_stringify_run(obj, args);
  if (!obj) return scr_str_new("", 0);
  /* ObjectKeys once; the values are read from obj itself as the loop
   * reaches them, so a capsule answers what the encoder has changed. */
  ScrDyn *keys = NULL;
  if (obj->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(obj);
    if (!view || scr_exc_pending()) {
      scr_dyn_release(view);
      return NULL;
    }
    if (view->kind == SCR_DYN_OBJ || view->kind == SCR_DYN_ARR) keys = scr_dyn_obj_keys(view);
    else keys = scr_dyn_new_arr();
    scr_dyn_release(view);
  } else if (obj->kind == SCR_DYN_OBJ || obj->kind == SCR_DYN_ARR) {
    keys = scr_dyn_obj_keys((ScrDyn *)obj);
  } else {
    return scr_str_new("", 0);
  }
  if (!keys) return NULL;
  ScrStr *empty = scr_str_new("", 0);
  ScrDyn *fields = scr_dyn_new_str(empty);
  scr_str_release(empty);
  for (size_t i = 0; fields && i < keys->v.arr.len; i++) {
    const ScrDyn *kd = keys->v.arr.items[i];
    /* v is held across the encoder calls below, which may replace or
     * delete obj[k]. */
    ScrDyn *v = qs_read(obj, kd->v.str);
    if (!v) {
      scr_dyn_release(fields);
      fields = NULL;
      break;
    }
    /* ks = convert(k, encode) + eq */
    ScrDyn *ks = NULL;
    {
      ScrDyn *text = qs_primitive_text(kd);
      ScrDyn *encoded = scr_dyn_call(encoder, &text, 1, "encodeURIComponent");
      scr_dyn_release(text);
      if (encoded) ks = qs_concat_sep(encoded, &args->eq);
    }
    if (!ks) {
      scr_dyn_release(v);
      scr_dyn_release(fields);
      fields = NULL;
      break;
    }
    /* ArrayIsArray(v) and v.length, after the key's encoder call. */
    bool array = v->kind == SCR_DYN_ARR;
    size_t vlen = array ? v->v.arr.len : 0;
    if (v->kind == SCR_DYN_TYPED_REF) {
      ScrDyn *view = scr_dyn_typed_ref_materialize(v);
      if (!view || scr_exc_pending()) {
        scr_dyn_release(view);
        scr_dyn_release(ks);
        scr_dyn_release(v);
        scr_dyn_release(fields);
        fields = NULL;
        break;
      }
      array = view->kind == SCR_DYN_ARR;
      vlen = array ? view->v.arr.len : 0;
      scr_dyn_release(view);
    }
    if (array) {
      /* Node reads the length once and each element as the loop reaches
       * it: an encoder that grows the array adds no values, and one that
       * shrinks it leaves empty values. */
      if (vlen != 0) {
        if (fields->v.str->len) fields = qs_concat_sep(fields, &args->sep);
        for (size_t j = 0; fields && j < vlen; j++) {
          if (j) fields = qs_concat_sep(fields, &args->sep);
          if (fields) {
            ScrDyn *joined = scr_dyn_add(fields, ks);
            scr_dyn_release(fields);
            fields = joined;
          }
          if (fields) {
            ScrDyn *item = qs_element(v, j);
            if (item) fields = qs_append_encoded(fields, encoder, item);
            else {
              scr_dyn_release(fields);
              fields = NULL;
            }
            scr_dyn_release(item);
          }
        }
      }
    } else {
      if (fields->v.str->len) fields = qs_concat_sep(fields, &args->sep);
      if (fields) {
        ScrDyn *joined = scr_dyn_add(fields, ks);
        scr_dyn_release(fields);
        fields = joined;
      }
      if (fields) fields = qs_append_encoded(fields, encoder, v);
    }
    scr_dyn_release(ks);
    scr_dyn_release(v);
  }
  scr_dyn_release(keys);
  if (!fields) return NULL;
  ScrStr *out = scr_str_retain(fields->v.str);
  scr_dyn_release(fields);
  return out;
}

ScrStr *scr_qs_stringify_custom(const ScrDyn *obj, const ScrStr *sep, const ScrStr *eq,
                                const ScrDyn *encoder) {
  const QsSepPair args = qs_fixed_pair(sep, eq);
  return qs_stringify_custom_run(obj, &args, encoder);
}

ScrStr *scr_qs_stringify_live_custom(const ScrDyn *obj, const ScrDyn *sep, const ScrDyn *eq,
                                     const ScrDyn *encoder) {
  const QsSepPair args = qs_live_pair(sep, eq);
  return qs_stringify_custom_run(obj, &args, encoder);
}

