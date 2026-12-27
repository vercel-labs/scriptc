/* White-box checks for the WebAssembly runtime's per-stack execution state
 * and per-call externref keeps (scr_wasm.c): the trap entry stack and the
 * stack limit translated code checks belong to the stack that is running,
 * and each live call releases its own kept references when it returns.
 * Two fibers' records stay separate across switches, the main stack keeps
 * its own, a fiber that never runs Wasm allocates none, and a call inside a
 * call releases the values its import returned while the outer call still
 * keeps the value a store replaced. Built by scr_wasm_fiber_state.test.ts;
 * the unit is included so the records and the binding are reachable without
 * exporting them. */
#include "scr_runtime.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_wasm.c"

/* The two calls below stand for an export call (outer) whose import starts a
 * nested export call (inner) on the same thread. */
static ScrDyn *keep_probe;
static bool inner_released;

static void inner_call(void *inst, const uint64_t *args, uint64_t *results) {
  (void)inst;
  (void)args;
  (void)results;
  scr_wasm_keep(keep_probe);     /* as an import's externref result would */
  scr_wasm_keep_all(keep_probe); /* as a replaced table slot would */
}

/* A store that replaces a reference while calls are live on two fibers. */
static ScrDyn *shared_ref;

static void keep_all_call(void *inst, const uint64_t *args, uint64_t *results) {
  (void)inst;
  (void)args;
  (void)results;
  scr_wasm_keep_all(shared_ref);
}

static void noop_call(void *inst, const uint64_t *args, uint64_t *results) {
  (void)inst;
  (void)args;
  (void)results;
}

static void outer_call(void *inst, const uint64_t *args, uint64_t *results) {
  (void)inst;
  (void)args;
  (void)results;
  assert(scr_wasm_enter_ref(inner_call, NULL, NULL, NULL, NULL, NULL) == 0);
  scr_wasm_leave();
  /* The inner call's own two keeps are gone; the outer call's set keeps the
   * store's copy, and the test holds the other reference. */
  assert(keep_probe->rc == 2);
  assert(scr_wasm_live()->call_top != NULL);
  inner_released = true;
}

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

  /* Keeps belong to the running call. An inner call's import result is
   * released when that call returns, even though the outer call is still
   * live; the copy a store's old value gets in every live call's set stays
   * with the outer call until it returns. */
  scr_wasm_fiber_enter(&fiber_a);
  keep_probe = scr_dyn_new_obj(); /* the test's reference */
  assert(scr_wasm_enter_ref(outer_call, NULL, NULL, NULL, NULL, NULL) == 0);
  scr_wasm_leave();
  assert(inner_released);      /* the inner call released its own keeps */
  assert(keep_probe->rc == 1); /* the outer call released its set too */
  scr_dyn_release(keep_probe);
  scr_wasm_fiber_enter(NULL);

  /* A call chain follows its fiber: a call ending on one fiber does not pop
   * the other fiber's chain. */
  scr_wasm_fiber_enter(&fiber_a);
  assert(a->call_top == NULL);
  assert(scr_wasm_enter_ref(noop_call, NULL, NULL, NULL, NULL, NULL) == 0);
  ScrWasmCall *held = a->call_top;
  assert(held != NULL);
  scr_wasm_fiber_enter(&fiber_b);
  assert(b->call_top == NULL);
  assert(scr_wasm_enter_ref(noop_call, NULL, NULL, NULL, NULL, NULL) == 0);
  scr_wasm_leave();
  assert(b->call_top == NULL);
  scr_wasm_fiber_enter(&fiber_a);
  assert(a->call_top == held);
  scr_wasm_leave();
  assert(a->call_top == NULL);
  scr_wasm_fiber_enter(NULL);

  /* A store's old value is retained for the live calls of every fiber: while
   * a call on one fiber ends, a call on another fiber still holds it. */
  scr_wasm_fiber_enter(&fiber_a);
  assert(scr_wasm_enter_ref(noop_call, NULL, NULL, NULL, NULL, NULL) == 0);
  scr_wasm_fiber_enter(&fiber_b);
  shared_ref = scr_dyn_new_obj(); /* the test's reference */
  assert(scr_wasm_enter_ref(keep_all_call, NULL, NULL, NULL, NULL, NULL) == 0);
  assert(shared_ref->rc == 3); /* this fiber's call and the other fiber's */
  scr_wasm_leave();
  assert(shared_ref->rc == 2);
  scr_wasm_fiber_enter(&fiber_a);
  scr_wasm_leave();
  assert(shared_ref->rc == 1);
  scr_dyn_release(shared_ref);
  scr_wasm_fiber_enter(NULL);

  /* Each fiber's record frees cleanly once its calls have returned (the
   * sanitized build's leak check reports a record or keep array that stays). */
  scr_wasm_fiber_state_free(fiber_a);
  scr_wasm_fiber_state_free(fiber_b);

  puts("wasm state stays per stack, each call frees its keeps, and each fiber keeps its own call chain");
  return 0;
}
