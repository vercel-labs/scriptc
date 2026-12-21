/* An addon that keeps an unref'd threadsafe function and releases it from its
 * environment cleanup hook. The hook runs at env teardown, after the loop has
 * stopped, so the function must still be allocated when the hook runs and
 * freed only after it. A host that frees threadsafe functions at loop stop
 * makes the release touch memory that is already gone. */
#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#define FI_HOOK_EXPORT __declspec(dllexport)
#else
#define FI_HOOK_EXPORT __attribute__((visibility("default")))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;

typedef enum { napi_ok = 0 } napi_status;

extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_create_threadsafe_function(
    napi_env env, napi_value func, napi_value async_resource, napi_value async_resource_name,
    size_t max_queue_size, size_t initial_thread_count, void *thread_finalize_data,
    void (*thread_finalize_cb)(napi_env env, void *data, void *hint), void *context,
    void (*call_js_cb)(napi_env env, napi_value js_callback, void *context, void *data),
    napi_threadsafe_function *result);
extern napi_status napi_unref_threadsafe_function(napi_env env, napi_threadsafe_function func);
extern napi_status napi_release_threadsafe_function(napi_threadsafe_function func, int mode);
extern napi_status napi_add_env_cleanup_hook(napi_env env, void (*fun)(void *arg), void *arg);

static void hook_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
}

static void hook_call_js(napi_env env, napi_value js_callback, void *context, void *data) {
  (void)env;
  (void)js_callback;
  (void)context;
  (void)data;
}

/* Runs after the loop stopped: the function must still be there. */
static void hook_release(void *arg) {
  (void)napi_release_threadsafe_function((napi_threadsafe_function)arg, 0);
}

FI_HOOK_EXPORT int32_t node_api_module_get_api_version_v1(void);
FI_HOOK_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 9; }

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value name = NULL;
  if (napi_create_string_utf8(env, "hook-release", 12, &name) != napi_ok) return exports;
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, hook_finalize, NULL,
                                      hook_call_js, &tsfn) != napi_ok)
    return exports;
  /* Unref'd on purpose: it keeps nothing alive, so the teardown meets it
   * only through the addon's own reference. */
  (void)napi_unref_threadsafe_function(env, tsfn);
  (void)napi_add_env_cleanup_hook(env, hook_release, tsfn);
  return exports;
}
