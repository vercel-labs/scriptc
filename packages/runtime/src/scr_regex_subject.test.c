/* UTF-16 index conversion on raw-byte subjects (scr_regex.c). The review's
 * repro: a raw string holds a stray continuation byte where a four-byte
 * character's third byte would sit, and a global match ends just before it.
 * The conversion must treat that byte as a byte of a malformed string, not as
 * the middle of a character it would then count from two bytes before the
 * subject. A sanitizer build fails on any read outside the buffer. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

/* A raw byte string, as fromBytesRaw and str.byteSlice produce one. */
static ScrStr *raw(const uint8_t *bytes, size_t len) {
  return scr_str_new((const char *)bytes, len);
}

static ScrRegex *regex(const char *pattern, const char *flags) {
  return scr_regex_new(raw((const uint8_t *)pattern, strlen(pattern)),
                       raw((const uint8_t *)flags, strlen(flags)));
}

static void check_last_index(const char *what, ScrRegex *re, double want) {
  double got = scr_regex_last_index(re);
  bool ok = got == want;
  printf("%s: lastIndex %g (wanted %g): %s\n", what, got, want, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

static void check_test(const char *what, ScrRegex *re, ScrStr *subject, bool want) {
  bool got = scr_regex_test(re, subject);
  printf("%s: %s (wanted %s): %s\n", what, got ? "matched" : "no match",
         want ? "matched" : "no match", got == want ? "ok" : "FAILED");
  if (got != want) failures++;
}

int main(void) {
  /* A match that ends just before a stray continuation byte: the position
   * after the match is not inside a character. */
  static const uint8_t ascii_then_continuation[] = {'A', 0x80};
  ScrStr *stray = raw(ascii_then_continuation, sizeof ascii_then_continuation);
  ScrRegex *letters = regex("A", "g");
  check_test("'A\\x80' /A/g first call", letters, stray, true);
  check_last_index("'A\\x80' /A/g first call", letters, 1);
  check_test("'A\\x80' /A/g second call", letters, stray, false);
  check_last_index("'A\\x80' /A/g second call", letters, 0);

  /* A subject that is only a continuation byte: the walk from lastIndex must
   * stop at the subject's end, not step over a sequence that is not there. */
  static const uint8_t continuation_only[] = {0x80};
  ScrStr *alone = raw(continuation_only, sizeof continuation_only);
  ScrRegex *any = regex(".", "g");
  check_test("'\\x80' /./g first call", any, alone, true);
  check_last_index("'\\x80' /./g first call", any, 1);
  check_test("'\\x80' /./g second call", any, alone, false);
  check_last_index("'\\x80' /./g second call", any, 0);

  /* lastIndex walks back to the start over a run of continuation bytes
   * instead of before it. The subject is long enough for the conversion to
   * remember its cursor between calls. */
  uint8_t long_run[302];
  memset(long_run, 0x80, sizeof long_run - 2);
  long_run[sizeof long_run - 2] = 'A';
  long_run[sizeof long_run - 1] = 0x80;
  ScrStr *trailing = raw(long_run, sizeof long_run);
  ScrRegex *late = regex("A", "g");
  check_test("300x'\\x80' 'A\\x80' /A/g first call", late, trailing, true);
  check_last_index("300x'\\x80' 'A\\x80' /A/g first call", late, 301);
  scr_regex_reset_last_index(late, 0);
  check_test("300x'\\x80' 'A\\x80' /A/g from lastIndex 0", late, trailing, true);
  check_last_index("300x'\\x80' 'A\\x80' /A/g from lastIndex 0", late, 301);

  scr_regex_release(letters);
  scr_regex_release(any);
  scr_regex_release(late);
  scr_str_release(stray);
  scr_str_release(alone);
  scr_str_release(trailing);
  printf(failures == 0 ? "regex subject checks passed\n" : "regex subject checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
