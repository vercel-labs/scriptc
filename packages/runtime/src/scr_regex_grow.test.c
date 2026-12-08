/* White-box check for scr_re_replace_out_reserve's cap boundary: the
 * reservation counts ACTUAL result bytes, while the generated copy's
 * workspace is capacity. A result past SCR_STR_MAX_CAP answers false, marks
 * the output lost and leaves the catchable RangeError pending, so the
 * generated replacer bails before copying; a later call answers false again
 * without raising a second error. Built by scr_regex_grow.test.ts with
 * unused sections dropped, so the limits manipulated here never allocate
 * the real 2 GiB. */
#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int throws;
static int throw_kind;
static char thrown[64];

void scr_throw_error_msg(int kind, const char *message, size_t len) {
  throws++;
  throw_kind = kind;
  assert(len < sizeof thrown);
  memcpy(thrown, message, len);
  thrown[len] = 0;
}

void scr_trap(const char *message) {
  fprintf(stderr, "trap: %s", message);
  abort();
}

int main(void) {
  ScrReReplaceOut o;
  memset(&o, 0, sizeof o);
  o.str = scr_str_alloc_raw(0, 8);
  o.data = o.str->data;
  o.cap = (int64_t)o.str->cap;
  /* Pretend the real result already fills the cap; one piece byte more
   * overflows without touching a giant allocation. */
  o.len = SCR_STR_MAX_CAP;
  assert(!o.lost);
  assert(!scr_re_replace_out_reserve(&o, 1));
  assert(o.lost);
  assert(throws == 1 && throw_kind == SCR_ERR_RANGE);
  assert(strcmp(thrown, "Invalid string length") == 0);
  /* The real block is untouched: the replacer bails instead of writing
   * through the failed reservation. */
  assert(o.len == SCR_STR_MAX_CAP && o.data == o.str->data);
  /* A later piece answers false again and raises no second error. */
  assert(!scr_re_replace_out_reserve(&o, 0));
  assert(o.lost && throws == 1);
  scr_str_release(o.str);
  printf("regex reserve: lost=%d, RangeError \"%s\"\n", (int)o.lost, thrown);
  return 0;
}
