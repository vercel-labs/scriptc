/* The Node-API host's own C contract, run without an addon: the reads a
 * program's values answer, and the disposal work a collection owes the
 * references, wraps and type tags an addon left behind. Run by napi.test.ts.
 * The unit is included rather than linked so a check can open an env and
 * read the observer lists the host keeps.
 *
 * Built with the RC audit, so a clean exit also proves the ring the checks
 * collect releases everything it held, and with the SCR_JS_OBJECT_MODEL
 * build every addon program links. */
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

/* The view a compiled `number[]` value builds from its native array:
 * element hooks answer reads and writes, and the whole array is rebuilt only
 * when the view is wanted. */
static ScrDyn *array_view_materialize(void *value) {
  ScrArr *arr = value;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < arr->len; i++) {
    if (scr_arr_has_states(arr) && scr_arr_state(arr, (double)i) != (double)SCR_ARR_VALUE)
      scr_dyn_arr_push_hole(view);
    else
      scr_dyn_arr_push(view, scr_dyn_new_num(scr_arr_get_f64(arr, (double)i)));
  }
  return view;
}

static ScrDyn *array_view_get(void *arr, double index) {
  return scr_dyn_new_num(scr_arr_get_f64(arr, index));
}

static bool array_view_set(void *arr, double index, const ScrDyn *value) {
  if (value->kind != SCR_DYN_NUM) return false;
  scr_arr_set_f64(arr, index, value->v.num);
  return true;
}

static const ScrDynTypedArrayOps array_view_ops = { array_view_get, array_view_set };

/* A one-element array whose prototype is a plain object holding index 2:
 * the index reaches the array only through that prototype, as the driver's
 * `tailed` fixture does. */
static ScrDyn *tailed_array(napi_env env, napi_value *prototype) {
  napi_create_object(env, prototype);
  napi_value text = NULL;
  napi_create_string_utf8(env, "proto-two", 9, &text);
  napi_set_element(env, *prototype, 2, text);

  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 1);
  scr_arr_push_f64(arr, 1);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>",
                                          10, array_view_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &array_view_ops);
  ScrDyn *proto = (ScrDyn *)*prototype;
  scr_dyn_retain(proto);
  scr_dyn_set_prototype(capsule, proto);
  scr_dyn_release(proto);
  return capsule;
}

static bool reads_text(napi_env env, napi_value value, const char *want) {
  napi_valuetype type = napi_undefined;
  napi_typeof(env, value, &type);
  if (type != napi_string) return false;
  char buf[32] = {0};
  size_t written = 0;
  napi_get_value_string_utf8(env, value, buf, sizeof buf, &written);
  return strcmp(buf, want) == 0;
}

/* An element read of an index the array holds only on its prototype answers
 * that index, and a keyed read of the same index spells it as a string. */
static void check_prototype_index_reads(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens with a handle scope");
  if (env == NULL) return;
  napi_value prototype = NULL;
  ScrDyn *capsule = tailed_array((napi_env)env, &prototype);

  napi_value element = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 2, &element) == napi_ok,
        "an element read of an inherited index answers ok");
  check(reads_text((napi_env)env, element, "proto-two"),
        "an element read answers the index the array's prototype holds");

  napi_value key = NULL;
  napi_create_string_utf8((napi_env)env, "2", 1, &key);
  napi_value named = NULL;
  check(napi_get_property((napi_env)env, (napi_value)capsule, key, &named) == napi_ok,
        "a keyed read of an inherited index answers ok");
  check(reads_text((napi_env)env, named, "proto-two"),
        "a keyed read answers the index the array's prototype holds");

  close_env(env);
  scr_dyn_release(capsule);
}

/* A garbage ring: two objects that hold each other and nothing else. */
static void ring_next(ScrDyn *from, ScrDyn *to) {
  scr_dyn_obj_set(from, "next", 4, scr_dyn_retain(to));
}

static void *finalized_data;
static int finalize_calls;

static void ring_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  finalized_data = data;
  finalize_calls++;
}

/* A collection of an unreachable ring drops the weak reference, the wrap and
 * the type tag the ring's objects held, so no later read answers an address
 * the allocator owns again. */
static void check_collection_clears_state(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the ring");
  if (env == NULL) return;
  napi_value a = NULL, b = NULL;
  check(napi_create_object((napi_env)env, &a) == napi_ok &&
            napi_create_object((napi_env)env, &b) == napi_ok,
        "the ring's two objects are created");
  ring_next((ScrDyn *)a, (ScrDyn *)b);
  ring_next((ScrDyn *)b, (ScrDyn *)a);

  static int native_object;
  napi_type_tag tag = { UINT64_C(0x1111222233334444), UINT64_C(0x5555666677778888) };
  napi_ref weak_ref = NULL;
  check(napi_create_reference((napi_env)env, a, 0, &weak_ref) == napi_ok,
        "a weak reference to the ring is created");
  check(napi_wrap((napi_env)env, b, &native_object, ring_finalize, NULL, NULL) == napi_ok,
        "a wrap of the ring's object is installed");
  check(napi_type_tag_object((napi_env)env, b, &tag) == napi_ok,
        "a type tag of the ring's object is installed");

  /* Closing the scope drops the handles: the ring is garbage. */
  close_env(env);
  scr_collect_cycles();

  napi_value got = (napi_value)(uintptr_t)1;
  check(napi_get_reference_value((napi_env)env, weak_ref, &got) == napi_ok && got == NULL,
        "a collected object clears the weak reference to it");
  check(finalize_calls == 1 && finalized_data == &native_object,
        "a collected object runs the wrap's finalizer once with its data");
  check(scr_napi_finalizers == NULL, "a collected object drops its wrap");
  check(scr_napi_type_tags == NULL, "a collected object drops its type tag");
}

int main(int argc, char **argv) {
  /* A single check group, so a test names the behavior it covers. */
  const char *only = argc > 1 ? argv[1] : NULL;
  if (only == NULL || strcmp(only, "reads") == 0) check_prototype_index_reads();
  if (only == NULL || strcmp(only, "disposal") == 0) check_collection_clears_state();
  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
