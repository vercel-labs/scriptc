/* Native i64/u64 payload access and radix formatting (scr_ints.c). The
 * payload checks use bit patterns that are NOT ordinary integers (a
 * signaling-NaN shape and INT64_MIN) to prove nothing passes through a
 * double conversion on the way in or out. Prints one line per check; the
 * runner compares the output. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

static bool str_is(const ScrStr *s, const char *want) {
  size_t len = strlen(want);
  return s != NULL && s->len == len && memcmp(s->data, want, len) == 0;
}

static void check_str(const char *what, ScrStr *got, const char *want) {
  bool ok = str_is(got, want);
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted %s, got %.*s\n", want, (int)(got ? got->len : 0),
           got ? got->data : "");
    failures++;
  }
  scr_str_release(got);
}

static void check_bits(const char *what, uint64_t got, uint64_t want) {
  bool ok = got == want;
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted 0x%016llx, got 0x%016llx\n", (unsigned long long)want,
           (unsigned long long)got);
    failures++;
  }
}

static uint64_t sNaN_pattern(void) {
  /* Signaling NaN: quieting it would be an observable bit change. */
  return UINT64_C(0x7ff0000000000001);
}

int main(void) {
  /* ── radix formatting ── */
  check_str("i64 zero", scr_i64_to_str(0, 10), "0");
  check_str("i64 negative", scr_i64_to_str(-255, 16), "-ff");
  check_str("i64 min decimal", scr_i64_to_str(INT64_MIN, 10), "-9223372036854775808");
  check_str("i64 max decimal", scr_i64_to_str(INT64_MAX, 10), "9223372036854775807");
  check_str("i64 binary", scr_i64_to_str(5, 2), "101");
  check_str("u64 max decimal", scr_u64_to_str(UINT64_MAX, 10), "18446744073709551615");
  check_str("u64 base36", scr_u64_to_str(UINT64_C(35), 36), "z");
  check_str("u64 zero", scr_u64_to_str(0, 10), "0");

  /* ── box payload ── */
  ScrBox *box = scr_box_new(SCR_BOX_F64);
  scr_box_set_i64(box, sNaN_pattern());
  check_bits("box sNaN round trip", scr_box_get_i64(box), sNaN_pattern());
  scr_box_set_i64(box, (uint64_t)INT64_MIN);
  check_bits("box INT64_MIN", scr_box_get_i64(box), (uint64_t)INT64_MIN);
  scr_box_release(box);

  /* ── union payload ── */
  ScrUnion *u = scr_union_new_i64(3, sNaN_pattern());
  check_bits("union sNaN round trip", scr_union_get_i64(u), sNaN_pattern());
  check_bits("union tag", (uint64_t)u->tag, 3);
  scr_union_release(u);

  /* ── array slots ── */
  ScrArr *a = scr_arr_new(SCR_ELEM_F64, 2);
  scr_arr_push_i64(a, sNaN_pattern());
  scr_arr_push_i64(a, UINT64_C(0xffffffffffffffff));
  check_bits("array push/get 0", scr_arr_get_i64(a, 0), sNaN_pattern());
  check_bits("array push/get 1", scr_arr_get_i64(a, 1), UINT64_MAX);
  scr_arr_set_i64(a, 0, (uint64_t)INT64_MIN);
  check_bits("array set/get", scr_arr_get_i64(a, 0), (uint64_t)INT64_MIN);
  check_bits("array pop", scr_arr_pop_i64(a), UINT64_MAX);
  ScrArr *copy = scr_arr_slice_i64(a, 0, 1);
  check_bits("array slice", scr_arr_get_i64(copy, 0), (uint64_t)INT64_MIN);
  scr_arr_release(copy);
  scr_arr_release(a);

  printf(failures == 0 ? "ints checks passed\n" : "ints checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
