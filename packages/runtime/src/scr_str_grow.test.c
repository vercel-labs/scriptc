/* White-box check for the string-builder growth policy (scr_string.h) and
 * for the catchable RangeError a builder raises past its limit. Built by
 * scr_str_grow.test.ts against scr_string.c with every unused section
 * dropped, so only scr_str_throw_too_long is linked in and the limits below
 * are a few dozen bytes: the whole check runs in milliseconds and never
 * allocates anything. */
#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static int throws;
static int throw_kind;
static char thrown[64];

/* The runtime's error delivery, recorded instead of delivered. */
void scr_throw_error_msg(int kind, const char *message, size_t len) {
  throws++;
  throw_kind = kind;
  assert(len < sizeof thrown);
  memcpy(thrown, message, len);
  thrown[len] = 0;
}

int main(void) {
  /* Doubling from a capacity at most half the limit stays geometric. */
  assert(scr_str_grow_cap(0, 40, 64) == 40);
  assert(scr_str_grow_cap(8, 20, 64) == 32);
  assert(scr_str_grow_cap(32, 40, 64) == 64);
  assert(scr_str_grow_cap(32, 64, 64) == 64);
  /* A required capacity already inside the block changes nothing. */
  assert(scr_str_grow_cap(64, 40, 64) == 64);
  assert(scr_str_grow_cap(0, 0, 64) == 0);
  /* When the next doubling would pass the limit, the exact required
   * capacity is chosen: a legal result above half the limit is never
   * rounded past it. */
  assert(scr_str_grow_cap(40, 41, 64) == 41);
  assert(scr_str_grow_cap(33, 63, 64) == 63);
  /* The real limit: 0x40000000 doubled to 0x80000000 and scr_str_regrow
   * trapped on the capacity a 1 GiB builder legitimately reached. */
  assert(scr_str_grow_cap((size_t)0x40000000, (size_t)0x40000001, SCR_STR_MAX_CAP) ==
         (size_t)0x40000001);
  assert(scr_str_grow_cap((size_t)0x3fffffff, (size_t)0x7fffffff, SCR_STR_MAX_CAP) ==
         (size_t)0x7fffffff);
  /* Past the limit no capacity can hold the result: the policy reports it. */
  assert(scr_str_grow_cap(32, 65, 64) == 0);
  assert(scr_str_grow_cap(64, (size_t)SCR_STR_MAX_CAP + 1, SCR_STR_MAX_CAP) == 0);
  /* The builder contract turns that report into Node's catchable
   * RangeError, not a process abort. */
  assert(throws == 0);
  scr_str_throw_too_long();
  assert(throws == 1);
  assert(throw_kind == SCR_ERR_RANGE);
  assert(strcmp(thrown, "Invalid string length") == 0);
  printf("near the cap: 0x40000000 + 1 -> 0x%zx, 0x3fffffff -> 0x%zx\n",
         scr_str_grow_cap((size_t)0x40000000, (size_t)0x40000001, SCR_STR_MAX_CAP),
         scr_str_grow_cap((size_t)0x3fffffff, (size_t)0x7fffffff, SCR_STR_MAX_CAP));
  printf("past the cap: RangeError \"%s\"\n", thrown);
  return 0;
}
