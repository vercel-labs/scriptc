/* Code-point and raw-byte string operations (scr_str_cp.c). The
 * expectations are CPython's str behaviour for the same strings, and Go's
 * utf8.DecodeRuneInString for the byte-level rune reads. Prints one line
 * per check; the runner compares the output. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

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
      "\xF0\xF0\xF0\xF0" "AB",
      6);
  check_str(
      "padEnd with truncated fill",
      scr_str_pad_end(str("AB"), 7, truncated_fill),
      "AB\xF0\xF0\xF0\xF0",
      6);
  scr_str_release(truncated_fill);

  uint8_t raw[3] = {0x61, 0xFF, 0x62};
  ScrBytes *bytes = scr_bytes_from_data(raw, 3);
  ScrStr *from_raw = scr_str_from_bytes_raw(bytes);
  ScrBytes *back = scr_str_to_bytes_raw(from_raw);
  check_str("fromBytesRaw keeps 0xFF", from_raw, "a\xFF" "b", 3);
  check_num("toBytesRaw length", (double)back->len, 3);
  check_num("toBytesRaw byte", (double)back->data[1], 0xFF);
  scr_bytes_release(back);
  scr_bytes_release(bytes);

  ScrStr *releases[] = {mixed, e_acute, emoji, almost, repeated, str("z")};
  for (size_t i = 0; i < sizeof releases / sizeof releases[0]; i++)
    scr_str_release(releases[i]);
  printf(failures == 0 ? "string code-point checks passed\n" : "string code-point checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
