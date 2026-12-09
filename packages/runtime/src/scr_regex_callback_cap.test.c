/* A replacer callback must not run after an append took the result past
 * SCR_STR_MAX_CAP (forced small here): the pending catchable RangeError has
 * to stop the loop before the next callback's side effects, and the error
 * must survive. Three matches with a 190-byte replacement overflow on the
 * second append, so a third callback would prove the loop kept going. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int calls;

static ScrStr *grow_result(ScrClosure *f, ScrStr *match, double offset) {
  (void)f;
  (void)match;
  (void)offset;
  calls++;
  char text[190];
  memset(text, 'a', sizeof text);
  return scr_str_new(text, sizeof text);
}

static bool is_range_error(void) {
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

int main(void) {
  ScrStr *pattern = scr_str_new("a", 1);
  ScrStr *flags = scr_str_new("g", 1);
  ScrStr *subject = scr_str_new("aaa", 3);
  ScrRegex *re = scr_regex_new(pattern, flags);
  if (!re || scr_exc_pending()) {
    printf("regex setup FAILED\n");
    return 1;
  }
  ScrClosure *callback = scr_closure_new((void *)grow_result, 0);
  ScrStr *out = scr_regex_replace_fn(subject, re, callback, 2, 0, true);
  bool range = is_range_error();
  printf("callback runs: %d\n", calls);
  printf("callback stopped on cap: %s\n", calls == 2 && out == NULL && range ? "ok" : "FAILED");
  scr_closure_release(callback);
  scr_regex_release(re);
  scr_str_release(pattern);
  scr_str_release(flags);
  scr_str_release(subject);
  return calls == 2 && out == NULL && range ? 0 : 1;
}
