/* A Node-API addon fixture for the harness: symbol registration
 * (napi_register_module_v1, the Node 24 NAPI_MODULE shape), handle scopes,
 * the error info, both version queries, and escaped handles.
 *
 * The addon declares the few ABI pieces it uses instead of including Node's
 * headers, so the harness needs no node-gyp and no headers download: the
 * point of the lane is that a real addon compiled against Node's published
 * ABI links against the compiled program's exported symbols. Everything it
 * prints is deterministic so the Node oracle and the compiled program can
 * be compared byte for byte (the version line excepted: the runtime reports
 * its own Node compatibility target). */
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#define NAPI_FIXTURE_CTOR __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#define NAPI_FIXTURE_CTOR __attribute__((constructor))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_escapable_handle_scope__ *napi_escapable_handle_scope;

typedef enum {
  napi_ok = 0,
  napi_invalid_arg = 1,
  napi_escape_called_twice = 12,
  napi_handle_scope_mismatch = 13,
} napi_status;

typedef struct {
  const char *error_message;
  void *engine_reserved;
  uint32_t engine_error_code;
  napi_status error_code;
} napi_extended_error_info;

typedef struct {
  uint32_t major;
  uint32_t minor;
  uint32_t patch;
  const char *release;
} napi_node_version;

extern napi_status napi_get_version(napi_env env, uint32_t *result);
extern napi_status napi_get_node_version(napi_env env, const napi_node_version **result);
extern napi_status napi_get_last_error_info(napi_env env,
                                            const napi_extended_error_info **result);
extern napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result);
extern napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope);
extern napi_status napi_open_escapable_handle_scope(napi_env env,
                                                    napi_escapable_handle_scope *result);
extern napi_status napi_close_escapable_handle_scope(napi_env env,
                                                     napi_escapable_handle_scope scope);
extern napi_status napi_escape_handle(napi_env env, napi_escapable_handle_scope scope,
                                      napi_value escapee, napi_value *result);

NAPI_FIXTURE_EXPORT int32_t node_api_module_get_api_version_v1(void);
NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 8; }

/* A marker the loader tests read: this runs only when the shared object is
 * opened, so its absence proves a load stopped before the platform loader. */
NAPI_FIXTURE_CTOR static void addon_fixture_opened(void) {
  printf("addon opened\n");
  fflush(stdout);
}

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  uint32_t api = 0;
  napi_status api_status = napi_get_version(env, &api);
  const napi_node_version *node = NULL;
  napi_status node_status = napi_get_node_version(env, &node);
  printf("versions status=%d/%d napi=%u node=%u.%u.%u release=%s\n", (int)api_status,
         (int)node_status, api, node ? node->major : 0, node ? node->minor : 0,
         node ? node->patch : 0, node && node->release ? node->release : "(null)");

  napi_handle_scope scope = NULL;
  printf("handle_scope open=%d close=%d\n", (int)napi_open_handle_scope(env, &scope),
         (int)napi_close_handle_scope(env, scope));

  napi_escapable_handle_scope escapable = NULL;
  napi_value escaped = NULL;
  napi_status open_status = napi_open_escapable_handle_scope(env, &escapable);
  napi_status escape_status = napi_escape_handle(env, escapable, exports, &escaped);
  napi_status twice_status = napi_escape_handle(env, escapable, exports, &escaped);
  napi_status close_status = napi_close_escapable_handle_scope(env, escapable);
  printf("escapable open=%d escape=%d twice=%d close=%d\n", (int)open_status,
         (int)escape_status, (int)twice_status, (int)close_status);

  /* A failing entry records its status and message for the next query. */
  napi_status bad = napi_get_version(env, NULL);
  const napi_extended_error_info *info = NULL;
  napi_status info_status = napi_get_last_error_info(env, &info);
  printf("last_error status=%d/%d code=%d message=%s\n", (int)bad, (int)info_status,
         info ? (int)info->error_code : -1,
         info && info->error_message ? info->error_message : "(null)");

  fflush(stdout);
  return exports;
}
