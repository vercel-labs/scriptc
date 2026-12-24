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
 * when the view is wanted. The count says how often a read rebuilt it. */
static int materialize_calls;

static ScrDyn *array_view_materialize(void *value) {
  ScrArr *arr = value;
  materialize_calls++;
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

/* A live array capsule of `count` elements 0, 1, 2... whose materialize
 * callback counts how many times a read rebuilt the whole array. */
static ScrDyn *live_array(size_t count) {
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, count);
  for (size_t i = 0; i < count; i++) scr_arr_push_f64(arr, (double)i);
  ScrDyn *capsule = scr_dyn_new_typed_ref(arr, scr_arr_retain_v, scr_arr_release_v, "array<f64>",
                                          10, array_view_materialize, NULL);
  scr_dyn_typed_ref_bind_array(capsule, &array_view_ops);
  return capsule;
}

/* The event-reference hooks answer a member of an Event or EventTarget value.
 * A program that creates either installs them for the whole thread. They
 * answer nothing for an array, so an addon's element reads stay live. */
static ScrDyn *event_hook_get(const ScrDyn *d, const ScrStr *key) {
  (void)d;
  (void)key;
  return NULL;
}

static bool event_hook_set(ScrDyn *d, const ScrStr *key, const ScrDyn *value) {
  (void)d;
  (void)key;
  (void)value;
  return false;
}

static bool event_hook_invoke(ScrDyn *d, const char *method, ScrDyn *const *args, size_t argc,
                              const char *what, ScrDyn **out) {
  (void)d;
  (void)method;
  (void)args;
  (void)argc;
  (void)what;
  (void)out;
  return false;
}

static ScrDyn *event_hook_inspect_view(const ScrDyn *d, const char **cls) {
  (void)d;
  (void)cls;
  return NULL;
}

static const char *event_hook_string_tag(const ScrDyn *d) {
  (void)d;
  return NULL;
}

static const ScrEventRefHooks event_hooks = {
    .get = event_hook_get,
    .set = event_hook_set,
    .invoke = event_hook_invoke,
    .inspect_view = event_hook_inspect_view,
    .string_tag = event_hook_string_tag,
};

/* With the event hooks installed, every element of a compiled array answers
 * its own value and no read rebuilds the array. */
static void check_element_reads_with_event_hooks(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens with the event hooks installed");
  if (env == NULL) return;
  ScrDyn *capsule = live_array(64);
  const ScrEventRefHooks *saved = scr_event_ref_hooks;
  scr_event_ref_hooks = &event_hooks;
  materialize_calls = 0;
  /* The runtime's own indexed reads answer the capsule too: the element
   * hooks are the capsule's, and the event hooks answer members of an Event
   * or EventTarget, never of an array. */
  ScrDyn *by_index = scr_dyn_index_get(capsule, 5);
  check(by_index != NULL && by_index->kind == SCR_DYN_NUM && by_index->v.num == 5,
        "scr_dyn_index_get answers a capsule element with the event hooks installed");
  if (by_index) scr_dyn_release(by_index);
  ScrDyn *by_at = scr_dyn_arr_at(capsule, 5);
  check(by_at != NULL && by_at->kind == SCR_DYN_NUM && by_at->v.num == 5,
        "scr_dyn_arr_at answers a capsule element with the event hooks installed");
  if (by_at) scr_dyn_release(by_at);
  check(materialize_calls == 0, "an indexed read rebuilds no array with the event hooks installed");
  size_t read = 0;
  for (uint32_t i = 0; i < 64; i++) {
    napi_value element = NULL;
    double value = -1;
    if (napi_get_element((napi_env)env, (napi_value)capsule, i, &element) != napi_ok) break;
    if (napi_get_value_double((napi_env)env, element, &value) != napi_ok) break;
    if (value != (double)i) break;
    read++;
  }
  scr_event_ref_hooks = saved;
  check(read == 64, "a 64-element loop reads every element with the event hooks installed");
  check(materialize_calls == 0, "an element read rebuilds no array with the event hooks installed");
  close_env(env);
  scr_dyn_release(capsule);
}

/* A weak reference to an object whose payload teardown runs a finalizer: the
 * finalizer reads the reference while the object is being freed. The read
 * answers NULL, so no callback can revive a value the free is taking apart. */
static napi_ref nested_parent_ref;
static bool nested_parent_read_null;

static void nested_parent_finalize(napi_env env, void *data, void *hint) {
  (void)data;
  (void)hint;
  napi_value got = (napi_value)(uintptr_t)1;
  if (napi_get_reference_value(env, nested_parent_ref, &got) != napi_ok) return;
  nested_parent_read_null = got == NULL;
}

static void check_weak_reference_cleared_before_teardown(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the nested cleanup");
  if (env == NULL) return;
  static int payload;
  napi_value parent = NULL;
  check(napi_create_external((napi_env)env, &payload, nested_parent_finalize, NULL, &parent) ==
            napi_ok,
        "an external value with a finalizer is created");
  nested_parent_ref = NULL;
  check(napi_create_reference((napi_env)env, parent, 0, &nested_parent_ref) == napi_ok,
        "a weak reference to the external value is created");
  nested_parent_read_null = false;
  /* Closing the scope drops the last handle: the external's finalizer runs
   * from the payload teardown of the value being freed. */
  close_env(env);
  check(nested_parent_read_null,
        "a weak reference answers NULL from the finalizer of the object it names");
  napi_delete_reference((napi_env)env, nested_parent_ref);
  nested_parent_ref = NULL;
}

/* A chain of wrapped values deeper than the destruction-depth limit. The
 * finalizer of one link releases the next and then reads the weak reference
 * to the value it just released. A value whose teardown is queued at the
 * limit is dying already, so the read answers nothing and no finalizer can
 * revive it for the queue to destroy a second time. */
enum { CHAIN_LINKS = 70 };

typedef struct ChainLink {
  int index;
  ScrDyn *next;      /* +1, released by this link's finalizer */
  napi_ref next_ref; /* weak, NULL for the last link */
} ChainLink;

static ChainLink chain_links[CHAIN_LINKS];
static int chain_ran;
static int chain_revived;

static void chain_finalize(napi_env env, void *data, void *hint) {
  (void)hint;
  ChainLink *link = data;
  chain_ran++;
  if (link->next == NULL) return;
  scr_dyn_release(link->next);
  link->next = NULL;
  if (link->next_ref == NULL) return;
  napi_value got = NULL;
  if (napi_get_reference_value(env, link->next_ref, &got) == napi_ok && got != NULL)
    chain_revived++;
}

static void check_queued_value_clears_weak_reference(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the destruction chain");
  if (env == NULL) return;
  chain_ran = 0;
  chain_revived = 0;
  static int payloads[CHAIN_LINKS];
  napi_value boxes[CHAIN_LINKS];
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "a scope opens for the chain");
  bool built = true;
  for (int i = 0; i < CHAIN_LINKS; i++) {
    boxes[i] = NULL;
    if (napi_create_external((napi_env)env, &payloads[i], NULL, NULL, &boxes[i]) != napi_ok) {
      built = false;
      break;
    }
  }
  check(built, "the chain's values are created");
  for (int i = 0; built && i < CHAIN_LINKS; i++) {
    chain_links[i].index = i;
    chain_links[i].next = NULL;
    chain_links[i].next_ref = NULL;
    if (i + 1 < CHAIN_LINKS) {
      chain_links[i].next = scr_dyn_retain((ScrDyn *)boxes[i + 1]);
      napi_ref ref = NULL;
      if (napi_create_reference((napi_env)env, boxes[i + 1], 0, &ref) == napi_ok)
        chain_links[i].next_ref = ref;
    }
    if (napi_wrap((napi_env)env, boxes[i], &chain_links[i], chain_finalize, NULL, NULL) != napi_ok) {
      built = false;
      break;
    }
  }
  check(built, "every link is wrapped");
  /* The chain keeps the first value alive across the scope's close, and its
   * release starts the cascade. */
  ScrDyn *head = built ? scr_dyn_retain((ScrDyn *)boxes[0]) : NULL;
  check(napi_close_handle_scope((napi_env)env, scope) == napi_ok, "the chain's scope closes");
  check(chain_ran == 0, "the chain does not unwind while its values are held");
  if (head != NULL) scr_dyn_release(head);
  check(chain_ran == CHAIN_LINKS, "every link's finalizer runs");
  check(chain_revived == 0, "no finalizer revives a value the queue holds");
  for (int i = 0; i < CHAIN_LINKS; i++)
    if (chain_links[i].next_ref != NULL) napi_delete_reference((napi_env)env, chain_links[i].next_ref);
  close_env(env);
}

/* A named or keyed read of a compiled array answers its elements from the
 * array it holds. Only a hole, an index past the end and a named member build
 * the capsule's view. */
static void check_property_reads_stay_live(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the property reads");
  if (env == NULL) return;
  ScrDyn *capsule = live_array(8);
  materialize_calls = 0;
  size_t read = 0;
  for (uint32_t i = 0; i < 8; i++) {
    char key_text[8];
    int length = snprintf(key_text, sizeof key_text, "%u", i);
    napi_value key = NULL;
    napi_value element = NULL;
    double value = -1;
    if (napi_create_string_utf8((napi_env)env, key_text, (size_t)length, &key) != napi_ok) break;
    if (napi_get_property((napi_env)env, (napi_value)capsule, key, &element) != napi_ok) break;
    if (napi_get_value_double((napi_env)env, element, &value) != napi_ok) break;
    if (value != (double)i) break;
    read++;
  }
  check(read == 8, "a keyed read answers every element of a compiled array");
  napi_value length_value = NULL;
  check(napi_get_named_property((napi_env)env, (napi_value)capsule, "length", &length_value) ==
            napi_ok,
        "a named read of the length answers");
  int32_t length = 0;
  check(napi_get_value_int32((napi_env)env, length_value, &length) == napi_ok && length == 8,
        "the named read answers the live length");
  check(materialize_calls == 0, "a keyed or named element read rebuilds no array");
  napi_value past = NULL;
  check(napi_get_element((napi_env)env, (napi_value)capsule, 20, &past) == napi_ok,
        "an index past the array answers");
  check(materialize_calls == 1, "an index past the array reads its view");
  close_env(env);
  scr_dyn_release(capsule);
}

/* A wrap on an ArrayBuffer follows the storage, not the box the value came
 * from: a view keeps the storage alive after the box is gone, so the callback
 * runs when the last of them is released, not when the box dies. */
static int buffer_wrap_calls;
static void *buffer_wrap_data;

static void buffer_wrap_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  buffer_wrap_calls++;
  buffer_wrap_data = data;
}

static void check_buffer_wrap_follows_storage(void) {
  static int native_object;
  buffer_wrap_calls = 0;
  buffer_wrap_data = NULL;
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the buffer wrap");
  if (env == NULL) return;
  napi_escapable_handle_scope escaped_scope = NULL;
  check(napi_open_escapable_handle_scope((napi_env)env, &escaped_scope) == napi_ok,
        "an escapable scope opens for the buffer wrap");
  napi_value ab = NULL;
  check(napi_create_arraybuffer((napi_env)env, 16, NULL, &ab) == napi_ok,
        "the array buffer is created");
  check(napi_wrap((napi_env)env, ab, &native_object, buffer_wrap_finalize, NULL, NULL) == napi_ok,
        "the array buffer is wrapped");
  void *unwrapped = NULL;
  check(napi_unwrap((napi_env)env, ab, &unwrapped) == napi_ok && unwrapped == &native_object,
        "the wrap answers its native object");
  napi_value view = NULL;
  check(node_api_create_buffer_from_arraybuffer((napi_env)env, ab, 0, 4, &view) == napi_ok,
        "a view over the storage is created");
  napi_value kept = NULL;
  check(napi_escape_handle((napi_env)env, escaped_scope, view, &kept) == napi_ok,
        "the view is kept in the parent scope");
  check(napi_close_escapable_handle_scope((napi_env)env, escaped_scope) == napi_ok,
        "the box's scope closes");
  check(buffer_wrap_calls == 0, "the wrap does not run while a view holds the storage");
  close_env(env);
  check(buffer_wrap_calls == 1 && buffer_wrap_data == &native_object,
        "the storage's disposal runs the wrap callback once");

  ScrNapiEnv *second = open_env();
  check(second != NULL, "an env opens for the removed wrap");
  if (second == NULL) return;
  buffer_wrap_calls = 0;
  napi_value other = NULL;
  napi_create_arraybuffer((napi_env)second, 8, NULL, &other);
  check(napi_wrap((napi_env)second, other, &native_object, buffer_wrap_finalize, NULL, NULL) ==
            napi_ok,
        "a second array buffer is wrapped");
  void *removed = NULL;
  check(napi_remove_wrap((napi_env)second, other, &removed) == napi_ok &&
            removed == &native_object,
        "remove_wrap answers the native object");
  void *after = (void *)(uintptr_t)1;
  check(napi_unwrap((napi_env)second, other, &after) == napi_invalid_arg,
        "a removed wrap is not found");
  close_env(second);
  check(buffer_wrap_calls == 0, "a removed wrap never runs its callback");
}

/* Fills the open scope to its capacity, so the next handle a call hands out
 * needs a growth. */
static void fill_scope(napi_env e) {
  ScrNapiHandleScope *scope = ((ScrNapiEnv *)e)->scope_top;
  /* The inline slots are used without growing, so the capacity is their count
   * until the scope has grown into a malloc'd table. */
  while (scope != NULL && scope->count < (scope->slots != NULL ? scope->cap : 8)) {
    ScrDyn *value = scr_dyn_new_obj();
    if (value == NULL) return;
    if (scr_napi_take(e, value) == NULL) return;
  }
}

/* A call that cannot grow the scope reports napi_generic_failure and leaves
 * the caller's handle NULL, as every other host entry point does. */
static void check_scope_growth_failures(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the growth failures");
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  fill_scope(e);
  static int payload;
  size_t held = ((ScrNapiEnv *)e)->scope_top->count;
  napi_value ext = (napi_value)(uintptr_t)1;
  scr_test_fail_next_napi_scope_grow();
  check(napi_create_external(e, &payload, NULL, NULL, &ext) == napi_generic_failure && ext == NULL,
        "an external value reports a handle-scope growth failure");
  check(((ScrNapiEnv *)e)->scope_top->count == held,
        "a failed growth leaves the scope's count unchanged");
  close_env(env);
}

/* At Node-API 10 a reference to a primitive exists, and while its count is
 * zero it answers nothing: a primitive cannot be weakly held. A counted
 * reference answers the value again. */
static void check_weak_primitive_reference(void) {
  ScrNapiEnv *env = scr_napi_env_new(NULL, 10);
  check(env != NULL, "a version 10 env opens");
  if (env == NULL) return;
  scr_napi_open_outer_scope((napi_env)env);
  napi_value num = NULL;
  napi_create_double((napi_env)env, 4, &num);
  napi_ref ref = NULL;
  check(napi_create_reference((napi_env)env, num, 0, &ref) == napi_ok,
        "a weak reference to a number is created at version 10");
  napi_value got = (napi_value)(uintptr_t)1;
  check(napi_get_reference_value((napi_env)env, ref, &got) == napi_ok && got == NULL,
        "a weak reference to a number answers nothing");
  uint32_t count = 0;
  napi_reference_ref((napi_env)env, ref, &count);
  got = (napi_value)(uintptr_t)1;
  check(count == 1 && napi_get_reference_value((napi_env)env, ref, &got) == napi_ok && got == NULL,
        "a count cannot bring back a primitive Node cleared");
  napi_delete_reference((napi_env)env, ref);
  close_env(env);
}

/* Every tag entry the thread holds, counted through the teardown list, and
 * the longest chain the identity index files under one address: the two must
 * name the same entries. */
static size_t tagged_entries(size_t *longest_chain) {
  size_t total = 0, longest = 0;
  for (ScrNapiTypeTagEntry *t = scr_napi_type_tags; t != NULL; t = t->next) {
    size_t chain = 0;
    bool found = false;
    for (ScrNapiTypeTagEntry *walk =
             (ScrNapiTypeTagEntry *)scr_napi_identity_find(&scr_napi_tag_index, t->obj);
         walk != NULL; walk = walk->key_next) {
      chain++;
      if (walk == t) found = true;
    }
    if (!found) return SIZE_MAX;
    total++;
    if (chain > longest) longest = chain;
  }
  *longest_chain = longest;
  return total;
}

/* Tagging many objects keeps one entry per object, found by identity, and a
 * freed object takes its tag out of both the index and the teardown list. */
static void check_type_tag_index(void) {
  enum { TAGGED = 64 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the tagged objects");
  if (env == NULL) return;
  napi_type_tag tag = { UINT64_C(0x00c0ffee12345678), UINT64_C(0x0badc0de87654321) };
  napi_value objects[TAGGED];
  size_t tagged = 0;
  for (size_t i = 0; i < TAGGED; i++) {
    objects[i] = NULL;
    if (napi_create_object((napi_env)env, &objects[i]) != napi_ok) break;
    if (napi_type_tag_object((napi_env)env, objects[i], &tag) != napi_ok) break;
    tagged++;
  }
  check(tagged == TAGGED, "64 objects are tagged");
  check(napi_type_tag_object((napi_env)env, objects[TAGGED - 1], &tag) == napi_invalid_arg,
        "a second tag on a tagged object is refused");
  size_t longest = 0;
  check(tagged_entries(&longest) == TAGGED, "the identity index holds one entry per tagged object");
  /* One tag per object, so every address's chain holds exactly its own entry:
   * a longer chain would mean the index filed another object's tag here. */
  check(longest == 1, "the identity index files each object's tag under its own address");
  size_t found = 0;
  for (size_t i = 0; i < tagged; i++) {
    ScrNapiTypeTagEntry *entry = scr_napi_find_type_tag((ScrDyn *)objects[i]);
    if (entry != NULL && entry->obj == (ScrDyn *)objects[i]) found++;
  }
  check(found == tagged, "every tagged object is found by its own address");
  bool matches = false;
  check(napi_check_object_type_tag((napi_env)env, objects[0], &tag, &matches) == napi_ok && matches,
        "a tagged object answers the tag check");
  /* Closing the scope frees the objects: each one's tag goes with it. */
  close_env(env);
  size_t after_longest = 0;
  check(tagged_entries(&after_longest) == 0, "a freed object leaves the identity index");
  check(scr_napi_type_tags == NULL, "a freed object leaves the teardown list");
}

/* A wrap finalizer that strengthens a weak reference to the ring's other
 * object. Both objects are in the same doomed set, so the reference must
 * already answer nothing when this runs: one that still held the peer would
 * keep it alive past the set that is about to free it. */
static napi_ref peer_ref = NULL;
static int peer_finalize_calls = 0;

static void strengthen_peer(napi_env env, void *data, void *hint) {
  (void)data;
  (void)hint;
  if (peer_ref != NULL) napi_reference_ref(env, peer_ref, NULL);
  peer_finalize_calls++;
}

/* The ring's members lose their weak references together, before any member's
 * finalizer runs. */
static void check_finalizer_cannot_revive_peer(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the peer ring");
  if (env == NULL) return;
  peer_finalize_calls = 0;
  napi_value a = NULL, b = NULL;
  check(napi_create_object((napi_env)env, &a) == napi_ok &&
            napi_create_object((napi_env)env, &b) == napi_ok,
        "the peer ring's two objects are created");
  ring_next((ScrDyn *)a, (ScrDyn *)b);
  ring_next((ScrDyn *)b, (ScrDyn *)a);
  napi_ref weak_a = NULL;
  check(napi_create_reference((napi_env)env, a, 0, &weak_a) == napi_ok,
        "a weak reference to the peer is created");
  peer_ref = weak_a;
  check(napi_wrap((napi_env)env, b, &peer_finalize_calls, strengthen_peer, NULL, NULL) == napi_ok,
        "a wrap of the peer's holder strengthens the reference");

  close_env(env);
  scr_collect_cycles();

  napi_value got = (napi_value)(uintptr_t)1;
  check(napi_get_reference_value((napi_env)env, weak_a, &got) == napi_ok && got == NULL,
        "the strengthened reference to a collected peer answers nothing");
  check(peer_finalize_calls == 1, "the peer's wrap finalizer ran once");
  peer_ref = NULL;
}

/* Deleting the reference a buffer wrap owns must not leave the storage's
 * record pointing at it: the storage's disposal writes through that record,
 * and the reference it named is already freed. */
static void check_deleted_buffer_wrap_reference(void) {
  static int native_object;
  buffer_wrap_calls = 0;
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the deleted wrap reference");
  if (env == NULL) return;
  napi_value ab = NULL;
  check(napi_create_arraybuffer((napi_env)env, 16, NULL, &ab) == napi_ok,
        "the buffer for the deleted reference is created");
  napi_ref wrap_ref = NULL;
  check(napi_wrap((napi_env)env, ab, &native_object, buffer_wrap_finalize, NULL, &wrap_ref) ==
            napi_ok,
        "the buffer wrap owns a reference");
  check(napi_delete_reference((napi_env)env, wrap_ref) == napi_ok,
        "the wrap's reference is deleted");
  /* The value goes away with the scope, and the storage's disposal runs the
   * record: it must not reach the reference this call freed. */
  close_env(env);
  scr_collect_cycles();
  check(buffer_wrap_calls == 1, "the storage's disposal runs the wrap after its reference is gone");
}

/* The box a buffer wrap was created on can die while a view keeps the
 * storage, which clears the wrap's weak reference. Deleting that reference
 * afterwards must still detach the storage's record: the record is found
 * through the reference, not through a value that is already gone, and the
 * storage's later disposal must not write through the freed reference. */
static void check_wrap_reference_after_box_dies(void) {
  static int native_object;
  buffer_wrap_calls = 0;
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the dead box's wrap");
  if (env == NULL) return;
  napi_escapable_handle_scope escaped = NULL;
  check(napi_open_escapable_handle_scope((napi_env)env, &escaped) == napi_ok,
        "a scope opens for the box");
  napi_value ab = NULL;
  check(napi_create_arraybuffer((napi_env)env, 16, NULL, &ab) == napi_ok,
        "the box's array buffer is created");
  napi_ref wrap_ref = NULL;
  check(napi_wrap((napi_env)env, ab, &native_object, buffer_wrap_finalize, NULL, &wrap_ref) ==
            napi_ok,
        "the wrap owns a reference to the box");
  napi_value view = NULL;
  check(node_api_create_buffer_from_arraybuffer((napi_env)env, ab, 0, 4, &view) == napi_ok,
        "a view keeps the storage");
  napi_value kept = NULL;
  check(napi_escape_handle((napi_env)env, escaped, view, &kept) == napi_ok,
        "the view outlives the box's scope");
  check(napi_close_escapable_handle_scope((napi_env)env, escaped) == napi_ok,
        "the box's scope closes");
  /* The box is gone, so the wrap's weak reference answers nothing. */
  napi_value got = (napi_value)(uintptr_t)1;
  check(napi_get_reference_value((napi_env)env, wrap_ref, &got) == napi_ok && got == NULL,
        "the wrap's reference answers nothing once the box is gone");
  check(napi_delete_reference((napi_env)env, wrap_ref) == napi_ok,
        "the dead box's reference is deleted");
  close_env(env);
  scr_dyn_release(kept);
  scr_collect_cycles();
  check(buffer_wrap_calls == 1, "the storage's disposal runs the wrap after its reference is gone");
}

static int second_finalizer_calls;

static void second_finalizer(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  second_finalizer_calls++;
}

/* A finalizer added without a result reference is filed under the object's
 * address; its disposal must unlink it even though it is not a wrap and has no
 * successor there, or the index keeps a freed record. A second finalizer on
 * the same object is filed behind the first, and the disposal runs both. */
static void check_added_finalizer_leaves_bucket(void) {
  static int native_object;
  buffer_wrap_calls = 0;
  second_finalizer_calls = 0;
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the added finalizer");
  if (env == NULL) return;
  napi_value object = NULL;
  check(napi_create_object((napi_env)env, &object) == napi_ok, "the object is created");
  const ScrDyn *key = (const ScrDyn *)object;
  check(napi_add_finalizer((napi_env)env, object, &native_object, buffer_wrap_finalize, NULL,
                           NULL) == napi_ok,
        "the finalizer is added without a reference");
  check(scr_napi_identity_find(&scr_napi_wrap_index, key) != NULL,
        "the finalizer is filed by the object's address");
  check(napi_add_finalizer((napi_env)env, object, &second_finalizer_calls, second_finalizer, NULL,
                           NULL) == napi_ok,
        "a second finalizer is added to the same object");
  check(((ScrNapiFinalizer *)scr_napi_identity_find(&scr_napi_wrap_index, key))->key_next != NULL,
        "the second finalizer is chained behind the first");
  close_env(env);
  scr_collect_cycles();
  check(buffer_wrap_calls == 1 && second_finalizer_calls == 1,
        "the object's disposal runs both added finalizers");
  check(scr_napi_identity_find(&scr_napi_wrap_index, key) == NULL,
        "the object's disposal unlinks every recorded finalizer");
}

/* A compaction fits what is live. A big batch grows the wrap index to its
 * load; dropping almost all of it must shrink the table to the few records
 * that remain, or a small batch after a big one keeps paying the peak — in
 * memory and in the probe distance of every lookup behind it. */
/* Removing every wrap of one storage, in registration order and then in
 * reverse, reaches each record from a different end of the storage's chain.
 * Both ends must leave the index whole: the chain is doubly threaded, so the
 * removal is constant time, and the records that stay keep answering. */
static void check_shared_storage_unwrap_removes_each_record(void) {
  enum { VIEWS = 200 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the shared-storage unwraps");
  if (env == NULL) return;
  napi_value ab = NULL;
  check(napi_create_arraybuffer((napi_env)env, 64, NULL, &ab) == napi_ok,
        "the shared storage is created");
  napi_value views[VIEWS];
  static int data[VIEWS];
  size_t made = 0;
  for (size_t i = 0; i < VIEWS; i++) {
    if (napi_create_typedarray((napi_env)env, napi_uint8_array, 4, ab, 0, &views[i]) != napi_ok)
      break;
    if (napi_wrap((napi_env)env, views[i], &data[i], buffer_wrap_finalize, NULL, NULL) != napi_ok)
      break;
    made++;
  }
  check(made == VIEWS, "every view over the shared storage is wrapped");
  void *found = NULL;
  /* Registration order: each removal reaches the tail of the chain. */
  for (size_t i = 0; i < made; i++) {
    if (napi_remove_wrap((napi_env)env, views[i], &found) != napi_ok || found != &data[i]) {
      check(false, "a wrap of the shared storage is removed in registration order");
      break;
    }
  }
  found = NULL;
  check(napi_unwrap((napi_env)env, views[made - 1], &found) == napi_invalid_arg && found == NULL,
        "no wrap of the shared storage is left");
  /* Reverse order: each removal reaches the head, which re-points the index. */
  size_t rewrapped = 0;
  for (size_t i = 0; i < made; i++) {
    if (napi_wrap((napi_env)env, views[i], &data[i], buffer_wrap_finalize, NULL, NULL) != napi_ok)
      break;
    rewrapped++;
  }
  check(rewrapped == made, "every view is wrapped again");
  for (size_t i = made; i > 0; i--) {
    if (napi_remove_wrap((napi_env)env, views[i - 1], &found) != napi_ok || found != &data[i - 1]) {
      check(false, "a wrap of the shared storage is removed in reverse order");
      break;
    }
  }
  found = NULL;
  check(napi_unwrap((napi_env)env, views[0], &found) == napi_invalid_arg && found == NULL,
        "the shared storage keeps no wrap after both orders");
  close_env(env);
}

/* Teardown frees the identity tables the storage and bytes indexes grew: a
 * worker that loaded an addon and stopped would otherwise keep them, and a
 * long-lived process that loads and unloads addons would grow per load. Runs
 * last, because it tears the host down. */
static void check_teardown_frees_identity_tables(void) {
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the teardown");
  if (env == NULL) return;
  napi_value ab = NULL;
  static int native_object;
  check(napi_create_arraybuffer((napi_env)env, 16, NULL, &ab) == napi_ok,
        "the teardown's storage is created");
  check(napi_wrap((napi_env)env, ab, &native_object, buffer_wrap_finalize, NULL, NULL) == napi_ok,
        "the teardown's storage is wrapped");
  check(napi_add_finalizer((napi_env)env, ab, &native_object, buffer_wrap_finalize, NULL, NULL) ==
            napi_ok,
        "the teardown's storage takes a finalizer record");
  check(scr_napi_storage_index.cap > 0, "the storage index grew");
  scr_napi_teardown();
  check(scr_napi_storage_index.cap == 0, "teardown frees the storage identity table");
  check(scr_napi_bytes_index.cap == 0, "teardown frees the bytes identity table");
}

static void check_identity_compaction_fits_the_live_records(void) {
  enum { BIG = 600, KEPT = 4 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the compaction");
  if (env == NULL) return;
  static int native_object;
  napi_value *objects = (napi_value *)calloc(BIG, sizeof *objects);
  check(objects != NULL, "the batch allocates");
  if (objects == NULL) return;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "the batch's scope opens");
  size_t made = 0;
  for (size_t i = 0; i < BIG; i++) {
    if (napi_create_object((napi_env)env, &objects[i]) != napi_ok) break;
    if (napi_wrap((napi_env)env, objects[i], &native_object, buffer_wrap_finalize, NULL, NULL) !=
        napi_ok)
      break;
    made++;
  }
  check(made == BIG, "every object of the batch is wrapped");
  unsigned long long peak = scr_test_napi_wrap_capacity_get();
  check(peak >= 1024, "the big batch grows the wrap index");
  void *data = NULL;
  for (size_t i = KEPT; i < BIG; i++) {
    if (napi_remove_wrap((napi_env)env, objects[i], &data) != napi_ok) break;
  }
  unsigned long long fitted = scr_test_napi_wrap_capacity_get();
  check(fitted < peak, "dropping the batch shrinks the wrap index");
  check(fitted <= 128, "the compacted table fits the records that remain");
  check(scr_napi_wrap_index.live == KEPT, "the kept records are still filed");
  for (size_t i = 0; i < KEPT; i++)
    check(scr_napi_find_wrap((const ScrDyn *)objects[i]) != NULL,
          "a kept record still answers its wrap");
  napi_close_handle_scope((napi_env)env, scope);
  free(objects);
}

/* A batch of tagged and wrapped objects is torn down one at a time, and each
 * disposal must find that object's own records: a lookup that walks a registry
 * of every record costs one visit per record, so the batch is quadratic. The
 * identity index keeps the visits bounded whatever the batch holds. */
static void check_batch_teardown_is_by_identity(void) {
  enum { BATCH = 2000 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the batch");
  if (env == NULL) return;
  napi_type_tag tag = { UINT64_C(0x0000000100000002), UINT64_C(0x0000000300000004) };
  static int native_object;
  napi_value *objects = (napi_value *)calloc(BATCH, sizeof *objects);
  bool matched_tag = false;
  check(objects != NULL, "the batch allocates");
  if (objects == NULL) return;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "the batch's scope opens");
  size_t made = 0;
  for (size_t i = 0; i < BATCH; i++) {
    if (napi_create_object((napi_env)env, &objects[i]) != napi_ok) break;
    if (napi_type_tag_object((napi_env)env, objects[i], &tag) != napi_ok) break;
    if (napi_wrap((napi_env)env, objects[i], &native_object, buffer_wrap_finalize, NULL, NULL) !=
        napi_ok)
      break;
    made++;
  }
  check(made == BATCH, "every object of the batch is tagged and wrapped");
  /* Reaching one object's tag and one object's wrap costs a bounded number of
   * index probes, not one per tagged object. */
  scr_test_napi_counters_reset();
  /* The first object tagged is the oldest record the thread holds, so a
   * lookup that walks the registry visits the whole batch to reach it. */
  check(napi_check_object_type_tag((napi_env)env, objects[0], &tag, &matched_tag) == napi_ok &&
            matched_tag,
        "the oldest tagged object answers its tag");
  check(scr_napi_find_wrap((const ScrDyn *)objects[0]) != NULL,
        "the oldest wrapped object answers its wrap");
  check(scr_test_napi_identity_probes_get() < 64,
        "reaching one object's records costs a bounded number of index probes");
  check(scr_test_napi_record_visits_get() < 8,
        "reaching one object's records reads no other object's record");
  /* Dropping the whole batch disposes it object by object. Every disposal
   * finds its own records, so the batch costs a bounded number of probes per
   * object in total: a registry scan would cost the batch's length per
   * object. */
  buffer_wrap_calls = 0;
  scr_test_napi_counters_reset();
  napi_close_handle_scope((napi_env)env, scope);
  check(buffer_wrap_calls == (int)BATCH, "every object's disposal runs its finalizer");
  check(scr_test_napi_identity_probes_get() < (unsigned long long)BATCH * 64,
        "the batch's teardown stays linear in the batch");
  check(scr_test_napi_record_visits_get() < (unsigned long long)BATCH * 8,
        "the batch's teardown reads each object's own record only");
  check(scr_napi_type_tags == NULL && scr_napi_finalizers == NULL,
        "the batch leaves no record behind");
  free(objects);
  close_env(env);
}

/* Weak references are found by their target when the target dies: clearing
 * them all after the targets are gone visits each reference once, not every
 * reference for every object. */
static void check_weak_reference_batch(void) {
  enum { WEAK = 2000 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the weak batch");
  if (env == NULL) return;
  napi_value *objects = (napi_value *)calloc(WEAK, sizeof *objects);
  napi_ref *refs = (napi_ref *)calloc(WEAK, sizeof *refs);
  check(objects != NULL && refs != NULL, "the weak batch allocates");
  if (objects == NULL || refs == NULL) {
    free(objects);
    free(refs);
    return;
  }
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "the weak batch's scope opens");
  size_t made = 0;
  for (size_t i = 0; i < WEAK; i++) {
    if (napi_create_object((napi_env)env, &objects[i]) != napi_ok) break;
    if (napi_create_reference((napi_env)env, objects[i], 0, &refs[i]) != napi_ok) break;
    made++;
  }
  check(made == WEAK, "every object of the weak batch has a weak reference");
  scr_test_napi_counters_reset();
  napi_close_handle_scope((napi_env)env, scope);
  check(scr_test_napi_weak_visits_get() == WEAK,
        "clearing the weak references visits each reference once");
  check(scr_test_napi_identity_probes_get() < (unsigned long long)WEAK * 64,
        "clearing the weak references stays linear in the batch");
  bool cleared = true;
  for (size_t i = 0; i < made; i++) {
    napi_value got = (napi_value)(uintptr_t)1;
    if (napi_get_reference_value((napi_env)env, refs[i], &got) != napi_ok || got != NULL)
      cleared = false;
  }
  check(cleared, "every reference to a freed object answers nothing");
  for (size_t i = 0; i < made; i++) napi_delete_reference((napi_env)env, refs[i]);
  scr_collect_cycles();
  free(objects);
  free(refs);
  close_env(env);
}

/* Three weak references to one object, cleared together: each of them answers
 * nothing once the object is freed. The clear hook walks the target's chain,
 * so a walk that stopped at the head would leave the older references
 * pointing at freed memory. */
static void check_every_weak_reference_to_one_target_clears(void) {
  enum { REFS = 3 };
  ScrNapiEnv *env = open_env();
  check(env != NULL, "an env opens for the shared-target weak references");
  if (env == NULL) return;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok,
        "the shared-target scope opens");
  napi_value target = NULL;
  check(napi_create_object((napi_env)env, &target) == napi_ok,
        "the shared weak target is created");
  napi_ref refs[REFS] = {NULL, NULL, NULL};
  bool made = true;
  for (int i = 0; i < REFS; i++)
    if (napi_create_reference((napi_env)env, target, 0, &refs[i]) != napi_ok) made = false;
  check(made, "three weak references to one target are created");
  scr_test_napi_counters_reset();
  /* Closing the scope drops the last handle: the target is freed, and the
   * clear hook has to reach every reference filed under it. */
  napi_close_handle_scope((napi_env)env, scope);
  check(scr_test_napi_weak_visits_get() == REFS,
        "clearing one target's weak references visits each of them");
  bool cleared = true;
  for (int i = 0; i < REFS; i++) {
    napi_value got = (napi_value)(uintptr_t)1;
    if (napi_get_reference_value((napi_env)env, refs[i], &got) != napi_ok || got != NULL)
      cleared = false;
  }
  check(cleared, "every weak reference to the freed target answers nothing");
  for (int i = 0; i < REFS; i++) napi_delete_reference((napi_env)env, refs[i]);
  scr_collect_cycles();
  close_env(env);
}

static void test_identity_index_shrinks(void) {
  ScrNapiEnv *env = open_env();
  if (env == NULL) return;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "the shrinking batch's scope opens");
  static int native_object;
  napi_value objects[1024];
  size_t made = 0;
  for (size_t i = 0; i < 1024; i++) {
    if (napi_create_object((napi_env)env, &objects[i]) != napi_ok) break;
    if (napi_wrap((napi_env)env, objects[i], &native_object, buffer_wrap_finalize, NULL, NULL) !=
        napi_ok)
      break;
    made++;
  }
  check(made == 1024, "a batch of 1024 wraps is made");
  /* Remove all but 24 of them while the batch stays alive, so the rebuild sees
   * a table that peaked for the batch and now holds a handful of entries. */
  for (size_t i = 0; i < made - 24; i++) {
    void *data = NULL;
    if (napi_remove_wrap((napi_env)env, objects[i], &data) != napi_ok) break;
  }
  check(scr_test_napi_identity_cap_get() <= 256,
        "the index shrinks to fit the live entries after a large batch");
  napi_close_handle_scope((napi_env)env, scope);
}

static int buf_batch_finalized = 0;
static void buf_batch_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  buf_batch_finalized++;
}

static void check_external_buffer_batch(void) {
  ScrNapiEnv *env = open_env();
  if (env == NULL) return;
  enum { COUNT = 512 };
  static unsigned char memory[COUNT][8];
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope((napi_env)env, &scope) == napi_ok, "the buffer batch's scope opens");
  size_t made = 0;
  for (size_t i = 0; i < COUNT; i++) {
    napi_value ab = NULL;
    if (napi_create_external_arraybuffer((napi_env)env, memory[i], sizeof memory[i],
                                         buf_batch_finalize, NULL, &ab) != napi_ok)
      break;
    made++;
  }
  check(made == COUNT, "every external ArrayBuffer of the batch is created");
  buf_batch_finalized = 0;
  scr_test_napi_counters_reset();
  napi_close_handle_scope((napi_env)env, scope);
  check(buf_batch_finalized == (int)COUNT, "every external buffer's finalizer runs once");
  check(scr_test_napi_identity_probes_get() < (unsigned long long)COUNT * 16,
        "the batch's disposal costs a bounded number of index probes per buffer");
}

int main(int argc, char **argv) {
  /* A single check group, so a test names the behavior it covers. */
  const char *only = argc > 1 ? argv[1] : NULL;
  if (only == NULL || strcmp(only, "reads") == 0) check_prototype_index_reads();
  if (only == NULL || strcmp(only, "disposal") == 0) check_collection_clears_state();
  if (only == NULL || strcmp(only, "events") == 0) check_element_reads_with_event_hooks();
  if (only == NULL || strcmp(only, "tags") == 0) check_type_tag_index();
  if (only == NULL || strcmp(only, "nested") == 0)
    check_weak_reference_cleared_before_teardown();
  if (only == NULL || strcmp(only, "growth") == 0) check_scope_growth_failures();
  if (only == NULL || strcmp(only, "weak") == 0) check_weak_primitive_reference();
  if (only == NULL || strcmp(only, "bufferwrap") == 0) check_buffer_wrap_follows_storage();
  if (only == NULL || strcmp(only, "refwrap") == 0) check_deleted_buffer_wrap_reference();
  if (only == NULL || strcmp(only, "wraprefgone") == 0) check_wrap_reference_after_box_dies();
  if (only == NULL || strcmp(only, "finbucket") == 0) check_added_finalizer_leaves_bucket();
  if (only == NULL || strcmp(only, "properties") == 0) check_property_reads_stay_live();
  if (only == NULL || strcmp(only, "bufbatch") == 0) check_external_buffer_batch();
  if (only == NULL || strcmp(only, "shrinkidx") == 0) test_identity_index_shrinks();
  if (only == NULL || strcmp(only, "chain") == 0) check_queued_value_clears_weak_reference();
  if (only == NULL || strcmp(only, "peerref") == 0) check_finalizer_cannot_revive_peer();
  if (only == NULL || strcmp(only, "batch") == 0) check_batch_teardown_is_by_identity();
  if (only == NULL || strcmp(only, "compact") == 0) check_identity_compaction_fits_the_live_records();
  if (only == NULL || strcmp(only, "sharedunwrap") == 0)
    check_shared_storage_unwrap_removes_each_record();
  if (only == NULL || strcmp(only, "weakbatch") == 0) check_weak_reference_batch();
  if (only == NULL || strcmp(only, "weakchain") == 0)
    check_every_weak_reference_to_one_target_clears();
  if (only == NULL || strcmp(only, "teardown") == 0) check_teardown_frees_identity_tables();
  printf("%d/%d checks passed\n", checks - failures, checks);
  return failures == 0 ? 0 : 1;
}
