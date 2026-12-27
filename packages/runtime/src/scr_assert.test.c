/* Regression checks for the checked-dynamic deep comparisons over mutable
 * containers. Comparing two array elements runs the elements' own getters
 * (the error arm's non-enumerable `cause` read among them), and such a getter
 * can truncate either array, append to one, or empty the object being
 * rendered. Every walk re-reads the live lengths and retains the operands it
 * compares; a sparse walk, an array's named-key pass and a plain object's
 * key-set pass additionally snapshot the enumerable own key lists once, as
 * Node does, so a getter can change what a key holds but not which keys the
 * walk visits; the failure frame owns both operands for the whole rendering.
 *
 * The expected verdicts are observations of `node:assert` on the same shapes
 * under the pinned Node release (v24.23.0):
 *
 *   const b = [err2, { tag: 1 }];
 *   const a = [err1, { tag: 1 }];   // err1.cause getter: b.length = 0
 *   assert.deepStrictEqual(a, b);   // AssertionError: the expected side lost
 *                                   // an index the actual side still owns
 *   // the same getter emptying `a` instead: the element loop follows the
 *   // ACTUAL array's live length, so the comparison holds
 *
 * The runner compiles this file with ASan + UBSan + the RC audit, which makes
 * released dyn nodes real frees, so a stale read is a deterministic
 * use-after-free there. That run checks the covered cases; it is not a
 * memory-safety proof.
 */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>
#include <time.h>

static int failures = 0;
#define CHECK(cond)                                                              \
  do {                                                                           \
    if (!(cond)) {                                                               \
      failures++;                                                                \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);            \
    }                                                                            \
  } while (0)

static int getter_calls = 0;

/* A function value that runs `thunk` when the comparison reads the property
 * it is installed on. The thunk reaches `target` through the closure's first
 * box, as a compiled closure captures a local. */
static ScrDyn *make_getter(ScrDyn *target, ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(closure->caps[0], scr_dyn_retain(target));
  return scr_dyn_new_func(closure, thunk, 0, "", name);
}

/* The thunk's captured target, +1. */
static ScrDyn *captured(ScrClosure *closure) { return scr_box_get_ref(closure->caps[0]); }

/* `arr.length = 0` through the runtime's own length assignment, so every
 * element past the new end is released exactly as a program's assignment
 * releases it. */
static void truncate_array(ScrDyn *array) {
  ScrStr *key = scr_str_new("length", 6);
  ScrDyn *zero = scr_dyn_new_num(0);
  scr_dyn_key_set(array, key, zero);
  scr_dyn_release(zero);
  scr_str_release(key);
}

/* Empties the captured array and answers undefined. */
static ScrDyn *truncate_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  truncate_array(target);
  scr_dyn_release(target);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Empties the captured array and answers 1, the value an expected `x: 1`
 * compares against. */
static ScrDyn *truncate_one_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  truncate_array(target);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Appends an explicit undefined to the captured array and answers 1: the
 * actual side gains an own index the expected side does not have. */
static ScrDyn *append_undefined_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  scr_dyn_arr_push(target, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Deletes the own property `x` of the captured object and answers 1. */
static ScrDyn *delete_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *key = scr_str_new("x", 1);
  scr_dyn_key_delete(target, key, false);
  scr_str_release(key);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Adds the own property `z` = 3 to the captured object and answers 1. */
static ScrDyn *add_z_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  scr_dyn_obj_set(target, "z", 1, scr_dyn_new_num(3));
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Deletes the own property `x` of the captured object and answers 2, the
 * value its prototype still carries for the key. */
static ScrDyn *delete_expose_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *key = scr_str_new("x", 1);
  scr_dyn_key_delete(target, key, false);
  scr_str_release(key);
  scr_dyn_release(target);
  return scr_dyn_new_num(2);
}

/* Deletes index 3 of the captured expected array, appends index 4 with the
 * value 30, and answers 1: the expected side's key set moves from 1,2,3 to
 * 1,2,4 while the sparse walk compares key 2. */
static ScrDyn *shift_expected_key_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *removed = scr_str_new("3", 1);
  scr_dyn_key_delete(target, removed, false);
  scr_str_release(removed);
  ScrStr *added = scr_str_new("4", 1);
  ScrDyn *thirty = scr_dyn_new_num(30);
  scr_dyn_key_set(target, added, thirty);
  scr_dyn_release(thirty);
  scr_str_release(added);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Whether the actual side's named-key accessor below may delete the expected
 * named key. The expected side's named-key pass runs first and must see an
 * ordinary matching value; the dense walk arms the accessor, so the deletion
 * lands inside the sparse walk's comparison of that key. */
static bool named_key_armed = false;

/* Answers 1, the value of the object property whose comparison runs it, and
 * arms the actual side's named-key accessor. */
static ScrDyn *arm_named_key_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  named_key_armed = true;
  return scr_dyn_new_num(1);
}

/* A named property key longer than the runtime's interned key slots, so the
 * expected array's property holds the only reference to its bytes and the
 * sparse named-key case can tell an owned snapshot key from a borrowed one. */
static const char owned_named_key[] =
    "named_key_whose_bytes_only_the_expected_array_property_owns_0123456789";
#define OWNED_NAMED_KEY_LEN (sizeof owned_named_key - 1)

/* Deletes the captured object's long owned named key and answers 1, the value
 * the snapshotted key holds. The deleted key's bytes are owned by the
 * property entry, so a snapshot that borrowed them would dangle here. */
static ScrDyn *delete_long_named_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *key = scr_str_new(owned_named_key, OWNED_NAMED_KEY_LEN);
  scr_dyn_key_delete(target, key, false);
  scr_str_release(key);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Deletes the captured object's own `y` and answers 1, the value of the
 * getter's own property. */
static ScrDyn *delete_y_one_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *key = scr_str_new("y", 1);
  scr_dyn_key_delete(target, key, false);
  scr_str_release(key);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Deletes the captured object's own key "2" and answers 1. */
static ScrDyn *delete_two_one_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  ScrStr *key = scr_str_new("2", 1);
  scr_dyn_key_delete(target, key, false);
  scr_str_release(key);
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Deletes the captured expected array's long named key once armed, and answers
 * 1, the value the walk's snapshotted key held before the delete. */
static ScrDyn *delete_armed_named_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  getter_calls++;
  ScrDyn *target = captured(closure);
  if (named_key_armed) {
    ScrStr *key = scr_str_new(owned_named_key, OWNED_NAMED_KEY_LEN);
    scr_dyn_key_delete(target, key, false);
    scr_str_release(key);
  }
  scr_dyn_release(target);
  return scr_dyn_new_num(1);
}

/* Starts another assertion's record while the outer failure renders:
 * scr_assert_record() releases what the record held, which is the outer
 * failure's operand when the record is its only owner. */
static ScrDyn *nested_record_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  scr_assert_record(scr_dyn_new_num(1), scr_dyn_new_num(2), "==");
  scr_assert_record(NULL, NULL, NULL);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* A non-enumerable own accessor property, the shape an accessor-backed class
 * member or a non-enumerable `Error.cause` has: the deep walk's own-property
 * pass skips it, and the error arm's cause read still runs it. */
static void define_hidden_getter(ScrDyn *object, const char *key, ScrDyn *getter) {
  size_t len = strlen(key);
  scr_dyn_obj_set_accessor(object, key, len, getter, NULL);
  size_t i = scr_dyn_obj_index_of(object, key, len);
  CHECK(i != SIZE_MAX);
  scr_dyn_obj_set_attrs_at(object, i, true, false, true);
}

/* An enumerable own accessor property: the comparison reads it as the
 * property's value, and the failure message's inspection shows it. */
static void define_getter(ScrDyn *object, const char *key, ScrDyn *getter) {
  scr_dyn_obj_set_accessor(object, key, strlen(key), getter, NULL);
}

/* An enumerable accessor on an array's named property table; a comparison
 * reads it as `arr[key]`. */
static void define_array_getter(ScrDyn *array, const char *key, ScrDyn *getter) {
  if (array->v.arr.properties == NULL) array->v.arr.properties = scr_dyn_new_obj();
  define_getter(array->v.arr.properties, key, getter);
}

/* An enumerable data property on an array's named property table. */
static void define_array_property(ScrDyn *array, const char *key, ScrDyn *value) {
  if (array->v.arr.properties == NULL) array->v.arr.properties = scr_dyn_new_obj();
  scr_dyn_obj_set(array->v.arr.properties, key, strlen(key), value);
}

/* A non-enumerable data property on an array's property table: an own index
 * the element walk reaches but Object.keys does not list. */
static void define_hidden_array_property(ScrDyn *array, const char *key, ScrDyn *value) {
  define_array_property(array, key, value);
  size_t i = scr_dyn_obj_index_of(array->v.arr.properties, key, strlen(key));
  CHECK(i != SIZE_MAX);
  scr_dyn_obj_set_attrs_at(array->v.arr.properties, i, true, false, true);
}

/* `arr[index] = value` through the runtime's own keyed write, so an element
 * past the dense prefix is stored the way a program's assignment stores it. */
static void set_index(ScrDyn *array, size_t index, ScrDyn *value) {
  char text[24];
  int n = snprintf(text, sizeof text, "%zu", index);
  ScrStr *key = scr_str_new(text, (size_t)n);
  scr_dyn_key_set(array, key, value);
  scr_str_release(key);
  scr_dyn_release(value);
}

/* `arr.length = length` through the runtime's own length assignment. */
static void set_array_length(ScrDyn *array, double length) {
  ScrStr *key = scr_str_new("length", 6);
  ScrDyn *value = scr_dyn_new_num(length);
  scr_dyn_key_set(array, key, value);
  scr_dyn_release(value);
  scr_str_release(key);
}

/* A non-enumerable own data property holding undefined, so the expected
 * side has the same own `cause` key without a getter of its own. */
static void define_hidden_undefined(ScrDyn *object, const char *key) {
  size_t len = strlen(key);
  scr_dyn_obj_set(object, key, len, scr_dyn_retain(scr_dyn_undefined()));
  size_t i = scr_dyn_obj_index_of(object, key, len);
  CHECK(i != SIZE_MAX);
  scr_dyn_obj_set_attrs_at(object, i, true, false, true);
}

static ScrDyn *error_view(const char *message) {
  ScrError *error = scr_error_new(SCR_ERR_ASSERTION, scr_str_new(message, strlen(message)));
  ScrDyn *view = scr_dyn_from_error(error);
  scr_error_release(error);
  return view;
}

static ScrDyn *tagged_object(double tag) {
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "tag", 3, scr_dyn_new_num(tag));
  return object;
}

/* An object with the one numeric property `v` the sparse-walk cases compare. */
static ScrDyn *v_object(double v) {
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "v", 1, scr_dyn_new_num(v));
  return object;
}

/* Whether the assertion left the AssertionError Node throws (`code` is
 * ERR_ASSERTION), then drops it. A pending exception of any other shape
 * answers false, so a failure verdict is never satisfied by an unrelated
 * throw. */
static bool takes_assertion_failure(void) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  bool assertion = false;
  if (caught != NULL && caught->kind == SCR_EXC_OBJ) {
    ScrError *error = (ScrError *)caught->payload;
    ScrStr *code = error != NULL ? scr_error_code(error) : NULL;
    assertion = code != NULL && code->len == 13 && memcmp(code->data, "ERR_ASSERTION", 13) == 0;
    scr_str_release(code);
  }
  scr_caught_release(caught);
  return assertion;
}

/* Two errors followed by one object on each side. The hidden `cause`
 * accessor on the first actual error empties the expected or the actual
 * array while the first elements compare. Node follows the ACTUAL array's
 * live length and hands the walk to its sparse arm when the EXPECTED side
 * loses an index: emptying the expected array fails the comparison, emptying
 * the actual one holds. */
static void run_crossing_case(bool loose, bool truncate_actual) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *error_a = error_view("boom");
  ScrDyn *error_b = error_view("boom");
  define_hidden_getter(error_a, "cause", make_getter(truncate_actual ? a : b, truncate_thunk, "cause"));
  define_hidden_undefined(error_b, "cause");
  scr_dyn_arr_push(a, error_a); /* ownership moves */
  scr_dyn_arr_push(a, tagged_object(1));
  scr_dyn_arr_push(b, error_b);
  scr_dyn_arr_push(b, tagged_object(1));
  int before = getter_calls;

  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);

  /* The comparison runs the getter once; a failing comparison renders both
   * operands and may run it again during the inspection. */
  CHECK(getter_calls > before);
  CHECK(scr_dyn_arr_length(truncate_actual ? a : b) == 0);
  CHECK(takes_assertion_failure() == !truncate_actual);
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The same shape without the mutation: the comparison is equal, so the walk
 * itself, not the getter, decides the verdict. */
static void run_equal_control(bool loose) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *error_a = error_view("boom");
  ScrDyn *error_b = error_view("boom");
  define_hidden_undefined(error_a, "cause");
  define_hidden_undefined(error_b, "cause");
  scr_dyn_arr_push(a, error_a);
  scr_dyn_arr_push(a, tagged_object(1));
  scr_dyn_arr_push(b, error_b);
  scr_dyn_arr_push(b, tagged_object(1));

  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The first actual element's getter appends an explicit undefined past the
 * expected length. Node's sparse arm compares Object.keys lengths, so the
 * extra index fails the comparison instead of matching the expected side's
 * absent element. */
static void run_append_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  define_getter(object, "x", make_getter(a, append_undefined_thunk, "x"));
  scr_dyn_arr_push(a, object); /* ownership moves */
  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_obj_set(expected, "x", 1, scr_dyn_new_num(1));
  scr_dyn_arr_push(b, expected);

  int before = getter_calls;
  scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  /* The comparison appends one index; the failure message's inspection runs
   * the getter again. */
  CHECK(scr_dyn_arr_length(a) >= 2);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A hole is absent and an explicit undefined is present; Node's element test
 * requires the actual index to be an own undefined, so the pair differs. */
static void run_hole_vs_undefined_case(bool loose) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  scr_dyn_arr_push(a, tagged_object(1));
  scr_dyn_arr_push_hole(a);
  scr_dyn_arr_push(a, scr_dyn_new_num(3));
  scr_dyn_arr_push(b, tagged_object(1));
  scr_dyn_arr_push(b, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_arr_push(b, scr_dyn_new_num(3));

  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The expected side's named properties compare BEFORE the elements: the
 * actual side's named getter empties it, and the element loop then follows a
 * length of zero, so the differing elements are never compared and the pair
 * holds. A walk that compared elements first would fail here. */
static void run_named_order_case(void) {
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push(a, scr_dyn_new_num(2));
    scr_dyn_arr_push(b, scr_dyn_new_num(2));
    scr_dyn_arr_push(b, scr_dyn_new_num(1));
    if (variant == 0) {
      define_array_getter(a, "n", make_getter(a, truncate_thunk, "n"));
      define_array_property(b, "n", scr_dyn_retain(scr_dyn_undefined()));
    } else {
      /* Control: a plain named property, so the differing elements decide. */
      define_array_property(a, "n", scr_dyn_retain(scr_dyn_undefined()));
      define_array_property(b, "n", scr_dyn_retain(scr_dyn_undefined()));
    }

    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }
}

/* A property pair whose getter deletes the counterpart property before its
 * value is read: Node reads val2[key] after val1[key], so the pair compares
 * against the expected side's absent property. */
static void run_object_entry_case(void) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  define_getter(a, "x", make_getter(b, delete_thunk, "x"));
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));

  int before = getter_calls;
  scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(takes_assertion_failure());
  CHECK(scr_dyn_obj_index_of(b, "x", 1) == SIZE_MAX);
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The same deletion, where the deleted own property uncovers an inherited
 * one: Node's re-read resolves it through the prototype chain, so the pair
 * compares equal. Both objects share their prototype, which is the class a
 * program would give them. */
static void run_inherited_counterpart_case(void) {
  ScrDyn *proto = scr_dyn_new_obj();
  scr_dyn_obj_set(proto, "x", 1, scr_dyn_new_num(2));
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  ScrDyn *same_a = scr_dyn_set_prototype(a, proto); /* +1, the object */
  ScrDyn *same_b = scr_dyn_set_prototype(b, proto);
  CHECK(same_a == a || same_a == NULL);
  CHECK(same_b == b || same_b == NULL);
  scr_dyn_release(same_a);
  scr_dyn_release(same_b);
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));
  define_getter(a, "x", make_getter(b, delete_expose_thunk, "x"));

  int before = getter_calls;
  scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(!takes_assertion_failure());
  CHECK(scr_dyn_obj_index_of(b, "x", 1) == SIZE_MAX);
  scr_dyn_release(a);
  scr_dyn_release(b);
  scr_dyn_release(proto);
}

/* A getter on the actual object deletes a later own key of the same object.
 * Node snapshots Object.keys before the getters run, so the later key is still
 * visited: the actual side then answers undefined for it while the expected
 * side still holds its value, and the comparison fails. Enumerating live ends
 * the loop at the deletion and passes. The deleted key's bytes are longer than
 * the runtime's interned slots, so the snapshot must own them. */
static void run_object_actual_later_key_delete_case(bool loose) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  define_getter(a, "x", make_getter(a, delete_long_named_thunk, "x"));
  scr_dyn_obj_set(a, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(b, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));

  int before = getter_calls;
  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(a, owned_named_key, OWNED_NAMED_KEY_LEN) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The same deletion through the expected side's getter. Node's snapshot still
 * visits the deleted key, so the comparison fails there too. */
static void run_object_expected_later_key_delete_case(bool loose) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  scr_dyn_obj_set(a, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(a, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));
  define_getter(b, "x", make_getter(b, delete_long_named_thunk, "x"));
  scr_dyn_obj_set(b, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));

  int before = getter_calls;
  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b, owned_named_key, OWNED_NAMED_KEY_LEN) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A getter that adds a key to the actual object after the keys were
 * snapshotted: Node never visits the new key, so the comparison holds. */
static void run_object_added_key_case(bool loose) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  define_getter(a, "x", make_getter(a, add_z_thunk, "x"));
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));

  int before = getter_calls;
  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(a, "z", 1) != SIZE_MAX);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The expected array's named getter deletes a later named key of the expected
 * array. The named-key pass snapshotted Object.keys first, so the deleted key
 * is still visited and fails; enumerating the live table would stop before it
 * and let the comparison pass. */
static void run_array_expected_named_key_delete_case(bool loose) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  define_array_property(a, "x", scr_dyn_new_num(1));
  define_array_property(a, owned_named_key, scr_dyn_new_num(2));
  if (b->v.arr.properties == NULL) b->v.arr.properties = scr_dyn_new_obj();
  define_array_getter(b, "x", make_getter(b->v.arr.properties, delete_long_named_thunk, "x"));
  define_array_property(b, owned_named_key, scr_dyn_new_num(2));

  int before = getter_calls;
  if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b->v.arr.properties, owned_named_key, OWNED_NAMED_KEY_LEN) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* partialDeepStrictEqual snapshots the expected side's keys too: the expected
 * object's getter deletes its own later key, which is still visited and fails
 * the containment check against the actual side's value. */
static void run_partial_object_later_key_delete_case(void) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  scr_dyn_obj_set(a, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(a, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));
  define_getter(b, "x", make_getter(b, delete_long_named_thunk, "x"));
  scr_dyn_obj_set(b, owned_named_key, OWNED_NAMED_KEY_LEN, scr_dyn_new_num(2));

  int before = getter_calls;
  scr_assert_partial_deep_dyn(a, b, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b, owned_named_key, OWNED_NAMED_KEY_LEN) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A getter on the expected object deletes a later expected key whose own value
 * is undefined. Node's snapshot fixes only WHICH keys to visit; the expected
 * value is a live read, so the deleted key resolves to undefined and the pair
 * holds in all three modes. Requiring both own entries would fail here. */
static void run_expected_undefined_delete_case(bool loose, bool partial) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  scr_dyn_obj_set(a, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(a, "y", 1, scr_dyn_retain(scr_dyn_undefined()));
  define_getter(b, "x", make_getter(b, delete_y_one_thunk, "x"));
  scr_dyn_obj_set(b, "y", 1, scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b, "y", 1) == SIZE_MAX);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The mirrored deletion: the ACTUAL object's getter deletes its own later key.
 * Node's ordered prefix compares that key through a live actual read, which
 * answers undefined and matches the expected undefined, so strict and loose
 * hold. kPartial has no ordered prefix: each expected key must still be an own
 * enumerable property of the actual side when its turn comes, so the deletion
 * fails there. */
static void run_actual_undefined_delete_case(bool loose, bool partial) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  define_getter(a, "x", make_getter(a, delete_y_one_thunk, "x"));
  scr_dyn_obj_set(a, "y", 1, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(b, "y", 1, scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(a, "y", 1) == SIZE_MAX);
  CHECK(takes_assertion_failure() == partial);
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A deleted expected key resolves through the expected object's prototype:
 * Node's live read answers the inherited value, so a matching actual value
 * holds and a differing one does not. Both objects share the prototype the
 * strict pass compares. */
static void run_expected_inherited_delete_case(bool loose, bool partial, bool matching) {
  ScrDyn *proto = scr_dyn_new_obj();
  scr_dyn_obj_set(proto, "y", 1, scr_dyn_new_num(1));
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  ScrDyn *same_a = scr_dyn_set_prototype(a, proto); /* +1, the object */
  ScrDyn *same_b = scr_dyn_set_prototype(b, proto);
  CHECK(same_a == a || same_a == NULL);
  CHECK(same_b == b || same_b == NULL);
  scr_dyn_release(same_a);
  scr_dyn_release(same_b);
  scr_dyn_obj_set(a, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(a, "y", 1, scr_dyn_new_num(matching ? 1 : 2));
  define_getter(b, "x", make_getter(b, delete_y_one_thunk, "x"));
  scr_dyn_obj_set(b, "y", 1, scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b, "y", 1) == SIZE_MAX);
  CHECK(takes_assertion_failure() == !matching);
  scr_dyn_release(a);
  scr_dyn_release(b);
  scr_dyn_release(proto);
}

/* The same expected-side `undefined` deletion on array named properties: the
 * named-key list is snapshotted, and each expected value is a live read, so
 * the deleted name still resolves to undefined in all three modes. */
static void run_array_named_expected_undefined_delete_case(bool loose, bool partial) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  define_array_property(a, "x", scr_dyn_new_num(1));
  define_array_property(a, "y", scr_dyn_retain(scr_dyn_undefined()));
  if (b->v.arr.properties == NULL) b->v.arr.properties = scr_dyn_new_obj();
  define_array_getter(b, "x", make_getter(b->v.arr.properties, delete_y_one_thunk, "x"));
  define_array_property(b, "y", scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(b->v.arr.properties, "y", 1) == SIZE_MAX);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The mirrored array named deletion: the named-key pass requires each
 * expected name to be an own enumerable property of the actual side, so the
 * deleted actual name fails in all three modes. */
static void run_array_named_actual_undefined_delete_case(bool loose, bool partial) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  if (a->v.arr.properties == NULL) a->v.arr.properties = scr_dyn_new_obj();
  define_array_getter(a, "x", make_getter(a->v.arr.properties, delete_y_one_thunk, "x"));
  define_array_property(a, "y", scr_dyn_retain(scr_dyn_undefined()));
  define_array_property(b, "x", scr_dyn_new_num(1));
  define_array_property(b, "y", scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_obj_index_of(a->v.arr.properties, "y", 1) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The ordered-prefix rule decides whether a deleted actual key is read live
 * or looked up as a descriptor. With both key lists in the same order the key
 * is in the prefix: strict and loose hold, kPartial (which takes no
 * actual-side list) fails. Moving the getter's key after the deleted one puts
 * the deletion in the unordered remainder, where the own-property lookup
 * fails in every mode. */
static void run_key_order_split_case(bool loose, bool partial, bool reversed) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  if (reversed) {
    scr_dyn_obj_set(a, "y", 1, scr_dyn_retain(scr_dyn_undefined()));
    define_getter(a, "x", make_getter(a, delete_y_one_thunk, "x"));
  } else {
    define_getter(a, "x", make_getter(a, delete_y_one_thunk, "x"));
    scr_dyn_obj_set(a, "y", 1, scr_dyn_retain(scr_dyn_undefined()));
  }
  scr_dyn_obj_set(b, "x", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(b, "y", 1, scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(takes_assertion_failure() == (partial || reversed));
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* Integer-like own keys enumerate in ascending order, so the two snapshots
 * share their ordered prefix even though the actual object inserted key "2"
 * before the getter's key "1". Strict and loose read the deleted "2" live and
 * hold; kPartial's unordered lookup fails. */
static void run_numeric_key_order_case(bool loose, bool partial) {
  ScrDyn *a = scr_dyn_new_obj();
  ScrDyn *b = scr_dyn_new_obj();
  scr_dyn_obj_set(a, "2", 1, scr_dyn_retain(scr_dyn_undefined()));
  define_getter(a, "1", make_getter(a, delete_two_one_thunk, "1"));
  scr_dyn_obj_set(b, "1", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(b, "2", 1, scr_dyn_retain(scr_dyn_undefined()));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else if (loose)
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(takes_assertion_failure() == partial);
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A failing comparison renders both operands before it throws, and the
 * rendering runs getters. This array holds the only reference to the object
 * being rendered, and that object's first property getter empties the array:
 * the renderer must keep the object alive for the rest of its own rendering.
 * The lengths differ, so the comparison fails before any getter runs. */
static void run_render_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  define_getter(object, "x", make_getter(a, truncate_thunk, "x"));
  scr_dyn_obj_set(object, "y", 1, scr_dyn_new_obj());
  scr_dyn_arr_push(a, object); /* ownership moves; the array is the only owner */
  scr_dyn_arr_push(a, tagged_object(2));
  scr_dyn_arr_push(b, tagged_object(2));

  int before = getter_calls;
  scr_assert_eq_dyn(a, b, false, true, NULL, false);
  CHECK(getter_calls > before);
  CHECK(takes_assertion_failure());
  CHECK(scr_dyn_arr_length(a) == 0);
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The recorded-result path: the compiled caller hands both operands to the
 * record, so the record is their only owner, and rendering the failure runs
 * a getter that starts another assertion's record. The nested record must
 * not free the operands the outer rendering is still reading. */
static void run_render_frame_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  define_getter(object, "x", make_getter(object, nested_record_thunk, "x"));
  scr_dyn_arr_push(a, object);
  scr_dyn_arr_push(b, tagged_object(2));
  scr_assert_record(a, b, "deepStrictEqual"); /* the record takes both */

  int before = getter_calls;
  scr_assert_deep_result(false, false, scr_str_new("", 0), false);
  CHECK(getter_calls > before);
  CHECK(takes_assertion_failure());
}

/* partialDeepStrictEqual: an enumerable getter in the first actual element
 * empties the expected array while that element compares equal. Node's walk
 * follows the live expected length and the comparison holds. */
static void run_partial_expected_emptied_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  define_getter(object, "x", make_getter(b, truncate_one_thunk, "x"));
  scr_dyn_arr_push(a, object); /* ownership moves */
  scr_dyn_arr_push(a, scr_dyn_new_num(2));
  scr_dyn_arr_push(a, scr_dyn_new_num(3));
  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_obj_set(expected, "x", 1, scr_dyn_new_num(1));
  scr_dyn_arr_push(b, expected);
  scr_dyn_arr_push(b, scr_dyn_new_num(2));

  int before = getter_calls;
  scr_assert_partial_deep_dyn(a, b, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_arr_length(b) == 0);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The same shape without the mutation: the ordered subsequence decides. */
static void run_partial_control_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "x", 1, scr_dyn_new_num(1));
  scr_dyn_arr_push(a, object);
  scr_dyn_arr_push(a, scr_dyn_new_num(2));
  scr_dyn_arr_push(a, scr_dyn_new_num(3));
  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_obj_set(expected, "x", 1, scr_dyn_new_num(1));
  scr_dyn_arr_push(b, expected);
  scr_dyn_arr_push(b, scr_dyn_new_num(2));

  scr_assert_partial_deep_dyn(a, b, NULL, false);
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The same getter emptying the ACTUAL array: the walk runs out of expected
 * positions to match and fails, as Node's does. */
static void run_partial_actual_emptied_case(void) {
  ScrDyn *a = scr_dyn_new_arr();
  ScrDyn *b = scr_dyn_new_arr();
  ScrDyn *object = scr_dyn_new_obj();
  define_getter(object, "x", make_getter(a, truncate_one_thunk, "x"));
  scr_dyn_arr_push(a, object); /* ownership moves */
  scr_dyn_arr_push(a, scr_dyn_new_num(2));
  scr_dyn_arr_push(a, scr_dyn_new_num(3));
  ScrDyn *expected = scr_dyn_new_obj();
  scr_dyn_obj_set(expected, "x", 1, scr_dyn_new_num(1));
  scr_dyn_arr_push(b, expected);
  scr_dyn_arr_push(b, scr_dyn_new_num(2));

  int before = getter_calls;
  scr_assert_partial_deep_dyn(a, b, NULL, false);
  CHECK(getter_calls > before);
  CHECK(scr_dyn_arr_length(a) == 0);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* A getter the sparse comparison runs changes the expected side's key set:
 * the walk compares two objects at key 2, and the actual object's `v` getter
 * deletes expected key 3 and adds key 4 with the value 30. Node snapshots
 * Object.keys(b) once, so the walk still visits key 3 — absent on the
 * expected side now, against the actual side's own undefined — and the pair
 * holds. A walk that re-enumerated the expected keys would visit key 4
 * instead and fail. Under the partial walker the same mutation must keep the
 * ordered subsequence on the snapshotted keys. */
static void run_sparse_key_shift_case(bool partial) {
  ScrDyn *a = scr_dyn_new_arr(); /* [{ v: 1 }, hole, { v: getter }, undefined] */
  ScrDyn *b = scr_dyn_new_arr(); /* [{ v: 1 }, hole, { v: 1 }, 20] */
  scr_dyn_arr_push(a, v_object(1));
  scr_dyn_arr_push_hole(a);
  ScrDyn *mutator = scr_dyn_new_obj();
  define_getter(mutator, "v", make_getter(b, shift_expected_key_thunk, "v"));
  scr_dyn_arr_push(a, mutator);                               /* ownership moves */
  scr_dyn_arr_push(a, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_arr_push(b, v_object(1));
  scr_dyn_arr_push_hole(b);
  scr_dyn_arr_push(b, v_object(1));
  scr_dyn_arr_push(b, scr_dyn_new_num(20));

  int before = getter_calls;
  if (partial)
    scr_assert_partial_deep_dyn(a, b, NULL, false);
  else
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
  /* One comparison of the two index-2 objects runs the getter once per
   * value read; the key set it leaves is indices 0, 2 and 4. */
  CHECK(getter_calls > before);
  CHECK(scr_dyn_arr_length(b) >= 5);
  CHECK(!scr_dyn_arr_has_index(b, 3));
  CHECK(!takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The sparse partial walk's expected named key outlives the property that
 * spelled it: the actual side's accessor for that key deletes the expected
 * side's property while the walk compares the snapshotted key, and the walk
 * then reads the expected side's value for it. The snapshot owns the key
 * bytes, so that read and the failure that follows touch no freed memory. The
 * expected property table is in dictionary mode and the key is longer than the
 * interned key slots, so the deleted entry held the only reference to its
 * bytes. Node reads the same keys from its Object.keys snapshot and fails the
 * comparison. */
static void run_partial_sparse_named_key_case(void) {
  ScrDyn *a = scr_dyn_new_arr(); /* [{ v: getter }, hole, 20], long key: accessor */
  ScrDyn *b = scr_dyn_new_arr(); /* [{ v: 1 }, hole, 20], long key: 1 */
  ScrDyn *actual = scr_dyn_new_obj();
  define_getter(actual, "v", make_getter(b, arm_named_key_thunk, "v"));
  scr_dyn_arr_push(a, actual); /* ownership moves */
  scr_dyn_arr_push_hole(a);
  scr_dyn_arr_push(a, scr_dyn_new_num(20));
  scr_dyn_arr_push(b, v_object(1));
  scr_dyn_arr_push_hole(b);
  scr_dyn_arr_push(b, scr_dyn_new_num(20));
  /* Dictionary mode first, so the expected entry owns the only reference to
   * the key bytes the snapshot has to keep. */
  if (b->v.arr.properties == NULL) b->v.arr.properties = scr_dyn_new_obj();
  scr_dyn_to_dictionary(b->v.arr.properties);
  define_array_property(b, owned_named_key, scr_dyn_new_num(1));
  define_array_getter(a, owned_named_key, make_getter(b, delete_armed_named_thunk, "get"));

  named_key_armed = false;
  int before = getter_calls;
  scr_assert_partial_deep_dyn(a, b, NULL, false);
  CHECK(getter_calls > before);
  CHECK(named_key_armed);
  /* The accessor ran during the sparse walk and removed the expected key. */
  CHECK(scr_dyn_obj_index_of(b->v.arr.properties, owned_named_key, OWNED_NAMED_KEY_LEN) == SIZE_MAX);
  CHECK(takes_assertion_failure());
  scr_dyn_release(a);
  scr_dyn_release(b);
}

/* The plain sparse shapes the partial walker must keep answering: a hole on
 * the expected side makes the rest an ordered subsequence over the two key
 * lists, so equal values pass and a different value fails. */
static void run_partial_sparse_cases(void) {
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(10));
    scr_dyn_arr_push(a, scr_dyn_new_num(20));
    scr_dyn_arr_push(a, scr_dyn_new_num(20));
    scr_dyn_arr_push(b, scr_dyn_new_num(10));
    scr_dyn_arr_push_hole(b);
    scr_dyn_arr_push(b, scr_dyn_new_num(variant == 0 ? 20 : 30));
    scr_assert_partial_deep_dyn(a, b, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }
}

/* The stored keys of a sparse array: present dense slots plus the own index
 * properties past them, holes contributing nothing and a named property
 * following the indices. Each verdict is Node's on the same shape. */
static void run_stored_key_cases(void) {
  /* Two holes among the stored elements: the same stored keys pass, a
   * differing far element fails, a missing named key fails, and an extra
   * named key fails through the sparse arm's key-count test even when every
   * index matches. */
  for (int variant = 0; variant < 4; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    set_array_length(a, 5);
    set_array_length(b, 5);
    set_index(a, 0, scr_dyn_new_num(1));
    set_index(a, 4, scr_dyn_new_num(2));
    set_index(b, 0, scr_dyn_new_num(1));
    set_index(b, 4, scr_dyn_new_num(variant == 1 ? 3 : 2));
    define_array_property(a, "n", scr_dyn_new_num(7));
    if (variant != 2) define_array_property(b, "n", scr_dyn_new_num(7));
    if (variant == 3) define_array_property(b, "extra", scr_dyn_new_num(1));
    CHECK(scr_dyn_arr_length(a) == 5);
    CHECK(a->v.arr.len == 5); /* the five slots exist; three are holes */
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* The same index stored twice (a dense slot and a shadowing table entry)
   * is one Object.keys key. A walk that counted both would read key lists of
   * different lengths here. */
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    set_array_length(a, 3);
    set_array_length(b, 3);
    set_index(a, 1, scr_dyn_new_num(5));
    set_index(b, 1, scr_dyn_new_num(5));
    if (variant == 0) define_array_property(a, "1", scr_dyn_new_num(5));
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* A non-enumerable index property is an own element the walk may compare
   * but no Object.keys key: one side carrying it adds no key to the
   * snapshot, so the pair stays equal. Node answers the same, and its
   * element loop stops at the first hole before that index either way. */
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    set_array_length(a, 3);
    set_array_length(b, 3);
    set_index(a, 1, scr_dyn_new_num(5));
    set_index(b, 1, scr_dyn_new_num(5));
    define_hidden_array_property(a, "2", scr_dyn_new_num(7));
    if (variant == 0) define_hidden_array_property(b, "2", scr_dyn_new_num(7));
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }
}

#ifdef SCR_JS_OBJECT_MODEL
/* ── a logical length far past the stored elements ────────────────────────
 * `const a = []; a.length = 1e9; a[0] = 1; a[999999999] = 2;` stores two
 * elements and no hole run: the far index is an own property of the array,
 * and the length is only the array's `length`. Object.keys(a) answers
 * ['0', '999999999'], and every verdict below is the pinned Node release's on
 * that pair. Enumerating the stored keys must cost them, not the logical
 * length: the scan these cases replace would step a billion absent indices
 * for each count and each fill. */
#define HUGE_ARRAY_LENGTH 1000000000.0
#define HUGE_ARRAY_LAST ((size_t)999999999)
/* Generous for a sanitizer build; a logical-length scan costs far more. */
#define SPARSE_BUDGET_MS 2000.0

/* Milliseconds between two readings of the wall clock, for the cases' cost
 * bound: generous next to what a sanitizer build needs, far below what a
 * walk of the hole run would take. */
static double elapsed_ms(struct timespec start, struct timespec end) {
  return (double)(end.tv_sec - start.tv_sec) * 1000.0 +
         (double)(end.tv_nsec - start.tv_nsec) / 1e6;
}

/* The pair's actual side: 1 at index 0 and 2 at the last index, length 1e9. */
static ScrDyn *huge_sparse_array(void) {
  ScrDyn *arr = scr_dyn_new_arr();
  set_index(arr, 0, scr_dyn_new_num(1));
  set_index(arr, HUGE_ARRAY_LAST, scr_dyn_new_num(2));
  return arr;
}

static void run_huge_sparse_cases(void) {
  struct timespec start, end;

  /* The stored shape: two elements, a dense prefix of one slot, and the
   * array's own length far past both. The far element is an own property of
   * the array under its index spelling, so the read reaches it. */
  {
    ScrDyn *a = huge_sparse_array();
    CHECK(scr_dyn_arr_length(a) == HUGE_ARRAY_LENGTH);
    CHECK(a->v.arr.len == 1);
    CHECK(scr_dyn_arr_has_index(a, 0));
    ScrDyn *last = scr_dyn_arr_at(a, (double)HUGE_ARRAY_LAST);
    CHECK(last != NULL && last->kind == SCR_DYN_NUM && last->v.num == 2);
    scr_dyn_release(last);
    scr_dyn_release(a);
  }

  /* Two equal pairs hold, and the walk costs the stored keys. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *b = huge_sparse_array();
    timespec_get(&start, TIME_UTC);
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(!takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* A differing far element fails, and reporting it also costs the stored
   * keys. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *b = huge_sparse_array();
    set_index(b, HUGE_ARRAY_LAST, scr_dyn_new_num(3));
    timespec_get(&start, TIME_UTC);
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* The expected side missing the far element keeps the length, so the key
   * lists differ. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *b = scr_dyn_new_arr();
    set_array_length(b, HUGE_ARRAY_LENGTH);
    set_index(b, 0, scr_dyn_new_num(1));
    timespec_get(&start, TIME_UTC);
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* An extra named property on the expected side: the named pass matches, so
   * the sparse arm's key count decides, and it counts the named key without
   * walking the length. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *b = huge_sparse_array();
    define_array_property(b, "extra", scr_dyn_new_num(1));
    timespec_get(&start, TIME_UTC);
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* The loose walk over the same pair. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *b = huge_sparse_array();
    timespec_get(&start, TIME_UTC);
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(!takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* partialDeepStrictEqual matches by value sequence: [1] and [1, 2] are
   * subsequences of the stored values, [2, 1] is not, and the expected
   * length never makes the walk read the hole run. */
  {
    ScrDyn *a = huge_sparse_array();
    ScrDyn *one = scr_dyn_new_arr();
    scr_dyn_arr_push(one, scr_dyn_new_num(1));
    timespec_get(&start, TIME_UTC);
    scr_assert_partial_deep_dyn(a, one, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(!takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(one);

    ScrDyn *both = scr_dyn_new_arr();
    scr_dyn_arr_push(both, scr_dyn_new_num(1));
    scr_dyn_arr_push(both, scr_dyn_new_num(2));
    timespec_get(&start, TIME_UTC);
    scr_assert_partial_deep_dyn(a, both, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(!takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(both);

    ScrDyn *reversed = scr_dyn_new_arr();
    scr_dyn_arr_push(reversed, scr_dyn_new_num(2));
    scr_dyn_arr_push(reversed, scr_dyn_new_num(1));
    timespec_get(&start, TIME_UTC);
    scr_assert_partial_deep_dyn(a, reversed, NULL, false);
    timespec_get(&end, TIME_UTC);
    CHECK(takes_assertion_failure());
    CHECK(elapsed_ms(start, end) < SPARSE_BUDGET_MS);
    scr_dyn_release(reversed);

    scr_dyn_release(a);
  }
}
#endif /* SCR_JS_OBJECT_MODEL */

/* The ordinary shapes the array arm must keep answering: named properties,
 * nested arrays, null and undefined elements, holes, and the partial
 * subsequence walk. Each verdict is Node's on the same input. */
static void run_plain_semantics_cases(void) {
  /* Named properties on arrays: equal sets pass, differing or extra keys
   * fail. */
  for (int variant = 0; variant < 3; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push(a, scr_dyn_new_num(2));
    scr_dyn_arr_push(b, scr_dyn_new_num(1));
    scr_dyn_arr_push(b, scr_dyn_new_num(2));
    if (variant == 0) {
      define_array_property(a, "n", scr_dyn_new_num(7));
      define_array_property(b, "n", scr_dyn_new_num(7));
    } else if (variant == 1) {
      define_array_property(a, "n", scr_dyn_new_num(7));
      define_array_property(b, "n", scr_dyn_new_num(8));
    } else {
      define_array_property(a, "n", scr_dyn_new_num(7));
    }
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* Nested arrays. */
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *inner_a = scr_dyn_new_arr();
    ScrDyn *inner_b = scr_dyn_new_arr();
    scr_dyn_arr_push(inner_a, scr_dyn_new_num(2));
    scr_dyn_arr_push(inner_b, scr_dyn_new_num(variant == 0 ? 2 : 3));
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push(a, inner_a);
    scr_dyn_arr_push(b, scr_dyn_new_num(1));
    scr_dyn_arr_push(b, inner_b);
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* An expected null element matches anything under the loose walk only. */
  {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push(b, scr_dyn_new_null());
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* A null actual element matches an expected undefined under the loose
   * walk. */
  {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_null());
    scr_dyn_arr_push(b, scr_dyn_retain(scr_dyn_undefined()));
    scr_assert_loose_deep_dyn(a, b, false, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* An explicit undefined on both sides is equal in strict mode. */
  {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_retain(scr_dyn_undefined()));
    scr_dyn_arr_push(b, scr_dyn_retain(scr_dyn_undefined()));
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* The same hole on both sides is equal; a trailing hole against a shorter
   * array is not (the lengths differ). */
  for (int variant = 0; variant < 2; variant++) {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push_hole(a);
    scr_dyn_arr_push(a, scr_dyn_new_num(3));
    scr_dyn_arr_push(b, scr_dyn_new_num(1));
    if (variant == 0) {
      scr_dyn_arr_push_hole(b);
      scr_dyn_arr_push(b, scr_dyn_new_num(3));
    } else {
      /* The same values without the hole: one element shorter. */
      scr_dyn_arr_push(b, scr_dyn_new_num(3));
    }
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure() == (variant != 0));
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* Empty arrays. */
  {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_arr_push(b, scr_dyn_new_num(1));
    scr_assert_eq_dyn(a, b, false, true, NULL, false);
    CHECK(takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }

  /* partialDeepStrictEqual: an ordered subsequence of the expected values
   * holds, a different order does not, and objects compare their expected
   * keys. */
  {
    ScrDyn *a = scr_dyn_new_arr();
    ScrDyn *b = scr_dyn_new_arr();
    scr_dyn_arr_push(a, scr_dyn_new_num(1));
    scr_dyn_arr_push(a, scr_dyn_new_num(2));
    scr_dyn_arr_push(a, scr_dyn_new_num(3));
    scr_dyn_arr_push(b, scr_dyn_new_num(2));
    scr_dyn_arr_push(b, scr_dyn_new_num(3));
    scr_assert_partial_deep_dyn(a, b, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(b);

    ScrDyn *reversed = scr_dyn_new_arr();
    scr_dyn_arr_push(reversed, scr_dyn_new_num(3));
    scr_dyn_arr_push(reversed, scr_dyn_new_num(2));
    scr_assert_partial_deep_dyn(a, reversed, NULL, false);
    CHECK(takes_assertion_failure());
    scr_dyn_release(reversed);
    scr_dyn_release(a);
  }
  {
    ScrDyn *a = scr_dyn_new_obj();
    ScrDyn *b = scr_dyn_new_obj();
    scr_dyn_obj_set(a, "a", 1, scr_dyn_new_num(1));
    scr_dyn_obj_set(a, "b", 1, scr_dyn_new_num(2));
    scr_dyn_obj_set(b, "b", 1, scr_dyn_new_num(2));
    scr_assert_partial_deep_dyn(a, b, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }
  {
    ScrDyn *a = scr_dyn_new_obj();
    ScrDyn *b = scr_dyn_new_obj();
    ScrDyn *xs = scr_dyn_new_arr();
    scr_dyn_arr_push(xs, scr_dyn_new_num(1));
    scr_dyn_arr_push(xs, scr_dyn_new_num(2));
    scr_dyn_arr_push(xs, scr_dyn_new_num(3));
    ScrDyn *want = scr_dyn_new_arr();
    scr_dyn_arr_push(want, scr_dyn_new_num(2));
    scr_dyn_obj_set(a, "xs", 2, xs);
    scr_dyn_obj_set(b, "xs", 2, want);
    scr_assert_partial_deep_dyn(a, b, NULL, false);
    CHECK(!takes_assertion_failure());
    scr_dyn_release(a);
    scr_dyn_release(b);
  }
}

int main(void) {
  run_crossing_case(false, false); /* strict: the expected array is emptied */
  run_crossing_case(false, true);  /* strict: the actual array is emptied */
  run_crossing_case(true, false);  /* loose: the expected array is emptied */
  run_crossing_case(true, true);   /* loose: the actual array is emptied */
  run_equal_control(false);
  run_equal_control(true);
  run_append_case();
  run_hole_vs_undefined_case(false);
  run_hole_vs_undefined_case(true);
  run_named_order_case();
  run_object_entry_case();
  run_inherited_counterpart_case();
  run_object_actual_later_key_delete_case(false);
  run_object_actual_later_key_delete_case(true);
  run_object_expected_later_key_delete_case(false);
  run_object_expected_later_key_delete_case(true);
  run_object_added_key_case(false);
  run_object_added_key_case(true);
  run_array_expected_named_key_delete_case(false);
  run_array_expected_named_key_delete_case(true);
  run_render_case();
  run_render_frame_case();
  run_partial_object_later_key_delete_case();
  for (int loose = 0; loose < 2; loose++) {
    for (int partial = 0; partial < 2; partial++) {
      if (partial && loose) continue; /* the partial walk is one mode */
      run_expected_undefined_delete_case(loose, partial);
      run_actual_undefined_delete_case(loose, partial);
      run_expected_inherited_delete_case(loose, partial, true);
      run_expected_inherited_delete_case(loose, partial, false);
      run_array_named_expected_undefined_delete_case(loose, partial);
      run_array_named_actual_undefined_delete_case(loose, partial);
      run_key_order_split_case(loose, partial, false);
      run_key_order_split_case(loose, partial, true);
      run_numeric_key_order_case(loose, partial);
    }
  }
  run_partial_expected_emptied_case();
  run_partial_control_case();
  run_partial_actual_emptied_case();
  run_sparse_key_shift_case(false);
  run_sparse_key_shift_case(true);
  run_partial_sparse_named_key_case();
  run_partial_sparse_cases();
  run_stored_key_cases();
#ifdef SCR_JS_OBJECT_MODEL
  run_huge_sparse_cases();
#endif
  run_plain_semantics_cases();

  if (failures != 0) {
    fprintf(stderr, "%d assertion(s) failed\n", failures);
    return 1;
  }
  printf("assert deep-eq mutation checks passed\n");
  return 0;
}
