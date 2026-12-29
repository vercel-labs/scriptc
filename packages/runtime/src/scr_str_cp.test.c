/* Code-point and raw-byte string operations (scr_str_cp.c). The
 * expectations are CPython's str behaviour for the same strings, and Go's
 * utf8.DecodeRuneInString for the byte-level rune reads. Prints one line
 * per check; the runner compares the output. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static int failures;

static void check_str(const char *what, ScrStr *got, const char *want, size_t want_len) {
  bool ok = got != NULL && got->len == want_len && memcmp(got->data, want, want_len) == 0;
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted %zu bytes, got %zu\n", want_len, got ? got->len : 0);
    failures++;
  }
  scr_str_release(got);
}

static void check_num(const char *what, double got, double want) {
  bool ok = got == want;
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted %.17g, got %.17g\n", want, got);
    failures++;
  }
}

static ScrStr *str(const char *bytes) { return scr_str_new(bytes, strlen(bytes)); }

#if defined(SCR_TEST_INLINE_ARRAY_LIMIT) || defined(SCR_TEST_SEARCH_SCRATCH_LIMIT)
/* Whether the pending exception is the runtime's catchable string
 * RangeError, then clear it. */
static bool invalid_string_length(void) {
  ScrExcCell *cell = scr_exc_current_cell();
  bool ok = scr_exc_pending() && cell->kind == SCR_EXC_OBJ;
  if (ok) {
    ScrError *e = (ScrError *)cell->payload;
    ok = e->name != NULL && strcmp(e->name->data, "RangeError") == 0 && e->message != NULL &&
         strcmp(e->message->data, "Invalid string length") == 0;
  }
  if (scr_exc_pending()) scr_exc_clear();
  return ok;
}
#endif

#ifdef SCR_TEST_INLINE_ARRAY_LIMIT
/* With a small SCR_ARR_INLINE_MAX_BYTES (scr_array.c), a modest astral
 * string reaches the block-size check that a 32-bit size_t hits only near
 * 4 GiB. The piece count times the slot width no longer fits the budget, so
 * code_points must throw Node's RangeError and return NULL instead of
 * allocating a header-only block and writing past it. */
static ScrStr *astral_repeat(size_t n) {
  char *buf = malloc(4 * n);
  if (buf == NULL) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < n; i++) memcpy(buf + 4 * i, "\xF0\x9F\x98\x80", 4);
  ScrStr *s = scr_str_new(buf, 4 * n);
  free(buf);
  return s;
}

static bool invalid_array_length(void) {
  ScrExcCell *cell = scr_exc_current_cell();
  bool ok = scr_exc_pending() && cell->kind == SCR_EXC_OBJ;
  if (ok) {
    ScrError *e = (ScrError *)cell->payload;
    ok = e->name != NULL && strcmp(e->name->data, "RangeError") == 0 && e->message != NULL &&
         strcmp(e->message->data, "Invalid array length") == 0;
  }
  if (scr_exc_pending()) scr_exc_clear();
  return ok;
}
#endif

int main(void) {
  /* "a" U+00E9 U+1F600 */
  ScrStr *mixed = str("a\xC3\xA9\xF0\x9F\x98\x80");
  ScrStr *e_acute = str("\xC3\xA9");
  ScrStr *emoji = str("\xF0\x9F\x98\x80");
  ScrStr *almost = str("\xEE\x80\x80"); /* U+E000 */

  check_num("cmp a<b", scr_str_cmp_bytes(str("a"), str("b")), -1);
  check_num("cmp equal", scr_str_cmp_bytes(str("abc"), str("abc")), 0);
  /* Code-point order puts the emoji after U+E000; UTF-16 order would not. */
  check_num("cmp emoji > U+E000", scr_str_cmp_bytes(emoji, almost) > 0, 1);
  check_num("cmp a<z normalizes", scr_str_cmp_bytes(str("a"), str("z")), -1);
  check_num("cmp z<a normalizes", scr_str_cmp_bytes(str("z"), str("a")), 1);

  check_num("cpLen mixed", scr_str_cp_len(mixed), 3);
  check_num("cpLen ascii", scr_str_cp_len(str("abc")), 3);
  check_str("cpAt 1", scr_str_cp_at_index(mixed, 1), "\xC3\xA9", 2);
  check_str("cpAt 2", scr_str_cp_at_index(mixed, 2), "\xF0\x9F\x98\x80", 4);
  check_str("cpAt out", scr_str_cp_at_index(mixed, 3), "", 0);
  check_num("cpCode 2", scr_str_cp_code_at_index(mixed, 2), 0x1F600);
  check_num("cpCode out", scr_str_cp_code_at_index(mixed, 9), -1);
  check_str("cpSlice 0..2", scr_str_cp_slice(mixed, 0, 2), "a\xC3\xA9", 3);
  check_str("cpSlice clamped", scr_str_cp_slice(mixed, 1, 99), "\xC3\xA9\xF0\x9F\x98\x80", 6);
  check_str("cpSlice empty", scr_str_cp_slice(mixed, 2, 2), "", 0);
  /* A NaN endpoint clamps to 0 before the size_t conversion (never a cast
   * of NaN). */
  check_str("cpSlice NaN start", scr_str_cp_slice(mixed, NAN, 2), "a\xC3\xA9", 3);
  check_str("cpSlice NaN end", scr_str_cp_slice(mixed, 0, NAN), "", 0);

  ScrStr *repeated = str("a\xC3\xA9\xF0\x9F\x98\x80\xC3\xA9");
  check_num("cpIndexOf first", scr_str_cp_index_of(repeated, e_acute, 0), 1);
  check_num("cpIndexOf from 2", scr_str_cp_index_of(repeated, e_acute, 2), 3);
  check_num("cpIndexOf missing", scr_str_cp_index_of(repeated, str("z"), 0), -1);
  check_num("cpIndexOf empty", scr_str_cp_index_of(repeated, str(""), 2), 2);

  check_str("fromCodePoint", scr_str_from_code_point_one(0x1F600), "\xF0\x9F\x98\x80", 4);
  check_str("fromCodePoint surrogate", scr_str_from_code_point_one(0xD800), "", 0);

  check_num("byteAt 0", scr_str_byte_at(e_acute, 0), 0xC3);
  check_num("byteAt out", scr_str_byte_at(e_acute, 2), -1);
  check_str("byteSlice raw", scr_str_byte_slice(str("a\xC3\xA9"), 1, 3), "\xC3\xA9", 2);
  check_str("byteSlice NaN start", scr_str_byte_slice(str("ab"), NAN, 2), "ab", 2);
  check_str("byteSlice NaN end", scr_str_byte_slice(str("ab"), 0, NAN), "", 0);

  check_num("runeAtByte 0", scr_str_rune_at_byte(e_acute, 0), (0xE9 << 3) | 2);
  check_num("runeAtByte invalid", scr_str_rune_at_byte(str("\xFF"), 0), (0xFFFD << 3) | 1);
  check_num("runeAtByte out", scr_str_rune_at_byte(e_acute, 5), 0);

  /* A raw byte string may end in a truncated multi-byte sequence. The
   * UTF-8 consumers must not read past the buffer: a short sequence is
   * decoded as its lead byte alone. */
  uint8_t truncated[2] = {0xF0, 0x9F};
  ScrBytes *trunc_bytes = scr_bytes_from_data(truncated, 2);
  ScrStr *trunc = scr_str_from_bytes_raw(trunc_bytes);
  check_num("truncated rune charCodeAt 0", scr_str_char_code_at(trunc, 0), 0xF0);
  (void)scr_str_char_code_at(trunc, 1);
  (void)scr_str_char_code_at(trunc, 2);
  (void)scr_str_utf16_len(trunc);
  scr_str_release(trunc);
  scr_bytes_release(trunc_bytes);

  uint8_t truncated3[3] = {0x61, 0xE2, 0x82};
  ScrBytes *trunc3_bytes = scr_bytes_from_data(truncated3, 3);
  ScrStr *trunc3 = scr_str_from_bytes_raw(trunc3_bytes);
  check_num("truncated 3-byte charCodeAt 1", scr_str_char_code_at(trunc3, 1), 0xE2);
  (void)scr_str_char_code_at(trunc3, 2);
  (void)scr_str_utf16_len(trunc3);
  scr_str_release(trunc3);
  scr_bytes_release(trunc3_bytes);

  /* A padded fill that is a raw-byte string can end in a truncated
   * sequence; padding must stay inside its bytes. */
  ScrStr *truncated_fill = str("\xF0\xF0");
  /* A truncated tail is raw bytes, not an astral char split by the
   * truncation: no synthesized surrogate, and the receiver stays whole. */
  check_str(
      "padStart with truncated fill",
      scr_str_pad_start(str("AB"), 7, truncated_fill),
      "\xF0\xF0\xF0\xF0\xF0" "AB",
      7);
  check_str(
      "padEnd with truncated fill",
      scr_str_pad_end(str("AB"), 7, truncated_fill),
      "AB\xF0\xF0\xF0\xF0\xF0",
      7);
  scr_str_release(truncated_fill);

  /* Audit: every UTF-8 consumer named by the review on a raw string with
   * truncated sequences — slice, search, compare, case mapping, code
   * points. Sanitizer builds make any read past the buffer fail here. */
  uint8_t bad_bytes[6] = {0xF0, 0x9F, 0x61, 0xE2, 0x82, 0xFF};
  ScrBytes *bad_data = scr_bytes_from_data(bad_bytes, 6);
  ScrStr *bad = scr_str_from_bytes_raw(bad_data);
  ScrStr *piece = scr_str_slice(bad, 0, 2);
  scr_str_release(piece);
  piece = scr_str_slice(bad, 1, 5);
  scr_str_release(piece);
  piece = scr_str_substring(bad, 0, 3);
  scr_str_release(piece);
  check_num("indexOf on truncated raw", scr_str_index_of(bad, str("a"), 0), 1);
  check_num("lastIndexOf on truncated raw", scr_str_last_index_of(bad, str("\xE2")), 2);
  (void)scr_str_cmp(bad, bad);
  /* toUpperCase/toLowerCase decode in scr_regex.c and are covered by
     scr_regex.test.c's sanitizer lane. */
  ScrArr *points = scr_str_code_points(bad);
  check_num("code points of truncated raw", (double)points->len, 6);
  scr_arr_release(points);
  scr_str_release(bad);
  scr_bytes_release(bad_data);

  /* The same consumers where the string ends mid-sequence: the last byte is
     a lead whose continuations lie past the allocation. */
  uint8_t tail_bytes[4] = {0x61, 0xF0, 0x9F, 0xE2};
  ScrBytes *tail_data = scr_bytes_from_data(tail_bytes, 4);
  ScrStr *tail = scr_str_from_bytes_raw(tail_data);
  piece = scr_str_slice(tail, 0, 1);
  scr_str_release(piece);
  piece = scr_str_slice(tail, 1, 3);
  scr_str_release(piece);
  piece = scr_str_substring(tail, 0, 2);
  scr_str_release(piece);
  check_num("indexOf on tail-truncated raw", scr_str_index_of(tail, str("\xF0"), 0), 1);
  check_num("lastIndexOf on tail-truncated raw", scr_str_last_index_of(tail, str("\x9F")), 2);
  (void)scr_str_cmp(tail, tail);
  ScrStr *other = scr_str_new("b", 1);
  (void)scr_str_cmp(tail, other);
  scr_str_release(other);
  points = scr_str_code_points(tail);
  check_num("code points of tail-truncated raw", (double)points->len, 4);
  scr_arr_release(points);
  scr_str_release(tail);
  scr_bytes_release(tail_data);

  /* A 4-byte lead followed by two continuation bytes: the old decoder
     consumed four bytes regardless, and the code-point writer then wrote
     more entries than the counter reserved. */
  uint8_t mid_bytes[3] = {0xF0, 0x9F, 0xE2};
  ScrBytes *mid_data = scr_bytes_from_data(mid_bytes, 3);
  ScrStr *mid = scr_str_from_bytes_raw(mid_data);
  points = scr_str_code_points(mid);
  check_num("code points of swallowed lead", (double)points->len, 3);
  scr_arr_release(points);
  piece = scr_str_slice(mid, 0, 2);
  scr_str_release(piece);
  (void)scr_str_index_of(mid, str("\x9F"), 0);
  scr_str_release(mid);
  scr_bytes_release(mid_data);

  /* A two-byte lead as the final byte: its continuation read the NUL
     terminator and one byte past the allocation. */
  uint8_t lead_bytes[1] = {0xE2};
  ScrBytes *lead_data = scr_bytes_from_data(lead_bytes, 1);
  ScrStr *lead = scr_str_from_bytes_raw(lead_data);
  points = scr_str_code_points(lead);
  check_num("code points of a final lead", (double)points->len, 1);
  scr_arr_release(points);
  piece = scr_str_slice(lead, 0, 1);
  scr_str_release(piece);
  (void)scr_str_last_index_of(lead, str("\xE2"));
  scr_str_release(lead);
  scr_bytes_release(lead_data);

  /* One unit per byte is not proof of ASCII: a raw string of lone lead bytes
     reports a unit count equal to its byte length, and recording the ASCII
     fact from that count would hand every later consumer a false fact. The
     flag is read from the bytes, so a long one is never marked ASCII. */
  {
    size_t n = 4096;
    uint8_t *leads = malloc(n);
    if (!leads) scr_trap("scriptc: out of memory\n");
    memset(leads, 0xE2, n);
    ScrBytes *lead_bytes = scr_bytes_from_data(leads, n);
    ScrStr *leads_str = scr_str_from_bytes_raw(lead_bytes);
    check_num("byte of a lone lead", scr_str_char_code_at(leads_str, 4095), 0xE2);
    check_num("a lone-lead string is not marked ASCII", leads_str->ascii, 0);
    scr_str_release(leads_str);
    scr_bytes_release(lead_bytes);
    free(leads);
  }

  /* A quadratic code-point search would take minutes on this almost-match
   * haystack; the KMP search is linear. wasm32-wasi has no clock(); the
   * timing bound runs on the native lanes. */
#if !defined(__wasi__) && !defined(SCR_TEST_SEARCH_SCRATCH_LIMIT)
  {
    size_t n = 2000000, m = 1000000;
    char *hay = malloc(n);
    char *nd = malloc(m);
    if (!hay || !nd) scr_trap("scriptc: out of memory\n");
    memset(hay, 'a', n);
    memset(nd, 'a', m);
    nd[m - 1] = 'b';
    ScrStr *h = scr_str_new(hay, n);
    ScrStr *needle_big = scr_str_new(nd, m);
    clock_t started = clock();
    double found = scr_str_cp_index_of(h, needle_big, 0);
    double seconds = (double)(clock() - started) / CLOCKS_PER_SEC;
    check_num("linear search finds nothing", found, -1);
    check_num("linear search within 2s", seconds < 2.0, 1);
    scr_str_release(h);
    scr_str_release(needle_big);
    free(hay);
    free(nd);
  }
#endif

  uint8_t raw[3] = {0x61, 0xFF, 0x62};
  ScrBytes *bytes = scr_bytes_from_data(raw, 3);
  ScrStr *from_raw = scr_str_from_bytes_raw(bytes);
  ScrBytes *back = scr_str_to_bytes_raw(from_raw);
  check_str("fromBytesRaw keeps 0xFF", from_raw, "a\xFF" "b", 3);
  check_num("toBytesRaw length", (double)back->len, 3);
  check_num("toBytesRaw byte", (double)back->data[1], 0xFF);
  scr_bytes_release(back);
  scr_bytes_release(bytes);

#ifdef SCR_TEST_INLINE_ARRAY_LIMIT
  {
    /* 50,000 astral characters need 400 KB of slots: inside the budget. */
    ScrStr *small = astral_repeat(50000);
    ScrArr *fits = scr_str_code_points(small);
    bool ok = fits != NULL && fits->len == 50000 && !scr_exc_pending();
    printf("code points under the inline budget: %s\n", ok ? "ok" : "FAILED");
    if (!ok) failures++;
    if (scr_exc_pending()) scr_exc_clear();
    scr_arr_release(fits);
    scr_str_release(small);

    /* 200,000 pieces need 1.6 MB: past the budget and, on wasm32, the point
       where cap * 8 wraps. */
    ScrStr *large = astral_repeat(200000);
    ScrArr *over = scr_str_code_points(large);
    bool range = over == NULL && invalid_array_length();
    printf("code points over the inline budget: %s\n", range ? "RangeError" : "FAILED");
    if (!range) failures++;
    scr_str_release(large);
  }
#endif
  /* A raw-byte fill can be nonempty and still count zero UTF-16 units
     (continuation bytes only). StringPad treats it like an empty fill and
     returns the receiver unchanged; the old path divided by zero. */
  uint8_t cont_bytes[2] = {0x80, 0x80};
  ScrBytes *cont_data = scr_bytes_from_data(cont_bytes, 2);
  ScrStr *cont_fill = scr_str_from_bytes_raw(cont_data);
  check_str("padStart zero-unit fill", scr_str_pad_start(str("AB"), 5, cont_fill), "\x80\x80\x80" "AB", 5);
  check_str("padEnd zero-unit fill", scr_str_pad_end(str("AB"), 5, cont_fill), "AB" "\x80\x80\x80", 5);
  scr_str_release(cont_fill);
  scr_bytes_release(cont_data);

#ifdef SCR_TEST_SEARCH_SCRATCH_LIMIT
  {
    /* A needle whose KMP prefix table would not fit the scratch budget
       raises the catchable RangeError instead of allocating a short block
       (on wasm32 the real product wraps past size_t near 4 GiB). */
    char *hay = malloc(20001);
    char *needle_bytes = malloc(20000);
    if (hay == NULL || needle_bytes == NULL) scr_trap("scriptc: out of memory\n");
    memset(hay, 'a', 20001);
    memset(needle_bytes, 'a', 20000);
    needle_bytes[19999] = 'b';
    ScrStr *haystack = scr_str_new(hay, 20001);
    ScrStr *needle_big = scr_str_new(needle_bytes, 20000);
    (void)scr_str_cp_index_of(haystack, needle_big, 0);
    bool range = invalid_string_length();
    printf("cpIndexOf past the scratch budget: %s\n", range ? "RangeError" : "FAILED");
    if (!range) failures++;
    scr_str_release(haystack);
    scr_str_release(needle_big);
    free(hay);
    free(needle_bytes);

    /* A short needle stays under the budget and searches normally. */
    check_num("cpIndexOf under the scratch budget",
              scr_str_cp_index_of(str("abcabc"), str("cab"), 0), 2);
  }
#endif
  ScrStr *releases[] = {mixed, e_acute, emoji, almost, repeated, str("z")};
  for (size_t i = 0; i < sizeof releases / sizeof releases[0]; i++)
    scr_str_release(releases[i]);
  printf(failures == 0 ? "string code-point checks passed\n" : "string code-point checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
