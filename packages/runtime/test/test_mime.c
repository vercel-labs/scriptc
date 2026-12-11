/* Regression coverage for MIMEParams parsing after a quoted parameter value.
 * WHATWG MIME Sniffing 4.4 step 11.10 skips everything between the closing
 * quote and the next ';', so trailing characters there must not become a
 * parameter. Run by mime.test.ts under ASan + the RC audit, so a clean exit
 * also proves the parsed handle tree is freed.
 *
 * Asserted here rather than in tests/corpus: the differential lane compares a
 * compiled program against the pinned Node, whose MIMEParams still parses that
 * trailing text as another parameter, so a corpus program would disagree with
 * its own oracle. The expected strings below are the spec result. */
#include "scr_runtime.h"

#include <stdbool.h>
#include <stdio.h>
#include <string.h>

static int checks = 0;
static int failures = 0;

static void expect_type_string(const char *input, const char *want) {
  checks++;
  ScrStr *src = scr_str_new(input, strlen(input));
  ScrDyn *arg = scr_dyn_new_str(src);
  scr_str_release(src);
  ScrDyn *type = scr_mime_type_new(arg, scr_dyn_undefined());
  scr_dyn_release(arg);
  if (!type) {
    failures++;
    printf("FAIL %s: constructor threw\n", input);
    scr_exc_clear();
    return;
  }
  ScrStr *got = scr_dyn_to_string(type, NULL);
  bool ok = got->len == strlen(want) && memcmp(got->data, want, got->len) == 0;
  if (!ok) {
    failures++;
    printf("FAIL %s -> %.*s\n", input, (int)got->len, got->data);
  }
  scr_str_release(got);
  scr_dyn_release(type);
}

int main(void) {
  scr_init();
  /* Text between the closing quote and the next ';' is not a parameter. */
  expect_type_string("text/plain;a=\"x\" z=1;b=2", "text/plain;a=x;b=2");
  expect_type_string("text/plain;a=\"x\"=1;b=2", "text/plain;a=x;b=2");
  expect_type_string("text/plain;a=\"foo\\\"bar\" trailing=yes", "text/plain;a=\"foo\\\"bar\"");
  /* Existing separators and end-of-input still parse. */
  expect_type_string("text/plain;a=\"x\";b=2", "text/plain;a=x;b=2");
  expect_type_string("text/plain;a=\"x\"", "text/plain;a=x");
  expect_type_string("text/plain;a=\"x\" junk", "text/plain;a=x");
  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures ? 1 : 0;
}
