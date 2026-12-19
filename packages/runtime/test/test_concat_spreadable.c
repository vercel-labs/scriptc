/* concat's IsConcatSpreadable decision over a live array capsule.
 *
 * `T[].concat(value)` with a checked-dynamic value decides the spread of that
 * value with the specification's IsConcatSpreadable: an object reads
 * @@isConcatSpreadable through [[Get]] and ToBoolean decides, and an absent
 * symbol leaves it to IsArray. The read passes the value itself as the
 * receiver, so a getter that decides on what it was called on sees the array
 * the program holds even when the value is a live capsule, whose snapshot is
 * a separate, detached view.
 *
 * The fixture builds the capsule a compiled program boxes an array into (its
 * snapshot adapter and per-element hooks), installs the symbol as an
 * accessor, a data property or nothing, and reports the receiver each getter
 * ran with and the decision. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;
/* The receiver the last getter ran with (+1), and what the shared getter
 * answers. */
static ScrDyn *last_receiver;
static bool getter_answer = true;

static void check(bool ok, const char *name) {
  if (ok) return;
  failures++;
  fprintf(stderr, "FAIL %s\n", name);
}

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

static ScrDyn *spread_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  if (last_receiver) scr_dyn_release(last_receiver);
  last_receiver = scr_dyn_this_get();
  return scr_dyn_new_bool(getter_answer);
}

static ScrDyn *throwing_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  static const char message[] = "spread getter threw";
  (void)closure;
  (void)args;
  (void)argc;
  if (last_receiver) scr_dyn_release(last_receiver);
  last_receiver = scr_dyn_this_get();
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "()", name);
}

/* The live array capsule a compiled program boxes `[a, b]` into: the snapshot
 * adapter builds the same fresh array a copy would, and the bound element
 * hooks read the native array in place. */
static ScrDyn *live_array_materialize(void *value) {
  ScrArr *arr = value;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < arr->len; i++)
    scr_dyn_arr_push(view, scr_dyn_new_num(scr_arr_get_f64(arr, (double)i)));
  return view;
}

static ScrDyn *live_array_get(void *value, double index) {
  return scr_dyn_new_num(scr_arr_get_f64(value, index));
}

static bool live_array_set(void *value, double index, const ScrDyn *element) {
  if (element->kind != SCR_DYN_NUM) return false;
  scr_arr_set_f64(value, index, element->v.num);
  return true;
}

static const ScrDynTypedArrayOps live_array_ops = { live_array_get, live_array_set };

static ScrDyn *live_array(double first, double second) {
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 2);
  scr_arr_push_f64(arr, first);
  scr_arr_push_f64(arr, second);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v,
      "array<f64>", 10, live_array_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &live_array_ops);
  scr_arr_release_v(arr);
  return capsule;
}

/* A capsule of an ordinary object: it is not an array, so an absent symbol
 * leaves it unspread. */
static ScrDyn *object_materialize(void *value) {
  (void)value;
  return scr_dyn_new_obj();
}

static ScrDyn *object_capsule(void) {
  ScrDyn *source = text_value("not an array");
  ScrDyn *capsule = scr_dyn_new_typed_ref(source, scr_dyn_retain_v, scr_dyn_release_v,
      "object:test", 11, object_materialize, NULL);
  scr_dyn_release(source);
  return capsule;
}

/* The well-known symbol as a property key (+1). */
static ScrDyn *spread_key(void) {
  ScrStr *name = scr_str_new("isConcatSpreadable", 18);
  ScrSym *symbol = scr_sym_well_known(name);
  scr_str_release(name);
  ScrDyn *key = scr_dyn_new_symbol(symbol);
  scr_sym_release(symbol);
  return key;
}

/* Defines `key` on `target` from a descriptor, as Object.defineProperty does:
 * on a capsule the definition lands on its view. */
static void define_symbol(ScrDyn *target, ScrDyn *descriptor) {
  ScrDyn *key = spread_key();
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  check(defined != NULL, "symbol definition lands");
  if (defined) scr_dyn_release(defined);
  scr_dyn_release(key);
}

static void define_accessor(ScrDyn *target, ScrDynThunk getter) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_value(getter, "get"));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  define_symbol(target, descriptor);
  scr_dyn_release(descriptor);
}

static void define_value(ScrDyn *target, ScrDyn *value) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, value);
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  define_symbol(target, descriptor);
  scr_dyn_release(descriptor);
}

/* The receiver the last getter ran with, named against the capsule and its
 * snapshot; "-" when no getter ran. */
static const char *receiver_name(const ScrDyn *capsule) {
  if (!last_receiver) return "-";
  if (last_receiver == capsule) return "capsule";
  ScrDyn *view = capsule->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(capsule) : NULL;
  const char *name = view && last_receiver == view ? "view" : "other";
  if (view) scr_dyn_release(view);
  return name;
}

static void report(const char *name, ScrDyn *value, bool spread) {
  printf("%s receiver=%s spread=%d\n", name, receiver_name(value), (int)spread);
  if (last_receiver) {
    scr_dyn_release(last_receiver);
    last_receiver = NULL;
  }
}

int main(void) {
  scr_init();

  /* A live array capsule carries the symbol a program installed: the getter
   * runs with the capsule, whose elements and length are the live array's,
   * and its answer decides the spread. */
  ScrDyn *capsule = live_array(1, 2);
  define_accessor(capsule, spread_getter);
  report("live-array getter-true", capsule, scr_dyn_concat_spreadable(capsule));
  scr_dyn_release(capsule);

  /* No symbol at all: IsArray decides, and a live array is an array even
   * though its snapshot is what the symbol read sees. */
  capsule = live_array(1, 2);
  report("live-array no-symbol", capsule, scr_dyn_concat_spreadable(capsule));
  scr_dyn_release(capsule);

  /* The getter's answer is ToBoolean'd, so an accessor answering false keeps
   * the array out. */
  capsule = live_array(1, 2);
  getter_answer = false;
  define_accessor(capsule, spread_getter);
  report("live-array getter-false", capsule, scr_dyn_concat_spreadable(capsule));
  getter_answer = true;
  scr_dyn_release(capsule);

  /* An own data property is not a getter: it decides without running code. */
  capsule = live_array(1, 2);
  define_value(capsule, scr_dyn_new_bool(true));
  report("live-array data-true", capsule, scr_dyn_concat_spreadable(capsule));
  scr_dyn_release(capsule);

  /* A getter that throws leaves the exception pending and answers false. */
  capsule = live_array(1, 2);
  define_accessor(capsule, throwing_getter);
  bool spread = scr_dyn_concat_spreadable(capsule);
  bool pending = scr_exc_pending();
  report("live-array getter-throws", capsule, spread);
  printf("live-array getter-throws pending=%d\n", (int)pending);
  if (pending) scr_exc_clear();
  scr_dyn_release(capsule);

  /* A capsule of an ordinary object is no array, so an absent symbol leaves
   * it unspread. */
  capsule = object_capsule();
  report("object-capsule no-symbol", capsule, scr_dyn_concat_spreadable(capsule));
  scr_dyn_release(capsule);

  /* A checked-dynamic object that is not a capsule reads the symbol it
   * carries. */
  ScrDyn *array_like = scr_dyn_new_obj();
  scr_dyn_obj_set(array_like, "0", 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(array_like, "length", 6, scr_dyn_new_num(1));
  define_value(array_like, scr_dyn_new_bool(true));
  report("array-like data-true", array_like, scr_dyn_concat_spreadable(array_like));
  scr_dyn_release(array_like);

  /* A primitive never spreads, whatever its prototype carries. */
  ScrDyn *number = scr_dyn_new_num(7);
  report("number", number, scr_dyn_concat_spreadable(number));
  scr_dyn_release(number);

  if (last_receiver) scr_dyn_release(last_receiver);
  if (failures != 0) {
    fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  printf("concat spreadable checks passed\n");
  return 0;
}
