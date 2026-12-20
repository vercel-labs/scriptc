#include "scr_async.h"
#include "scr_dyn.h"
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>

static ScrDyn *g_pending;

static ScrDyn *pending_disposer(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_retain(g_pending);
}

int main(void) {
  const long before = scr_als_live_contexts();
  g_pending = scr_dyn_new_promise(scr_promise_new());
  const double store = scr_als_new();
  ScrDyn *store_value = scr_dyn_new_obj();
  scr_dyn_obj_set(store_value, "p", 1, scr_dyn_retain(g_pending));
  ScrAlsCtx *prev = scr_als_enter(store, store_value);
  ScrDyn *stack = scr_async_disposable_stack_new();
  ScrDyn *value = scr_dyn_new_num(1);
  ScrDyn *disposer = scr_dyn_new_func(scr_closure_new(NULL, 0), pending_disposer, 0, "()", "dispose");
  assert(scr_async_disposable_stack_adopt(stack, value, disposer));
  ScrDyn *disposal = scr_dyn_invoke(stack, "disposeAsync", NULL, 0, "disposeAsync");
  assert(disposal != NULL);
  scr_als_restore(prev);
  scr_dyn_release(disposal);
  scr_dyn_release(value);
  scr_dyn_release(disposer);
  scr_dyn_release(stack);
  scr_dyn_release(g_pending);
  g_pending = NULL;
  scr_dyn_release(store_value);
  scr_collect_cycles();
  const long after = scr_als_live_contexts();
  printf("als contexts %ld -> %ld\n", before, after);
  assert(after == before);
  printf("abandoned disposal reclaims its captured store\n");
  return 0;
}
