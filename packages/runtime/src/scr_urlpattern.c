#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#include "scr_runtime.h"

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_array.h"
#include "scr_regex.h"
#include "scr_url.h"

#if defined(__APPLE__)
int scr_dyn_urlpattern_unit_linked = 1;
#endif

/* The global URLPattern class: the standard's algorithms. A pattern is
 * tokenized (asterisks and other modifiers, escapes, `{...}` groups,
 * `:name` parts and `(regexp)` parts), parsed into parts, and compiled to
 * one anchored regular expression per component with a parallel list of
 * group names. Input URLs are canonicalized through the WHATWG parser and
 * matched component by component; a result carries each component's input
 * and its named groups.
 *
 * The compile step uses the runtime's regular-expression engine, so an
 * invalid custom regexp is the standard's TypeError at construction.
 * Pattern canonicalization is the documented subset: literal case folds for
 * protocol and hostname as the standard requires, and the other components
 * keep their text (percent-encoding of pattern literals is not applied).
 * The row stays partial until that canonicalization is exact. */

/* ── tokens ─────────────────────────────────────────────────────────── */

enum {
  TK_CHAR,
  TK_ESCAPED_CHAR,
  TK_NAME,
  TK_REGEXP,
  TK_ASTERISK,
  TK_OTHER_MODIFIER,
  TK_OPEN,
  TK_CLOSE,
  TK_INVALID_CHAR,
  TK_END,
};

typedef struct {
  int type;
  ScrStr *value; /* owned */
  size_t pos;    /* the token's first byte in the input */
} WsToken;

typedef struct {
  WsToken *items;
  size_t len;
  size_t cap;
} WsTokens;

static void ws_tokens_push(WsTokens *list, int type, ScrStr *value /* owned */, size_t pos) {
  if (list->len == list->cap) {
    list->cap = list->cap ? list->cap * 2 : 16;
    list->items = realloc(list->items, list->cap * sizeof *list->items);
    if (list->items == NULL) scr_trap("scriptc: out of memory\n");
  }
  list->items[list->len].type = type;
  list->items[list->len].value = value;
  list->items[list->len].pos = pos;
  list->len++;
}

static void ws_tokens_free(WsTokens *list) {
  for (size_t i = 0; i < list->len; i++) scr_str_release(list->items[i].value);
  free(list->items);
  list->items = NULL;
  list->len = list->cap = 0;
}

static void ws_type_error(const char *message) {
  scr_throw_error_msg(SCR_ERR_TYPE, message, strlen(message));
}

/* The standard's pattern failure: Node's TypeError carries
 * ERR_INVALID_URL_PATTERN and this fixed message. */
static void ws_pattern_error(void) {
  static const char message[] = "Failed to construct URLPattern";
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_INVALID_URL_PATTERN");
}

static bool ws_is_name_cp(unsigned char c, bool first) {
  if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) return true;
  if (c >= '0' && c <= '9') return !first;
  return c == '_' || c == '$';
}

/* Byte length of the code point starting at s[at], clamped to the input's
 * remaining bytes. The tokenizer splits a pattern at code point boundaries,
 * so this is a width calculation for the canonical UTF-8 a pattern string
 * arrives as (WTF-8 for a lone surrogate), not a validator: the lead byte's
 * range selects 1 to 4 bytes, and a canonical lead takes that width whatever
 * trails it. A byte no canonical sequence starts with (a stray continuation
 * byte, the overlong leads 0xC0 and 0xC1, a lead past 0xF4) stands for
 * itself. */
static size_t ws_utf8_seq_len(const unsigned char *s, size_t n, size_t at) {
  unsigned char c = s[at];
  size_t len = 1;
  if (c >= 0xC2 && c <= 0xDF) len = 2;
  else if (c >= 0xE0 && c <= 0xEF) len = 3;
  else if (c >= 0xF0 && c <= 0xF4) len = 4;
  if (len > n - at) len = n - at;
  return len;
}

/* Tokenize `input`. `strict` throws the standard's TypeError on a
 * tokenizing error; the constructor string parser's lenient policy records
 * nothing and keeps what it could read. false with an exception pending. */
static bool ws_tokenize(ScrStr *input, bool strict, WsTokens *out) {
  memset(out, 0, sizeof *out);
  const unsigned char *s = (const unsigned char *)input->data;
  size_t n = input->len;
  size_t i = 0;
  bool failed = false;
  while (i < n) {
    unsigned char c = s[i];
    if (c == '*') {
      ws_tokens_push(out, TK_ASTERISK, scr_str_new("*", 1), i);
      i++;
      continue;
    }
    if (c == '+' || c == '?') {
      ws_tokens_push(out, TK_OTHER_MODIFIER, scr_str_new((const char *)&s[i], 1), i);
      i++;
      continue;
    }
    if (c == '\\') {
      if (i + 1 >= n) {
        failed = true;
        ws_tokens_push(out, TK_INVALID_CHAR, scr_str_new((const char *)&s[i], 1), i);
        i++;
        continue;
      }
      size_t escaped_len = ws_utf8_seq_len(s, n, i + 1);
      ws_tokens_push(out, TK_ESCAPED_CHAR, scr_str_new((const char *)&s[i + 1], escaped_len), i);
      i += 1 + escaped_len;
      continue;
    }
    if (c == '{') {
      ws_tokens_push(out, TK_OPEN, scr_str_new("{", 1), i);
      i++;
      continue;
    }
    if (c == '}') {
      ws_tokens_push(out, TK_CLOSE, scr_str_new("}", 1), i);
      i++;
      continue;
    }
    if (c == ':') {
      size_t start = i + 1;
      size_t at = start;
      bool first = true;
      while (at < n && ws_is_name_cp(s[at], first)) {
        at++;
        first = false;
      }
      if (at == start) {
        failed = true;
        ws_tokens_push(out, TK_INVALID_CHAR, scr_str_new((const char *)&s[i], 1), i);
        i = start;
        continue;
      }
      ws_tokens_push(out, TK_NAME, scr_str_new((const char *)s + start, at - start), i);
      i = at;
      continue;
    }
    if (c == '(') {
      size_t depth = 1;
      size_t start = i + 1;
      size_t at = start;
      bool error = false;
      if (at < n && s[at] == '?') error = true;
      while (!error && at < n) {
        unsigned char r = s[at];
        if (r > 0x7f) {
          error = true;
          break;
        }
        if (r == '\\') {
          if (at + 1 >= n || s[at + 1] > 0x7f) {
            error = true;
            break;
          }
          at += 2;
          continue;
        }
        if (r == '(') {
          /* a regular expression may not capture: a nested group has to be
           * a non-capturing one, as in "(?:...)" */
          if (at + 1 >= n || s[at + 1] != '?') {
            error = true;
            break;
          }
          depth++;
        } else if (r == ')') {
          depth--;
          if (depth == 0) {
            at++;
            break;
          }
        }
        at++;
      }
      if (error || depth != 0) {
        failed = true;
        ws_tokens_push(out, TK_INVALID_CHAR, scr_str_new((const char *)&s[i], 1), i);
        i = start;
        continue;
      }
      size_t value_len = at - 1 - start;
      if (value_len == 0) {
        failed = true;
        i = at;
        continue;
      }
      ws_tokens_push(out, TK_REGEXP, scr_str_new((const char *)s + start, value_len), i);
      i = at;
      continue;
    }
    size_t char_len = ws_utf8_seq_len(s, n, i);
    ws_tokens_push(out, TK_CHAR, scr_str_new((const char *)&s[i], char_len), i);
    i += char_len;
  }
  ws_tokens_push(out, TK_END, scr_str_new("", 0), n);
  if (failed && strict) {
    ws_tokens_free(out);
    ws_pattern_error();
    return false;
  }
  return true;
}

/* ── parts ──────────────────────────────────────────────────────────── */

enum { WP_FIXED, WP_SEGMENT, WP_FULL, WP_REGEXP };
enum { WM_NONE, WM_OPTIONAL, WM_ZERO_OR_MORE, WM_ONE_OR_MORE };

typedef struct {
  int type;
  ScrStr *value;  /* fixed text or regexp source */
  ScrStr *name;   /* the capture's group name ("" for fixed text) */
  ScrStr *prefix; /* owned, may be empty */
  ScrStr *suffix; /* owned, may be empty */
  int modifier;
} WsPart;

typedef struct {
  WsPart *items;
  size_t len;
  size_t cap;
} WsParts;

static void ws_parts_push(WsParts *list, WsPart part) {
  if (list->len == list->cap) {
    list->cap = list->cap ? list->cap * 2 : 16;
    list->items = realloc(list->items, list->cap * sizeof *list->items);
    if (list->items == NULL) scr_trap("scriptc: out of memory\n");
  }
  list->items[list->len++] = part;
}

static void ws_parts_free(WsParts *list) {
  for (size_t i = 0; i < list->len; i++) {
    scr_str_release(list->items[i].value);
    scr_str_release(list->items[i].name);
    scr_str_release(list->items[i].prefix);
    scr_str_release(list->items[i].suffix);
  }
  free(list->items);
  list->items = NULL;
  list->len = list->cap = 0;
}

/* The capture names seen so far, as an open-addressing set of pointers to
 * the parts' names (stable: a ScrStr is heap-allocated, so moving the parts
 * array never moves a name). Duplicate detection and auto-numbering would
 * otherwise scan every preceding part, making a pattern with N distinct
 * groups O(N^2) at construction — including when the engine later rejects it
 * for exceeding the capture limit. Names are never removed, so no
 * tombstones are needed. Empty names (fixed text) are not inserted: no
 * capture name is empty, and a lookup for one can never match them. */
typedef struct {
  ScrStr **slots;
  size_t capacity;
  size_t used;
} WsNameSet;

static size_t ws_name_hash(const ScrStr *name) {
  uint64_t hash = UINT64_C(1469598103934665603);
  for (size_t i = 0; i < name->len; i++) {
    hash ^= (unsigned char)name->data[i];
    hash *= UINT64_C(1099511628211);
  }
  hash ^= hash >> 32;
  return (size_t)hash;
}

static void ws_names_grow(WsNameSet *set) {
  size_t capacity = set->capacity ? set->capacity * 2 : 64;
  ScrStr **slots = calloc(capacity, sizeof *slots);
  if (slots == NULL) scr_trap("scriptc: out of memory\n");
  size_t mask = capacity - 1;
  for (size_t i = 0; i < set->capacity; i++) {
    ScrStr *name = set->slots[i];
    if (name == NULL) continue;
    size_t slot = ws_name_hash(name) & mask;
    while (slots[slot] != NULL) slot = (slot + 1) & mask;
    slots[slot] = name;
  }
  free(set->slots);
  set->slots = slots;
  set->capacity = capacity;
}

static bool ws_names_contains(const WsNameSet *set, const ScrStr *name) {
  if (name->len == 0 || set->capacity == 0) return false;
  size_t mask = set->capacity - 1;
  for (size_t slot = ws_name_hash(name) & mask; set->slots[slot] != NULL;
       slot = (slot + 1) & mask) {
    const ScrStr *candidate = set->slots[slot];
    if (candidate->len == name->len &&
        memcmp(candidate->data, name->data, name->len) == 0)
      return true;
  }
  return false;
}

/* Inserts a name known to be absent (every capture is checked first). */
static void ws_names_add(WsNameSet *set, const ScrStr *name) {
  if (name->len == 0) return;
  if (!set->capacity || (set->used + 1) * 2 >= set->capacity) ws_names_grow(set);
  size_t mask = set->capacity - 1;
  size_t slot = ws_name_hash(name) & mask;
  while (set->slots[slot] != NULL) slot = (slot + 1) & mask;
  set->slots[slot] = (ScrStr *)name;
  set->used++;
}

static void ws_names_free(WsNameSet *set) {
  free(set->slots);
  set->slots = NULL;
  set->capacity = set->used = 0;
}

static ScrStr *ws_str_lower(ScrStr *s) {
  ScrStr *out = scr_str_new(s->data, s->len);
  for (size_t i = 0; i < out->len; i++)
    if (out->data[i] >= 'A' && out->data[i] <= 'Z') out->data[i] = (char)(out->data[i] - 'A' + 'a');
  return out;
}

typedef struct {
  const WsTokens *tokens;
  size_t index;
  const char *delimiter;  /* one byte, "" for the default options */
  const char *prefix_char; /* one byte, "" for none */
  ScrStr *pending;        /* owned buffered fixed text */
  WsParts parts;
  WsNameSet names;        /* every pushed part's nonempty name */
  size_t next_numeric;
  bool canonicalize_case; /* protocol and hostname fold literal case */
} WsParser;

static void ws_parser_init(WsParser *p, const WsTokens *tokens, const char *delimiter,
                           const char *prefix_char, bool fold_case) {
  memset(p, 0, sizeof *p);
  p->tokens = tokens;
  p->delimiter = delimiter;
  p->prefix_char = prefix_char;
  p->pending = scr_str_new("", 0);
  p->canonicalize_case = fold_case;
}

static ScrStr *ws_parser_encode(WsParser *p, ScrStr *text) {
  return p->canonicalize_case ? ws_str_lower(text) : scr_str_retain(text);
}

static void ws_parser_free(WsParser *p) {
  scr_str_release(p->pending);
  ws_parts_free(&p->parts);
  ws_names_free(&p->names);
}

/* Appends a part and notes its name (empty for fixed text) for the
 * duplicate check. */
static void ws_push_part(WsParser *p, WsPart part) {
  ws_parts_push(&p->parts, part);
  ws_names_add(&p->names, part.name);
}

static const WsToken *ws_try_consume(WsParser *p, int type) {
  if (p->index >= p->tokens->len) return NULL;
  const WsToken *token = &p->tokens->items[p->index];
  if (token->type != type) return NULL;
  p->index++;
  return token;
}

static ScrStr *ws_consume_text(WsParser *p) {
  ScrStr *out = scr_str_new("", 0);
  for (;;) {
    const WsToken *token = NULL;
    if (p->index < p->tokens->len) token = &p->tokens->items[p->index];
    if (token == NULL || (token->type != TK_CHAR && token->type != TK_ESCAPED_CHAR)) break;
    ScrStr *next = scr_str_concat(out, token->value);
    scr_str_release(out);
    out = next;
    p->index++;
  }
  return out;
}

static bool ws_consume_required(WsParser *p, int type) {
  if (ws_try_consume(p, type) != NULL) return true;
  ws_pattern_error();
  return false;
}

static void ws_maybe_add_pending_fixed(WsParser *p) {
  if (p->pending->len == 0) return;
  WsPart part;
  memset(&part, 0, sizeof part);
  part.type = WP_FIXED;
  part.value = ws_parser_encode(p, p->pending);
  part.name = scr_str_new("", 0);
  part.prefix = scr_str_new("", 0);
  part.suffix = scr_str_new("", 0);
  part.modifier = WM_NONE;
  ws_push_part(p, part);
  scr_str_release(p->pending);
  p->pending = scr_str_new("", 0);
}

static const WsToken *ws_try_consume_regexp_or_wildcard(WsParser *p, const WsToken *name) {
  const WsToken *token = ws_try_consume(p, TK_REGEXP);
  if (token != NULL) return token;
  if (name != NULL) return NULL;
  return ws_try_consume(p, TK_ASTERISK);
}

static int ws_modifier_of(const WsToken *token) {
  if (token == NULL) return WM_NONE;
  if (token->type == TK_ASTERISK) return WM_ZERO_OR_MORE;
  if (token->type != TK_OTHER_MODIFIER) return WM_NONE;
  return token->value->data[0] == '+' ? WM_ONE_OR_MORE : WM_OPTIONAL;
}

static const WsToken *ws_try_consume_modifier(WsParser *p) {
  if (p->index >= p->tokens->len) return NULL;
  int type = p->tokens->items[p->index].type;
  if (type == TK_OTHER_MODIFIER || type == TK_ASTERISK) return &p->tokens->items[p->index++];
  return NULL;
}

/* Add one part per the standard's algorithm. false with a TypeError
 * pending (a duplicate group name). */
static bool ws_add_part(WsParser *p, ScrStr *prefix /* owned */, const WsToken *name,
                        const WsToken *regexp_or_wildcard, ScrStr *suffix /* owned */,
                        const WsToken *modifier) {
  int mod = ws_modifier_of(modifier);
  if (name == NULL && regexp_or_wildcard == NULL && mod == WM_NONE) {
    /* a `{foo}` grouping: it joins the pending fixed text */
    ScrStr *next = scr_str_concat(p->pending, prefix);
    scr_str_release(p->pending);
    p->pending = next;
    scr_str_release(prefix);
    scr_str_release(suffix);
    return true;
  }
  ws_maybe_add_pending_fixed(p);
  if (name == NULL && regexp_or_wildcard == NULL) {
    /* a `{foo}?` grouping: fixed text with a modifier */
    if (prefix->len == 0) {
      scr_str_release(prefix);
      scr_str_release(suffix);
      return true;
    }
    WsPart part;
    memset(&part, 0, sizeof part);
    part.type = WP_FIXED;
    part.value = ws_parser_encode(p, prefix);
    part.name = scr_str_new("", 0);
    part.prefix = scr_str_new("", 0);
    part.suffix = scr_str_new("", 0);
    part.modifier = mod;
    ws_push_part(p, part);
    scr_str_release(prefix);
    scr_str_release(suffix);
    return true;
  }
  ScrStr *regexp_value;
  int type;
  if (regexp_or_wildcard == NULL) {
    /* the segment wildcard, compared by identity against the fragment */
    regexp_value = NULL;
    type = WP_SEGMENT;
  } else if (regexp_or_wildcard->type == TK_ASTERISK) {
    regexp_value = NULL;
    type = WP_FULL;
  } else {
    regexp_value = scr_str_retain(regexp_or_wildcard->value);
    type = WP_REGEXP;
  }
  ScrStr *name_value;
  if (name != NULL) {
    name_value = scr_str_retain(name->value);
  } else {
    char digits[32];
    int n = snprintf(digits, sizeof digits, "%zu", p->next_numeric++);
    name_value = scr_str_new(digits, (size_t)n);
  }
  if (ws_names_contains(&p->names, name_value)) {
    scr_str_release(name_value);
    if (regexp_value != NULL) scr_str_release(regexp_value);
    scr_str_release(prefix);
    scr_str_release(suffix);
    ws_pattern_error();
    return false;
  }
  WsPart part;
  memset(&part, 0, sizeof part);
  part.type = type;
  part.value = regexp_value != NULL ? regexp_value : scr_str_new("", 0);
  part.name = name_value;
  part.prefix = ws_parser_encode(p, prefix);
  part.suffix = ws_parser_encode(p, suffix);
  part.modifier = mod;
  ws_push_part(p, part);
  scr_str_release(prefix);
  scr_str_release(suffix);
  return true;
}

/* Parse a pattern string into parts (strict tokens). false with a
 * TypeError pending. */
static bool ws_parse_pattern(WsParser *p) {
  for (;;) {
    const WsToken *char_token = ws_try_consume(p, TK_CHAR);
    const WsToken *name_token = ws_try_consume(p, TK_NAME);
    const WsToken *rx = ws_try_consume_regexp_or_wildcard(p, name_token);
    if (name_token != NULL || rx != NULL) {
      ScrStr *prefix = char_token != NULL ? scr_str_retain(char_token->value) : scr_str_new("", 0);
      if (prefix->len > 0 &&
          !(p->prefix_char[0] != '\0' && prefix->len == 1 && prefix->data[0] == p->prefix_char[0])) {
        ScrStr *next = scr_str_concat(p->pending, prefix);
        scr_str_release(p->pending);
        p->pending = next;
        scr_str_release(prefix);
        prefix = scr_str_new("", 0);
      }
      ws_maybe_add_pending_fixed(p);
      const WsToken *modifier = ws_try_consume_modifier(p);
      if (!ws_add_part(p, prefix, name_token, rx, scr_str_new("", 0), modifier)) return false;
      continue;
    }
    const WsToken *fixed = char_token;
    if (fixed == NULL) fixed = ws_try_consume(p, TK_ESCAPED_CHAR);
    if (fixed != NULL) {
      ScrStr *next = scr_str_concat(p->pending, fixed->value);
      scr_str_release(p->pending);
      p->pending = next;
      continue;
    }
    const WsToken *open = ws_try_consume(p, TK_OPEN);
    if (open != NULL) {
      ScrStr *prefix = ws_consume_text(p);
      const WsToken *group_name = ws_try_consume(p, TK_NAME);
      const WsToken *group_rx = ws_try_consume_regexp_or_wildcard(p, group_name);
      ScrStr *suffix = ws_consume_text(p);
      if (!ws_consume_required(p, TK_CLOSE)) {
        scr_str_release(prefix);
        scr_str_release(suffix);
        return false;
      }
      const WsToken *modifier = ws_try_consume_modifier(p);
      if (!ws_add_part(p, prefix, group_name, group_rx, suffix, modifier)) return false;
      continue;
    }
    ws_maybe_add_pending_fixed(p);
    if (!ws_consume_required(p, TK_END)) return false;
    break;
  }
  return !scr_exc_pending();
}

/* ── the regular expression ─────────────────────────────────────────── */

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} WsBuf;

static void ws_buf_add(WsBuf *b, const char *text, size_t n) {
  if (b->len + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap : 64;
    while (cap < b->len + n + 1) cap *= 2;
    char *grown = realloc(b->data, cap);
    if (grown == NULL) scr_trap("scriptc: out of memory\n");
    b->data = grown;
    b->cap = cap;
  }
  memcpy(b->data + b->len, text, n);
  b->len += n;
  b->data[b->len] = '\0';
}

static void ws_buf_str(WsBuf *b, const char *text) { ws_buf_add(b, text, strlen(text)); }

static void ws_buf_scr(WsBuf *b, const ScrStr *s) { ws_buf_add(b, s->data, s->len); }

static ScrStr *ws_buf_finish(WsBuf *b) {
  ScrStr *out = scr_str_new(b->data != NULL ? b->data : "", b->len);
  free(b->data);
  memset(b, 0, sizeof *b);
  return out;
}

/* Append `input` with the standard's regexp metacharacters escaped. */
static void ws_buf_add_escaped(WsBuf *b, ScrStr *input) {
  for (size_t i = 0; i < input->len; i++) {
    char c = input->data[i];
    if (strchr(".+*?^${}()[]|/\\", c) != NULL) ws_buf_add(b, "\\", 1);
    ws_buf_add(b, &c, 1);
  }
}

static const char *ws_modifier_string(int modifier) {
  switch (modifier) {
  case WM_OPTIONAL: return "?";
  case WM_ZERO_OR_MORE: return "*";
  case WM_ONE_OR_MORE: return "+";
  default: return "";
  }
}

/* "[^<delimiter>]+?" — the segment wildcard for the component's options. */
static ScrStr *ws_segment_wildcard(const char *delimiter) {
  WsBuf b = {0};
  ws_buf_str(&b, "[^");
  ScrStr *del = scr_str_new(delimiter, strlen(delimiter));
  ws_buf_add_escaped(&b, del);
  scr_str_release(del);
  ws_buf_str(&b, "]+?");
  return ws_buf_finish(&b);
}

/* Generate the anchored regular expression and the group-name list. */
static bool ws_generate_regex(WsParser *p, ScrStr **source /* +1 */, ScrStr ***names /* owned */,
                              size_t *names_len, bool *has_regexp) {
  ScrStr *wildcard = ws_segment_wildcard(p->delimiter);
  WsBuf b = {0};
  ScrStr **list = NULL;
  size_t len = 0, cap = 0;
  *has_regexp = false;
  ws_buf_str(&b, "^");
  for (size_t i = 0; i < p->parts.len; i++) {
    const WsPart *part = &p->parts.items[i];
    if (part->type == WP_FIXED) {
      if (part->modifier == WM_NONE) {
        ws_buf_add_escaped(&b, part->value);
      } else {
        ws_buf_str(&b, "(?:");
        ws_buf_add_escaped(&b, part->value);
        ws_buf_str(&b, ")");
        ws_buf_str(&b, ws_modifier_string(part->modifier));
      }
      continue;
    }
    if (part->type == WP_REGEXP) *has_regexp = true;
    if (len == cap) {
      cap = cap ? cap * 2 : 8;
      list = realloc(list, cap * sizeof *list);
      if (list == NULL) scr_trap("scriptc: out of memory\n");
    }
    list[len++] = scr_str_retain(part->name);
    ScrStr *value = part->type == WP_SEGMENT ? scr_str_retain(wildcard)
                    : part->type == WP_FULL  ? scr_str_new(".*", 2)
                                             : scr_str_retain(part->value);
    bool empty_affix = part->prefix->len == 0 && part->suffix->len == 0;
    bool simple_modifier = part->modifier == WM_NONE || part->modifier == WM_OPTIONAL;
    if (empty_affix) {
      if (simple_modifier) {
        ws_buf_str(&b, "(");
        ws_buf_scr(&b, value);
        ws_buf_str(&b, ")");
        ws_buf_str(&b, ws_modifier_string(part->modifier));
      } else {
        ws_buf_str(&b, "((?:");
        ws_buf_scr(&b, value);
        ws_buf_str(&b, ")");
        ws_buf_str(&b, ws_modifier_string(part->modifier));
        ws_buf_str(&b, ")");
      }
    } else if (simple_modifier) {
      ws_buf_str(&b, "(?:");
      ws_buf_add_escaped(&b, part->prefix);
      ws_buf_str(&b, "(");
      ws_buf_scr(&b, value);
      ws_buf_str(&b, ")");
      ws_buf_add_escaped(&b, part->suffix);
      ws_buf_str(&b, ")");
      ws_buf_str(&b, ws_modifier_string(part->modifier));
    } else {
      ws_buf_str(&b, "(?:");
      ws_buf_add_escaped(&b, part->prefix);
      ws_buf_str(&b, "((?:");
      ws_buf_scr(&b, value);
      ws_buf_str(&b, ")(?:");
      ws_buf_add_escaped(&b, part->suffix);
      ws_buf_add_escaped(&b, part->prefix);
      ws_buf_str(&b, "(?:");
      ws_buf_scr(&b, value);
      ws_buf_str(&b, "))*)"); /* close the inner value, repeat group, capture */
      ws_buf_add_escaped(&b, part->suffix);
      ws_buf_str(&b, ")");
      if (part->modifier == WM_ZERO_OR_MORE) ws_buf_str(&b, "?");
    }
    scr_str_release(value);
  }
  scr_str_release(wildcard);
  ws_buf_str(&b, "$");
  *source = ws_buf_finish(&b);
  *names = list;
  *names_len = len;
  return true;
}

/* ── components ─────────────────────────────────────────────────────── */

typedef struct {
  ScrStr *pattern; /* the component's pattern string, owned */
  ScrStr *literal; /* the pattern's canonicalized text for properties */
  ScrRegex *regex; /* owned */
  ScrStr **names;  /* owned group names, in capture order */
  size_t names_len;
  bool has_regexp;
} WsComponent;

static void ws_component_init(WsComponent *c) {
  memset(c, 0, sizeof *c);
  c->pattern = scr_str_new("", 0);
  c->literal = scr_str_new("", 0);
}

static void ws_component_free(WsComponent *c) {
  scr_str_release(c->pattern);
  scr_str_release(c->literal);
  if (c->regex != NULL) scr_regex_release(c->regex);
  for (size_t i = 0; i < c->names_len; i++) scr_str_release(c->names[i]);
  free(c->names);
  memset(c, 0, sizeof *c);
}

/* Compile `text` as one component pattern. false with an exception
 * pending (the standard's TypeError for an invalid pattern or regexp). */
static bool ws_compile(WsComponent *c, ScrStr *text, const char *delimiter, const char *prefix_char,
                       bool fold_case, bool ignore_case) {
  WsTokens tokens = {NULL, 0, 0};
  if (!ws_tokenize(text, true, &tokens)) return false;
  WsParser parser;
  ws_parser_init(&parser, &tokens, delimiter, prefix_char, fold_case);
  bool ok = ws_parse_pattern(&parser);
  ScrStr *source = NULL;
  ScrStr **names = NULL;
  size_t names_len = 0;
  bool has_regexp = false;
  if (ok) ok = ws_generate_regex(&parser, &source, &names, &names_len, &has_regexp);
  if (ok) {
    /* The standard compiles every component with the `v` flag (Unicode sets):
     * custom character classes get property escapes and set operations, as
     * Node's URLPattern does. */
    ScrStr *flags = scr_str_new(ignore_case ? "iv" : "v", ignore_case ? 2 : 1);
    ScrRegex *regex = scr_regex_new(source, flags);
    scr_str_release(flags);
    if (regex == NULL) {
      /* the engine's SyntaxError becomes the standard's TypeError */
      scr_exc_clear();
      ws_pattern_error();
      ok = false;
    } else {
      scr_str_release(c->pattern);
      c->pattern = scr_str_retain(text);
      scr_str_release(c->literal);
      c->literal = fold_case ? ws_str_lower(text) : scr_str_retain(text);
      if (c->regex != NULL) scr_regex_release(c->regex);
      c->regex = regex;
      for (size_t i = 0; i < c->names_len; i++) scr_str_release(c->names[i]);
      free(c->names);
      c->names = names;
      c->names_len = names_len;
      c->has_regexp = has_regexp;
      names = NULL;
    }
  }
  if (source != NULL) scr_str_release(source);
  if (names != NULL) {
    for (size_t i = 0; i < names_len; i++) scr_str_release(names[i]);
    free(names);
  }
  ws_parser_free(&parser);
  ws_tokens_free(&tokens);
  return ok;
}

/* ── the handle ──────────────────────────────────────────────────────── */

typedef struct ScrUrlPattern {
  size_t rc;
  WsComponent protocol, username, password, hostname, port, pathname, search, hash;
  bool ignore_case;
} ScrUrlPattern;

static void *ws_retain_v(void *p) {
  ((ScrUrlPattern *)p)->rc++;
  return p;
}

static void ws_release_v(void *p) {
  ScrUrlPattern *pattern = p;
  if (pattern == NULL || --pattern->rc > 0) return;
  ws_component_free(&pattern->protocol);
  ws_component_free(&pattern->username);
  ws_component_free(&pattern->password);
  ws_component_free(&pattern->hostname);
  ws_component_free(&pattern->port);
  ws_component_free(&pattern->pathname);
  ws_component_free(&pattern->search);
  ws_component_free(&pattern->hash);
  free(pattern);
}

bool scr_urlpattern_is(const ScrDyn *value) {
  return value != NULL && value->kind == SCR_DYN_HANDLE &&
         value->v.handle.tag == SCR_DYNH_URL_PATTERN;
}


/* ── constructor strings and component records ─────────────────────── */

typedef struct {
  ScrStr *protocol, *username, *password, *hostname, *port, *pathname, *search, *hash;
} WsInit;

static void ws_init_free(WsInit *init) {
  scr_str_release(init->protocol);
  scr_str_release(init->username);
  scr_str_release(init->password);
  scr_str_release(init->hostname);
  scr_str_release(init->port);
  scr_str_release(init->pathname);
  scr_str_release(init->search);
  scr_str_release(init->hash);
  memset(init, 0, sizeof *init);
}

static ScrStr *ws_slice(const ScrStr *input, size_t from, size_t to) {
  if (to < from) to = from;
  return scr_str_new(input->data + from, to - from);
}

static bool ws_scheme_is(const ScrStr *scheme, const char *want) {
  return scheme->len == strlen(want) && memcmp(scheme->data, want, scheme->len) == 0;
}

static bool ws_is_special_scheme(const ScrStr *scheme) {
  return ws_scheme_is(scheme, "http") || ws_scheme_is(scheme, "https") ||
         ws_scheme_is(scheme, "ws") || ws_scheme_is(scheme, "wss") || ws_scheme_is(scheme, "ftp") ||
         ws_scheme_is(scheme, "file");
}

enum { WC_INIT, WC_PROTOCOL, WC_AUTHORITY, WC_USERNAME, WC_PASSWORD, WC_HOSTNAME, WC_PORT,
       WC_PATHNAME, WC_SEARCH, WC_HASH, WC_DONE };

/* The constructor string parser: the standard's algorithm over lenient
 * tokens. Components are recorded as the input text between separators;
 * pattern syntax inside a component stays text until the component is
 * compiled. */
typedef struct {
  ScrStr *input;
  const WsTokens *tokens;
  WsInit *out;
  size_t token_index;
  size_t token_increment;
  size_t component_start;
  size_t group_depth;
  size_t ipv6_depth;
  bool protocol_special;
  int state;
} WsCtor;

static const WsToken *ws_ctor_safe(const WsCtor *c, size_t index) {
  if (index < c->tokens->len) return &c->tokens->items[index];
  return &c->tokens->items[c->tokens->len - 1];
}

/* The component string: the input text from the component's first token to
 * the current one. */
static ScrStr *ws_ctor_component_string(const WsCtor *c) {
  const WsToken *end = ws_ctor_safe(c, c->token_index);
  const WsToken *start = ws_ctor_safe(c, c->component_start);
  return ws_slice(c->input, start->pos, end->pos);
}

static ScrStr **ws_ctor_field(WsInit *init, int state) {
  switch (state) {
  case WC_PROTOCOL: return &init->protocol;
  case WC_USERNAME: return &init->username;
  case WC_PASSWORD: return &init->password;
  case WC_HOSTNAME: return &init->hostname;
  case WC_PORT: return &init->port;
  case WC_PATHNAME: return &init->pathname;
  case WC_SEARCH: return &init->search;
  case WC_HASH: return &init->hash;
  default: return NULL;
  }
}

/* The standard's change state: record the finishing component's text, fill
 * the defaults a later component implies, and restart the current component
 * at the token after the separator. */
static void ws_ctor_change_state(WsCtor *c, int new_state, size_t skip) {
  if (c->state != WC_INIT && c->state != WC_AUTHORITY && c->state != WC_DONE) {
    ScrStr **field = ws_ctor_field(c->out, c->state);
    if (field != NULL) {
      scr_str_release(*field);
      *field = ws_ctor_component_string(c);
    }
  }
  if (c->state != WC_INIT && new_state != WC_DONE) {
    bool from_userinfo = c->state == WC_PROTOCOL || c->state == WC_AUTHORITY ||
                         c->state == WC_USERNAME || c->state == WC_PASSWORD;
    bool to_later = new_state == WC_PORT || new_state == WC_PATHNAME || new_state == WC_SEARCH ||
                    new_state == WC_HASH;
    if (from_userinfo && to_later && c->out->hostname == NULL)
      c->out->hostname = scr_str_new("", 0);
    bool from_before_pathname =
        from_userinfo || c->state == WC_HOSTNAME || c->state == WC_PORT;
    if (from_before_pathname && (new_state == WC_SEARCH || new_state == WC_HASH) &&
        c->out->pathname == NULL)
      c->out->pathname =
          c->protocol_special ? scr_str_new("/", 1) : scr_str_new("", 0);
    if ((from_before_pathname || c->state == WC_PATHNAME) && new_state == WC_HASH &&
        c->out->search == NULL)
      c->out->search = scr_str_new("", 0);
  }
  c->state = new_state;
  c->token_index += skip;
  c->component_start = c->token_index;
  c->token_increment = 0;
}

static void ws_ctor_rewind(WsCtor *c) {
  c->token_index = c->component_start;
  c->token_increment = 0;
}

/* A pattern-syntax character of the given spelling: an escaped character
 * spells its escaped byte, so "\?" is a literal and not a separator. */
static bool ws_ctor_char_is(const WsCtor *c, size_t index, const char *value) {
  const WsToken *token = ws_ctor_safe(c, index);
  if (!ws_scheme_is(token->value, value)) return false;
  return token->type == TK_CHAR || token->type == TK_ESCAPED_CHAR ||
         token->type == TK_INVALID_CHAR;
}

static bool ws_ctor_protocol_suffix(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, ":");
}

static bool ws_ctor_authority_slashes(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index + 1, "/") &&
         ws_ctor_char_is(c, c->token_index + 2, "/");
}

static bool ws_ctor_identity_terminator(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, "@");
}

static bool ws_ctor_password_prefix(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, ":");
}

static bool ws_ctor_port_prefix(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, ":");
}

static bool ws_ctor_pathname_start(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, "/");
}

static bool ws_ctor_hash_prefix(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, "#");
}

static bool ws_ctor_ipv6_open(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, "[");
}

static bool ws_ctor_ipv6_close(const WsCtor *c) {
  return ws_ctor_char_is(c, c->token_index, "]");
}

/* A '?' separated from pattern syntax: the character itself, or the "?"
 * modifier when it does not follow a part it could modify. */
static bool ws_ctor_search_prefix(const WsCtor *c) {
  if (ws_ctor_char_is(c, c->token_index, "?")) return true;
  const WsToken *token = ws_ctor_safe(c, c->token_index);
  if (!ws_scheme_is(token->value, "?")) return false;
  if (c->token_index == 0) return true;
  const WsToken *previous = ws_ctor_safe(c, c->token_index - 1);
  if (previous->type == TK_NAME || previous->type == TK_REGEXP || previous->type == TK_CLOSE ||
      previous->type == TK_ASTERISK)
    return false;
  return true;
}

/* Whether the protocol component's pattern matches a special scheme: the
 * compiled pattern against each of them, so wildcards and groups count. */
static bool ws_ctor_compute_special(WsCtor *c) {
  ScrStr *text = ws_ctor_component_string(c);
  WsComponent component;
  ws_component_init(&component);
  bool ok = ws_compile(&component, text, "", "", true, false);
  scr_str_release(text);
  if (!ok) {
    ws_component_free(&component);
    return false;
  }
  static const char *const schemes[] = {"http", "https", "ws", "wss", "ftp", "file"};
  bool special = false;
  for (size_t i = 0; i < sizeof schemes / sizeof schemes[0] && !special; i++) {
    ScrStr *probe = scr_str_new(schemes[i], strlen(schemes[i]));
    ScrArr *match = scr_regex_exec(probe, component.regex);
    scr_str_release(probe);
    if (match != NULL) {
      special = true;
      scr_arr_release(match);
    }
  }
  ws_component_free(&component);
  c->protocol_special = special;
  return true;
}

static bool ws_parse_ctor(ScrStr *input, WsInit *out) {
  WsTokens tokens = {NULL, 0, 0};
  if (!ws_tokenize(input, false, &tokens)) {
    ws_tokens_free(&tokens);
    return false;
  }
  WsCtor c = {
      .input = input,
      .tokens = &tokens,
      .out = out,
      .token_index = 0,
      .token_increment = 1,
      .component_start = 0,
      .group_depth = 0,
      .ipv6_depth = 0,
      .protocol_special = false,
      .state = WC_INIT,
  };
  bool ok = true;
  while (c.token_index < tokens.len) {
    c.token_increment = 1;
    const WsToken *token = &tokens.items[c.token_index];
    if (token->type == TK_END) {
      if (c.state == WC_INIT) {
        /* A relative constructor string: hash, search or pathname. */
        ws_ctor_rewind(&c);
        if (ws_ctor_hash_prefix(&c)) {
          ws_ctor_change_state(&c, WC_HASH, 1);
        } else if (ws_ctor_search_prefix(&c)) {
          ws_ctor_change_state(&c, WC_SEARCH, 1);
        } else {
          ws_ctor_change_state(&c, WC_PATHNAME, 0);
        }
        c.token_index += c.token_increment;
        continue;
      }
      if (c.state == WC_AUTHORITY) {
        /* No "@": there is no username or password. */
        ws_ctor_rewind(&c);
        c.state = WC_HOSTNAME;
        c.token_index += c.token_increment;
        continue;
      }
      ws_ctor_change_state(&c, WC_DONE, 0);
      break;
    }
    if (token->type == TK_OPEN) {
      c.group_depth++;
      c.token_index += c.token_increment;
      continue;
    }
    if (c.group_depth > 0) {
      if (token->type == TK_CLOSE) c.group_depth--;
      c.token_index += c.token_increment;
      continue;
    }
    switch (c.state) {
    case WC_INIT:
      if (ws_ctor_protocol_suffix(&c)) {
        ws_ctor_rewind(&c);
        c.state = WC_PROTOCOL;
      }
      break;
    case WC_PROTOCOL:
      if (ws_ctor_protocol_suffix(&c)) {
        if (!ws_ctor_compute_special(&c)) {
          ok = false;
          break;
        }
        int next = WC_PATHNAME;
        size_t skip = 1;
        if (ws_ctor_authority_slashes(&c)) {
          next = WC_AUTHORITY;
          skip = 3;
        } else if (c.protocol_special) {
          next = WC_AUTHORITY;
        }
        ws_ctor_change_state(&c, next, skip);
      }
      break;
    case WC_AUTHORITY:
      if (ws_ctor_identity_terminator(&c)) {
        ws_ctor_rewind(&c);
        c.state = WC_USERNAME;
      } else if (ws_ctor_pathname_start(&c) || ws_ctor_search_prefix(&c) ||
                 ws_ctor_hash_prefix(&c)) {
        ws_ctor_rewind(&c);
        c.state = WC_HOSTNAME;
      }
      break;
    case WC_USERNAME:
      if (ws_ctor_password_prefix(&c)) {
        ws_ctor_change_state(&c, WC_PASSWORD, 1);
      } else if (ws_ctor_identity_terminator(&c)) {
        ws_ctor_change_state(&c, WC_HOSTNAME, 1);
      }
      break;
    case WC_PASSWORD:
      if (ws_ctor_identity_terminator(&c)) ws_ctor_change_state(&c, WC_HOSTNAME, 1);
      break;
    case WC_HOSTNAME:
      if (ws_ctor_ipv6_open(&c)) {
        c.ipv6_depth++;
      } else if (ws_ctor_ipv6_close(&c)) {
        if (c.ipv6_depth > 0) c.ipv6_depth--;
      } else if (ws_ctor_port_prefix(&c) && c.ipv6_depth == 0) {
        ws_ctor_change_state(&c, WC_PORT, 1);
      } else if (ws_ctor_pathname_start(&c)) {
        ws_ctor_change_state(&c, WC_PATHNAME, 0);
      } else if (ws_ctor_search_prefix(&c)) {
        ws_ctor_change_state(&c, WC_SEARCH, 1);
      } else if (ws_ctor_hash_prefix(&c)) {
        ws_ctor_change_state(&c, WC_HASH, 1);
      }
      break;
    case WC_PORT:
      if (ws_ctor_pathname_start(&c)) {
        ws_ctor_change_state(&c, WC_PATHNAME, 0);
      } else if (ws_ctor_search_prefix(&c)) {
        ws_ctor_change_state(&c, WC_SEARCH, 1);
      } else if (ws_ctor_hash_prefix(&c)) {
        ws_ctor_change_state(&c, WC_HASH, 1);
      }
      break;
    case WC_PATHNAME:
      if (ws_ctor_search_prefix(&c)) {
        ws_ctor_change_state(&c, WC_SEARCH, 1);
      } else if (ws_ctor_hash_prefix(&c)) {
        ws_ctor_change_state(&c, WC_HASH, 1);
      }
      break;
    case WC_SEARCH:
      if (ws_ctor_hash_prefix(&c)) ws_ctor_change_state(&c, WC_HASH, 1);
      break;
    default:
      break;
    }
    if (!ok || scr_exc_pending()) {
      ok = false;
      break;
    }
    c.token_index += c.token_increment;
  }
  ws_tokens_free(&tokens);
  if (ok && out->hostname != NULL && out->port == NULL) out->port = scr_str_new("", 0);
  return ok;
}

/* Strip a leading component marker ('?' or '#' on search and hash). */
static ScrStr *ws_strip_marker(ScrStr *value, char marker) {
  if (value->len > 0 && value->data[0] == marker)
    return scr_str_new(value->data + 1, value->len - 1);
  return scr_str_retain(value);
}

/* A protocol read carries its trailing ':'. */
static ScrStr *ws_strip_protocol(ScrStr *value) {
  if (value->len > 0 && value->data[value->len - 1] == ':')
    return scr_str_new(value->data, value->len - 1);
  return scr_str_retain(value);
}

static bool ws_read_field(const ScrDyn *object, const char *name, ScrStr **out) {
  /* One member of the dictionary: an ordinary property get, so a component
   * behind a getter answers the value its getter returns (the standard reads
   * the record's components with Get, not as own data properties), and only
   * a string is a component. Every other value — a number, a boolean, an
   * object with a toString, a boxed String, a Symbol — is ignored without a
   * conversion, as Node ignores it. Owned result; *out keeps its prior value
   * for a member the record does not spell. */
  ScrDyn *value = scr_dyn_obj_read(object, name, strlen(name));
  if (value == NULL) return false;
  if (value->kind == SCR_DYN_STR) *out = scr_str_retain(value->v.str);
  scr_dyn_release(value);
  return true;
}

/* Whether the value is an object a WebIDL dictionary conversion reads: every
 * object kind answers the member gets (a native URL through its class
 * getters, a Proxy through its traps, an array or function through
 * Object.prototype), while a primitive does not. */
static bool ws_is_record_input(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_FUNC:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROMISE:
  case SCR_DYN_PROXY:
  case SCR_DYN_TYPED_REF:
    return true;
  default:
    return false;
  }
}

static bool ws_is_nullish(const ScrDyn *value) {
  return value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL;
}

static void ws_invalid_arg_type(const char *message) {
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, strlen(message), "ERR_INVALID_ARG_TYPE");
}

/* The dictionary's view: a typed reference (a compiled record held in an
 * untyped array or slot) materializes to its own-field snapshot; every other
 * object answers the gets itself. NULL when the value is not an object;
 * `*snapshot` then holds the +1 view the caller releases. */
static ScrDyn *ws_object_view(ScrDyn *value, ScrDyn **snapshot) {
  *snapshot = NULL;
  if (value->kind == SCR_DYN_TYPED_REF) {
    *snapshot = scr_dyn_typed_ref_materialize(value);
    return *snapshot;
  }
  return ws_is_record_input(value) ? value : NULL;
}

/* The URL standard's percent-encode sets for a special URL's components.
 * Every non-ASCII byte and the C0 controls are always encoded; these list
 * the ASCII characters each component additionally encodes. */
#define WS_PATH_ENCODE "\"#<>?`{}"
#define WS_QUERY_ENCODE "\"#<>"
#define WS_FRAGMENT_ENCODE "\"<>`"
#define WS_USERINFO_ENCODE "\"#/:;<=>?@[\\]^`{|}"

enum { WF_PROTOCOL, WF_USERNAME, WF_PASSWORD, WF_HOSTNAME, WF_PORT, WF_PATHNAME, WF_SEARCH,
       WF_HASH };

static ScrStr *ws_percent_encode(const ScrStr *value, const char *encode_set) {
  static const char hex[] = "0123456789ABCDEF";
  WsBuf b = {0};
  for (size_t i = 0; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if (c <= 0x20 || c >= 0x7f || strchr(encode_set, c) != NULL) {
      char escaped[3] = {'%', hex[c >> 4], hex[c & 15]};
      ws_buf_add(&b, escaped, 3);
    } else {
      ws_buf_add(&b, value->data + i, 1);
    }
  }
  return ws_buf_finish(&b);
}

static ScrStr *ws_str_join(const char *prefix, const ScrStr *value, const char *suffix) {
  WsBuf b = {0};
  if (prefix != NULL) ws_buf_str(&b, prefix);
  if (value != NULL) ws_buf_scr(&b, value);
  if (suffix != NULL) ws_buf_str(&b, suffix);
  return ws_buf_finish(&b);
}

/* Parse a URL, answering NULL and clearing the parser's throw when the
 * input is invalid: every caller turns that into a TypeError. */
static ScrUrl *ws_parse_or_null(ScrStr *text) {
  ScrUrl *url = scr_url_new(text);
  if (url == NULL) scr_exc_clear();
  return url;
}

static ScrStr *ws_strip_one(ScrStr *value, char marker, bool leading) {
  if (leading) {
    if (value->len > 0 && value->data[0] == marker)
      return scr_str_new(value->data + 1, value->len - 1);
  } else if (value->len > 0 && value->data[value->len - 1] == marker) {
    return scr_str_new(value->data, value->len - 1);
  }
  return scr_str_retain(value);
}

/* The standard's canonicalize a pathname: the value percent-encoded for a
 * special URL's path, with dot segments removed by the URL parser. A
 * relative value resolves against the base URL when there is one. */
/* The pathname's dot segments, removed by the URL parser over path text
 * (never as a URL: a component value may not contribute an authority). */
/* "." and "%2e" (case-insensitive). */
static bool ws_single_dot(const char *s, size_t n) {
  if (n == 1 && s[0] == '.') return true;
  return n == 3 && s[0] == '%' && s[1] == '2' && (s[2] == 'e' || s[2] == 'E');
}

/* ".." in any of its four percent-encoded spellings. */
static bool ws_double_dot(const char *s, size_t n) {
  if (n == 2 && s[0] == '.' && s[1] == '.') return true;
  if (n == 4 && s[0] == '.' && s[1] == '%' && s[2] == '2' && (s[3] == 'e' || s[3] == 'E'))
    return true;
  if (n == 4 && s[0] == '%' && s[1] == '2' && (s[2] == 'e' || s[2] == 'E') && s[3] == '.')
    return true;
  if (n == 6 && s[0] == '%' && s[1] == '2' && (s[2] == 'e' || s[2] == 'E') && s[3] == '%' &&
      s[4] == '2' && (s[5] == 'e' || s[5] == 'E'))
    return true;
  return false;
}

/* The URL parser's path state over path text that starts with "/": "." and
 * ".." segments (in their percent-encoded spellings too) resolve, and every
 * other byte — a backslash included — stays literal. An empty result is the
 * root path "/", as the serializer answers for a special URL. */
static ScrStr *ws_dot_segments(const ScrStr *path) {
  if (path->len == 0) return scr_str_new("", 0);
  size_t cap = 8;
  size_t len = 0;
  struct {
    const char *data;
    size_t len;
  } *segments = malloc(cap * sizeof *segments);
  if (segments == NULL) scr_trap("scriptc: out of memory\n");
  size_t at = path->data[0] == '/' ? 1 : 0;
  size_t start = at;
  for (;;) {
    bool end = at >= path->len;
    if (!end && path->data[at] != '/') {
      at++;
      continue;
    }
    const char *segment = path->data + start;
    size_t n = at - start;
    bool append = true;
    bool empty = false;
    if (ws_double_dot(segment, n)) {
      /* a ".." that ends the path leaves the directory it entered, whose
       * trailing slash is part of the result ("/a/b/.." is "/a/") */
      append = end;
      empty = end;
      if (len > 0) len--;
    } else if (ws_single_dot(segment, n)) {
      /* only a "." that ends the path adds its empty segment */
      append = end;
      empty = end;
    }
    if (append) {
      if (len == cap) {
        cap *= 2;
        segments = realloc(segments, cap * sizeof *segments);
        if (segments == NULL) scr_trap("scriptc: out of memory\n");
      }
      segments[len].data = empty ? "" : segment;
      segments[len].len = empty ? 0 : n;
      len++;
    }
    if (end) break;
    at++;
    start = at;
  }
  WsBuf b = {0};
  for (size_t i = 0; i < len; i++) {
    ws_buf_add(&b, "/", 1);
    ws_buf_add(&b, segments[i].data, segments[i].len);
  }
  free(segments);
  if (len == 0) ws_buf_add(&b, "/", 1);
  return ws_buf_finish(&b);
}

/* The standard's canonicalize a pathname: the value percent-encoded for a
 * special URL's path, its dot segments removed, and, when relative with a
 * base URL whose path is not opaque, prefixed with the base's directory.
 * The value is always path text; it is never parsed as a URL. */
static ScrStr *ws_path_canonicalize(ScrStr *value, ScrUrl *base) {
  if (value->len == 0) return scr_str_new("", 0);
  ScrStr *encoded = ws_percent_encode(value, WS_PATH_ENCODE);
  bool absolute = encoded->len > 0 && encoded->data[0] == '/';
  if (absolute) {
    ScrStr *out = ws_dot_segments(encoded);
    scr_str_release(encoded);
    return out;
  }
  if (base != NULL) {
    ScrStr *base_path = scr_url_pathname(base);
    if (base_path->len > 0 && base_path->data[0] == '/') {
      /* the base's directory, then the value, both as path text */
      size_t cut = base_path->len;
      while (cut > 0 && base_path->data[cut - 1] != '/') cut--;
      if (cut == 0) cut = 1;
      WsBuf b = {0};
      ws_buf_add(&b, base_path->data, cut);
      ws_buf_scr(&b, encoded);
      ScrStr *combined = ws_buf_finish(&b);
      scr_str_release(base_path);
      scr_str_release(encoded);
      ScrStr *out = ws_dot_segments(combined);
      scr_str_release(combined);
      return out;
    }
    scr_str_release(base_path);
  }
  /* A relative value with no usable base: path text with a "/-" prefix, so
   * the dot segments resolve without reaching the root, then the prefix
   * comes off. */
  WsBuf b = {0};
  ws_buf_str(&b, "/-");
  ws_buf_scr(&b, encoded);
  ScrStr *combined = ws_buf_finish(&b);
  scr_str_release(encoded);
  ScrStr *path = ws_dot_segments(combined);
  scr_str_release(combined);
  if (path == NULL) return NULL;
  ScrStr *out = path->len >= 2 ? scr_str_new(path->data + 2, path->len - 2)
                               : scr_str_new("", 0);
  scr_str_release(path);
  return out;
}

/* Whether the value is a URL scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ). */
static bool ws_valid_scheme(const ScrStr *value) {
  if (value->len == 0) return true;
  unsigned char first = (unsigned char)value->data[0];
  if (!((first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z'))) return false;
  for (size_t i = 1; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
        c == '+' || c == '-' || c == '.')
      continue;
    return false;
  }
  return true;
}

/* The standard's process <component> for init with type "url": the value
 * through the URL parser's canonicalization for that component. NULL with
 * the standard's TypeError pending. */
static ScrStr *ws_canonicalize(int field, ScrStr *value, ScrStr *protocol, ScrUrl *base) {
  switch (field) {
  case WF_PROTOCOL: {
    ScrStr *stripped = ws_strip_one(value, ':', false);
    /* the value is a scheme, never a URL that could smuggle an authority */
    if (!ws_valid_scheme(stripped)) {
      scr_str_release(stripped);
      break;
    }
    ScrStr *out = ws_str_lower(stripped);
    scr_str_release(stripped);
    return out;
  }
  case WF_USERNAME:
  case WF_PASSWORD:
    return ws_percent_encode(value, WS_USERINFO_ENCODE);
  case WF_HOSTNAME: {
    if (value->len == 0) return scr_str_new("", 0);
    /* a userinfo separator may not hide inside a host's text */
    if (memchr(value->data, '@', value->len) != NULL) break;
    ScrStr *candidate = ws_str_join("https://", value, "/");
    ScrUrl *url = ws_parse_or_null(candidate);
    scr_str_release(candidate);
    if (url != NULL) {
      /* A hostname component is host text only: a port or a query hidden in
       * it would be dropped here while the separately matched components
       * keep it, so both are the standard's TypeError. */
      ScrStr *port = scr_url_port(url);
      ScrStr *search = scr_url_search(url);
      bool host_only = port->len == 0 && search->len == 0;
      scr_str_release(port);
      scr_str_release(search);
      if (!host_only) {
        scr_url_release(url);
        break;
      }
      ScrStr *out = scr_url_hostname(url);
      scr_url_release(url);
      return out;
    }
    break;
  }
  case WF_PORT: {
    /* A port component is the URL parser's port: the leading decimal
     * digits are the port and the first other character ends it, the rest
     * not being part of the port (so "80@host" and "80?x" are port 80, and
     * "0x50" is port 0, never a hidden authority). A value without a
     * leading digit, or a port past 65535, is not a port at all. */
    if (value->len == 0) return scr_str_new("", 0);
    size_t digits = 0;
    uint64_t number = 0;
    while (digits < value->len && value->data[digits] >= '0' && value->data[digits] <= '9') {
      number = number * 10 + (uint64_t)(value->data[digits] - '0');
      if (number > 65535) break;
      digits++;
    }
    if (digits == 0 || number > 65535) break;
    /* A special scheme's default port is the empty port, as a parsed URL
     * answers it (the record's other components see the stripped value). */
    if (protocol != NULL && protocol->len > 0) {
      const char *default_port = NULL;
      if (ws_scheme_is(protocol, "http") || ws_scheme_is(protocol, "ws")) default_port = "80";
      else if (ws_scheme_is(protocol, "https") || ws_scheme_is(protocol, "wss"))
        default_port = "443";
      else if (ws_scheme_is(protocol, "ftp")) default_port = "21";
      if (default_port != NULL && strtoull(default_port, NULL, 10) == number)
        return scr_str_new("", 0);
    }
    char buf[8];
    int n = snprintf(buf, sizeof buf, "%llu", (unsigned long long)number);
    return scr_str_new(buf, (size_t)n);
  }
  case WF_PATHNAME:
    return ws_path_canonicalize(value, base);
  case WF_SEARCH: {
    ScrStr *stripped = ws_strip_one(value, '?', true);
    ScrStr *out = ws_percent_encode(stripped, WS_QUERY_ENCODE);
    scr_str_release(stripped);
    return out;
  }
  case WF_HASH: {
    ScrStr *stripped = ws_strip_one(value, '#', true);
    ScrStr *out = ws_percent_encode(stripped, WS_FRAGMENT_ENCODE);
    scr_str_release(stripped);
    return out;
  }
  default: break;
  }
  ws_type_error("Failed to construct URLPattern");
  return NULL;
}

/* The standard's "escape a pattern string": an inherited base component is
 * literal text, so the characters that would otherwise read as pattern
 * syntax are escaped. */
static ScrStr *ws_escape_pattern(ScrStr *value) {
  WsBuf b = {0};
  for (size_t i = 0; i < value->len; i++) {
    char c = value->data[i];
    if (strchr("+*?:{}()\\", c) != NULL) ws_buf_add(&b, "\\", 1);
    ws_buf_add(&b, &c, 1);
  }
  return ws_buf_finish(&b);
}

/* The index just past the pattern part that starts at `at`: a `:name`, a
 * single `*`, or a `(...)` regexp group (balanced, its escapes respected). */
static size_t ws_regexp_group_end(const ScrStr *seg, size_t at) {
  size_t i = at + 1;
  int depth = 1;
  bool in_class = false;
  while (i < seg->len && depth > 0) {
    char d = seg->data[i];
    if (d == '\\' && i + 1 < seg->len) {
      i += 2;
      continue;
    }
    if (in_class) {
      if (d == ']') in_class = false;
    } else if (d == '[') {
      in_class = true;
    } else if (d == '(') {
      depth++;
    } else if (d == ')') {
      depth--;
    }
    i++;
  }
  return i;
}

/* The index just past the pattern part that starts at `at`: a `:name` with
 * the custom regexp group that may follow it, a single `*`, or a `(...)`
 * regexp group. A name and the group that constrains it are one part — a
 * modifier after the group applies to both — so a part wrapped in braces
 * keeps the group inside them. */
static size_t ws_pattern_part_end(const ScrStr *seg, size_t at) {
  char c = seg->data[at];
  if (c == ':') {
    size_t i = at + 1;
    bool first = true;
    while (i < seg->len && ws_is_name_cp(seg->data[i], first)) {
      i++;
      first = false;
    }
    if (i < seg->len && seg->data[i] == '(') i = ws_regexp_group_end(seg, i);
    return i;
  }
  if (c == '(') return ws_regexp_group_end(seg, at);
  return at + 1;
}

/* Encode one pathname pattern segment for the URL path: its literal bytes
 * take the path percent-encode set, while a `\`-escaped pattern character
 * and a `(...)` regexp group stay exactly as written, so encoding never
 * changes what a custom class or group matches. An escaped slash is the one
 * escape that spells a separator: it keeps its fixed meaning by rendering as
 * the `/` it spells, and a pattern part right after it is wrapped in a group,
 * because at the start of a rendered segment a bare `:id+`, `*` or `(\d+)`
 * would take the shape of a segment-level part and match across segments. */
static ScrStr *ws_encode_pattern_segment(const ScrStr *seg, bool after_escaped_slash) {
  static const char hex[] = "0123456789ABCDEF";
  WsBuf b = {0};
  size_t i = 0;
  while (i < seg->len) {
    char c = seg->data[i];
    if (after_escaped_slash) {
      after_escaped_slash = false;
      if (c == ':' || c == '*' || c == '(') {
        size_t end = ws_pattern_part_end(seg, i);
        ws_buf_add(&b, "{", 1);
        ws_buf_add(&b, seg->data + i, end - i);
        ws_buf_add(&b, "}", 1);
        i = end;
        continue;
      }
    }
    if (c == '\\' && i + 1 < seg->len) {
      char next = seg->data[i + 1];
      if (next == '/') {
        /* a fixed slash: the separator it spells, with the part after it at
         * the start of the rendered segment */
        ws_buf_add(&b, "/", 1);
        after_escaped_slash = true;
        i += 2;
        continue;
      }
      /* An escape before a name character delimits the parameter name from
       * the literal suffix that follows it (`/:id\_suffix` requires the
       * suffix); before pattern syntax it is the literal spelling of the
       * character. Both must survive canonicalization: dropping the escape
       * would let the suffix join the name and widen the matcher. */
      bool ends_name = (next >= 'a' && next <= 'z') || (next >= 'A' && next <= 'Z') ||
                       (next >= '0' && next <= '9') || next == '_' || next == '$';
      if (ends_name || strchr("*+?:{}()\\", next) != NULL) {
        ws_buf_add(&b, seg->data + i, 2);
      } else {
        /* a redundant escape is dropped; the character is a literal */
        unsigned char u = (unsigned char)next;
        if (u <= 0x20 || u >= 0x7f || strchr(WS_PATH_ENCODE, u) != NULL) {
          char escaped[3] = {'%', hex[u >> 4], hex[u & 15]};
          ws_buf_add(&b, escaped, 3);
        } else {
          ws_buf_add(&b, &next, 1);
        }
      }
      i += 2;
      continue;
    }
    if (c == '(') {
      size_t start = i;
      int depth = 0;
      bool in_class = false;
      while (i < seg->len) {
        char d = seg->data[i];
        if (d == '\\' && i + 1 < seg->len) {
          i += 2;
          continue;
        }
        if (in_class) {
          if (d == ']') in_class = false;
          i++;
          continue;
        }
        if (d == '[') {
          in_class = true;
          i++;
          continue;
        }
        if (d == '(') depth++;
        else if (d == ')') {
          depth--;
          if (depth == 0) {
            i++;
            break;
          }
        }
        i++;
      }
      ws_buf_add(&b, seg->data + start, i - start);
      continue;
    }
    if (strchr("*?:{}", c) != NULL) {
      /* pattern syntax, not text an encoder may touch */
      ws_buf_add(&b, &c, 1);
      i++;
      continue;
    }
    unsigned char u = (unsigned char)c;
    if (u <= 0x20 || u >= 0x7f || strchr(WS_PATH_ENCODE, u) != NULL) {
      char escaped[3] = {'%', hex[u >> 4], hex[u & 15]};
      ws_buf_add(&b, escaped, 3);
    } else {
      ws_buf_add(&b, &c, 1);
    }
    i++;
  }
  return ws_buf_finish(&b);
}

/* Split a pathname pattern at the `/` separators outside regexp groups and
 * escapes. The returned strings are +1 and own their text. */
static ScrStr **ws_split_pattern_path(const ScrStr *value, size_t start, size_t *count) {
  ScrStr **segs = NULL;
  size_t n = 0, cap = 0;
  size_t seg_start = start;
  int depth = 0;
  bool in_class = false;
  for (size_t i = start; i <= value->len; i++) {
    bool end = i == value->len;
    if (!end) {
      char c = value->data[i];
      if (c == '\\' && i + 1 < value->len) {
        i++;
        continue;
      }
      if (depth > 0) {
        if (in_class) {
          if (c == ']') in_class = false;
          continue;
        }
        if (c == '[') {
          in_class = true;
          continue;
        }
        if (c == '(') depth++;
        else if (c == ')') depth--;
        continue;
      }
      if (c == '(') {
        depth = 1;
        continue;
      }
      if (c != '/') continue;
    }
    if (n == cap) {
      cap = cap ? cap * 2 : 8;
      segs = realloc(segs, cap * sizeof *segs);
      if (segs == NULL) scr_trap("scriptc: out of memory\n");
    }
    segs[n++] = ws_slice(value, seg_start, i);
    seg_start = i + 1;
  }
  *count = n;
  return segs;
}

/* Whether a segment is plain literal text, so "." and ".." mean what the
 * URL path parser says they mean. */
static bool ws_pattern_segment_literal(const ScrStr *seg) {
  for (size_t i = 0; i < seg->len; i++)
    if (strchr("\\*+?:{}()", seg->data[i]) != NULL) return false;
  return true;
}

/* A pathname pattern resolved against the base: a value that starts with
 * "/" keeps no directory; a relative one (the empty value reads as ".")
 * starts from the base's directory. Literal text takes the path
 * percent-encode set, while escapes and regexp groups stay as written, and
 * "."/".." segments resolve over literal segments only. */
static ScrStr *ws_canonicalize_pattern_path(ScrStr *value, ScrUrl *base) {
  ScrStr *empty_dot = NULL;
  if (value->len == 0) {
    if (base == NULL) return scr_str_new("", 0);
    empty_dot = scr_str_new(".", 1);
    value = empty_dot;
  }
  bool absolute = value->len > 0 && value->data[0] == '/';
  bool escaped_start = false;
  size_t start = absolute ? 1 : 0;
  if (!absolute && value->len > 1 && value->data[0] == '\\' && value->data[1] == '/') {
    /* the standard's first-token test: an escaped slash is the fixed "/"
     * that starts the path, so the base's directory does not apply — and
     * the part right after it is still mid-segment, so it is wrapped */
    absolute = true;
    escaped_start = true;
    start = 2;
  }
  size_t n = 0;
  ScrStr **mine = ws_split_pattern_path(value, start, &n);
  ScrStr **base_segs = NULL;
  size_t base_n = 0;
  if (!absolute && base != NULL) {
    ScrStr *base_path = scr_url_pathname(base);
    if (base_path->len > 0 && base_path->data[0] == '/') {
      size_t cut = base_path->len;
      if (base_path->data[cut - 1] != '/') {
        while (cut > 0 && base_path->data[cut - 1] != '/') cut--;
        if (cut == 0) cut = 1;
      }
      ScrStr *dir = ws_slice(base_path, 0, cut);
      /* The base's directory is literal text: escape it BEFORE the pattern's
       * own segmentation, so a metacharacter cannot hide the slash behind
       * it. An unmatched "(" would otherwise swallow the following
       * separator, shifting every segment and letting the ".." arithmetic
       * climb above the intended directory. */
      ScrStr *dir_text = ws_escape_pattern(dir);
      scr_str_release(dir);
      base_segs = ws_split_pattern_path(dir_text, 1, &base_n);
      scr_str_release(dir_text);
      /* the directory's trailing empty segment is the boundary, not a
       * component of the path */
      if (base_n > 0 && base_segs[base_n - 1]->len == 0) {
        scr_str_release(base_segs[--base_n]);
      }
    }
    scr_str_release(base_path);
  }
  ScrStr **out = calloc(n + base_n + 1, sizeof *out);
  bool *out_literal = calloc(n + base_n + 1, sizeof *out_literal);
  if (out == NULL || out_literal == NULL) scr_trap("scriptc: out of memory\n");
  size_t out_n = 0;
  for (size_t b = 0; b < base_n; b++) {
    out[out_n] = base_segs[b];
    out_literal[out_n++] = true;
  }
  for (size_t i = 0; i < n; i++) {
    ScrStr *seg = mine[i];
    bool literal = ws_pattern_segment_literal(seg);
    bool last = i == n - 1;
    if (literal && ws_single_dot(seg->data, seg->len)) {
      /* a "." ends the path with its empty directory segment */
      if (last) {
        out[out_n] = scr_str_new("", 0);
        out_literal[out_n++] = true;
      }
      scr_str_release(seg);
      continue;
    }
    if (literal && ws_double_dot(seg->data, seg->len)) {
      /* ".." ascends over a literal segment only: a segment that carries
       * pattern syntax is not a directory the path can leave, so the ".."
       * itself is dropped and the pattern stays (removing it would change
       * which URLs the pattern matches). */
      if (out_n > 0 && out_literal[out_n - 1]) scr_str_release(out[--out_n]);
      if (last) {
        out[out_n] = scr_str_new("", 0);
        out_literal[out_n++] = true;
      }
      scr_str_release(seg);
      continue;
    }
    out[out_n] = ws_encode_pattern_segment(seg, escaped_start && i == 0);
    out_literal[out_n++] = literal;
    scr_str_release(seg);
  }
  WsBuf b = {0};
  for (size_t i = 0; i < out_n; i++) {
    ws_buf_add(&b, "/", 1);
    ws_buf_scr(&b, out[i]);
    scr_str_release(out[i]);
  }
  if (out_n == 0) ws_buf_add(&b, "/", 1);
  free(out_literal);
  free(out);
  free(mine);
  free(base_segs);
  scr_str_release(empty_dot);
  return ws_buf_finish(&b);
}

/* A base URL's components fill the init's missing ones by the standard's
 * specificity rules: a component the init sets stops every later component
 * from inheriting, so a record with an explicit protocol never takes the
 * base's host or port, one with an explicit host never takes its port,
 * path, search or hash, and so on. Inherited components are escaped as
 * pattern literals; the pathname resolves against the base. A base with
 * credentials is the standard's TypeError. */
static bool ws_apply_base(WsInit *init, ScrStr *base_text) {
  ScrUrl *base = scr_url_new(base_text);
  if (base == NULL) return false;
  ScrStr *user = scr_url_username(base);
  ScrStr *pass = scr_url_password(base);
  bool has_credentials = user->len > 0 || pass->len > 0;
  scr_str_release(user);
  scr_str_release(pass);
  if (has_credentials) {
    scr_url_release(base);
    ws_type_error("Failed to construct URLPattern");
    return false;
  }
  bool has_protocol = init->protocol != NULL;
  bool has_hostname = init->hostname != NULL;
  bool has_port = init->port != NULL;
  bool has_pathname = init->pathname != NULL;
  bool has_search = init->search != NULL;
  bool has_hash = init->hash != NULL;
  if (!has_protocol) {
    ScrStr *protocol = scr_url_protocol(base);
    init->protocol = ws_strip_protocol(protocol);
    scr_str_release(protocol);
  }
  if (!has_hostname && !has_protocol) {
    ScrStr *hostname = scr_url_hostname(base);
    init->hostname = ws_escape_pattern(hostname);
    scr_str_release(hostname);
  }
  if (!has_port && !has_protocol && !has_hostname) init->port = scr_url_port(base);
  if (!has_pathname && !has_protocol && !has_hostname && !has_port) {
    ScrStr *pathname = scr_url_pathname(base);
    init->pathname = ws_escape_pattern(pathname);
    scr_str_release(pathname);
  } else if (has_pathname) {
    ScrStr *resolved = ws_canonicalize_pattern_path(init->pathname, base);
    scr_str_release(init->pathname);
    init->pathname = resolved;
  }
  if (!has_search && !has_protocol && !has_hostname && !has_port && !has_pathname) {
    ScrStr *search = scr_url_search(base);
    ScrStr *stripped = ws_strip_marker(search, '?');
    init->search = ws_escape_pattern(stripped);
    scr_str_release(stripped);
    scr_str_release(search);
  }
  if (!has_hash && !has_protocol && !has_hostname && !has_port && !has_pathname && !has_search) {
    ScrStr *hash = scr_url_hash(base);
    ScrStr *stripped = ws_strip_marker(hash, '#');
    init->hash = ws_escape_pattern(stripped);
    scr_str_release(stripped);
    scr_str_release(hash);
  }
  scr_url_release(base);
  return !scr_exc_pending();
}

/* The standard's defaults for the components a pattern left unset. */
static void ws_apply_defaults(WsInit *init, bool from_string) {
  if (init->protocol == NULL) init->protocol = scr_str_new("*", 1);
  bool special = ws_is_special_scheme(init->protocol);
  if (init->username == NULL) init->username = scr_str_new("*", 1);
  if (init->password == NULL) init->password = scr_str_new("*", 1);
  if (init->hostname == NULL) init->hostname = scr_str_new("*", 1);
  if (init->port == NULL) {
    /* A constructor string that names a host omits the port (it matches
     * the default port); a component record defaults the port to "*". */
    bool host_set = !(init->hostname->len == 1 && init->hostname->data[0] == '*');
    init->port = from_string && host_set ? scr_str_new("", 0) : scr_str_new("*", 1);
  }
  if (init->pathname == NULL) {
    /* A constructor string that names a search or hash implies an empty
     * path ("/" for a special scheme); a component record defaults the
     * pathname to "*". */
    bool later_set = from_string && ((init->search != NULL && init->search->len > 0) ||
                                     (init->hash != NULL && init->hash->len > 0));
    init->pathname = scr_str_new(later_set ? "/" : "*", 1);
  }
  if (init->search == NULL) init->search = scr_str_new("*", 1);
  if (init->hash == NULL) init->hash = scr_str_new("*", 1);
}

/* A record input's conversion state: the +1 view a typed reference
 * materializes to, and the record's own baseURL member, which the base stage
 * applies once the second argument and the options dictionary are read. */
typedef struct {
  ScrDyn *snapshot;
  ScrStr *base_field;
} WsRecord;

static void ws_record_free(WsRecord *record) {
  scr_str_release(record->base_field);
  scr_dyn_release(record->snapshot);
  memset(record, 0, sizeof *record);
}

/* The input conversion's first stage: what the input itself spells. A
 * constructor string contributes nothing yet, since parsing it needs the base
 * URL; a record input's members are read here, in the order WebIDL converts
 * them, so a throwing getter reaches the caller before the second argument's
 * type check and before the options dictionary's gets, as it does in Node. */
static bool ws_init_read_input(ScrDyn *input, bool *from_string, WsInit *out, WsRecord *record) {
  memset(out, 0, sizeof *out);
  memset(record, 0, sizeof *record);
  *from_string = false;
  if (scr_urlpattern_is(input)) {
    ScrUrlPattern *other = input->v.handle.ptr;
    out->protocol = scr_str_retain(other->protocol.pattern);
    out->username = scr_str_retain(other->username.pattern);
    out->password = scr_str_retain(other->password.pattern);
    out->hostname = scr_str_retain(other->hostname.pattern);
    out->port = scr_str_retain(other->port.pattern);
    out->pathname = scr_str_retain(other->pathname.pattern);
    out->search = scr_str_retain(other->search.pattern);
    out->hash = scr_str_retain(other->hash.pattern);
    return true;
  }
  if (input->kind == SCR_DYN_STR) {
    *from_string = true;
    return true;
  }
  if (!ws_is_record_input(input)) return true; /* undefined/null: the empty pattern */
  ScrDyn *view = ws_object_view(input, &record->snapshot);
  if (view == NULL) return false;
  /* WebIDL converts a dictionary's members in their lexicographic order,
   * so a throwing getter stops the conversion at the member the standard
   * would have read first. */
  if (!ws_read_field(view, "baseURL", &record->base_field) ||
      !ws_read_field(view, "hash", &out->hash) ||
      !ws_read_field(view, "hostname", &out->hostname) ||
      !ws_read_field(view, "password", &out->password) ||
      !ws_read_field(view, "pathname", &out->pathname) ||
      !ws_read_field(view, "port", &out->port) ||
      !ws_read_field(view, "protocol", &out->protocol) ||
      !ws_read_field(view, "search", &out->search) ||
      !ws_read_field(view, "username", &out->username))
    return false;
  if (out->protocol != NULL) {
    ScrStr *stripped = ws_strip_protocol(out->protocol);
    scr_str_release(out->protocol);
    out->protocol = stripped;
  }
  if (out->search != NULL) {
    ScrStr *stripped = ws_strip_marker(out->search, '?');
    scr_str_release(out->search);
    out->search = stripped;
  }
  if (out->hash != NULL) {
    ScrStr *stripped = ws_strip_marker(out->hash, '#');
    scr_str_release(out->hash);
    out->hash = stripped;
  }
  return true;
}

/* The input conversion's second stage, after the second argument is validated
 * and the options dictionary is read: the constructor string's parse with its
 * base URL, the record's own baseURL filling the components it omits, and the
 * checks that need the finished init. `base_unusable` marks a base URL
 * argument that can never resolve anything: Node converts a nullish one to
 * "null"/"undefined", which is not an absolute URL, so that construction
 * fails. */
static bool ws_init_apply_base(ScrDyn *input, bool from_string, ScrStr *base_text,
                               bool base_unusable, WsInit *out, WsRecord *record) {
  if (base_unusable) {
    ws_type_error("Failed to construct URLPattern");
    return false;
  }
  if (!from_string) {
    /* The standard takes a base URL only with a constructor string, so a
     * record, another pattern or a nullish input beside one is the
     * construction's TypeError rather than a base to ignore. */
    if (base_text != NULL) {
      ws_type_error("Failed to construct URLPattern");
      return false;
    }
    /* another pattern's components, or the empty pattern */
    if (scr_urlpattern_is(input) || !ws_is_record_input(input)) return true;
    if (record->base_field != NULL && !ws_apply_base(out, record->base_field)) return false;
    return true;
  }
  if (!ws_parse_ctor(input->v.str, out)) return false;
  if (base_text != NULL && input->v.str->len == 0) {
    /* The empty constructor string against a base resolves as ".": the
     * base's own directory, with search and hash unset. */
    scr_str_release(out->pathname);
    out->pathname = scr_str_new(".", 1);
  }
  if (out->hostname != NULL && out->hostname->len > 0 && out->hostname->data[0] == '[') {
    ws_type_error("Failed to construct URLPattern");
    return false;
  }
  if (base_text != NULL && !ws_apply_base(out, base_text)) return false;
  return true;
}

/* ── building and matching ─────────────────────────────────────────── */

static bool ws_build(ScrUrlPattern *pattern, WsInit *init, bool from_string, bool ignore_case) {
  ws_apply_defaults(init, from_string);
  /* A port that names its protocol's default port is the empty port. */
  if (init->port != NULL && init->port->len > 0 && ws_is_special_scheme(init->protocol)) {
    const char *default_port = NULL;
    if (ws_scheme_is(init->protocol, "http") || ws_scheme_is(init->protocol, "ws")) {
      default_port = "80";
    } else if (ws_scheme_is(init->protocol, "https") || ws_scheme_is(init->protocol, "wss")) {
      default_port = "443";
    } else if (ws_scheme_is(init->protocol, "ftp")) {
      default_port = "21";
    }
    if (default_port != NULL && ws_scheme_is(init->port, default_port)) {
      scr_str_release(init->port);
      init->port = scr_str_new("", 0);
    }
  }
  pattern->ignore_case = ignore_case;
  bool ok = ws_compile(&pattern->protocol, init->protocol, "", "", true, ignore_case) &&
            ws_compile(&pattern->username, init->username, "", "", false, ignore_case) &&
            ws_compile(&pattern->password, init->password, "", "", false, ignore_case) &&
            ws_compile(&pattern->hostname, init->hostname, ".", "", true, ignore_case) &&
            ws_compile(&pattern->port, init->port, "", "", false, ignore_case) &&
            ws_compile(&pattern->pathname, init->pathname, "/", "/", false, ignore_case) &&
            ws_compile(&pattern->search, init->search, "", "", false, ignore_case) &&
            ws_compile(&pattern->hash, init->hash, "", "", false, ignore_case);
  return ok;
}

typedef struct {
  ScrStr *protocol, *username, *password, *hostname, *port, *pathname, *search, *hash;
  /* The record input's string members as spelled, for exec's `inputs` copy;
   * NULL for a URL string. Owned. */
  ScrDyn *copy;
} WsInput;

static void ws_input_free(WsInput *in) {
  scr_dyn_release(in->copy);
  scr_str_release(in->protocol);
  scr_str_release(in->username);
  scr_str_release(in->password);
  scr_str_release(in->hostname);
  scr_str_release(in->port);
  scr_str_release(in->pathname);
  scr_str_release(in->search);
  scr_str_release(in->hash);
  memset(in, 0, sizeof *in);
}

static ScrStr *ws_take_or_empty(ScrStr *value) {
  return value != NULL ? scr_str_retain(value) : scr_str_new("", 0);
}

/* Canonicalize the match input: a URL string through the WHATWG parser (a
 * relative string needs a base; without one the match fails), or a
 * component record with the base filling what it omits. */
/* The init record's slot for one component. */
static ScrStr **ws_init_field(WsInit *init, int field) {
  switch (field) {
  case WF_PROTOCOL: return &init->protocol;
  case WF_USERNAME: return &init->username;
  case WF_PASSWORD: return &init->password;
  case WF_HOSTNAME: return &init->hostname;
  case WF_PORT: return &init->port;
  case WF_PATHNAME: return &init->pathname;
  case WF_SEARCH: return &init->search;
  case WF_HASH: return &init->hash;
  default: return NULL;
  }
}

/* Match methods convert the input before validating the separate base URL.
 * An explicit null base passes the type check, but cannot resolve a string
 * input, and a separate base is never allowed beside an input record. */
static bool ws_match_base_valid(const ScrDyn *base, bool from_string, const char *base_error,
                                bool *fatal) {
  if (base->kind == SCR_DYN_UNDEF) return true;
  if (base->kind != SCR_DYN_STR && base->kind != SCR_DYN_NULL) {
    ws_invalid_arg_type("baseURL must be a string");
  } else if (!from_string) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, base_error, strlen(base_error), "ERR_OPERATION_FAILED");
  } else {
    return base->kind == SCR_DYN_STR;
  }
  *fatal = true;
  return false;
}

/* Canonicalize a match input: a URL string through the WHATWG parser (a
 * relative string needs a base; without one the match fails), or a
 * component record through the standard's URLPatternInit processing: the
 * record's own baseURL fills the components it omits, by the standard's
 * specificity rules, and the explicit components are canonicalized as a
 * URL's. `fatal` distinguishes exceptions that reach the caller from
 * invalid URLs that just fail the match. */
static bool ws_input_from_dyn(ScrDyn *input, const ScrDyn *base_arg, WsInput *out,
                              const char *base_error, bool *fatal, bool want_copy) {
  *fatal = false;
  memset(out, 0, sizeof *out);
  if (input->kind == SCR_DYN_STR) {
    if (!ws_match_base_valid(base_arg, true, base_error, fatal)) return false;
    ScrUrl *url = base_arg->kind == SCR_DYN_STR ? scr_url_new_base(input->v.str, base_arg->v.str)
                                              : scr_url_new(input->v.str);
    if (url == NULL) {
      scr_exc_clear();
      return false;
    }
    ScrStr *protocol = scr_url_protocol(url);
    out->protocol = ws_strip_protocol(protocol);
    scr_str_release(protocol);
    out->username = scr_url_username(url);
    out->password = scr_url_password(url);
    out->hostname = scr_url_hostname(url);
    out->port = scr_url_port(url);
    out->pathname = scr_url_pathname(url);
    ScrStr *search = scr_url_search(url);
    out->search = ws_strip_marker(search, '?');
    scr_str_release(search);
    ScrStr *hash = scr_url_hash(url);
    out->hash = ws_strip_marker(hash, '#');
    scr_str_release(hash);
    scr_url_release(url);
    return true;
  }
  if (ws_is_record_input(input)) {
    WsInit init;
    memset(&init, 0, sizeof init);
    ScrDyn *snapshot = NULL;
    ScrDyn *record = ws_object_view(input, &snapshot);
    if (record == NULL) {
      *fatal = scr_exc_pending();
      return false;
    }
    ScrStr *base_field = NULL;
    /* The members are read once, in the lexicographic order WebIDL converts
     * them in, so the copy exec hands back below is exactly the values this
     * match used. */
    if (!ws_read_field(record, "baseURL", &base_field) ||
        !ws_read_field(record, "hash", &init.hash) ||
        !ws_read_field(record, "hostname", &init.hostname) ||
        !ws_read_field(record, "password", &init.password) ||
        !ws_read_field(record, "pathname", &init.pathname) ||
        !ws_read_field(record, "port", &init.port) ||
        !ws_read_field(record, "protocol", &init.protocol) ||
        !ws_read_field(record, "search", &init.search) ||
        !ws_read_field(record, "username", &init.username)) {
      ws_init_free(&init);
      scr_str_release(base_field);
      scr_dyn_release(snapshot);
      /* the record's own getter threw: that exception reaches the caller */
      *fatal = true;
      return false;
    }
    if (!ws_match_base_valid(base_arg, false, base_error, fatal)) {
      ws_init_free(&init);
      scr_str_release(base_field);
      scr_dyn_release(snapshot);
      return false;
    }
    if (want_copy) {
      /* Node's result carries the record's string members as spelled, keyed
       * in the same order. */
      static const char *const names[9] = {"baseURL",  "hash",     "hostname", "password",
                                           "pathname", "port",     "protocol", "search",
                                           "username"};
      ScrStr *const values[9] = {base_field,   init.hash,     init.hostname,
                                 init.password, init.pathname, init.port,
                                 init.protocol, init.search,   init.username};
      ScrDyn *copy = scr_dyn_new_obj();
      for (size_t i = 0; i < 9; i++)
        if (values[i] != NULL)
          scr_dyn_obj_set(copy, names[i], strlen(names[i]), scr_dyn_new_str(values[i]));
      out->copy = copy;
    }
    bool has[8] = {
        init.protocol != NULL, init.username != NULL, init.password != NULL,
        init.hostname != NULL, init.port != NULL,     init.pathname != NULL,
        init.search != NULL,   init.hash != NULL,
    };
    ScrUrl *base = NULL;
    if (base_field != NULL) {
      base = ws_parse_or_null(base_field);
      scr_str_release(base_field);
      if (base == NULL) {
        ws_init_free(&init);
        scr_dyn_release(snapshot);
        ws_type_error("Failed to construct URLPattern");
        return false;
      }
    }
    if (base != NULL) {
      /* A component is inherited only when the record omits it and every
       * component at least as specific as it. */
      if (!has[WF_PROTOCOL]) {
        ScrStr *protocol = scr_url_protocol(base);
        init.protocol = ws_strip_protocol(protocol);
        scr_str_release(protocol);
      }
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT] && !has[WF_USERNAME])
        init.username = scr_url_username(base);
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT] && !has[WF_USERNAME] &&
          !has[WF_PASSWORD])
        init.password = scr_url_password(base);
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME]) init.hostname = scr_url_hostname(base);
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT]) init.port = scr_url_port(base);
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT] && !has[WF_PATHNAME])
        init.pathname = scr_url_pathname(base);
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT] && !has[WF_PATHNAME] &&
          !has[WF_SEARCH]) {
        ScrStr *search = scr_url_search(base);
        init.search = ws_strip_marker(search, '?');
        scr_str_release(search);
      }
      if (!has[WF_PROTOCOL] && !has[WF_HOSTNAME] && !has[WF_PORT] && !has[WF_PATHNAME] &&
          !has[WF_SEARCH] && !has[WF_HASH]) {
        ScrStr *hash = scr_url_hash(base);
        init.hash = ws_strip_marker(hash, '#');
        scr_str_release(hash);
      }
    }
    static const int fields[8] = {WF_PROTOCOL, WF_USERNAME, WF_PASSWORD, WF_HOSTNAME,
                                  WF_PORT,     WF_PATHNAME, WF_SEARCH,   WF_HASH};
    for (size_t i = 0; i < 8; i++) {
      int field = fields[i];
      if (!has[i]) continue;
      ScrStr **slot = ws_init_field(&init, field);
      if (slot == NULL || *slot == NULL) continue;
      ScrStr *canonical = ws_canonicalize(field, *slot, init.protocol, base);
      if (canonical == NULL) {
        if (base != NULL) scr_url_release(base);
        ws_init_free(&init);
        scr_dyn_release(snapshot);
        return false;
      }
      scr_str_release(*slot);
      *slot = canonical;
    }
    if (base != NULL) scr_url_release(base);
    out->protocol = init.protocol;
    out->username = init.username;
    out->password = init.password;
    out->hostname = init.hostname;
    out->port = init.port;
    out->pathname = init.pathname;
    out->search = init.search;
    out->hash = init.hash;
    memset(&init, 0, sizeof init);
    scr_dyn_release(snapshot);
    return true;
  }
  if (ws_is_nullish(input)) {
    if (!ws_match_base_valid(base_arg, false, base_error, fatal)) return false;
    if (want_copy) out->copy = scr_dyn_new_obj();
    return true;
  }
  ws_invalid_arg_type("URLPattern input needs to be a string or an object");
  *fatal = true;
  return false;
}

/* One component's match: the groups object (owned) and its input text. */
static ScrDyn *ws_match_component(WsComponent *component, ScrStr *input, bool *matched) {
  *matched = false;
  if (component->regex == NULL) return NULL;
  ScrArr *m = scr_regex_exec(input, component->regex);
  if (m == NULL) return NULL;
  ScrDyn *groups = scr_dyn_new_obj();
  /* Node's groups record carries its names in the reverse of their
   * pattern order. */
  for (size_t i = component->names_len; i-- > 0;) {
    size_t capture = i + 1;
    ScrDyn *value;
    if (capture < (size_t)scr_arr_len(m) && scr_arr_dense_state(m, capture) == SCR_ARR_VALUE) {
      ScrStr *text = scr_arr_get_ref(m, (double)capture);
      value = scr_dyn_new_str(text);
      scr_str_release(text);
    } else {
      value = scr_dyn_retain(scr_dyn_undefined());
    }
    scr_dyn_obj_set(groups, component->names[i]->data, component->names[i]->len, value);
  }
  scr_arr_release(m);
  *matched = true;
  return groups;
}

static ScrDyn *ws_component_result(ScrStr *input, ScrDyn *groups) {
  /* Node's result objects carry their keys in alphabetical order. */
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "groups", 6, groups);
  scr_dyn_obj_set(result, "input", 5, scr_dyn_new_str(input));
  return result;
}

/* exec(test_only=false) / test: the standard's result, or NULL for no
 * match. `input`/`base` are borrowed. */
static ScrDyn *ws_exec(ScrUrlPattern *pattern, ScrDyn *input, ScrDyn *base, bool test_only,
                       bool *matched, bool *threw) {
  *threw = false;
  WsInput in;
  bool fatal = false;
  const char *base_error = test_only ? "Failed to test URLPattern" : "Failed to exec URLPattern";
  if (!ws_input_from_dyn(input, base, &in, base_error, &fatal, !test_only)) {
    ws_input_free(&in);
    *matched = false;
    if (fatal) {
      *threw = true; /* the standard's TypeError reaches the caller */
      return NULL;
    }
    /* an invalid input is a catchable no-match, not a throw */
    scr_exc_clear();
    return scr_dyn_retain(scr_dyn_undefined());
  }
  ScrStr *protocol = ws_take_or_empty(in.protocol);
  ScrStr *username = ws_take_or_empty(in.username);
  ScrStr *password = ws_take_or_empty(in.password);
  ScrStr *hostname = ws_take_or_empty(in.hostname);
  ScrStr *port = ws_take_or_empty(in.port);
  ScrStr *pathname = ws_take_or_empty(in.pathname);
  ScrStr *search = ws_take_or_empty(in.search);
  ScrStr *hash = ws_take_or_empty(in.hash);
  bool ok = true;
  ScrDyn *groups[8] = {NULL};
  struct {
    WsComponent *component;
    ScrStr *input;
  } parts[8] = {
      {&pattern->protocol, protocol}, {&pattern->username, username},
      {&pattern->password, password}, {&pattern->hostname, hostname},
      {&pattern->port, port},         {&pattern->pathname, pathname},
      {&pattern->search, search},     {&pattern->hash, hash},
  };
  for (size_t i = 0; i < 8 && ok; i++) {
    bool hit = false;
    groups[i] = ws_match_component(parts[i].component, parts[i].input, &hit);
    if (!hit) ok = false;
  }
  *matched = ok;
  ScrDyn *out = NULL;
  if (ok && !test_only) {
    out = scr_dyn_new_obj();
    ScrDyn *inputs = scr_dyn_new_arr();
    /* Node's result carries the input record's string members as spelled
     * (keys in alphabetical order), or the URL string itself. The record's
     * copy is the one the reader built from the values the match used. */
    scr_dyn_arr_push(inputs, in.copy != NULL ? scr_dyn_retain(in.copy) : scr_dyn_retain(input));
    if (base->kind == SCR_DYN_STR) scr_dyn_arr_push(inputs, scr_dyn_retain(base));
    /* Node's result keys, in alphabetical order. */
    static const char *const order[9] = {"hash",   "hostname", "inputs", "password", "pathname",
                                         "port",   "protocol", "search", "username"};
    static const int slot[9] = {7, 3, -1, 2, 5, 4, 0, 6, 1};
    size_t next_group = 0;
    for (size_t i = 0; i < 9; i++) {
      if (slot[i] < 0) {
        scr_dyn_obj_set(out, order[i], strlen(order[i]), inputs);
        continue;
      }
      size_t which = (size_t)slot[i];
      ScrDyn *result = ws_component_result(parts[which].input, groups[which]);
      groups[which] = NULL;
      scr_dyn_obj_set(out, order[i], strlen(order[i]), result);
      next_group++;
    }
    (void)next_group;
  }
  for (size_t i = 0; i < 8; i++) scr_dyn_release(groups[i]);
  scr_str_release(protocol);
  scr_str_release(username);
  scr_str_release(password);
  scr_str_release(hostname);
  scr_str_release(port);
  scr_str_release(pathname);
  scr_str_release(search);
  scr_str_release(hash);
  ws_input_free(&in);
  return out;
}

/* ── the member surface ────────────────────────────────────────────── */

static ScrDyn *ws_get(void *ptr, const char *key, size_t len) {
  ScrUrlPattern *pattern = ptr;
  const struct {
    const char *name;
    const WsComponent *component;
  } components[] = {
      {"protocol", &pattern->protocol}, {"username", &pattern->username},
      {"password", &pattern->password}, {"hostname", &pattern->hostname},
      {"port", &pattern->port},         {"pathname", &pattern->pathname},
      {"search", &pattern->search},     {"hash", &pattern->hash},
  };
  for (size_t i = 0; i < sizeof components / sizeof components[0]; i++) {
    if (strlen(components[i].name) == len && memcmp(components[i].name, key, len) == 0)
      return scr_dyn_new_str(components[i].component->literal);
  }
  if (len == 15 && memcmp(key, "hasRegExpGroups", 15) == 0) {
    bool any = pattern->protocol.has_regexp || pattern->username.has_regexp ||
               pattern->password.has_regexp || pattern->hostname.has_regexp ||
               pattern->port.has_regexp || pattern->pathname.has_regexp ||
               pattern->search.has_regexp || pattern->hash.has_regexp;
    return scr_dyn_new_bool(any);
  }
  return NULL;
}

static ScrDyn *ws_invoke(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args,
                         size_t argc, const char *what) {
  (void)self;
  (void)what;
  bool is_test = strcmp(method, "test") == 0;
  if (!is_test && strcmp(method, "exec") != 0) {
    static const char message[] = "This URLPattern method is not implemented";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return NULL;
  }
  ScrDyn *input = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *base = argc > 1 ? args[1] : scr_dyn_undefined();
  bool matched = false;
  bool threw = false;
  ScrDyn *result = ws_exec(ptr, input, base, is_test, &matched, &threw);
  if (threw) return NULL; /* the standard's TypeError reaches the caller */
  if (is_test) {
    scr_dyn_release(result);
    return scr_dyn_new_bool(matched);
  }
  if (!matched) return scr_dyn_new_null();
  return result;
}

static const ScrDynHandleOps ws_ops = {
    .cls = "URLPattern",
    .retain = ws_retain_v,
    .release = ws_release_v,
    .invoke = ws_invoke,
    .get = ws_get,
};

/* ── construction ──────────────────────────────────────────────────── */

/* Whether `options` is a value a Web IDL dictionary converts: any object,
 * array, function, proxy, native handle or compiled record capsule. */
static bool ws_options_object(const ScrDyn *options) {
  switch (options->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_TYPED_REF:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROXY:
  case SCR_DYN_FUNC:
    return true;
  default:
    return false;
  }
}

/* `options.ignoreCase` as a JavaScript property read: an accessor runs, an
 * inherited member counts, and a compiled record or proxy answers through
 * its own path (+1, or NULL with the getter's exception pending). */
static ScrDyn *ws_option_flag(const ScrDyn *options, const char *key, size_t key_len) {
  ScrStr *name = scr_str_new(key, key_len);
  ScrDyn *value;
  if (options->kind == SCR_DYN_TYPED_REF) {
    value = scr_dyn_typed_ref_key_get(options, name);
    if (value == NULL && !scr_exc_pending()) {
      ScrDyn *view = scr_dyn_typed_ref_materialize(options);
      if (view != NULL) {
        value = scr_dyn_obj_read(view, key, key_len);
        scr_dyn_release(view);
      }
    }
  } else if (options->kind == SCR_DYN_PROXY) {
    value = scr_dyn_proxy_get(options, name);
  } else {
    value = scr_dyn_obj_read(options, key, key_len);
  }
  scr_str_release(name);
  return value;
}

ScrDyn *scr_urlpattern_new(ScrDyn *input, ScrDyn *base_url, ScrDyn *options) {
  ScrDyn *actual_input = input != NULL ? input : scr_dyn_undefined();
  /* Node checks the arguments in this order: the input's own conversion
   * (which runs a record's getters), then the second argument as the overload
   * chooses, then the options dictionary's gets, then the URL parse. A base
   * URL that fails its check is an error, never ignored. */
  if (actual_input->kind != SCR_DYN_STR && !ws_is_nullish(actual_input) &&
      !ws_is_record_input(actual_input)) {
    ws_invalid_arg_type("Input must be an object or a string");
    return NULL;
  }
  bool from_string = false;
  WsInit init;
  WsRecord record;
  if (!ws_init_read_input(actual_input, &from_string, &init, &record)) {
    ws_init_free(&init);
    ws_record_free(&record);
    if (!scr_exc_pending()) ws_type_error("Failed to construct URLPattern");
    return NULL;
  }
  /* A third argument selects `new URLPattern(input, baseURL, options)`, whose
   * second argument is only a base URL string. Without one, a string second
   * argument is the base URL and any other value is the options dictionary.
   * The lowering always passes three slots, `undefined` for an argument the
   * source omits, so an explicitly nullish third argument reads as the
   * two-argument form; Node's argc is not visible here. */
  bool with_options = options != NULL && !ws_is_nullish(options);
  ScrDyn *options_value = NULL;
  ScrStr *base_text = NULL;
  bool base_unusable = false;
  if (with_options) {
    options_value = options;
    if (base_url != NULL && base_url->kind == SCR_DYN_STR) {
      base_text = base_url->v.str;
    } else if (base_url != NULL && !ws_is_nullish(base_url)) {
      ws_init_free(&init);
      ws_record_free(&record);
      ws_invalid_arg_type("second argument must be a string");
      return NULL;
    } else {
      /* a nullish base URL beside options is "null"/"undefined" to Node */
      base_unusable = true;
    }
  } else if (base_url != NULL && base_url->kind == SCR_DYN_STR) {
    base_text = base_url->v.str;
  } else {
    /* `new URLPattern(input, options)` */
    options_value = base_url;
  }
  bool ignore_case = false;
  if (options_value != NULL && !ws_is_nullish(options_value)) {
    if (!ws_options_object(options_value)) {
      ws_init_free(&init);
      ws_record_free(&record);
      if (with_options) {
        ws_invalid_arg_type("options must be an object");
      } else {
        ws_invalid_arg_type("second argument must be a string or object");
      }
      return NULL;
    }
    ScrDyn *flag = ws_option_flag(options_value, "ignoreCase", 10);
    if (flag == NULL) {
      if (scr_exc_pending()) { /* the getter threw */
        ws_init_free(&init);
        ws_record_free(&record);
        return NULL;
      }
    } else {
      ignore_case = scr_dyn_truthy(flag);
      scr_dyn_release(flag);
    }
  }
  if (!ws_init_apply_base(actual_input, from_string, base_text, base_unusable, &init, &record)) {
    ws_init_free(&init);
    ws_record_free(&record);
    if (!scr_exc_pending()) ws_type_error("Failed to construct URLPattern");
    return NULL;
  }
  ws_record_free(&record);
  if (from_string && init.protocol == NULL) {
    /* a relative constructor string needs a base URL */
    ws_init_free(&init);
    ws_type_error("Failed to construct URLPattern");
    return NULL;
  }
  ScrUrlPattern *pattern = calloc(1, sizeof *pattern);
  if (pattern == NULL) scr_trap("scriptc: out of memory\n");
  pattern->rc = 1;
  ws_component_init(&pattern->protocol);
  ws_component_init(&pattern->username);
  ws_component_init(&pattern->password);
  ws_component_init(&pattern->hostname);
  ws_component_init(&pattern->port);
  ws_component_init(&pattern->pathname);
  ws_component_init(&pattern->search);
  ws_component_init(&pattern->hash);
  bool ok = ws_build(pattern, &init, from_string, ignore_case);
  ws_init_free(&init);
  if (!ok) {
    ws_release_v(pattern);
    return NULL;
  }
  ScrDyn *out = scr_dyn_new_handle(pattern, SCR_DYNH_URL_PATTERN);
  ws_release_v(pattern);
  return out;
}

/* The handle ops belong to the thread that runs the program: the emitted
 * entry point calls this for each execution context, so a worker thread's
 * first URLPattern finds them installed (the constructor covers programs
 * and libraries that never emit the call). */
void scr_urlpattern_install(void) {
  scr_dyn_handle_install(SCR_DYNH_URL_PATTERN, &ws_ops);
}

__attribute__((constructor)) static void ws_ops_install(void) { scr_urlpattern_install(); }
