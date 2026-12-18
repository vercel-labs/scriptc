/* Unit tests for the builtin-constructor owner query (scr_builtin_values.c,
 * scr_bv_owner_of through scr_dyn_builtin_owner_fn): a function value the
 * runtime does not intern asks the program's static-member lookup for the key
 * "". The answer for an immortal identity root is kept, so the lookup runs
 * once per such function; a refcounted root is asked every time, since its
 * address can later name another function. Built with ASan and
 * -DSCR_RC_AUDIT; exits nonzero on any failure.
 */
#include "../src/scr_runtime.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>
#ifdef SCR_WORKERS
#include <pthread.h>
#endif

static int failures = 0;
#define CHECK(cond)                                                            \
  do {                                                                         \
    if (!(cond)) {                                                             \
      failures++;                                                              \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);          \
    }                                                                          \
  } while (0)

/* Interned closures of declared functions are immortal (rc == SIZE_MAX). */
static ScrClosure string_ctor = {.rc = SIZE_MAX};
static ScrClosure component = {.rc = SIZE_MAX};
static ScrClosure others[40];

static ScrClosure *string_heap;
static int lookups;
/* 1: the lookup raises an exception and answers NULL; 2: it raises one and
 * still answers "String". */
static int lookup_throws;
static ScrClosure throwing_null = {.rc = SIZE_MAX};
static ScrClosure throwing_named = {.rc = SIZE_MAX};
static ScrClosure pending_root = {.rc = SIZE_MAX};

/* The program's lookup: the key "" names the constructor a function is. */
static ScrDyn *lookup_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  lookups++;
  if (lookup_throws) {
    scr_throw_error_msg_code(SCR_ERR_ERROR, "lookup threw", 12, "TEST");
    if (lookup_throws == 1) return NULL;
    ScrStr *name = scr_str_new("String", 6);
    ScrDyn *answer = scr_dyn_new_str(name);
    scr_str_release(name);
    return answer;
  }
  if (argc != 2 || args[1]->kind != SCR_DYN_STR || args[1]->v.str->len != 0) return scr_dyn_new_null();
  ScrClosure *identity = scr_closure_identity(args[0]->v.fn.clo);
  if (identity != &string_ctor && identity != string_heap) return scr_dyn_new_null();
  ScrStr *name = scr_str_new("String", 6);
  ScrDyn *answer = scr_dyn_new_str(name);
  scr_str_release(name);
  return answer;
}

static ScrDyn *call_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_undefined();
}

static const char *owner(ScrDyn *fn) { return scr_dyn_builtin_owner_fn(fn); }

static bool is(const char *got, const char *want) {
  return want ? got != NULL && strcmp(got, want) == 0 : got == NULL;
}

static void install_lookup(void) {
  ScrDyn *lookup = scr_dyn_new_func(scr_closure_new(NULL, 0), lookup_thunk, 2, "native:function", "lookup");
  scr_builtin_statics_install(lookup);
  scr_dyn_release(lookup);
}

#ifdef SCR_WORKERS
/* A script thread has its own lookup and its own cache: the main thread's
 * entry for a root is no hit here. The main thread waits for it, so the
 * lookup counter is never touched by two threads at once. */
static void *statics_thread(void *arg) {
  (void)arg;
  scr_context_enter(2);
  scr_init();
  install_lookup();
  ScrDyn *string_fn = scr_dyn_new_func(&string_ctor, call_thunk, 1, NULL, "String");
  int before = lookups;
  CHECK(is(owner(string_fn), "String"));
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == before + 1);
  scr_dyn_release(string_fn);
  scr_context_cleanup();
  CHECK(scr_dyn_builtin_owner_fn == NULL);
  return NULL;
}
#endif

int main(void) {
  scr_init();
  install_lookup();
  CHECK(scr_dyn_builtin_owner_fn != NULL);

  /* An immortal primitive constructor: answered once, then from the cache. */
  ScrDyn *string_fn = scr_dyn_new_func(&string_ctor, call_thunk, 1, NULL, "String");
  lookups = 0;
  CHECK(is(owner(string_fn), "String"));
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == 1);
  /* A second box of the same closure is the same function. */
  ScrDyn *string_again = scr_dyn_new_func(&string_ctor, call_thunk, 1, NULL, "String");
  CHECK(is(owner(string_again), "String"));
  CHECK(lookups == 1);
  /* A refcounted signature adapter of it has its identity root, so it is
   * answered from the root's entry. */
  ScrClosure *adapter = scr_closure_new(NULL, 0);
  scr_closure_adopt_identity(adapter, &string_ctor, 1);
  ScrDyn *adapter_fn = scr_dyn_new_func(adapter, call_thunk, 1, NULL, "String");
  CHECK(adapter_fn->kind == SCR_DYN_FUNC);
  CHECK(is(owner(adapter_fn), "String"));
  CHECK(lookups == 1);
  scr_dyn_release(adapter_fn);

  /* An immortal ordinary function (a component): no owner, asked once. */
  ScrDyn *component_fn = scr_dyn_new_func(&component, call_thunk, 1, NULL, "Button");
  lookups = 0;
  for (int i = 0; i < 5; i++) CHECK(is(owner(component_fn), NULL));
  CHECK(lookups == 1);

  /* An answer given with an exception pending is not kept, whether the
   * lookup raised it (answering NULL or a name) or it was pending already. */
  ScrDyn *throwing_null_fn = scr_dyn_new_func(&throwing_null, call_thunk, 1, NULL, "f");
  ScrDyn *throwing_named_fn = scr_dyn_new_func(&throwing_named, call_thunk, 1, NULL, "f");
  ScrDyn *pending_fn = scr_dyn_new_func(&pending_root, call_thunk, 1, NULL, "f");
  lookups = 0;
  lookup_throws = 1;
  CHECK(is(owner(throwing_null_fn), NULL));
  CHECK(scr_exc_pending());
  scr_exc_clear();
  lookup_throws = 2;
  CHECK(is(owner(throwing_named_fn), "String"));
  CHECK(scr_exc_pending());
  scr_exc_clear();
  lookup_throws = 0;
  CHECK(lookups == 2);
  CHECK(is(owner(throwing_null_fn), NULL));
  CHECK(is(owner(throwing_named_fn), NULL));
  CHECK(lookups == 4);
  CHECK(is(owner(throwing_null_fn), NULL));
  CHECK(is(owner(throwing_named_fn), NULL));
  CHECK(lookups == 4);
  scr_throw_error_msg_code(SCR_ERR_ERROR, "pending", 7, "TEST");
  CHECK(is(owner(pending_fn), NULL));
  CHECK(lookups == 5);
  scr_exc_clear();
  CHECK(is(owner(pending_fn), NULL));
  CHECK(is(owner(pending_fn), NULL));
  CHECK(lookups == 6);
  scr_dyn_release(pending_fn);
  scr_dyn_release(throwing_named_fn);
  scr_dyn_release(throwing_null_fn);

  /* A refcounted closure is asked every time, whatever it answers. */
  ScrDyn *heap_fn = scr_dyn_new_func(scr_closure_new(NULL, 0), call_thunk, 1, NULL, "arrow");
  lookups = 0;
  CHECK(is(owner(heap_fn), NULL));
  CHECK(is(owner(heap_fn), NULL));
  CHECK(lookups == 2);
  string_heap = scr_closure_new(NULL, 0);
  ScrDyn *string_heap_fn = scr_dyn_new_func(string_heap, call_thunk, 1, NULL, "String");
  lookups = 0;
  CHECK(is(owner(string_heap_fn), "String"));
  CHECK(is(owner(string_heap_fn), "String"));
  CHECK(lookups == 2);

  /* More immortal functions than the cache holds (16 entries, replaced
   * oldest first). Sixteen fresh roots fill it and push out the entries
   * above; each is asked once and then answered from the cache. */
  ScrDyn *fns[40];
  for (size_t i = 0; i < 40; i++) {
    others[i].rc = SIZE_MAX;
    fns[i] = scr_dyn_new_func(&others[i], call_thunk, 0, NULL, "f");
  }
  lookups = 0;
  for (size_t i = 0; i < 16; i++) CHECK(is(owner(fns[i]), NULL));
  CHECK(lookups == 16);
  for (size_t i = 0; i < 16; i++) CHECK(is(owner(fns[i]), NULL));
  CHECK(lookups == 16);
  /* The pushed-out primitive constructor is asked exactly once more, keeps
   * its answer, and is then a hit again. */
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == 17);
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == 17);
  /* Its new entry replaced the oldest one (fns[0]), which is asked once
   * more; the newest (fns[15]) is still a hit. */
  CHECK(is(owner(fns[15]), NULL));
  CHECK(lookups == 17);
  CHECK(is(owner(fns[0]), NULL));
  CHECK(lookups == 18);
  CHECK(is(owner(fns[0]), NULL));
  CHECK(lookups == 18);
  /* Every answer stays right while the rest cycle through. */
  for (size_t i = 0; i < 40; i++) CHECK(is(owner(fns[i]), NULL));
  CHECK(is(owner(string_fn), "String"));
  CHECK(is(owner(component_fn), NULL));
  for (size_t i = 0; i < 40; i++) scr_dyn_release(fns[i]);

#ifdef SCR_WORKERS
  /* Another thread starts from an empty cache, and the main thread's
   * entries stay hits after it ends. */
  lookups = 0;
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == 0);
  pthread_t thread;
  CHECK(pthread_create(&thread, NULL, statics_thread, NULL) == 0);
  CHECK(pthread_join(thread, NULL) == 0);
  CHECK(lookups == 1);
  CHECK(is(owner(string_fn), "String"));
  CHECK(lookups == 1);
#endif

  scr_dyn_release(string_heap_fn);
  scr_dyn_release(heap_fn);
  scr_dyn_release(component_fn);
  scr_dyn_release(string_again);
  scr_dyn_release(string_fn);
#ifdef SCR_WORKERS
  /* The context's cleanup resets the statics state (the lookup, the hooks
   * and the cache). */
  scr_context_cleanup();
  CHECK(scr_dyn_builtin_owner_fn == NULL);
#endif
  if (failures) {
    fprintf(stderr, "%d builtin statics check(s) failed\n", failures);
    return 1;
  }
  fprintf(stderr, "all builtin statics tests passed\n");
  return 0;
}
