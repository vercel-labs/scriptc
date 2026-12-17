/* A dynamic container stores the replacement in a slot (or drops the slot
 * from its length) before it releases the slot's old value. The release can
 * end the old value's life, and its teardown releases the old value's own
 * children: a child that survives becomes a cycle candidate, and with a
 * nursery trigger of one that release runs a collector pass at once
 * (scr_cyc_on_release). The pass traces the container through the child's
 * back edge, so a slot that still names the freed value is a
 * use-after-free in scr_dyn_trace_v.
 *
 * Each case builds `holder -> old -> {a, b} -> holder`, where `old` is held
 * only by the slot being rewritten and `a` and `b` also by other slots of
 * `holder`, then rewrites the slot. The nursery buffers its first new
 * candidate inline (scr_cyc_append), so `old` leaves two survivors behind:
 * the second one's release runs the pass. Setup runs with the collector
 * suspended, so no earlier pass promotes the graph out of the nursery. The empty-array case checks that
 * unshift and splice with nothing to move pass no NULL buffer to memmove.
 *
 * Built by scr_dyn_release_order.test.ts; under SCRIPTC_SAN=1 with
 * ASan/UBSan and the RC audit, so a stale slot is a report. Run with one
 * case name per process. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

/* `child.back = holder`: the edge the collector follows into `holder`. */
static ScrDyn *new_child(ScrDyn *holder) {
  ScrDyn *child = scr_dyn_new_obj();
  scr_dyn_obj_set(child, "back", 4, scr_dyn_retain(holder));
  return child;
}

/* `{ a, b }`, held by nothing but the slot it is stored in. */
static ScrDyn *new_old(ScrDyn *a, ScrDyn *b) {
  ScrDyn *old = scr_dyn_new_obj();
  scr_dyn_obj_set(old, "a", 1, scr_dyn_retain(a));
  scr_dyn_obj_set(old, "b", 1, scr_dyn_retain(b));
  return old;
}

/* [old, a, b], with a -> holder and b -> holder. */
static ScrDyn *new_holder_array(void) {
  ScrDyn *holder = scr_dyn_new_arr();
  ScrDyn *a = new_child(holder);
  ScrDyn *b = new_child(holder);
  scr_dyn_arr_push(holder, new_old(a, b));
  scr_dyn_arr_push(holder, a);
  scr_dyn_arr_push(holder, b);
  return holder;
}

static void finish(ScrDyn *holder) {
  scr_dyn_release(holder);
  scr_collect_cycles();
}

/* A sealed array's shift moves every element down before it throws at the
 * last index: slot 0's element is released as slot 1's is stored. */
static void case_sealed_shift(void) {
  scr_cyc_suspend();
  ScrDyn *holder = new_holder_array();
  scr_dyn_release(scr_dyn_seal(holder));
  scr_cyc_resume();
  ScrDyn *result = scr_dyn_invoke(holder, "shift", NULL, 0, "shift");
  if (result || !scr_exc_pending()) puts("FAILED: sealed shift did not throw");
  scr_exc_clear();
  finish(holder);
}

/* delete arr[0]: the slot becomes a hole holding undefined. */
static void case_array_delete(void) {
  scr_cyc_suspend();
  ScrDyn *holder = new_holder_array();
  scr_cyc_resume();
  ScrStr *key = scr_str_new("0", 1);
  scr_dyn_key_delete(holder, key, true);
  scr_str_release(key);
  if (scr_exc_pending()) puts("FAILED: delete threw");
  finish(holder);
}

/* Object.setPrototypeOf(holder, null), where the old prototype is `old`. */
static void case_set_prototype(void) {
  scr_cyc_suspend();
  ScrDyn *holder = scr_dyn_new_obj();
  ScrDyn *a = new_child(holder);
  ScrDyn *b = new_child(holder);
  ScrDyn *old = new_old(a, b);
  scr_dyn_release(scr_dyn_set_prototype(holder, old));
  scr_dyn_release(old);
  scr_dyn_obj_set(holder, "a", 1, a);
  scr_dyn_obj_set(holder, "b", 1, b);
  ScrDyn *null_value = scr_dyn_new_null();
  scr_cyc_resume();
  ScrDyn *result = scr_dyn_set_prototype(holder, null_value);
  if (!result) puts("FAILED: setPrototypeOf threw");
  scr_dyn_release(result);
  scr_dyn_release(null_value);
  finish(holder);
}

/* A native field table's symbol field reset to its undefined placeholder
 * (scr_dyn_symbol_key_placeholder), where the field held `old`. */
static void case_symbol_placeholder(void) {
  scr_cyc_suspend();
  ScrDyn *holder = scr_dyn_new_obj();
  ScrDyn *a = new_child(holder);
  ScrDyn *b = new_child(holder);
  ScrDyn *old = new_old(a, b);
  ScrSym *sym = scr_sym_new(NULL);
  ScrDyn *key = scr_dyn_new_symbol(sym);
  scr_sym_release(sym);
  scr_dyn_key_set_computed(holder, key, old);
  scr_dyn_release(old);
  scr_dyn_obj_set(holder, "a", 1, a);
  scr_dyn_obj_set(holder, "b", 1, b);
  scr_cyc_resume();
  scr_dyn_symbol_key_placeholder(holder, key);
  if (scr_exc_pending()) puts("FAILED: placeholder threw");
  scr_dyn_release(key);
  finish(holder);
}

/* splice(0, 1) hands the removed element to the result array, which still
 * owns it when the slot's reference is dropped, so the pass that release
 * runs finds every element alive. */
static void case_splice_remove(void) {
  scr_cyc_suspend();
  ScrDyn *holder = new_holder_array();
  ScrDyn *args[] = {scr_dyn_new_num(0), scr_dyn_new_num(1)};
  scr_cyc_resume();
  ScrDyn *removed = scr_dyn_invoke(holder, "splice", args, 2, "splice");
  if (!removed || removed->kind != SCR_DYN_ARR || removed->v.arr.len != 1 || holder->v.arr.len != 2)
    puts("FAILED: splice(0, 1) result");
  scr_dyn_release(removed);
  scr_dyn_release(args[0]);
  scr_dyn_release(args[1]);
  finish(holder);
}

/* [].unshift() and [].splice(0, 0) on an array that never allocated. */
static void case_empty_moves(void) {
  ScrDyn *empty = scr_dyn_new_arr();
  scr_dyn_release(scr_dyn_invoke(empty, "unshift", NULL, 0, "unshift"));
  ScrDyn *args[] = {scr_dyn_new_num(0), scr_dyn_new_num(0)};
  ScrDyn *removed = scr_dyn_invoke(empty, "splice", args, 2, "splice");
  if (!removed || removed->v.arr.len != 0 || empty->v.arr.len != 0) puts("FAILED: empty splice result");
  scr_dyn_release(removed);
  scr_dyn_release(args[0]);
  scr_dyn_release(args[1]);
  scr_dyn_release(empty);
}

int main(int argc, char **argv) {
  scr_init();
  /* A pass re-arms the trigger: from here every new candidate collects. */
  scr_cyc_set_nursery_threshold(1);
  scr_collect_cycles();
  const char *name = argc > 1 ? argv[1] : "";
  if (!strcmp(name, "sealed-shift")) case_sealed_shift();
  else if (!strcmp(name, "array-delete")) case_array_delete();
  else if (!strcmp(name, "set-prototype")) case_set_prototype();
  else if (!strcmp(name, "symbol-placeholder")) case_symbol_placeholder();
  else if (!strcmp(name, "splice-remove")) case_splice_remove();
  else if (!strcmp(name, "empty-moves")) case_empty_moves();
  else {
    printf("FAILED: unknown case %s\n", name);
    return 1;
  }
  printf("%s ok\n", name);
  return 0;
}
