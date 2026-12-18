/* OrdinarySetWithOwnDescriptor for symbol keys on Proxy receivers, and the
 * symbol-key Proxy traps it reads. A symbol write on a Proxy is its [[Set]];
 * the receiver's own descriptor decides the write, so a getOwnPropertyDescriptor
 * trap that reports a non-writable or accessor property (or throws) stops it
 * before any defineProperty trap runs, as Node does. The trap answers and the
 * descriptor paths are also checked for the reentrancy the spec requires: the
 * target's own descriptor and extensibility are captured before the answer is
 * normalized, each accessor field is validated as ToPropertyDescriptor reads
 * it, and a rejected definition a callback runs stays the callback's.
 *
 * Run by reflect-symbol-proxy.test.ts; built with ASan + the RC audit, so a
 * clean exit also proves every tree it builds and abandons is owned once.
 * The trap argument shapes and the rejection message are asserted here
 * because a compiled program can only observe their effects.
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

static ScrDyn *sym_new(const char *description) {
  ScrStr *text = description ? S(description) : NULL;
  ScrSym *symbol = scr_sym_new(text);
  if (text) scr_str_release(text);
  ScrDyn *out = scr_dyn_new_symbol(symbol);
  scr_sym_release(symbol);
  return out;
}

static ScrDyn *make_func(ScrDynThunk thunk, uint32_t arity, const char *name) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, arity, name, name);
}

/* ── the recorded traps ──────────────────────────────────────────────── */

/* getOwnPropertyDescriptor answers: undefined, a non-writable data property,
 * an accessor, a throw, a writable data property, a prepared object. */
enum {
  GOPD_UNDEFINED,
  GOPD_NON_WRITABLE,
  GOPD_ACCESSOR,
  GOPD_THROW,
  GOPD_WRITABLE,
  GOPD_FUNCTION,
  GOPD_INHERITED,
  GOPD_CUSTOM
};

static int gopd_mode = GOPD_UNDEFINED;
static ScrDyn *gopd_object; /* GOPD_CUSTOM's answer, borrowed */
static int gopd_calls = 0;
static int define_calls = 0;
static int set_calls = 0;
static bool gopd_saw_symbol = false;
static bool define_saw_symbol = false;
static bool set_saw_symbol = false;
static bool define_full_descriptor = false;
static bool define_value_only = false;
static bool define_writable_only = false;
static bool define_writable_true = false;
static bool define_generic = false;
static double define_value = 0;
static bool define_answer = true;
static bool set_answer = true;

static ScrDyn *trap_noop(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *trap_gopd(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  check(argc == 2, "getOwnPropertyDescriptor trap receives the target and the key");
  gopd_calls++;
  gopd_saw_symbol = args[1]->kind == SCR_DYN_SYMBOL;
  if (gopd_mode == GOPD_THROW) {
    scr_throw_error_msg(SCR_ERR_RANGE, "trap exploded", 13);
    return NULL;
  }
  if (gopd_mode == GOPD_UNDEFINED) return scr_dyn_retain(scr_dyn_undefined());
  if (gopd_mode == GOPD_FUNCTION) {
    ScrDyn *out = make_func(trap_noop, 0, "descriptor");
    scr_dyn_fn_set_prop(out, "value", 5, scr_dyn_new_num(1));
    scr_dyn_fn_set_prop(out, "writable", 8, scr_dyn_new_bool(true));
    scr_dyn_fn_set_prop(out, "enumerable", 10, scr_dyn_new_bool(true));
    scr_dyn_fn_set_prop(out, "configurable", 12, scr_dyn_new_bool(true));
    return out;
  }
  if (gopd_mode == GOPD_CUSTOM) return scr_dyn_retain(gopd_object);
  if (gopd_mode == GOPD_INHERITED) {
    ScrDyn *proto = scr_dyn_new_obj();
    scr_dyn_obj_set(proto, "value", 5, scr_dyn_new_num(1));
    scr_dyn_obj_set(proto, "writable", 8, scr_dyn_new_bool(true));
    scr_dyn_obj_set(proto, "enumerable", 10, scr_dyn_new_bool(true));
    scr_dyn_obj_set(proto, "configurable", 12, scr_dyn_new_bool(true));
    ScrDyn *out = scr_dyn_new_obj();
    ScrDyn *linked = scr_dyn_set_prototype(out, proto);
    scr_dyn_release(linked);
    scr_dyn_release(proto);
    return out;
  }
  ScrDyn *out = scr_dyn_new_obj();
  if (gopd_mode == GOPD_ACCESSOR) {
    scr_dyn_obj_set(out, "get", 3, make_func(trap_noop, 0, "getter"));
    scr_dyn_obj_set(out, "configurable", 12, scr_dyn_new_bool(true));
    return out;
  }
  scr_dyn_obj_set(out, "value", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(out, "writable", 8, scr_dyn_new_bool(gopd_mode == GOPD_WRITABLE));
  scr_dyn_obj_set(out, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(out, "configurable", 12, scr_dyn_new_bool(true));
  return out;
}

static ScrDyn *trap_define(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  check(argc == 3, "defineProperty trap receives the target, the key and the descriptor");
  define_calls++;
  define_saw_symbol = args[1]->kind == SCR_DYN_SYMBOL;
  ScrDyn *value = scr_dyn_obj_get(args[2], "value", 5);
  ScrDyn *writable = scr_dyn_obj_get(args[2], "writable", 8);
  ScrDyn *enumerable = scr_dyn_obj_get(args[2], "enumerable", 10);
  ScrDyn *configurable = scr_dyn_obj_get(args[2], "configurable", 12);
  ScrDyn *getter = scr_dyn_obj_get(args[2], "get", 3);
  ScrDyn *setter = scr_dyn_obj_get(args[2], "set", 3);
  define_value_only = value != NULL && writable == NULL && enumerable == NULL && configurable == NULL;
  define_full_descriptor = value != NULL && writable != NULL && enumerable != NULL && configurable != NULL;
  define_writable_only = value == NULL && writable != NULL && enumerable == NULL && configurable == NULL &&
                         getter == NULL && setter == NULL;
  define_writable_true = writable != NULL && scr_dyn_truthy(writable);
  define_generic = value == NULL && writable == NULL && enumerable == NULL && configurable == NULL &&
                   getter == NULL && setter == NULL;
  if (value != NULL) define_value = value->v.num;
  return scr_dyn_new_bool(define_answer);
}

static ScrDyn *trap_define_user_throw(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  static const char message[] = "Cannot redefine property: user";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *trap_set(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  check(argc == 4, "set trap receives the target, the key, the value and the receiver");
  set_calls++;
  set_saw_symbol = args[1]->kind == SCR_DYN_SYMBOL;
  return scr_dyn_new_bool(set_answer);
}

static void reset_traps(void) {
  gopd_mode = GOPD_UNDEFINED;
  gopd_calls = define_calls = set_calls = 0;
  gopd_saw_symbol = define_saw_symbol = set_saw_symbol = false;
  define_full_descriptor = define_value_only = false;
  define_writable_only = define_writable_true = define_generic = false;
  define_value = 0;
  define_answer = set_answer = true;
}

/* The two traps a receiver test needs, in one handler. `with_set` also
 * installs the set trap a Proxy-target test reads. */
static ScrDyn *receiver_handler(bool with_define) {
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "getOwnPropertyDescriptor", 24, make_func(trap_gopd, 2, "gopd"));
  if (with_define) scr_dyn_obj_set(handler, "defineProperty", 14, make_func(trap_define, 3, "define"));
  return handler;
}

static bool has_symbol(const ScrDyn *target, const ScrDyn *symbol) {
  ScrDyn *read = scr_dyn_symbol_key_get(target, symbol, false);
  bool absent = read != NULL && read->kind == SCR_DYN_UNDEF;
  scr_dyn_release(read);
  return !absent;
}

/* ── Reflect.set with a Proxy receiver ───────────────────────────────── */

static void receiver_rejects(const char *what, int mode) {
  reset_traps();
  gopd_mode = mode;
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  bool ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(42), proxy);
  check(!ok && !scr_exc_pending(), what);
  check(gopd_calls == 1 && gopd_saw_symbol, "the receiver's getOwnPropertyDescriptor trap sees the symbol");
  check(define_calls == 0, "a rejected write defines nothing on the receiver");
  check(!has_symbol(target, symbol), "a rejected write leaves the backing target alone");
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

static void receiver_tests(void) {
  receiver_rejects("a non-writable receiver descriptor rejects Reflect.set", GOPD_NON_WRITABLE);
  receiver_rejects("an accessor receiver descriptor rejects Reflect.set", GOPD_ACCESSOR);

  /* The trap throwing propagates its exception, and nothing is defined. */
  reset_traps();
  gopd_mode = GOPD_THROW;
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  bool ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(42), proxy);
  check(!ok && scr_exc_pending(), "a throwing receiver trap fails Reflect.set");
  check(gopd_calls == 1 && define_calls == 0, "a throwing receiver trap defines nothing");
  scr_exc_print_uncaught(); /* "RangeError: trap exploded" */

  /* An absent receiver property takes a fresh enumerable, writable,
   * configurable data property through the defineProperty trap. */
  reset_traps();
  ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(9), proxy);
  check(ok && !scr_exc_pending(), "an absent receiver property is created");
  check(gopd_calls == 1 && define_calls == 1 && define_saw_symbol, "the defineProperty trap sees the symbol");
  check(define_full_descriptor && define_value == 9,
        "creating the property defines the full writable, enumerable, configurable descriptor");

  /* An existing writable data property takes the value alone, preserving its
   * attributes. */
  reset_traps();
  gopd_mode = GOPD_WRITABLE;
  ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(11), proxy);
  check(ok && define_calls == 1 && define_value_only && define_value == 11,
        "an existing writable receiver property defines the value alone");

  /* A falsish defineProperty answer is the failed write. */
  reset_traps();
  define_answer = false;
  ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(12), proxy);
  check(!ok && !scr_exc_pending(), "a falsish defineProperty answer fails Reflect.set");

  /* Without a getOwnPropertyDescriptor trap the target answers the receiver's
   * own-descriptor question. */
  {
    reset_traps();
    ScrDyn *bare = scr_dyn_new_obj(); /* empty handler: no traps at all */
    ScrDyn *plain = scr_dyn_proxy_new(target, bare);
    ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(3), plain);
    scr_dyn_release(plain);
    scr_dyn_release(bare);
    check(ok && scr_exc_pending() == false, "a Proxy receiver without traps takes the target's answer");
  }

  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── a trapless Proxy receiver over a non-extensible target ──────────── */

/* CreateDataProperty on a Proxy receiver forwards [[DefineOwnProperty]] to
 * the target when the handler has no defineProperty trap, so a non-extensible
 * target refuses a new symbol property with a false answer and no exception.
 * Reflect.set reports that answer, sloppy assignment ignores it, strict
 * assignment throws Node's TypeError, and a property the target already owns
 * still takes the value. */
static void nonextensible_receiver_tests(void) {
  reset_traps();
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_prevent_extensions(target));
  ScrDyn *handler = scr_dyn_new_obj(); /* empty handler: no traps at all */
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);

  bool ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(1), proxy);
  check(!ok && !scr_exc_pending(),
        "a non-extensible target makes Reflect.set answer false without an exception");
  check(!has_symbol(target, symbol), "the refused write creates no property");

  scr_dyn_key_set_computed_sloppy(proxy, symbol, scr_dyn_new_num(2));
  check(!scr_exc_pending(), "sloppy assignment ignores the refused write");
  check(!has_symbol(target, symbol), "sloppy assignment creates no property");

  scr_dyn_key_set_computed(proxy, symbol, scr_dyn_new_num(3));
  check(scr_exc_pending(), "strict assignment reports the refused write");
  scr_exc_print_uncaught(); /* TypeError: Cannot define property Symbol(s), object is not extensible */
  scr_exc_clear();
  check(!has_symbol(target, symbol), "strict assignment creates no property");

  /* Reflect.defineProperty answers false for the same refusal, and the Object
   * operation reports it as an exception. */
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(4));
  ok = scr_dyn_reflect_define_property(proxy, symbol, descriptor);
  check(!ok && !scr_exc_pending(), "Reflect.defineProperty answers false for the refusal");
  ScrDyn *defined = scr_dyn_define_property(proxy, symbol, descriptor);
  check(defined == NULL && scr_exc_pending(), "Object.defineProperty reports the refusal");
  scr_exc_clear();
  scr_dyn_release(descriptor);

  /* A getOwnPropertyDescriptor trap alone still leaves the definition to the
   * target, so its refusal is the failed write. */
  reset_traps();
  ScrDyn *trap_handler = receiver_handler(false);
  ScrDyn *trapped = scr_dyn_proxy_new(target, trap_handler);
  ok = scr_dyn_reflect_set(target, symbol, scr_dyn_new_num(5), trapped);
  check(!ok && !scr_exc_pending() && gopd_calls == 1,
        "a receiver with only a getOwnPropertyDescriptor trap takes the target's refusal");
  check(!has_symbol(target, symbol), "the trap-driven refusal creates no property");
  scr_dyn_release(trapped);
  scr_dyn_release(trap_handler);

  /* A property the non-extensible target already owns still takes the write. */
  ScrDyn *owned = scr_dyn_new_obj();
  ScrDyn *prepared = scr_dyn_new_obj();
  scr_dyn_obj_set(prepared, "value", 5, scr_dyn_new_num(0));
  scr_dyn_obj_set(prepared, "writable", 8, scr_dyn_new_bool(true));
  scr_dyn_obj_set(prepared, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(prepared, "configurable", 12, scr_dyn_new_bool(true));
  scr_dyn_release(scr_dyn_define_property(owned, symbol, prepared));
  scr_dyn_release(prepared);
  scr_dyn_release(scr_dyn_prevent_extensions(owned));
  ScrDyn *owned_handler = scr_dyn_new_obj();
  ScrDyn *owned_proxy = scr_dyn_proxy_new(owned, owned_handler);
  ok = scr_dyn_reflect_set(owned, symbol, scr_dyn_new_num(6), owned_proxy);
  ScrDyn *read = scr_dyn_symbol_key_get(owned, symbol, false);
  check(ok && !scr_exc_pending() && read != NULL && read->kind == SCR_DYN_NUM && read->v.num == 6,
        "an existing writable property of the non-extensible target takes the write");
  scr_dyn_release(read);
  scr_dyn_release(owned_proxy);
  scr_dyn_release(owned_handler);
  scr_dyn_release(owned);

  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── a Proxy target's set trap ───────────────────────────────────────── */

static void set_trap_tests(void) {
  reset_traps();
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "set", 3, make_func(trap_set, 4, "set"));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  bool ok = scr_dyn_reflect_set(proxy, symbol, scr_dyn_new_num(5), proxy);
  check(ok && set_calls == 1 && set_saw_symbol, "a Proxy target's set trap receives the symbol");
  reset_traps();
  set_answer = false;
  ok = scr_dyn_reflect_set(proxy, symbol, scr_dyn_new_num(6), proxy);
  check(!ok && !scr_exc_pending(), "a falsish set trap answer is Reflect.set's false");
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── a symbol assignment on a Proxy ([[Set]]) ───────────────────────── */

static void assignment_tests(void) {
  reset_traps();
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "set", 3, make_func(trap_set, 4, "set"));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  scr_dyn_key_set_computed(proxy, symbol, scr_dyn_new_num(7));
  check(set_calls == 1 && set_saw_symbol && !scr_exc_pending(),
        "assignment on a Proxy reaches the set trap with the symbol");

  /* A falsish set trap is the strict-mode TypeError, whose note lets the
   * sloppy write path drop it. */
  reset_traps();
  set_answer = false;
  scr_dyn_key_set_computed(proxy, symbol, scr_dyn_new_num(8));
  check(scr_exc_pending(), "a falsish set trap refuses the assignment in strict code");
  scr_exc_print_uncaught(); /* "TypeError: 'set' on proxy: trap returned falsish for property 'Symbol(s)'" */
  scr_exc_clear();
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);

  /* Without a set trap the assignment is the target's OrdinarySet with the
   * Proxy as receiver: a non-writable receiver descriptor refuses the write,
   * which sloppy code drops and strict code reports. */
  reset_traps();
  gopd_mode = GOPD_NON_WRITABLE;
  ScrDyn *plain_target = scr_dyn_new_obj();
  ScrDyn *gopd_handler = receiver_handler(false);
  ScrDyn *plain = scr_dyn_proxy_new(plain_target, gopd_handler);
  scr_dyn_key_set_computed_sloppy(plain, symbol, scr_dyn_new_num(9));
  check(!scr_exc_pending(), "a sloppy assignment drops the rejected write");
  check(gopd_calls == 1 && gopd_saw_symbol, "the assignment reads the receiver's descriptor");
  check(!has_symbol(plain_target, symbol), "a refused assignment leaves the backing target alone");

  reset_traps();
  gopd_mode = GOPD_NON_WRITABLE;
  scr_dyn_key_set_computed(plain, symbol, scr_dyn_new_num(10));
  check(scr_exc_pending(), "a strict assignment reports the rejected write");
  scr_exc_print_uncaught(); /* "TypeError: Cannot redefine property: Symbol(s)" */
  scr_exc_clear();
  scr_dyn_release(plain);
  scr_dyn_release(gopd_handler);
  scr_dyn_release(plain_target);

  /* A trapless Proxy forwards the write to a read-only target property, and
   * strict code reports that read-only property. */
  ScrDyn *readonly_target = scr_dyn_new_obj();
  ScrDyn *readonly_descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(readonly_descriptor, "value", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(readonly_descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(readonly_descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(readonly_descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *prepared = scr_dyn_define_property(readonly_target, symbol, readonly_descriptor);
  scr_dyn_release(prepared);
  scr_dyn_release(readonly_descriptor);
  ScrDyn *readonly_bare = scr_dyn_new_obj();
  ScrDyn *readonly = scr_dyn_proxy_new(readonly_target, readonly_bare);
  scr_dyn_key_set_computed(readonly, symbol, scr_dyn_new_num(11));
  check(scr_exc_pending(), "a strict assignment to a read-only target property is refused");
  scr_exc_print_uncaught(); /* "TypeError: Cannot assign to read only property 'Symbol(s)' of object '#<Object>'" */
  scr_exc_clear();
  scr_dyn_release(readonly);
  scr_dyn_release(readonly_bare);
  scr_dyn_release(readonly_target);
  scr_dyn_release(symbol);
}

/* ── Reflect.getOwnPropertyDescriptor on a Proxy with a symbol ───────── */

static void own_descriptor_tests(void) {
  reset_traps();
  gopd_mode = GOPD_NON_WRITABLE;
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(false);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *desc = scr_dyn_get_own_property_descriptor(proxy, symbol);
  check(desc != NULL && desc->kind == SCR_DYN_OBJ, "a symbol descriptor comes back as an object");
  check(gopd_calls == 1 && gopd_saw_symbol, "the descriptor trap sees the symbol");
  ScrDyn *value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  ScrDyn *writable = desc ? scr_dyn_obj_get(desc, "writable", 8) : NULL;
  check(value != NULL && value->v.num == 1 && writable != NULL && !scr_dyn_truthy(writable),
        "the descriptor keeps the trap's value and attributes");
  scr_dyn_release(desc);

  /* Without a trap the target's own symbol table answers. */
  reset_traps();
  scr_dyn_symbol_key_set(target, symbol, scr_dyn_new_num(4));
  ScrDyn *bare = scr_dyn_new_obj();
  ScrDyn *plain = scr_dyn_proxy_new(target, bare);
  desc = scr_dyn_get_own_property_descriptor(plain, symbol);
  ScrDyn *plain_value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(desc != NULL && desc->kind == SCR_DYN_OBJ && plain_value != NULL && plain_value->v.num == 4,
        "a Proxy without a descriptor trap answers its target's symbol property");
  scr_dyn_release(desc);
  scr_dyn_release(plain);
  scr_dyn_release(bare);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── Reflect.defineProperty on a Proxy with a symbol ─────────────────── */

static void define_property_tests(void) {
  reset_traps();
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(2));
  ScrDyn *defined = scr_dyn_define_property(proxy, symbol, descriptor);
  check(defined != NULL && !scr_exc_pending(), "a Proxy definition with a symbol is accepted");
  check(define_calls == 1 && define_saw_symbol, "the defineProperty trap sees the symbol");
  scr_dyn_release(defined);

  /* A falsish trap answer is Node's TypeError, whose text
   * Object.defineProperty throws and Reflect.defineProperty turns into false. */
  reset_traps();
  define_answer = false;
  defined = scr_dyn_define_property(proxy, symbol, descriptor);
  check(defined == NULL && scr_exc_pending(), "a falsish defineProperty trap rejects the definition");
  scr_exc_print_uncaught(); /* TypeError: 'defineProperty' on proxy: trap returned falsish for property 'Symbol(s)' */

  /* Without a trap the definition reaches the target's own symbol table. */
  reset_traps();
  ScrDyn *bare = scr_dyn_new_obj();
  ScrDyn *plain = scr_dyn_proxy_new(target, bare);
  defined = scr_dyn_define_property(plain, symbol, descriptor);
  check(defined != NULL && !scr_exc_pending() && has_symbol(target, symbol),
        "a Proxy without a defineProperty trap defines on its target");
  scr_dyn_release(defined);
  scr_dyn_release(plain);
  scr_dyn_release(bare);
  scr_dyn_release(descriptor);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── descriptor normalization and [[DefineOwnProperty]] invariants ───── */

static void define_data_target(ScrDyn *target, ScrDyn *symbol, bool writable, bool enumerable,
                               bool configurable) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(writable));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(configurable));
  ScrDyn *defined = scr_dyn_define_property(target, symbol, descriptor);
  check(defined != NULL && !scr_exc_pending(), "the target property is prepared");
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

static void define_accessor_target(ScrDyn *target, ScrDyn *symbol, ScrDyn *getter, bool configurable) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_retain(getter));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(configurable));
  ScrDyn *defined = scr_dyn_define_property(target, symbol, descriptor);
  check(defined != NULL && !scr_exc_pending(), "the accessor target property is prepared");
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

static void expect_define(ScrDyn *proxy, ScrDyn *symbol, ScrDyn *descriptor, bool wants, const char *name) {
  reset_traps();
  ScrDyn *defined = scr_dyn_define_property(proxy, symbol, descriptor);
  bool ok = defined != NULL && !scr_exc_pending();
  check(ok == wants, name);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(defined);
}

static void define_normalization_tests(void) {
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);

  /* ToPropertyDescriptor runs before the trap lookup. */
  reset_traps();
  ScrDyn *invalid = scr_dyn_new_obj();
  scr_dyn_obj_set(invalid, "get", 3, scr_dyn_new_num(123));
  ScrDyn *defined = scr_dyn_define_property(proxy, symbol, invalid);
  check(defined == NULL && scr_exc_pending(), "an invalid getter throws before any trap");
  check(define_calls == 0, "the defineProperty trap does not run for an invalid descriptor");
  scr_exc_clear();
  scr_dyn_release(invalid);

  /* The trap receives the normalized present fields, not the input object. */
  reset_traps();
  ScrDyn *partial = scr_dyn_new_obj();
  scr_dyn_obj_set(partial, "writable", 8, scr_dyn_new_num(1));
  scr_dyn_obj_set(partial, "unrelated", 9, scr_dyn_new_num(1));
  defined = scr_dyn_define_property(proxy, symbol, partial);
  check(defined != NULL && !scr_exc_pending(), "a partial descriptor defines");
  check(define_calls == 1 && define_writable_only && define_writable_true,
        "the trap receives only writable, with the flag as a boolean");
  scr_dyn_release(defined);
  scr_dyn_release(partial);

  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

static void define_invariant_tests(void) {
  ScrDyn *symbol = sym_new("s");

  ScrDyn *target = scr_dyn_new_obj();
  define_data_target(target, symbol, false, false, false);
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
  expect_define(proxy, symbol, descriptor, true,
                "confirming configurable:false on a non-configurable property is accepted");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  expect_define(proxy, symbol, descriptor, false,
                "claiming configurable:true on a non-configurable property is rejected");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  expect_define(proxy, symbol, descriptor, true, "a generic descriptor confirms the existing property");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(2));
  expect_define(proxy, symbol, descriptor, false, "a different value on a read-only property is rejected");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(true));
  expect_define(proxy, symbol, descriptor, false, "writable:true on a read-only property is rejected");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  expect_define(proxy, symbol, descriptor, false, "a changed enumerable flag is rejected");
  scr_dyn_release(descriptor);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);

  ScrDyn *accessor_target = scr_dyn_new_obj();
  ScrDyn *getter = make_func(trap_noop, 0, "getter");
  define_accessor_target(accessor_target, symbol, getter, false);
  ScrDyn *accessor_handler = receiver_handler(true);
  ScrDyn *accessor_proxy = scr_dyn_proxy_new(accessor_target, accessor_handler);
  descriptor = scr_dyn_new_obj();
  expect_define(accessor_proxy, symbol, descriptor, true,
                "a generic descriptor confirms a non-configurable accessor");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, make_func(trap_noop, 0, "other"));
  expect_define(accessor_proxy, symbol, descriptor, false,
                "a different getter on a non-configurable accessor is rejected");
  scr_dyn_release(descriptor);
  scr_dyn_release(accessor_proxy);
  scr_dyn_release(accessor_handler);
  scr_dyn_release(accessor_target);
  scr_dyn_release(getter);

  ScrDyn *configurable_target = scr_dyn_new_obj();
  define_data_target(configurable_target, symbol, true, true, true);
  ScrDyn *configurable_handler = receiver_handler(true);
  ScrDyn *configurable_proxy = scr_dyn_proxy_new(configurable_target, configurable_handler);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
  expect_define(configurable_proxy, symbol, descriptor, false,
                "claiming configurable:false on a configurable property is rejected");
  scr_dyn_release(descriptor);
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  expect_define(configurable_proxy, symbol, descriptor, true,
                "confirming configurable:true on a configurable property is accepted");
  scr_dyn_release(descriptor);
  scr_dyn_release(configurable_proxy);
  scr_dyn_release(configurable_handler);
  scr_dyn_release(configurable_target);

  ScrDyn *sealed = scr_dyn_new_obj();
  ScrDyn *prevented = scr_dyn_prevent_extensions(sealed);
  scr_dyn_release(prevented);
  ScrDyn *sealed_handler = receiver_handler(true);
  ScrDyn *sealed_proxy = scr_dyn_proxy_new(sealed, sealed_handler);
  descriptor = scr_dyn_new_obj();
  expect_define(sealed_proxy, symbol, descriptor, false,
                "adding a property to a non-extensible target is rejected");
  scr_dyn_release(descriptor);
  scr_dyn_release(sealed_proxy);
  scr_dyn_release(sealed_handler);
  scr_dyn_release(sealed);

  scr_dyn_release(symbol);
}

static void descriptor_invariant_tests(void) {
  ScrDyn *symbol = sym_new("s");

  /* undefined may not hide a configurable own property of a non-extensible target. */
  reset_traps();
  ScrDyn *target = scr_dyn_new_obj();
  define_data_target(target, symbol, true, true, true);
  ScrDyn *prevented = scr_dyn_prevent_extensions(target);
  scr_dyn_release(prevented);
  ScrDyn *handler = receiver_handler(false);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *desc = scr_dyn_get_own_property_descriptor(proxy, symbol);
  check(desc == NULL && scr_exc_pending(),
        "undefined cannot hide an own property of a non-extensible target");
  scr_exc_clear();

  /* A configurable descriptor may not invent an own property there. */
  reset_traps();
  gopd_mode = GOPD_WRITABLE;
  ScrDyn *fresh = scr_dyn_new_obj();
  ScrDyn *fresh_prevented = scr_dyn_prevent_extensions(fresh);
  scr_dyn_release(fresh_prevented);
  ScrDyn *fresh_handler = receiver_handler(false);
  ScrDyn *fresh_proxy = scr_dyn_proxy_new(fresh, fresh_handler);
  desc = scr_dyn_get_own_property_descriptor(fresh_proxy, symbol);
  check(desc == NULL && scr_exc_pending(),
        "a descriptor cannot invent a property on a non-extensible target");
  scr_exc_clear();
  scr_dyn_release(fresh_proxy);
  scr_dyn_release(fresh_handler);
  scr_dyn_release(fresh);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);

  /* The trap may answer any object; a function's fields are read as such. */
  reset_traps();
  gopd_mode = GOPD_FUNCTION;
  ScrDyn *open = scr_dyn_new_obj();
  ScrDyn *function_handler = receiver_handler(false);
  ScrDyn *function_proxy = scr_dyn_proxy_new(open, function_handler);
  desc = scr_dyn_get_own_property_descriptor(function_proxy, symbol);
  ScrDyn *function_value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(desc != NULL && desc->kind == SCR_DYN_OBJ && function_value != NULL && function_value->v.num == 1,
        "a function answer is read through ToPropertyDescriptor");
  scr_dyn_release(desc);
  scr_dyn_release(function_proxy);
  scr_dyn_release(function_handler);
  scr_dyn_release(open);

  /* Inherited fields count too. */
  reset_traps();
  gopd_mode = GOPD_INHERITED;
  ScrDyn *inherited = scr_dyn_new_obj();
  ScrDyn *inherited_handler = receiver_handler(false);
  ScrDyn *inherited_proxy = scr_dyn_proxy_new(inherited, inherited_handler);
  desc = scr_dyn_get_own_property_descriptor(inherited_proxy, symbol);
  ScrDyn *inherited_value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(desc != NULL && inherited_value != NULL && inherited_value->v.num == 1,
        "an inherited descriptor field is read");
  scr_dyn_release(desc);
  scr_dyn_release(inherited_proxy);
  scr_dyn_release(inherited_handler);
  scr_dyn_release(inherited);

  scr_dyn_release(symbol);
}

static void reflect_define_rejection_tests(void) {
  ScrDyn *symbol = sym_new("s");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(true);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(1));

  reset_traps();
  define_answer = false;
  bool ok = scr_dyn_reflect_define_property(proxy, symbol, descriptor);
  check(!ok && !scr_exc_pending(), "Reflect.defineProperty answers false for a falsish trap");

  reset_traps();
  ScrDyn *throwing_handler = scr_dyn_new_obj();
  scr_dyn_obj_set(throwing_handler, "defineProperty", 14, make_func(trap_define_user_throw, 3, "define"));
  ScrDyn *throwing_proxy = scr_dyn_proxy_new(target, throwing_handler);
  ok = scr_dyn_reflect_define_property(throwing_proxy, symbol, descriptor);
  check(!ok && scr_exc_pending(), "Reflect.defineProperty propagates a user TypeError");
  scr_exc_clear();
  scr_dyn_release(throwing_proxy);
  scr_dyn_release(throwing_handler);

  /* A Proxy invariant violation is a throw, not a false answer. */
  ScrDyn *fixed_target = scr_dyn_new_obj();
  define_data_target(fixed_target, symbol, false, false, false);
  ScrDyn *fixed_handler = receiver_handler(true);
  ScrDyn *fixed_proxy = scr_dyn_proxy_new(fixed_target, fixed_handler);
  ScrDyn *claim = scr_dyn_new_obj();
  scr_dyn_obj_set(claim, "configurable", 12, scr_dyn_new_bool(true));
  ok = scr_dyn_reflect_define_property(fixed_proxy, symbol, claim);
  check(!ok && scr_exc_pending(), "Reflect.defineProperty propagates a Proxy invariant TypeError");
  scr_exc_clear();
  scr_dyn_release(claim);
  scr_dyn_release(fixed_proxy);
  scr_dyn_release(fixed_handler);
  scr_dyn_release(fixed_target);

  scr_dyn_release(descriptor);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(symbol);
}

/* ── the target is captured before its answer is normalized ─────────── */

/* The field getters a trap's answer can carry. ToPropertyDescriptor reads
 * them, so they can run anything: make the target non-extensible, change the
 * target's property and reallocate its table, or run a definition the
 * runtime refuses. */
enum { VALUE_PLAIN, VALUE_PREVENTS_EXTENSIONS, VALUE_MUTATES_TARGET, VALUE_REJECTS_DEFINITION };

static ScrDyn *mutation_target;
static ScrDyn *mutation_symbol;
static ScrDyn *rejecting_target;
static int value_field_reads;
static int value_field_mode;

/* A definition the callback runs that a non-extensible object refuses. Its
 * TypeError belongs to the callback: the outer Reflect.defineProperty must
 * propagate it, not answer false for it. */
static ScrDyn *reject_definition(void) {
  ScrStr *text = S("inner");
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(1));
  ScrDyn *defined = scr_dyn_define_property(rejecting_target, key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
  scr_dyn_release(key);
  return NULL;
}

static ScrDyn *trap_define_rejects(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return reject_definition();
}

static ScrDyn *trap_value_field(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  value_field_reads++;
  if (value_field_mode == VALUE_PREVENTS_EXTENSIONS) {
    scr_dyn_release(scr_dyn_prevent_extensions(mutation_target));
  } else if (value_field_mode == VALUE_MUTATES_TARGET) {
    /* Change the target's property and reallocate its symbol table, so a
     * borrowed entry describes neither the property nor a live table. */
    ScrDyn *update = scr_dyn_new_obj();
    scr_dyn_obj_set(update, "value", 5, scr_dyn_new_num(2));
    scr_dyn_release(scr_dyn_define_property(mutation_target, mutation_symbol, update));
    scr_dyn_release(update);
    for (int i = 0; i < 64; i++) {
      char name[24];
      int length = snprintf(name, sizeof name, "extra%d", i);
      ScrStr *text = scr_str_new(name, (size_t)length);
      ScrSym *symbol = scr_sym_new(text);
      scr_str_release(text);
      ScrDyn *extra = scr_dyn_new_symbol(symbol);
      scr_sym_release(symbol);
      scr_dyn_symbol_key_set(mutation_target, extra, scr_dyn_new_num(i));
      scr_dyn_release(extra);
    }
  } else if (value_field_mode == VALUE_REJECTS_DEFINITION) {
    return reject_definition();
  }
  return scr_dyn_new_num(1);
}

/* A descriptor whose `value` field is an accessor field getter, with the
 * flags the caller names. */
static ScrDyn *value_getter_descriptor(bool writable, bool enumerable, bool configurable) {
  ScrDyn *out = scr_dyn_new_obj();
  scr_dyn_obj_set(out, "writable", 8, scr_dyn_new_bool(writable));
  scr_dyn_obj_set(out, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(out, "configurable", 12, scr_dyn_new_bool(configurable));
  ScrStr *text = S("value");
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *accessor = scr_dyn_new_obj();
  scr_dyn_obj_set(accessor, "get", 3, make_func(trap_value_field, 0, "value"));
  scr_dyn_release(scr_dyn_define_property(out, key, accessor));
  scr_dyn_release(accessor);
  scr_dyn_release(key);
  return out;
}

static void target_capture_tests(void) {
  ScrDyn *symbol = sym_new("s");

  /* The trap's value getter makes the target non-extensible. IsExtensible
   * already answered for the target as it was, so the descriptor stands. */
  reset_traps();
  ScrDyn *target = scr_dyn_new_obj();
  mutation_target = target;
  mutation_symbol = symbol;
  value_field_mode = VALUE_PREVENTS_EXTENSIONS;
  value_field_reads = 0;
  gopd_object = value_getter_descriptor(true, true, true);
  gopd_mode = GOPD_CUSTOM;
  ScrDyn *handler = receiver_handler(false);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *desc = scr_dyn_get_own_property_descriptor(proxy, symbol);
  ScrDyn *desc_value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(desc != NULL && desc->kind == SCR_DYN_OBJ && !scr_exc_pending(),
        "extensibility is read before the trap's fields are");
  check(desc_value != NULL && desc_value->v.num == 1, "the descriptor keeps the getter's value");
  check(value_field_reads == 1, "the trap's value field is read once");
  scr_dyn_release(desc);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(gopd_object);
  gopd_object = NULL;
  scr_dyn_release(target);

  /* A value getter that rewrites the target's property and reallocates its
   * symbol table runs after the target's descriptor was copied: the
   * invariant compares against the copy, so the descriptor still stands. */
  reset_traps();
  ScrDyn *fixed = scr_dyn_new_obj();
  ScrDyn *prepared = scr_dyn_new_obj();
  scr_dyn_obj_set(prepared, "value", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(prepared, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(prepared, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(prepared, "configurable", 12, scr_dyn_new_bool(true));
  scr_dyn_release(scr_dyn_define_property(fixed, symbol, prepared));
  scr_dyn_release(prepared);
  mutation_target = fixed;
  value_field_mode = VALUE_MUTATES_TARGET;
  value_field_reads = 0;
  gopd_object = value_getter_descriptor(false, true, true);
  gopd_mode = GOPD_CUSTOM;
  handler = receiver_handler(false);
  proxy = scr_dyn_proxy_new(fixed, handler);
  desc = scr_dyn_get_own_property_descriptor(proxy, symbol);
  desc_value = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(desc != NULL && scr_exc_pending() == false && desc_value != NULL && desc_value->v.num == 1,
        "a getter that rewrites the target does not change the descriptor it is checked against");
  check(value_field_reads == 1, "the rewritten target still reads the answer's value once");
  scr_dyn_release(desc);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(gopd_object);
  gopd_object = NULL;
  scr_dyn_release(fixed);

  mutation_target = NULL;
  mutation_symbol = NULL;
  scr_dyn_release(symbol);
}

/* ── a rejected definition a user callback runs stays the callback's ─── */

static void reflect_rejection_scope_tests(void) {
  ScrDyn *symbol = sym_new("s");
  rejecting_target = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_prevent_extensions(rejecting_target));

  /* A descriptor getter runs a rejected Object.defineProperty: its TypeError
   * reaches the caller of Reflect.defineProperty, which does not answer
   * false for it. */
  ScrDyn *target = scr_dyn_new_obj();
  value_field_mode = VALUE_REJECTS_DEFINITION;
  value_field_reads = 0;
  ScrDyn *descriptor = value_getter_descriptor(true, true, true);
  bool ok = scr_dyn_reflect_define_property(target, symbol, descriptor);
  check(!ok && scr_exc_pending(),
        "a rejected definition inside a descriptor getter keeps the getter's exception");
  scr_exc_print_uncaught(); /* TypeError: Cannot define property inner, object is not extensible */
  scr_dyn_release(descriptor);

  /* The same through a defineProperty trap. */
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "defineProperty", 14, make_func(trap_define_rejects, 3, "define"));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  ScrDyn *value_only = scr_dyn_new_obj();
  scr_dyn_obj_set(value_only, "value", 5, scr_dyn_new_num(1));
  ok = scr_dyn_reflect_define_property(proxy, symbol, value_only);
  check(!ok && scr_exc_pending(),
        "a rejected definition inside a trap keeps the trap's exception");
  scr_exc_print_uncaught(); /* TypeError: Cannot define property inner, object is not extensible */
  scr_dyn_release(value_only);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(rejecting_target);
  rejecting_target = NULL;
  scr_dyn_release(symbol);
}

/* ── ToPropertyDescriptor validates each accessor field as it reads it ─ */

static int getter_field_reads;
static int setter_field_reads;

static ScrDyn *trap_getter_field(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_field_reads++;
  return scr_dyn_new_num(1);
}

static ScrDyn *trap_setter_field(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  setter_field_reads++;
  return make_func(trap_noop, 1, "setter");
}

static void accessor_field(ScrDyn *object, const char *name, ScrDynThunk getter) {
  ScrStr *text = S(name);
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *accessor = scr_dyn_new_obj();
  scr_dyn_obj_set(accessor, "get", 3, make_func(getter, 0, name));
  scr_dyn_release(scr_dyn_define_property(object, key, accessor));
  scr_dyn_release(accessor);
  scr_dyn_release(key);
}

/* An answer whose `get` field reads as a number and whose `set` field would
 * read as a function: the invalid `get` must throw before `set` is read. */
static ScrDyn *invalid_getter_descriptor(void) {
  ScrDyn *out = scr_dyn_new_obj();
  accessor_field(out, "get", trap_getter_field);
  accessor_field(out, "set", trap_setter_field);
  return out;
}

static void field_order_tests(void) {
  getter_field_reads = 0;
  setter_field_reads = 0;
  ScrDyn *descriptor = invalid_getter_descriptor();

  /* A plain target's definition reads it. */
  ScrDyn *target = scr_dyn_new_obj();
  ScrStr *text = S("k");
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  check(defined == NULL && scr_exc_pending(), "an invalid getter is a TypeError");
  check(getter_field_reads == 1 && setter_field_reads == 0,
        "an invalid get field throws before the set field is read");
  scr_exc_clear();
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(target);

  /* So does a Proxy's getOwnPropertyDescriptor trap answer. */
  getter_field_reads = 0;
  setter_field_reads = 0;
  ScrDyn *symbol = sym_new("s");
  reset_traps();
  gopd_object = descriptor;
  gopd_mode = GOPD_CUSTOM;
  ScrDyn *proxy_target = scr_dyn_new_obj();
  ScrDyn *handler = receiver_handler(false);
  ScrDyn *proxy = scr_dyn_proxy_new(proxy_target, handler);
  ScrDyn *desc = scr_dyn_get_own_property_descriptor(proxy, symbol);
  check(desc == NULL && scr_exc_pending(), "a trap answer with an invalid getter is a TypeError");
  check(getter_field_reads == 1 && setter_field_reads == 0,
        "the trap answer's invalid get field throws before its set field is read");
  scr_exc_clear();
  scr_dyn_release(desc);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(proxy_target);
  gopd_object = NULL;
  scr_dyn_release(symbol);
  scr_dyn_release(descriptor);
}

/* A callable Proxy is a valid accessor field: ToPropertyDescriptor accepts
 * undefined or anything callable, and a Proxy whose target is callable is
 * callable. The descriptor keeps that getter for a string and a symbol key. */
static void callable_accessor_tests(void) {
  ScrDyn *callable = make_func(trap_noop, 0, "callable");
  ScrDyn *proxy_handler = scr_dyn_new_obj();
  ScrDyn *getter = scr_dyn_proxy_new(callable, proxy_handler);
  ScrDyn *target = scr_dyn_new_obj();
  ScrStr *text = S("k");
  ScrDyn *string_key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *symbol = sym_new("s");

  for (int round = 0; round < 2; round++) {
    ScrDyn *key = round == 0 ? string_key : symbol;
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_retain(getter));
    scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
    ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
    bool accepted = defined != NULL && !scr_exc_pending();
    check(accepted,
          round == 0 ? "a callable Proxy is a valid getter for a string key"
                     : "a callable Proxy is a valid getter for a symbol key");
    if (!accepted) scr_exc_clear();
    scr_dyn_release(defined);
    scr_dyn_release(descriptor);
    ScrDyn *desc = scr_dyn_get_own_property_descriptor(target, key);
    ScrDyn *kept = desc ? scr_dyn_obj_get(desc, "get", 3) : NULL;
    check(kept != NULL && scr_dyn_strict_eq(kept, getter),
          round == 0 ? "the string descriptor keeps the Proxy getter"
                     : "the symbol descriptor keeps the Proxy getter");
    scr_dyn_release(desc);
  }

  scr_dyn_release(symbol);
  scr_dyn_release(string_key);
  scr_dyn_release(target);
  scr_dyn_release(getter);
  scr_dyn_release(proxy_handler);
  scr_dyn_release(callable);
}

/* A function target's own descriptor bounds a string-key trap answer: the
 * target's own lookup reads the function's property table, so an answer that
 * matches the locked own property is valid, a different value is not, and
 * undefined may not hide it. */
static void function_target_tests(void) {
  reset_traps();
  ScrDyn *target = make_func(trap_noop, 0, "target");
  ScrStr *text = S("x");
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(7));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  bool prepared = defined != NULL && !scr_exc_pending();
  check(prepared, "the function target's own property is prepared");
  if (!prepared) scr_exc_clear();
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
  ScrDyn *prevented = scr_dyn_prevent_extensions(target);
  check(prevented != NULL && !scr_exc_pending(), "the function target becomes non-extensible");
  scr_dyn_release(prevented);

  ScrDyn *handler = receiver_handler(false);
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);

  /* The answer matches the function's locked own property: valid. */
  ScrDyn *answer = scr_dyn_new_obj();
  scr_dyn_obj_set(answer, "value", 5, scr_dyn_new_num(7));
  gopd_object = answer;
  gopd_mode = GOPD_CUSTOM;
  ScrDyn *desc = scr_dyn_get_own_property_descriptor(proxy, key);
  check(desc != NULL && !scr_exc_pending(),
        "a matching answer for the function's locked own property is valid");
  ScrDyn *kept = desc ? scr_dyn_obj_get(desc, "value", 5) : NULL;
  check(kept != NULL && kept->v.num == 7, "the valid answer keeps the function's value");
  scr_dyn_release(desc);

  /* A different value is incompatible with it. */
  ScrDyn *other = scr_dyn_new_obj();
  scr_dyn_obj_set(other, "value", 5, scr_dyn_new_num(8));
  gopd_object = other;
  desc = scr_dyn_get_own_property_descriptor(proxy, key);
  check(desc == NULL && scr_exc_pending(),
        "a different value is incompatible with the function's locked own property");
  scr_exc_clear();
  gopd_object = NULL;
  scr_dyn_release(other);

  /* undefined may not hide it. */
  gopd_mode = GOPD_UNDEFINED;
  desc = scr_dyn_get_own_property_descriptor(proxy, key);
  check(desc == NULL && scr_exc_pending(),
        "undefined cannot hide the function's non-configurable own property");
  scr_exc_clear();
  scr_dyn_release(desc);

  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  scr_dyn_release(key);
  scr_dyn_release(answer);
}

/* ── why a strict assignment through a Proxy failed ──────────────────── */

/* Strict assignment of `symbol` on `proxy`, which must fail; the message
 * prints for reflect-symbol-proxy.test.ts to compare with Node's. */
static void strict_refusal(ScrDyn *proxy, ScrDyn *symbol, const char *name) {
  scr_dyn_key_set_computed(proxy, symbol, scr_dyn_new_num(5));
  check(scr_exc_pending(), name);
  scr_exc_print_uncaught();
  scr_exc_clear();
}

static ScrDyn *with_prototype(ScrDyn *object, ScrDyn *prototype) {
  ScrDyn *set = scr_dyn_set_prototype(object, prototype);
  check(set != NULL && !scr_exc_pending(), "the prototype is set");
  scr_dyn_release(set);
  return object;
}

static void strict_refusal_tests(void) {
  reset_traps();
  ScrDyn *symbol = sym_new("s");
  ScrDyn *getter = make_func(trap_noop, 0, "get");
  ScrDyn *null = scr_dyn_new_null();

  /* A trapless Proxy names the target that holds the refusing property:
   * a null-prototype object by its tag, a function by its text. */
  ScrDyn *bare = with_prototype(scr_dyn_new_obj(), null);
  define_accessor_target(bare, symbol, getter, true);
  ScrDyn *bare_handler = scr_dyn_new_obj();
  ScrDyn *bare_proxy = scr_dyn_proxy_new(bare, bare_handler);
  strict_refusal(bare_proxy, symbol, "a getter-only property of a null-prototype target refuses the write");
  scr_dyn_release(bare_proxy);
  scr_dyn_release(bare_handler);
  scr_dyn_release(bare);

  ScrDyn *function = make_func(trap_noop, 0, "named");
  define_accessor_target(function, symbol, getter, true);
  ScrDyn *function_handler = scr_dyn_new_obj();
  ScrDyn *function_proxy = scr_dyn_proxy_new(function, function_handler);
  strict_refusal(function_proxy, symbol, "a getter-only property of a function target refuses the write");
  scr_dyn_release(function_proxy);
  scr_dyn_release(function_handler);

  ScrDyn *readonly_function = make_func(trap_noop, 0, "named");
  define_data_target(readonly_function, symbol, false, true, true);
  ScrDyn *readonly_function_handler = scr_dyn_new_obj();
  ScrDyn *readonly_function_proxy = scr_dyn_proxy_new(readonly_function, readonly_function_handler);
  strict_refusal(readonly_function_proxy, symbol, "a read-only property of a function target refuses the write");
  scr_dyn_release(readonly_function_proxy);
  scr_dyn_release(readonly_function_handler);
  scr_dyn_release(readonly_function);
  scr_dyn_release(function);

  /* A defineProperty trap that answers false refuses the write with the
   * Proxy wording, after it ran once. */
  reset_traps();
  define_answer = false;
  ScrDyn *plain = scr_dyn_new_obj();
  ScrDyn *define_handler = scr_dyn_new_obj();
  scr_dyn_obj_set(define_handler, "defineProperty", 14, make_func(trap_define, 3, "define"));
  ScrDyn *define_proxy = scr_dyn_proxy_new(plain, define_handler);
  strict_refusal(define_proxy, symbol, "a falsish defineProperty trap refuses the write");
  check(define_calls == 1 && define_saw_symbol, "the refusing defineProperty trap ran once with the symbol");
  check(!has_symbol(plain, symbol), "the refused write leaves the target alone");
  scr_dyn_release(define_proxy);
  scr_dyn_release(define_handler);
  scr_dyn_release(plain);

  /* The refusing property can be inherited: the target's prototype chain is
   * walked for it, and the holder is named. */
  reset_traps();
  ScrDyn *readonly_proto = scr_dyn_new_obj();
  define_data_target(readonly_proto, symbol, false, true, true);
  ScrDyn *readonly_child = with_prototype(scr_dyn_new_obj(), readonly_proto);
  ScrDyn *readonly_handler = scr_dyn_new_obj();
  ScrDyn *readonly_proxy = scr_dyn_proxy_new(readonly_child, readonly_handler);
  strict_refusal(readonly_proxy, symbol, "an inherited read-only property refuses the write");
  scr_dyn_release(readonly_proxy);
  scr_dyn_release(readonly_handler);
  scr_dyn_release(readonly_child);
  scr_dyn_release(readonly_proto);

  ScrDyn *getter_proto = with_prototype(scr_dyn_new_obj(), null);
  define_accessor_target(getter_proto, symbol, getter, true);
  ScrDyn *getter_child = with_prototype(scr_dyn_new_obj(), getter_proto);
  ScrDyn *getter_handler = scr_dyn_new_obj();
  ScrDyn *getter_proxy = scr_dyn_proxy_new(getter_child, getter_handler);
  strict_refusal(getter_proxy, symbol, "an inherited getter-only property refuses the write");
  scr_dyn_release(getter_proxy);
  scr_dyn_release(getter_handler);
  scr_dyn_release(getter_child);
  scr_dyn_release(getter_proto);

  /* A getOwnPropertyDescriptor trap reporting a non-writable receiver
   * property keeps Node's redefine wording even with a defineProperty trap. */
  reset_traps();
  gopd_mode = GOPD_NON_WRITABLE;
  ScrDyn *gopd_target = scr_dyn_new_obj();
  ScrDyn *gopd_handler = receiver_handler(true);
  ScrDyn *gopd_proxy = scr_dyn_proxy_new(gopd_target, gopd_handler);
  strict_refusal(gopd_proxy, symbol, "a non-writable receiver descriptor refuses the write");
  check(define_calls == 0, "a refused receiver descriptor defines nothing");
  scr_dyn_release(gopd_proxy);
  scr_dyn_release(gopd_handler);
  scr_dyn_release(gopd_target);

  scr_dyn_release(null);
  scr_dyn_release(getter);
  scr_dyn_release(symbol);
}

/* ── refusals decided once, where the write fails ────────────────────── */

static int define_getter_reads = 0;
static ScrDyn *self_deleting_handler; /* borrowed while its trap runs */

/* An accessor `defineProperty` on the handler: each read counts and answers
 * the recording trap. */
static ScrDyn *define_trap_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  define_getter_reads++;
  return make_func(trap_define, 3, "define");
}

/* A defineProperty trap that removes itself from its handler and refuses. */
static ScrDyn *trap_define_self_deleting(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  define_calls++;
  ScrStr *name = S("defineProperty");
  scr_dyn_obj_delete_field(self_deleting_handler, name);
  scr_str_release(name);
  return scr_dyn_new_bool(false);
}

static void decided_refusal_tests(void) {
  ScrDyn *symbol = sym_new("s");
  ScrDyn *getter = make_func(trap_noop, 0, "get");

  /* The handler's defineProperty is an accessor: the write reads it once,
   * for the trap call, and the refusal is worded from that call's answer
   * without reading it again. */
  reset_traps();
  define_answer = false;
  define_getter_reads = 0;
  ScrDyn *accessor_target = scr_dyn_new_obj();
  ScrDyn *accessor_handler = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(accessor_handler, "defineProperty", 14,
                           make_func(define_trap_getter, 0, "defineProperty"), NULL);
  ScrDyn *accessor_proxy = scr_dyn_proxy_new(accessor_target, accessor_handler);
  strict_refusal(accessor_proxy, symbol, "an accessor defineProperty trap that answers false refuses the write");
  check(define_getter_reads == 1, "the accessor defineProperty trap is read once");
  check(define_calls == 1, "the accessor defineProperty trap runs once");
  check(!has_symbol(accessor_target, symbol), "the refused write leaves the accessor trap's target alone");
  scr_dyn_release(accessor_proxy);
  scr_dyn_release(accessor_handler);
  scr_dyn_release(accessor_target);

  /* A trap that deletes itself before it answers false still refuses with
   * the Proxy wording: the handler is not asked again afterwards. */
  reset_traps();
  ScrDyn *deleting_target = scr_dyn_new_obj();
  ScrDyn *deleting_handler = scr_dyn_new_obj();
  scr_dyn_obj_set(deleting_handler, "defineProperty", 14, make_func(trap_define_self_deleting, 3, "define"));
  self_deleting_handler = deleting_handler;
  ScrDyn *deleting_proxy = scr_dyn_proxy_new(deleting_target, deleting_handler);
  strict_refusal(deleting_proxy, symbol, "a self-deleting defineProperty trap that answers false refuses the write");
  check(define_calls == 1, "the self-deleting defineProperty trap runs once");
  check(!has_symbol(deleting_target, symbol), "the refused write leaves the self-deleting trap's target alone");
  self_deleting_handler = NULL;
  scr_dyn_release(deleting_proxy);
  scr_dyn_release(deleting_handler);
  scr_dyn_release(deleting_target);

  /* A getter-only static inherited from a parent function names the parent,
   * the function that holds it, not the child the walk started from. */
  ScrDyn *parent = make_func(trap_noop, 0, "parent");
  define_accessor_target(parent, symbol, getter, true);
  ScrDyn *child = with_prototype(make_func(trap_noop, 0, "child"), parent);
  ScrDyn *child_handler = scr_dyn_new_obj();
  ScrDyn *child_proxy = scr_dyn_proxy_new(child, child_handler);
  strict_refusal(child_proxy, symbol, "a parent function's getter-only static refuses the write");
  scr_dyn_release(child_proxy);
  scr_dyn_release(child_handler);
  scr_dyn_release(child);
  scr_dyn_release(parent);

  /* A plain object inheriting a read-only symbol from an Array: V8 names
   * the object the write started from, and that object's toString is
   * Array.prototype's, so it prints as `[object Object]`. An inherited
   * getter-only names the Array that holds it. */
  ScrDyn *readonly_array = scr_dyn_new_arr();
  define_data_target(readonly_array, symbol, false, true, true);
  ScrDyn *readonly_heir = with_prototype(scr_dyn_new_obj(), readonly_array);
  ScrDyn *readonly_heir_handler = scr_dyn_new_obj();
  ScrDyn *readonly_heir_proxy = scr_dyn_proxy_new(readonly_heir, readonly_heir_handler);
  strict_refusal(readonly_heir_proxy, symbol, "a read-only symbol inherited from an Array refuses the write");
  scr_dyn_release(readonly_heir_proxy);
  scr_dyn_release(readonly_heir_handler);
  scr_dyn_release(readonly_heir);
  scr_dyn_release(readonly_array);

  ScrDyn *getter_array = scr_dyn_new_arr();
  define_accessor_target(getter_array, symbol, getter, true);
  ScrDyn *getter_heir = with_prototype(scr_dyn_new_obj(), getter_array);
  ScrDyn *getter_heir_handler = scr_dyn_new_obj();
  ScrDyn *getter_heir_proxy = scr_dyn_proxy_new(getter_heir, getter_heir_handler);
  strict_refusal(getter_heir_proxy, symbol, "a getter-only symbol inherited from an Array refuses the write");
  scr_dyn_release(getter_heir_proxy);
  scr_dyn_release(getter_heir_handler);
  scr_dyn_release(getter_heir);
  scr_dyn_release(getter_array);

  scr_dyn_release(getter);
  scr_dyn_release(symbol);
}

/* ── the tag form reads a data Symbol.toStringTag ────────────────────── */

static int tag_getter_calls = 0;

static ScrDyn *tag_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  tag_getter_calls++;
  ScrStr *text = S("Accessor");
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

/* A plain object with its own toString and a read-only symbol `s`: V8
 * names it by the tag form, `[object <tag>]`. */
static ScrDyn *tagged_holder(ScrDyn *symbol) {
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "toString", 8, make_func(trap_noop, 0, "toString"));
  define_data_target(object, symbol, false, true, true);
  return object;
}


/* Sets a data @@toStringTag string on `object`. */
static void set_tag(ScrDyn *object, ScrDyn *tag_key, const char *text) {
  ScrStr *string = S(text);
  ScrDyn *tag = scr_dyn_new_str(string);
  scr_str_release(string);
  scr_dyn_key_set_computed(object, tag_key, tag); /* borrows the value */
  scr_dyn_release(tag);
  check(!scr_exc_pending(), "the data tag is set");
}

/* strict_refusal through a trapless Proxy of `target`. */
static void strict_refusal_on(ScrDyn *target, ScrDyn *symbol, const char *name) {
  ScrDyn *handler = scr_dyn_new_obj();
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  strict_refusal(proxy, symbol, name);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
}

/* A Proxy target cannot be an Array, so an Array is named as the holder of
 * a getter-only symbol `s` a plain target inherits from it: the strict write
 * through a trapless Proxy of the heir names `array`. */
static void array_getter_refusal(ScrDyn *array, ScrDyn *symbol, const char *name) {
  ScrDyn *noop = make_func(trap_noop, 0, "get");
  define_accessor_target(array, symbol, noop, true);
  scr_dyn_release(noop);
  ScrDyn *heir = scr_dyn_new_obj();
  ScrDyn *set = scr_dyn_set_prototype(heir, array);
  check(set != NULL && !scr_exc_pending(), "the Array prototype is set");
  scr_dyn_release(set);
  strict_refusal_on(heir, symbol, name);
  scr_dyn_release(heir);
}

static void to_string_tag_tests(void) {
  if (!scr_dyn_to_string_tag_symbol() && scr_sym_well_known_make_hook)
    scr_sym_well_known_make_hook("toStringTag", 11);
  ScrDyn *tag_key = (ScrDyn *)scr_dyn_to_string_tag_symbol();
  check(tag_key != NULL, "Symbol.toStringTag is installed");
  if (!tag_key) return;
  ScrDyn *symbol = sym_new("s");

  /* A data @@toStringTag string names the holder: `[object Whoa]`. */
  ScrDyn *data_target = tagged_holder(symbol);
  ScrStr *whoa = S("Whoa");
  ScrDyn *whoa_tag = scr_dyn_new_str(whoa);
  scr_str_release(whoa);
  scr_dyn_key_set_computed(data_target, tag_key, whoa_tag); /* borrows the value */
  scr_dyn_release(whoa_tag);
  check(!scr_exc_pending(), "the data tag is set");
  ScrDyn *data_handler = scr_dyn_new_obj();
  ScrDyn *data_proxy = scr_dyn_proxy_new(data_target, data_handler);
  strict_refusal(data_proxy, symbol, "a read-only symbol of a data-tagged target refuses the write");
  scr_dyn_release(data_proxy);
  scr_dyn_release(data_handler);
  scr_dyn_release(data_target);

  /* An accessor @@toStringTag is never run: the name stays `[object Object]`. */
  tag_getter_calls = 0;
  ScrDyn *accessor_target = tagged_holder(symbol);
  ScrDyn *getter = make_func(tag_getter, 0, "get");
  define_accessor_target(accessor_target, tag_key, getter, true);
  ScrDyn *accessor_handler = scr_dyn_new_obj();
  ScrDyn *accessor_proxy = scr_dyn_proxy_new(accessor_target, accessor_handler);
  strict_refusal(accessor_proxy, symbol, "a read-only symbol of an accessor-tagged target refuses the write");
  check(tag_getter_calls == 0, "naming the holder never runs the @@toStringTag getter");
  scr_dyn_release(accessor_proxy);
  scr_dyn_release(accessor_handler);
  scr_dyn_release(accessor_target);

  /* An Array is named by the tag form too: an own data @@toStringTag string
   * names it, and an accessor or a non-string value leaves `[object Array]`
   * without running anything. */
  tag_getter_calls = 0;
  ScrDyn *tagged_array = scr_dyn_new_arr();
  set_tag(tagged_array, tag_key, "ArrTag");
  array_getter_refusal(tagged_array, symbol, "a getter-only symbol of a data-tagged Array refuses the write");
  scr_dyn_release(tagged_array);

  ScrDyn *accessor_array = scr_dyn_new_arr();
  define_accessor_target(accessor_array, tag_key, getter, true);
  array_getter_refusal(accessor_array, symbol, "a getter-only symbol of an accessor-tagged Array refuses the write");
  check(tag_getter_calls == 0, "naming an Array never runs its @@toStringTag getter");
  scr_dyn_release(accessor_array);

  ScrDyn *number_array = scr_dyn_new_arr();
  ScrDyn *number_tag = scr_dyn_new_num(5);
  scr_dyn_key_set_computed(number_array, tag_key, number_tag); /* borrows the value */
  scr_dyn_release(number_tag);
  array_getter_refusal(number_array, symbol, "a getter-only symbol of a number-tagged Array refuses the write");
  scr_dyn_release(number_array);

  /* A data @@toStringTag on Object.prototype is inherited through the
   * implicit prototype: an Array and a tag-form object name it, while a
   * plain object whose toString is Object.prototype's keeps `#<Object>`. */
  ScrDyn *object_prototype = scr_dyn_object_prototype();
  set_tag(object_prototype, tag_key, "ProtoTag");
  ScrDyn *proto_array = scr_dyn_new_arr();
  array_getter_refusal(proto_array, symbol, "a getter-only symbol of an Array under a tagged Object.prototype refuses the write");
  scr_dyn_release(proto_array);
  ScrDyn *proto_object = tagged_holder(symbol);
  strict_refusal_on(proto_object, symbol, "a read-only symbol of a tag-form object under a tagged Object.prototype refuses the write");
  scr_dyn_release(proto_object);
  ScrDyn *class_object = scr_dyn_new_obj();
  define_data_target(class_object, symbol, false, true, true);
  strict_refusal_on(class_object, symbol, "a read-only symbol of a plain object under a tagged Object.prototype refuses the write");
  scr_dyn_release(class_object);

  /* An accessor tag on Object.prototype is never run either. */
  scr_dyn_obj_delete_symbol_field(object_prototype, tag_key);
  define_accessor_target(object_prototype, tag_key, getter, true);
  ScrDyn *accessor_proto_array = scr_dyn_new_arr();
  array_getter_refusal(accessor_proto_array, symbol, "a getter-only symbol of an Array under an accessor-tagged Object.prototype refuses the write");
  check(tag_getter_calls == 0, "naming the holder never runs Object.prototype's @@toStringTag getter");
  scr_dyn_release(accessor_proto_array);
  scr_dyn_obj_delete_symbol_field(object_prototype, tag_key);

  /* Object.setPrototypeOf(Array.prototype, null): an array's chain ends at
   * Array.prototype, so Object.prototype's tag is out of reach and the
   * array keeps `[object Array]`. */
  set_tag(object_prototype, tag_key, "ProtoTag");
  ScrDyn *array_prototype = scr_dyn_array_prototype_base();
  ScrDyn *null_value = scr_dyn_new_null();
  ScrDyn *cut = scr_dyn_set_prototype(array_prototype, null_value);
  check(cut != NULL && !scr_exc_pending(), "Array.prototype's prototype is set to null");
  scr_dyn_release(cut);
  scr_dyn_release(null_value);
  ScrDyn *cut_array = scr_dyn_new_arr();
  array_getter_refusal(cut_array, symbol, "a getter-only symbol of an Array under a null-prototype Array.prototype refuses the write");
  scr_dyn_release(cut_array);
  ScrDyn *restored = scr_dyn_set_prototype(array_prototype, object_prototype);
  check(restored != NULL && !scr_exc_pending(), "Array.prototype's prototype is restored");
  scr_dyn_release(restored);
  scr_dyn_obj_delete_symbol_field(object_prototype, tag_key);

  /* Object.setPrototypeOf(Array.prototype, arr): `arr` reaches
   * Array.prototype through its implicit prototype, so the link would close
   * a loop. It is refused as cyclic, Array.prototype keeps its prototype,
   * and naming an array's holder still terminates. */
  ScrDyn *cyclic_array = scr_dyn_new_arr();
  ScrDyn *cycled = scr_dyn_set_prototype(array_prototype, cyclic_array);
  check(cycled == NULL && scr_exc_pending(), "Object.setPrototypeOf(Array.prototype, arr) is refused as cyclic");
  scr_exc_print_uncaught();
  scr_exc_clear();
  scr_dyn_release(cycled);
  check(array_prototype->prototype == object_prototype, "Array.prototype keeps its prototype after the cyclic refusal");
  array_getter_refusal(cyclic_array, symbol, "a getter-only symbol of an Array after the cyclic refusal refuses the write");
  scr_dyn_release(cyclic_array);
  scr_dyn_release(array_prototype);

  /* A loop linked around scr_dyn_set_prototype's check (the fields set
   * directly) still names its holder: the walk stops at the loop and gives
   * the tag form. */
  ScrDyn *loop_a = scr_dyn_new_obj();
  ScrDyn *loop_b = scr_dyn_new_obj();
  define_data_target(loop_a, symbol, false, true, true);
  loop_a->prototype = scr_dyn_retain(loop_b);
  loop_b->prototype = scr_dyn_retain(loop_a);
  strict_refusal_on(loop_a, symbol, "a read-only symbol of an object on a prototype loop refuses the write");
  scr_dyn_release(loop_a->prototype);
  loop_a->prototype = NULL;
  scr_dyn_release(loop_b->prototype);
  loop_b->prototype = NULL;
  scr_dyn_release(loop_b);
  scr_dyn_release(loop_a);

  /* Object.prototype's own toString replaced: a plain object's toString is
   * no longer the builtin, so it leaves `#<Object>` for the tag form and
   * names Object.prototype's data tag. */
  set_tag(object_prototype, tag_key, "ObjectProto");
  scr_dyn_obj_set(object_prototype, "toString", 8, make_func(trap_noop, 0, "toString"));
  ScrDyn *override_object = scr_dyn_new_obj();
  define_data_target(override_object, symbol, false, true, true);
  strict_refusal_on(override_object, symbol, "a read-only symbol of a plain object under a replaced Object.prototype.toString refuses the write");
  scr_dyn_release(override_object);
  ScrStr *to_string_key = S("toString");
  scr_dyn_obj_delete_field(object_prototype, to_string_key);
  scr_str_release(to_string_key);
  /* Deleting the C table entry is fixture cleanup: it restores the runtime's
   * implicit builtin Object.prototype.toString, which is never an own entry
   * of that table, so the same object is `#<Object>` again. (In JS,
   * `delete Object.prototype.toString` removes the builtin itself; this does
   * not model that.) */
  ScrDyn *restored_object = scr_dyn_new_obj();
  define_data_target(restored_object, symbol, false, true, true);
  strict_refusal_on(restored_object, symbol, "a read-only symbol of a plain object under the restored Object.prototype.toString refuses the write");
  scr_dyn_release(restored_object);
  scr_dyn_obj_delete_symbol_field(object_prototype, tag_key);
  check(!has_symbol(object_prototype, tag_key), "Object.prototype's @@toStringTag is removed after the test");
  scr_dyn_release(object_prototype);
  scr_dyn_release(getter);

  scr_dyn_release(symbol);
}

int main(void) {
  scr_init();
  scr_dyn_proxy_install();
  receiver_tests();
  nonextensible_receiver_tests();
  set_trap_tests();
  assignment_tests();
  own_descriptor_tests();
  define_property_tests();
  define_normalization_tests();
  define_invariant_tests();
  descriptor_invariant_tests();
  reflect_define_rejection_tests();
  target_capture_tests();
  reflect_rejection_scope_tests();
  field_order_tests();
  callable_accessor_tests();
  function_target_tests();
  strict_refusal_tests();
  decided_refusal_tests();
  to_string_tag_tests();
  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
