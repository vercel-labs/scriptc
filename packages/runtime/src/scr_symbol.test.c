#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

#ifdef SCR_RC_AUDIT
/* scr_string.c's count of live heap strings: a symbol read that hands the
 * caller the box's own reference leaves the count where it was once the box
 * is released. A read that keeps a second reference for itself leaks the
 * text for good. */
long scr_str_live_count(void);
#endif

/* Make a well-known symbol the way a program's first `Symbol.<name>` read
 * does (scr_symbol.c's hook), which installs the box scr_json.c compares
 * against. */
static void make_well_known(const char *name, size_t len) {
  assert(scr_sym_well_known_make_hook != NULL);
  scr_sym_well_known_make_hook(name, len);
}

/* A well-known symbol's box (+1), for a symbol the runtime keeps no accessor
 * for. Interning answers the same symbol `Symbol.dispose` names. */
static ScrDyn *well_known_symbol(const char *name, size_t len) {
  ScrStr *text = scr_str_new(name, len);
  ScrSym *symbol = scr_sym_well_known(text);
  scr_str_release(text);
  ScrDyn *box = scr_dyn_new_symbol(symbol);
  scr_sym_release(symbol);
  return box;
}

/* DisposableStack.prototype carries Symbol.toStringTag: the class name. The
 * read returns a new string to the caller, so the value owns exactly one
 * reference and releasing it frees the text. */
static void to_string_tag_reads_one_reference(const ScrDyn *tag_key) {
  ScrDyn *stack = scr_disposable_stack_new();
  assert(stack != NULL && scr_disposable_stack_is(stack));

  ScrDyn *tag = scr_dyn_symbol_key_get(stack, tag_key, false);
  assert(tag != NULL && tag->kind == SCR_DYN_STR);
  assert(tag->v.str->len == 15 && memcmp(tag->v.str->data, "DisposableStack", 15) == 0);
  assert(tag->v.str->rc == 1);
  scr_dyn_release(tag);

#ifdef SCR_RC_AUDIT
  long strings = scr_str_live_count();
#endif
  for (int i = 0; i < 1000; i++) {
    ScrDyn *repeat = scr_dyn_symbol_key_get(stack, tag_key, false);
    assert(repeat != NULL && repeat->kind == SCR_DYN_STR);
    scr_dyn_release(repeat);
  }
#ifdef SCR_RC_AUDIT
  assert(scr_str_live_count() == strings);
#endif

  scr_dyn_release(stack);
}

/* [Symbol.dispose] is the dispose method itself, the same function value the
 * `dispose` member answers, as DisposableStack.prototype holds in Node. */
static void dispose_reads_the_method(const ScrDyn *dispose_key) {
  ScrDyn *stack = scr_disposable_stack_new();
  ScrDyn *by_symbol = scr_dyn_symbol_key_get(stack, dispose_key, false);
  ScrDyn *by_name = scr_dyn_obj_read(stack, "dispose", 7);
  assert(by_symbol != NULL && by_symbol->kind == SCR_DYN_FUNC);
  assert(by_name != NULL && by_name->kind == SCR_DYN_FUNC);
  assert(by_symbol == by_name);
  scr_dyn_release(by_name);
  scr_dyn_release(by_symbol);
  scr_dyn_release(stack);
}

int main(void) {
  make_well_known("toStringTag", 11);
  make_well_known("dispose", 7);

  const ScrDyn *tag_key = scr_dyn_to_string_tag_symbol();
  assert(tag_key != NULL && tag_key->kind == SCR_DYN_SYMBOL);
  to_string_tag_reads_one_reference(tag_key);

  ScrDyn *dispose_key = well_known_symbol("dispose", 7);
  dispose_reads_the_method(dispose_key);
  scr_dyn_release(dispose_key);

  printf("disposable stack symbols: one reference per tag read\n");
  return 0;
}
