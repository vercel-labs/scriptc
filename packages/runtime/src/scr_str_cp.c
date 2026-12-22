/* scriptc runtime — code-point and raw-byte string operations
 * (scr_str_cp.c).
 *
 * Guile-free UTF-8 scanning for producers whose strings are code-point
 * oriented. Every read bounds-checks and answers the documented sentinel;
 * slicing and searching never allocate beyond their result. The unit is
 * optional (runtime-pack-matrix, feature stringCodepoints). */
#include "scr_str_cp.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

/* The largest KMP prefix table a search builds. The default is the whole
 * address space; a test build lowers it so a modest needle reaches the
 * checked multiplication a 32-bit size_t would overflow near 4 GiB. */
#ifndef SCR_STR_SEARCH_SCRATCH_MAX
#define SCR_STR_SEARCH_SCRATCH_MAX ((size_t)SIZE_MAX)
#endif

static size_t as_size(double index) {
  if (!(index >= 0)) return (size_t)-1;
  if (index != trunc(index)) return (size_t)-1;
  /* A 32-bit size_t cannot hold an index a double still represents exactly, so
   * the conversion would be undefined rather than the sentinel the callers
   * test for (a 2^32 index is the first one a 32-bit target meets). */
  if (index > (double)SIZE_MAX) return (size_t)-1;
  if (index >= 9007199254740992.0) return (size_t)-1;
  return (size_t)index;
}

/* The code-point count of a UTF-8 span. */
static size_t cp_count(const uint8_t *p, size_t n) {
  size_t count = 0;
  for (size_t i = 0; i < n; i++)
    if ((p[i] & 0xC0u) != 0x80u) count++;
  return count;
}

/* The byte offset of code-point index `cp`, or n when it is at or past the
 * end. A negative or non-integer index answers n. */
static size_t cp_offset(const uint8_t *p, size_t n, double index) {
  size_t want = as_size(index);
  if (want == (size_t)-1) return n;
  size_t seen = 0;
  for (size_t i = 0; i < n; i++) {
    if ((p[i] & 0xC0u) != 0x80u) {
      if (seen == want) return i;
      seen++;
    }
  }
  return n;
}

/* Go's utf8.DecodeRuneInString validity: shortest form, no surrogates, at
 * most U+10FFFF. Returns the width (0 for an invalid lead/sequence). */
static int utf8_decode(const uint8_t *p, size_t n, uint32_t *rune) {
  if (n == 0) return 0;
  uint8_t c = p[0];
  if (c < 0x80u) {
    *rune = c;
    return 1;
  }
  int width;
  uint32_t value;
  uint32_t minimum;
  if (c >= 0xC2u && c <= 0xDFu) {
    width = 2;
    value = c & 0x1Fu;
    minimum = 0x80u;
  } else if (c >= 0xE0u && c <= 0xEFu) {
    width = 3;
    value = c & 0x0Fu;
    minimum = 0x800u;
  } else if (c >= 0xF0u && c <= 0xF4u) {
    width = 4;
    value = c & 0x07u;
    minimum = 0x10000u;
  } else {
    return 0;
  }
  if ((size_t)width > n) return 0;
  for (int i = 1; i < width; i++) {
    if ((p[i] & 0xC0u) != 0x80u) return 0;
    value = (value << 6) | (p[i] & 0x3Fu);
  }
  if (value < minimum || value > 0x10FFFFu) return 0;
  if (value >= 0xD800u && value <= 0xDFFFu) return 0;
  *rune = value;
  return width;
}

/* One scalar as UTF-8 into `out`; returns the width, 0 when out of range. */
static int utf8_encode(uint32_t code, char *out) {
  if (code > 0x10FFFFu || (code >= 0xD800u && code <= 0xDFFFu)) return 0;
  if (code < 0x80u) {
    out[0] = (char)code;
    return 1;
  }
  if (code < 0x800u) {
    out[0] = (char)(0xC0u | (code >> 6));
    out[1] = (char)(0x80u | (code & 0x3Fu));
    return 2;
  }
  if (code < 0x10000u) {
    out[0] = (char)(0xE0u | (code >> 12));
    out[1] = (char)(0x80u | ((code >> 6) & 0x3Fu));
    out[2] = (char)(0x80u | (code & 0x3Fu));
    return 3;
  }
  out[0] = (char)(0xF0u | (code >> 18));
  out[1] = (char)(0x80u | ((code >> 12) & 0x3Fu));
  out[2] = (char)(0x80u | ((code >> 6) & 0x3Fu));
  out[3] = (char)(0x80u | (code & 0x3Fu));
  return 4;
}

static ScrStr *empty_string(void) { return scr_str_new("", 0); }

double scr_str_cmp_bytes(ScrStr *a, ScrStr *b) {
  /* The documented -1/0/1, not the byte difference memcmp reports. */
  int order = scr_str_cmp(a, b);
  return order < 0 ? -1.0 : order > 0 ? 1.0 : 0.0;
}

/* A slice endpoint clamped to [0, len]. NaN (and any non-positive value)
 * clamps to 0 before the size_t conversion; a fraction truncates. A direct
 * cast of NaN is undefined, so every slice endpoint goes through here. */
static double clamp_index(double value, double len) {
  if (isnan(value) || !(value > 0)) return 0.0;
  if (value >= len) return len;
  return trunc(value);
}

double scr_str_cp_len(const ScrStr *s) {
  if (scr_str_known_ascii(s)) return (double)s->len;
  return (double)cp_count((const uint8_t *)s->data, s->len);
}

ScrStr *scr_str_cp_at_index(const ScrStr *s, double index) {
  const uint8_t *p = (const uint8_t *)s->data;
  size_t start = cp_offset(p, s->len, index);
  if (start >= s->len) return empty_string();
  size_t end = start + 1;
  while (end < s->len && (p[end] & 0xC0u) == 0x80u) end++;
  return scr_str_new(s->data + start, end - start);
}

double scr_str_cp_code_at_index(const ScrStr *s, double index) {
  const uint8_t *p = (const uint8_t *)s->data;
  size_t start = cp_offset(p, s->len, index);
  if (start >= s->len) return -1;
  uint32_t rune = 0;
  int width = utf8_decode(p + start, s->len - start, &rune);
  /* An isolated invalid byte is one code point of its own; its scalar is
   * answered as U+FFFD so a producer never sees a negative offset. */
  return width == 0 ? 0xFFFD : (double)rune;
}

ScrStr *scr_str_cp_slice(const ScrStr *s, double start_index, double end_index) {
  const uint8_t *p = (const uint8_t *)s->data;
  size_t len = s->len;
  size_t start;
  size_t end;
  if (scr_str_known_ascii(s)) {
    double cp_len = (double)len;
    start = (size_t)clamp_index(start_index, cp_len);
    end = (size_t)clamp_index(end_index, cp_len);
  } else {
    size_t cp_len = cp_count(p, len);
    start = cp_offset(p, len, clamp_index(start_index, (double)cp_len));
    end = cp_offset(p, len, clamp_index(end_index, (double)cp_len));
  }
  if (start >= end) return empty_string();
  return scr_str_new(s->data + start, end - start);
}

/* The code-point index of byte offset `offset`. */
static double cp_index_of_byte(const uint8_t *p, size_t offset) {
  size_t count = 0;
  for (size_t i = 0; i < offset; i++)
    if ((p[i] & 0xC0u) != 0x80u) count++;
  return (double)count;
}

double scr_str_cp_index_of(const ScrStr *s, const ScrStr *needle, double from) {
  const uint8_t *p = (const uint8_t *)s->data;
  size_t cp_len = cp_count(p, s->len);
  double start_cp = from < 0 ? 0 : from > (double)cp_len ? (double)cp_len : from;
  size_t start = cp_offset(p, s->len, start_cp);
  size_t m = needle->len;
  if (m == 0) {
    if (from > (double)cp_len) return -1;
    return start_cp;
  }
  if (m > s->len - start) return -1;
  /* KMP over the raw bytes: linear in the haystack and needle, where the
   * byte-by-byte rescan was quadratic (a long prefix that almost matches
   * at every position). A match must start at a code-point boundary —
   * never at a continuation byte — which is the only difference from a
   * byte search, and checking it costs one byte test per match. */
  const uint8_t *n = (const uint8_t *)needle->data;
  /* m * sizeof(size_t) must fit the address space: on a 32-bit target a
   * needle past 1 GiB wraps the product, and the prefix build below then
   * writes past the tiny block. Node searches without a table this size;
   * where one cannot be represented, raise its catchable string RangeError
   * instead. */
  if (m > SCR_STR_SEARCH_SCRATCH_MAX / sizeof(size_t)) {
    static const char message[] = "Invalid string length";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return -1;
  }
  size_t *prefix = malloc(m * sizeof *prefix);
  if (prefix == NULL) scr_trap("scriptc: out of memory\n");
  prefix[0] = 0;
  size_t k = 0;
  for (size_t i = 1; i < m; i++) {
    while (k > 0 && n[i] != n[k]) k = prefix[k - 1];
    if (n[i] == n[k]) k++;
    prefix[i] = k;
  }
  k = 0;
  double found = -1;
  for (size_t i = start; i < s->len; i++) {
    while (k > 0 && p[i] != n[k]) k = prefix[k - 1];
    if (p[i] == n[k]) k++;
    if (k == m) {
      size_t at = i + 1 - m;
      if (at == start || (p[at] & 0xC0u) != 0x80u) {
        found = cp_index_of_byte(p, at);
        break;
      }
      k = prefix[k - 1];
    }
  }
  free(prefix);
  return found;
}

ScrStr *scr_str_from_code_point_one(double code) {
  char out[4];
  if (!(code >= 0) || code != trunc(code) || code > 0x10FFFF) return empty_string();
  int width = utf8_encode((uint32_t)code, out);
  if (width == 0) return empty_string();
  return scr_str_new(out, (size_t)width);
}

double scr_str_byte_at(const ScrStr *s, double index) {
  size_t i = as_size(index);
  if (i == (size_t)-1 || i >= s->len) return -1;
  return (double)(uint8_t)s->data[i];
}

ScrStr *scr_str_byte_slice(const ScrStr *s, double start_index, double end_index) {
  double len = (double)s->len;
  size_t start = (size_t)clamp_index(start_index, len);
  size_t end = (size_t)clamp_index(end_index, len);
  if (start >= end) return empty_string();
  return scr_str_new(s->data + start, end - start);
}

double scr_str_rune_at_byte(const ScrStr *s, double byte_index) {
  size_t i = as_size(byte_index);
  if (i == (size_t)-1 || i >= s->len) return 0;
  uint32_t rune = 0;
  int width = utf8_decode((const uint8_t *)s->data + i, s->len - i, &rune);
  if (width == 0) return (double)(((uint64_t)0xFFFD << 3) | 1);
  return (double)(((uint64_t)rune << 3) | (uint64_t)width);
}

ScrStr *scr_str_from_bytes_raw(const ScrBytes *bytes) {
  if (bytes->elem != SCR_BYTES_U8) return empty_string();
  return scr_str_new((const char *)bytes->data, bytes->len);
}

ScrBytes *scr_str_to_bytes_raw(const ScrStr *s) {
  return scr_bytes_from_data((const uint8_t *)s->data, s->len);
}
