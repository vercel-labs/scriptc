/* Unit tests for the Node-API element and buffer surface (scr_napi.c).
 * Built by napi-buffers.test.ts with ASan and the RC audit. The unit is
 * included directly so the test can create an env without a shared object,
 * and every case drives the same entry points an addon calls:
 *
 *   inherited element  a checked-dynamic array capsule answers an index its
 *                      plain-object prototype holds
 *   detach external    detaching an external ArrayBuffer keeps the external
 *                      storage and its finalizer until the last view dies
 *   detach views       detaching a buffer zeroes every typed array, DataView
 *                      and Buffer view over it
 *   external shared    the deleter of an external SharedArrayBuffer runs when
 *                      the shared store's last reference is released
 */
#include "../src/scr_napi.c"

#include <stdio.h>
#include <string.h>

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrNapiEnv *test_env(void) {
  char *name = (char *)calloc(1, 1);
  ScrNapiEnv *env = scr_napi_env_new(name, 8);
  check(env != NULL, "test env");
  return env;
}

/* ── an inherited index of a checked-dynamic array capsule ───────────── */

static ScrDyn *capsule_materialize(void *ptr) {
  ScrArr *arr = (ScrArr *)ptr;
  ScrDyn *view = scr_dyn_new_arr();
  for (size_t i = 0; i < (size_t)scr_arr_len(arr); i++)
    scr_dyn_arr_push(view, scr_dyn_new_num(scr_arr_get_f64(arr, i)));
  return view;
}

static void *capsule_retain(void *ptr) { return scr_arr_retain((ScrArr *)ptr); }

static void capsule_release(void *ptr) { scr_arr_release((ScrArr *)ptr); }

static void test_inherited_element(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope");

  /* The array the driver exports: one dense element, with a plain object as
   * its prototype. The capsule is the boxed form the compiler gives a typed
   * array it hands to a checked-dynamic value. */
  ScrArr *arr = scr_arr_new(SCR_ELEM_F64, 1);
  scr_arr_push_f64(arr, 1);
  ScrDyn *proto = scr_dyn_new_obj();
  scr_arr_set_prototype_override(arr, proto);
  scr_dyn_release(proto);
  ScrDyn *capsule =
      scr_dyn_new_typed_ref(arr, capsule_retain, capsule_release, "array<number>", 13,
                            capsule_materialize, NULL);
  scr_arr_release(arr);
  napi_value tail = scr_napi_handle(e, capsule);
  scr_dyn_release(capsule);

  napi_value prototype = NULL;
  check(napi_get_prototype(e, tail, &prototype) == napi_ok, "read the array prototype");
  napi_value text = NULL;
  check(napi_create_string_utf8(e, "proto-two", 9, &text) == napi_ok, "create the value");
  check(napi_set_element(e, prototype, 2, text) == napi_ok, "set index 2 on the prototype");

  napi_value element = NULL;
  napi_valuetype type = napi_undefined;
  check(napi_get_element(e, tail, 2, &element) == napi_ok, "get_element status");
  napi_typeof(e, element, &type);
  check(type == napi_string, "an element read sees the prototype's index");

  napi_value named = NULL;
  type = napi_undefined;
  check(napi_get_named_property(e, tail, "2", &named) == napi_ok, "get_named_property status");
  napi_typeof(e, named, &type);
  check(type == napi_string, "a named read sees the prototype's index");

  napi_close_handle_scope(e, scope);
}

/* ── detaching an external ArrayBuffer ──────────────────────────────── */

static int external_finalized = 0;
static unsigned char external_memory[16];

static void external_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  external_finalized++;
}

static void test_detach_external(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope");
  memset(external_memory, 0xA5, sizeof external_memory);

  napi_value ab = NULL;
  check(napi_create_external_arraybuffer(e, external_memory, sizeof external_memory,
                                         external_finalize, NULL, &ab) == napi_ok,
        "create an external ArrayBuffer");
  napi_value view = NULL;
  check(napi_create_typedarray(e, napi_uint8_array, sizeof external_memory, ab, 0, &view) ==
            napi_ok,
        "create a view over it");

  check(napi_detach_arraybuffer(e, ab) == napi_ok, "detach the external ArrayBuffer");
  bool detached = false;
  check(napi_is_detached_arraybuffer(e, ab, &detached) == napi_ok && detached,
        "the external ArrayBuffer reads as detached");

  size_t length = 99;
  void *data = &length;
  check(napi_get_typedarray_info(e, view, NULL, &length, &data, NULL, NULL) == napi_ok,
        "read the view");
  check(length == 0 && data == NULL, "the detached view is empty");
  check(external_finalized == 0, "the finalizer waits for the last view");
  check(external_memory[0] == 0xA5 && external_memory[sizeof external_memory - 1] == 0xA5,
        "the external memory is untouched");

  napi_close_handle_scope(e, scope);
  check(external_finalized == 1, "the finalizer runs once the view is released");
}

/* ── detaching an owned ArrayBuffer zeroes its views ────────────────── */

static void test_detach_views(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope");

  void *storage = NULL;
  napi_value ab = NULL;
  check(napi_create_arraybuffer(e, 8, &storage, &ab) == napi_ok, "create an ArrayBuffer");
  memset(storage, 0x11, 8);
  napi_value typed = NULL, dataview = NULL, buffer = NULL;
  check(napi_create_typedarray(e, napi_uint8_array, 8, ab, 0, &typed) == napi_ok,
        "create a typed array view");
  check(napi_create_dataview(e, 8, ab, 0, &dataview) == napi_ok, "create a DataView");
  check(node_api_create_buffer_from_arraybuffer(e, ab, 0, 8, &buffer) == napi_ok,
        "create a Buffer view");

  check(napi_detach_arraybuffer(e, ab) == napi_ok, "detach the ArrayBuffer");

  size_t typed_length = 99;
  void *typed_data = &typed_length;
  check(napi_get_typedarray_info(e, typed, NULL, &typed_length, &typed_data, NULL, NULL) ==
            napi_ok,
        "read the typed array");
  check(typed_length == 0 && typed_data == NULL, "the typed array is empty");

  size_t view_length = 99, view_offset = 99;
  void *view_data = &view_length;
  check(napi_get_dataview_info(e, dataview, &view_length, &view_data, NULL, &view_offset) ==
            napi_ok,
        "read the DataView");
  check(view_length == 0 && view_data == NULL && view_offset == 0, "the DataView is empty");

  size_t buffer_length = 99;
  void *buffer_data = &buffer_length;
  check(napi_get_buffer_info(e, buffer, &buffer_data, &buffer_length) == napi_ok,
        "read the Buffer");
  check(buffer_length == 0 && buffer_data == NULL, "the Buffer is empty");

  napi_close_handle_scope(e, scope);
}

/* ── an external SharedArrayBuffer's deleter ────────────────────────── */

static int shared_finalized = 0;
static unsigned char shared_memory[16];

static void shared_finalize(void *data, void *hint) {
  (void)data;
  (void)hint;
  shared_finalized++;
}

static void test_external_shared(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope");
  memset(shared_memory, 0x5A, sizeof shared_memory);

  napi_value sab = NULL;
  check(node_api_create_external_sharedarraybuffer(e, shared_memory, sizeof shared_memory,
                                                   shared_finalize, NULL, &sab) == napi_ok,
        "create an external SharedArrayBuffer");
  ScrDyn *clone = scr_structured_clone((ScrDyn *)sab, NULL);
  check(clone != NULL, "clone shares the store");

  /* Releasing the wrapper that presented the store must not run its
   * deleter while the clone still holds the memory. */
  napi_close_handle_scope(e, scope);
  check(shared_finalized == 0, "the deleter waits for the clone");
  check(shared_memory[0] == 0x5A && shared_memory[sizeof shared_memory - 1] == 0x5A,
        "the shared memory is readable");

  scr_dyn_release(clone);
  check(shared_finalized == 1, "the deleter runs when the last store reference is released");
}

/* ── a handle-scope growth failure ───────────────────────────────────── */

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

/* A creator that cannot grow the scope reports napi_generic_failure and
 * leaves the caller's handle NULL, as every other creator does. */
static void test_scope_growth_failure(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope for growth");
  fill_scope(e);
  napi_value ab = (napi_value)(uintptr_t)1;
  scr_test_fail_next_napi_scope_grow();
  check(napi_create_arraybuffer(e, 8, NULL, &ab) == napi_generic_failure && ab == NULL,
        "an array buffer reports a handle-scope growth failure");
  napi_value sab = (napi_value)(uintptr_t)1;
  scr_test_fail_next_napi_scope_grow();
  check(node_api_create_sharedarraybuffer(e, 8, NULL, &sab) == napi_generic_failure && sab == NULL,
        "a shared array buffer reports a handle-scope growth failure");
  napi_value buf = (napi_value)(uintptr_t)1;
  scr_test_fail_next_napi_scope_grow();
  check(napi_create_buffer(e, 8, NULL, &buf) == napi_generic_failure && buf == NULL,
        "a buffer reports a handle-scope growth failure");
  const unsigned char seed[2] = { 1, 2 };
  napi_value copy = (napi_value)(uintptr_t)1;
  scr_test_fail_next_napi_scope_grow();
  check(napi_create_buffer_copy(e, 2, seed, NULL, &copy) == napi_generic_failure && copy == NULL,
        "a buffer copy reports a handle-scope growth failure");
  check(napi_close_handle_scope(e, scope) == napi_ok, "close scope for growth");
}

/* ── a wrapped Buffer's finalizer follows its storage ─────────────────── */

/* A Buffer, TypedArray or DataView is a view: checked extraction keeps the
 * storage and drops the box the value was created in. A wrap finalizer filed
 * under that box would run — freeing external storage — while the extracted
 * bytes are still readable, so it is filed under the storage instead. */
static int wrapped_finalized = 0;

static void wrapped_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  wrapped_finalized++;
}

static void test_wrapped_view_waits_for_storage(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope for the wrapped buffer");
  void *storage = NULL;
  napi_value buffer = NULL;
  check(napi_create_buffer(e, 8, &storage, &buffer) == napi_ok, "create a Buffer");
  if (storage != NULL) memset(storage, 0x5A, 8);
  wrapped_finalized = 0;
  check(napi_wrap(e, buffer, &wrapped_finalized, wrapped_finalize, NULL, NULL) == napi_ok,
        "wrap the Buffer");
  ScrBytes *kept = scr_dyn_bytes_unbox((ScrDyn *)buffer);
  check(kept != NULL, "the Buffer's storage is extracted");
  napi_close_handle_scope(e, scope);
  scr_collect_cycles();
  check(wrapped_finalized == 0, "the wrap finalizer waits while the storage is reachable");
  check(kept != NULL && ((const unsigned char *)kept->data)[0] == 0x5A,
        "the extracted bytes stay readable");
  if (kept != NULL) scr_bytes_release(kept);
  check(wrapped_finalized == 1, "the wrap finalizer runs when the storage is released");
}

/* ── a Buffer's wrap and its ArrayBuffer's are two wraps ──────────────── */

/* Node keys a wrap by the object: wrapping a TypedArray and separately
 * wrapping the ArrayBuffer it views is two wraps, and each unwrap answers
 * its own. Keying by the backing store made the second wrap a duplicate and
 * made unwrap cross between the two objects. */
static void test_wrap_keys_are_objects(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope for the two wraps");
  void *storage = NULL;
  napi_value buffer = NULL;
  check(napi_create_buffer(e, 8, &storage, &buffer) == napi_ok, "create the Buffer");
  /* The Buffer's own backing ArrayBuffer, through N-API: napi_get_typedarray_info
   * answers the arraybuffer out-param, which is the second object over the same
   * storage. */
  napi_typedarray_type kind = napi_uint8_array;
  size_t length = 0, offset = 0;
  void *data = NULL;
  napi_value ab = NULL;
  check(napi_get_typedarray_info(e, buffer, &kind, &length, &data, &ab, &offset) == napi_ok,
        "read the Buffer's typed-array info");
  check(ab != NULL, "the info answers the backing ArrayBuffer");
  int buffer_data = 0, ab_data = 0;
  check(napi_wrap(e, buffer, &buffer_data, wrapped_finalize, NULL, NULL) == napi_ok,
        "wrap the Buffer");
  check(napi_wrap(e, ab, &ab_data, wrapped_finalize, NULL, NULL) == napi_ok,
        "wrap the ArrayBuffer as its own wrap");
  check(napi_wrap(e, buffer, &buffer_data, wrapped_finalize, NULL, NULL) == napi_invalid_arg,
        "a second wrap of the Buffer is refused");
  void *found = NULL;
  check(napi_unwrap(e, buffer, &found) == napi_ok && found == &buffer_data,
        "the Buffer answers its own wrap");
  check(napi_unwrap(e, ab, &found) == napi_ok && found == &ab_data,
        "the ArrayBuffer answers its own wrap");
  check(napi_remove_wrap(e, buffer, &found) == napi_ok && found == &buffer_data,
        "the Buffer's wrap is removed");
  check(napi_unwrap(e, buffer, &found) == napi_invalid_arg, "the Buffer has no wrap left");
  check(napi_unwrap(e, ab, &found) == napi_ok && found == &ab_data,
        "the ArrayBuffer keeps its wrap");
  napi_close_handle_scope(e, scope);
}

/* ── a freed box's address answers no wrap ────────────────────────────── */

/* A wrap on a buffer value is filed under the box that created it, while its
 * finalizer follows the storage. The box is short-lived: extraction drops it,
 * and the allocator hands its address to whatever allocates there next. Filed
 * there, the stale record would answer the next object's unwrap with the old
 * native binding, let it remove that binding, and run the old finalizer on
 * that object's disposal — before the storage's own. */
static void test_recycled_box_forgets_wrap(void) {
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope for the forgotten wrap");
  void *storage = NULL;
  napi_value buffer = NULL;
  check(napi_create_buffer(e, 8, &storage, &buffer) == napi_ok, "create the wrapped Buffer");
  static int native = 0;
  wrapped_finalized = 0;
  check(napi_wrap(e, buffer, &native, wrapped_finalize, NULL, NULL) == napi_ok,
        "wrap the Buffer");
  const void *box = (const void *)buffer;
  ScrBytes *kept = scr_dyn_bytes_unbox((ScrDyn *)buffer);
  check(kept != NULL, "the wrapped Buffer's storage is extracted");
  napi_close_handle_scope(e, scope);
  scr_collect_cycles();
  /* The box is gone, so nothing may be filed under the address it had. */
  check(scr_napi_identity_find(&scr_napi_wrap_index, box) == NULL,
        "the freed box's address holds no record");
  /* The allocator may hand the dead box's address to another object; under the
   * sanitizer build frees are quarantined, so the index check above is what
   * pins the address. A second box over the same storage proves the other
   * half: a different object carrying the same bytes answers no wrap. */
  check(wrapped_finalized == 0, "the freed box's finalizer has not run");
  if (kept != NULL) {
    ScrDyn *reboxed = scr_dyn_new_bytes(kept);
    void *found = &native;
    check(napi_unwrap(e, reboxed, &found) == napi_invalid_arg && found == NULL,
          "a second box over the same storage answers no wrap");
    found = &native;
    check(napi_remove_wrap(e, reboxed, &found) == napi_invalid_arg && found == NULL,
          "a second box over the same storage has no wrap to remove");
    scr_dyn_release(reboxed);
  }
  check(wrapped_finalized == 0, "the finalizer still waits for the storage");
  if (kept != NULL) scr_bytes_release(kept);
  check(wrapped_finalized == 1, "the finalizer runs once, at the storage's disposal");
}

/* ── a storage's records are found by its address ───────────────────── */

/* A buffer record is filed under the storage it follows, and a storage's
 * disposal answers only its own chain: releasing many external buffers costs a
 * bounded number of record visits per buffer, not one visit for every buffer
 * the addon ever wrapped. A buffer that never carried a record costs none. */
static void test_storage_records_by_address(void) {
  enum { COUNT = 400 };
  ScrNapiEnv *env = test_env();
  if (env == NULL) return;
  napi_env e = (napi_env)env;
  static unsigned char memory[COUNT][16];
  napi_value *buffers = (napi_value *)calloc(COUNT, sizeof *buffers);
  check(buffers != NULL, "the buffers allocate");
  if (buffers == NULL) return;
  memset(memory, 0x5A, sizeof memory);
  int base = external_finalized;
  napi_handle_scope scope = NULL;
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open scope");
  scr_test_napi_counters_reset();
  size_t made = 0;
  for (size_t i = 0; i < COUNT; i++) {
    if (napi_create_external_arraybuffer(e, memory[i], sizeof memory[i], external_finalize, NULL,
                                         &buffers[i]) != napi_ok)
      break;
    made++;
  }
  check(made == COUNT, "every external buffer is created with its finalizer");
  check(external_finalized == base, "no finalizer runs while the boxes are held");
  /* Releasing the batch disposes each storage: each disposal walks its own
   * records only. */
  napi_close_handle_scope(e, scope);
  check(external_finalized == base + COUNT, "every finalizer runs once at its storage's disposal");
  check(scr_test_napi_record_visits_get() <= (unsigned long long)COUNT,
        "releasing the batch visits each buffer's own record, not the batch");
  /* A storage with no record at all costs nothing to dispose. */
  scr_test_napi_counters_reset();
  check(napi_open_handle_scope(e, &scope) == napi_ok, "open a second scope");
  napi_value plain = NULL;
  check(napi_create_external_arraybuffer(e, memory[0], sizeof memory[0], NULL, NULL, &plain) ==
            napi_ok,
        "create a buffer with no record");
  napi_close_handle_scope(e, scope);
  check(scr_test_napi_record_visits_get() == 0,
        "a buffer without a record visits no record at its disposal");
  free(buffers);
}

int main(int argc, char **argv) {
  /* An argument runs one case, for a before/after check of one fix. */
  const char *only = argc > 1 ? argv[1] : NULL;
  /* The compiler emits this at the top of an addon program's entry. */
  scr_js_buffers_arm();
  if (only == NULL || strcmp(only, "element") == 0) test_inherited_element();
  if (only == NULL || strcmp(only, "external") == 0) test_detach_external();
  if (only == NULL || strcmp(only, "views") == 0) test_detach_views();
  if (only == NULL || strcmp(only, "shared") == 0) test_external_shared();
  if (only == NULL || strcmp(only, "growth") == 0) test_scope_growth_failure();
  if (only == NULL || strcmp(only, "wrapview") == 0) test_wrapped_view_waits_for_storage();
  if (only == NULL || strcmp(only, "wrapkeys") == 0) test_wrap_keys_are_objects();
  if (only == NULL || strcmp(only, "recycled") == 0) test_recycled_box_forgets_wrap();
  if (only == NULL || strcmp(only, "storage") == 0) test_storage_records_by_address();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
