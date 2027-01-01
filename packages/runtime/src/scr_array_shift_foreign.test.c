/* A compact reference array holds a foreign element as a token into its
 * out-of-line vector. shift() moves the payload out of the dense slot with
 * ownership transferred to the caller, so the token must be recycled rather
 * than left marked used: a long-lived queue that enqueues dynamic elements
 * and shifts them out would otherwise grow that vector by one entry per
 * shift, leaking native table memory for the array's whole life.
 *
 * The queue below keeps eight elements in flight through 400 shifts, so the
 * vector must stay bounded by the peak occupancy (eight tokens); before the
 * fix it held one entry per shift. Every payload is read after the shift and
 * released exactly once by the caller, so the sanitized build reports a
 * payload freed (or used) twice, never merely moved out. */
#include "scr_runtime.h"

#include <stdio.h>

#define QUEUE_DEPTH 8
#define ROUNDS 400

static int failures;

static void check(const char *what, bool ok) {
  if (ok) return;
  printf("%s: FAILED\n", what);
  failures++;
}

/* Element ops of the compact reference array: the tokens are the point, so
 * the element type itself counts nothing. */
static void *test_retain(void *p) { return p; }
static void test_release(void *p) { (void)p; }

int main(void) {
  static ScrArrOps ops = {test_retain, test_release, NULL, 0, SCR_ARR_OPS_COMPACT};
  ScrArr *queue = scr_arr_new_ops(&ops, QUEUE_DEPTH);
  double next_in = 0, next_out = 0;

  /* Enqueue one dynamic number at the end, leaving the array's reference. */
  for (int i = 0; i < QUEUE_DEPTH; i++) {
    ScrDyn *v = scr_dyn_new_num(next_in++);
    check("enqueue", scr_arr_set_foreign(queue, (double)scr_arr_len(queue), v));
    scr_dyn_release(v);
  }

  struct ScrArrExt *ext = scr_arr_ext_of(queue);
  check("foreign vector populated", ext != NULL && ext->foreign_len == QUEUE_DEPTH);
  size_t peak = ext != NULL ? ext->foreign_len : 0;

  for (int round = 0; round < ROUNDS; round++) {
    uint64_t slot = 0;
    uint8_t state = scr_arr_shift_state(queue, &slot);
    check("shift reports a foreign element", state == SCR_ARR_FOREIGN && slot != 0);
    ScrDyn *out = (ScrDyn *)(uintptr_t)slot;
    /* The payload moved out intact: it is still readable here. */
    check("shift transfers the payload", scr_dyn_number_coerce(out) == next_out);
    next_out += 1;
    scr_dyn_release(out);

    ScrDyn *v = scr_dyn_new_num(next_in++);
    check("re-enqueue", scr_arr_set_foreign(queue, (double)scr_arr_len(queue), v));
    scr_dyn_release(v);
  }

  check("length holds", scr_arr_len(queue) == QUEUE_DEPTH);
  /* The element left at the front is the next one enqueued. */
  ScrDyn *head = scr_arr_get_foreign(queue, 0);
  check("front element", head != NULL && scr_dyn_number_coerce(head) == next_out);
  scr_dyn_release(head);
  /* Bounded by the peak occupancy, not by the number of shifts. */
  ext = scr_arr_ext_of(queue);
  check("foreign vector bounded", ext != NULL && ext->foreign_len <= peak);
  printf("foreign tokens in flight: %zu of %d shifts\n",
         ext != NULL ? ext->foreign_len : 0, ROUNDS);

  scr_arr_release(queue);

  /* A compact value element keeps its slot: only a foreign element's token
   * is recycled, and the payload that replaces it stays readable. */
  ScrArr *mixed = scr_arr_new_ops(&ops, 2);
  static long instance;
  scr_arr_push_ref(mixed, &instance);
  /* A compact reference keeps only the low bits of an instance outside the
   * program-lifetime region, so the expected slot is the array's own read. */
  void *const expected = scr_arr_borrow_ref(mixed, 0);
  ScrDyn *second = scr_dyn_new_num(7);
  check("mixed enqueue", scr_arr_set_foreign(mixed, 1, second));
  scr_dyn_release(second);
  uint64_t slot = 0;
  check("dense shift reports a value", scr_arr_shift_state(mixed, &slot) == SCR_ARR_VALUE);
  check("value slot preserved", (void *)(uintptr_t)slot == expected);
  ScrDyn *survivor = scr_arr_get_foreign(mixed, 0);
  check("neighbour token preserved", survivor != NULL && scr_dyn_number_coerce(survivor) == 7);
  scr_dyn_release(survivor);
  scr_arr_release(mixed);

  /* Shifting a hole removes no element at all, so the foreign element behind
   * it keeps its token. */
  ScrArr *holed = scr_arr_new_ops(&ops, 2);
  ScrDyn *third = scr_dyn_new_num(9);
  check("holed enqueue", scr_arr_set_foreign(holed, 1, third));
  scr_dyn_release(third);
  check("hole shift", scr_arr_shift_state(holed, &slot) == SCR_ARR_HOLE);
  ScrDyn *moved = scr_arr_get_foreign(holed, 0);
  check("foreign element moved down", moved != NULL && scr_dyn_number_coerce(moved) == 9);
  scr_dyn_release(moved);
  scr_arr_release(holed);

  if (failures == 0) printf("array shift foreign checks passed\n");
  return failures == 0 ? 0 : 1;
}
