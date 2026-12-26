/* Addon fixture exercising handle-scope table growth allocation failures across
 * primitive creators, retained-handle callers, escape handles, promises,
 * classes, and callback info padding. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_escapable_handle_scope__ *napi_escapable_handle_scope;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_deferred__ *napi_deferred;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

typedef enum {
  napi_ok = 0,
  napi_invalid_arg = 1,
  napi_generic_failure = 9,
} napi_status;

typedef struct {
  const char *error_message;
  void *engine_reserved;
  uint32_t engine_error_code;
  napi_status error_code;
} napi_extended_error_info;

typedef struct {
  const char *utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  uint32_t attributes;
  void *data;
} napi_property_descriptor;

extern napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result);
extern napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope);
extern napi_status napi_open_escapable_handle_scope(napi_env env,
                                                    napi_escapable_handle_scope *result);
extern napi_status napi_close_escapable_handle_scope(napi_env env,
                                                     napi_escapable_handle_scope scope);
extern napi_status napi_escape_handle(napi_env env, napi_escapable_handle_scope scope,
                                      napi_value escapee, napi_value *result);
extern napi_status napi_get_last_error_info(napi_env env, const napi_extended_error_info **result);
extern napi_status napi_get_undefined(napi_env env, napi_value *result);
extern napi_status napi_get_null(napi_env env, napi_value *result);
extern napi_status napi_get_global(napi_env env, napi_value *result);
extern napi_status napi_get_boolean(napi_env env, bool value, napi_value *result);
extern napi_status napi_create_double(napi_env env, double value, napi_value *result);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_create_symbol(napi_env env, napi_value description, napi_value *result);
extern napi_status napi_create_bigint_int64(napi_env env, int64_t value, napi_value *result);
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_create_array(napi_env env, napi_value *result);
extern napi_status napi_coerce_to_object(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_create_function(napi_env env, const char *utf8name, size_t length,
                                        napi_callback cb, void *data, napi_value *result);
extern napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t *argc,
                                    napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value value);
extern napi_status napi_define_class(napi_env env, const char *utf8name, size_t length,
                                     napi_callback constructor, void *data, size_t property_count,
                                     const napi_property_descriptor *properties,
                                     napi_value *result);
extern napi_status napi_create_promise(napi_env env, napi_deferred *deferred, napi_value *promise);
extern napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred,
                                         napi_value resolution);
extern void scr_test_fail_next_napi_scope_grow(void);
extern napi_status napi_create_external_buffer(napi_env env, size_t length, void *data,
                                               void (*finalize_cb)(napi_env env, void *data,
                                                                   void *hint),
                                               void *finalize_hint, napi_value *result);

#define SENTINEL_VAL ((napi_value)(uintptr_t)0x1234)
#define SENTINEL_DEF ((napi_deferred)(uintptr_t)0x5678)

static bool fill_slots(napi_env env, size_t count) {
  for (size_t i = 0; i < count; i++) {
    napi_value v = NULL;
    if (napi_create_double(env, (double)i, &v) != napi_ok || v == NULL) return false;
  }
  return true;
}

static bool check_last_error_generic(napi_env env) {
  const napi_extended_error_info *info = NULL;
  return napi_get_last_error_info(env, &info) == napi_ok && info != NULL &&
         info->error_code == napi_generic_failure;
}

static int g_entered = 0;

/* ── external buffers whose handle-scope allocation fails ─────────────── */
static int g_external_frees = 0;

static void external_buffer_free(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  free(data);
  g_external_frees++;
}

/* Fills the scope's inline slots, then asks for an external buffer: taking
 * the handle has to grow the scope table, and the armed failure makes that
 * grow fail. A creation that failed runs no finalizer, so the addon still owns
 * the block and frees it here; a finalizer that ran instead would free the
 * same block twice. */
static napi_value external_buffer_cb(napi_env env, napi_callback_info info) {
  (void)info;
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return NULL;
  void *data = fill_slots(env, 8) ? malloc(64) : NULL;
  napi_value out = SENTINEL_VAL;
  scr_test_fail_next_napi_scope_grow();
  napi_status status = napi_generic_failure;
  if (data != NULL)
    status = napi_create_external_buffer(env, 64, data, external_buffer_free, NULL, &out);
  if (status != napi_ok) {
    if (data != NULL) free(data);
  }
  napi_close_handle_scope(env, scope);
  if (status != napi_ok && out != NULL) {
    fprintf(stderr, "external buffer failure left an out handle\n");
  }
  return NULL;
}

static napi_value external_frees_cb(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value out = NULL;
  if (napi_create_double(env, (double)g_external_frees, &out) != napi_ok) return NULL;
  return out;
}

static napi_value test_cb(napi_env env, napi_callback_info info) {
  (void)env;
  (void)info;
  g_entered++;
  return NULL;
}

static napi_value get_entered_cb(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value out = NULL;
  if (napi_create_double(env, (double)g_entered, &out) != napi_ok) return NULL;
  return out;
}

static napi_value pad_cb(napi_env env, napi_callback_info info) {
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return NULL;
  /* Fill all 8 inline slots so the first undefined pad triggers scope growth. */
  if (!fill_slots(env, 8)) {
    napi_close_handle_scope(env, scope);
    return NULL;
  }
  napi_value argv[2] = {SENTINEL_VAL, SENTINEL_VAL};
  size_t argc = 2;
  scr_test_fail_next_napi_scope_grow();
  napi_status st = napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  bool ok = (st == napi_generic_failure && argv[0] == NULL && argv[1] == NULL &&
             check_last_error_generic(env));
  napi_close_handle_scope(env, scope);
  napi_value result = NULL;
  if (napi_get_boolean(env, ok, &result) != napi_ok) return NULL;
  return result;
}

static napi_value dummy_ctor(napi_env env, napi_callback_info info) {
  (void)env;
  (void)info;
  return NULL;
}

static bool check_creator_failure(napi_env env, size_t prefill, int kind) {
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return false;
  if (!fill_slots(env, prefill)) {
    napi_close_handle_scope(env, scope);
    return false;
  }
  napi_value out = SENTINEL_VAL;
  scr_test_fail_next_napi_scope_grow();
  napi_status st = napi_ok;
  switch (kind) {
  case 0:
    st = napi_create_string_utf8(env, "fresh-string", 12, &out);
    break;
  case 1:
    st = napi_create_double(env, 42.5, &out);
    break;
  case 2:
    st = napi_create_bigint_int64(env, -99, &out);
    break;
  case 3:
    st = napi_create_symbol(env, NULL, &out);
    break;
  case 4:
    st = napi_create_object(env, &out);
    break;
  case 5:
    st = napi_create_array(env, &out);
    break;
  case 6:
    st = napi_get_undefined(env, &out);
    break;
  case 7:
    st = napi_get_null(env, &out);
    break;
  case 8:
    st = napi_get_global(env, &out);
    break;
  case 9:
    st = napi_define_class(env, "C", 1, dummy_ctor, NULL, 0, NULL, &out);
    break;
  default:
    napi_close_handle_scope(env, scope);
    return false;
  }
  bool ok = (st == napi_generic_failure && out == NULL && check_last_error_generic(env));
  /* A follow-up allocation after the one-shot failure succeeds normally. */
  napi_value after = NULL;
  if (ok && (napi_create_string_utf8(env, "after", 5, &after) != napi_ok || after == NULL))
    ok = false;
  if (napi_close_handle_scope(env, scope) != napi_ok) ok = false;
  return ok;
}

static bool check_escape_and_promise_and_coerce(napi_env env, napi_value existing_obj) {
  /* 1. Retained-handle caller: napi_coerce_to_object on an existing object. */
  {
    napi_handle_scope scope = NULL;
    if (napi_open_handle_scope(env, &scope) != napi_ok) return false;
    if (!fill_slots(env, 8)) {
      napi_close_handle_scope(env, scope);
      return false;
    }
    napi_value out = SENTINEL_VAL;
    scr_test_fail_next_napi_scope_grow();
    napi_status st = napi_coerce_to_object(env, existing_obj, &out);
    bool ok = (st == napi_generic_failure && out == NULL && check_last_error_generic(env));
    napi_close_handle_scope(env, scope);
    if (!ok) return false;
  }

  /* 2. napi_escape_handle when the parent scope fails to grow. */
  {
    napi_handle_scope parent = NULL;
    if (napi_open_handle_scope(env, &parent) != napi_ok) return false;
    if (!fill_slots(env, 8)) {
      napi_close_handle_scope(env, parent);
      return false;
    }
    napi_escapable_handle_scope child = NULL;
    if (napi_open_escapable_handle_scope(env, &child) != napi_ok) {
      napi_close_handle_scope(env, parent);
      return false;
    }
    napi_value inner = NULL;
    if (napi_create_string_utf8(env, "escaped", 7, &inner) != napi_ok || inner == NULL) {
      napi_close_escapable_handle_scope(env, child);
      napi_close_handle_scope(env, parent);
      return false;
    }
    napi_value escaped = SENTINEL_VAL;
    scr_test_fail_next_napi_scope_grow();
    napi_status st = napi_escape_handle(env, child, inner, &escaped);
    bool ok = (st == napi_generic_failure && escaped == NULL && check_last_error_generic(env));
    /* Failed escape must not mark the scope as already escaped: retry works. */
    if (ok) {
      napi_value retried = NULL;
      st = napi_escape_handle(env, child, inner, &retried);
      if (st != napi_ok || retried != inner) ok = false;
    }
    napi_close_escapable_handle_scope(env, child);
    napi_close_handle_scope(env, parent);
    if (!ok) return false;
  }

  /* 3. napi_create_promise when pushing the promise handle fails. */
  {
    napi_handle_scope scope = NULL;
    if (napi_open_handle_scope(env, &scope) != napi_ok) return false;
    if (!fill_slots(env, 8)) {
      napi_close_handle_scope(env, scope);
      return false;
    }
    napi_deferred def = SENTINEL_DEF;
    napi_value prom = SENTINEL_VAL;
    scr_test_fail_next_napi_scope_grow();
    napi_status st = napi_create_promise(env, &def, &prom);
    bool ok = (st == napi_generic_failure && def == NULL && prom == NULL &&
               check_last_error_generic(env));
    napi_close_handle_scope(env, scope);
    if (!ok) return false;
  }

  return true;
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  /* Inline->heap transition (8 -> 32) across creators and retained callers. */
  for (int kind = 0; kind < 10; kind++) {
    if (!check_creator_failure(env, 8, kind)) {
      fprintf(stderr, "inline->heap failure check failed for kind=%d\n", kind);
      return NULL;
    }
  }
  /* Heap->heap growth (32 -> 64) for fresh string and object creators. */
  if (!check_creator_failure(env, 32, 0) || !check_creator_failure(env, 32, 4)) {
    fprintf(stderr, "heap->heap growth failure check failed\n");
    return NULL;
  }
  if (!check_escape_and_promise_and_coerce(env, exports)) {
    fprintf(stderr, "escape/promise/coerce failure check failed\n");
    return NULL;
  }

  napi_value cb = NULL, pad = NULL, get_entered = NULL, external = NULL, frees = NULL;
  if (napi_create_function(env, "cb", 2, test_cb, NULL, &cb) != napi_ok) return NULL;
  if (napi_create_function(env, "padCb", 5, pad_cb, NULL, &pad) != napi_ok) return NULL;
  if (napi_create_function(env, "getEntered", 10, get_entered_cb, NULL, &get_entered) != napi_ok)
    return NULL;
  if (napi_set_named_property(env, exports, "cb", cb) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "padCb", pad) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "getEntered", get_entered) != napi_ok) return NULL;
  if (napi_create_function(env, "externalBuffer", 14, external_buffer_cb, NULL, &external) !=
      napi_ok)
    return NULL;
  if (napi_create_function(env, "externalFrees", 13, external_frees_cb, NULL, &frees) != napi_ok)
    return NULL;
  if (napi_set_named_property(env, exports, "externalBuffer", external) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "externalFrees", frees) != napi_ok) return NULL;
  return exports;
}
