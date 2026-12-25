/* Oracle test for scr_json.c (the dynamic-value dyn, the RFC 8259 parser,
 * the dynCheck failure path, and the stringify output buffer). Run by
 * json.test.ts; built with ASan + the RC audit, so a clean exit also proves
 * the checked-dynamic tree's recursive ownership (parse failures mid-tree included) leaks
 * nothing and frees nothing twice.
 *
 * EXACT ERROR MESSAGES are asserted here, against OUR strings: compiled
 * programs cannot observe them (the supported catch form is bindingless),
 * and the V8-flavored parse messages are documented as approximate
 * (SEMANTICS.md) — so the C tests, not the differential corpus, are where
 * the exact texts are pinned. Each expected failure routes through
 * scr_exc_print_uncaught(), and json.test.ts asserts the stderr lines.
 */
#include "scr_runtime.h"

#include <math.h>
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

static bool str_is(const ScrStr *s, const char *want) {
  return s && s->len == strlen(want) && memcmp(s->data, want, s->len) == 0;
}

static bool typed_view_fails = false;
static void *view_retain(void *value) { return scr_str_retain(value); }
static void view_release(void *value) { scr_str_release(value); }
static ScrDyn *view_materialize(void *value) {
  if (typed_view_fails) return scr_dyn_class_view_unavailable(value);
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "value", 5, scr_dyn_new_num(7));
  return view;
}

/* A refresh that keeps the view's accessor must not leak the accessor the
 * rebuilt entry carried: the cached pair replaces it, and the fresh getter's
 * closures — and everything they captured — are freed with the entry's own.
 * The getter here owns an object, so a leaked pair shows up as live dyns. */
static ScrDyn *accessor_view_materialize(void *value) {
  (void)value;
  ScrDyn *view = scr_dyn_new_obj();
  /* The storage defines an accessor of its own for `value`. */
  scr_dyn_obj_set_accessor(view, "value", 5, scr_dyn_new_obj(), scr_dyn_new_obj());
  return view;
}

static void typed_view_accessor_refresh_frees_the_fresh_accessor(void) {
  ScrStr *source = S("native identity");
  ScrDyn *capsule = scr_dyn_new_typed_ref(source, view_retain, view_release,
      "test", 4, accessor_view_materialize, NULL);
  ScrDyn *first = scr_dyn_typed_ref_materialize(capsule);
  check(first->kind == SCR_DYN_OBJ, "accessor view begins valid");
  ScrDyn *storedGetter = scr_dyn_obj_accessor_fn(first, "value", 5, false);
  check(storedGetter->kind != SCR_DYN_UNDEF, "the storage's accessor reaches the view");
  scr_dyn_release(storedGetter);
  long before = scr_dyn_live_count();
  for (int i = 0; i < 4; i++) {
    ScrDyn *next = scr_dyn_typed_ref_materialize(capsule);
    check(next == first, "accessor refresh keeps the view's identity");
    scr_dyn_release(next);
  }
  check(scr_dyn_live_count() == before,
      "a refresh frees the accessor the rebuilt entry carried");
  scr_dyn_release(first);
  scr_dyn_release(capsule);
  scr_str_release(source);
}

/* A program installs a configurable getter over a native symbol field through
 * defineProperty. The refresh rebuilds the native data entry; the program's
 * accessor must keep its slot (its marker says a program defined it) and the
 * replaced pair must not leak. */
static ScrDyn *symbol_field_view_materialize(void *value) {
  (void)value;
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "value", 5, scr_dyn_new_num(7));
  return view;
}

static ScrDyn *program_accessor_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(1);
}

static void typed_view_keeps_a_program_accessor_over_a_native_field(void) {
  ScrStr *source = S("native identity");
  ScrDyn *capsule = scr_dyn_new_typed_ref(source, view_retain, view_release, "test", 4,
                                          symbol_field_view_materialize, NULL);
  ScrDyn *first = scr_dyn_typed_ref_materialize(capsule);
  check(first->kind == SCR_DYN_OBJ, "the symbol-field view begins valid");
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  /* A getter must be callable: defineProperty throws on a plain object here,
   * which left the suite with a pending exception and the pair leaked. */
  scr_dyn_obj_set(descriptor, "get", 3,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), program_accessor_get, 0, "", "get"));
  ScrStr *name = scr_str_new("value", 5);
  ScrDyn *key = scr_dyn_new_str(name);
  scr_dyn_release(scr_dyn_define_property(first, key, descriptor));
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  for (int i = 0; i < 3; i++) {
    ScrDyn *next = scr_dyn_typed_ref_materialize(capsule);
    check(next == first, "the symbol-field refresh keeps the view's identity");
    scr_dyn_release(next);
    ScrDyn *kept = scr_dyn_obj_accessor_fn(first, "value", 5, false);
    check(kept->kind != SCR_DYN_UNDEF,
          "a refresh keeps the accessor the program defined over the native field");
    scr_dyn_release(kept);
  }
  scr_str_release(name);
  scr_dyn_release(first);
  scr_dyn_release(capsule);
  scr_str_release(source);
}

static void typed_view_failure_tests(void) {
  ScrStr *source = S("native identity");
  ScrDyn *capsule = scr_dyn_new_typed_ref(source, view_retain, view_release,
      "test", 4, view_materialize, NULL);
  ScrDyn *first = scr_dyn_typed_ref_materialize(capsule);
  check(first->kind == SCR_DYN_OBJ && !scr_exc_pending(), "typed view begins valid");
  for (int i = 0; i < 3; i++) {
    typed_view_fails = true;
    ScrDyn *failed = scr_dyn_typed_ref_materialize(capsule);
    check(failed->kind == SCR_DYN_UNDEF && scr_exc_pending(), "typed view failure stays catchable");
    scr_exc_clear();
    scr_dyn_release(failed);
    check(first->kind == SCR_DYN_OBJ, "failed refresh preserves cached view");
    typed_view_fails = false;
    ScrDyn *next = scr_dyn_typed_ref_materialize(capsule);
    check(next == first && !scr_exc_pending(), "typed view recovers with stable identity");
    scr_dyn_release(next);
    ScrStr *roundtrip = scr_dyn_typed_ref_unbox(capsule);
    check(roundtrip == source, "failed view preserves native identity");
    scr_str_release(roundtrip);
  }
  scr_dyn_release(first);
  scr_dyn_release(capsule);
  scr_str_release(source);
}

/* Live array capsules with bound element hooks answer per-element queries
 * from the native array; only holes, out-of-range reads, and rejected
 * values may fall back to materializing the whole array. */
static size_t live_array_materializations;
static ScrDyn *live_array_materialize(void *value) {
  live_array_materializations++;
  ScrArr *arr = value;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < arr->len; i++) {
    if (scr_arr_state(arr, (double)i) == (double)SCR_ARR_VALUE)
      scr_dyn_arr_push(view, scr_dyn_new_num(scr_arr_get_f64(arr, (double)i)));
    else scr_dyn_arr_push_hole(view);
  }
  return view;
}
static ScrDyn *live_array_get(void *arr, double index) {
  return scr_dyn_new_num(scr_arr_get_f64(arr, index));
}
static bool live_array_set(void *arr, double index, const ScrDyn *value) {
  if (value->kind != SCR_DYN_NUM) return false;
  scr_arr_set_f64(arr, index, value->v.num);
  return true;
}
static const ScrDynTypedArrayOps live_array_ops = { live_array_get, live_array_set };

static void live_array_ref_tests(void) {
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 4);
  for (int i = 0; i < 4; i++) scr_arr_push_f64(arr, i * 10);
  scr_arr_delete(arr, 2);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v,
      "array<f64>", 10, live_array_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &live_array_ops);
  live_array_materializations = 0;

  ScrStr *length = S("length"), *one = S("1"), *two = S("2"), *four = S("4"), *five = S("5"), *lead = S("01");
  ScrDyn *got = scr_dyn_typed_ref_key_get(capsule, length);
  check(got && got->kind == SCR_DYN_NUM && got->v.num == 4, "live array length");
  scr_dyn_release(got);
  got = scr_dyn_typed_ref_key_get(capsule, one);
  check(got && got->kind == SCR_DYN_NUM && got->v.num == 10, "live array element");
  scr_dyn_release(got);
  check(!scr_dyn_typed_ref_key_get(capsule, two), "live array hole needs the view");
  check(!scr_dyn_typed_ref_key_get(capsule, four), "live array past length needs the view");
  check(!scr_dyn_typed_ref_key_get(capsule, lead), "noncanonical index needs the view");
  check(scr_dyn_has_key(capsule, one) && scr_dyn_has_own(capsule, one) && scr_dyn_has_own(capsule, length),
      "live array own presence");
  check(!scr_dyn_has_own(capsule, two) && !scr_dyn_has_own(capsule, four), "live array own absence");
  ScrStr *named = S("then");
  got = scr_dyn_typed_ref_key_get(capsule, named);
  check(got && got->kind == SCR_DYN_UNDEF, "a name a live array does not hold reads undefined");
  scr_dyn_release(got);
  check(!scr_dyn_typed_ref_own_get(capsule, named), "a name is not an own member of a live array");
  scr_str_release(named);
  check(!scr_dyn_ref_is_error(capsule), "live array is not an error");
  check(live_array_materializations == 0, "live array reads never materialize");

  ScrDyn *value = scr_dyn_new_num(7);
  scr_dyn_key_set(capsule, one, value);
  scr_dyn_key_set(capsule, two, value);
  scr_dyn_key_set(capsule, four, value);
  scr_dyn_release(value);
  check(arr->len == 5 && scr_arr_get_f64(arr, 1) == 7 && scr_arr_get_f64(arr, 2) == 7 &&
      scr_arr_get_f64(arr, 4) == 7, "live array writes and appends land natively");
  check(live_array_materializations == 0, "live array writes never materialize");

  ScrDyn *text = scr_dyn_new_str(one);
  scr_dyn_key_set(capsule, one, text);
  scr_dyn_release(text);
  check(live_array_materializations == 1 && scr_arr_get_f64(arr, 1) == 7,
      "rejected value takes the snapshot path without a native write");
  ScrStr *seven = S("7");
  value = scr_dyn_new_num(1);
  scr_dyn_key_set(capsule, seven, value);
  scr_dyn_release(value);
  check(live_array_materializations == 2 && arr->len == 5, "growth past length takes the snapshot path");
  check(!scr_dyn_has_key(capsule, five) && live_array_materializations == 3,
      "absent index consults the view");
  check(!scr_exc_pending(), "live array fallbacks raise nothing without a commit");

  scr_str_release(length); scr_str_release(one); scr_str_release(two);
  scr_str_release(four); scr_str_release(five); scr_str_release(seven); scr_str_release(lead);
  scr_dyn_release(capsule);
  scr_arr_release(arr);
}

/* Live record capsules with bound field hooks answer reads, presence and
 * key walks from the native record; once a write creates the cached view,
 * every query goes through that view (which may hold added keys). */
typedef struct LiveRecord {
  size_t rc;
  double x;
  ScrStr *label; /* NULL: the optional field is absent */
} LiveRecord;
static size_t live_record_materializations;
static void *live_record_retain(void *value) { ((LiveRecord *)value)->rc++; return value; }
static void live_record_release(void *value) {
  LiveRecord *rec = value;
  if (--rec->rc) return;
  if (rec->label) scr_str_release(rec->label);
  free(rec);
}
static ScrDyn *live_record_materialize(void *value) {
  live_record_materializations++;
  LiveRecord *rec = value;
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "x", 1, scr_dyn_new_num(rec->x));
  if (rec->label) scr_dyn_obj_set(view, "label", 5, scr_dyn_new_str(rec->label));
  return view;
}
static bool live_record_has(void *value, size_t index) {
  return index == 0 || ((LiveRecord *)value)->label != NULL;
}
static ScrDyn *live_record_get(void *value, size_t index) {
  LiveRecord *rec = value;
  return index == 0 ? scr_dyn_new_num(rec->x) : scr_dyn_new_str(rec->label);
}

static bool dyn_keys_are(const ScrDyn *keys, const char *const *want, size_t n) {
  if (!keys || keys->kind != SCR_DYN_ARR || keys->v.arr.len != n) return false;
  for (size_t i = 0; i < n; i++) {
    const ScrDyn *key = keys->v.arr.items[i];
    if (key->kind != SCR_DYN_STR || !str_is(key->v.str, want[i])) return false;
  }
  return true;
}

static void live_record_ref_tests(void) {
  ScrStr *x = S("x"), *label = S("label"), *extra = S("extra"), *missing = S("missing");
  ScrStr *names[] = { x, label };
  const ScrDynTypedRecordOps ops = { 2, names, live_record_has, live_record_get };
  LiveRecord *rec = calloc(1, sizeof *rec);
  rec->rc = 1;
  rec->x = 3;
  ScrDyn *capsule = scr_dyn_new_typed_ref(rec, live_record_retain, live_record_release,
      "record:t", 8, live_record_materialize, NULL);
  scr_dyn_typed_ref_bind_record(capsule, &ops);
  live_record_materializations = 0;

  ScrDyn *got = scr_dyn_typed_ref_key_get(capsule, x);
  check(got && got->kind == SCR_DYN_NUM && got->v.num == 3, "live record field");
  scr_dyn_release(got);
  check(!scr_dyn_typed_ref_own_get(capsule, label) && !scr_dyn_typed_ref_own_get(capsule, missing),
      "an absent optional field and an unknown name are not own members");
  got = scr_dyn_typed_ref_key_get(capsule, label);
  check(got && got->kind == SCR_DYN_UNDEF, "absent optional field reads undefined without the view");
  scr_dyn_release(got);
  got = scr_dyn_typed_ref_key_get(capsule, missing);
  check(got && got->kind == SCR_DYN_UNDEF, "unknown name reads undefined without the view");
  scr_dyn_release(got);
  ScrStr *inherited = S("toString");
  check(!scr_dyn_typed_ref_key_get(capsule, inherited), "a name Object.prototype answers needs the view");
  scr_str_release(inherited);
  check(!scr_dyn_ref_is_error(capsule), "live record is not an error");
  check(scr_dyn_has_key(capsule, x) && scr_dyn_has_own(capsule, x), "live record own presence");
  check(!scr_dyn_has_own(capsule, label) && !scr_dyn_has_own(capsule, missing),
      "live record own absence");
  check(scr_dyn_ref_typeof_is(capsule, "object") && !scr_dyn_ref_is_array(capsule),
      "live record is a plain object");
  const char *const only_x[] = { "x" };
  ScrDyn *keys = scr_dyn_for_in_keys(capsule);
  check(dyn_keys_are(keys, only_x, 1), "for-in skips the absent field");
  scr_dyn_release(keys);
  rec->label = S("p");
  const char *const both[] = { "x", "label" };
  keys = scr_dyn_obj_keys(capsule);
  check(dyn_keys_are(keys, both, 2), "keys follow the live record");
  scr_dyn_release(keys);
  ScrDyn *entries = scr_dyn_obj_entries(capsule);
  check(entries && entries->v.arr.len == 2 &&
      entries->v.arr.items[1]->v.arr.items[1]->kind == SCR_DYN_STR &&
      str_is(entries->v.arr.items[1]->v.arr.items[1]->v.str, "p"), "entries read live fields");
  scr_dyn_release(entries);
  ScrDyn *copy = scr_dyn_new_obj();
  ScrDyn *copied = scr_dyn_copy_data_properties(copy, capsule);
  check(copied == copy && copy->v.obj.len == 2, "spread copies present fields");
  scr_dyn_release(copied);
  scr_dyn_release(copy);
  ScrDyn *excluded = scr_dyn_new_arr();
  scr_dyn_arr_push(excluded, scr_dyn_new_str(x));
  ScrDyn *rest = scr_dyn_object_rest(capsule, excluded);
  check(rest && rest->v.obj.len == 1 && scr_dyn_obj_get(rest, "label", 5), "rest skips excluded fields");
  scr_dyn_release(rest);
  scr_dyn_release(excluded);
  check(live_record_materializations == 0, "live record reads never materialize");

  ScrDyn *value = scr_dyn_new_num(1);
  scr_dyn_key_set(capsule, extra, value);
  scr_dyn_release(value);
  check(live_record_materializations == 1, "an added key creates the view");
  const char *const with_extra[] = { "x", "label", "extra" };
  keys = scr_dyn_for_in_keys(capsule);
  check(dyn_keys_are(keys, with_extra, 3), "the view keeps the added key");
  scr_dyn_release(keys);
  got = scr_dyn_typed_ref_key_get(capsule, x);
  check(!got, "a viewed record reads through the view");
  check(scr_dyn_has_own(capsule, extra), "presence reads the view");
  /* A union's checked match reads a capsule's discriminant once for all of
   * the union's literals, as each literal test reads it. */
  ScrStr *p = S("p"), *q = S("q"), *r = S("r");
  ScrStr *const literals[] = { q, p };
  ScrStr *const others[] = { q, r };
  check(scr_dyn_field_eq_num(capsule, extra, 1) && scr_dyn_field_eq_str(capsule, label, p) &&
      !scr_dyn_field_eq_str(capsule, label, q), "literal tests read the capsule");
  check(scr_dyn_discriminant_case(capsule, label, literals, 2) == 1,
      "a capsule's discriminant selects its case");
  check(scr_dyn_discriminant_case(capsule, label, others, 2) == -1,
      "a string among no literal matches none");
  check(scr_dyn_discriminant_case(capsule, x, literals, 2) == -1,
      "a discriminant that is not a string matches no literal");
  check(scr_dyn_discriminant_case(capsule, missing, literals, 2) == -1,
      "a member the capsule lacks matches no literal");
  /* A capsule that is not a record (a class instance: its member can be a
   * getter) is left to the literal tests and is not read here. */
  ScrDyn *instance = scr_dyn_new_typed_ref(rec, live_record_retain, live_record_release,
      "object:t", 8, live_record_materialize, NULL);
  size_t materialized = live_record_materializations;
  check(scr_dyn_discriminant_case(instance, label, literals, 2) == -2 &&
      live_record_materializations == materialized,
      "a capsule that is not a record is left to the literal tests, unread");
  scr_dyn_release(instance);
  scr_str_release(p); scr_str_release(q); scr_str_release(r);
  check(!scr_exc_pending(), "live record queries raise nothing");

  scr_str_release(x); scr_str_release(label); scr_str_release(extra); scr_str_release(missing);
  scr_dyn_release(capsule);
  live_record_release(rec);
}

/* Parse `text`, expect success, return the checked-dynamic tree (+1). */
static ScrDyn *parse_ok(const char *text, const char *name) {
  ScrStr *t = S(text);
  ScrDyn *d = scr_json_parse(t);
  scr_str_release(t);
  check(d != NULL && !scr_exc_pending(), name);
  if (scr_exc_pending()) scr_exc_clear();
  return d;
}

/* Parse `text`, expect a throw; the message prints to stderr (asserted by
 * json.test.ts) which also clears the cell. */
static void parse_fail(const char *text, const char *name) {
  ScrStr *t = S(text);
  ScrDyn *d = scr_json_parse(t);
  scr_str_release(t);
  check(d == NULL && scr_exc_pending(), name);
  if (d) scr_dyn_release(d);
  if (scr_exc_pending()) scr_exc_print_uncaught();
}

static bool dyn_str_is(const ScrDyn *d, const char *want) {
  return d && d->kind == SCR_DYN_STR && str_is(d->v.str, want);
}

/* Low-level callback contracts that typed source does not expose: cyclic
 * dyn graphs, receiver lifetime during mutation, and runtime refusal paths.
 * Every temporary remains under the existing ASan and RC audit harness. */
static size_t callback_calls;
static int callback_mode;
static ScrDyn *callback_shared;

static ScrDyn *json_test_callback(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  callback_calls++;
  check(argc == 2, "JSON callback receives key and value");
  check(args[0]->kind == SCR_DYN_STR, "JSON callback key is a string");
  ScrDyn *holder = scr_dyn_this_get();
  check(holder->kind == SCR_DYN_OBJ || holder->kind == SCR_DYN_ARR || holder->kind == SCR_DYN_BYTES, "JSON callback holder bound");
  const ScrStr *key = args[0]->v.str;
  ScrDyn *value = args[1];
  if (callback_mode == 7 && (str_is(key, "0") || str_is(key, "1"))) {
    check(holder == callback_shared, "returned bytes remain the holder for indexed callbacks");
  }
  if (callback_mode == 1 && key->len) {
    scr_dyn_release(holder);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (callback_mode == 2 && str_is(key, "a")) {
    /* Reallocating the holder's entries must not invalidate traversal. */
    for (size_t i = 0; i < 80; i++) {
      char name[32];
      int length = snprintf(name, sizeof name, "new%zu", i);
      scr_dyn_obj_set(holder, name, (size_t)length, scr_dyn_new_num((double)i));
    }
    scr_dyn_obj_set(holder, "b", 1, scr_dyn_new_num(9));
  }
  if (callback_mode == 3 && key->len) {
    scr_throw_error_msg(SCR_ERR_TYPE, "callback", 8);
    scr_dyn_release(holder);
    return NULL;
  }
  if (callback_mode == 4 && str_is(key, "a")) {
    /* Release the original parent edge while its value is borrowed by the
     * callback. The walker must still own that original value. */
    scr_dyn_obj_set(holder, "a", 1, scr_dyn_new_null());
    check(value->kind == SCR_DYN_OBJ, "replaced child survives callback");
  }
  if (callback_mode == 5) {
    ScrDyn *replacement = scr_dyn_new_obj();
    scr_dyn_obj_set(replacement, "child", 5, scr_dyn_new_null());
    scr_dyn_release(holder);
    return replacement;
  }
  if ((callback_mode == 6 && key->len) || (callback_mode == 7 && str_is(key, "replace"))) {
    scr_dyn_release(holder);
    return scr_dyn_retain(callback_shared);
  }
  scr_dyn_release(holder);
  return scr_dyn_retain(value);
}

static ScrDyn *json_test_to_json(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  check(argc == 1, "toJSON receives only the property key");
  check(dyn_str_is(args[0], "nested"), "toJSON receives containing key");
  ScrDyn *holder = scr_dyn_this_get();
  check(holder == callback_shared, "toJSON receiver is the value");
  /* Drop the only owning property reference to this callable while it is
   * executing; the invocation must retain its closure independently. */
  scr_dyn_obj_set(holder, "toJSON", 6, scr_dyn_new_null());
  scr_dyn_release(holder);
  return scr_dyn_new_num(42);
}

static ScrDyn *json_test_func(ScrDynThunk thunk) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 2, "JSON test callback", "json_test");
}

static ScrDyn *json_test_stringify(ScrDyn *value, ScrDyn *callback, const char *gap) {
  ScrStr *indent = S(gap);
  ScrDyn *out = scr_json_stringify_replacer(value, callback, indent);
  scr_str_release(indent);
  return out;
}

static ScrDyn *json_test_parse(const char *text, ScrDyn *callback) {
  ScrStr *input = S(text);
  ScrDyn *out = scr_json_parse_reviver(input, callback);
  scr_str_release(input);
  return out;
}

static void json_callback_tests(void) {
  ScrDyn *callback = json_test_func(json_test_callback);
  callback_mode = 0;
  callback_calls = 0;
  ScrDyn *value = parse_ok("{\"10\":10,\"2\":2,\"a\":[1,true,null]}", "callback input");
  ScrDyn *out = json_test_stringify(value, callback, "  ");
  check(dyn_str_is(out, "{\n  \"2\": 2,\n  \"10\": 10,\n  \"a\": [\n    1,\n    true,\n    null\n  ]\n}"), "replacer pretty output");
  check(callback_calls == 7, "replacer invokes once per property plus root");
  scr_dyn_release(out);
  scr_dyn_release(value);

  callback_mode = 1;
  value = parse_ok("{\"a\":1,\"b\":2}", "omission input");
  out = json_test_stringify(value, callback, "  ");
  check(dyn_str_is(out, "{}"), "all omitted properties have no blank lines");
  scr_dyn_release(out);
  scr_dyn_release(value);
  out = json_test_parse("{\"a\":1,\"b\":2}", callback);
  check(out && out->kind == SCR_DYN_OBJ && out->v.obj.len == 0, "reviver deletes actual object properties");
  scr_dyn_release(out);
  out = json_test_parse("[1]", callback);
  check(!out && scr_exc_pending(), "sparse reviver result refuses instead of returning a dense undefined");
  scr_exc_clear();

  callback_mode = 2;
  callback_calls = 0;
  value = parse_ok("{\"a\":1,\"b\":2}", "mutation input");
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"a\":1,\"b\":9}"), "replacer snapshots keys but reads current values");
  check(callback_calls == 3, "replacer skips keys added during traversal");
  scr_dyn_release(out);
  scr_dyn_release(value);
  callback_calls = 0;
  out = json_test_parse("{\"a\":1,\"b\":2}", callback);
  check(out && scr_dyn_obj_get(out, "b", 1)->v.num == 9, "reviver reads changed sibling");
  check(out && out->v.obj.len == 82, "reviver retains new properties without visiting them");
  check(callback_calls == 3, "reviver key snapshot survives realloc");
  scr_dyn_release(out);

  callback_mode = 4;
  value = parse_ok("{\"a\":{\"x\":1}}", "parent overwrite input");
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"a\":{\"x\":1}}"), "replacer owns value after edge replacement");
  check(scr_dyn_obj_get(value, "a", 1)->kind == SCR_DYN_NULL, "replacer mutation reaches holder");
  scr_dyn_release(out);
  scr_dyn_release(value);
  out = json_test_parse("{\"a\":{\"x\":1}}", callback);
  check(out && scr_dyn_obj_get(out, "a", 1)->kind == SCR_DYN_OBJ, "reviver returned value wins over holder assignment");
  scr_dyn_release(out);

  callback_mode = 0;
  callback_shared = scr_dyn_new_obj();
  scr_dyn_obj_set(callback_shared, "toJSON", 6, json_test_func(json_test_to_json));
  value = scr_dyn_new_obj();
  scr_dyn_obj_set(value, "nested", 6, scr_dyn_retain(callback_shared));
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"nested\":42}"), "toJSON precedes replacer and owns its callable");
  scr_dyn_release(out);
  scr_dyn_release(value);
  scr_dyn_release(callback_shared);
  callback_shared = NULL;

  /* Shared subtrees are not cycles. A true back-edge throws only after
   * the replacer gets its chance to replace that edge. Break it manually
   * after the test: dyn graphs do not use the typed cycle collector. */
  value = scr_dyn_new_obj();
  ScrDyn *shared = parse_ok("{\"n\":1}", "shared subtree");
  scr_dyn_obj_set(value, "a", 1, scr_dyn_retain(shared));
  scr_dyn_obj_set(value, "b", 1, scr_dyn_retain(shared));
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"a\":{\"n\":1},\"b\":{\"n\":1}}"), "DAG is not circular");
  scr_dyn_release(out);
  scr_dyn_release(shared);
  scr_dyn_release(value);
  value = scr_dyn_new_obj();
  scr_dyn_obj_set(value, "self", 4, scr_dyn_retain(value));
  callback_calls = 0;
  out = json_test_stringify(value, callback, "");
  check(!out && scr_exc_pending(), "cyclic replacer output throws");
  check(callback_calls == 2, "replacer observes cyclic edge before cycle error");
  scr_exc_clear();
  callback_mode = 1;
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{}"), "replacer may remove a cycle");
  scr_dyn_release(out);
  scr_dyn_obj_set(value, "self", 4, scr_dyn_new_null());
  scr_dyn_release(value);

  callback_mode = 5;
  value = scr_dyn_new_null();
  out = json_test_stringify(value, callback, "");
  check(!out && scr_exc_pending(), "ever-growing replacements hit a catchable depth limit");
  scr_exc_clear();
  scr_dyn_release(value);

  callback_mode = 6;
  callback_shared = scr_dyn_new_num(INFINITY);
  out = json_test_parse("{\"n\":0}", callback);
  check(out && scr_dyn_obj_get(out, "n", 1) == callback_shared, "reviver retains returned shared value");
  scr_dyn_release(out);
  scr_dyn_release(callback_shared);
  callback_shared = NULL;

  /* Branded buffers can enter the dyn tree from native stream callbacks.
   * Their pre-replacer toJSON differs from a buffer returned BY a replacer. */
  const uint8_t bytes[] = { 5, 6 };
  ScrBytes *storage = scr_bytes_from_data(bytes, sizeof bytes);
  callback_shared = scr_dyn_new_buffer(storage);
  scr_bytes_release(storage);
  callback_mode = 0;
  value = scr_dyn_new_obj();
  scr_dyn_obj_set(value, "buffer", 6, scr_dyn_retain(callback_shared));
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"buffer\":{\"type\":\"Buffer\",\"data\":[5,6]}}"), "branded buffer toJSON precedes callback");
  scr_dyn_release(out);
  scr_dyn_release(value);
  callback_mode = 7;
  value = parse_ok("{\"replace\":0}", "buffer replacement input");
  out = json_test_stringify(value, callback, "");
  check(dyn_str_is(out, "{\"replace\":{\"0\":5,\"1\":6}}"), "returned buffer does not rerun toJSON");
  scr_dyn_release(out);
  scr_dyn_release(value);
  scr_dyn_release(callback_shared);
  callback_shared = NULL;

  for (size_t i = 0; i < 100; i++) {
    callback_mode = 3;
    out = json_test_parse("{\"a\":[1,2],\"b\":3}", callback);
    check(!out && scr_exc_pending(), "reviver exception abandons all walk frames");
    scr_exc_clear();
    value = parse_ok("{\"a\":[1,2],\"b\":3}", "throw input");
    out = json_test_stringify(value, callback, "  ");
    check(!out && scr_exc_pending(), "replacer exception abandons output and walk frames");
    scr_exc_clear();
    scr_dyn_release(value);
    ScrDyn *receiver = scr_dyn_this_get();
    check(receiver->kind == SCR_DYN_UNDEF, "receiver stack restored after exception");
    scr_dyn_release(receiver);
  }
  callback_mode = 0;
  callback_calls = 0;
  out = json_test_parse("{\"a\":1,}", callback);
  check(!out && scr_exc_pending() && callback_calls == 0, "parse error never runs reviver");
  scr_exc_clear();
  out = json_test_parse("17", callback);
  check(out && out->kind == SCR_DYN_NUM && out->v.num == 17, "callback recovery after parse error");
  scr_dyn_release(out);
  scr_dyn_release(callback);
}

/* scr_record_reflects_static: a native record answers reflection from its
 * declared fields alone until it keeps a source, is a copy linked to a
 * wider source, or a live capsule of it holds something of its own. The
 * fact follows the tables: it is true again once the capsule is gone, and
 * a record's entries leave with the record (the dispose hook). */
static LiveRecord *reflecting_record(double x) {
  LiveRecord *rec = calloc(1, sizeof *rec);
  rec->rc = 1;
  rec->x = x;
  return rec;
}
static void reflecting_record_free(LiveRecord *rec) {
  if (scr_weak_dispose_hook) scr_weak_dispose_hook(rec);
  live_record_release(rec);
}
/* A stand-in symbol: the dyn runtime keys a symbol by its address and asks
 * the symbol unit, which this test does not link, only for its text. */
static char reflecting_mark;
static void reflecting_mark_release(ScrSym *symbol) { (void)symbol; }
static ScrStr *reflecting_mark_text(ScrSym *symbol) {
  (void)symbol;
  return scr_str_new("mark", 4);
}
static void record_reflects_static_tests(void) {
  LiveRecord *plain = reflecting_record(1);
  check(scr_record_reflects_static(plain, true), "a record no table holds reflects statically");

  /* A live capsule with nothing of its own leaves the answer alone. */
  ScrDyn *capsule = scr_dyn_new_typed_ref(plain, live_record_retain, live_record_release,
      "record:t", 8, live_record_materialize, NULL);
  check(scr_record_reflects_static(plain, true), "a plain live capsule changes nothing");
  /* A prototype given through the capsule lives in the capsule's view. */
  ScrDyn *proto = scr_dyn_new_obj();
  ScrDyn *same = scr_dyn_set_prototype(capsule, proto);
  check(same == capsule && !scr_exc_pending(), "a capsule takes a prototype");
  check(!scr_record_reflects_static(plain, true), "a live capsule with a prototype answers for its record");
  LiveRecord *other = reflecting_record(2);
  check(scr_record_reflects_static(other, true), "another record is not that capsule's");
  scr_dyn_release(same);
  scr_dyn_release(proto);
  scr_dyn_release(capsule);
  check(scr_record_reflects_static(plain, true), "the prototype goes with the capsule");

  /* A member named by a symbol and written through a capsule lives in that
   * capsule's view: no declared field holds it, and Reflect.ownKeys lists
   * it after the fields. */
  ScrDyn *holder = scr_dyn_new_typed_ref(plain, live_record_retain, live_record_release,
      "record:t", 8, live_record_materialize, NULL);
  ScrDyn *mark = scr_dyn_symbol_ref((ScrSym *)&reflecting_mark, reflecting_mark_release,
      reflecting_mark_text, reflecting_mark_text);
  ScrDyn *marked = scr_dyn_new_num(1);
  check(scr_record_reflects_static(plain, true), "a second plain capsule changes nothing");
  scr_dyn_symbol_key_set(holder, mark, marked);
  check(!scr_exc_pending(), "a capsule takes a symbol-keyed member");
  check(!scr_record_reflects_static(plain, true),
      "a live capsule with a symbol-keyed member answers for its record");
  check(scr_record_reflects_static(other, true), "a symbol-keyed member is one record's");
  scr_dyn_release(marked);
  scr_dyn_release(mark);
  scr_dyn_release(holder);
  check(scr_record_reflects_static(plain, true), "the symbol-keyed member goes with the capsule");

  /* A kept source: the object the record was converted from had a key the
   * record's type does not declare. */
  ScrDyn *source = scr_dyn_new_obj();
  scr_dyn_obj_set(source, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(source, "extra", 5, scr_dyn_new_num(2));
  const char *const names[] = { "x" };
  const size_t lens[] = { 1 };
  scr_record_source_note(plain, source, names, lens, 1);
  check(scr_record_source_has(plain) && !scr_record_reflects_static(plain, true),
      "a record that kept a source does not reflect statically");
  check(scr_record_reflects_static(other, true), "a kept source is one record's");
  /* A source with the declared keys only is not kept. */
  ScrDyn *exact = scr_dyn_new_obj();
  scr_dyn_obj_set(exact, "x", 1, scr_dyn_new_num(1));
  scr_record_source_note(other, exact, names, lens, 1);
  check(!scr_record_source_has(other) && scr_record_reflects_static(other, true),
      "a source with the declared keys alone is not kept");
  scr_dyn_release(exact);
  scr_dyn_release(source);

  /* A copy linked to the wider record it was narrowed from. */
  LiveRecord *wide = reflecting_record(3);
  scr_record_link(other, wide, live_record_release, 7);
  check(scr_record_link_pair(other) == 7 && !scr_record_reflects_static(other, true),
      "a linked copy does not reflect statically");
  check(scr_record_reflects_static(other, false),
      "the link is not looked for where the program's types rule it out");
  LiveRecord *fresh = reflecting_record(4);
  check(scr_record_reflects_static(fresh, true), "the tables in use answer for their records only");

  reflecting_record_free(fresh);
  reflecting_record_free(other);
  reflecting_record_free(plain);
}

static void test_class_values(void) {
  ScrStr *name = S("Stored");
  ScrClassObj template = { .rc = SIZE_MAX, .name = name, .length = 2 };
  ScrClassObj *first = scr_classobj_new(&template, 1);
  first->caps[0] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(first->caps[0], 42);
  ScrClassObj *second = scr_classobj_new(&template, 0);
  ScrDyn *a = scr_dyn_new_class(first, "classval:Stored");
  ScrDyn *again = scr_dyn_new_class(first, "classval:Stored");
  ScrDyn *b = scr_dyn_new_class(second, "classval:Stored");
  scr_classobj_release(first);
  scr_classobj_release(second);
  check(scr_dyn_strict_eq(a, again) && !scr_dyn_strict_eq(a, b), "boxed class identity belongs to evaluation");
  ScrClassObj *restored = scr_dyn_class_check(a, "classval:Stored", NULL);
  check(restored && scr_box_get_f64(restored->caps[0]) == 42, "boxed class retains captured environment");
  scr_classobj_release(restored);
  check(!scr_dyn_class_check(a, "classval:Other", NULL) && scr_exc_pending(), "class casts check native constructor type");
  scr_exc_clear();
  ScrDyn *arity = scr_dyn_fn_get(a, "length", 6);
  check(arity && arity->kind == SCR_DYN_NUM && arity->v.num == 2, "boxed constructor length");
  scr_dyn_release(arity);
  check(!scr_dyn_call(a, NULL, 0, "Stored") && scr_exc_pending(), "class call requires new");
  scr_exc_clear();
  check(!scr_dyn_obj_keys(a) && scr_exc_pending(), "class reflection refuses an incomplete property view");
  scr_exc_clear();
  scr_dyn_release(a);
  scr_dyn_release(again);
  scr_dyn_release(b);
  scr_str_release(name);
}

/* The class-view copy (scr_dyn_copy_property_descriptors) gives each
 * property of the bag the attributes, value or accessors, and own-key
 * position that defining it from its own descriptor would. */
static ScrDyn *define_from(ScrDyn *target, const char *key, ScrDyn *value, bool writable,
                           bool enumerable, bool configurable) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, value);
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(writable));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(configurable));
  ScrStr *name = S(key);
  ScrDyn *k = scr_dyn_new_str(name);
  ScrDyn *result = scr_dyn_define_property(target, k, descriptor);
  scr_dyn_release(k);
  scr_str_release(name);
  scr_dyn_release(descriptor);
  return result;
}

static const ScrDynEntry *entry_of(const ScrDyn *obj, const char *key) {
  const ScrDynEntry *entries = scr_dyn_obj_dict_entries(obj);
  for (size_t i = 0; i < obj->v.obj.len; i++)
    if (entries[i].key_len == strlen(key) && memcmp(entries[i].key, key, strlen(key)) == 0)
      return &entries[i];
  return NULL;
}

static void test_copy_property_descriptors(void) {
  ScrDyn *bag = scr_dyn_new_obj();
  ScrDyn *getter = scr_dyn_new_obj();
  scr_dyn_release(define_from(bag, "label", scr_dyn_new_num(1), true, true, true));
  scr_dyn_release(define_from(bag, "hidden", scr_dyn_new_num(2), false, false, true));
  scr_dyn_obj_set(bag, "7", 1, scr_dyn_new_num(7));
  scr_dyn_obj_set(bag, "3", 1, scr_dyn_new_num(3));
  /* An accessor entry (the getter object stands in for its function). */
  scr_dyn_obj_set(bag, "computed", 8, scr_dyn_retain(scr_dyn_undefined()));
  ScrDynEntry *accessor = (ScrDynEntry *)entry_of(bag, "computed");
  accessor->accessor = true;
  accessor->getter = scr_dyn_retain(getter);
  accessor->writable = false;
  accessor->enumerable = false;
  accessor->configurable = false;

  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_copy_property_descriptors(view, bag));
  check(!scr_exc_pending() && view->v.obj.len == 5, "copy keeps every bag property");
  ScrDyn *keys = scr_dyn_obj_own_keys(view);
  const char *order[] = {"3", "7", "label", "hidden", "computed"};
  bool ordered = keys->v.arr.len == 5;
  for (size_t i = 0; ordered && i < 5; i++) ordered = str_is(keys->v.arr.items[i]->v.str, order[i]);
  check(ordered, "copy keeps the bag's own-key order");
  scr_dyn_release(keys);
  const ScrDynEntry *hidden = entry_of(view, "hidden");
  check(hidden && !hidden->accessor && hidden->value->v.num == 2 && !hidden->writable &&
            !hidden->enumerable && hidden->configurable,
        "copy keeps data attributes");
  const ScrDynEntry *copied = entry_of(view, "computed");
  check(copied && copied->accessor && copied->getter == getter && !copied->setter &&
            !copied->writable && !copied->enumerable && !copied->configurable &&
            copied->value->kind == SCR_DYN_UNDEF,
        "copy keeps an accessor without calling it");

  /* A property the target already has is redefined like defineProperty. */
  ScrDyn *existing = scr_dyn_new_obj();
  scr_dyn_obj_set(existing, "label", 5, scr_dyn_new_num(9));
  scr_dyn_release(scr_dyn_copy_property_descriptors(existing, bag));
  const ScrDynEntry *label = entry_of(existing, "label");
  check(!scr_exc_pending() && existing->v.obj.len == 5 && scr_dyn_obj_dict_entries(existing)[0].key_len == 5 &&
            label->value->v.num == 1,
        "copy redefines an existing property in place");

  /* A target that takes no new properties throws as defineProperty does. */
  ScrDyn *closed = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_prevent_extensions(closed));
  ScrDyn *refused = scr_dyn_copy_property_descriptors(closed, bag);
  check(!refused && scr_exc_pending() && closed->v.obj.len == 0, "copy onto a non-extensible object throws");
  scr_exc_clear();

  scr_dyn_release(closed);
  scr_dyn_release(existing);
  scr_dyn_release(view);
  scr_dyn_release(bag);
  scr_dyn_release(getter);
}

/* The class commit's bag copy (scr_dyn_copy_property_descriptors_except)
 * leaves the excluded names out exactly as copying everything and then
 * deleting each of them in sloppy mode would: configurable properties go,
 * non-configurable ones stay, and the rest keep their attributes and own-key
 * order. */
static void test_copy_property_descriptors_except(void) {
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "id", 2, scr_dyn_new_num(1));
  scr_dyn_release(define_from(view, "hidden", scr_dyn_new_num(2), false, false, true));
  scr_dyn_obj_set(view, "label", 5, scr_dyn_new_num(3));
  scr_dyn_release(define_from(view, "fixed", scr_dyn_new_num(4), true, true, false));
  scr_dyn_obj_set(view, "5", 1, scr_dyn_new_num(5));
  scr_dyn_obj_set(view, "tag", 3, scr_dyn_new_num(6));
  ScrStr *names[] = {S("id"), S("label"), S("fixed"), S("5"), S("absent")};
  size_t count = sizeof names / sizeof *names;

  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_copy_property_descriptors(expected, view));
  for (size_t i = 0; i < count; i++) scr_dyn_key_delete(expected, names[i], false);
  ScrDyn *bag = scr_dyn_new_obj();
  ScrDyn *result = scr_dyn_copy_property_descriptors_except(bag, view, names, count);
  check(result == bag && !scr_exc_pending(), "except copy answers its target");
  scr_dyn_release(result);

  ScrDyn *want = scr_dyn_obj_own_keys(expected);
  ScrDyn *got = scr_dyn_obj_own_keys(bag);
  bool same = want->v.arr.len == got->v.arr.len && got->v.arr.len == 3;
  for (size_t i = 0; same && i < got->v.arr.len; i++)
    same = scr_str_eq(want->v.arr.items[i]->v.str, got->v.arr.items[i]->v.str);
  check(same, "except copy keeps what copy and delete keep, in order");
  const char *order[] = {"hidden", "fixed", "tag"};
  bool ordered = got->v.arr.len == 3;
  for (size_t i = 0; ordered && i < 3; i++) ordered = str_is(got->v.arr.items[i]->v.str, order[i]);
  check(ordered, "except copy drops configurable names and keeps a non-configurable one");
  const ScrDynEntry *hidden = entry_of(bag, "hidden");
  check(hidden && hidden->value->v.num == 2 && !hidden->writable && !hidden->enumerable &&
            hidden->configurable,
        "except copy keeps data attributes");
  const ScrDynEntry *fixed = entry_of(bag, "fixed");
  check(fixed && fixed->value->v.num == 4 && !fixed->configurable,
        "except copy keeps a non-configurable excluded name");

  /* With nothing excluded it is the plain copy. */
  ScrDyn *all = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_copy_property_descriptors_except(all, view, names, 0));
  check(!scr_exc_pending() && all->v.obj.len == view->v.obj.len, "except copy with no names copies all");

  scr_dyn_release(all);
  scr_dyn_release(want);
  scr_dyn_release(got);
  scr_dyn_release(bag);
  scr_dyn_release(expected);
  for (size_t i = 0; i < count; i++) scr_str_release(names[i]);
  scr_dyn_release(view);
}

/* The integrity-word commit's bag copy
 * (scr_dyn_copy_property_descriptors_except_fields) leaves the excluded
 * names out exactly as copying everything and then removing each of them
 * with scr_dyn_obj_delete_field would: non-configurable properties go too,
 * and the rest keep their attributes and own-key order. */
static void test_copy_property_descriptors_except_fields(void) {
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "id", 2, scr_dyn_new_num(1));
  scr_dyn_release(define_from(view, "hidden", scr_dyn_new_num(2), false, false, true));
  scr_dyn_release(define_from(view, "label", scr_dyn_new_num(3), false, true, false));
  scr_dyn_release(define_from(view, "fixed", scr_dyn_new_num(4), true, true, false));
  scr_dyn_obj_set(view, "5", 1, scr_dyn_new_num(5));
  scr_dyn_obj_set(view, "tag", 3, scr_dyn_new_num(6));
  ScrStr *names[] = {S("id"), S("label"), S("fixed"), S("5"), S("absent")};
  size_t count = sizeof names / sizeof *names;

  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_copy_property_descriptors(expected, view));
  for (size_t i = 0; i < count; i++) scr_dyn_obj_delete_field(expected, names[i]);
  ScrDyn *bag = scr_dyn_new_obj();
  ScrDyn *result = scr_dyn_copy_property_descriptors_except_fields(bag, view, names, count);
  check(result == bag && !scr_exc_pending(), "except-fields copy answers its target");
  scr_dyn_release(result);

  ScrDyn *want = scr_dyn_obj_own_keys(expected);
  ScrDyn *got = scr_dyn_obj_own_keys(bag);
  bool same = want->v.arr.len == got->v.arr.len && got->v.arr.len == 2;
  for (size_t i = 0; same && i < got->v.arr.len; i++)
    same = scr_str_eq(want->v.arr.items[i]->v.str, got->v.arr.items[i]->v.str);
  check(same, "except-fields copy keeps what copy and field delete keep, in order");
  const char *order[] = {"hidden", "tag"};
  bool ordered = got->v.arr.len == 2;
  for (size_t i = 0; ordered && i < 2; i++) ordered = str_is(got->v.arr.items[i]->v.str, order[i]);
  check(ordered, "except-fields copy drops excluded names, non-configurable ones included");
  const ScrDynEntry *hidden = entry_of(bag, "hidden");
  check(hidden && hidden->value->v.num == 2 && !hidden->writable && !hidden->enumerable &&
            hidden->configurable,
        "except-fields copy keeps data attributes");

  scr_dyn_release(want);
  scr_dyn_release(got);
  scr_dyn_release(bag);
  scr_dyn_release(expected);
  for (size_t i = 0; i < count; i++) scr_str_release(names[i]);
  scr_dyn_release(view);
}

/* The edges both class-commit bag copies share: accessors are copied or
 * dropped without being called, a symbol whose text is an excluded name
 * stays, a target that is not empty copies everything and then deletes,
 * a failed copy answers NULL with the exception pending, and a target or
 * source that is not a plain object throws. */
static int bag_getter_calls;
static ScrDyn *bag_getter_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  bag_getter_calls++;
  return scr_dyn_new_num(0);
}

static bool has_key(const ScrDyn *obj, const char *key) { return entry_of(obj, key) != NULL; }

static void test_copy_property_descriptors_except_edges(void) {
  typedef ScrDyn *(*Copy)(ScrDyn *, const ScrDyn *, ScrStr *const *, size_t);
  const Copy copies[2] = {scr_dyn_copy_property_descriptors_except,
                          scr_dyn_copy_property_descriptors_except_fields};
  const char *labels[2] = {"except copy", "except-fields copy"};
  ScrStr *names[] = {S("dropped"), S("fixed"), S("mark")};
  size_t count = sizeof names / sizeof *names;

  ScrDyn *view = scr_dyn_new_obj();
  ScrDyn *kept_getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), bag_getter_call, 0, "native:test", "kept");
  ScrDyn *dropped_getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), bag_getter_call, 0, "native:test", "dropped");
  scr_dyn_obj_set_accessor(view, "kept", 4, scr_dyn_retain(kept_getter), NULL);
  scr_dyn_obj_set_accessor(view, "dropped", 7, scr_dyn_retain(dropped_getter), NULL);
  scr_dyn_release(define_from(view, "fixed", scr_dyn_new_num(4), true, true, false));
  scr_dyn_obj_set(view, "tag", 3, scr_dyn_new_num(6));
  /* A symbol whose text is "mark", one of the excluded string names. */
  ScrDyn *mark = scr_dyn_symbol_ref((ScrSym *)&reflecting_mark, reflecting_mark_release,
                                    reflecting_mark_text, reflecting_mark_text);
  ScrDyn *marked = scr_dyn_new_num(7);
  scr_dyn_symbol_key_set(view, mark, marked);
  scr_dyn_release(marked);
  check(!scr_exc_pending(), "the bag view takes accessors and a symbol-keyed member");

  for (int c = 0; c < 2; c++) {
    char what[96];
    bag_getter_calls = 0;
    ScrDyn *bag = scr_dyn_new_obj();
    ScrDyn *result = copies[c](bag, view, names, count);
    check(result == bag && !scr_exc_pending(), labels[c]);
    scr_dyn_release(result);
    snprintf(what, sizeof what, "%s copies and drops accessors without calling them", labels[c]);
    const ScrDynEntry *kept = entry_of(bag, "kept");
    check(bag_getter_calls == 0 && kept && kept->accessor && kept->getter == kept_getter &&
              !has_key(bag, "dropped"),
          what);
    snprintf(what, sizeof what, "%s keeps a symbol whose text is an excluded name", labels[c]);
    ScrDyn *symbols = scr_dyn_get_own_property_symbols(bag);
    check(symbols && symbols->v.arr.len == 1, what);
    scr_dyn_release(symbols);
    snprintf(what, sizeof what, "%s keeps the other names", labels[c]);
    check(has_key(bag, "tag") && has_key(bag, "fixed") == (c == 0), what);
    scr_dyn_release(bag);

    /* A target that already holds a property copies everything, then
     * deletes: the sloppy delete keeps the non-configurable field and the
     * field delete removes it. */
    bag_getter_calls = 0;
    ScrDyn *filled = scr_dyn_new_obj();
    scr_dyn_obj_set(filled, "prior", 5, scr_dyn_new_num(1));
    result = copies[c](filled, view, names, count);
    check(result == filled && !scr_exc_pending(), labels[c]);
    scr_dyn_release(result);
    snprintf(what, sizeof what, "%s onto a non-empty target matches copy then delete", labels[c]);
    check(bag_getter_calls == 0 && has_key(filled, "prior") && has_key(filled, "kept") &&
              has_key(filled, "tag") && !has_key(filled, "dropped") &&
              has_key(filled, "fixed") == (c == 0),
          what);
    scr_dyn_release(filled);

    /* A target that takes no new properties fails in the copy. */
    ScrDyn *closed = scr_dyn_new_obj();
    scr_dyn_release(scr_dyn_prevent_extensions(closed));
    result = copies[c](closed, view, names, count);
    snprintf(what, sizeof what, "%s onto a non-extensible target answers NULL and throws", labels[c]);
    check(!result && scr_exc_pending() && closed->v.obj.len == 0, what);
    scr_exc_clear();
    scr_dyn_release(closed);

    /* No names, or no table, copies everything. */
    ScrDyn *all = scr_dyn_new_obj();
    result = copies[c](all, view, names, 0);
    check(result == all && !scr_exc_pending(), labels[c]);
    scr_dyn_release(result);
    snprintf(what, sizeof what, "%s with no names copies all", labels[c]);
    check(all->v.obj.len == view->v.obj.len, what);
    scr_dyn_release(all);
    ScrDyn *untabled = scr_dyn_new_obj();
    result = copies[c](untabled, view, NULL, count);
    check(result == untabled && !scr_exc_pending(), labels[c]);
    scr_dyn_release(result);
    snprintf(what, sizeof what, "%s with no name table copies all", labels[c]);
    check(untabled->v.obj.len == view->v.obj.len, what);
    scr_dyn_release(untabled);

    /* A nullish source copies nothing. */
    ScrDyn *empty = scr_dyn_new_obj();
    result = copies[c](empty, NULL, names, count);
    snprintf(what, sizeof what, "%s of no source copies nothing", labels[c]);
    check(result == empty && !scr_exc_pending() && empty->v.obj.len == 0, what);
    scr_dyn_release(result);
    scr_dyn_release(empty);

    /* A source that is neither a plain object nor nullish is refused
     * before any copy (the plain copy would read it as an object). */
    ScrDyn *items = scr_dyn_new_arr();
    scr_dyn_arr_push(items, scr_dyn_new_num(1));
    ScrDyn *from_array = scr_dyn_new_obj();
    result = copies[c](from_array, items, names, count);
    snprintf(what, sizeof what, "%s refuses a source that is not a plain object", labels[c]);
    check(!result && scr_exc_pending() && from_array->v.obj.len == 0, what);
    scr_exc_clear();
    scr_dyn_release(from_array);
    scr_dyn_release(items);

    /* A target that is not a plain object is refused. */
    ScrDyn *array = scr_dyn_new_arr();
    result = copies[c](array, view, names, count);
    snprintf(what, sizeof what, "%s refuses a target that is not a plain object", labels[c]);
    check(!result && scr_exc_pending(), what);
    scr_exc_clear();
    scr_dyn_release(array);
  }

  scr_dyn_release(mark);
  scr_dyn_release(kept_getter);
  scr_dyn_release(dropped_getter);
  for (size_t i = 0; i < count; i++) scr_str_release(names[i]);
  scr_dyn_release(view);
}

/* A class instance's checked view installs the class's accessor-backed
 * members as getters that run on the instance (scr_dyn_class_view_accessors):
 * a read answers the getter's value, while own-property queries answer as
 * they do for the instance, where such a member is a prototype accessor. */
static void *class_view_seen;
static void *class_view_retain(void *value) { return scr_dyn_retain(value); }
static void class_view_release(void *value) { scr_dyn_release(value); }
static ScrDyn *class_view_get(void *instance, size_t index) {
  class_view_seen = instance;
  return scr_dyn_new_num(index == 0 ? 10 : 20);
}

static void test_class_view_accessors(void) {
  ScrStr *names[2] = {S("kind"), S("value")};
  ScrDynTypedClassOps ops = {0};
  ops.accessor_count = 2;
  ops.accessor_names = names;
  ops.accessor_get = class_view_get;
  ScrDyn *instance = scr_dyn_new_obj();
  ScrDyn *view = scr_dyn_new_obj();
  ScrStr *tagged = S("tagged");
  scr_dyn_obj_set(view, "label", 5, scr_dyn_new_str(tagged));
  scr_str_release(tagged);
  /* An own field that shadows a getter keeps its value. */
  scr_dyn_obj_set(view, "value", 5, scr_dyn_new_num(7));
  scr_dyn_class_view_accessors(view, &ops, instance, class_view_retain, class_view_release, NULL);
  check(view->v.obj.len == 3, "the view gains one accessor per accessor-backed member");

  ScrDyn *kind = scr_dyn_obj_read(view, "kind", 4);
  check(kind && kind->kind == SCR_DYN_NUM && kind->v.num == 10, "a view read answers the member's getter");
  scr_dyn_release(kind);
  check(class_view_seen == instance, "the getter runs on the instance, not on the view");
  ScrDyn *shadowed = scr_dyn_obj_read(view, "value", 5);
  check(shadowed && shadowed->kind == SCR_DYN_NUM && shadowed->v.num == 7,
        "an own field shadowing a getter keeps its value");
  scr_dyn_release(shadowed);

  check(scr_dyn_obj_get(view, "kind", 4) == NULL, "the member is not an own data property of the view");
  ScrStr *kind_name = S("kind");
  ScrDyn *descriptor = scr_dyn_own_descriptor(view, kind_name);
  check(descriptor && descriptor->kind == SCR_DYN_UNDEF, "the view has no own descriptor for the member");
  scr_dyn_release(descriptor);
  scr_str_release(kind_name);
  ScrDyn *keys = scr_dyn_obj_own_keys(view);
  check(keys->v.arr.len == 2 && str_is(keys->v.arr.items[0]->v.str, "label") &&
            str_is(keys->v.arr.items[1]->v.str, "value"),
        "own-key walks leave the class member out");
  scr_dyn_release(keys);

  /* Installing again finds the entry and changes nothing. */
  scr_dyn_class_view_accessors(view, &ops, instance, class_view_retain, class_view_release, NULL);
  check(view->v.obj.len == 3, "the installer keeps one entry per member");
  kind = scr_dyn_obj_read(view, "kind", 4);
  check(kind && kind->v.num == 10, "the member still answers its getter");
  scr_dyn_release(kind);

  /* The member's entry stands for a prototype accessor, so defining it
   * creates an own property of the view in its place. */
  scr_dyn_release(define_from(view, "kind", scr_dyn_new_num(42), true, true, true));
  ScrDyn *defined = scr_dyn_obj_get(view, "kind", 4);
  check(!scr_exc_pending() && defined && defined->kind == SCR_DYN_NUM && defined->v.num == 42 &&
            !entry_of(view, "kind")->class_view,
        "defining the member makes it an own data property");
  scr_dyn_release(defined);
  ScrStr *defined_name = S("kind");
  ScrDyn *defined_descriptor = scr_dyn_own_descriptor(view, defined_name);
  check(defined_descriptor && defined_descriptor->kind == SCR_DYN_OBJ,
        "the view now has an own descriptor for the member");
  scr_dyn_release(defined_descriptor);
  scr_str_release(defined_name);
  keys = scr_dyn_obj_own_keys(view);
  check(keys->v.arr.len == 3 && str_is(keys->v.arr.items[2]->v.str, "kind"),
        "own-key walks include the defined member");
  scr_dyn_release(keys);
  kind = scr_dyn_obj_read(view, "kind", 4);
  check(kind && kind->v.num == 42, "a read answers the defined value");

  /* Defining again overwrites the own property, whose attributes are now
   * read from the previous definition rather than from the class member. */
  scr_dyn_release(define_from(view, "kind", scr_dyn_new_num(43), true, true, true));
  const ScrDynEntry *redefined = entry_of(view, "kind");
  check(redefined && redefined->value->v.num == 43 && redefined->writable && redefined->enumerable &&
            redefined->configurable,
        "a second definition keeps the attributes of the first");
  scr_dyn_release(kind);

  /* Being no own property, a class member is a new property to a closed
   * view, which refuses it and keeps answering its getter. */
  ScrDyn *closed_view = scr_dyn_new_obj();
  scr_dyn_class_view_accessors(closed_view, &ops, instance, class_view_retain, class_view_release, NULL);
  scr_dyn_release(scr_dyn_prevent_extensions(closed_view));
  scr_dyn_release(define_from(closed_view, "kind", scr_dyn_new_num(1), true, true, true));
  check(scr_exc_pending(), "a non-extensible view refuses a definition of the member");
  scr_exc_clear();
  ScrDyn *kept = scr_dyn_obj_read(closed_view, "kind", 4);
  check(kept && kept->v.num == 10 && !scr_dyn_obj_get(closed_view, "kind", 4),
        "the refused definition leaves the member answering its getter");
  scr_dyn_release(kept);
  scr_dyn_release(closed_view);

  scr_dyn_release(view);
  scr_dyn_release(instance);
  scr_str_release(names[0]);
  scr_str_release(names[1]);
}

static void test_primitive_owners(void) {
  ScrDyn *values[] = {scr_dyn_new_null(), scr_dyn_new_bool(false), scr_dyn_new_bool(true)};
  const char *texts[] = {"null", "false", "true"};
  for (size_t i = 0; i < 3; i++) {
    ScrDyn *parsed = parse_ok(texts[i], "primitive parses");
    check(parsed == values[i] && parsed->rc == SIZE_MAX, "primitive parser shares immortal owner");
    ScrDyn *array = scr_dyn_new_arr();
    scr_dyn_arr_push(array, parsed);
    scr_dyn_arr_push(array, scr_dyn_retain(values[i]));
    /* The cycle tracer must skip immortal children before reading a header. */
    scr_dyn_arr_push(array, scr_dyn_retain(array));
    scr_dyn_release(array);
    scr_collect_cycles();
    check(scr_dyn_retain(values[i]) == values[i], "primitive survives container collection");
    scr_dyn_release(values[i]);
    check(values[i]->rc == SIZE_MAX, "primitive ownership transfers preserve immortality");
    scr_dyn_release(scr_dyn_prevent_extensions(values[i]));
    scr_dyn_release(scr_dyn_seal(values[i]));
    check(!values[i]->non_extensible && !values[i]->prototype && !values[i]->symbol_properties,
          "primitive reflection leaves shared nodes unchanged");
  }
  check(!scr_dyn_strict_eq(values[1], values[2]), "boolean singleton values remain distinct");
}

static ScrDyn *no_view(void *value) {
  (void)value;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* `value instanceof C` for a class of the program walks the value's
 * prototype chain with scr_dyn_class_test_prototype. The question has
 * an answer for every value, so the read ends the walk with null where the
 * runtime models no chain a program class could be on, and never throws. */
static void test_class_test_walk(void) {
  ScrStr *source = S("native identity");
  ScrStr *text = S("text");
  /* A class instance whose view cannot be built, and a generator object. */
  ScrDyn *instance = scr_dyn_new_typed_ref(source, view_retain, view_release, "object:Generic", 14,
                                           scr_dyn_class_view_unavailable, NULL);
  ScrDyn *generator = scr_dyn_new_typed_ref(source, view_retain, view_release, "generator<f64>", 14, no_view, NULL);
  ScrDyn *ended[] = {instance, generator, scr_dyn_new_num(1), scr_dyn_new_str(text), scr_dyn_new_bool(true)};
  for (size_t i = 0; i < sizeof ended / sizeof *ended; i++) {
    ScrDyn *prototype = scr_dyn_class_test_prototype(ended[i]);
    check(prototype && prototype->kind == SCR_DYN_NULL && !scr_exc_pending(),
          "a value without a modeled prototype chain ends a class test's walk");
    if (scr_exc_pending()) scr_exc_clear();
    if (prototype) scr_dyn_release(prototype);
    scr_dyn_release(ended[i]);
  }
  scr_str_release(text);
  scr_str_release(source);

  /* An object keeps its chain: the prototype the program chose, then
   * Object.prototype, then null. */
  ScrDyn *parent = scr_dyn_new_obj();
  ScrDyn *child = scr_dyn_obj_create(parent);
  ScrDyn *first = scr_dyn_class_test_prototype(child);
  check(first == parent && !scr_exc_pending(), "a class test's walk follows an object's own prototype");
  ScrDyn *second = scr_dyn_class_test_prototype(first);
  check(second && second->kind == SCR_DYN_OBJ && second != parent, "the walk reaches Object.prototype");
  ScrDyn *third = scr_dyn_class_test_prototype(second);
  check(third && third->kind == SCR_DYN_NULL && !scr_exc_pending(), "the walk ends after Object.prototype");
  scr_dyn_release(third);
  scr_dyn_release(first);
  scr_dyn_release(second);
  scr_dyn_release(child);
  scr_dyn_release(parent);
}


/* Object.setPrototypeOf on class instances (scr_instance_proto_set): an
 * instance's old prototype can be the last owner of another instance whose
 * prototype was replaced too. Replacing the first instance's prototype then
 * frees the second within the call, and the second's disposal moves the
 * first's entry in the table (backward-shift deletion of a shared probe
 * run). The first instance must keep the new prototype, and nothing may
 * read the old one after it is freed (ASan). The instances are fake: two
 * addresses picked to land in the same bucket of the table's first
 * capacity, so the second one inserted probes past the first. */
typedef struct {
  size_t rc;
  size_t pad;
} FakeInstance;

static void *fake_instance_retain(void *p) {
  ((FakeInstance *)p)->rc++;
  return p;
}

static void fake_instance_release(void *p) {
  FakeInstance *instance = p;
  if (--instance->rc != 0) return;
  scr_weak_dispose(p);
  instance->rc = SIZE_MAX; /* freed */
}

static ScrDyn *fake_instance_view(void *p) {
  (void)p;
  return scr_dyn_new_obj();
}

/* scr_instance_proto_bucket's hash. */
static size_t fake_instance_bucket(const void *p, size_t capacity) {
  uintptr_t h = (uintptr_t)p >> 4;
  h ^= h >> 17;
  h *= (uintptr_t)0x9E3779B97F4A7C15ull;
  return (size_t)(h ^ (h >> 29)) & (capacity - 1);
}

static void instance_prototype_release_tests(void) {
  static FakeInstance arena[256] __attribute__((aligned(16)));
  size_t first = 0, second = 0;
  for (size_t j = 1; j < 256 && second == 0; j++)
    if (fake_instance_bucket(&arena[j], 16) == fake_instance_bucket(&arena[0], 16)) second = j;
  check(second != 0, "two instances share a bucket");
  if (second == 0) return;
  static const char key[] = "object:FakeInstance";
  FakeInstance *b = &arena[first], *a = &arena[second];
  b->rc = 1;
  a->rc = 1;

  ScrDyn *cap_b = scr_dyn_new_typed_ref(b, fake_instance_retain, fake_instance_release, key,
                                        sizeof key - 1, fake_instance_view, NULL);
  ScrDyn *proto_b = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_set_prototype(cap_b, proto_b));
  scr_dyn_release(proto_b);

  ScrDyn *cap_a = scr_dyn_new_typed_ref(a, fake_instance_retain, fake_instance_release, key,
                                        sizeof key - 1, fake_instance_view, NULL);
  ScrDyn *proto_a = scr_dyn_new_obj();
  scr_dyn_obj_set(proto_a, "b", 1, cap_b); /* proto_a owns B's only capsule */
  fake_instance_release(b);                /* and through it, B */
  scr_dyn_release(scr_dyn_set_prototype(cap_a, proto_a));
  scr_dyn_release(proto_a);
  scr_dyn_release(cap_a); /* the table is proto_a's last owner */

  ScrDyn *cap_a2 = scr_dyn_new_typed_ref(a, fake_instance_retain, fake_instance_release, key,
                                         sizeof key - 1, fake_instance_view, NULL);
  ScrDyn *proto_c = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_set_prototype(cap_a2, proto_c));
  check(b->rc == SIZE_MAX, "replacing a prototype frees the instance it owned");
  ScrDyn *got = scr_dyn_get_prototype(cap_a2);
  check(got == proto_c, "the instance keeps its new prototype after its entry moved");
  scr_dyn_release(got);
  scr_dyn_release(proto_c);
  scr_dyn_release(cap_a2);
  fake_instance_release(a);
  check(a->rc == SIZE_MAX, "the instance is freed");
}

/* A runtime option read is a semantic Get: an own or inherited accessor runs
 * its getter with the option object as receiver, exactly once per read,
 * while the borrowed own-member lookup keeps answering the accessor's
 * placeholder without running code (compiler-emitted presence probes call
 * it, and a second getter call there would be observable). */
static int option_getter_calls;
static ScrDyn *option_getter_this;
static ScrDyn *option_getter_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  option_getter_calls++;
  ScrDyn *self = scr_dyn_this_get();
  scr_dyn_release(option_getter_this);
  option_getter_this = self; /* the receiver the runtime pushed */
  ScrStr *text = S("got");
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static void test_object_accessor_reads(void) {
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), option_getter_call, 0, "native:test", "get");
  scr_dyn_obj_set_accessor(options, "encoding", 8, scr_dyn_retain(getter), NULL);
  scr_dyn_release(getter);

  const ScrDyn *raw = scr_dyn_obj_get(options, "encoding", 8);
  check(raw != NULL && raw->kind == SCR_DYN_UNDEF,
        "the borrowed own-member lookup answers an accessor's placeholder");
  check(option_getter_calls == 0, "the borrowed own-member lookup never runs the getter");

  ScrDyn *value = scr_dyn_option_read(options, "encoding", 8);
  check(value && value->kind == SCR_DYN_STR && str_is(value->v.str, "got"),
        "the option read answers the getter's value");
  check(option_getter_calls == 1, "the option read runs the getter once");
  check(option_getter_this == options, "the getter runs with the option object as receiver");
  scr_dyn_release(value);

  value = scr_dyn_option_read(options, "encoding", 8);
  check(value && option_getter_calls == 2, "each option read runs the getter again");
  scr_dyn_release(value);

  /* An inherited accessor answers the same way. */
  ScrDyn *child = scr_dyn_new_obj();
  ScrDyn *previous = scr_dyn_set_prototype(child, options);
  scr_dyn_release(previous);
  value = scr_dyn_option_read(child, "encoding", 8);
  check(value && option_getter_calls == 3, "an inherited accessor answers the option read");
  scr_dyn_release(value);
  scr_dyn_release(child);

  /* A setter-only property answers undefined. */
  ScrDyn *set_only = scr_dyn_new_obj();
  ScrDyn *setter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), option_getter_call, 1, "native:test", "set");
  scr_dyn_obj_set_accessor(set_only, "encoding", 8, NULL, scr_dyn_retain(setter));
  scr_dyn_release(setter);
  value = scr_dyn_option_read(set_only, "encoding", 8);
  check(value && value->kind == SCR_DYN_UNDEF, "a setter-only property answers undefined");
  scr_dyn_release(value);
  scr_dyn_release(set_only);

  /* A missing member answers undefined too. */
  value = scr_dyn_option_read(options, "missing", 7);
  check(value && value->kind == SCR_DYN_UNDEF, "a missing member answers undefined");
  scr_dyn_release(value);
  scr_dyn_release(options);
  scr_dyn_release(option_getter_this);
  option_getter_this = NULL;
}

/* A symbol property a program defined on a capsule's view keeps its
 * descriptor across the native refresh: the merge that carries cached-only
 * symbols must define them from their full descriptor, not assign their
 * values (which would make locked, hidden symbols writable and enumerable). */
static char locked_mark;
static void locked_mark_release(ScrSym *symbol) { (void)symbol; }
static ScrStr *locked_mark_text(ScrSym *symbol) {
  (void)symbol;
  return scr_str_new("locked", 6);
}

static void symbol_view_descriptor_refresh_tests(void) {
  LiveRecord *rec = calloc(1, sizeof *rec);
  rec->rc = 1;
  rec->x = 1;
  ScrStr *x = S("x");
  ScrStr *names[] = { x };
  const ScrDynTypedRecordOps ops = { 1, names, live_record_has, live_record_get };
  ScrDyn *capsule = scr_dyn_new_typed_ref(rec, live_record_retain, live_record_release,
      "record:t", 8, live_record_materialize, NULL);
  scr_dyn_typed_ref_bind_record(capsule, &ops);
  ScrDyn *first = scr_dyn_typed_ref_materialize(capsule);
  scr_dyn_release(first);
  ScrDyn *key = scr_dyn_symbol_ref((ScrSym *)&locked_mark, locked_mark_release,
      locked_mark_text, locked_mark_text);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(7));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
  ScrDyn *defined = scr_dyn_define_property(capsule, key, descriptor);
  check(defined != NULL && !scr_exc_pending(), "a locked symbol is defined on the view");
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);

  /* A native change refreshes the cached view through the merge. */
  rec->x = 2;
  ScrDyn *fresh = scr_dyn_typed_ref_materialize(capsule);
  scr_dyn_release(fresh);

  ScrDyn *after = scr_dyn_get_own_property_descriptor(capsule, key);
  check(after != NULL && after->kind == SCR_DYN_OBJ, "the refreshed view describes its own symbol");
  if (after != NULL && after->kind == SCR_DYN_OBJ) {
    ScrDyn *value = scr_dyn_obj_read(after, "value", 5);
    ScrDyn *writable = scr_dyn_obj_read(after, "writable", 8);
    ScrDyn *enumerable = scr_dyn_obj_read(after, "enumerable", 10);
    ScrDyn *configurable = scr_dyn_obj_read(after, "configurable", 12);
    check(value != NULL && value->kind == SCR_DYN_NUM && value->v.num == 7,
        "a symbol's value survives the refresh");
    check(writable != NULL && writable->kind == SCR_DYN_BOOL && !writable->v.b,
        "a non-writable symbol stays non-writable after the refresh");
    check(enumerable != NULL && enumerable->kind == SCR_DYN_BOOL && !enumerable->v.b,
        "a non-enumerable symbol stays non-enumerable after the refresh");
    check(configurable != NULL && configurable->kind == SCR_DYN_BOOL && !configurable->v.b,
        "a non-configurable symbol stays non-configurable after the refresh");
    scr_dyn_release(value);
    scr_dyn_release(writable);
    scr_dyn_release(enumerable);
    scr_dyn_release(configurable);
  }
  scr_dyn_release(after);

  /* The lock is real: an assignment the descriptor forbids raises. */
  ScrDyn *attempt = scr_dyn_new_num(9);
  scr_dyn_symbol_key_set(capsule, key, attempt);
  check(scr_exc_pending(), "a locked symbol refuses assignment after the refresh");
  scr_exc_clear();
  scr_dyn_release(attempt);

  scr_dyn_release(key);
  scr_dyn_release(capsule);
  live_record_release(rec);
  scr_str_release(x);
}

/* Whether the pending exception's text is `want`; consumes it. */
static bool take_exception_text(const char *want) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrStr *text = scr_caught_to_string(caught);
  bool same = str_is(text, want);
  scr_str_release(text);
  scr_caught_release(caught);
  return same;
}

static ScrDyn *define_key(ScrDyn *target, const char *key, ScrDyn *descriptor) {
  ScrStr *name = S(key);
  ScrDyn *k = scr_dyn_new_str(name);
  ScrDyn *result = scr_dyn_define_property(target, k, descriptor);
  scr_dyn_release(k);
  scr_str_release(name);
  return result;
}

/* A layout-mode descriptor's fields come from one pass over its layout:
 * keys of a field's length that are not the field are no field, and the
 * accessor checks keep their order and messages. */
static void test_define_property_layout_descriptor(void) {
  int calls = option_getter_calls;
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "enumerabl_", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(descriptor, "got", 3, scr_dyn_new_num(1));
  scr_dyn_obj_set(descriptor, "sat", 3, scr_dyn_new_num(2));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(42));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  check(descriptor->v.obj.layout != NULL, "a fresh descriptor object is in layout mode");
  scr_dyn_release(define_key(target, "answer", descriptor));
  scr_dyn_release(descriptor);
  const ScrDynEntry *answer = entry_of(target, "answer");
  check(!scr_exc_pending() && answer && !answer->accessor && answer->value->kind == SCR_DYN_NUM &&
            answer->value->v.num == 42 && !answer->writable && !answer->enumerable &&
            answer->configurable,
        "a layout descriptor defines its present fields only");

  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), option_getter_call, 0, "native:test", "get");
  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "set", 3, scr_dyn_retain(getter));
  scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_retain(getter));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_release(define_key(target, "computed", descriptor));
  scr_dyn_release(descriptor);
  const ScrDynEntry *computed = entry_of(target, "computed");
  check(!scr_exc_pending() && computed && computed->accessor && computed->getter == getter &&
            computed->setter == getter && computed->enumerable && !computed->configurable,
        "a layout descriptor defines an accessor");

  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "set", 3, scr_dyn_new_num(1));
  scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_new_num(2));
  check(define_key(target, "bad", descriptor) == NULL &&
            take_exception_text("TypeError: Getter must be a function"),
        "a layout descriptor checks get before set");
  scr_dyn_release(descriptor);

  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "set", 3, scr_dyn_new_num(1));
  check(define_key(target, "bad", descriptor) == NULL &&
            take_exception_text("TypeError: Setter must be a function"),
        "a layout descriptor checks set");
  scr_dyn_release(descriptor);

  descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_retain(getter));
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(1));
  check(define_key(target, "bad", descriptor) == NULL &&
            take_exception_text("TypeError: Invalid property descriptor. Cannot both specify "
                                "accessors and a value or writable attribute"),
        "a layout descriptor rejects accessors with a value");
  scr_dyn_release(descriptor);
  check(entry_of(target, "bad") == NULL, "a rejected descriptor defines nothing");
  check(option_getter_calls == calls, "reading accessor fields runs no getter");
  scr_dyn_release(getter);
  scr_dyn_release(target);
}

static ScrDyn *data_descriptor(ScrDyn *value, bool writable, bool enumerable, bool configurable) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, value);
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(writable));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(configurable));
  return descriptor;
}

/* A definition of an absent property appends one entry after the existing
 * ones, with the descriptor's attributes, whether the target starts in
 * layout mode, is a compact dictionary, or is wide enough to carry a hash
 * index; a non-extensible target rejects it and gains nothing. */
static void test_define_property_absent_append(void) {
  ScrDyn *target = scr_dyn_new_obj();
  scr_dyn_obj_set(target, "$$typeof", 8, scr_dyn_new_num(1));
  scr_dyn_obj_set(target, "type", 4, scr_dyn_new_num(2));
  scr_dyn_obj_set(target, "props", 5, scr_dyn_new_num(3));
  check(target->v.obj.layout != NULL, "a fresh element object is in layout mode");
  static const char *const names[] = {"_debugInfo", "_debugStack", "_debugTask"};
  for (size_t i = 0; i < 3; i++) {
    ScrDyn *descriptor = data_descriptor(scr_dyn_new_num((double)(10 + i)), true, false, false);
    scr_dyn_release(define_key(target, names[i], descriptor));
    scr_dyn_release(descriptor);
  }
  static const char *const order[] = {"$$typeof", "type", "props", "_debugInfo", "_debugStack", "_debugTask"};
  bool ordered = !scr_exc_pending() && target->v.obj.layout == NULL && target->v.obj.len == 6;
  for (size_t i = 0; ordered && i < 6; i++) {
    size_t key_len;
    const char *key = scr_dyn_obj_key_at(target, i, &key_len);
    ordered = key_len == strlen(order[i]) && memcmp(key, order[i], key_len) == 0;
  }
  check(ordered, "absent definitions append after the existing properties in order");
  const ScrDynEntry *stack = entry_of(target, "_debugStack");
  check(stack && !stack->accessor && stack->value->kind == SCR_DYN_NUM && stack->value->v.num == 11 &&
            stack->writable && !stack->enumerable && !stack->configurable && !stack->getter &&
            !stack->setter,
        "an appended data property takes the descriptor's attributes");
  const ScrDynEntry *props = entry_of(target, "props");
  check(props && props->writable && props->enumerable && props->configurable,
        "the converted properties stay ordinary data properties");

  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), option_getter_call, 0, "native:test", "get");
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, scr_dyn_retain(getter));
  scr_dyn_release(define_key(target, "ref", descriptor));
  scr_dyn_release(descriptor);
  const ScrDynEntry *ref = entry_of(target, "ref");
  check(!scr_exc_pending() && target->v.obj.len == 7 && ref && ref->accessor && ref->getter == getter &&
            !ref->setter && ref->value->kind == SCR_DYN_UNDEF && !ref->writable && !ref->enumerable &&
            !ref->configurable,
        "an absent accessor definition appends a getter-only accessor");

  descriptor = scr_dyn_new_obj();
  scr_dyn_release(define_key(target, "empty", descriptor));
  scr_dyn_release(descriptor);
  const ScrDynEntry *empty = entry_of(target, "empty");
  check(!scr_exc_pending() && empty && !empty->accessor && empty->value->kind == SCR_DYN_UNDEF &&
            !empty->writable && !empty->enumerable && !empty->configurable,
        "an empty descriptor appends an undefined, locked data property");

  descriptor = data_descriptor(scr_dyn_new_num(99), true, true, true);
  check(define_key(target, "_debugInfo", descriptor) == NULL &&
            take_exception_text("TypeError: Cannot redefine property: _debugInfo"),
        "redefining a non-configurable property rejects it by name");
  scr_dyn_release(descriptor);
  check(target->v.obj.len == 8 && entry_of(target, "_debugInfo")->value->v.num == 10,
        "a rejected redefinition appends nothing and keeps the value");
  scr_dyn_release(target);

  ScrDyn *wide = scr_dyn_new_obj();
  char key[16];
  for (int i = 0; i < 40; i++) {
    snprintf(key, sizeof key, "k%d", i);
    descriptor = data_descriptor(scr_dyn_new_num(i), false, i % 2 == 0, true);
    scr_dyn_release(define_key(wide, key, descriptor));
    scr_dyn_release(descriptor);
  }
  bool found = !scr_exc_pending() && wide->v.obj.len == 40 && wide->v.obj.index != NULL;
  for (int i = 0; found && i < 40; i++) {
    int n = snprintf(key, sizeof key, "k%d", i);
    ScrDyn *value = scr_dyn_obj_get(wide, key, (size_t)n);
    found = value && value->kind == SCR_DYN_NUM && value->v.num == i &&
            scr_dyn_obj_enumerable(wide, key, (size_t)n) == (i % 2 == 0);
  }
  check(found, "a wide object finds every appended property through its index");
  descriptor = data_descriptor(scr_dyn_new_num(-1), true, true, true);
  scr_dyn_release(define_key(wide, "k7", descriptor));
  scr_dyn_release(descriptor);
  ScrDyn *k7 = scr_dyn_obj_get(wide, "k7", 2);
  check(!scr_exc_pending() && wide->v.obj.len == 40 && k7 && k7->v.num == -1,
        "a present property of a wide object is redefined in place");
  scr_dyn_release(wide);

  ScrDyn *sealed = scr_dyn_new_obj();
  scr_dyn_obj_set(sealed, "a", 1, scr_dyn_new_num(1));
  scr_dyn_release(scr_dyn_prevent_extensions(sealed));
  descriptor = data_descriptor(scr_dyn_new_num(2), true, true, true);
  check(define_key(sealed, "b", descriptor) == NULL &&
            take_exception_text("TypeError: Cannot define property b, object is not extensible"),
        "a non-extensible target rejects an absent definition");
  scr_dyn_release(descriptor);
  check(sealed->v.obj.len == 1 && scr_dyn_obj_get(sealed, "b", 1) == NULL,
        "a rejected absent definition adds nothing");
  scr_dyn_release(sealed);
  scr_dyn_release(getter);
}

int main(void) {
  test_class_values();
  scr_init();
  test_primitive_owners();
  test_copy_property_descriptors();
  test_copy_property_descriptors_except();
  test_copy_property_descriptors_except_fields();
  test_copy_property_descriptors_except_edges();
  test_class_view_accessors();
  test_object_accessor_reads();
  test_define_property_layout_descriptor();
  test_define_property_absent_append();
  test_class_test_walk();

  /* ── primitives ─────────────────────────────────────────────────── */
  ScrDyn *d = parse_ok("null", "parse null");
  check(d->kind == SCR_DYN_NULL, "null kind");
  scr_dyn_release(d);

  d = parse_ok("true", "parse true");
  check(d->kind == SCR_DYN_BOOL && d->v.b, "true value");
  scr_dyn_release(d);
  d = parse_ok("false", "parse false");
  check(d->kind == SCR_DYN_BOOL && !d->v.b, "false value");
  scr_dyn_release(d);

  d = parse_ok(" -12.5e2 ", "parse number with ws");
  check(d->kind == SCR_DYN_NUM && d->v.num == -1250.0, "number value");
  scr_dyn_release(d);
  d = parse_ok("0", "parse zero");
  check(d->kind == SCR_DYN_NUM && d->v.num == 0, "zero value");
  scr_dyn_release(d);
  d = parse_ok("1e308", "parse big");
  check(d->kind == SCR_DYN_NUM && d->v.num == 1e308, "big value");
  scr_dyn_release(d);
  d = parse_ok("1e999", "parse overflow to Infinity"); /* like JS */
  check(d->kind == SCR_DYN_NUM && isinf(d->v.num), "overflow is Infinity");
  scr_dyn_release(d);

  /* ── strings and escapes ────────────────────────────────────────── */
  d = parse_ok("\"a\\\"b\\\\c\\/d\\b\\f\\n\\r\\t\"", "parse escapes");
  check(dyn_str_is(d, "a\"b\\c/d\b\f\n\r\t"), "escape values");
  scr_dyn_release(d);

  d = parse_ok("\"\\u0041\\u00e9\\u65e5\"", "parse \\u BMP");
  check(dyn_str_is(d, "A\xC3\xA9\xE6\x97\xA5"), "\\u BMP encodes UTF-8");
  scr_dyn_release(d);

  d = parse_ok("\"\\uD83D\\uDE00\"", "parse surrogate pair");
  check(dyn_str_is(d, "\xF0\x9F\x98\x80"), "surrogate pair combines");
  scr_dyn_release(d);

  /* Lone surrogates stay lone, as WTF-8, like JS. */
  d = parse_ok("\"x\\uD800y\"", "parse lone high surrogate");
  check(dyn_str_is(d, "x\xED\xA0\x80y"), "lone high surrogate kept");
  scr_dyn_release(d);
  d = parse_ok("\"\\uDC00\"", "parse lone low surrogate");
  check(dyn_str_is(d, "\xED\xB0\x80"), "lone low surrogate kept");
  scr_dyn_release(d);
  /* High surrogate followed by a non-surrogate escape: the lone high, then
   * the escape parses normally. */
  d = parse_ok("\"\\uD800\\u0041\"", "high surrogate then BMP escape");
  check(dyn_str_is(d, "\xED\xA0\x80" "A"), "lone high then A");
  scr_dyn_release(d);
  /* A raw lone high surrogate before an escaped low one forms the pair. */
  d = parse_ok("\"\xED\xA0\xBD\\uDE00\"", "raw high then escaped low");
  check(dyn_str_is(d, "\xF0\x9F\x98\x80"), "halves form the pair");
  scr_dyn_release(d);

  /* Raw UTF-8 passes through. */
  d = parse_ok("\"caf\xC3\xA9\"", "parse raw UTF-8");
  check(dyn_str_is(d, "caf\xC3\xA9"), "raw UTF-8 preserved");
  scr_dyn_release(d);

  /* ── arrays and objects ─────────────────────────────────────────── */
  d = parse_ok("[1, [2, []], \"three\"]", "parse nested array");
  check(d->kind == SCR_DYN_ARR && d->v.arr.len == 3, "array len");
  check(d->v.arr.items[0]->v.num == 1, "arr[0]");
  check(d->v.arr.items[1]->kind == SCR_DYN_ARR && d->v.arr.items[1]->v.arr.len == 2,
        "arr[1] nested");
  check(dyn_str_is(d->v.arr.items[2], "three"), "arr[2] string");
  scr_dyn_release(d);

  d = parse_ok("{\"a\":1,\"b\":{\"c\":[true]},\"a\":2}", "parse object");
  check(d->kind == SCR_DYN_OBJ && d->v.obj.len == 2, "dup keys collapse");
  const ScrDyn *m = scr_dyn_obj_get(d, "a", 1);
  check(m != NULL && m->kind == SCR_DYN_NUM && m->v.num == 2, "later dup key wins");
  m = scr_dyn_obj_get(d, "b", 1);
  check(m != NULL && m->kind == SCR_DYN_OBJ, "nested object");
  check(scr_dyn_obj_get(d, "zz", 2) == NULL, "absent key is NULL");
  scr_dyn_release(d);

  d = parse_ok("{}", "parse empty object");
  check(d->v.obj.len == 0, "empty object");
  scr_dyn_release(d);
  d = parse_ok("[]", "parse empty array");
  check(d->v.arr.len == 0, "empty array");
  scr_dyn_release(d);

  /* ── retain/release semantics ───────────────────────────────────── */
  d = parse_ok("[1,2]", "rc probe");
  ScrDyn *alias = scr_dyn_retain(d);
  scr_dyn_release(d);
  check(alias->v.arr.len == 2, "alias survives first release");
  scr_dyn_release(alias);

  /* ── parse errors (exact OUR-string messages, printed to stderr) ── */
  parse_fail("", "empty input fails");
  parse_fail("   ", "blank input fails");
  parse_fail("{oops", "bad token fails");
  parse_fail("[1,2,", "unterminated array fails");
  parse_fail("[1 2]", "missing comma fails");
  parse_fail("{\"a\"}", "missing colon fails");
  parse_fail("{\"a\":1,}", "trailing comma fails");
  parse_fail("{1:2}", "non-string key fails");
  parse_fail("\"unterminated", "unterminated string fails");
  parse_fail("\"bad \\q\"", "bad escape fails");
  parse_fail("\"ctrl \n\"", "control char in string fails");
  parse_fail("\"\\u12G4\"", "bad unicode escape fails");
  parse_fail("-", "lone minus fails");
  parse_fail("1.", "bare fraction fails");
  parse_fail("1e+", "empty exponent fails");
  parse_fail("1 2", "trailing content fails");
  parse_fail("nul", "truncated literal fails");

  /* Depth cap: 1001 nested arrays throw (catchably) instead of smashing
   * the native stack. */
  {
    size_t n = 1001;
    char *deep = malloc(2 * n + 2);
    for (size_t i = 0; i < n; i++) deep[i] = '[';
    deep[n] = '1';
    for (size_t i = 0; i < n; i++) deep[n + 1 + i] = ']';
    deep[2 * n + 1] = '\0';
    ScrStr *t = scr_str_new(deep, 2 * n + 1);
    free(deep);
    ScrDyn *too = scr_json_parse(t);
    scr_str_release(t);
    check(too == NULL && scr_exc_pending(), "depth cap throws");
    if (scr_exc_pending()) scr_exc_print_uncaught();
  }

  /* ── dynCheck failure messages (the emitted builders' shared path) ── */
  {
    ScrDyn *got = parse_ok("\"nope\"", "fail-path operand");
    ScrDynPath root = { NULL, "items", 0 };
    ScrDynPath idx = { &root, NULL, 2 };
    ScrDynPath leaf = { &idx, "price", 0 };
    scr_dyn_check_fail(&leaf, "number", got);
    check(scr_exc_pending(), "check_fail throws");
    scr_exc_print_uncaught(); /* "TypeError: expected number at $.items[2].price, got string" */
    scr_dyn_check_fail(NULL, "object", NULL);
    scr_exc_print_uncaught(); /* "TypeError: expected object at $, got undefined" */
    scr_dyn_release(got);
  }

  /* ── stringify buffer ───────────────────────────────────────────── */
  {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_putc(&b, '[');
    scr_jb_put_f64(&b, 0.0 / 0.0);
    scr_jb_putc(&b, ',');
    scr_jb_put_f64(&b, 1.0 / 0.0);
    scr_jb_putc(&b, ',');
    scr_jb_put_f64(&b, -0.0);
    scr_jb_putc(&b, ',');
    scr_jb_put_f64(&b, 0.1 + 0.2);
    scr_jb_putc(&b, ',');
    ScrStr *tricky = S("q\" b\\ n\n t\t ctl\x01 caf\xC3\xA9");
    scr_jb_put_json_str(&b, tricky);
    scr_str_release(tricky);
    scr_jb_putc(&b, ']');
    ScrStr *out = scr_jb_finish(&b);
    check(str_is(out,
                 "[null,null,0,0.30000000000000004,"
                 "\"q\\\" b\\\\ n\\n t\\t ctl\\u0001 caf\xC3\xA9\"]"),
          "stringify buffer output");
    scr_str_release(out);
  }

  json_callback_tests();
  typed_view_failure_tests();
  typed_view_accessor_refresh_frees_the_fresh_accessor();
  typed_view_keeps_a_program_accessor_over_a_native_field();
  live_array_ref_tests();
  live_record_ref_tests();
  symbol_view_descriptor_refresh_tests();
  record_reflects_static_tests();
  instance_prototype_release_tests();

  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
