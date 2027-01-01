/* The native Proxy review cases that need the runtime's own entry points:
 * revoking a wrapper from inside a callback the operation is running, and
 * key dispatch. Each case builds the value graph a compiled program would
 * and drives the same entry the compiler's lowering calls.
 *
 * Where the operation keeps running past a revocation (the getPrototypeOf
 * trap and the nested symbol descriptor lookup), the answers are the ones
 * Node gives for the same program. An operation whose trap was revoked away
 * before it could run reports Node's revoked-proxy TypeError, which is the
 * answer every later operation on that proxy gets; Node's own handler getter
 * would have answered the trap from the handler it read first, and matching
 * that needs the whole operation to hold a target and handler snapshot.
 *
 * Run by native-proxy-review.test.ts and built with ASan + the RC audit, so
 * a case whose operation keeps using a target or handler a trap released
 * reports here (a use-after-free, or a double release at exit), and a clean
 * exit proves every tree the fixture builds and abandons is owned once.
 */
#include "scr_runtime.h"
#include "scr_dyn_proxy_ops.h"

#include <stdio.h>
#include <string.h>

static int checks = 0;
static int failures = 0;

static void check(bool ok, const char *name) {
  checks++;
  if (!ok) {
    failures++;
    printf("FAIL %s\n", name);
  }
}

static ScrStr *S(const char *s) { return scr_str_new(s, strlen(s)); }

static ScrDyn *make_obj(void) { return scr_dyn_new_obj(); }

static void set_member(ScrDyn *obj, const char *name, ScrDyn *value) {
  ScrStr *key = S(name);
  scr_dyn_obj_set(obj, key->data, key->len, value);
  scr_str_release(key);
}

static ScrDyn *make_func(ScrDynThunk thunk, uint32_t arity, const char *name) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, arity, name, name);
}

/* Defines `key` with `descriptor` and releases both: the definition borrows
 * them, and a case owns the values it built. */
static void define_member(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor) {
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
}

/* The { proxy, revoke } pair of the case that is running. */
static ScrDyn *review_pair = NULL;

/* Calls the running case's revoke function, as a trap body would. */
static void revoke_running_pair(void) {
  ScrDyn *revoke = scr_dyn_obj_read(review_pair, "revoke", 6);
  check(revoke != NULL && !scr_exc_pending(), "the pair answers its revoke");
  if (revoke == NULL) return;
  ScrDyn *answer = scr_dyn_call(revoke, NULL, 0, "revoke");
  scr_dyn_release(answer);
  scr_dyn_release(revoke);
}

/* The case's proxy member, +1. */
static ScrDyn *running_proxy(void) {
  return scr_dyn_obj_read(review_pair, "proxy", 5);
}

/* A handler whose one trap is `name`, answered by `thunk`. */
static ScrDyn *handler_with(const char *name, ScrDynThunk thunk, uint32_t arity) {
  ScrDyn *handler = make_obj();
  set_member(handler, name, make_func(thunk, arity, name));
  return handler;
}

static ScrDyn *retain_undefined_trap(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* ── (1) [[OwnPropertyKeys]] invariant pass across a nested target ────── */

static ScrDyn *trap_ownkeys_empty(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_arr();
}

/* The nested target's ownKeys reports its non-configurable key, so the outer
 * operation has to compare it against the outer trap's answer. */
static ScrDyn *trap_ownkeys_fixed(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrDyn *keys = scr_dyn_new_arr();
  ScrStr *name = S("fixed");
  scr_dyn_arr_push(keys, scr_dyn_new_str(name));
  scr_str_release(name);
  return keys;
}

/* The nested target's isExtensible trap revokes the outer Proxy, which
 * releases the target this operation is still validating. */
static ScrDyn *trap_isextensible_revokes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  revoke_running_pair();
  return scr_dyn_new_bool(true);
}

static void own_keys_across_nested_target_test(void) {
  ScrDyn *inner_target = make_obj();
  {
    ScrDyn *descriptor = make_obj();
    set_member(descriptor, "value", scr_dyn_new_num(1));
    set_member(descriptor, "writable", scr_dyn_new_bool(true));
    set_member(descriptor, "enumerable", scr_dyn_new_bool(true));
    set_member(descriptor, "configurable", scr_dyn_new_bool(false));
    ScrStr *key = S("fixed");
    define_member(inner_target, scr_dyn_new_str(key), descriptor);
    scr_str_release(key);
    check(!scr_exc_pending(), "the nested target takes a non-configurable key");
  }
  ScrDyn *inner_handler = handler_with("ownKeys", trap_ownkeys_fixed, 1);
  set_member(inner_handler, "isExtensible", make_func(trap_isextensible_revokes, 1, "isExtensible"));
  ScrDyn *inner = scr_dyn_proxy_new(inner_target, inner_handler);
  scr_dyn_release(inner_handler);
  scr_dyn_release(inner_target);
  ScrDyn *outer_handler = handler_with("ownKeys", trap_ownkeys_empty, 1);
  review_pair = scr_dyn_proxy_revocable(inner, outer_handler);
  scr_dyn_release(outer_handler);
  /* Only the outer Proxy holds the nested one now: revoking it frees the
   * target the operation is validating. */
  scr_dyn_release(inner);
  ScrDyn *proxy = running_proxy();
  check(proxy != NULL && !scr_exc_pending(), "the outer Proxy is readable");
  ScrDyn *keys = scr_dyn_proxy_ops->key_list(proxy);
  check(keys == NULL && scr_exc_pending(), "a key the trap omits fails the invariant");
  scr_dyn_release(keys);
  scr_exc_print_uncaught();
  scr_exc_clear();
  /* A later operation reports the revocation instead of reading the freed
   * graph: the outer Proxy has no target or handler left. */
  ScrStr *again = S("x");
  ScrDyn *late = scr_dyn_proxy_get(proxy, again);
  scr_str_release(again);
  check(late == NULL && scr_exc_pending(), "the revoked Proxy answers with its TypeError");
  scr_dyn_release(late);
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (4) [[GetPrototypeOf]] reads its target after the trap ───────────── */

static ScrDyn *trap_get_prototype_revokes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  revoke_running_pair();
  return scr_dyn_object_prototype();
}

static void get_prototype_across_trap_test(void) {
  ScrDyn *target = make_obj();
  ScrDyn *sealed = scr_dyn_prevent_extensions(target);
  check(sealed != NULL && !scr_exc_pending(), "the target takes preventExtensions");
  scr_dyn_release(sealed);
  ScrDyn *handler = handler_with("getPrototypeOf", trap_get_prototype_revokes, 1);
  review_pair = scr_dyn_proxy_revocable(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *proxy = running_proxy();
  ScrDyn *prototype = scr_dyn_get_prototype(proxy);
  check(prototype != NULL && !scr_exc_pending(),
        "the trap's answer survives the revocation it performs");
  /* Node answers the trap's prototype: the non-extensible target's own
   * prototype is the same object. */
  ScrDyn *expected = scr_dyn_object_prototype();
  check(prototype != NULL && expected != NULL && scr_dyn_strict_eq(prototype, expected),
        "the answer is the target's prototype");
  scr_dyn_release(expected);
  scr_dyn_release(prototype);
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (7) a trap getter revokes during the operation ───────────────────── */

static ScrDyn *getter_revokes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  revoke_running_pair();
  return scr_dyn_retain(scr_dyn_undefined());
}

static void revoke_in_trap_getter_test(void) {
  ScrDyn *target = make_obj();
  set_member(target, "a", scr_dyn_new_num(1));
  ScrDyn *handler = make_obj();
  /* An accessor for the 'get' member: reading the trap itself revokes. */
  {
    ScrDyn *descriptor = make_obj();
    set_member(descriptor, "get", make_func(getter_revokes, 0, "get"));
    set_member(descriptor, "configurable", scr_dyn_new_bool(true));
    ScrStr *key = S("get");
    define_member(handler, scr_dyn_new_str(key), descriptor);
    scr_str_release(key);
    check(!scr_exc_pending(), "the handler takes the 'get' accessor");
  }
  review_pair = scr_dyn_proxy_revocable(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *proxy = running_proxy();
  ScrStr *key = S("a");
  ScrDyn *value = scr_dyn_proxy_get(proxy, key);
  check(value == NULL && scr_exc_pending(), "the revoked dispatch reports its TypeError");
  scr_dyn_release(value);
  scr_exc_print_uncaught();
  scr_exc_clear();
  /* The proxy stays revoked and every later read says so. */
  ScrDyn *late = scr_dyn_proxy_get(proxy, key);
  check(late == NULL && scr_exc_pending(), "a later read reports the same TypeError");
  scr_dyn_release(late);
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_str_release(key);
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── the set trap revoking the Proxy it runs for ──────────────────────── */

/* The trap revokes the pair, then reads the target it was handed: the target
 * is the operation's first argument, so the read has to find a live object.
 * Node answers the trap's result and leaves the proxy revoked. */
static ScrDyn *trap_set_revokes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  revoke_running_pair();
  if (argc >= 1 && args[0] != NULL) {
    ScrStr *text = scr_dyn_to_string(args[0], NULL);
    check(text != NULL && !scr_exc_pending(), "the revoked operation's target still reads");
    scr_str_release(text);
  }
  return scr_dyn_new_bool(true);
}

static void set_trap_revoke_test(void) {
  ScrDyn *target = make_obj();
  ScrDyn *handler = handler_with("set", trap_set_revokes, 4);
  review_pair = scr_dyn_proxy_revocable(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *proxy = running_proxy();
  ScrStr *key = S("k");
  ScrDyn *value = scr_dyn_new_num(7);
  bool assigned = scr_dyn_reflect_set(proxy, scr_dyn_new_str(key), value, proxy);
  check(!scr_exc_pending(), "Reflect.set through a revoking trap does not throw");
  check(assigned, "Reflect.set answers the trap's result");
  check(proxy->v.proxy.target == NULL, "the proxy is revoked");
  if (scr_exc_pending()) scr_exc_clear();
  /* Every later operation on the revoked proxy reports Node's TypeError. */
  ScrDyn *late = scr_dyn_proxy_get(proxy, key);
  check(late == NULL && scr_exc_pending(), "a later read reports the revocation");
  scr_dyn_release(late);
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_str_release(key);
  scr_dyn_release(value);
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (9) isPrototypeOf's walk across a handler accessor that revokes ──── */

/* The walk reads the handler's getPrototypeOf member to decide whether the
 * trap runs. That read can be an accessor whose getter revokes the Proxy the
 * walk is comparing, and the walk must notice before it reads the target it
 * no longer has: Node validates the revoked Proxy and throws. */
static void is_prototype_of_across_trap_getter_test(void) {
  ScrDyn *target = make_obj();
  ScrDyn *handler = make_obj();
  {
    ScrDyn *descriptor = make_obj();
    set_member(descriptor, "get", make_func(getter_revokes, 0, "get"));
    set_member(descriptor, "configurable", scr_dyn_new_bool(true));
    ScrStr *key = S("getPrototypeOf");
    define_member(handler, scr_dyn_new_str(key), descriptor);
    scr_str_release(key);
    check(!scr_exc_pending(), "the handler takes the accessor");
  }
  review_pair = scr_dyn_proxy_revocable(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *proxy = running_proxy();
  ScrDyn *receiver = scr_dyn_object_prototype();
  ScrDyn *answer = scr_dyn_is_prototype_of(receiver, proxy);
  check(answer == NULL && scr_exc_pending(),
        "the walk whose handler revoked mid-read reports Node's TypeError");
  scr_dyn_release(answer);
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_dyn_release(receiver);
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (6) a numeric definition key ─────────────────────────────────────── */

static int define_key_is_string = -1;

static ScrDyn *trap_define(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  check(argc == 3, "the defineProperty trap receives the target, key and descriptor");
  if (argc >= 2) {
    define_key_is_string = args[1]->kind == SCR_DYN_STR ? 1 : 0;
    if (define_key_is_string) {
      ScrStr *expected = S("0");
      check(args[1]->v.str->len == expected->len &&
                memcmp(args[1]->v.str->data, expected->data, expected->len) == 0,
            "a number key reaches the trap as its string");
      scr_str_release(expected);
    }
  }
  return scr_dyn_new_bool(true);
}

static void numeric_definition_key_test(void) {
  ScrDyn *target = make_obj();
  ScrDyn *handler = handler_with("defineProperty", trap_define, 3);
  review_pair = scr_dyn_proxy_revocable(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *proxy = running_proxy();
  ScrDyn *descriptor = make_obj();
  set_member(descriptor, "value", scr_dyn_new_num(7));
  set_member(descriptor, "configurable", scr_dyn_new_bool(true));
  define_member(proxy, scr_dyn_new_num(0), descriptor);
  check(!scr_exc_pending(), "a number key defines through the trap");
  check(define_key_is_string == 1, "the trap sees a string key");
  scr_dyn_release(proxy);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (8) a nested symbol descriptor lookup ────────────────────────────── */

static int gopd_calls = 0;

/* The nested Proxy's getOwnPropertyDescriptor trap revokes the Proxy that
 * owns it, which releases the Proxy this lookup is walking. */
static ScrDyn *trap_gopd_revokes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  gopd_calls++;
  revoke_running_pair();
  return scr_dyn_retain(scr_dyn_undefined());
}

static void nested_symbol_descriptor_test(void) {
  ScrStr *symbol_text = S("review");
  ScrSym *symbol = scr_sym_new(symbol_text);
  scr_str_release(symbol_text);
  ScrDyn *key = scr_dyn_new_symbol(symbol);
  scr_sym_release(symbol);
  ScrDyn *inner_target = make_obj();
  ScrDyn *inner_handler = handler_with("getOwnPropertyDescriptor", trap_gopd_revokes, 2);
  ScrDyn *inner = scr_dyn_proxy_new(inner_target, inner_handler);
  scr_dyn_release(inner_handler);
  scr_dyn_release(inner_target);
  /* The enumerating Proxy has no trap of its own, so the lookup walks into
   * the nested Proxy, whose trap revokes the enumerating one; that releases
   * the nested Proxy the walk is running on. */
  ScrDyn *outer_handler = make_obj();
  review_pair = scr_dyn_proxy_revocable(inner, outer_handler);
  scr_dyn_release(outer_handler);
  scr_dyn_release(inner);
  ScrDyn *proxy = running_proxy();
  ScrDyn *descriptor = scr_dyn_get_own_property_descriptor(proxy, key);
  check(gopd_calls == 1, "the nested trap ran once, revoking the outer Proxy");
  check(descriptor != NULL && !scr_exc_pending(),
        "the nested lookup answers after the revocation it performs");
  check(descriptor != NULL && descriptor->kind == SCR_DYN_UNDEF,
        "the target owns no such symbol, as Node answers");
  scr_dyn_release(descriptor);
  scr_dyn_release(proxy);
  scr_dyn_release(key);
  scr_dyn_release(review_pair);
  review_pair = NULL;
}

/* ── (5) a nested revoked callable Proxy in a typed callback slot ─────── */

static ScrDyn *call_answer(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(1);
}

static void nested_revoked_callback_test(void) {
  ScrDyn *function = make_func(call_answer, 0, "callback");
  ScrDyn *empty = make_obj();
  ScrDyn *inner_handler = make_obj();
  ScrDyn *inner = scr_dyn_proxy_new(function, inner_handler);
  scr_dyn_release(inner_handler);
  scr_dyn_release(function);
  /* A revoked callable Proxy, kept alive by its own pair, wrapped by a live
   * Proxy: the conversion walks a live outer Proxy onto a revoked inner one. */
  ScrDyn *inner_pair = scr_dyn_proxy_revocable(inner, empty);
  scr_dyn_release(empty);
  scr_dyn_release(inner);
  ScrDyn *inner_revoke = scr_dyn_obj_read(inner_pair, "revoke", 6);
  check(inner_revoke != NULL && !scr_exc_pending(), "the nested pair has its revoke");
  ScrDyn *revoked = scr_dyn_call(inner_revoke, NULL, 0, "revoke");
  scr_dyn_release(revoked);
  scr_dyn_release(inner_revoke);
  ScrDyn *inner_proxy = scr_dyn_obj_read(inner_pair, "proxy", 5);
  ScrDyn *outer_handler = make_obj();
  ScrDyn *outer = scr_dyn_proxy_new(inner_proxy, outer_handler);
  scr_dyn_release(outer_handler);
  scr_dyn_release(inner_proxy);
  /* The converted slot asks the value's function kind: the outer Proxy is
   * live and its target is a revoked Proxy, so the walk must stop there
   * instead of reading the target the revocation released. */
  int kind = scr_dyn_function_kind(outer);
  check(kind == 0, "a revoked nested Proxy has no call kind");
  ScrDyn *args[] = {scr_dyn_new_num(1)};
  ScrDyn *answer = scr_dyn_call(outer, args, 1, "callback");
  check(answer == NULL && scr_exc_pending(), "calling it reports the revocation");
  scr_dyn_release(answer);
  scr_dyn_release(args[0]);
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_dyn_release(outer);
  scr_dyn_release(inner_pair);
}

/* One case per process: a case whose operation reads a released graph
 * aborts under ASan, and the cases after it still report on their own. */
int main(int argc, char **argv) {
  static const struct {
    const char *name;
    void (*run)(void);
  } cases[] = {
    {"own-keys", own_keys_across_nested_target_test},
    {"get-prototype", get_prototype_across_trap_test},
    {"prototype-revoke", is_prototype_of_across_trap_getter_test},
    {"trap-getter", revoke_in_trap_getter_test},
    {"set-revoke", set_trap_revoke_test},
    {"numeric-key", numeric_definition_key_test},
    {"symbol-descriptor", nested_symbol_descriptor_test},
    {"callback-kind", nested_revoked_callback_test},
  };
  if (argc != 2) {
    printf("usage: %s <%s|...>\n", argv[0], cases[0].name);
    return 2;
  }
  scr_init();
  scr_dyn_proxy_install();
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    if (strcmp(argv[1], cases[i].name) != 0) continue;
    cases[i].run();
    printf("%d/%d checks passed\n", checks - failures, checks);
    return failures == 0 ? 0 : 1;
  }
  printf("unknown case %s\n", argv[1]);
  return 2;
}
