/* The Node-API host's element reads over a checked record. An addon's
 * napi_get_element reads an index property, and a compiled record reaches the
 * addon as a capsule over its native storage, which holds no array. Run by
 * napi-elements.test.ts.
 *
 * The unit is included rather than linked so the checks can build a record
 * capsule directly. Built with the RC audit, so a clean exit also proves the
 * capsule releases everything it holds. */
#include "../src/scr_napi.c"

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

/* A record's native storage. The first field is a double whose low 32 bits
 * are not zero: a reader that treated the storage as an array would take
 * them for the array's length and read elements no allocation holds. */
typedef struct {
  size_t rc;
  double first;
  double second;
} TestRecord;

static void *record_retain(void *value) {
  TestRecord *rec = value;
  rec->rc++;
  return rec;
}

static void record_release(void *value) {
  TestRecord *rec = value;
  if (--rec->rc == 0) free(rec);
}

static ScrDyn *record_materialize(void *value) {
  TestRecord *rec = value;
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "0", 1, scr_dyn_new_num(rec->first));
  scr_dyn_obj_set(view, "1", 1, scr_dyn_new_num(rec->second));
  return view;
}

static bool record_has(void *value, size_t index) {
  (void)value;
  return index < 2;
}

static ScrDyn *record_get(void *value, size_t index) {
  TestRecord *rec = value;
  return scr_dyn_new_num(index == 0 ? rec->first : rec->second);
}

/* An env with one handle scope open, the way the loader hands one to an
 * addon's init. */
static ScrNapiEnv *open_env(void) {
  ScrNapiEnv *env = scr_napi_env_new(NULL, 9);
  if (env == NULL) return NULL;
  if (scr_napi_open_outer_scope((napi_env)env) == NULL) return NULL;
  return env;
}

static void close_env(ScrNapiEnv *env) {
  while (env->scope_top != NULL) scr_napi_close_scope(env, env->scope_top);
}

/* A record's index is a property, so each read answers the field at that
 * index and an index past the fields answers undefined. */
static void check_record_elements(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens with a handle scope");
  if (env == NULL) return;
  ScrStr *names[2] = { scr_str_new("0", 1), scr_str_new("1", 1) };
  const ScrDynTypedRecordOps ops = { 2, names, record_has, record_get };
  TestRecord *rec = (TestRecord *)calloc(1, sizeof *rec);
  rec->rc = 1;
  rec->first = 1.1;
  rec->second = 2.2;
  ScrDyn *capsule = scr_dyn_new_typed_ref(rec, record_retain, record_release, "record:t", 8,
                                          record_materialize, NULL);
  scr_dyn_typed_ref_bind_record(capsule, &ops);

  napi_value element = NULL;
  double value = 0;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 0, &element) == napi_ok,
        "an element read of a record answers ok");
  check(napi_get_value_double((napi_env)env, element, &value) == napi_ok && value == 1.1,
        "an element read of a record answers the field at that index");
  element = NULL;
  value = 0;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 1, &element) == napi_ok,
        "a second element read of a record answers ok");
  check(napi_get_value_double((napi_env)env, element, &value) == napi_ok && value == 2.2,
        "a second element read of a record answers its field");

  element = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 5, &element) == napi_ok,
        "an element read past a record's fields answers ok");
  napi_valuetype type = napi_undefined;
  if (element != NULL) napi_typeof((napi_env)env, element, &type);
  check(element != NULL && type == napi_undefined,
        "an element read past a record's fields answers undefined");

  close_env(env);
  scr_dyn_release(capsule);
  scr_str_release(names[0]);
  scr_str_release(names[1]);
}

/* A sparse compiled array reaches an addon as a capsule over its native
 * array: every index is a hole. An addon walking it reads one hole per index,
 * and each of those answers undefined without rebuilding the capsule's
 * snapshot; rebuilding it per hole made the walk quadratic in the length. */
static size_t sparse_materializations;

static ScrDyn *sparse_materialize(void *value) {
  sparse_materializations++;
  ScrArr *arr = value;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < arr->len; i++) scr_dyn_arr_push_hole(view);
  return view;
}

static ScrDyn *sparse_element(void *arr, double index) {
  (void)arr;
  (void)index;
  return NULL; /* every element is a hole */
}

static bool sparse_set(void *arr, double index, const ScrDyn *value) {
  (void)arr;
  (void)index;
  (void)value;
  return false;
}

static const ScrDynTypedArrayOps sparse_ops = { sparse_element, sparse_set };

static void check_sparse_array_walk(void) {
  enum { LENGTH = 512 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the sparse array");
  if (env == NULL) return;
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 0);
  scr_arr_set_len(arr, LENGTH);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>", 10,
                                          sparse_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &sparse_ops);
  sparse_materializations = 0;

  bool all_undefined = true;
  for (uint32_t i = 0; i < LENGTH; i++) {
    napi_value element = NULL;
    if (napi_get_element((napi_env)env, (napi_value)capsule, i, &element) != napi_ok) {
      all_undefined = false;
      break;
    }
    napi_valuetype type = napi_undefined;
    if (element != NULL) napi_typeof((napi_env)env, element, &type);
    if (element == NULL || type != napi_undefined) all_undefined = false;
  }
  check(all_undefined, "every hole of a sparse array answers undefined");
  check(sparse_materializations == 0, "walking a sparse array builds no snapshot");

  napi_value named = NULL;
  check(napi_get_named_property((napi_env)env, (napi_value)capsule, "7", &named) == napi_ok,
        "a named index read of a sparse array answers ok");
  check(sparse_materializations == 0, "a named index read builds no snapshot");

  close_env(env);
  scr_dyn_release(capsule);
}

/* The same sparse capsule after the addon enumerated it: the enumeration
 * builds the snapshot, and every hole read after it must answer from what is
 * there — the view and the effective prototype — instead of rebuilding the
 * snapshot per hole, which made the walk quadratic once an addon had listed
 * the properties first. */
static void check_sparse_walk_after_enumeration(void) {
  enum { LENGTH = 512 } ;
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the enumerated sparse array");
  if (env == NULL) return;
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 0);
  scr_arr_set_len(arr, LENGTH);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>", 10,
                                          sparse_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &sparse_ops);
  sparse_materializations = 0;

  napi_value names = NULL;
  check(napi_get_property_names((napi_env)env, (napi_value)capsule, &names) == napi_ok,
        "the sparse array enumerates its properties");
  size_t enumerated = sparse_materializations;

  bool all_undefined = true;
  for (uint32_t i = 0; i < LENGTH; i++) {
    napi_value element = NULL;
    if (napi_get_element((napi_env)env, (napi_value)capsule, i, &element) != napi_ok) {
      all_undefined = false;
      break;
    }
    napi_valuetype type = napi_undefined;
    if (element != NULL) napi_typeof((napi_env)env, element, &type);
    if (element == NULL || type != napi_undefined) all_undefined = false;
  }
  check(all_undefined, "every hole of the enumerated array answers undefined");
  check(sparse_materializations == enumerated,
        "reading a hole of an enumerated sparse array rebuilds no snapshot");

  close_env(env);
  scr_dyn_release(capsule);
}

/* An array the program gave a prototype of its own answers an index from that
 * prototype: the hole read must consult it, and an index getter there runs for
 * the array (the receiver the read passes). A fast path that only checked the
 * array's own state answered undefined and skipped the getter. */
static ScrDyn *override_index_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(42);
}

static void check_prototype_index(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the overridden array");
  if (env == NULL) return;
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 0);
  scr_arr_set_len(arr, 2);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>", 10,
                                          sparse_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &sparse_ops);
  ScrDyn *prototype = scr_dyn_new_obj();
  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), override_index_getter, 0, "()", "get 0");
  /* The accessor takes ownership of the getter and the setter. */
  scr_dyn_obj_set_accessor(prototype, "0", 1, getter, NULL);
  scr_arr_set_prototype_override(arr, prototype);
  scr_dyn_release(prototype);
  sparse_materializations = 0;

  napi_value element = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 0, &element) == napi_ok,
        "the overridden array answers an index read");
  double value = -1;
  if (element != NULL) napi_get_value_double((napi_env)env, element, &value);
  check(value == 42, "an inherited index getter answers a hole instead of undefined");

  napi_value named = NULL;
  check(napi_get_named_property((napi_env)env, (napi_value)capsule, "0", &named) == napi_ok,
        "a named index read of the overridden array answers ok");
  value = -1;
  if (named != NULL) napi_get_value_double((napi_env)env, named, &value);
  check(value == 42, "the named index read reaches the inherited getter too");
  check(sparse_materializations == 0, "an inherited index answers without a snapshot");

  close_env(env);
  scr_dyn_release(capsule);
}


/* The live array's element is what an index read answers, even after the
 * program deleted it: the snapshot the capsule built earlier still holds the
 * deleted value, and answering from it brought the value back. A hole then
 * resolves through the prototype chain, which below answers undefined. */
static ScrDyn *values_materialize(void *value) {
  ScrArr *arr = value;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < arr->len; i++) {
    if (!scr_arr_has(arr, (double)i)) {
      scr_dyn_arr_push_hole(view);
      continue;
    }
    scr_dyn_arr_push(view, scr_dyn_new_num(scr_arr_get_f64(arr, (double)i)));
  }
  return view;
}

static ScrDyn *values_element(void *arr, double index) {
  if (index < 0 || !scr_arr_has((const ScrArr *)arr, index)) return NULL;
  return scr_dyn_new_num(scr_arr_get_f64((ScrArr *)arr, index));
}

static bool values_set(void *arr, double index, const ScrDyn *value) {
  (void)arr;
  (void)index;
  (void)value;
  return false;
}

static void check_deleted_element_after_enumeration(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the redacted array");
  if (env == NULL) return;
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 0);
  scr_arr_set_len(arr, 4);
  scr_arr_set_f64(arr, 0, 1.5);
  scr_arr_set_f64(arr, 1, 2.5);
  scr_arr_set_f64(arr, 2, 3.5);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>", 10,
                                          values_materialize, NULL);
  static const ScrDynTypedArrayOps values_ops = { values_element, values_set };
  scr_dyn_typed_ref_bind_array(capsule, &values_ops);

  /* The addon enumerates the keys first, which builds and keeps the
   * snapshot the reads below would otherwise answer from. */
  napi_value names = NULL;
  check(napi_get_property_names((napi_env)env, (napi_value)capsule, &names) == napi_ok,
        "the addon enumerates the array's keys");

  /* The program redacts elements natively while the capsule stays alive. */
  check(scr_arr_delete(arr, 0), "the program deletes the first element");
  check(scr_arr_delete(arr, 1), "the program deletes the second element");

  napi_value element = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 0, &element) == napi_ok,
        "the redacted index still reads");
  napi_valuetype type = napi_number;
  if (element != NULL) napi_typeof((napi_env)env, element, &type);
  check(element != NULL && type == napi_undefined,
        "a deleted element does not come back from the enumerated snapshot");

  napi_value kept = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 2, &kept) == napi_ok,
        "an element the program kept still reads");
  double value = -1;
  if (kept != NULL) napi_get_value_double((napi_env)env, kept, &value);
  check(value == 3.5, "a kept element answers its own value");

  close_env(env);
  scr_dyn_release(capsule);
}

/* After the delete, a missing index resolves through the array's current
 * prototype chain: the getter the program installed there answers it, not
 * the undefined the removed element would leave. */
static void check_deleted_element_reaches_the_prototype(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the redacted array's prototype");
  if (env == NULL) return;
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 0);
  scr_arr_set_len(arr, 2);
  scr_arr_set_f64(arr, 0, 7.5);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>", 10,
                                          values_materialize, NULL);
  static const ScrDynTypedArrayOps values_ops = { values_element, values_set };
  scr_dyn_typed_ref_bind_array(capsule, &values_ops);
  ScrDyn *prototype = scr_dyn_new_obj();
  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), override_index_getter, 0, "()", "get 0");
  scr_dyn_obj_set_accessor(prototype, "0", 1, getter, NULL);
  scr_arr_set_prototype_override(arr, prototype);
  scr_dyn_release(prototype);

  napi_value names = NULL;
  check(napi_get_property_names((napi_env)env, (napi_value)capsule, &names) == napi_ok,
        "the addon enumerates the overridden array");
  check(scr_arr_delete(arr, 0), "the program deletes the overridden element");

  napi_value element = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 0, &element) == napi_ok,
        "the deleted index reads through the prototype");
  double value = -1;
  if (element != NULL) napi_get_value_double((napi_env)env, element, &value);
  check(value == 42, "the prototype's index getter answers the deleted element");

  close_env(env);
  scr_dyn_release(capsule);
}

int main(void) {
  check_record_elements();
  check_sparse_array_walk();
  check_sparse_walk_after_enumeration();
  check_prototype_index();
  check_deleted_element_after_enumeration();
  check_deleted_element_reaches_the_prototype();
  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
