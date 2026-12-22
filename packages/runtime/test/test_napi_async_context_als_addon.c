/* Addon fixture for test_napi_async_context_als.c. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_async_context__ *napi_async_context;
typedef struct napi_callback_scope__ *napi_callback_scope;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

typedef enum {
  napi_ok = 0,
} napi_status;

extern napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t *argc,
                                    napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_get_value_int32(napi_env env, napi_value value, int32_t *result);
extern napi_status napi_get_global(napi_env env, napi_value *result);
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_create_function(napi_env env, const char *utf8name, size_t length,
                                        napi_callback cb, void *data, napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value value);
extern napi_status napi_call_function(napi_env env, napi_value recv, napi_value func, size_t argc,
                                      const napi_value *argv, napi_value *result);
extern napi_status napi_async_init(napi_env env, napi_value async_resource,
                                   napi_value async_resource_name, napi_async_context *result);
extern napi_status napi_async_destroy(napi_env env, napi_async_context async_context);
extern napi_status napi_make_callback(napi_env env, napi_async_context async_context,
                                      napi_value recv, napi_value func, size_t argc,
                                      const napi_value *argv, napi_value *result);
extern napi_status napi_open_callback_scope(napi_env env, napi_value resource_object,
                                            napi_async_context context,
                                            napi_callback_scope *result);
extern napi_status napi_close_callback_scope(napi_env env, napi_callback_scope scope);

static napi_async_context g_contexts[2] = {NULL, NULL};

static napi_value capture_cb(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {NULL};
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) return NULL;
  int32_t slot = 0;
  if (napi_get_value_int32(env, argv[0], &slot) != napi_ok || slot < 0 || slot > 1) return NULL;
  napi_value resource = NULL, name = NULL;
  if (napi_create_object(env, &resource) != napi_ok) return NULL;
  if (napi_create_string_utf8(env, "test-async", 10, &name) != napi_ok) return NULL;
  if (napi_async_init(env, resource, name, &g_contexts[slot]) != napi_ok) return NULL;
  return NULL;
}

static napi_value run_make_callback_cb(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) return NULL;
  int32_t slot = 0;
  if (napi_get_value_int32(env, argv[0], &slot) != napi_ok || slot < 0 || slot > 1) return NULL;
  napi_value global = NULL, out = NULL;
  if (napi_get_global(env, &global) != napi_ok) return NULL;
  if (napi_make_callback(env, g_contexts[slot], global, argv[1], 0, NULL, &out) != napi_ok)
    return NULL;
  return out;
}

static napi_value run_callback_scope_cb(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) return NULL;
  int32_t slot = 0;
  if (napi_get_value_int32(env, argv[0], &slot) != napi_ok || slot < 0 || slot > 1) return NULL;
  napi_value resource = NULL, global = NULL, out = NULL;
  if (napi_create_object(env, &resource) != napi_ok) return NULL;
  if (napi_get_global(env, &global) != napi_ok) return NULL;
  napi_callback_scope scope = NULL;
  if (napi_open_callback_scope(env, resource, g_contexts[slot], &scope) != napi_ok) return NULL;
  napi_status st = napi_call_function(env, global, argv[1], 0, NULL, &out);
  napi_status close_st = napi_close_callback_scope(env, scope);
  if (st != napi_ok || close_st != napi_ok) return NULL;
  return out;
}

static napi_value destroy_all_cb(napi_env env, napi_callback_info info) {
  (void)info;
  for (int i = 0; i < 2; i++) {
    if (g_contexts[i] != NULL) {
      (void)napi_async_destroy(env, g_contexts[i]);
      g_contexts[i] = NULL;
    }
  }
  return NULL;
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value f1 = NULL, f2 = NULL, f3 = NULL, f4 = NULL;
  if (napi_create_function(env, "capture", 7, capture_cb, NULL, &f1) != napi_ok) return NULL;
  if (napi_create_function(env, "runMakeCallback", 15, run_make_callback_cb, NULL, &f2) != napi_ok)
    return NULL;
  if (napi_create_function(env, "runCallbackScope", 16, run_callback_scope_cb, NULL, &f3) !=
      napi_ok)
    return NULL;
  if (napi_create_function(env, "destroyAll", 10, destroy_all_cb, NULL, &f4) != napi_ok)
    return NULL;
  if (napi_set_named_property(env, exports, "capture", f1) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "runMakeCallback", f2) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "runCallbackScope", f3) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "destroyAll", f4) != napi_ok) return NULL;
  return exports;
}
