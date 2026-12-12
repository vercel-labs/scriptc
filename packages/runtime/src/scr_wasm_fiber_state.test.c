/* White-box checks for the WebAssembly runtime's per-stack execution state
 * (scr_wasm.c): the trap entry stack and the stack limit translated code
 * checks belong to the stack that is running. Two fibers' records stay
 * separate across switches, the main stack keeps its own, a fiber that never
 * runs Wasm allocates none, and the externref keeps belong to the thread and
 * outlive the record of the stack that kept them, released only when the
 * thread's last live Wasm call ends. Built by scr_wasm_fiber_state.test.ts;
 * the unit is included so the records and the binding are reachable without
 * exporting them. */
#include "scr_runtime.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_wasm.c"

int main(void) {
  /* The main stack starts on the static record, with no limit yet. */
  assert(scr_wasm_live() == &scr_wasm_main_state);
  assert(scr_wasm_stack_limit == 0);

  /* Each fiber gets a record of its own, and switching binds its values. */
  void *fiber_a = NULL;
  void *fiber_b = NULL;
  scr_wasm_fiber_enter(&fiber_a);
  ScrWasmFiberState *a = scr_wasm_live();
  assert(fiber_a == a);
  ScrWasmEntry marker_a = {0};
  a->top = &marker_a;
  a->running = true;
  a->trap_code = 7;
  a->stack_limit = 111;
  /* The thread-local mirror follows the record the binding names. */
  scr_wasm_fiber_enter(&fiber_a);
  assert(scr_wasm_stack_limit == 111);

  scr_wasm_fiber_enter(&fiber_b);
  ScrWasmFiberState *b = scr_wasm_live();
  assert(fiber_b == b && b != a);
  /* Nothing of the first fiber's stack leaks into the second's. */
  assert(b->top == NULL && !b->running && b->trap_code == 0);
  assert(b->stack_limit == 0 && scr_wasm_stack_limit == 0);
  b->stack_limit = 222;

  scr_wasm_fiber_enter(&fiber_a);
  assert(scr_wasm_live() == a);
  assert(a->top == &marker_a && a->running && a->trap_code == 7);
  assert(scr_wasm_stack_limit == 111);

  scr_wasm_fiber_enter(&fiber_b);
  assert(scr_wasm_stack_limit == 222);

  /* The main stack keeps its record and values across fiber switches. */
  scr_wasm_fiber_enter(NULL);
  assert(scr_wasm_live() == &scr_wasm_main_state);
  assert(scr_wasm_live()->top == NULL);
  assert(scr_wasm_stack_limit == 0);

  /* A fiber that never runs Wasm allocates no record. */
  void *fiber_c = NULL;
  scr_wasm_fiber_enter(&fiber_c);
  assert(fiber_c == NULL);
  assert(scr_wasm_stack_limit == 0);
  scr_wasm_fiber_enter(NULL);

  /* A kept reference belongs to the thread's list, not to the stack that
   * kept it: freeing that stack's record leaves it retained, and only the
   * last live Wasm call's leave releases it. */
  scr_wasm_fiber_enter(&fiber_a);
  ScrDyn *value = scr_dyn_new_obj(); /* the test's reference */
  scr_wasm_keep(value);               /* the thread's list */
  assert(value->rc == 2);
  scr_wasm_fiber_enter(NULL);
  scr_wasm_fiber_state_free(fiber_a);
  assert(value->rc == 2); /* the record owned no reference */
  scr_wasm_live_calls = 1; /* a Wasm call on another stack is still live */
  scr_wasm_leave();
  assert(value->rc == 2);
  scr_wasm_live_calls = 0;
  scr_wasm_leave();
  assert(value->rc == 1);
  scr_dyn_release(value);

  /* A record with nothing kept frees cleanly (the sanitized build's leak
   * check reports the record or its keep array if either stays). */
  scr_wasm_fiber_state_free(fiber_b);

  puts("wasm state stays per stack and a fiber's record follows it");
  return 0;
}
