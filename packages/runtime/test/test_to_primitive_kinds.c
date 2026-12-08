/* Oracle test for ToPrimitive across the object-like kinds (scr_json.c):
 * ToString, toUSVString, ToNumber and the default hint read an object's
 * Symbol.toPrimitive member exactly once, for plain objects, arrays, byte
 * views, functions, native handles (a URL here) and a class instance's
 * typed-reference capsule — not only for plain objects — and fall back to
 * the kind's ordinary rendering when the member is absent or holds
 * undefined. An explicit `.toString()` never reads it.
 *
 * Run by to-primitive-kinds.test.ts. The member is installed through the
 * runtime's own symbol slot (scr_dyn_install_to_primitive_symbol) and the
 * key is registered as the well-known symbol the compiler's symbol unit
 * registers, because this fixture does not link that unit.
 *
 * Built with ASan to catch use-after-free and double-free on the conversion
 * paths. The fixture does not run an explicit cross-platform leak check or
 * the reference-count audit, so a clean exit is not, on its own, proof that
 * nothing leaks.
 */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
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

/* A dyn string owning the text it was built from (+1). */
static ScrDyn *dyn_str(const char *s) {
  ScrStr *text = S(s);
  ScrDyn *value = scr_dyn_new_str(text);
  scr_str_release(text);
  return value;
}

static bool str_is(const ScrStr *s, const char *want) {
  return s && s->len == strlen(want) && memcmp(s->data, want, s->len) == 0;
}

/* A stand-in Symbol.toPrimitive: the dyn runtime keys a symbol by its address
 * and asks the symbol unit, which this fixture does not link, only for text.
 * The key is registered well-known below, exactly as scr_symbol.c registers
 * the compiler's Symbol.toPrimitive. */
static char to_primitive_mark;
static void to_primitive_mark_release(ScrSym *symbol) { (void)symbol; }
static ScrStr *to_primitive_mark_text(ScrSym *symbol) {
  (void)symbol;
  return scr_str_new("Symbol.toPrimitive", 18);
}

static size_t hook_calls;
static char hook_last_hint[8];

/* The hook answers a number for the number hint and "hooked" otherwise, so a
 * conversion that falls through to the kind's own text is visible. */
static ScrDyn *to_primitive_hook(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  hook_calls++;
  if (argc > 0 && args[0]->kind == SCR_DYN_STR) {
    const ScrStr *hint = args[0]->v.str;
    size_t len = hint->len < sizeof hook_last_hint - 1 ? hint->len : sizeof hook_last_hint - 1;
    memcpy(hook_last_hint, hint->data, len);
    hook_last_hint[len] = '\0';
    if (str_is(hint, "number")) return scr_dyn_new_num(7);
  }
  return dyn_str("hooked");
}

static ScrDyn *hook_member(void) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), to_primitive_hook, 1, "(hint)", "toPrimitive");
}

static void install_hook(ScrDyn *target, ScrDyn *key) {
  ScrDyn *member = hook_member();
  scr_dyn_symbol_key_set(target, key, member);
  scr_dyn_release(member);
  check(!scr_exc_pending(), "an object-like kind takes a Symbol.toPrimitive member");
}

static ScrDyn *url_of(const char *href) {
  ScrStr *text = S(href);
  ScrUrl *parsed = scr_url_new(text);
  scr_str_release(text);
  ScrDyn *url = scr_dyn_native_url(parsed);
  scr_url_release(parsed);
  return url;
}

/* A typed reference stands in for a class instance: the capsule materializes
 * a detached object view, and the member a program declares on the class
 * lives on that view. `amount` gives the view a numeric valueOf, the ordinary
 * conversion a member that declined leaves in charge. */
typedef struct {
  size_t rc;
  bool amount;
} NativeInstance;

static void *instance_retain(void *ptr) {
  ((NativeInstance *)ptr)->rc++;
  return ptr;
}

static void instance_release(void *ptr) {
  if (--((NativeInstance *)ptr)->rc) return;
  free(ptr);
}

static ScrDyn *amount_value_of(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(1250);
}

static ScrDyn *instance_view(void *ptr) {
  ScrDyn *view = scr_dyn_new_obj();
  if (!((NativeInstance *)ptr)->amount) return view;
  ScrDyn *value_of =
    scr_dyn_new_func(scr_closure_new(NULL, 0), amount_value_of, 0, "()", "valueOf");
  scr_dyn_obj_set(view, "valueOf", 7, value_of); /* moves value_of */
  return view;
}

static ScrDyn *instance_capsule(bool amount) {
  NativeInstance *native = malloc(sizeof *native);
  native->rc = 1;
  native->amount = amount;
  ScrDyn *capsule = scr_dyn_new_typed_ref(native, instance_retain, instance_release,
                                          "HookedInstance", 14, instance_view, NULL);
  instance_release(native);
  return capsule;
}

/* The member runs with the conversion's hint, once. */
static void check_text(ScrStr *text, const char *want, const char *name) {
  check(str_is(text, want), name);
  scr_str_release(text);
}

/* A getter that answers undefined leaves the ordinary conversion in charge
 * and is read exactly once, as Node reads it. */
static size_t getter_reads;
static ScrDyn *undefined_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_reads++;
  return scr_dyn_retain(scr_dyn_undefined());
}

static void define_undefined_getter(ScrDyn *target, ScrDyn *key) {
  ScrDyn *getter = scr_dyn_new_func(scr_closure_new(NULL, 0), undefined_getter, 0, "()", "get");
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, getter);
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  check(defined != NULL && !scr_exc_pending(), "an object-like kind takes a Symbol.toPrimitive getter");
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

/* Buffer.from tests the member's typeof and then reads it again for the call,
 * so an accessor answering a callable runs twice; distinct answers make the
 * second one observable. */
static ScrDyn *first_answer(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return dyn_str("first");
}

static ScrDyn *second_answer(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return dyn_str("second");
}

static ScrDyn *callable_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_reads++;
  return scr_dyn_new_func(scr_closure_new(NULL, 0), getter_reads == 1 ? first_answer : second_answer,
                          0, "()", "member");
}

static void define_callable_getter(ScrDyn *target, ScrDyn *key) {
  ScrDyn *getter = scr_dyn_new_func(scr_closure_new(NULL, 0), callable_getter, 0, "()", "get");
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, getter);
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  check(defined != NULL && !scr_exc_pending(), "an object-like kind takes a callable accessor");
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

/* The explicit method call, through the same entry the compiler uses. */
static ScrStr *explicit_to_string(const ScrDyn *value) {
  ScrStr *what = S("value.toString");
  ScrStr *out = scr_dyn_to_string_method(value, NULL, what);
  scr_str_release(what);
  return out;
}

/* The object's own toString, which answers once the member getter declines
 * the conversion. */
static ScrDyn *plain_to_string(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return dyn_str("plain-toString");
}

int main(void) {
  scr_init();
  ScrDyn *key = scr_dyn_symbol_ref((ScrSym *)&to_primitive_mark, to_primitive_mark_release,
                                   to_primitive_mark_text, to_primitive_mark_text);
  /* The compiler's symbol unit registers Symbol.toPrimitive well-known when
   * the program reads it; the byte-view path only sees the real key. */
  scr_dyn_install_well_known_symbol(key);
  scr_dyn_install_to_primitive_symbol(key);
  /* The number and default hints take their step once the program reads the
   * symbol too, which the compiler expresses as this install. */
  scr_dyn_to_primitive_number_install();

  /* ── a native URL handle ──────────────────────────────────────────── */
  ScrDyn *url = url_of("https://example.com/a?b=1");
  install_hook(url, key);

  hook_calls = 0;
  check_text(scr_util_to_string(url), "hooked",
             "a URL handle's Symbol.toPrimitive answers ToString");
  check(hook_calls == 1 && strcmp(hook_last_hint, "string") == 0,
        "the URL handle's member runs once with the string hint");

  hook_calls = 0;
  check_text(scr_util_to_usv_string(url), "hooked",
             "a URL handle's Symbol.toPrimitive answers util.toUSVString");
  check(hook_calls == 1, "util.toUSVString reads the member once");

  /* new URLSearchParams({ u: url }) converts the record's values with
   * toUSVString, so the member answers there too. */
  ScrDyn *record = scr_dyn_new_obj();
  scr_dyn_obj_set(record, "u", 1, scr_dyn_retain(url));
  hook_calls = 0;
  ScrSearchParams *params = scr_sp_new_checked(record);
  check(params != NULL && !scr_exc_pending(), "a URLSearchParams record converts its URL value");
  ScrStr *serialized = params ? scr_sp_to_string(params) : NULL;
  check(str_is(serialized, "u=hooked"), "new URLSearchParams({ u: url }) runs the member");
  check(hook_calls == 1, "the record conversion reads the member once");
  scr_str_release(serialized);
  if (params) scr_sp_release(params);
  scr_dyn_release(record);

  /* The number hint and the default hint ask the same member first. */
  double number = 0;
  hook_calls = 0;
  check(scr_dyn_number_coerce_js(url, &number) && number == 7,
        "a URL handle's Symbol.toPrimitive answers ToNumber");
  check(hook_calls == 1 && strcmp(hook_last_hint, "number") == 0,
        "the number hint reads the member once");
  hook_calls = 0;
  check(scr_dyn_number_constructor(url) == 7 && hook_calls == 1,
        "Number(url) reads the member once");
  hook_calls = 0;
  ScrDyn *sum = scr_dyn_add(url, scr_dyn_new_num(1));
  check(sum && sum->kind == SCR_DYN_STR && str_is(sum->v.str, "hooked1"),
        "the default hint runs the member before concatenation");
  check(hook_calls == 1, "the default hint reads the member once");
  scr_dyn_release(sum);

  /* An explicit .toString() is a method call, not ToString: Node answers the
   * href without reading Symbol.toPrimitive. */
  hook_calls = 0;
  check_text(explicit_to_string(url), "https://example.com/a?b=1",
             "url.toString() answers the href");
  check(hook_calls == 0, "url.toString() does not read the member");

  /* Buffer.from's Date conversion tests the member's typeof and then reads
   * it again to call it with the "string" hint. *present tells an own member,
   * which shadows Date.prototype's conversion and leaves a non-callable
   * answer to from()'s argument check, from an absent one. */
  bool present = false;
  ScrDyn *method = scr_dyn_to_primitive_method(url, &present);
  check(present && method != NULL, "Buffer.from's conversion finds the callable member");
  if (method) {
    ScrStr *hint_text = S("string");
    ScrDyn *argument = scr_dyn_new_str(hint_text);
    scr_str_release(hint_text);
    hook_calls = 0;
    scr_dyn_this_push_dyn(url);
    ScrDyn *primitive = scr_dyn_call(method, &argument, 1, "Symbol.toPrimitive");
    scr_dyn_this_pop();
    scr_dyn_release(argument);
    check(primitive != NULL && primitive->kind == SCR_DYN_STR && str_is(primitive->v.str, "hooked"),
          "the member's string answer is the Buffer.from primitive");
    check(hook_calls == 1 && strcmp(hook_last_hint, "string") == 0,
          "the Buffer.from member runs once with the string hint");
    scr_dyn_release(primitive);
    scr_dyn_release(method);
  }
  ScrDyn *non_callable = url_of("https://example.com/a?b=1");
  ScrDyn *number_member = scr_dyn_new_num(7);
  scr_dyn_symbol_key_set(non_callable, key, number_member);
  scr_dyn_release(number_member);
  present = false;
  check(scr_dyn_to_primitive_method(non_callable, &present) == NULL && present &&
          !scr_exc_pending(),
        "an own non-callable member shadows the inherited conversion");
  scr_dyn_release(non_callable);
  ScrDyn *undefined_member = url_of("https://example.com/a?b=1");
  scr_dyn_symbol_key_set(undefined_member, key, scr_dyn_undefined());
  present = false;
  check(scr_dyn_to_primitive_method(undefined_member, &present) == NULL && present &&
          !scr_exc_pending(),
        "an own undefined member shadows the inherited conversion");
  scr_dyn_release(undefined_member);
  ScrDyn *null_member = url_of("https://example.com/a?b=1");
  ScrDyn *null_value = scr_dyn_new_null();
  scr_dyn_symbol_key_set(null_member, key, null_value);
  scr_dyn_release(null_value);
  present = false;
  check(scr_dyn_to_primitive_method(null_member, &present) == NULL && present &&
          !scr_exc_pending(),
        "an own null member shadows the inherited conversion");
  scr_dyn_release(null_member);
  ScrDyn *absent = url_of("https://example.com/a?b=1");
  present = true;
  check(scr_dyn_to_primitive_method(absent, &present) == NULL && !present,
        "an absent member keeps the class conversion");
  scr_dyn_release(absent);
  ScrDyn *twice = url_of("https://example.com/a?b=1");
  define_callable_getter(twice, key);
  getter_reads = 0;
  present = false;
  ScrDyn *twice_method = scr_dyn_to_primitive_method(twice, &present);
  check(present && twice_method != NULL, "a callable accessor answers the member");
  check(getter_reads == 2, "the callable accessor is read twice for typeof and the call");
  if (twice_method) {
    ScrStr *hint_text = S("string");
    ScrDyn *argument = scr_dyn_new_str(hint_text);
    scr_str_release(hint_text);
    scr_dyn_this_push_dyn(twice);
    ScrDyn *result = scr_dyn_call(twice_method, &argument, 1, "Symbol.toPrimitive");
    scr_dyn_this_pop();
    scr_dyn_release(argument);
    check(result != NULL && result->kind == SCR_DYN_STR && str_is(result->v.str, "second"),
          "the second read's callable is the one called");
    scr_dyn_release(result);
    scr_dyn_release(twice_method);
  }
  scr_dyn_release(twice);

  /* Worker argv entries go through String(): a symbol renders. */
  check_text(scr_dyn_string_constructor(key), "Symbol.toPrimitive",
             "String(symbol) renders the symbol for a Worker argv entry");

  /* ── a getter that answers undefined is read once on every hint ───── */
  ScrDyn *declined = url_of("https://example.com/a?b=1");
  define_undefined_getter(declined, key);

  getter_reads = 0;
  double nan = scr_dyn_number_constructor(declined);
  check(nan != nan, "Number(url) with a declined getter falls back to the href");
  check(getter_reads == 1, "Number(url) reads the getter once");

  getter_reads = 0;
  ScrDyn *declined_sum = scr_dyn_add(declined, scr_dyn_new_num(1));
  check(declined_sum && declined_sum->kind == SCR_DYN_STR &&
          str_is(declined_sum->v.str, "https://example.com/a?b=11"),
        "url + 1 with a declined getter falls back to the href");
  check(getter_reads == 1, "url + 1 reads the getter once");
  scr_dyn_release(declined_sum);

  getter_reads = 0;
  check_text(scr_util_to_string(declined), "https://example.com/a?b=1",
             "String(url) with a declined getter answers the href");
  check(getter_reads == 1, "String(url) reads the getter once");

  getter_reads = 0;
  check_text(explicit_to_string(declined), "https://example.com/a?b=1",
             "url.toString() with a declined getter answers the href");
  check(getter_reads == 0, "url.toString() does not read the getter");

  /* ── arrays, byte views and functions ─────────────────────────────── */
  ScrDyn *arr = scr_dyn_new_arr();
  scr_dyn_arr_push(arr, scr_dyn_new_num(1));
  scr_dyn_arr_push(arr, scr_dyn_new_num(2));
  install_hook(arr, key);
  hook_calls = 0;
  check_text(scr_util_to_string(arr), "hooked", "an array's Symbol.toPrimitive answers ToString");
  check(hook_calls == 1, "the array's member runs once");

  hook_calls = 0;
  check_text(explicit_to_string(arr), "1,2", "arr.toString() keeps Array.prototype.toString's join");
  check(hook_calls == 0, "arr.toString() does not read the member");

  /* The real well-known key is storable on a byte view, so String(view)
   * runs the member as Node's does. */
  ScrBytes *storage = scr_bytes_new(SCR_BYTES_U8, 2);
  ScrDyn *view = scr_dyn_new_bytes(storage);
  scr_bytes_release(storage);
  install_hook(view, key);
  hook_calls = 0;
  check_text(scr_util_to_string(view), "hooked", "a byte view's Symbol.toPrimitive answers ToString");
  check(hook_calls == 1, "the byte view's member runs once");

  ScrDyn *fn = scr_dyn_new_func(scr_closure_new(NULL, 0), to_primitive_hook, 1, "(hint)", "named");
  install_hook(fn, key);
  hook_calls = 0;
  check_text(scr_util_to_string(fn), "hooked", "a function's Symbol.toPrimitive answers ToString");
  check(hook_calls == 1, "the function's member runs once");

  /* ── a class instance's typed-reference capsule ───────────────────── */
  ScrDyn *instance = instance_capsule(false);
  install_hook(instance, key);

  hook_calls = 0;
  check(scr_dyn_number_constructor(instance) == 7 && strcmp(hook_last_hint, "number") == 0,
        "Number(instance) answers the member's numeric result");
  check(hook_calls == 1, "Number(instance) reads the member once with the number hint");

  hook_calls = 0;
  check_text(scr_dyn_string_constructor(instance), "hooked",
             "String(instance) answers the member");
  check(hook_calls == 1, "String(instance) reads the member once");

  hook_calls = 0;
  ScrDyn *instance_sum = scr_dyn_add(instance, scr_dyn_new_num(1));
  check(instance_sum && instance_sum->kind == SCR_DYN_STR &&
          str_is(instance_sum->v.str, "hooked1"),
        "instance + 1 runs the member with the default hint");
  check(hook_calls == 1, "instance + 1 reads the member once");
  scr_dyn_release(instance_sum);

  /* The number hint's member is the conversion, so BigInt() takes the same
   * first step and converts its answer. */
  hook_calls = 0;
  ScrBigInt *instance_big = scr_dyn_bigint_constructor(instance);
  check(instance_big != NULL && scr_bigint_to_f64(instance_big) == 7 && hook_calls == 1,
        "BigInt(instance) converts the member's numeric answer");
  if (instance_big) scr_bigint_release(instance_big);

  /* A member that answers undefined is read once and leaves the ordinary
   * conversion in charge, which finds the view's valueOf. */
  ScrDyn *declined_instance = instance_capsule(true);
  define_undefined_getter(declined_instance, key);
  getter_reads = 0;
  check(scr_dyn_number_constructor(declined_instance) == 1250,
        "Number(instance) with a declined getter falls back to valueOf");
  check(getter_reads == 1, "Number(instance) reads the getter once");

  /* Without the member the capsule keeps its ordinary conversion. */
  ScrDyn *bare_instance = instance_capsule(false);
  hook_calls = 0;
  double bare = scr_dyn_number_constructor(bare_instance);
  check(bare != bare, "Number(instance) without the member keeps NaN");
  check(hook_calls == 0, "Number(instance) without the member runs no hook");
  check_text(scr_dyn_string_constructor(bare_instance), "[object Object]",
             "String(instance) without the member keeps the ordinary text");

  /* DOMException converts its message with ToString, so an array's member
   * answers there instead of the join. */
  ScrDyn *message_arr = scr_dyn_new_arr();
  scr_dyn_arr_push(message_arr, scr_dyn_new_num(1));
  scr_dyn_arr_push(message_arr, scr_dyn_new_num(2));
  install_hook(message_arr, key);
  hook_calls = 0;
  ScrError *domex = scr_domex_new(message_arr, NULL);
  check(domex != NULL && !scr_exc_pending(), "new DOMException(array) converts its message");
  check(domex != NULL && str_is(((ScrDomException *)domex)->message, "hooked"),
        "new DOMException(arrayWithHook).message is the member's text");
  check(hook_calls == 1, "the DOMException message reads the member once");
  if (domex) scr_error_release(domex);
  scr_dyn_release(message_arr);

  /* ── an object member that answers undefined is read once ─────────── */
  ScrDyn *plain = scr_dyn_new_obj();
  ScrDyn *to_string = scr_dyn_new_func(scr_closure_new(NULL, 0), plain_to_string, 0, "()", "toString");
  scr_dyn_obj_set(plain, "toString", 8, to_string);
  define_undefined_getter(plain, key);
  getter_reads = 0;
  check_text(scr_util_to_string(plain), "plain-toString",
             "an undefined Symbol.toPrimitive leaves the ordinary conversion");
  check(getter_reads == 1, "the member getter is read exactly once (string hint)");
  getter_reads = 0;
  check_text(scr_util_to_usv_string(plain), "plain-toString",
             "util.toUSVString keeps the ordinary conversion");
  check(getter_reads == 1, "the member getter is read exactly once (toUSVString)");

  /* ── without the member every kind keeps its ordinary text ────────── */
  ScrDyn *plain_url = url_of("https://example.com/a?b=1");
  check_text(scr_util_to_string(plain_url), "https://example.com/a?b=1",
             "a URL handle without the member renders its href");
  ScrDyn *plain_obj = scr_dyn_new_obj();
  check_text(scr_util_to_string(plain_obj), "[object Object]",
             "an object without the member keeps its ordinary text");
  ScrDyn *joined = scr_dyn_new_arr();
  scr_dyn_arr_push(joined, scr_dyn_new_num(1));
  scr_dyn_arr_push(joined, scr_dyn_new_num(2));
  check_text(scr_util_to_string(joined), "1,2", "an array without the member keeps its join");
  ScrBytes *plain_storage = scr_bytes_new(SCR_BYTES_U8, 2);
  ScrDyn *plain_view = scr_dyn_new_bytes(plain_storage);
  scr_bytes_release(plain_storage);
  check_text(scr_util_to_string(plain_view), "0,0", "a byte view without the member keeps its join");
  ScrDyn *plain_fn = scr_dyn_new_func(scr_closure_new(NULL, 0), to_primitive_hook, 1, "(hint)", "named");
  check_text(scr_util_to_string(plain_fn), "function named() { [native code] }",
             "a function without the member keeps its source text");

  scr_dyn_release(plain_obj);
  scr_dyn_release(plain_url);
  scr_dyn_release(plain_fn);
  scr_dyn_release(plain_view);
  scr_dyn_release(joined);
  scr_dyn_release(plain);
  scr_dyn_release(bare_instance);
  scr_dyn_release(declined_instance);
  scr_dyn_release(instance);
  scr_dyn_release(fn);
  scr_dyn_release(view);
  scr_dyn_release(arr);
  scr_dyn_release(declined);
  scr_dyn_release(url);
  scr_dyn_release(key);

  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
