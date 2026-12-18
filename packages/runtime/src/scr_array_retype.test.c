/* Retyping an array's element ops (scr_arr_retype_ops) keeps the array's
 * storage flags. Two cases:
 *
 * - an ordinary array grown past its capacity keeps its dense storage and
 *   cycle/states flags across a retype, and pushes/reads after it see every
 *   element;
 * - an array whose new element ops have no registry id left (the descriptor
 *   spills to the array's extended form) keeps SCR_ARR_HAS_EXT: the ext that
 *   now holds the element ops is still found by later operations. Writing
 *   the flags read before scr_arr_ext allocated it drops the flag, and the
 *   next push/read treats the array as inline and crashes.
 *
 * Every element is released exactly once through the ops the array carries
 * when it is destroyed.
 */
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static long released = 0;

static void *test_retain(void *p) { return p; }
static void test_release(void *p) {
  if (p) released++;
}

int main(void) {
  static ScrArrOps ops_a = {test_retain, test_release, NULL, 0, 0};
  static ScrArrOps ops_b = {test_retain, test_release, NULL, 0, 0};
  char slots[256];
  memset(slots, 1, sizeof slots);

  /* A normal array grown past its capacity, retyped to another normal
   * descriptor, then pushed and read again. */
  ScrArr *a = scr_arr_new_ops(&ops_a, 2);
  for (int i = 0; i < 40; i++) scr_arr_push_ref(a, &slots[i]);
  scr_arr_retype_ops(a, &ops_b);
  for (int i = 40; i < 80; i++) scr_arr_push_ref(a, &slots[i]);
  assert((size_t)scr_arr_len(a) == 80);
  for (int i = 0; i < 80; i++) assert(scr_arr_borrow_ref(a, i) == &slots[i]);
  scr_arr_release(a);
  assert(released == 80);

  /* Fill the ops registry so a fresh descriptor has no id left and its ops
   * live in the array's extended form. */
  static ScrArrOps fillers[SCR_ARR_OPS_OVERFLOW];
  for (int i = 0; i < SCR_ARR_OPS_OVERFLOW; i++) {
    fillers[i].retain = test_retain;
    fillers[i].release = test_release;
    fillers[i].trace = NULL;
    fillers[i].id = 0;
    fillers[i].flags = 0;
    (void)scr_arr_ops_register(&fillers[i]);
  }
  static ScrArrOps ops_spill = {test_retain, test_release, NULL, 0, 0};
  assert(scr_arr_ops_id(&ops_spill) == SCR_ARR_OPS_OVERFLOW);

  ScrArr *b = scr_arr_new_ops(&ops_a, 2);
  for (int i = 0; i < 40; i++) scr_arr_push_ref(b, &slots[i]);
  released = 0;
  scr_arr_retype_ops(b, &ops_spill); /* allocates the ext for the ops */
  for (int i = 40; i < 80; i++) scr_arr_push_ref(b, &slots[i]);
  assert((size_t)scr_arr_len(b) == 80);
  for (int i = 0; i < 80; i++) assert(scr_arr_borrow_ref(b, i) == &slots[i]);
  scr_arr_release(b);
  assert(released == 80);

  printf("array retype checks passed\n");
  return 0;
}
