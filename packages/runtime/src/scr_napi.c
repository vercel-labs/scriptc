/* The Node-API (N-API) addon host: process.dlopen's loader, the napi_env
 * every addon sees, and the napi_* C ABI (the surface starts in PR 1: module
 * registration, handle scopes, error info, versions, fatal error).
 *
 * Why a compiled program can host an addon: an N-API addon never links
 * against Node. It calls napi_* symbols left undefined in its shared object
 * and the host process resolves them at dlopen time, so the executable's
 * own dynamic symbol table is the host. This unit is the only unit with that
 * role: it is link-gated on the `napi` runtime feature, it defines every
 * napi_* entry with default visibility, and the executable link exports
 * exactly napi_* and node_api_* symbols (see
 * compiler/src/backend/link-plan-core.ts) so an unrelated program neither
 * carries the code nor widens its symbol table.
 *
 * Value model: `napi_value` is `ScrDyn *`, the runtime's checked-dynamic
 * cell. No wrapper is allocated per value, and handing a value to an addon
 * hands it the same reference a JS frame would see. A handle scope owns a
 * +1 reference per value it hands out; an addon's outermost scope is opened
 * by the loader around its init call.
 *
 * The ABI definitions below mirror js_native_api_types.h / node_api_types.h
 * of the Node 24 oracle (internal/compatibility/node-v24.json). The runtime
 * pack is compiled without Node's headers, and an addon compiled against
 * them must link against these exact layouts, so the layouts are part of the
 * contract: status and value-type numbers, the error-info struct, the node
 * version struct, the property descriptor, and the module struct. */
#include "scr_runtime.h"
#include "scr_napi.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#include <process.h>
#include <windows.h>
#else
#include <dlfcn.h>
#include <fcntl.h>
#include <pthread.h>
#include <unistd.h>
#endif

/* ── The Node-API ABI (js_native_api_types.h / node_api_types.h) ─────── */

#define SCR_NAPI_EXPORT
#if defined(_WIN32)
#undef SCR_NAPI_EXPORT
#define SCR_NAPI_EXPORT __declspec(dllexport)
#endif

#if defined(_WIN32)
#define SCR_NAPI_CDECL __cdecl
#else
#define SCR_NAPI_CDECL
#endif

#if !defined(__cplusplus)
typedef uint16_t char16_t;
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_ref__ *napi_ref;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_escapable_handle_scope__ *napi_escapable_handle_scope;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_deferred__ *napi_deferred;

typedef enum {
  napi_ok,
  napi_invalid_arg,
  napi_object_expected,
  napi_string_expected,
  napi_name_expected,
  napi_function_expected,
  napi_number_expected,
  napi_boolean_expected,
  napi_array_expected,
  napi_generic_failure,
  napi_pending_exception,
  napi_cancelled,
  napi_escape_called_twice,
  napi_handle_scope_mismatch,
  napi_callback_scope_mismatch,
  napi_queue_full,
  napi_closing,
  napi_bigint_expected,
  napi_date_expected,
  napi_arraybuffer_expected,
  napi_detachable_arraybuffer_expected,
  napi_would_deadlock,
  napi_no_external_buffers_allowed,
  napi_cannot_run_js,
} napi_status;

typedef enum {
  napi_undefined,
  napi_null,
  napi_boolean,
  napi_number,
  napi_string,
  napi_symbol,
  napi_object,
  napi_function,
  napi_external,
  napi_bigint,
} napi_valuetype;

typedef napi_value(SCR_NAPI_CDECL *napi_callback)(napi_env env, napi_callback_info info);
typedef void(SCR_NAPI_CDECL *napi_finalize)(napi_env env, void *finalize_data,
                                             void *finalize_hint);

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

typedef struct {
  const char *utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  int attributes;
  void *data;
} napi_property_descriptor;

typedef struct {
  uint64_t lower;
  uint64_t upper;
} napi_type_tag;

typedef enum {
  napi_int8_array,
  napi_uint8_array,
  napi_uint8_clamped_array,
  napi_int16_array,
  napi_uint16_array,
  napi_int32_array,
  napi_uint32_array,
  napi_float32_array,
  napi_float64_array,
  napi_bigint64_array,
  napi_biguint64_array,
  napi_float16_array,
} napi_typedarray_type;

typedef void(SCR_NAPI_CDECL *node_api_noenv_finalize)(void *finalize_data, void *finalize_hint);
typedef struct napi_async_work__ *napi_async_work;
typedef struct napi_async_context__ *napi_async_context;
typedef struct napi_callback_scope__ *napi_callback_scope;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
struct uv_loop_s;

typedef enum {
  napi_tsfn_release = 0,
  napi_tsfn_abort = 1,
} napi_threadsafe_function_release_mode;

typedef enum {
  napi_tsfn_nonblocking = 0,
  napi_tsfn_blocking = 1,
} napi_threadsafe_function_call_mode;

typedef void(SCR_NAPI_CDECL *napi_async_execute_callback)(napi_env env, void *data);
typedef void(SCR_NAPI_CDECL *napi_async_complete_callback)(napi_env env, napi_status status,
                                                           void *data);
typedef void(SCR_NAPI_CDECL *napi_threadsafe_function_call_js)(napi_env env, napi_value js_callback,
                                                               void *context, void *data);

typedef struct napi_async_cleanup_hook_handle__ *napi_async_cleanup_hook_handle;
typedef void(SCR_NAPI_CDECL *napi_cleanup_hook)(void *arg);
typedef void(SCR_NAPI_CDECL *napi_async_cleanup_hook)(napi_async_cleanup_hook_handle handle,
                                                      void *data);

#define SCR_NAPI_STATIC (1 << 10)

typedef napi_value(SCR_NAPI_CDECL *napi_addon_register_func)(napi_env env, napi_value exports);

/* The deprecated constructor-registration struct. An addon compiled with a
 * pre-Node-24 NAPI_MODULE (or the header's deprecated NAPI_MODULE_X) fills
 * one of these and calls napi_module_register from a shared-object
 * constructor while dlopen runs. */
typedef struct napi_module {
  int nm_version;
  unsigned int nm_flags;
  const char *nm_filename;
  napi_addon_register_func nm_register_func;
  const char *nm_modname;
  void *nm_priv;
  void *reserved[4];
} napi_module;

#define SCR_NAPI_MODULE_VERSION 1
#define SCR_NAPI_AUTO_LENGTH ((size_t)-1)
#define SCR_NAPI_VERSION_SUPPORTED 9
#define SCR_NAPI_DEFAULT_MODULE_API_VERSION 8
#define SCR_NAPI_VERSION_EXPERIMENTAL 2147483647

/* ── The environment ─────────────────────────────────────────────────── */

/* One open handle scope. The 8 inline slots cover the common init call
 * without an allocation; a larger scope grows into a malloc'd array that is
 * released when the scope closes. Scopes are pooled per thread (16), so a
 * callback that opens and closes one per call allocates nothing after warmup.
 * Both opaque handle-scope types share this layout: Node's escapable scope
 * is a handle scope with two extra members, and addons never inspect it. */
typedef struct ScrNapiHandleScope {
  struct ScrNapiHandleScope *prev;
  size_t count;
  size_t cap;
  ScrDyn **slots;   /* NULL while the inline slots are in use */
  ScrDyn *inline_slots[8];
  bool escapable;
  bool escaped;
} ScrNapiHandleScope;

typedef struct napi_callback_scope__ {
  struct napi_env__ *env;
  struct napi_callback_scope__ *prev;
  ScrAlsCtx *prev_als;
} ScrNapiCallbackScope;

typedef struct ScrNapiCleanupHook {
  napi_cleanup_hook fun;
  void *arg;
  struct ScrNapiCleanupHook *next;
} ScrNapiCleanupHook;

typedef struct napi_async_cleanup_hook_handle__ {
  struct napi_env__ *env;
  napi_async_cleanup_hook hook;
  void *arg;
  /* The environment's list holds one reference and a teardown that is running
   * the hook holds another, so a helper thread completing the cleanup can
   * remove the handle without freeing what teardown is still reading. */
  size_t refs;
  /* Set once the handle is out of the environment's list: by its own remove
   * call, or by teardown, which leaves the addon's completion holding the
   * last reference (`detached`). */
  bool removed;
  bool detached;
  /* Teardown invoked the hook and its completion has not arrived: the
   * environment counts this handle until napi_remove_async_cleanup_hook
   * reports that the cleanup finished. */
  bool outstanding;
  struct napi_async_cleanup_hook_handle__ *next;
  struct napi_async_cleanup_hook_handle__ *prev;
} ScrNapiAsyncCleanupHook;

typedef struct napi_env__ {
  struct napi_env__ *next;      /* this thread's live envs, for teardown */
  char *module_filename;        /* file:// URL of module.filename, or "" */
  uint32_t module_api_version;
  ScrNapiHandleScope *scope_top;
  ScrNapiCallbackScope *callback_scope_top;
  napi_extended_error_info last_error;
  void *instance_data;
  napi_finalize instance_data_finalize;
  void *instance_data_hint;
  ScrNapiCleanupHook *cleanup_hooks;
  ScrNapiAsyncCleanupHook *async_cleanup_hooks;
  /* Async cleanup hooks teardown invoked whose completion has not arrived.
   * The instance data's finalizer frees the addon's state, and those hooks
   * still run with it, so teardown waits for this to reach zero first. */
  size_t async_hooks_pending;
} ScrNapiEnv;

#define SCR_NAPI_SCOPE_POOL 16

static SCR_TL ScrNapiEnv *scr_napi_envs;
static SCR_TL ScrNapiHandleScope *scr_napi_scope_pool[SCR_NAPI_SCOPE_POOL];
static SCR_TL size_t scr_napi_scope_pool_len;
static SCR_TL bool scr_napi_teardown_registered;
static void scr_napi_teardown(void);
static void *scr_napi_symbol(void *handle, const char *name);
/* Declared later in this unit; the property surface above uses both. */
static bool scr_napi_object_like(const ScrDyn *value);
static void scr_napi_throw_to_object(void);
/* Defined by scr_json.c's JavaScript object model build, which every addon
 * program links: the `napi` feature selects jsObjectModel, and the pack's
 * js-om variant of scr_json.c carries these. */
bool scr_dyn_arr_index_key(const char *data, size_t len, size_t *out);
bool scr_dyn_arr_sparse_put(ScrDyn *arr, size_t idx, ScrDyn *value);
/* The module a constructor-registered addon leaves for the loader. dlopen
 * runs that constructor on the calling thread, so the pending list is
 * thread-local and needs no lock (Node's thread_local_modpending has the
 * same shape). */
typedef struct ScrNapiPendingModule {
  napi_module *module;
  struct ScrNapiPendingModule *next;
} ScrNapiPendingModule;
static SCR_TL ScrNapiPendingModule *scr_napi_pending_modules;
/* A constructor-registered addon's init, kept with the handle dlopen gave
 * it. A second load of the same shared object (through another path, or on
 * another worker) gets the same handle without running the constructor
 * again, so the init must stay reachable: Node keeps the loaded module in
 * its addon list and re-runs init for every load. The registry is
 * process-wide because dlopen handles are, and locked because workers load
 * addons too. */
typedef struct ScrNapiLegacyModule {
  void *handle;
  napi_addon_register_func init;
  struct ScrNapiLegacyModule *next;
} ScrNapiLegacyModule;
static ScrNapiLegacyModule *scr_napi_legacy_modules;
#if defined(_WIN32)
static SRWLOCK scr_napi_legacy_lock = SRWLOCK_INIT;
#define SCR_NAPI_LEGACY_LOCK() AcquireSRWLockExclusive(&scr_napi_legacy_lock)
#define SCR_NAPI_LEGACY_UNLOCK() ReleaseSRWLockExclusive(&scr_napi_legacy_lock)
static SRWLOCK scr_napi_load_lock = SRWLOCK_INIT;
#define SCR_NAPI_LOAD_LOCK() AcquireSRWLockExclusive(&scr_napi_load_lock)
#define SCR_NAPI_LOAD_UNLOCK() ReleaseSRWLockExclusive(&scr_napi_load_lock)
#else
static pthread_mutex_t scr_napi_legacy_lock = PTHREAD_MUTEX_INITIALIZER;
#define SCR_NAPI_LEGACY_LOCK() (void)pthread_mutex_lock(&scr_napi_legacy_lock)
#define SCR_NAPI_LEGACY_UNLOCK() (void)pthread_mutex_unlock(&scr_napi_legacy_lock)
static pthread_mutex_t scr_napi_load_lock = PTHREAD_MUTEX_INITIALIZER;
#define SCR_NAPI_LOAD_LOCK() (void)pthread_mutex_lock(&scr_napi_load_lock)
#define SCR_NAPI_LOAD_UNLOCK() (void)pthread_mutex_unlock(&scr_napi_load_lock)
#endif
/* One load at a time, from dlopen through the registration it runs: a
 * worker that dlopens the same shared object while another thread's dlopen
 * is still running its constructor gets the handle without a constructor of
 * its own, and must not look the handle up before the first thread has
 * recorded the registration. The load lock makes that whole step atomic;
 * the registry lock below stays the short critical section for lookups. */

static void scr_napi_throw_to_object(void);

/* The messages napi_get_last_error_info reports, indexed by napi_status:
 * Node's exact table (js_native_api_v8.cc). */
static const char *const scr_napi_error_messages[] = {
    NULL,
    "Invalid argument",
    "An object was expected",
    "A string was expected",
    "A string or symbol was expected",
    "A function was expected",
    "A number was expected",
    "A boolean was expected",
    "An array was expected",
    "Unknown failure",
    "An exception is pending",
    "The async work item was cancelled",
    "napi_escape_handle already called on scope",
    "Invalid handle scope usage",
    "Invalid callback scope usage",
    "Thread-safe function queue is full",
    "Thread-safe function handle is closing",
    "A bigint was expected",
    "A date was expected",
    "An arraybuffer was expected",
    "A detachable arraybuffer was expected",
    "Main thread would deadlock",
    "External buffers are not allowed",
    "Cannot run JavaScript",
};

static napi_status scr_napi_clear_last_error(napi_env env) {
  env->last_error.error_message = NULL;
  env->last_error.engine_reserved = NULL;
  env->last_error.engine_error_code = 0;
  env->last_error.error_code = napi_ok;
  return napi_ok;
}

static napi_status scr_napi_set_last_error(napi_env env, napi_status status) {
  env->last_error.error_code = status;
  return status;
}

/* ── Handle scopes ───────────────────────────────────────────────────── */

static ScrNapiHandleScope *scr_napi_scope_alloc(void) {
  ScrNapiHandleScope *scope;
  if (scr_napi_scope_pool_len > 0) scope = scr_napi_scope_pool[--scr_napi_scope_pool_len];
  else scope = (ScrNapiHandleScope *)calloc(1, sizeof *scope);
  if (scope == NULL) return NULL;
  scope->prev = NULL;
  scope->count = 0;
  scope->cap = 0;
  scope->slots = NULL;
  scope->escapable = false;
  scope->escaped = false;
  return scope;
}

static void scr_napi_scope_free(ScrNapiHandleScope *scope) {
  free(scope->slots);
  scope->slots = NULL;
  if (scr_napi_scope_pool_len < SCR_NAPI_SCOPE_POOL) {
    scr_napi_scope_pool[scr_napi_scope_pool_len++] = scope;
    return;
  }
  free(scope);
}

#ifdef SCR_RC_AUDIT
/* Runtime-test hook: fail the next handle-scope table growth on the calling
 * thread so tests can exercise the OOM failure path deterministically. */
static SCR_TL _Atomic int scr_test_napi_scope_grow_fail = 0;

SCR_NAPI_EXPORT void scr_test_fail_next_napi_scope_grow(void) {
  atomic_store_explicit(&scr_test_napi_scope_grow_fail, 1, memory_order_release);
}
#endif

/* Takes ownership of `value`'s reference (the caller's +1 moves into the
 * scope). Returns false on allocation failure after releasing `value` once so
 * the caller never leaks or double-releases it. */
static bool scr_napi_scope_push(ScrNapiHandleScope *scope, ScrDyn *value) {
  if (scope->slots == NULL &&
      scope->count < sizeof scope->inline_slots / sizeof scope->inline_slots[0]) {
    scope->inline_slots[scope->count++] = value;
    return true;
  }
  if (scope->slots == NULL || scope->count == scope->cap) {
    if (scope->slots != NULL && scope->cap > SIZE_MAX / 2 / sizeof *scope->slots) {
      scr_dyn_release(value);
      return false;
    }
    size_t cap = scope->slots == NULL ? 32 : scope->cap * 2;
    ScrDyn **grown = NULL;
#ifdef SCR_RC_AUDIT
    if (!atomic_exchange_explicit(&scr_test_napi_scope_grow_fail, 0, memory_order_acq_rel))
#endif
      grown = (ScrDyn **)realloc(scope->slots, cap * sizeof *grown);
    if (grown == NULL) {
      /* Out of memory: release the caller's +1 once and report failure so the
       * caller clears its out handle instead of returning a freed pointer. */
      scr_dyn_release(value);
      return false;
    }
    if (scope->slots == NULL) {
      /* Move the inline slots over once. */
      memcpy(grown, scope->inline_slots, scope->count * sizeof *grown);
      memset(scope->inline_slots, 0, sizeof scope->inline_slots);
    }
    scope->slots = grown;
    scope->cap = cap;
  }
  scope->slots[scope->count++] = value;
  return true;
}

/* The value as an addon-visible napi_value, retained into the scope. Returns
 * NULL on handle-scope allocation failure after releasing the retain once. */
static napi_value scr_napi_handle(napi_env env, ScrDyn *value) {
  if (value == NULL) return NULL;
  /* The env always has a scope open when an addon can see a value (the
   * loader opens one around init; PR 4 opens one around every callback).
   * Without one the reference stays with the env rather than dangling. */
  scr_dyn_retain(value);
  if (env->scope_top != NULL && !scr_napi_scope_push(env->scope_top, value)) return NULL;
  return (napi_value)value;
}

/* Opens the outermost scope of one addon call: the scope every handle the
 * call hands out belongs to. Returns the scope, or NULL when out of
 * memory. */
static ScrNapiHandleScope *scr_napi_open_outer_scope(napi_env env) {
  ScrNapiHandleScope *scope = scr_napi_scope_alloc();
  if (scope == NULL) return NULL;
  scope->prev = env->scope_top;
  env->scope_top = scope;
  return scope;
}

static void scr_napi_close_scope(ScrNapiEnv *env, ScrNapiHandleScope *scope) {
  env->scope_top = scope->prev;
  for (size_t i = scope->count; i > 0; i--) {
    ScrDyn *value = scope->slots != NULL ? scope->slots[i - 1] : scope->inline_slots[i - 1];
    scr_dyn_release(value);
  }
  scope->count = 0;
  if (scope->slots != NULL) memset(scope->slots, 0, scope->cap * sizeof *scope->slots);
  scr_napi_scope_free(scope);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_open_handle_scope(napi_env env,
                                                                  napi_handle_scope *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  scr_napi_clear_last_error(env);
  ScrNapiHandleScope *scope = scr_napi_scope_alloc();
  if (scope == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  scope->prev = env->scope_top;
  env->scope_top = scope;
  *result = (napi_handle_scope)scope;
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_close_handle_scope(napi_env env,
                                                                   napi_handle_scope scope) {
  if (env == NULL) return napi_invalid_arg;
  if (scope == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiHandleScope *open = (ScrNapiHandleScope *)scope;
  if (env->scope_top != open) return scr_napi_set_last_error(env, napi_handle_scope_mismatch);
  scr_napi_close_scope(env, open);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_open_escapable_handle_scope(
    napi_env env, napi_escapable_handle_scope *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  scr_napi_clear_last_error(env);
  ScrNapiHandleScope *scope = scr_napi_scope_alloc();
  if (scope == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  scope->prev = env->scope_top;
  scope->escapable = true;
  env->scope_top = scope;
  *result = (napi_escapable_handle_scope)scope;
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_close_escapable_handle_scope(
    napi_env env, napi_escapable_handle_scope scope) {
  if (env == NULL) return napi_invalid_arg;
  if (scope == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiHandleScope *open = (ScrNapiHandleScope *)scope;
  if (env->scope_top != open) return scr_napi_set_last_error(env, napi_handle_scope_mismatch);
  scr_napi_close_scope(env, open);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_escape_handle(napi_env env,
                                                               napi_escapable_handle_scope scope,
                                                               napi_value escapee,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  ScrNapiHandleScope *open = (ScrNapiHandleScope *)scope;
  if (open == NULL || result == NULL || escapee == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  if (!open->escapable || env->scope_top != open)
    return scr_napi_set_last_error(env, napi_handle_scope_mismatch);
  if (open->escaped) return scr_napi_set_last_error(env, napi_escape_called_twice);
  /* The escaped value joins the parent scope, which owns one reference for
   * it; the original slot still releases its own reference when this scope
   * closes, so the value survives exactly once. An escape from the loader's
   * outermost scope has no parent to keep it: the addon's own scope stack
   * is then unbalanced (Node would have reclaimed it too). */
  if (open->prev != NULL) {
    scr_dyn_retain((ScrDyn *)escapee);
    if (!scr_napi_scope_push(open->prev, (ScrDyn *)escapee)) {
      *result = NULL;
      return scr_napi_set_last_error(env, napi_generic_failure);
    }
  }
  open->escaped = true;
  *result = escapee;
  return scr_napi_clear_last_error(env);
}

/* ── Error info, versions, fatal error ───────────────────────────────── */

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_last_error_info(
    napi_env env, const napi_extended_error_info **result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (env->last_error.error_code <= napi_cannot_run_js) {
    env->last_error.error_message = scr_napi_error_messages[env->last_error.error_code];
  }
  if (env->last_error.error_code == napi_ok) scr_napi_clear_last_error(env);
  *result = &env->last_error;
  return napi_ok;
}

/* napi_get_version reports the highest Node-API version whose full surface
 * the runtime answers. PR 1 ships the loading core, so the number is a
 * promise the next PRs widen; the design's milestones raise it to 9 with
 * the full v9 surface and to 10 with the six v10 wrappers. */
SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_version(napi_env env, uint32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = SCR_NAPI_VERSION_SUPPORTED;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_node_version(
    napi_env env, const napi_node_version **result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  /* process.versions.node is the compatibility target the runtime answers
   * against (scr_lib.c); report the same version here so an addon that
   * branches on the Node version sees one runtime. */
  static SCR_TL napi_node_version version;
  if (version.release == NULL) {
    ScrStr *text = scr_process_versions_node();
    unsigned long parts[3] = {0, 0, 0};
    size_t part = 0;
    for (size_t i = 0; text != NULL && i < text->len && part < 3; i++) {
      char c = text->data[i];
      if (c == '.') {
        part++;
      } else if (c >= '0' && c <= '9') {
        parts[part] = parts[part] * 10 + (unsigned long)(c - '0');
      }
    }
    scr_str_release(text);
    version.major = (uint32_t)parts[0];
    version.minor = (uint32_t)parts[1];
    version.patch = (uint32_t)parts[2];
    version.release = "node";
  }
  *result = &version;
  return scr_napi_clear_last_error(env);
}

/* ── Primitive values, strings, symbols, BigInt, Dates (PR 2) ─────────
 *
 * Every creator returns a value owned by the active handle scope, exactly
 * as Node hands the caller a handle; the caller never owns the reference.
 * Readers accept only the exact kind and answer Node's *_expected status
 * otherwise. */

typedef uint16_t scr_napi_char16;

/** Whether a decode of `units` input units can be sized at `per_unit` bytes
 * each plus a terminator without wrapping size_t. Past that the length
 * cannot describe a real buffer, and the multiplication would size the
 * allocation below the bytes a decode writes into it. */
static bool scr_napi_sizes(size_t units, size_t per_unit) {
  return units <= (SIZE_MAX - 1) / per_unit;
}

/** Moves a fresh value's +1 reference into the active scope (the handle the
 * caller sees). Returns NULL on handle-scope allocation failure after
 * releasing `value` once. */
static napi_value scr_napi_take(napi_env env, ScrDyn *value) {
  if (value == NULL) return NULL;
  if (env->scope_top != NULL && !scr_napi_scope_push(env->scope_top, value)) return NULL;
  return (napi_value)value;
}

/** Moves `value`'s +1 reference into the active scope and writes its handle to
 * `*result`. On allocation failure, releases `value` once, clears `*result`,
 * and returns napi_generic_failure. */
static napi_status scr_napi_return_value(napi_env env, ScrDyn *value, napi_value *result) {
  napi_value handle = scr_napi_take(env, value);
  if (handle == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  *result = handle;
  return scr_napi_clear_last_error(env);
}

/** NAPI_PREAMBLE: clear the last error, then refuse an entry that would run
 * JavaScript while an exception is pending. */
static napi_status scr_napi_preamble(napi_env env) {
  if (scr_exc_pending()) {
    scr_napi_set_last_error(env, napi_pending_exception);
    return napi_pending_exception;
  }
  return scr_napi_clear_last_error(env);
}

/** One UTF-8 code point, replacing an invalid sequence with U+FFFD. As
 * V8's decoder does, an invalid sequence is consumed by its maximal
 * subpart: a truncated lead-and-continuations run eats the continuation
 * bytes present and leaves a following valid character alone, a bad
 * continuation eats the valid prefix before it, and an out-of-range code
 * point (an overlong form, a surrogate, or above U+10FFFF) eats only its
 * lead byte. A lead byte above 0xF4 can encode no code point at all, so it
 * eats only itself and each byte after it starts its own subpart, as V8's
 * first-byte table answers for 0xF5..0xFF. `adv` is always at least one. */
static uint32_t scr_napi_decode_utf8(const unsigned char *p, size_t len, size_t *adv) {
  unsigned char b0 = p[0];
  if (b0 < 0x80) {
    *adv = 1;
    return b0;
  }
  size_t need;
  uint32_t cp, min;
  if ((b0 & 0xE0) == 0xC0) {
    need = 2;
    cp = b0 & 0x1F;
    min = 0x80;
  } else if ((b0 & 0xF0) == 0xE0) {
    need = 3;
    cp = b0 & 0x0F;
    min = 0x800;
  } else if ((b0 & 0xF8) == 0xF0 && b0 <= 0xF4) {
    need = 4;
    cp = b0 & 0x07;
    min = 0x10000;
  } else {
    *adv = 1;
    return 0xFFFD;
  }
  /* V8 narrows the second byte by the lead: U+0800..U+0FFF (E0) takes
   * A0..BF, the surrogate range's lead ED takes 80..9F, and the highest
   * planes' F0/F4 take 90..BF / 80..8F. A byte outside that range makes the
   * lead alone the invalid subpart, so a following continuation byte starts
   * its own replacement. */
  if (len >= 2) {
    unsigned char lo = 0x80, hi = 0xBF;
    if (b0 == 0xE0) lo = 0xA0;
    else if (b0 == 0xED) hi = 0x9F;
    else if (b0 == 0xF0) lo = 0x90;
    else if (b0 == 0xF4) hi = 0x8F;
    if (p[1] < lo || p[1] > hi) {
      *adv = 1;
      return 0xFFFD;
    }
  }
  for (size_t i = 1; i < need; i++) {
    if (i >= len) {
      *adv = len; /* the continuation bytes present are one replacement */
      return 0xFFFD;
    }
    if ((p[i] & 0xC0) != 0x80) {
      *adv = i; /* the valid prefix is one replacement */
      return 0xFFFD;
    }
    cp = (cp << 6) | (p[i] & 0x3F);
  }
  if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
    *adv = 1;
    return 0xFFFD;
  }
  *adv = need;
  return cp;
}

/** One code point of the runtime's WTF-8 storage (a lone surrogate keeps
 * its own value). */
static uint32_t scr_napi_decode_wtf8(const unsigned char *p, size_t len, size_t *adv) {
  unsigned char b0 = p[0];
  if (b0 < 0x80) {
    *adv = 1;
    return b0;
  }
  size_t need;
  uint32_t cp;
  if ((b0 & 0xE0) == 0xC0) {
    need = 2;
    cp = b0 & 0x1F;
  } else if ((b0 & 0xF0) == 0xE0) {
    need = 3;
    cp = b0 & 0x0F;
  } else if ((b0 & 0xF8) == 0xF0) {
    need = 4;
    cp = b0 & 0x07;
  } else {
    *adv = 1;
    return 0xFFFD;
  }
  if (len < need) {
    *adv = 1;
    return 0xFFFD;
  }
  for (size_t i = 1; i < need; i++) {
    if ((p[i] & 0xC0) != 0x80) {
      *adv = 1;
      return 0xFFFD;
    }
    cp = (cp << 6) | (p[i] & 0x3F);
  }
  if (cp > 0x10FFFF) cp = 0xFFFD;
  *adv = need;
  return cp;
}

/** A normalized WTF-8 string of `len` UTF-8 bytes (invalid sequences become
 * U+FFFD, as V8 does when it copies one). */
static ScrStr *scr_napi_str_from_utf8(const char *data, size_t len) {
  /* Three bytes per input byte is the most a decode writes (an invalid byte
   * is U+FFFD). */
  if (!scr_napi_sizes(len, 3)) return NULL;
  char *out = (char *)malloc(len * 3 + 1);
  if (out == NULL) return NULL;
  size_t w = 0, i = 0;
  while (i < len) {
    size_t adv = 0;
    uint32_t cp = scr_napi_decode_utf8((const unsigned char *)data + i, len - i, &adv);
    w += scr_wtf8_put(out + w, cp);
    i += adv;
  }
  ScrStr *s = scr_str_new(out, w);
  free(out);
  return s;
}

/** A WTF-8 string of `units` UTF-16 code units (a pair combines; a lone
 * surrogate keeps its own value). */
static ScrStr *scr_napi_str_from_utf16(const scr_napi_char16 *units, size_t n) {
  if (!scr_napi_sizes(n, 3)) return NULL;
  char *out = (char *)malloc(n * 3 + 1);
  if (out == NULL) return NULL;
  size_t w = 0, i = 0;
  while (i < n) {
    uint32_t cp = units[i];
    if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < n && units[i + 1] >= 0xDC00 &&
        units[i + 1] <= 0xDFFF) {
      cp = 0x10000 + ((cp - 0xD800) << 10) + (units[i + 1] - 0xDC00);
      i++;
    }
    w += scr_wtf8_put(out + w, cp);
    i++;
  }
  ScrStr *s = scr_str_new(out, w);
  free(out);
  return s;
}

/** A WTF-8 string of `len` Latin-1 bytes. */
static ScrStr *scr_napi_str_from_latin1(const char *data, size_t len) {
  if (!scr_napi_sizes(len, 2)) return NULL;
  char *out = (char *)malloc(len * 2 + 1);
  if (out == NULL) return NULL;
  size_t w = 0;
  for (size_t i = 0; i < len; i++) w += scr_wtf8_put(out + w, (unsigned char)data[i]);
  ScrStr *s = scr_str_new(out, w);
  free(out);
  return s;
}

/** UTF-8 length of a string: the WTF-8 length (a lone surrogate occupies
 * the same three bytes its U+FFFD replacement does). */
static size_t scr_napi_utf8_len(const ScrStr *s) { return s->len; }

/** Copies a string as UTF-8, truncated at a code-point boundary, and
 * NUL-terminates. Returns the bytes copied. */
static size_t scr_napi_copy_utf8(const ScrStr *s, char *buf, size_t bufsize) {
  if (bufsize == 0) return 0;
  char *owned = NULL;
  const char *bytes = scr_str_utf8(s, &owned);
  size_t len = s->len;
  size_t limit = bufsize - 1;
  size_t cut = len <= limit ? len : limit;
  if (cut < len) {
    while (cut > 0 && ((unsigned char)bytes[cut] & 0xC0) == 0x80) cut--;
  }
  memcpy(buf, bytes, cut);
  buf[cut] = '\0';
  scr_str_utf8_end(owned);
  return cut;
}

/** Copies at most `units` UTF-16 code units; returns the units copied. */
static size_t scr_napi_copy_utf16(const ScrStr *s, scr_napi_char16 *out, size_t units) {
  size_t w = 0, i = 0;
  while (i < s->len && w < units) {
    size_t adv = 0;
    uint32_t cp = scr_napi_decode_wtf8((const unsigned char *)s->data + i, s->len - i, &adv);
    if (cp >= 0x10000) {
      /* A buffer with room for one more unit takes the high surrogate and
       * stops (a code-unit prefix, as V8 writes it). */
      out[w++] = (scr_napi_char16)(0xD800 + ((cp - 0x10000) >> 10));
      if (w == units) break;
      out[w++] = (scr_napi_char16)(0xDC00 + ((cp - 0x10000) & 0x3FF));
    } else {
      out[w++] = (scr_napi_char16)cp;
    }
    i += adv;
  }
  return w;
}

/** Copies at most `bytes` Latin-1 bytes: the low byte of each UTF-16 code
 * unit, as V8's Write does (U+0100's units are 0x0100, so it writes 0x00).
 * Returns the bytes written. */
static size_t scr_napi_copy_latin1(const ScrStr *s, char *out, size_t bytes) {
  size_t w = 0, i = 0;
  while (i < s->len && w < bytes) {
    size_t adv = 0;
    uint32_t cp = scr_napi_decode_wtf8((const unsigned char *)s->data + i, s->len - i, &adv);
    if (cp >= 0x10000) {
      uint32_t v = cp - 0x10000;
      out[w++] = (char)((0xD800 + (v >> 10)) & 0xFF);
      if (w < bytes) out[w++] = (char)((0xDC00 + (v & 0x3FF)) & 0xFF);
    } else {
      out[w++] = (char)(cp & 0xFF);
    }
    i += adv;
  }
  return w;
}

/** Node's ToInt32 over a double. */
static int32_t scr_napi_double_to_int32(double number) {
  if (number != number || number == 0.0 || number == 1.0 / 0.0 || number == -1.0 / 0.0) return 0;
  double truncated = number < 0 ? -__builtin_floor(-number) : __builtin_floor(number);
  double wrapped = __builtin_fmod(truncated, 4294967296.0);
  if (wrapped < 0) wrapped += 4294967296.0;
  if (wrapped >= 2147483648.0) wrapped -= 4294967296.0;
  return (int32_t)wrapped;
}

static uint32_t scr_napi_double_to_uint32(double number) {
  if (number != number || number == 0.0 || number == 1.0 / 0.0 || number == -1.0 / 0.0) return 0;
  double truncated = number < 0 ? -__builtin_floor(-number) : __builtin_floor(number);
  double wrapped = __builtin_fmod(truncated, 4294967296.0);
  if (wrapped < 0) wrapped += 4294967296.0;
  return (uint32_t)wrapped;
}

static int64_t scr_napi_double_to_int64(double number) {
  /* Node's IntegerValue answers 0 for NaN and both infinities. */
  if (number != number || number == 0.0 || number == 1.0 / 0.0 || number == -1.0 / 0.0) return 0;
  if (number >= 9223372036854775808.0) return INT64_MAX;
  if (number <= -9223372036854775809.0) return INT64_MIN;
  return (int64_t)number;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_undefined(napi_env env, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_retain(scr_dyn_undefined()), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_null(napi_env env, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_null(), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_global(napi_env env, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *global = scr_global_object();
  return scr_napi_return_value(env, scr_dyn_retain(global), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_boolean(napi_env env, bool value,
                                                            napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_bool(value), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_double(napi_env env, double value,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_num(value), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_int32(napi_env env, int32_t value,
                                                              napi_value *result) {
  return napi_create_double(env, (double)value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_uint32(napi_env env, uint32_t value,
                                                               napi_value *result) {
  return napi_create_double(env, (double)value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_int64(napi_env env, int64_t value,
                                                              napi_value *result) {
  return napi_create_double(env, (double)value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_string_utf8(napi_env env, const char *str,
                                                                   size_t length,
                                                                   napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL || str == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (length == SCR_NAPI_AUTO_LENGTH) length = strlen(str);
  ScrStr *text = scr_napi_str_from_utf8(str, length);
  if (text == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_dyn_new_str(text);
  scr_str_release(text);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_string_utf16(napi_env env,
                                                                    const char16_t *str,
                                                                    size_t length,
                                                                    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL || str == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (length == SCR_NAPI_AUTO_LENGTH) {
    length = 0;
    while (str[length] != 0) length++;
  }
  ScrStr *text = scr_napi_str_from_utf16(str, length);
  if (text == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_dyn_new_str(text);
  scr_str_release(text);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_string_latin1(napi_env env, const char *str,
                                                                     size_t length,
                                                                     napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL || str == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (length == SCR_NAPI_AUTO_LENGTH) length = strlen(str);
  ScrStr *text = scr_napi_str_from_latin1(str, length);
  if (text == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_dyn_new_str(text);
  scr_str_release(text);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_symbol(napi_env env, napi_value description,
                                                              napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrStr *desc = NULL;
  if (description != NULL) {
    ScrDyn *d = (ScrDyn *)description;
    if (d->kind != SCR_DYN_STR) return scr_napi_set_last_error(env, napi_string_expected);
    desc = d->v.str;
  }
  ScrSym *sym = scr_sym_new(desc);
  if (sym == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_dyn_new_symbol(sym);
  scr_sym_release(sym);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_symbol_for(napi_env env,
                                                               const char *utf8description,
                                                               size_t length,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL || utf8description == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  if (length == SCR_NAPI_AUTO_LENGTH) length = strlen(utf8description);
  ScrStr *desc = scr_napi_str_from_utf8(utf8description, length);
  if (desc == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrSym *sym = scr_sym_for(desc);
  scr_str_release(desc);
  if (sym == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_dyn_new_symbol(sym);
  scr_sym_release(sym);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_typeof(napi_env env, napi_value value,
                                                        napi_valuetype *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  switch (((ScrDyn *)value)->kind) {
  case SCR_DYN_UNDEF:
    *result = napi_undefined;
    break;
  case SCR_DYN_NULL:
    *result = napi_null;
    break;
  case SCR_DYN_BOOL:
    *result = napi_boolean;
    break;
  case SCR_DYN_NUM:
    *result = napi_number;
    break;
  case SCR_DYN_STR:
    *result = napi_string;
    break;
  case SCR_DYN_SYMBOL:
    *result = napi_symbol;
    break;
  case SCR_DYN_FUNC:
    *result = napi_function;
    break;
  case SCR_DYN_BIGINT:
    *result = napi_bigint;
    break;
  case SCR_DYN_HANDLE:
    /* A value napi_create_external made is napi_external; every other handle
     * is an object, as it is in Node. */
    *result = ((ScrDyn *)value)->v.handle.tag == SCR_DYNH_NAPI_EXTERNAL ? napi_external : napi_object;
    break;
  default:
    *result = napi_object;
    break;
  }
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_double(napi_env env, napi_value value,
                                                                  double *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_NUM) return scr_napi_set_last_error(env, napi_number_expected);
  *result = v->v.num;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_int32(napi_env env, napi_value value,
                                                                 int32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_NUM) return scr_napi_set_last_error(env, napi_number_expected);
  *result = scr_napi_double_to_int32(v->v.num);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_uint32(napi_env env, napi_value value,
                                                                  uint32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_NUM) return scr_napi_set_last_error(env, napi_number_expected);
  *result = scr_napi_double_to_uint32(v->v.num);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_int64(napi_env env, napi_value value,
                                                                 int64_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_NUM) return scr_napi_set_last_error(env, napi_number_expected);
  *result = scr_napi_double_to_int64(v->v.num);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_bool(napi_env env, napi_value value,
                                                                bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_BOOL) return scr_napi_set_last_error(env, napi_boolean_expected);
  *result = v->v.b;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_string_utf8(napi_env env,
                                                                      napi_value value, char *buf,
                                                                      size_t bufsize,
                                                                      size_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_STR) return scr_napi_set_last_error(env, napi_string_expected);
  if (buf == NULL) {
    if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
    *result = scr_napi_utf8_len(v->v.str);
    return scr_napi_clear_last_error(env);
  }
  size_t copied = scr_napi_copy_utf8(v->v.str, buf, bufsize);
  if (result != NULL) *result = copied;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_string_utf16(napi_env env,
                                                                       napi_value value,
                                                                       char16_t *buf,
                                                                       size_t bufsize,
                                                                       size_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_STR) return scr_napi_set_last_error(env, napi_string_expected);
  if (buf == NULL) {
    if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
    *result = (size_t)scr_str_utf16_len(v->v.str);
    return scr_napi_clear_last_error(env);
  }
  size_t copied = bufsize == 0 ? 0 : scr_napi_copy_utf16(v->v.str, buf, bufsize - 1);
  if (bufsize != 0) buf[copied] = 0;
  if (result != NULL) *result = copied;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_string_latin1(napi_env env,
                                                                        napi_value value,
                                                                        char *buf, size_t bufsize,
                                                                        size_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_STR) return scr_napi_set_last_error(env, napi_string_expected);
  if (buf == NULL) {
    if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
    *result = (size_t)scr_str_utf16_len(v->v.str);
    return scr_napi_clear_last_error(env);
  }
  size_t copied = bufsize == 0 ? 0 : scr_napi_copy_latin1(v->v.str, buf, bufsize - 1);
  if (bufsize != 0) buf[copied] = '\0';
  if (result != NULL) *result = copied;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_bigint_int64(napi_env env, int64_t value,
                                                                    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBigInt *big = scr_bigint_from_i64(value);
  ScrDyn *boxed = scr_dyn_new_bigint(big);
  scr_bigint_release(big);
  return scr_napi_return_value(env, boxed, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_bigint_uint64(napi_env env, uint64_t value,
                                                                     napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBigInt *big = scr_bigint_from_u64(value);
  ScrDyn *boxed = scr_dyn_new_bigint(big);
  scr_bigint_release(big);
  return scr_napi_return_value(env, boxed, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_bigint_words(napi_env env, int sign_bit,
                                                                    size_t word_count,
                                                                    const uint64_t *words,
                                                                    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (words == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (word_count > 1073741824) return scr_napi_set_last_error(env, napi_invalid_arg);
  char *hex = (char *)malloc(word_count * 16 + 3);
  if (hex == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  size_t w = 0;
  hex[w++] = '0';
  hex[w++] = 'x';
  for (size_t i = word_count; i > 0; i--) {
    char part[17];
    snprintf(part, sizeof part, "%016llx", (unsigned long long)words[i - 1]);
    memcpy(hex + w, part, 16);
    w += 16;
  }
  if (word_count == 0) hex[w++] = '0';
  ScrStr *text = scr_str_new(hex, w);
  free(hex);
  ScrBigInt *big = scr_bigint_parse(text);
  scr_str_release(text);
  if (big == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  /* A zero magnitude has no sign. */
  uint64_t magnitude = 0;
  uint32_t magnitude_words = 0;
  bool nonzero = scr_bigint_mag64(big, &magnitude, &magnitude_words) != 0;
  if (sign_bit && nonzero) {
    ScrBigInt *negated = scr_bigint_neg(big);
    scr_bigint_release(big);
    big = negated;
  }
  ScrDyn *boxed = scr_dyn_new_bigint(big);
  scr_bigint_release(big);
  return scr_napi_return_value(env, boxed, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_bigint_int64(napi_env env,
                                                                       napi_value value,
                                                                       int64_t *result,
                                                                       bool *lossless) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL || lossless == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_BIGINT) return scr_napi_set_last_error(env, napi_bigint_expected);
  uint64_t mag = 0;
  uint32_t words = 0;
  int sign = scr_bigint_mag64(v->v.bigint, &mag, &words);
  *lossless = sign == 0 || (words <= 1 && (sign > 0 ? mag <= 9223372036854775807ULL
                                                    : mag <= 9223372036854775808ULL));
  *result = sign < 0 ? (int64_t)(0 - mag) : (int64_t)mag;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_bigint_uint64(napi_env env,
                                                                        napi_value value,
                                                                        uint64_t *result,
                                                                        bool *lossless) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL || lossless == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_BIGINT) return scr_napi_set_last_error(env, napi_bigint_expected);
  uint64_t mag = 0;
  uint32_t words = 0;
  int sign = scr_bigint_mag64(v->v.bigint, &mag, &words);
  *lossless = sign >= 0 && words <= 1;
  *result = sign < 0 ? (uint64_t)(0 - mag) : mag;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_bigint_words(napi_env env,
                                                                       napi_value value,
                                                                       int *sign_bit,
                                                                       size_t *word_count,
                                                                       uint64_t *words) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || word_count == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind != SCR_DYN_BIGINT) return scr_napi_set_last_error(env, napi_bigint_expected);
  ScrStr *text = scr_bigint_to_string(v->v.bigint, 16);
  if (text == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  size_t digits = 0;
  int negative = 0;
  if (text->len != 0 && text->data[0] == '-') {
    negative = 1;
    digits = text->len - 1;
  } else {
    digits = text->len;
  }
  const char *hex = text->data + (negative ? 1 : 0);
  /* 0n has no words (V8's WordCount is zero), however its digits print. */
  bool all_zero = true;
  for (size_t i = 0; i < digits; i++) {
    if (hex[i] != '0') {
      all_zero = false;
      break;
    }
  }
  size_t needed = all_zero ? 0 : (digits + 15) / 16;
  if (sign_bit == NULL && words == NULL) {
    *word_count = needed;
    scr_str_release(text);
    return scr_napi_clear_last_error(env);
  }
  if (sign_bit == NULL || words == NULL) {
    scr_str_release(text);
    return scr_napi_set_last_error(env, napi_invalid_arg);
  }
  size_t capacity = *word_count;
  size_t copy = needed < capacity ? needed : capacity;
  for (size_t w = 0; w < copy; w++) {
    uint64_t value64 = 0;
    /* Digits come most-significant first: word w takes the 16 digits that
     * end 16*w positions from the end. */
    size_t end = digits > w * 16 ? digits - w * 16 : 0;
    size_t start = end > 16 ? end - 16 : 0;
    for (size_t i = start; i < end; i++) {
      char c = hex[i];
      uint64_t nibble = c >= '0' && c <= '9' ? (uint64_t)(c - '0')
                        : c >= 'a' && c <= 'f' ? (uint64_t)(c - 'a' + 10)
                                               : (uint64_t)(c - 'A' + 10);
      value64 = (value64 << 4) | nibble;
    }
    words[w] = value64;
  }
  *word_count = needed;
  *sign_bit = negative && needed != 0 ? 1 : 0;
  scr_str_release(text);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_date(napi_env env, double time,
                                                             napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  /* TimeClip: outside ±8.64e15 ms the date is invalid (NaN). */
  double ms = time;
  if (!(ms >= -8640000000000000.0 && ms <= 8640000000000000.0)) ms = 0.0 / 0.0;
  else if (ms < 0) ms = -__builtin_floor(-ms);
  else ms = __builtin_floor(ms);
  ScrDyn *date = scr_dyn_native_date_from_ms(ms);
  if (date == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_return_value(env, date, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_date(napi_env env, napi_value value,
                                                         bool *is_date) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || is_date == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *is_date = scr_dyn_native_date_is((ScrDyn *)value);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_date_value(napi_env env, napi_value value,
                                                                double *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (!scr_dyn_native_date_is((ScrDyn *)value))
    return scr_napi_set_last_error(env, napi_date_expected);
  *result = scr_dyn_native_date_value((ScrDyn *)value);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_coerce_to_bool(napi_env env, napi_value value,
                                                                napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_bool(scr_dyn_truthy((ScrDyn *)value)), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_coerce_to_number(napi_env env, napi_value value,
                                                                  napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  double number = 0;
  if (!scr_dyn_number_coerce_js((ScrDyn *)value, &number)) {
    /* Node's ToNumber path answers napi_number_expected, leaving the
     * user's own exception pending for the addon to observe. */
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_number_expected);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  return scr_napi_return_value(env, scr_dyn_new_num(number), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_coerce_to_string(napi_env env, napi_value value,
                                                                  napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  ScrStr *text = scr_dyn_string_coerce((ScrDyn *)value);
  /* A throwing toString keeps its exception pending and reports
   * napi_string_expected, as Node's ToString path does. */
  if (text == NULL) return scr_napi_set_last_error(env, napi_string_expected);
  ScrDyn *boxed = scr_dyn_new_str(text);
  scr_str_release(text);
  return scr_napi_return_value(env, boxed, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_coerce_to_object(napi_env env, napi_value value,
                                                                  napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  ScrDyn *v = (ScrDyn *)value;
  /* ToObject throws its TypeError for null and undefined; the member
   * accessors' Object() path (which turns both into {}) is not this one. */
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) {
    scr_napi_throw_to_object();
    return scr_napi_set_last_error(env, napi_object_expected);
  }
  if (v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_ARR || v->kind == SCR_DYN_FUNC ||
      v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_HANDLE || v->kind == SCR_DYN_PROMISE ||
      v->kind == SCR_DYN_TYPED_REF || v->kind == SCR_DYN_PROXY) {
    return scr_napi_return_value(env, scr_dyn_retain(v), result);
  }
  /* No constructor arguments: the wrapper's prototype is the one the program
   * installed for its kind, which the wrapper unit falls back to. */
  ScrDyn *wrapper = scr_js_wrapper_to_object(v, NULL, NULL, NULL, NULL, NULL);
  if (wrapper == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_return_value(env, wrapper, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_strict_equals(napi_env env, napi_value lhs,
                                                               napi_value rhs, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (lhs == NULL || rhs == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = scr_dyn_strict_eq((ScrDyn *)lhs, (ScrDyn *)rhs);
  return scr_napi_clear_last_error(env);
}

/* ── Objects, arrays and properties (PR 3) ────────────────────────────── */

/* Defined with the callback surface below; property methods and accessors
 * are napi functions made here. */
static ScrDyn *scr_napi_new_function(ScrNapiEnv *env, const char *utf8name, size_t length,
                                     napi_callback cb, void *data);

/** Whether `value` is a property key: a string or a symbol. */
static bool scr_napi_is_key(const ScrDyn *value) {
  return value->kind == SCR_DYN_STR || value->kind == SCR_DYN_SYMBOL;
}

/** ToPropertyKey for the generic property APIs: a string or symbol passes
 * through (+1), and every other value converts as JavaScript does (a
 * number's index becomes its string). NULL when the conversion left an
 * exception pending. */
static ScrDyn *scr_napi_property_key(ScrDyn *key) {
  if (scr_napi_is_key(key)) return scr_dyn_retain(key);
  return scr_dyn_property_key_value(key);
}

/** `target[key]` as an own/inherited read, +1 (undefined when absent). */
static ScrDyn *scr_napi_get_keyed(ScrDyn *target, ScrDyn *key) {
  if (key->kind == SCR_DYN_SYMBOL)
    return scr_dyn_symbol_key_get(target, key, true);
  ScrStr *name = key->v.str;
  if (target->kind == SCR_DYN_ARR) {
    size_t index = 0;
    if (scr_dyn_arr_index_key(name->data, name->len, &index) &&
        scr_dyn_arr_has_index(target, index))
      return scr_dyn_arr_at(target, (double)index);
    /* Node reads an array's `length` as the live length, not a stored
     * member the object model has no table for. */
    if (name->len == 6 && memcmp(name->data, "length", 6) == 0)
      return scr_dyn_new_num((double)scr_dyn_arr_length(target));
    /* A hole, an index past the dense prefix, and an inherited index are the
     * named read's answer: it looks in the array's own property table and
     * then reads each prototype with the array as the receiver. */
    return scr_dyn_arr_named_get(target, name);
  }
  /* A typed array the compiler holds as a checked capsule keeps its
   * prototype in the native array's storage, so a named read goes through the
   * view the capsule builds; its length, which is a live fact of the array,
   * answers without rebuilding that view. */
  if (target->kind == SCR_DYN_TYPED_REF) {
    if (name->len == 6 && memcmp(name->data, "length", 6) == 0) {
      size_t length = scr_dyn_typed_ref_length(target);
      if (length != SIZE_MAX) return scr_dyn_new_num((double)length);
    }
    /* An element the capsule holds densely answers from the array it holds.
     * A hole, an index past the end and every named member take the view,
     * where the prototype the program gave the array applies. */
    if (scr_dyn_typed_ref_array_ops(target) != NULL) {
      size_t index = 0;
      if (scr_dyn_arr_index_key(name->data, name->len, &index)) {
        ScrDyn *element = scr_dyn_typed_ref_element(target, index);
        if (element != NULL) return element;
      }
    }
    return scr_dyn_option_read(target, name->data, name->len);
  }
  return scr_dyn_obj_read(target, name->data, name->len);
}

/** `target[key] = value` (the value is borrowed and retained by the
 * store). */
static void scr_napi_set_keyed(ScrDyn *target, ScrDyn *key, ScrDyn *value) {
  if (key->kind == SCR_DYN_SYMBOL) {
    scr_dyn_symbol_key_set(target, key, value);
    return;
  }
  scr_dyn_key_set(target, key->v.str, value);
}

/** What `target`'s prototype chain holds for `key`, as the write sees it:
 * SCR_NAPI_INHERITED_NONE, SCR_NAPI_INHERITED_SETTER (an accessor with a
 * callable setter, so the write must run it, also on a non-extensible
 * receiver), or SCR_NAPI_INHERITED_READ_ONLY (a non-writable data property,
 * which Node's sloppy assignment refuses with false and no exception). */
enum {
  SCR_NAPI_INHERITED_NONE = 0,
  SCR_NAPI_INHERITED_SETTER = 1,
  SCR_NAPI_INHERITED_READ_ONLY = 2,
};

static int scr_napi_inherited_write_kind(ScrDyn *target, ScrDyn *key) {
  ScrDyn *level = scr_dyn_get_prototype(target);
  int kind = SCR_NAPI_INHERITED_NONE;
  while (level != NULL && level->kind != SCR_DYN_NULL) {
    /* A builtin prototype's descriptors sit behind the reflection fence
     * (SC1090), and its data properties are writable, so the walk ends
     * there: an inherited refusal is what a program-defined prototype's
     * read-only property is. */
    if (scr_dyn_is_object_prototype(level) || scr_dyn_is_array_prototype(level) ||
        scr_dyn_is_error_prototype(level))
      break;
    ScrDyn *descriptor = scr_dyn_get_own_property_descriptor(level, key); /* +1 */
    bool present = descriptor != NULL && descriptor->kind == SCR_DYN_OBJ;
    if (present) {
      ScrDyn *setter = scr_dyn_obj_get(descriptor, "set", 3);       /* borrowed */
      ScrDyn *writable = scr_dyn_obj_get(descriptor, "writable", 8); /* borrowed */
      bool callable = setter != NULL && setter->kind == SCR_DYN_FUNC;
      kind = callable ? SCR_NAPI_INHERITED_SETTER
                      : (writable == NULL || !scr_dyn_truthy(writable))
                            ? SCR_NAPI_INHERITED_READ_ONLY
                            : SCR_NAPI_INHERITED_NONE;
    }
    scr_dyn_release(descriptor);
    if (present || scr_exc_pending()) break;
    ScrDyn *next = scr_dyn_get_prototype(level);
    scr_dyn_release(level);
    level = next;
  }
  scr_dyn_release(level);
  return kind;
}

/** The sloppy-mode write Node's property setters perform: a read-only own
 * property, a getter-only accessor or a non-extensible target refuses with
 * false and no exception (V8's Set answer), while a user setter's own error
 * stays pending.
 *
 * scr_dyn_obj_get borrows, so nothing it answers may be released here. The
 * descriptor is +1: it and a strong reference to an accessor's setter are
 * held across the write, which can replace the accessor (and so drop the
 * setter's last stored reference) before the call below runs. */
static bool scr_napi_try_set(ScrDyn *target, ScrDyn *key, ScrDyn *value) {
  ScrDyn *descriptor = NULL;
  ScrDyn *setter = NULL;
  if (scr_napi_object_like(target)) {
    descriptor = scr_dyn_get_own_property_descriptor(target, key);
    /* An absent property answers undefined, not NULL: adding a name to a
     * non-extensible (frozen or sealed) object refuses the same way a
     * read-only own property does. */
    if (descriptor != NULL && descriptor->kind != SCR_DYN_UNDEF) {
      ScrDyn *writable = scr_dyn_obj_get(descriptor, "writable", 8); /* borrowed */
      ScrDyn *candidate = scr_dyn_obj_get(descriptor, "set", 3);     /* borrowed */
      /* An accessor's descriptor has no `writable`: the write succeeds only
       * through its setter, and a getter-only accessor refuses it. Node's
       * sloppy [[Set]] answers true for that refusal and leaves the property
       * alone; falling through to the store would throw strict mode's
       * TypeError instead. */
      bool accessor = writable == NULL;
      bool callable = candidate != NULL && candidate->kind == SCR_DYN_FUNC;
      bool ok = accessor ? callable : scr_dyn_truthy(writable);
      if (!ok) {
        scr_dyn_release(descriptor);
        return false;
      }
      if (callable) setter = scr_dyn_retain(candidate);
    } else {
      /* An inherited accessor's setter runs whatever the receiver's
       * extensibility is: a sealed or frozen receiver only refuses a new own
       * property. An inherited non-writable data property, or a new own
       * property on a non-extensible receiver, refuses with false and no
       * exception. */
      int inherited = scr_napi_inherited_write_kind(target, key);
      if (inherited == SCR_NAPI_INHERITED_READ_ONLY ||
          (inherited == SCR_NAPI_INHERITED_NONE && !scr_dyn_is_extensible(target))) {
        scr_dyn_release(descriptor);
        return false;
      }
    }
  }
  scr_napi_set_keyed(target, key, value);
  scr_dyn_release(setter);
  scr_dyn_release(descriptor);
  return !scr_exc_pending();
}

/** Whether `target` has the symbol at this level or (unless `own`) through
 * its prototype chain. Entries are read directly: JavaScript's `in` never
 * runs an accessor, and a present property whose value is undefined is
 * still present. */
static bool scr_napi_has_symbol(ScrDyn *target, ScrDyn *key, bool own) {
  ScrDyn *level = scr_dyn_retain(target);
  bool present = false;
  while (level != NULL) {
    ScrDyn *holder = scr_dyn_symbol_table_of(level);
    bool found = holder != NULL && scr_dyn_own_symbol_entry(holder, key) != NULL;
    scr_dyn_release(holder);
    if (found) {
      present = true;
      break;
    }
    if (own) break;
    ScrDyn *next = scr_dyn_get_prototype(level);
    scr_dyn_release(level);
    if (next != NULL && next->kind == SCR_DYN_NULL) {
      scr_dyn_release(next);
      next = NULL;
    }
    level = next;
  }
  scr_dyn_release(level);
  return present;
}

/** `key in target` (own only when `own`). */
static bool scr_napi_has_keyed(ScrDyn *target, ScrDyn *key, bool own) {
  if (key->kind == SCR_DYN_SYMBOL) return scr_napi_has_symbol(target, key, own);
  return own ? scr_dyn_has_own(target, key->v.str) : scr_dyn_in(target, key->v.str);
}

/** `delete target[key]` in sloppy mode; false when it refused. */
static bool scr_napi_delete_keyed(ScrDyn *target, ScrDyn *key) {
  if (key->kind == SCR_DYN_SYMBOL) {
    /* The symbol table is the runtime's, wherever the value keeps it: an
     * array and an object on the value, a function on its property object, a
     * byte view on its named-property table. A delete through the string
     * table would answer a refusal for a property still present, and the
     * runtime's sloppy delete leaves a non-configurable (or frozen) entry in
     * place without an exception, which is the false answer napi reports. */
    ScrDyn *holder = scr_dyn_symbol_table_of(target); /* +1 or NULL */
    if (holder == NULL) return true;
    bool present = scr_dyn_own_symbol_entry(holder, key) != NULL;
    scr_dyn_release(holder);
    if (!present) return true;
    scr_dyn_key_delete_computed(target, key, false);
    if (scr_exc_pending()) return false;
    return !scr_napi_has_symbol(target, key, true);
  }
  bool had = scr_dyn_has_own(target, key->v.str);
  if (had) scr_dyn_key_delete(target, key->v.str, false);
  return !scr_dyn_has_own(target, key->v.str);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_object(napi_env env, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_obj(), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_array(napi_env env, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_return_value(env, scr_dyn_new_arr(), result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_array_with_length(napi_env env,
                                                                          size_t length,
                                                                          napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *array = scr_dyn_new_arr();
  for (size_t i = 0; i < length; i++) scr_dyn_arr_push_hole(array);
  return scr_napi_return_value(env, array, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_array(napi_env env, napi_value value,
                                                          bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = ((ScrDyn *)value)->kind == SCR_DYN_ARR;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_array_length(napi_env env, napi_value value,
                                                                  uint32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *array = (ScrDyn *)value;
  /* A compiled program's array reaches the addon as a checked capsule: its
   * length comes from the array it holds, not from a rebuilt snapshot. */
  size_t capsule_length = scr_dyn_typed_ref_length(array);
  if (array->kind == SCR_DYN_ARR)
    *result = (uint32_t)scr_dyn_arr_length(array);
  else if (capsule_length != SIZE_MAX)
    *result = (uint32_t)capsule_length;
  else
    return scr_napi_set_last_error(env, napi_array_expected);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_prototype(napi_env env, napi_value value,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *v = (ScrDyn *)value;
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL)
    return scr_napi_set_last_error(env, napi_object_expected);
  /* A primitive boxes to its wrapper's prototype (String.prototype and
   * friends), as V8's ToObject does. */
  double kind = -1;
  switch (v->kind) {
  case SCR_DYN_STR: kind = 0; break;
  case SCR_DYN_NUM: kind = 1; break;
  case SCR_DYN_BOOL: kind = 2; break;
  case SCR_DYN_BIGINT: kind = 3; break;
  case SCR_DYN_SYMBOL: kind = 4; break;
  default: break;
  }
  if (kind >= 0) {
    ScrDyn *prototype = scr_js_wrapper_primitive_proto_hook ? scr_js_wrapper_primitive_proto_hook(kind)
                                                            : NULL;
    if (prototype == NULL) prototype = scr_dyn_object_prototype();
    return scr_napi_return_value(env, prototype, result);
  }
  if (!scr_napi_object_like(v)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *prototype = scr_dyn_get_prototype(v);
  if (prototype == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_return_value(env, prototype, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_property_names(napi_env env, napi_value object,
                                                                   napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  /* Node's GetPropertyNames answers for-in's keys: own and inherited
   * enumerable string keys in for-in order, always as strings. */
  ScrDyn *names = scr_dyn_for_in_keys(target);
  if (names == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  return scr_napi_return_value(env, names, result);
}

/* Dedup for napi_get_all_property_names' walk up the prototype chain: an
 * open-addressed table of the string keys listed so far (by content) and the
 * symbol keys (by identity). A key the walk meets first at a closer level
 * shadows the one farther up, so every key is marked before the filter
 * decides whether it is listed. The walk is linear in the keys it meets: a
 * rescan of the output per key would be quadratic over a large object. */
typedef struct {
  ScrStr **strings;
  ScrDyn **symbols;
  size_t strings_mask;
  size_t symbols_mask;
  size_t strings_len;
  size_t symbols_len;
} ScrNapiKeySet;

/** FNV-1a over a key's bytes, folded to the table's size by the caller's
 * mask. The multiply mixes into the high bits the mask reads. */
static size_t scr_napi_key_set_hash(const char *data, size_t len) {
  uint64_t hash = UINT64_C(0xcbf29ce484222325);
  for (size_t i = 0; i < len; i++) {
    hash ^= (unsigned char)data[i];
    hash *= UINT64_C(0x100000001b3);
  }
  return (size_t)(hash ^ (hash >> 32));
}

/** A symbol key's identity as a table slot: the pointer shifted past its
 * alignment and multiplied by the 64-bit golden ratio. */
static size_t scr_napi_key_set_symbol_hash(const void *symbol) {
  return (size_t)(((uintptr_t)symbol >> 3) * (uintptr_t)UINT64_C(0x9E3779B97F4A7C15));
}

/** Doubles the string table (64 slots first), rehashing what it holds. */
static bool scr_napi_key_set_grow_strings(ScrNapiKeySet *set) {
  size_t mask = set->strings == NULL ? 63 : set->strings_mask * 2 + 1;
  ScrStr **slots = (ScrStr **)calloc(mask + 1, sizeof *slots);
  if (slots == NULL) return false;
  for (size_t i = 0; set->strings != NULL && i <= set->strings_mask; i++) {
    ScrStr *key = set->strings[i];
    if (key == NULL) continue;
    size_t j = scr_napi_key_set_hash(key->data, key->len) & mask;
    while (slots[j] != NULL) j = (j + 1) & mask;
    slots[j] = key;
  }
  free(set->strings);
  set->strings = slots;
  set->strings_mask = mask;
  return true;
}

/** Adds `name` when the set does not hold it yet: 1 when it is new, 0 when
 * it was already there, -1 when the table could not grow. */
static int scr_napi_key_set_add_string(ScrNapiKeySet *set, ScrStr *name) {
  if (set->strings == NULL || (set->strings_len + 1) * 2 > set->strings_mask + 1) {
    if (!scr_napi_key_set_grow_strings(set)) return -1;
  }
  size_t mask = set->strings_mask;
  size_t j = scr_napi_key_set_hash(name->data, name->len) & mask;
  while (set->strings[j] != NULL) {
    ScrStr *key = set->strings[j];
    if (key->len == name->len && memcmp(key->data, name->data, name->len) == 0) return 0;
    j = (j + 1) & mask;
  }
  set->strings[j] = scr_str_retain(name);
  set->strings_len++;
  return 1;
}

/** The symbol counterpart of scr_napi_key_set_add_string, by identity: two
 * symbols with the same description are different keys. The set holds its
 * own reference to each symbol, so the identity it compares stays alive. */
static int scr_napi_key_set_add_symbol(ScrNapiKeySet *set, ScrDyn *key) {
  if (set->symbols == NULL || (set->symbols_len + 1) * 2 > set->symbols_mask + 1) {
    size_t mask = set->symbols == NULL ? 63 : set->symbols_mask * 2 + 1;
    ScrDyn **slots = (ScrDyn **)calloc(mask + 1, sizeof *slots);
    if (slots == NULL) return -1;
    for (size_t i = 0; set->symbols != NULL && i <= set->symbols_mask; i++) {
      ScrDyn *held = set->symbols[i];
      if (held == NULL) continue;
      size_t j = scr_napi_key_set_symbol_hash(held->v.symbol.value) & mask;
      while (slots[j] != NULL) j = (j + 1) & mask;
      slots[j] = held;
    }
    free(set->symbols);
    set->symbols = slots;
    set->symbols_mask = mask;
  }
  size_t mask = set->symbols_mask;
  size_t j = scr_napi_key_set_symbol_hash(key->v.symbol.value) & mask;
  while (set->symbols[j] != NULL) {
    if (set->symbols[j]->v.symbol.value == key->v.symbol.value) return 0;
    j = (j + 1) & mask;
  }
  set->symbols[j] = scr_dyn_retain(key);
  set->symbols_len++;
  return 1;
}

/** Releases the table's own references. */
static void scr_napi_key_set_free(ScrNapiKeySet *set) {
  for (size_t i = 0; set->strings != NULL && i <= set->strings_mask; i++)
    scr_str_release(set->strings[i]);
  for (size_t i = 0; set->symbols != NULL && i <= set->symbols_mask; i++)
    scr_dyn_release(set->symbols[i]);
  free(set->strings);
  free(set->symbols);
  set->strings = NULL;
  set->symbols = NULL;
  set->strings_mask = 0;
  set->symbols_mask = 0;
}

/** Whether the own property `key` of `level` passes the napi_key_filter
 * bits (writable/enumerable/configurable). */
static bool scr_napi_key_passes_filter(ScrDyn *level, ScrDyn *key, int filter) {
  if (filter == 0) return true;
  ScrDyn *descriptor = scr_dyn_get_own_property_descriptor(level, key);
  if (descriptor == NULL) return !scr_exc_pending();
  bool passes = true;
  if (filter & 1) {
    ScrDyn *writable = scr_dyn_obj_get(descriptor, "writable", 8);
    passes = passes && writable != NULL && scr_dyn_truthy(writable);
    scr_dyn_release(writable);
  }
  if (passes && (filter & 2)) {
    ScrDyn *enumerable = scr_dyn_obj_get(descriptor, "enumerable", 10);
    passes = passes && enumerable != NULL && scr_dyn_truthy(enumerable);
    scr_dyn_release(enumerable);
  }
  if (passes && (filter & 4)) {
    ScrDyn *configurable = scr_dyn_obj_get(descriptor, "configurable", 12);
    passes = passes && configurable != NULL && scr_dyn_truthy(configurable);
    scr_dyn_release(configurable);
  }
  scr_dyn_release(descriptor);
  return passes && !scr_exc_pending();
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_all_property_names(
    napi_env env, napi_value object, int key_mode, int key_filter, int key_conversion,
    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *names = scr_dyn_new_arr();
  /* Every key a closer level holds, whatever the filter says about it: Node's
   * key collection marks a key seen when it reaches its own level, so a
   * non-enumerable own property hides the enumerable one of the same name
   * farther up the chain, and no key is listed twice. Symbols are compared by
   * identity, and an index key is recorded in its string spelling, which is
   * what a kept number in `names` was built from. An own-only walk lists one
   * level's keys, which are unique already, and keeps no set. */
  ScrNapiKeySet seen = {0};
  /* `key_mode` 1 is own only, 0 is own and inherited; a single level
   * holds each key once, so only the inherited walk keeps the set. */
  bool own_only = key_mode != 0;
  ScrDyn *level = scr_dyn_retain(target);
  while (level != NULL) {
    /* A builtin prototype's own members are all non-enumerable, so a walk
     * that filters for enumerable names ends there, as for-in's does. A
     * filter that includes non-enumerable names lists them, as Node does:
     * the filter's writable and configurable bits are not read off a builtin
     * prototype (their descriptors live behind the reflection fence), so
     * those two bits pass at such a level. */
    bool builtin_prototype = scr_dyn_is_object_prototype(level) ||
                             scr_dyn_is_array_prototype(level) ||
                             scr_dyn_is_error_prototype(level);
    if (builtin_prototype && (key_filter & 2)) break;
    int level_filter = builtin_prototype ? (key_filter & ~5) : key_filter;

    /* String keys (and, unless skipped, symbols) of this level. */
    if (!(key_filter & 8)) {
      ScrDyn *strings = scr_dyn_get_own_property_names(level);
      if (strings == NULL && scr_exc_pending()) {
        scr_napi_key_set_free(&seen);
        scr_dyn_release(level);
        scr_dyn_release(names);
        return scr_napi_set_last_error(env, napi_pending_exception);
      }
      for (size_t i = 0; strings != NULL && i < scr_dyn_arr_length(strings); i++) {
        ScrDyn *key = scr_dyn_arr_at(strings, (double)i);
        if (key != NULL && key->kind == SCR_DYN_STR) {
          int added = own_only ? 1 : scr_napi_key_set_add_string(&seen, key->v.str);
          if (added < 0) {
            scr_dyn_release(key);
            scr_dyn_release(strings);
            scr_napi_key_set_free(&seen);
            scr_dyn_release(level);
            scr_dyn_release(names);
            return scr_napi_set_last_error(env, napi_generic_failure);
          }
          if (added > 0 && scr_napi_key_passes_filter(level, key, level_filter)) {
            if (key_conversion == 0) {
              size_t index = 0;
              if (scr_dyn_arr_index_key(key->v.str->data, key->v.str->len, &index))
                scr_dyn_arr_push(names, scr_dyn_new_num((double)index));
              else
                scr_dyn_arr_push(names, scr_dyn_retain(key));
            } else {
              scr_dyn_arr_push(names, scr_dyn_retain(key));
            }
          }
        }
        scr_dyn_release(key);
      }
      scr_dyn_release(strings);
    }
    if (!(key_filter & 16)) {
      ScrDyn *symbols = scr_dyn_get_own_property_symbols(level);
      for (size_t i = 0; symbols != NULL && i < scr_dyn_arr_length(symbols); i++) {
        ScrDyn *key = scr_dyn_arr_at(symbols, (double)i);
        if (key != NULL) {
          int added = own_only ? 1 : scr_napi_key_set_add_symbol(&seen, key);
          if (added < 0) {
            scr_dyn_release(key);
            scr_dyn_release(symbols);
            scr_napi_key_set_free(&seen);
            scr_dyn_release(level);
            scr_dyn_release(names);
            return scr_napi_set_last_error(env, napi_generic_failure);
          }
          if (added > 0 && scr_napi_key_passes_filter(level, key, level_filter))
            scr_dyn_arr_push(names, scr_dyn_retain(key));
        }
        scr_dyn_release(key);
      }
      scr_dyn_release(symbols);
    }
    if (key_mode != 0) break; /* own only: `level` is released below */
    ScrDyn *next = scr_dyn_get_prototype(level);
    scr_dyn_release(level);
    if (next != NULL && next->kind == SCR_DYN_NULL) {
      scr_dyn_release(next);
      next = NULL;
    }
    level = next;
    if (scr_exc_pending()) {
      scr_napi_key_set_free(&seen);
      scr_dyn_release(level);
      scr_dyn_release(names);
      return scr_napi_set_last_error(env, napi_pending_exception);
    }
  }
  /* An own-only walk leaves the first level retained when it breaks. */
  scr_dyn_release(level);
  scr_napi_key_set_free(&seen);
  return scr_napi_return_value(env, names, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_set_property(napi_env env, napi_value object,
                                                              napi_value key, napi_value value) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || key == NULL || value == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *resolved = scr_napi_property_key((ScrDyn *)key);
  if (resolved == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  bool stored = scr_napi_try_set(target, resolved, (ScrDyn *)value);
  scr_dyn_release(resolved);
  /* A refused write (a frozen target, a read-only property) is a no-op
   * that reports success, Node's answer; only a setter's own exception
   * fails the call. */
  if (!stored && scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_has_property(napi_env env, napi_value object,
                                                              napi_value key, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || key == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *resolved = scr_napi_property_key((ScrDyn *)key);
  if (resolved == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  *result = scr_napi_has_keyed(target, resolved, false);
  scr_dyn_release(resolved);
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_property(napi_env env, napi_value object,
                                                              napi_value key, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || key == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *resolved = scr_napi_property_key((ScrDyn *)key);
  if (resolved == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  ScrDyn *value = scr_napi_get_keyed(target, resolved);
  scr_dyn_release(resolved);
  if (value == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_delete_property(napi_env env, napi_value object,
                                                                 napi_value key, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || key == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *resolved = scr_napi_property_key((ScrDyn *)key);
  if (resolved == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  bool deleted = scr_napi_delete_keyed(target, resolved);
  scr_dyn_release(resolved);
  if (result != NULL) *result = deleted;
  /* A refused delete is false with no exception, which is success. */
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_has_own_property(napi_env env, napi_value object,
                                                                  napi_value key, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || key == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *resolved = scr_napi_property_key((ScrDyn *)key);
  if (resolved == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  *result = scr_napi_has_keyed(target, resolved, true);
  scr_dyn_release(resolved);
  return scr_napi_clear_last_error(env);
}

/** A named/UTF-8 key as a fresh string value (+1), or NULL. */
static ScrDyn *scr_napi_key_from_utf8(const char *name) {
  if (name == NULL) return NULL;
  ScrStr *text = scr_napi_str_from_utf8(name, strlen(name));
  if (text == NULL) return NULL;
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  return key;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_set_named_property(napi_env env, napi_value object,
                                                                    const char *utf8name,
                                                                    napi_value value) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || utf8name == NULL || value == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *key = scr_napi_key_from_utf8(utf8name);
  if (key == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  bool stored = scr_napi_try_set(target, key, (ScrDyn *)value);
  scr_dyn_release(key);
  /* A refused write is a successful no-op; a setter's exception is not. */
  if (!stored && scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_has_named_property(napi_env env, napi_value object,
                                                                    const char *utf8name,
                                                                    bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || utf8name == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *key = scr_napi_key_from_utf8(utf8name);
  if (key == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  *result = scr_napi_has_keyed(target, key, false);
  scr_dyn_release(key);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_named_property(napi_env env, napi_value object,
                                                                    const char *utf8name,
                                                                    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || utf8name == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *key = scr_napi_key_from_utf8(utf8name);
  if (key == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_napi_get_keyed(target, key);
  scr_dyn_release(key);
  if (value == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_set_element(napi_env env, napi_value object,
                                                             uint32_t index, napi_value value) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  char key_text[16];
  int length = snprintf(key_text, sizeof key_text, "%u", (unsigned)index);
  ScrStr *key_name = scr_str_new(key_text, (size_t)length);
  ScrDyn *key = scr_dyn_new_str(key_name);
  scr_str_release(key_name);
  bool stored = scr_napi_try_set(target, key, (ScrDyn *)value);
  scr_dyn_release(key);
  if (!stored && scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_has_element(napi_env env, napi_value object,
                                                             uint32_t index, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  /* `index in object` sees the array's own index past the dense prefix and
   * the one its prototype holds, so only a present dense element answers the
   * fast path. */
  if (target->kind == SCR_DYN_ARR && scr_dyn_arr_has_index(target, index)) {
    *result = true;
  } else {
    char key_text[16];
    int length = snprintf(key_text, sizeof key_text, "%u", (unsigned)index);
    ScrStr *key = scr_str_new(key_text, (size_t)length);
    *result = scr_dyn_in(target, key);
    scr_str_release(key);
  }
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_element(napi_env env, napi_value object,
                                                             uint32_t index, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *value;
  /* An element the array holds densely is the fast read; Node reads a hole,
   * an index past the dense prefix and an inherited index through the
   * prototype chain like any other property. */
  if (target->kind == SCR_DYN_ARR && scr_dyn_arr_has_index(target, index)) {
    value = scr_dyn_arr_at(target, (double)index);
  } else if (target->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(target) != NULL &&
             (value = scr_dyn_typed_ref_element(target, (size_t)index)) != NULL) {
    /* A live array capsule answers one element from the array it holds,
     * without rebuilding its snapshot, so an addon's length-and-index loop
     * over a compiled array stays linear. A hole, or an index past the end,
     * takes the prototype-aware read below. A record, class or bag capsule
     * keeps its own state in the slot the array hooks sit in and has none,
     * so an index into one is a property and the keyed read below answers
     * it from its view.
     */
  } else {
    char key_text[16];
    int length = snprintf(key_text, sizeof key_text, "%u", (unsigned)index);
    if (target->kind == SCR_DYN_ARR) {
      ScrStr *key = scr_str_new(key_text, (size_t)length);
      value = scr_dyn_arr_named_get(target, key);
      scr_str_release(key);
    } else if (target->kind == SCR_DYN_TYPED_REF) {
      /* Same as the named read: a checked capsule answers from the view it
       * builds, where the prototype the program gave the array applies. */
      value = scr_dyn_option_read(target, key_text, (size_t)length);
    } else {
      value = scr_dyn_obj_read(target, key_text, (size_t)length);
    }
  }
  if (value == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_delete_element(napi_env env, napi_value object,
                                                                uint32_t index, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  char key_text[16];
  int length = snprintf(key_text, sizeof key_text, "%u", (unsigned)index);
  ScrStr *key = scr_str_new(key_text, (size_t)length);
  bool deleted = true;
  if (scr_dyn_has_own(target, key)) {
    scr_dyn_key_delete(target, key, false);
    deleted = !scr_dyn_has_own(target, key);
  }
  scr_str_release(key);
  if (result != NULL) *result = deleted;
  return scr_napi_clear_last_error(env);
}

/** The descriptor object for one napi_property_descriptor (+1). Returns
 * NULL when the descriptor's method/getter/setter cannot be created yet (no
 * function creation before the callbacks PR); the caller reports
 * napi_generic_failure. */
static ScrDyn *scr_napi_descriptor_from(ScrNapiEnv *env, napi_property_descriptor *property) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  if (property->method != NULL) {
    ScrDyn *method = scr_napi_new_function(env, property->utf8name, SCR_NAPI_AUTO_LENGTH,
                                          property->method, property->data);
    if (method == NULL) {
      scr_dyn_release(descriptor);
      return NULL;
    }
    scr_dyn_obj_set(descriptor, "value", 5, method);
    scr_dyn_obj_set(descriptor, "writable", 8,
                    scr_dyn_new_bool((property->attributes & 1) != 0));
  } else if (property->getter != NULL || property->setter != NULL) {
    ScrDyn *getter = NULL, *setter = NULL;
    if (property->getter != NULL) {
      getter = scr_napi_new_function(env, NULL, 0, property->getter, property->data);
      if (getter == NULL) {
        scr_dyn_release(descriptor);
        return NULL;
      }
      scr_dyn_obj_set(descriptor, "get", 3, getter);
    }
    if (property->setter != NULL) {
      setter = scr_napi_new_function(env, NULL, 0, property->setter, property->data);
      if (setter == NULL) {
        scr_dyn_release(descriptor);
        return NULL;
      }
      scr_dyn_obj_set(descriptor, "set", 3, setter);
    }
  } else {
    scr_dyn_obj_set(descriptor, "value", 5,
                    property->value != NULL ? scr_dyn_retain((ScrDyn *)property->value)
                                            : scr_dyn_retain(scr_dyn_undefined()));
    scr_dyn_obj_set(descriptor, "writable", 8,
                    scr_dyn_new_bool((property->attributes & 1) != 0));
  }
  scr_dyn_obj_set(descriptor, "enumerable", 10,
                  scr_dyn_new_bool((property->attributes & 2) != 0));
  scr_dyn_obj_set(descriptor, "configurable", 12,
                  scr_dyn_new_bool((property->attributes & 4) != 0));
  return descriptor;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_define_properties(
    napi_env env, napi_value object, size_t property_count,
    const napi_property_descriptor *properties) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL || (property_count != 0 && properties == NULL))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  for (size_t i = 0; i < property_count; i++) {
    const napi_property_descriptor *property = &properties[i];
    ScrDyn *key = NULL;
    if (property->utf8name != NULL) {
      key = scr_napi_key_from_utf8(property->utf8name);
    } else if (property->name != NULL && scr_napi_is_key((ScrDyn *)property->name)) {
      key = scr_dyn_retain((ScrDyn *)property->name);
    }
    if (key == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
    ScrDyn *descriptor = scr_napi_descriptor_from(env, (napi_property_descriptor *)property);
    if (descriptor == NULL) {
      scr_dyn_release(key);
      return scr_napi_set_last_error(env, napi_generic_failure);
    }
    ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
    scr_dyn_release(key);
    scr_dyn_release(descriptor);
    if (defined == NULL) {
      if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
      return scr_napi_set_last_error(env, napi_generic_failure);
    }
    scr_dyn_release(defined);
  }
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_object_freeze(napi_env env, napi_value object) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *frozen = scr_dyn_freeze(target);
  if (frozen == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  scr_dyn_release(frozen);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_object_seal(napi_env env, napi_value object) {
  if (env == NULL) return napi_invalid_arg;
  if (object == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *target = (ScrDyn *)object;
  if (!scr_napi_object_like(target)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *sealed = scr_dyn_seal(target);
  if (sealed == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  scr_dyn_release(sealed);
  return scr_napi_clear_last_error(env);
}

/* ── Functions, callbacks and errors (PR 4) ───────────────────────────── */

/* The C callback one napi function value runs: its env, the callback and
 * the callback's data, carried in a closure box so the dyn function value
 * owns it. */
typedef struct ScrNapiFunction {
  size_t rc;
  ScrNapiEnv *env;
  napi_callback cb;
  void *data;
  uint32_t arity;
  char name[];
} ScrNapiFunction;

static void *scr_napi_function_retain(void *p) {
  ((ScrNapiFunction *)p)->rc++;
  return p;
}

static void scr_napi_function_release(void *p) {
  ScrNapiFunction *fn = p;
  if (--fn->rc == 0) free(fn);
}

/* One JS call's arguments: `napi_get_cb_info` reads them, and every value
 * is owned by the callback's scope. */
struct napi_callback_info__ {
  ScrNapiEnv *env;
  ScrDyn *this_arg;
  ScrDyn *new_target;
  size_t argc;
  ScrDyn **argv;
  void *data;
};

/** Closes the scopes the callback left open down to the loader's scope. */
static void scr_napi_close_to(ScrNapiEnv *env, ScrNapiHandleScope *outer) {
  /* Closing a nested callback's scopes can close `outer` itself, returning
   * it to the scope pool where the next callback reuses it; its prev is
   * read once, before any close can recycle the storage. */
  ScrNapiHandleScope *stop = outer->prev;
  while (env->scope_top != NULL && env->scope_top != stop)
    scr_napi_close_scope(env, env->scope_top);
}

/** The `this` an addon callback observes: JavaScript's sloppy receiver
 * conversion, which V8 applies before a non-strict function (every addon
 * callback) runs. undefined and null become the global object and a
 * primitive is boxed. +1, or NULL with a pending exception. */
static ScrDyn *scr_napi_sloppy_this(ScrDyn *receiver) {
  if (receiver == NULL) return scr_dyn_retain(scr_dyn_undefined());
  if (receiver->kind == SCR_DYN_UNDEF || receiver->kind == SCR_DYN_NULL)
    return scr_dyn_retain(scr_global_object());
  if (scr_napi_object_like(receiver)) return scr_dyn_retain(receiver);
  return scr_js_wrapper_to_object(receiver, NULL, NULL, NULL, NULL, NULL); /* +1 */
}

/** The dyn-tier thunk behind every napi function value: opens a scope,
 * builds the callback info, runs the addon's callback and hands its answer
 * (or pending exception) back to the JS caller. */
static ScrDyn *scr_napi_function_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrBox *box = clo->caps[0];
  ScrNapiFunction *fn = scr_box_get_ref(box); /* +1 */
  if (fn == NULL) return NULL;
  ScrNapiEnv *env = fn->env;
  ScrNapiHandleScope *outer = scr_napi_open_outer_scope((napi_env)env);
  if (outer == NULL) {
    scr_napi_function_release(fn);
    return NULL;
  }
  struct napi_callback_info__ info;
  info.env = env;
  info.argc = argc;
  info.argv = argc == 0 ? NULL : (ScrDyn **)malloc(argc * sizeof *info.argv);
  info.data = fn->data;
  /* new.target belongs to a construction of this addon function. A
   * constructor's body stays active for its whole run, so a callback it
   * calls would otherwise inherit the constructor's target. */
  ScrDyn *active_nt = scr_dyn_active_new_target;
  if (active_nt != NULL &&
      (active_nt->kind != SCR_DYN_FUNC || active_nt->v.fn.thunk != scr_napi_function_thunk))
    active_nt = NULL;
  scr_dyn_active_new_target = NULL;
  if (argc != 0 && info.argv == NULL) {
    scr_dyn_active_new_target = active_nt;
    scr_napi_function_release(fn);
    scr_napi_close_to(env, outer);
    scr_throw_error_msg(SCR_ERR_ERROR, "out of memory", sizeof "out of memory" - 1);
    return NULL;
  }
  info.new_target = NULL;
  if (active_nt != NULL) {
    info.new_target = (ScrDyn *)scr_napi_take((napi_env)env, scr_dyn_retain(active_nt));
    if (info.new_target == NULL) {
      scr_dyn_active_new_target = active_nt;
      free(info.argv);
      scr_napi_function_release(fn);
      scr_napi_close_to(env, outer);
      scr_throw_error_msg(SCR_ERR_ERROR, "out of memory", sizeof "out of memory" - 1);
      return NULL;
    }
  }
  ScrDyn *raw_this = scr_dyn_this_get(); /* +1 */
  info.this_arg = scr_napi_sloppy_this(raw_this);
  scr_dyn_release(raw_this);
  if (info.this_arg == NULL) {
    scr_dyn_active_new_target = active_nt;
    free(info.argv);
    scr_napi_function_release(fn);
    scr_napi_close_to(env, outer);
    return NULL;
  }
  if (scr_napi_take((napi_env)env, info.this_arg) == NULL) {
    scr_dyn_active_new_target = active_nt;
    free(info.argv);
    scr_napi_function_release(fn);
    scr_napi_close_to(env, outer);
    scr_throw_error_msg(SCR_ERR_ERROR, "out of memory", sizeof "out of memory" - 1);
    return NULL;
  }
  for (size_t i = 0; i < argc; i++) {
    info.argv[i] = (ScrDyn *)scr_napi_take((napi_env)env, scr_dyn_retain(args[i]));
    if (info.argv[i] == NULL) {
      scr_dyn_active_new_target = active_nt;
      free(info.argv);
      scr_napi_function_release(fn);
      scr_napi_close_to(env, outer);
      scr_throw_error_msg(SCR_ERR_ERROR, "out of memory", sizeof "out of memory" - 1);
      return NULL;
    }
  }
  napi_value result = fn->cb((napi_env)env, (napi_callback_info)&info);
  scr_dyn_active_new_target = active_nt;
  ScrDyn *out = NULL;
  if (scr_exc_pending()) {
    out = NULL;
  } else if (result == NULL) {
    out = scr_dyn_retain(scr_dyn_undefined());
  } else {
    out = scr_dyn_retain((ScrDyn *)result);
  }
  free(info.argv);
  scr_napi_close_to(env, outer);
  scr_napi_function_release(fn);
  return out;
}

/** The dyn function value for one napi callback (+1): the closure carries
 * the callback's bundle, and the thunk is the JS-callable entry. */
static ScrDyn *scr_napi_new_function(ScrNapiEnv *env, const char *utf8name, size_t length,
                                     napi_callback cb, void *data) {
  if (length == SCR_NAPI_AUTO_LENGTH) length = utf8name == NULL ? 0 : strlen(utf8name);
  /* The name sits inside the bundle's allocation; a length that cannot be
   * sized is not a real name and would wrap it. */
  if (length > SIZE_MAX - sizeof(ScrNapiFunction) - 1) return NULL;
  ScrNapiFunction *fn = (ScrNapiFunction *)calloc(1, sizeof *fn + length + 1);
  if (fn == NULL) return NULL;
  fn->rc = 1;
  fn->env = env;
  fn->cb = cb;
  fn->data = data;
  if (utf8name != NULL && length != 0) memcpy(fn->name, utf8name, length);
  fn->name[length] = '\0';
  ScrClosure *closure = scr_closure_new((void *)scr_napi_function_thunk, 1);
  if (closure == NULL) {
    scr_napi_function_release(fn);
    return NULL;
  }
  ScrBox *box = scr_box_new_obj(scr_napi_function_retain, scr_napi_function_release, NULL);
  scr_box_set_ref(box, fn);
  closure->caps[0] = box;
  /* scr_dyn_new_func moves the closure in; the name points into the
   * closure's box payload, which outlives the function value. */
  return scr_dyn_new_func(closure, scr_napi_function_thunk, 0, "()", fn->name);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_function(napi_env env, const char *utf8name,
                                                                 size_t length, napi_callback cb,
                                                                 void *data, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (cb == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *value = scr_napi_new_function(env, utf8name, length, cb, data);
  if (value == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_cb_info(napi_env env,
                                                             napi_callback_info cbinfo,
                                                             size_t *argc, napi_value *argv,
                                                             napi_value *this_arg, void **data) {
  if (env == NULL) return napi_invalid_arg;
  if (cbinfo == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  struct napi_callback_info__ *info = (struct napi_callback_info__ *)cbinfo;
  if (argv != NULL) {
    if (argc == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
    size_t requested = *argc;
    size_t copy = requested < info->argc ? requested : info->argc;
    for (size_t i = 0; i < copy; i++) argv[i] = (napi_value)info->argv[i];
    /* A caller that offers more slots than the call supplied sees undefined
     * in the rest, never a stale handle from an earlier call. */
    for (size_t i = copy; i < requested; i++) {
      napi_value undef = scr_napi_take((napi_env)env, scr_dyn_retain(scr_dyn_undefined()));
      if (undef == NULL) {
        for (size_t j = 0; j < requested; j++) argv[j] = NULL;
        return scr_napi_set_last_error(env, napi_generic_failure);
      }
      argv[i] = undef;
    }
  }
  if (argc != NULL) *argc = info->argc;
  if (this_arg != NULL) *this_arg = (napi_value)info->this_arg;
  if (data != NULL) *data = info->data;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_call_function(napi_env env, napi_value recv,
                                                               napi_value func, size_t argc,
                                                               const napi_value *argv,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (recv == NULL || func == NULL || (argc != 0 && argv == NULL))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  ScrDyn *callee = (ScrDyn *)func;
  if (!scr_dyn_is_callable(callee)) return scr_napi_set_last_error(env, napi_function_expected);
  ScrDyn *receiver = recv != NULL ? (ScrDyn *)recv : scr_dyn_undefined();
  scr_dyn_this_push_dyn(receiver);
  ScrDyn *value = scr_dyn_call(callee, (ScrDyn *const *)argv, argc, "napi_call_function");
  scr_dyn_this_pop();
  if (value == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  if (result != NULL) return scr_napi_return_value(env, value, result);
  scr_dyn_release(value);
  return scr_napi_clear_last_error(env);
}

/** A fresh builtin error with `message` (a string value) and an optional
 * string `code`, +1. Built through the runtime's own error objects, the
 * same ones a compiled `throw new Error(msg)` makes. */
static ScrDyn *scr_napi_make_error(ScrDyn *message, ScrDyn *code, const char *constructor) {
  int kind = SCR_ERR_ERROR;
  if (strcmp(constructor, "TypeError") == 0) kind = SCR_ERR_TYPE;
  else if (strcmp(constructor, "RangeError") == 0) kind = SCR_ERR_RANGE;
  else if (strcmp(constructor, "SyntaxError") == 0) kind = SCR_ERR_SYNTAX;
  ScrError *error = scr_error_new(kind, message->kind == SCR_DYN_STR ? message->v.str : NULL);
  if (error == NULL) return NULL;
  ScrDyn *boxed = scr_dyn_from_error(error); /* +1 */
  scr_error_release(error);
  if (boxed == NULL) return NULL;
  if (code != NULL && code->kind == SCR_DYN_STR) {
    ScrStr *key = scr_str_new("code", 4);
    scr_dyn_key_set(boxed, key, code);
    scr_str_release(key);
  }
  return boxed;
}

/** napi_create_error and friends: `msg` must be a string. */
static napi_status scr_napi_create_error(napi_env env, napi_value code, napi_value msg,
                                         napi_value *result, const char *constructor) {
  if (env == NULL) return napi_invalid_arg;
  if (msg == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *message = (ScrDyn *)msg;
  if (message->kind != SCR_DYN_STR) return scr_napi_set_last_error(env, napi_string_expected);
  ScrDyn *code_value = (ScrDyn *)code;
  if (code_value != NULL && code_value->kind != SCR_DYN_STR)
    return scr_napi_set_last_error(env, napi_string_expected);
  ScrDyn *error = scr_napi_make_error(message, code_value, constructor);
  if (error == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  return scr_napi_return_value(env, error, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_error(napi_env env, napi_value code,
                                                              napi_value msg, napi_value *result) {
  return scr_napi_create_error(env, code, msg, result, "Error");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_type_error(napi_env env, napi_value code,
                                                                  napi_value msg,
                                                                  napi_value *result) {
  return scr_napi_create_error(env, code, msg, result, "TypeError");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_range_error(napi_env env, napi_value code,
                                                                   napi_value msg,
                                                                   napi_value *result) {
  return scr_napi_create_error(env, code, msg, result, "RangeError");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_syntax_error(napi_env env,
                                                                        napi_value code,
                                                                        napi_value msg,
                                                                        napi_value *result) {
  return scr_napi_create_error(env, code, msg, result, "SyntaxError");
}

/** napi_throw_error and friends: a C message and optional C code. */
static napi_status scr_napi_throw_coded(napi_env env, const char *code, const char *msg,
                                        const char *constructor) {
  if (env == NULL) return napi_invalid_arg;
  if (msg == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  ScrStr *message_text = scr_napi_str_from_utf8(msg, strlen(msg));
  if (message_text == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *message = scr_dyn_new_str(message_text);
  scr_str_release(message_text);
  ScrDyn *code_value = NULL;
  if (code != NULL) {
    ScrStr *code_text = scr_napi_str_from_utf8(code, strlen(code));
    if (code_text == NULL) {
      scr_dyn_release(message);
      return scr_napi_set_last_error(env, napi_generic_failure);
    }
    code_value = scr_dyn_new_str(code_text);
    scr_str_release(code_text);
  }
  ScrDyn *error = scr_napi_make_error(message, code_value, constructor);
  scr_dyn_release(message);
  scr_dyn_release(code_value);
  if (error == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  scr_dyn_throw(error);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_throw(napi_env env, napi_value error) {
  if (env == NULL) return napi_invalid_arg;
  if (error == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  scr_dyn_throw(scr_dyn_retain((ScrDyn *)error));
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_throw_error(napi_env env, const char *code,
                                                             const char *msg) {
  return scr_napi_throw_coded(env, code, msg, "Error");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_throw_type_error(napi_env env, const char *code,
                                                                  const char *msg) {
  return scr_napi_throw_coded(env, code, msg, "TypeError");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_throw_range_error(napi_env env, const char *code,
                                                                   const char *msg) {
  return scr_napi_throw_coded(env, code, msg, "RangeError");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_throw_syntax_error(napi_env env,
                                                                       const char *code,
                                                                       const char *msg) {
  return scr_napi_throw_coded(env, code, msg, "SyntaxError");
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_error(napi_env env, napi_value value,
                                                          bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrError *error = scr_dyn_error_value((ScrDyn *)value);
  *result = error != NULL;
  scr_error_release(error);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_exception_pending(napi_env env, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = scr_exc_pending();
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_and_clear_last_exception(napi_env env,
                                                                             napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (!scr_exc_pending()) {
    return scr_napi_return_value(env, scr_dyn_retain(scr_dyn_undefined()), result);
  }
  ScrCaught *caught = scr_exc_take();
  if (caught == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrDyn *value = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  if (value == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  return scr_napi_return_value(env, value, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_fatal_exception(napi_env env, napi_value err) {
  if (env == NULL) return napi_invalid_arg;
  if (err == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status status = scr_napi_preamble(env);
  if (status != napi_ok) return status;
  scr_dyn_throw(scr_dyn_retain((ScrDyn *)err));
  /* Node's fatal path is never interceptable by a JavaScript catch: the
   * uncaughtException listeners run, otherwise the exception is reported
   * and the process exits with Node's uncaught code. */
  if (!scr_exc_handle_uncaught(false)) {
    scr_exc_print_uncaught();
    scr_process_exit(1);
  }
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_run_script(napi_env env, napi_value script,
                                                           napi_value *result) {
  /* There is no embedded JavaScript engine in a compiled program. */
  if (env == NULL) return napi_invalid_arg;
  if (script == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  return scr_napi_set_last_error(env, napi_generic_failure);
}

/* ── References, externals, wraps, finalizers and type tags (PR 5) ──── */

/* ── the identity index ────────────────────────────────────────────────
 * Type tags, wrap/finalizer records and weak references are filed by object
 * identity, and a disposal has to reach exactly the records of the object it
 * frees. Walking a chain of every record that hashes together made the cost
 * of one disposal grow with how many records the thread holds, and a teardown
 * that drops a batch of them with it (quadratic in the batch). Each kind has
 * its own open-addressed table keyed by address, where find, insert and
 * remove are constant time; records that share a key (several finalizers on
 * one object, several weak references to one target) form a chain per key
 * through their own link field. The thread's lists stay: they are the
 * teardown order, and each record is on one of them. */

#ifdef SCR_RC_AUDIT
/* Test-only: the slots an identity lookup probed and the references a weak
 * clear visited. A record found by identity costs a handful of slots whatever
 * the thread holds; a scan of the registry would cost one per record. */
static SCR_TL unsigned long long scr_test_napi_identity_probes;
static SCR_TL unsigned long long scr_test_napi_weak_visits;
static SCR_TL unsigned long long scr_test_napi_record_visits;
SCR_NAPI_EXPORT unsigned long long scr_test_napi_identity_probes_get(void) {
  return scr_test_napi_identity_probes;
}
SCR_NAPI_EXPORT unsigned long long scr_test_napi_weak_visits_get(void) {
  return scr_test_napi_weak_visits;
}
SCR_NAPI_EXPORT unsigned long long scr_test_napi_record_visits_get(void) {
  return scr_test_napi_record_visits;
}
SCR_NAPI_EXPORT void scr_test_napi_counters_reset(void) {
  scr_test_napi_identity_probes = 0;
  scr_test_napi_weak_visits = 0;
  scr_test_napi_record_visits = 0;
}
#define SCR_NAPI_PROBE() (scr_test_napi_identity_probes++)
#define SCR_NAPI_RECORD_VISIT() (scr_test_napi_record_visits++)
#else
#define SCR_NAPI_PROBE() ((void)0)
#define SCR_NAPI_RECORD_VISIT() ((void)0)
#endif

/* Neither key is an address a record can have: an object is never NULL, and
 * no allocation returns 1. */
#define SCR_NAPI_INDEX_FREE ((const void *)0)
#define SCR_NAPI_INDEX_TOMBSTONE ((const void *)(uintptr_t)1)

typedef struct {
  const void **keys;
  void **values;
  size_t cap;  /* power of two; 0 until the first insert */
  size_t live; /* entries with a key */
  size_t used; /* entries with a key or a tombstone */
} ScrNapiIdentityIndex;

static size_t scr_napi_identity_hash(const void *key, size_t cap) {
  uintptr_t h = (uintptr_t)key >> 4;
  h ^= h >> 15;
  h *= (uintptr_t)0x2c1b3c6d;
  h ^= h >> 12;
  return (size_t)h & (cap - 1);
}

static void *scr_napi_identity_find(const ScrNapiIdentityIndex *index, const void *key) {
  if (index->cap == 0) return NULL;
  size_t mask = index->cap - 1;
  size_t slot = scr_napi_identity_hash(key, index->cap);
  for (size_t probe = 0; probe < index->cap; probe++) {
    const void *entry = index->keys[slot];
    SCR_NAPI_PROBE();
    if (entry == key) return index->values[slot];
    if (entry == SCR_NAPI_INDEX_FREE) return NULL;
    slot = (slot + 1) & mask;
  }
  return NULL;
}

/* Grows the table to hold one more key: it doubles, or rebuilds at its size
 * when most of its slots are tombstones. False when the memory is not there,
 * and then the table is unchanged. */
static bool scr_napi_identity_grow(ScrNapiIdentityIndex *index, size_t cap) {
  const void **keys = (const void **)calloc(cap, sizeof *keys);
  void **values = (void **)calloc(cap, sizeof *values);
  if (keys == NULL || values == NULL) {
    free(keys);
    free(values);
    return false;
  }
  for (size_t i = 0; i < index->cap; i++) {
    const void *old = index->keys[i];
    if (old == SCR_NAPI_INDEX_FREE || old == SCR_NAPI_INDEX_TOMBSTONE) continue;
    size_t slot = scr_napi_identity_hash(old, cap);
    while (keys[slot] != SCR_NAPI_INDEX_FREE) slot = (slot + 1) & (cap - 1);
    keys[slot] = old;
    values[slot] = index->values[i];
  }
  free(index->keys);
  free(index->values);
  index->keys = keys;
  index->values = values;
  index->cap = cap;
  index->used = index->live;
  return true;
}

/* Files `value` under `key` in a table that has room for it, replacing what
 * the key held. */
static void scr_napi_identity_place(ScrNapiIdentityIndex *index, const void *key, void *value) {
  size_t mask = index->cap - 1;
  size_t slot = scr_napi_identity_hash(key, index->cap);
  size_t tombstone = SIZE_MAX;
  for (size_t probe = 0; probe < index->cap; probe++) {
    const void *entry = index->keys[slot];
    SCR_NAPI_PROBE();
    if (entry == key) {
      index->values[slot] = value;
      return;
    }
    if (entry == SCR_NAPI_INDEX_TOMBSTONE && tombstone == SIZE_MAX) tombstone = slot;
    if (entry == SCR_NAPI_INDEX_FREE) {
      if (tombstone != SIZE_MAX) slot = tombstone; /* reused: still one used slot */
      else index->used++;
      index->keys[slot] = key;
      index->values[slot] = value;
      index->live++;
      return;
    }
    slot = (slot + 1) & mask;
  }
  /* Every slot held a key or a tombstone: one of the tombstones is reused. */
  index->keys[tombstone] = key;
  index->values[tombstone] = value;
  index->live++;
}

/* Rebuilds the table at its current capacity, keeping only the live entries:
 * a tombstone preserves the probe path of the entries behind it, but a table
 * that is mostly tombstones makes every absent lookup scan to the end of its
 * cluster. Called after a deletion once tombstones outnumber live entries. */
static void scr_napi_identity_compact(ScrNapiIdentityIndex *index) {
  const size_t was = index->cap;
  if (was == 0) return;
  size_t live = 0;
  for (size_t i = 0; i < was; i++) {
    const void *key = index->keys[i];
    if (key != SCR_NAPI_INDEX_FREE && key != SCR_NAPI_INDEX_TOMBSTONE) live++;
  }
  /* The rebuilt table fits what is live, at the one-half load it grows to,
   * never larger than it was: rebuilding at the peak's capacity made a small
   * batch after a big one pay the peak again — in memory and in the probe
   * distance of every lookup behind it. */
  size_t cap = 64;
  while (cap < live * 2) cap *= 2;
  if (cap > was) cap = was;
  const void **keys = (const void **)calloc(cap, sizeof *keys);
  void **values = (void **)calloc(cap, sizeof *values);
  if (keys == NULL || values == NULL) {
    free(keys);
    free(values);
    return;
  }
  size_t mask = cap - 1;
  for (size_t i = 0; i < was; i++) {
    const void *key = index->keys[i];
    if (key == SCR_NAPI_INDEX_FREE || key == SCR_NAPI_INDEX_TOMBSTONE) continue;
    size_t at = scr_napi_identity_hash(key, cap);
    while (keys[at] != SCR_NAPI_INDEX_FREE) at = (at + 1) & mask;
    keys[at] = key;
    values[at] = index->values[i];
  }
  free(index->keys);
  free(index->values);
  index->keys = keys;
  index->values = values;
  index->cap = cap;
  index->live = live;
  index->used = live;
}

/* Files `value` under `key`, replacing what was filed there: the caller has
 * already chained the previous entry behind its own link field. False when the
 * table cannot grow, and then nothing was filed. A key already filed is
 * replaced in place, so a table at its load limit still answers a replace. */
static bool scr_napi_identity_set(ScrNapiIdentityIndex *index, const void *key, void *value) {
  if (index->keys != NULL && scr_napi_identity_find(index, key) != NULL) {
    scr_napi_identity_place(index, key, value);
    return true;
  }
  if (index->cap == 0 || (index->live + 1) * 2 > index->cap) {
    /* Keep the load factor at or below one half. */
    size_t cap = index->cap == 0 ? 64
                                 : index->live * 4 <= index->cap ? index->cap : index->cap * 2;
    if (!scr_napi_identity_grow(index, cap)) return false;
  }
  scr_napi_identity_place(index, key, value);
  return true;
}

static void scr_napi_identity_erase(ScrNapiIdentityIndex *index, const void *key) {
  if (index->cap == 0) return;
  size_t mask = index->cap - 1;
  size_t slot = scr_napi_identity_hash(key, index->cap);
  for (size_t probe = 0; probe < index->cap; probe++) {
    const void *entry = index->keys[slot];
    SCR_NAPI_PROBE();
    if (entry == key) {
      index->keys[slot] = SCR_NAPI_INDEX_TOMBSTONE;
      index->values[slot] = NULL;
      index->live--;
      if (index->used > 64 && index->used > index->live * 2)
        scr_napi_identity_compact(index);
      return;
    }
    if (entry == SCR_NAPI_INDEX_FREE) return;
    slot = (slot + 1) & mask;
  }
}

static void scr_napi_identity_clear(ScrNapiIdentityIndex *index) {
  free(index->keys);
  free(index->values);
  index->keys = NULL;
  index->values = NULL;
  index->cap = 0;
  index->live = 0;
  index->used = 0;
}

typedef struct napi_ref__ {
  napi_env env;
  ScrDyn *value; /* retained while strong == true, borrowed/observed while weak, NULL once disposed */
  uint32_t refcount;
  bool strong;
  bool owned_by_wrap;
  /* The wrap or add_finalizer record that created this reference. Deleting the
   * reference clears that record through this pointer: the reference's value
   * can be gone already (a weak reference to a box a view outlived), so the
   * value is no way to find the record. */
  struct ScrNapiFinalizer *wrap;
  struct napi_ref__ *next;
  struct napi_ref__ *prev;
  /* The weak index's link: the neighbouring references to the same target,
   * while this reference is weak and its value is still alive. The chain is
   * doubly linked so deleting a reference is constant time whatever its
   * position: an addon that deletes a target's references in the order it
   * created them would otherwise walk the chain once per deletion. */
  struct napi_ref__ *weak_next;
  struct napi_ref__ *weak_prev;
} ScrNapiRef;

typedef struct ScrNapiFinalizer {
  napi_env env;
  ScrDyn *obj; /* borrowed/observed */
  void *data;
  napi_finalize finalize_cb;
  void *finalize_hint;
  ScrNapiRef *ref; /* optional weak ref created alongside wrap/add_finalizer */
  ScrBytes *bytes; /* the storage an ArrayBuffer record follows, or NULL */
  bool is_wrap;
  struct ScrNapiFinalizer *next; /* the thread list this record is on */
  struct ScrNapiFinalizer *prev;
  /* The identity index's link: the next record filed under the same address
   * (another finalizer on the same object), NULL at the tail. The index's
   * entry is the head of this chain, and the link is doubly threaded so a
   * record leaves in O(1) however many records share the address. */
  struct ScrNapiFinalizer *key_next;
  struct ScrNapiFinalizer *key_prev;
  /* A buffer record is filed twice: under its box, which is what an unwrap
   * asks for, and under the storage it follows, which is what the storage's
   * disposal asks for. This is the storage's chain, threaded the same way. */
  struct ScrNapiFinalizer *bytes_next;
  struct ScrNapiFinalizer *bytes_prev;
} ScrNapiFinalizer;

typedef struct ScrNapiTypeTagEntry {
  ScrDyn *obj; /* borrowed/observed */
  napi_type_tag tag;
  struct ScrNapiTypeTagEntry *next; /* the thread's list, for teardown */
  struct ScrNapiTypeTagEntry *prev;
  struct ScrNapiTypeTagEntry *key_next; /* the identity index's chain */
} ScrNapiTypeTagEntry;

typedef struct ScrNapiExternal {
  size_t rc;
  napi_env env;
  void *data;
  napi_finalize finalize_cb;
  void *finalize_hint;
  bool finalized;
  struct ScrNapiExternal *next;
  struct ScrNapiExternal *prev;
} ScrNapiExternal;

typedef struct ScrNapiPostedFinalizer {
  napi_env env;
  napi_finalize finalize_cb;
  void *finalize_data;
  void *finalize_hint;
} ScrNapiPostedFinalizer;

static SCR_TL ScrNapiRef *scr_napi_refs;
/* Object finalizers (wrap and add_finalizer on an ordinary value), and the
 * records that follow an ArrayBuffer's storage. Two lists, because teardown
 * runs the first kind before the second: a storage record has to outlive the
 * object finalizers that may still release the last box over it. */
static SCR_TL ScrNapiFinalizer *scr_napi_finalizers;
static SCR_TL ScrNapiFinalizer *scr_napi_bytes_records;
static SCR_TL ScrNapiTypeTagEntry *scr_napi_type_tags;
/* Each kind's records by identity: the object (for a buffer record, the
 * storage it follows) is the key, and the records filed under it form a chain
 * (an object may carry several finalizers, a target several weak references).
 * The lists above stay the teardown order. */
static SCR_TL ScrNapiIdentityIndex scr_napi_tag_index;
static SCR_TL ScrNapiIdentityIndex scr_napi_wrap_index;

#ifdef SCR_RC_AUDIT
/* Test-only: the identity index's capacity, so a test can see that a rebuild
 * after a large batch shrank to fit the live entries. */
SCR_NAPI_EXPORT size_t scr_test_napi_identity_cap_get(void) {
  return scr_napi_wrap_index.cap;
}
#endif

static SCR_TL ScrNapiIdentityIndex scr_napi_weak_index;
/* Buffer records by the storage they follow: a storage's disposal answers
 * its records without touching another buffer's. */
static SCR_TL ScrNapiIdentityIndex scr_napi_storage_index;
#ifdef SCR_RC_AUDIT
unsigned long long scr_test_napi_wrap_capacity_get(void) {
  return (unsigned long long)scr_napi_wrap_index.cap;
}
#endif
static SCR_TL ScrNapiExternal *scr_napi_externals;
static SCR_TL bool scr_napi_external_installed;

static bool scr_napi_is_external(const ScrDyn *v) {
  return v != NULL && v->kind == SCR_DYN_HANDLE && v->v.handle.tag == SCR_DYNH_NAPI_EXTERNAL;
}

static bool scr_napi_can_reference(napi_env env, const ScrDyn *v) {
  if (env->module_api_version >= 10) return true;
  return scr_napi_object_like(v) || v->kind == SCR_DYN_SYMBOL || scr_napi_is_external(v);
}

static bool scr_napi_can_tag_or_wrap(const ScrDyn *v) {
  return scr_napi_object_like(v) || scr_napi_is_external(v);
}

static void scr_napi_run_finalize(napi_env env, napi_finalize cb, void *data, void *hint) {
  if (cb == NULL) return;
  napi_handle_scope scope = NULL;
  bool opened = env != NULL && napi_open_handle_scope(env, &scope) == napi_ok;
  cb(env, data, hint);
  if (opened) napi_close_handle_scope(env, scope);
}

/** Detaches the reference a record owns. The reference outlives the record
 * (an addon can delete it later), so neither may keep pointing at the other:
 * the record's callback will not run again, and the delete path must not write
 * through a record that is gone. */
static void scr_napi_finalizer_release_ref(ScrNapiFinalizer *f) {
  if (f->ref == NULL) return;
  f->ref->owned_by_wrap = false;
  f->ref->wrap = NULL;
  f->ref = NULL;
}

static void scr_napi_unlink_ref(ScrNapiRef *r) {
  if (r->prev) r->prev->next = r->next;
  else if (scr_napi_refs == r) scr_napi_refs = r->next;
  if (r->next) r->next->prev = r->prev;
  r->prev = r->next = NULL;
}

/* ── weak references by target ───────────────────────────────────────────
 * The weak-clear hook runs for every object a collection frees, so a
 * reference it must clear is found by its target: walking every reference the
 * thread holds made that hook cost grow with the references times the batch
 * being freed. */
static void scr_napi_link_weak(ScrNapiRef *r) {
  if (r->value == NULL || r->strong) return;
  r->weak_prev = NULL;
  ScrNapiRef *head = (ScrNapiRef *)scr_napi_identity_find(&scr_napi_weak_index, r->value);
  r->weak_next = head;
  if (scr_napi_identity_set(&scr_napi_weak_index, r->value, r)) {
    if (head != NULL) head->weak_prev = r;
    return;
  }
  /* No room for the index entry: a weak reference that no disposal could
   * reach would answer freed memory, so it answers nothing from here on. */
  r->weak_next = NULL;
  r->value = NULL;
}

/* Takes a weak reference out of its target's chain; the key leaves the index
 * with the last reference to that target. */
static void scr_napi_unlink_weak(ScrNapiRef *r) {
  if (r->strong || r->value == NULL) return;
  const void *key = r->value;
  if (r->weak_prev != NULL) r->weak_prev->weak_next = r->weak_next;
  else if (r->weak_next != NULL) scr_napi_identity_set(&scr_napi_weak_index, key, r->weak_next);
  else scr_napi_identity_erase(&scr_napi_weak_index, key);
  if (r->weak_next != NULL) r->weak_next->weak_prev = r->weak_prev;
  r->weak_next = NULL;
  r->weak_prev = NULL;
}

/* The storage's disposal runs the records that follow it (PR 6). */
static void scr_napi_on_bytes_dispose(ScrBytes *b);

/** The native storage a buffer-carrying value stands for, or NULL: an
 * ArrayBuffer or SharedArrayBuffer directly, and a Buffer, TypedArray or
 * DataView through the storage it views. */
static ScrBytes *scr_napi_buffer_owner(const ScrDyn *obj) {
  if (!scr_buffer_storage_is(obj)) {
    /* A view's box is short-lived: checked extraction keeps the storage and
     * drops the box, so a finalizer filed under the box would run — and free
     * external storage — while the view is still readable. Filing it under
     * the storage, as an ArrayBuffer's is, runs it when the last view and the
     * storage are gone. */
    return scr_array_buffer_is_view(obj) ? obj->v.bytes : NULL;
  }
  return (ScrBytes *)obj->v.handle.ptr;
}

/** Files a record under its object's address (a buffer record under the
 * storage it follows), so that address's disposal and its unwrap reach it
 * without touching any other record. A record the index has no room for stays
 * on its list alone and is freed by the teardown drain. */
static void scr_napi_link_record(ScrNapiFinalizer *f) {
  const void *key = (const void *)f->obj;
  f->key_prev = NULL;
  f->key_next = (ScrNapiFinalizer *)scr_napi_identity_find(&scr_napi_wrap_index, key);
  if (!scr_napi_identity_set(&scr_napi_wrap_index, key, f)) f->key_next = NULL;
  else if (f->key_next != NULL) f->key_next->key_prev = f;
  if (f->bytes == NULL) return;
  const void *storage = (const void *)f->bytes;
  f->bytes_prev = NULL;
  f->bytes_next = (ScrNapiFinalizer *)scr_napi_identity_find(&scr_napi_storage_index, storage);
  if (!scr_napi_identity_set(&scr_napi_storage_index, storage, f)) f->bytes_next = NULL;
  else if (f->bytes_next != NULL) f->bytes_next->bytes_prev = f;
}

/** Files a record on its list and in the identity index: a buffer record on
 * the storage list and under the storage's address (the storage outlives the
 * box, and its disposal is what runs the callback), every other record on the
 * object list and under the object's address. */
static void scr_napi_file_record(ScrNapiFinalizer *f) {
  if (f->bytes != NULL) {
    scr_napi_bytes_dispose_hook = scr_napi_on_bytes_dispose;
    f->next = scr_napi_bytes_records;
    if (scr_napi_bytes_records != NULL) scr_napi_bytes_records->prev = f;
    scr_napi_bytes_records = f;
  } else {
    f->next = scr_napi_finalizers;
    if (scr_napi_finalizers != NULL) scr_napi_finalizers->prev = f;
    scr_napi_finalizers = f;
  }
  scr_napi_link_record(f);
}

/** Takes a record out of the list and the identity index. The record itself
 * says which list it is on: an object's, or the storage's it follows, so a
 * storage record is never unlinked through the object list. */
static void scr_napi_unlink_finalizer(ScrNapiFinalizer *f) {
  ScrNapiFinalizer **head = f->bytes != NULL ? &scr_napi_bytes_records : &scr_napi_finalizers;
  if (f->prev) f->prev->next = f->next;
  else if (*head == f) *head = f->next;
  if (f->next) f->next->prev = f->prev;
  f->prev = f->next = NULL;
  if (f->bytes != NULL) {
    const void *storage = (const void *)f->bytes;
    /* Both chains are doubly threaded, so a record leaves without walking the
     * records that share its storage: removing every wrap of one buffer in
     * registration order stays linear overall. */
    if (f->bytes_prev != NULL) {
      f->bytes_prev->bytes_next = f->bytes_next;
      if (f->bytes_next != NULL) f->bytes_next->bytes_prev = f->bytes_prev;
    } else if (scr_napi_identity_find(&scr_napi_storage_index, storage) == f) {
      if (f->bytes_next != NULL) {
        scr_napi_identity_set(&scr_napi_storage_index, storage, f->bytes_next);
        f->bytes_next->bytes_prev = NULL;
      } else {
        scr_napi_identity_erase(&scr_napi_storage_index, storage);
      }
    }
    f->bytes_prev = f->bytes_next = NULL;
  }
  const void *key = (const void *)f->obj;
  if (f->key_prev != NULL) {
    f->key_prev->key_next = f->key_next;
    if (f->key_next != NULL) f->key_next->key_prev = f->key_prev;
  } else if (f->obj != NULL && scr_napi_identity_find(&scr_napi_wrap_index, key) == f) {
    if (f->key_next != NULL) {
      scr_napi_identity_set(&scr_napi_wrap_index, key, f->key_next);
      f->key_next->key_prev = NULL;
    } else {
      scr_napi_identity_erase(&scr_napi_wrap_index, key);
    }
  }
  f->key_prev = f->key_next = NULL;
}

/** Takes a record out of the box's chain and leaves it on its list: the box it
 * was filed under is being freed, and its address can name another object on
 * the next allocation. Filed only there, the record would answer that object's
 * unwrap and remove the object's own binding, and the object's disposal would
 * run this finalizer early. A record that follows storage has no use for the
 * box once it is gone: the storage's disposal finds it on the bytes list,
 * where it waits. */
static void scr_napi_forget_box(ScrNapiFinalizer *f) {
  const void *key = (const void *)f->obj;
  if (f->key_prev != NULL) {
    f->key_prev->key_next = f->key_next;
    if (f->key_next != NULL) f->key_next->key_prev = f->key_prev;
  } else if (key != NULL && scr_napi_identity_find(&scr_napi_wrap_index, key) == f) {
    if (f->key_next != NULL) {
      scr_napi_identity_set(&scr_napi_wrap_index, key, f->key_next);
      f->key_next->key_prev = NULL;
    } else {
      scr_napi_identity_erase(&scr_napi_wrap_index, key);
    }
  }
  f->key_prev = f->key_next = NULL;
  f->obj = NULL;
}

static void scr_napi_unlink_type_tag(ScrNapiTypeTagEntry *t) {
  if (t->prev) t->prev->next = t->next;
  else if (scr_napi_type_tags == t) scr_napi_type_tags = t->next;
  if (t->next) t->next->prev = t->prev;
  t->prev = t->next = NULL;
  const void *key = (const void *)t->obj;
  ScrNapiTypeTagEntry *chain = (ScrNapiTypeTagEntry *)scr_napi_identity_find(&scr_napi_tag_index, key);
  if (chain == NULL) return;
  if (chain == t) {
    if (t->key_next != NULL) scr_napi_identity_set(&scr_napi_tag_index, key, t->key_next);
    else scr_napi_identity_erase(&scr_napi_tag_index, key);
  } else {
    for (ScrNapiTypeTagEntry *walk = chain; walk->key_next != NULL; walk = walk->key_next) {
      if (walk->key_next == t) {
        walk->key_next = t->key_next;
        break;
      }
    }
  }
  t->key_next = NULL;
}

static void scr_napi_unlink_external(ScrNapiExternal *ext) {
  if (ext->prev) ext->prev->next = ext->next;
  else if (scr_napi_externals == ext) scr_napi_externals = ext->next;
  if (ext->next) ext->next->prev = ext->prev;
  ext->prev = ext->next = NULL;
}

/* Weak references to an object the collector is freeing answer NULL from the
 * moment the collection starts its cleanup: they run before the observer
 * below, and one of them can read a reference to this object. */
static void scr_napi_on_weak_clear(void *obj) {
  ScrNapiRef *chain = (ScrNapiRef *)scr_napi_identity_find(&scr_napi_weak_index, obj);
  if (chain == NULL) return;
  scr_napi_identity_erase(&scr_napi_weak_index, obj);
  for (ScrNapiRef *r = chain; r != NULL;) {
    /* The next reference is read before this one is cleared: nulling the link
     * here would end the walk at the head, leaving every older reference to
     * the dead target holding freed memory. */
    ScrNapiRef *next = r->weak_next;
#ifdef SCR_RC_AUDIT
    scr_test_napi_weak_visits++;
#endif
    r->value = NULL;
    r->weak_next = NULL;
    r->weak_prev = NULL;
    r = next;
  }
}

/* `obj` is being freed: its type tag and its finalizers are found by its
 * identity, so the disposal touches no other object's records. */
static void scr_napi_on_dispose(void *obj) {
  /* The weak references were cleared before the collection's own cleanup ran
   * (scr_napi_on_weak_clear). */
  ScrNapiTypeTagEntry *tag = (ScrNapiTypeTagEntry *)scr_napi_identity_find(&scr_napi_tag_index, obj);
  while (tag != NULL && tag->obj == obj) {
    ScrNapiTypeTagEntry *next = tag->key_next;
    SCR_NAPI_RECORD_VISIT();
    scr_napi_unlink_type_tag(tag);
    free(tag);
    tag = next;
  }
  /* Detach matching finalizers first so a callback can safely mutate lists. A
   * record that follows a storage is not this object's to run — the storage's
   * disposal runs it — but it is filed under the box that created it, so it
   * has to stop being filed there. */
  ScrNapiFinalizer *due = NULL;
  ScrNapiFinalizer *record = (ScrNapiFinalizer *)scr_napi_identity_find(&scr_napi_wrap_index, obj);
  while (record != NULL && record->obj == obj) {
    ScrNapiFinalizer *next = record->key_next;
    SCR_NAPI_RECORD_VISIT();
    if (record->bytes == NULL) {
      scr_napi_unlink_finalizer(record);
      /* The detached batch outlives the live list, so the reference it owns
       * stops being a wrap-owned reference now: a callback below that deletes
       * a peer's reference must not leave this finalizer pointing at freed
       * storage. */
      scr_napi_finalizer_release_ref(record);
      record->next = due;
      due = record;
    } else {
      /* The box this record was filed under is going, but the storage it
       * follows is not: its callback runs at the storage's disposal. The
       * record must stop answering to the box's address now, while the box is
       * still known to be the object filed there — a recycled address would
       * otherwise unwrap this binding from an unrelated object and run this
       * finalizer ahead of the storage. */
      scr_napi_forget_box(record);
    }
    record = next;
  }
  while (due != NULL) {
    ScrNapiFinalizer *f = due;
    due = f->next;
    scr_napi_run_finalize(f->env, f->finalize_cb, f->data, f->finalize_hint);
    free(f);
  }
}

static void scr_napi_watch_object(const ScrDyn *obj) {
  scr_napi_dispose_hook = scr_napi_on_dispose;
  scr_napi_weak_clear_hook = scr_napi_on_weak_clear;
  scr_napi_observe_disposal(obj);
}
static void *scr_napi_external_retain(void *ptr) {
  ((ScrNapiExternal *)ptr)->rc++;
  return ptr;
}

static void scr_napi_external_release(void *ptr) {
  ScrNapiExternal *ext = (ScrNapiExternal *)ptr;
  if (--ext->rc) return;
  scr_napi_unlink_external(ext);
  if (!ext->finalized) {
    ext->finalized = true;
    scr_napi_run_finalize(ext->env, ext->finalize_cb, ext->data, ext->finalize_hint);
  }
  free(ext);
}

static const ScrDynHandleOps scr_napi_external_ops = {
    .cls = "External",
    .retain = scr_napi_external_retain,
    .release = scr_napi_external_release,
};

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_external(napi_env env, void *data,
                                                                napi_finalize finalize_cb,
                                                                void *finalize_hint,
                                                                napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (!scr_napi_external_installed) {
    scr_napi_external_installed = true;
    scr_dyn_handle_install(SCR_DYNH_NAPI_EXTERNAL, &scr_napi_external_ops);
  }
  ScrNapiExternal *ext = (ScrNapiExternal *)calloc(1, sizeof *ext);
  if (ext == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ext->rc = 1;
  ext->env = env;
  ext->data = data;
  /* The callback is installed once the handle exists. Taking the handle can
   * fail to grow the scope, which releases this record: a creation that
   * failed runs no finalizer, so the caller still owns `data` and frees it,
   * as it does in Node. */
  ScrDyn *handle = scr_dyn_new_handle(ext, SCR_DYNH_NAPI_EXTERNAL);
  scr_napi_external_release(ext); /* the handle holds its own reference */
  napi_value taken = scr_napi_take(env, handle);
  if (taken == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  ext->finalize_cb = finalize_cb;
  ext->finalize_hint = finalize_hint;
  ext->next = scr_napi_externals;
  if (scr_napi_externals != NULL) scr_napi_externals->prev = ext;
  scr_napi_externals = ext;
  *result = taken;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_value_external(napi_env env, napi_value value,
                                                                   void **result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)value;
  if (!scr_napi_is_external(d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiExternal *ext = (ScrNapiExternal *)d->v.handle.ptr;
  *result = ext->data;
  return scr_napi_clear_last_error(env);
}

/** A value with no identity the collector can watch. Node holds one in a
 * reference by count alone, and a weak reference to one answers nothing. A
 * symbol has identity and keeps the weak-collection behavior. */
static bool scr_napi_ref_primitive(const ScrDyn *v) {
  return v->kind == SCR_DYN_NUM || v->kind == SCR_DYN_STR || v->kind == SCR_DYN_BOOL ||
         v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL || v->kind == SCR_DYN_BIGINT;
}

static napi_status scr_napi_ref_create_internal(napi_env env, ScrDyn *value,
                                                uint32_t initial_refcount, bool owned_by_wrap,
                                                napi_ref *result) {
  ScrNapiRef *r = (ScrNapiRef *)calloc(1, sizeof *r);
  if (r == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  r->env = env;
  r->value = value;
  r->refcount = initial_refcount;
  r->owned_by_wrap = owned_by_wrap;
  /* A primitive has no identity the collector can watch, and a release of
   * one recycles its box without reporting a disposal. Below Node-API 10 a
   * primitive cannot be referenced at all, so the box is held with the
   * reference. At version 10 the reference exists and holds the box only
   * while its count is above zero: a weak reference to a primitive answers
   * nothing (scr_napi_ref_primitive).
   */
  bool primitive = scr_napi_ref_primitive(value);
  if (initial_refcount > 0 || (primitive && env->module_api_version < 10)) {
    scr_dyn_retain(value);
    r->strong = true;
  } else if (primitive) {
    /* Node clears a primitive's handle the moment the reference holds it
     * weakly: nothing can weakly hold a primitive, so the reference answers
     * nothing from here on and a later count cannot bring the value back. */
    r->value = NULL;
  }
  scr_napi_watch_object(value);
  r->next = scr_napi_refs;
  if (scr_napi_refs != NULL) scr_napi_refs->prev = r;
  scr_napi_refs = r;
  scr_napi_link_weak(r);
  *result = r;
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_reference(napi_env env, napi_value value,
                                                                 uint32_t initial_refcount,
                                                                 napi_ref *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *d = (ScrDyn *)value;
  if (!scr_napi_can_reference(env, d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  napi_status st = scr_napi_ref_create_internal(env, d, initial_refcount, false, result);
  if (st != napi_ok) return st;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_delete_reference(napi_env env, napi_ref ref) {
  if (env == NULL) return napi_invalid_arg;
  if (ref == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiRef *r = (ScrNapiRef *)ref;
  /* The record that created this reference lets go of it before the reference
   * is freed. It is found through the reference, not through r->value: a
   * buffer wrap follows its storage, and the box the value named can be gone
   * while a view keeps that storage, and this reference, alive. */
  if (r->wrap != NULL) {
    r->wrap->ref = NULL;
    r->wrap = NULL;
  }
  scr_napi_unlink_weak(r);
  scr_napi_unlink_ref(r);
  ScrDyn *held = r->strong ? r->value : NULL;
  r->strong = false;
  r->value = NULL;
  free(r);
  if (held != NULL) scr_dyn_release(held);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_reference_ref(napi_env env, napi_ref ref,
                                                              uint32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (ref == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiRef *r = (ScrNapiRef *)ref;
  r->refcount++;
  if (r->refcount == 1 && !r->strong && r->value != NULL) {
    /* Strong references are not observed by target: the count holds the
     * value, so no disposal has to clear it. */
    scr_napi_unlink_weak(r);
    scr_dyn_retain(r->value);
    r->strong = true;
  }
  if (result != NULL) *result = r->refcount;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_reference_unref(napi_env env, napi_ref ref,
                                                                uint32_t *result) {
  if (env == NULL) return napi_invalid_arg;
  if (ref == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiRef *r = (ScrNapiRef *)ref;
  if (r->refcount == 0) return scr_napi_set_last_error(env, napi_generic_failure);
  r->refcount--;
  uint32_t count = r->refcount;
  if (count == 0 && r->strong && r->value != NULL) {
    ScrDyn *held = r->value;
    r->strong = false;
    /* A primitive's handle is cleared for good at zero, as Node clears it:
     * a later reference_ref must not restore a value Node cannot hold. */
    if (scr_napi_ref_primitive(held)) r->value = NULL;
    /* The reference observes its target from here on, so the disposal that
     * frees the target must find it. */
    scr_napi_link_weak(r);
    scr_dyn_release(held);
  }
  if (result != NULL) *result = count;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_reference_value(napi_env env, napi_ref ref,
                                                                    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (ref == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiRef *r = (ScrNapiRef *)ref;
  if (r->value == NULL || (!r->strong && scr_napi_ref_primitive(r->value))) {
    *result = NULL;
    return scr_napi_clear_last_error(env);
  }
  return scr_napi_return_value(env, scr_dyn_retain(r->value), result);
}

static ScrNapiFinalizer *scr_napi_find_wrap_key(const ScrDyn *key) {
  for (ScrNapiFinalizer *f = (ScrNapiFinalizer *)scr_napi_identity_find(&scr_napi_wrap_index, key);
       f != NULL; f = f->key_next) {
    SCR_NAPI_RECORD_VISIT();
    if (f->is_wrap && f->obj == key) return f;
  }
  return NULL;
}

/** A value's wrap, keyed by the exact value: an addon that wraps a TypedArray
 * and separately wraps the ArrayBuffer it views holds two wraps, and neither
 * answers for the other (Node keys a wrap by the object). The record is still
 * filed under the storage so its finalizer keeps the storage's lifetime. */
static ScrNapiFinalizer *scr_napi_find_wrap(const ScrDyn *obj) {
  return scr_napi_find_wrap_key(obj);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_wrap(napi_env env, napi_value js_object,
                                                     void *native_object, napi_finalize finalize_cb,
                                                     void *finalize_hint, napi_ref *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (js_object == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  /* Node 24 requires a finalizer whenever the addon asks for a returned ref,
   * so ownership of the reference is unambiguous. */
  if (result != NULL && finalize_cb == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *obj = (ScrDyn *)js_object;
  if (!scr_napi_object_like(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrBytes *owner = scr_napi_buffer_owner(obj);
  if (scr_napi_find_wrap_key(obj) != NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiFinalizer *f = (ScrNapiFinalizer *)calloc(1, sizeof *f);
  if (f == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  f->env = env;
  f->obj = obj;
  f->bytes = owner;
  f->data = native_object;
  f->finalize_cb = finalize_cb;
  f->finalize_hint = finalize_hint;
  f->is_wrap = true;
  if (result != NULL) {
    napi_ref ref = NULL;
    napi_status st = scr_napi_ref_create_internal(env, obj, 0, true, &ref);
    if (st != napi_ok) {
      free(f);
      return st;
    }
    f->ref = (ScrNapiRef *)ref;
    ((ScrNapiRef *)ref)->wrap = f;
    *result = ref;
  }
  /* The box's disposal is what takes the box's address out of the index, so a
   * record that follows storage stops answering for an address a later object
   * can hold; the storage's disposal still runs its callback. */
  scr_napi_watch_object(obj);
  /* The storage outlives the box: the callback runs when the last view and
   * the box are gone, which is the storage's disposal. */
  scr_napi_file_record(f);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_unwrap(napi_env env, napi_value js_object,
                                                       void **result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (js_object == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *obj = (const ScrDyn *)js_object;
  if (!scr_napi_object_like(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrNapiFinalizer *f = scr_napi_find_wrap(obj);
  if (f == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_invalid_arg);
  }
  *result = f->data;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_remove_wrap(napi_env env, napi_value js_object,
                                                            void **result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (js_object == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *obj = (const ScrDyn *)js_object;
  if (!scr_napi_object_like(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrNapiFinalizer *f = scr_napi_find_wrap(obj);
  if (f == NULL) {
    if (result != NULL) *result = NULL;
    return scr_napi_set_last_error(env, napi_invalid_arg);
  }
  if (result != NULL) *result = f->data;
  scr_napi_finalizer_release_ref(f);
  scr_napi_unlink_finalizer(f);
  free(f);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_add_finalizer(napi_env env, napi_value js_object,
                                                              void *finalize_data,
                                                              napi_finalize finalize_cb,
                                                              void *finalize_hint,
                                                              napi_ref *result) {
  if (env == NULL) return napi_invalid_arg;
  if (js_object == NULL || finalize_cb == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *obj = (ScrDyn *)js_object;
  if (!scr_napi_object_like(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrBytes *owner = scr_napi_buffer_owner(obj);
  ScrNapiFinalizer *f = (ScrNapiFinalizer *)calloc(1, sizeof *f);
  if (f == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  f->env = env;
  f->obj = obj;
  f->bytes = owner;
  f->data = finalize_data;
  f->finalize_cb = finalize_cb;
  f->finalize_hint = finalize_hint;
  f->is_wrap = false;
  if (result != NULL) {
    napi_ref ref = NULL;
    napi_status st = scr_napi_ref_create_internal(env, obj, 0, true, &ref);
    if (st != napi_ok) {
      free(f);
      return st;
    }
    f->ref = (ScrNapiRef *)ref;
    ((ScrNapiRef *)ref)->wrap = f;
    *result = ref;
  }
  /* Filed under the box, and the box's disposal is what takes it out again. */
  scr_napi_watch_object(obj);
  /* Filed by its object as well: the object's disposal finds it there
   * instead of walking every finalizer the thread holds. */
  scr_napi_file_record(f);
  return scr_napi_clear_last_error(env);
}

static void scr_napi_posted_finalizer_job(ScrClosure *job) {
  ScrNapiPostedFinalizer *pf = (ScrNapiPostedFinalizer *)scr_box_get_ref(job->caps[0]);
  if (pf != NULL) {
    scr_napi_run_finalize(pf->env, pf->finalize_cb, pf->finalize_data, pf->finalize_hint);
  }
}

static void *scr_napi_posted_noop_retain(void *p) { return p; }
static void scr_napi_posted_free_release(void *p) { free(p); }

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_post_finalizer(napi_env env,
                                                                   napi_finalize finalize_cb,
                                                                   void *finalize_data,
                                                                   void *finalize_hint) {
  if (env == NULL) return napi_invalid_arg;
  if (finalize_cb == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiPostedFinalizer *pf = (ScrNapiPostedFinalizer *)malloc(sizeof *pf);
  if (pf == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  pf->env = env;
  pf->finalize_cb = finalize_cb;
  pf->finalize_data = finalize_data;
  pf->finalize_hint = finalize_hint;
  ScrClosure *job = scr_closure_new((void *)&scr_napi_posted_finalizer_job, 1);
  job->caps[0] = scr_box_new_obj(scr_napi_posted_noop_retain, scr_napi_posted_free_release, NULL);
  scr_box_set_ref(job->caps[0], pf);
  scr_queue_microtask(job);
  return scr_napi_clear_last_error(env);
}

static ScrNapiTypeTagEntry *scr_napi_find_type_tag(const ScrDyn *obj) {
  for (ScrNapiTypeTagEntry *t = (ScrNapiTypeTagEntry *)scr_napi_identity_find(&scr_napi_tag_index, obj);
       t != NULL; t = t->key_next) {
    SCR_NAPI_RECORD_VISIT();
    if (t->obj == obj) return t;
  }
  return NULL;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_type_tag_object(napi_env env, napi_value value,
                                                                const napi_type_tag *type_tag) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (value == NULL || type_tag == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *obj = (ScrDyn *)value;
  if (!scr_napi_can_tag_or_wrap(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  if (scr_napi_find_type_tag(obj) != NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiTypeTagEntry *entry = (ScrNapiTypeTagEntry *)calloc(1, sizeof *entry);
  if (entry == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  entry->obj = obj;
  entry->tag = *type_tag;
  scr_napi_watch_object(obj);
  entry->next = scr_napi_type_tags;
  if (scr_napi_type_tags != NULL) scr_napi_type_tags->prev = entry;
  scr_napi_type_tags = entry;
  entry->key_next = (ScrNapiTypeTagEntry *)scr_napi_identity_find(&scr_napi_tag_index, obj);
  if (!scr_napi_identity_set(&scr_napi_tag_index, obj, entry)) entry->key_next = NULL;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_check_object_type_tag(napi_env env,
                                                                      napi_value value,
                                                                      const napi_type_tag *type_tag,
                                                                      bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (value == NULL || type_tag == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *obj = (const ScrDyn *)value;
  if (!scr_napi_can_tag_or_wrap(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrNapiTypeTagEntry *entry = scr_napi_find_type_tag(obj);
  *result = entry != NULL && entry->tag.lower == type_tag->lower &&
            entry->tag.upper == type_tag->upper;
  return scr_napi_clear_last_error(env);
}

/* ── ArrayBuffers, SharedArrayBuffers, TypedArrays, DataViews and Buffers (PR 6) ── */

typedef struct ScrNapiBytesFinalizer {
  ScrBytes *bytes;        /* the wrapper it was registered on, or NULL */
  ScrSharedBytes *shared; /* the shared store it was registered on, or NULL */
  napi_env env;           /* NULL for noenv_finalize */
  void *external_data;
  napi_finalize finalize_cb;
  node_api_noenv_finalize noenv_cb;
  void *finalize_hint;
  struct ScrNapiBytesFinalizer *next;
  struct ScrNapiBytesFinalizer *prev;
  /* The chain of records filed under the same buffer (or store) address: the
   * disposal finds them by that address, without walking the others. */
  struct ScrNapiBytesFinalizer *key_next;
} ScrNapiBytesFinalizer;

typedef struct ScrNapiDetachedAb {
  const ScrBytes *bytes;
  struct ScrNapiDetachedAb *next;
} ScrNapiDetachedAb;

/* Every record is on one list, in registration order (the teardown drains it)
 * and under its buffer's address in an identity index: a disposal finds its
 * own finalizers in constant time without walking every external buffer the
 * addon ever created, and the index grows past the fixed bucket count that
 * made releasing many buffers quadratic. */
static SCR_TL ScrNapiBytesFinalizer *scr_napi_bytes_list;
static SCR_TL ScrNapiIdentityIndex scr_napi_bytes_index;

/* The key a record is filed under: the wrapper it was registered on, or the
 * store. Both are addresses no live allocation shares, so one index answers
 * either kind. */
static const void *scr_napi_bytes_key(const ScrNapiBytesFinalizer *f) {
  return f->bytes != NULL ? (const void *)f->bytes : (const void *)f->shared;
}

/* External shared buffers outlive the wrapper they came from: structured
 * clones and workers keep the store, so its deleter belongs to the store's
 * reference count. The last release may run on any thread, so this index and
 * its lock are process-wide. */
static ScrNapiIdentityIndex scr_napi_shared_index;
#if defined(_WIN32)
static SRWLOCK scr_napi_shared_lock = SRWLOCK_INIT;
#define SCR_NAPI_SHARED_LOCK() AcquireSRWLockExclusive(&scr_napi_shared_lock)
#define SCR_NAPI_SHARED_UNLOCK() ReleaseSRWLockExclusive(&scr_napi_shared_lock)
#else
static pthread_mutex_t scr_napi_shared_lock = PTHREAD_MUTEX_INITIALIZER;
#define SCR_NAPI_SHARED_LOCK() (void)pthread_mutex_lock(&scr_napi_shared_lock)
#define SCR_NAPI_SHARED_UNLOCK() (void)pthread_mutex_unlock(&scr_napi_shared_lock)
#endif
static SCR_TL ScrNapiDetachedAb *scr_napi_detached_abs;

/** Files `f` under its key's chain. */
static void scr_napi_link_bytes_finalizer(ScrNapiIdentityIndex *index, ScrNapiBytesFinalizer *f) {
  const void *key = scr_napi_bytes_key(f);
  f->key_next = (ScrNapiBytesFinalizer *)scr_napi_identity_find(index, key);
  if (!scr_napi_identity_set(index, key, f)) f->key_next = NULL;
}

/** Takes `f` out of its key's chain: the next record under the key becomes the
 * chain's head, and an empty chain leaves the index. */
static void scr_napi_unlink_bytes_finalizer(ScrNapiBytesFinalizer *f) {
  if (f->prev) f->prev->next = f->next;
  else if (scr_napi_bytes_list == f) scr_napi_bytes_list = f->next;
  if (f->next) f->next->prev = f->prev;
  f->prev = f->next = NULL;
  const void *key = scr_napi_bytes_key(f);
  ScrNapiBytesFinalizer *chain =
      (ScrNapiBytesFinalizer *)scr_napi_identity_find(&scr_napi_bytes_index, key);
  if (chain == NULL) return;
  if (chain == f) {
    if (f->key_next != NULL) scr_napi_identity_set(&scr_napi_bytes_index, key, f->key_next);
    else scr_napi_identity_erase(&scr_napi_bytes_index, key);
  } else {
    for (ScrNapiBytesFinalizer *walk = chain; walk->key_next != NULL; walk = walk->key_next) {
      if (walk->key_next == f) {
        walk->key_next = f->key_next;
        break;
      }
    }
  }
  f->key_next = NULL;
}

/** Unlinks every finalizer of a shared store into a list the caller runs
 * after dropping the lock. */
static ScrNapiBytesFinalizer *scr_napi_take_shared_finalizers(ScrSharedBytes *storage) {
  SCR_NAPI_SHARED_LOCK();
  ScrNapiBytesFinalizer *due =
      (ScrNapiBytesFinalizer *)scr_napi_identity_find(&scr_napi_shared_index, (const void *)storage);
  if (due != NULL) scr_napi_identity_erase(&scr_napi_shared_index, (const void *)storage);
  SCR_NAPI_SHARED_UNLOCK();
  return due;
}

static void scr_napi_run_finalizer(ScrNapiBytesFinalizer *f) {
  if (f->finalize_cb != NULL) {
    napi_handle_scope scope = NULL;
    bool opened = f->env != NULL && napi_open_handle_scope(f->env, &scope) == napi_ok;
    f->finalize_cb(f->env, f->external_data, f->finalize_hint);
    if (opened) napi_close_handle_scope(f->env, scope);
  } else if (f->noenv_cb != NULL) {
    f->noenv_cb(f->external_data, f->finalize_hint);
  }
  free(f);
}

/* scr_shared_release's hook: the store's last reference is gone. */
static void scr_napi_on_shared_dispose(ScrSharedBytes *storage) {
  ScrNapiBytesFinalizer *due = scr_napi_take_shared_finalizers(storage);
  while (due != NULL) {
    ScrNapiBytesFinalizer *f = due;
    due = f->next;
    scr_napi_run_finalizer(f);
  }
}

/* Runs every external buffer's finalizer that is still registered. Teardown
 * calls it after the cleanup hooks: an addon's hook may still read the storage
 * an external buffer's finalizer frees, so the finalizers come last, as they
 * do in Node, where the hooks run before the remaining handles are collected. */
static void scr_napi_flush_bytes_finalizers(void) {
  while (scr_napi_bytes_list != NULL) {
    ScrNapiBytesFinalizer *f = scr_napi_bytes_list;
    scr_napi_unlink_bytes_finalizer(f);
    scr_napi_run_finalizer(f);
  }
}

static bool scr_napi_is_ab_detached_local(const ScrBytes *b) {
  for (ScrNapiDetachedAb *n = scr_napi_detached_abs; n != NULL; n = n->next) {
    if (n->bytes == b) return true;
  }
  return false;
}

static void scr_napi_clear_detached_ab(const ScrBytes *b) {
  ScrNapiDetachedAb **pp = &scr_napi_detached_abs;
  while (*pp != NULL) {
    if ((*pp)->bytes == b) {
      ScrNapiDetachedAb *dead = *pp;
      *pp = dead->next;
      free(dead);
      return;
    }
    pp = &(*pp)->next;
  }
}

/** Whether a view or buffer's owner is detached: this unit's own record, or
 * the mutable-buffer registry's detached state. */
static bool scr_napi_view_detached(const ScrBytes *view) {
  const ScrBytes *owner = view->backing ? view->backing : view;
  if (scr_napi_is_ab_detached_local(owner)) return true;
#ifdef SCR_JS_OBJECT_MODEL
  if (scr_js_buffer_ops != NULL && scr_js_buffer_ops->owner_detached(owner)) return true;
#endif
  return false;
}

static void scr_napi_on_bytes_dispose(ScrBytes *b) {
  scr_napi_clear_detached_ab(b);
  /* A wrap or add_finalizer on a buffer value followed the storage, so its
   * callback runs now: the last box and the last view are gone. The records
   * are keyed by their own object, so the storage's list is what finds them. */
  /* The records are filed under this storage's address, so its own chain is
   * the answer: the list holds every buffer's records, and walking it here
   * cost one visit per buffer the addon ever wrapped, on every disposal. */
  ScrNapiFinalizer *wraps = NULL;
  for (ScrNapiFinalizer *record = (ScrNapiFinalizer *)scr_napi_identity_find(
           &scr_napi_storage_index, (const void *)b);
       record != NULL;) {
    SCR_NAPI_RECORD_VISIT();
    ScrNapiFinalizer *next = record->bytes_next;
    if (record->bytes == b) {
      scr_napi_unlink_finalizer(record);
      scr_napi_finalizer_release_ref(record);
      record->next = wraps;
      wraps = record;
    }
    record = next;
  }
  while (wraps != NULL) {
    ScrNapiFinalizer *f = wraps;
    wraps = f->next;
    scr_napi_run_finalize(f->env, f->finalize_cb, f->data, f->finalize_hint);
    free(f);
  }
  ScrNapiBytesFinalizer *due = NULL;
  for (ScrNapiBytesFinalizer *f = (ScrNapiBytesFinalizer *)scr_napi_identity_find(
           &scr_napi_bytes_index, (const void *)b);
       f != NULL;) {
    SCR_NAPI_RECORD_VISIT();
    /* The chain's link, not the list's: the list holds every buffer's
     * records, and following it here would walk them all again. */
    ScrNapiBytesFinalizer *next = f->key_next;
    if (f->bytes == b) {
      scr_napi_unlink_bytes_finalizer(f);
      f->next = due;
      due = f;
    }
    f = next;
  }
  while (due != NULL) {
    ScrNapiBytesFinalizer *f = due;
    due = f->next;
    scr_napi_run_finalizer(f);
  }
}

static bool scr_napi_register_bytes_finalizer(ScrBytes *b, napi_env env, void *data,
                                              napi_finalize cb, node_api_noenv_finalize noenv_cb,
                                              void *hint) {
  if (cb == NULL && noenv_cb == NULL) return true;
  ScrNapiBytesFinalizer *f = (ScrNapiBytesFinalizer *)calloc(1, sizeof *f);
  if (f == NULL) return false;
  f->bytes = b;
  f->env = env;
  f->external_data = data;
  f->finalize_cb = cb;
  f->noenv_cb = noenv_cb;
  f->finalize_hint = hint;
  f->next = scr_napi_bytes_list;
  if (scr_napi_bytes_list != NULL) scr_napi_bytes_list->prev = f;
  scr_napi_bytes_list = f;
  scr_napi_link_bytes_finalizer(&scr_napi_bytes_index, f);
  scr_napi_bytes_dispose_hook = scr_napi_on_bytes_dispose;
  return true;
}

/** Registers a deleter on the store's reference count. The wrapper that
 * presented the store may be released while a clone still holds it, so the
 * store owns the finalizer instead. */
static bool scr_napi_register_shared_finalizer(ScrSharedBytes *storage, node_api_noenv_finalize cb,
                                               void *data, void *hint) {
  if (cb == NULL) return true;
  ScrNapiBytesFinalizer *f = (ScrNapiBytesFinalizer *)calloc(1, sizeof *f);
  if (f == NULL) return false;
  f->shared = storage;
  f->external_data = data;
  f->noenv_cb = cb;
  f->finalize_hint = hint;
  /* The hook is in place before the record is visible: a release that drops
   * the store's last reference must find the deleter listed. */
  scr_napi_shared_dispose_hook = scr_napi_on_shared_dispose;
  SCR_NAPI_SHARED_LOCK();
  scr_napi_link_bytes_finalizer(&scr_napi_shared_index, f);
  SCR_NAPI_SHARED_UNLOCK();
  return true;
}

static bool scr_napi_typedarray_type_to_elem(napi_typedarray_type type, ScrBytesElem *out) {
  switch (type) {
  case napi_int8_array:
    *out = SCR_BYTES_I8;
    return true;
  case napi_uint8_array:
    *out = SCR_BYTES_U8;
    return true;
  case napi_uint8_clamped_array:
    *out = SCR_BYTES_U8C;
    return true;
  case napi_int16_array:
    *out = SCR_BYTES_I16;
    return true;
  case napi_uint16_array:
    *out = SCR_BYTES_U16;
    return true;
  case napi_int32_array:
    *out = SCR_BYTES_I32;
    return true;
  case napi_uint32_array:
    *out = SCR_BYTES_U32;
    return true;
  case napi_float32_array:
    *out = SCR_BYTES_F32;
    return true;
  case napi_float64_array:
    *out = SCR_BYTES_F64;
    return true;
#ifdef SCR_JS_OBJECT_MODEL
  case napi_bigint64_array:
    *out = SCR_BYTES_I64;
    return true;
  case napi_biguint64_array:
    *out = SCR_BYTES_U64;
    return true;
#endif
  case napi_float16_array:
    *out = SCR_BYTES_F16;
    return true;
  default:
    return false;
  }
}

static napi_typedarray_type scr_napi_elem_to_typedarray_type(ScrBytesElem elem) {
  switch (elem) {
  case SCR_BYTES_I8:
    return napi_int8_array;
  case SCR_BYTES_U8:
    return napi_uint8_array;
  case SCR_BYTES_U8C:
    return napi_uint8_clamped_array;
  case SCR_BYTES_I16:
    return napi_int16_array;
  case SCR_BYTES_U16:
    return napi_uint16_array;
  case SCR_BYTES_I32:
    return napi_int32_array;
  case SCR_BYTES_U32:
    return napi_uint32_array;
  case SCR_BYTES_F32:
    return napi_float32_array;
  case SCR_BYTES_F64:
    return napi_float64_array;
#ifdef SCR_JS_OBJECT_MODEL
  case SCR_BYTES_I64:
    return napi_bigint64_array;
  case SCR_BYTES_U64:
    return napi_biguint64_array;
#endif
  case SCR_BYTES_F16:
    return napi_float16_array;
  }
  return napi_uint8_array;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_arraybuffer(napi_env env, napi_value value,
                                                               bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = scr_array_buffer_is((const ScrDyn *)value);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_arraybuffer(napi_env env, size_t byte_length,
                                                                   void **data,
                                                                   napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)byte_length);
  if (b == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  if (data != NULL) *data = b->data;
  ScrDyn *ab = scr_array_buffer_from_bytes(b);
  scr_bytes_release(b);
  return scr_napi_return_value(env, ab, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_external_arraybuffer(
    napi_env env, void *external_data, size_t byte_length, napi_finalize finalize_cb,
    void *finalize_hint, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_from_external(external_data, byte_length);
  ScrDyn *ab = scr_array_buffer_from_bytes(b);
  /* The value comes first: growing the handle scope can fail, and a creation
   * that failed runs no finalizer, so the caller still owns `external_data`
   * and frees it itself (Node's contract). Registering before the value
   * existed ran the finalizer on that failure and freed the data twice. */
  napi_status status = scr_napi_return_value(env, ab, result);
  if (status != napi_ok) {
    scr_bytes_release(b);
    return status;
  }
  bool registered = scr_napi_register_bytes_finalizer(b, env, external_data, finalize_cb, NULL,
                                                      finalize_hint);
  scr_bytes_release(b);
  if (!registered) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_arraybuffer_info(napi_env env,
                                                                     napi_value arraybuffer,
                                                                     void **data,
                                                                     size_t *byte_length) {
  if (env == NULL) return napi_invalid_arg;
  if (arraybuffer == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)arraybuffer;
  if (!scr_buffer_storage_is(d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = (ScrBytes *)d->v.handle.ptr;
  bool detached = scr_napi_is_ab_detached_local(b);
#ifdef SCR_JS_OBJECT_MODEL
  if (!detached && scr_js_buffer_ops != NULL && scr_js_buffer_ops->owner_detached(b))
    detached = true;
#endif
  if (data != NULL) *data = detached ? NULL : b->data;
  if (byte_length != NULL) *byte_length = detached ? 0 : (size_t)scr_bytes_byte_len(b);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_detach_arraybuffer(napi_env env,
                                                                   napi_value arraybuffer) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (arraybuffer == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)arraybuffer;
  if (!scr_array_buffer_is(d)) return scr_napi_set_last_error(env, napi_arraybuffer_expected);
  ScrBytes *b = (ScrBytes *)d->v.handle.ptr;
  if (b->untransferable) return scr_napi_set_last_error(env, napi_detachable_arraybuffer_expected);
  if (scr_napi_is_ab_detached_local(b)) return scr_napi_clear_last_error(env);
#ifdef SCR_JS_OBJECT_MODEL
  if (scr_js_buffer_ops != NULL) {
    /* The registry detaches in place and recomputes every view over the
     * buffer. Moving the storage to a fresh buffer would make the new
     * buffer its owner, so external memory would be handed to the
     * allocator and the finalizer registered here would be lost. */
    if (scr_js_buffer_ops->owner_detached(b)) return scr_napi_clear_last_error(env);
    scr_js_buffer_ops->detach(b);
    return scr_napi_clear_last_error(env);
  }
#endif
  /* Without the views registry this build cannot reach the TypedArray and
   * DataView objects over the storage, so detaching would leave every one of
   * them reading and writing memory this call released. The registry is
   * linked for an addon program, so a build that reaches this line holds no
   * view that could be invalidated, and refusing keeps the rule for the ones
   * it cannot see. */
  return scr_napi_set_last_error(env, napi_generic_failure);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_detached_arraybuffer(napi_env env,
                                                                        napi_value value,
                                                                        bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)value;
  if (!scr_array_buffer_is(d)) {
    *result = false;
    return scr_napi_clear_last_error(env);
  }
  const ScrBytes *b = (const ScrBytes *)d->v.handle.ptr;
  bool detached = scr_napi_is_ab_detached_local(b);
#ifdef SCR_JS_OBJECT_MODEL
  if (!detached && scr_js_buffer_ops != NULL && scr_js_buffer_ops->owner_detached(b))
    detached = true;
#endif
  *result = detached;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_is_sharedarraybuffer(napi_env env,
                                                                         napi_value value,
                                                                         bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = scr_shared_array_buffer_is((const ScrDyn *)value);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_sharedarraybuffer(napi_env env,
                                                                             size_t byte_length,
                                                                             void **data,
                                                                             napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_new_shared(byte_length, byte_length);
  if (b == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  if (data != NULL) *data = b->data;
  ScrDyn *sab = scr_array_buffer_from_bytes(b);
  scr_bytes_release(b);
  return scr_napi_return_value(env, sab, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_external_sharedarraybuffer(
    napi_env env, void *external_data, size_t byte_length, node_api_noenv_finalize finalize_cb,
    void *finalize_hint, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_new_external_shared(external_data, byte_length);
  ScrDyn *sab = scr_array_buffer_from_bytes(b);
  /* As above: the store's deleter is registered only once the value exists,
   * so a failed creation leaves `external_data` to the caller. */
  napi_status status = scr_napi_return_value(env, sab, result);
  if (status != napi_ok) {
    scr_bytes_release(b);
    return status;
  }
  bool registered = scr_napi_register_shared_finalizer(b->shared, finalize_cb, external_data,
                                                       finalize_hint);
  scr_bytes_release(b);
  if (!registered) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_typedarray(napi_env env, napi_value value,
                                                              bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)value;
  *result = d->kind == SCR_DYN_BYTES && !d->v.bytes->is_data_view;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_typedarray(napi_env env,
                                                                  napi_typedarray_type type,
                                                                  size_t length,
                                                                  napi_value arraybuffer,
                                                                  size_t byte_offset,
                                                                  napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (arraybuffer == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)arraybuffer;
  if (!scr_buffer_storage_is(d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytesElem elem;
  if (!scr_napi_typedarray_type_to_elem(type, &elem))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *owner = (ScrBytes *)d->v.handle.ptr;
  size_t width = scr_bytes_elem_size(elem);
  size_t avail = scr_napi_is_ab_detached_local(owner) ? 0 : (size_t)scr_bytes_byte_len(owner);
  if (byte_offset % width != 0 || byte_offset > avail || length > (avail - byte_offset) / width) {
    static const char msg[] = "Invalid typed array length";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return scr_napi_set_last_error(env, napi_pending_exception);
  }
  ScrBytes *view = scr_bytes_buffer_view(owner, elem, (double)byte_offset, true, (double)length);
  if (view == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  ScrDyn *out = scr_dyn_new_bytes(view);
  scr_bytes_release(view);
  return scr_napi_return_value(env, out, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_typedarray_info(
    napi_env env, napi_value typedarray, napi_typedarray_type *type, size_t *length, void **data,
    napi_value *arraybuffer, size_t *byte_offset) {
  if (env == NULL) return napi_invalid_arg;
  if (typedarray == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)typedarray;
  if (d->kind != SCR_DYN_BYTES || d->v.bytes->is_data_view)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = d->v.bytes;
  ScrBytes *owner = b->backing ? b->backing : b;
  bool detached = scr_napi_view_detached(b);
  if (type != NULL) *type = scr_napi_elem_to_typedarray_type(b->elem);
  if (length != NULL) *length = detached ? 0 : b->len;
  if (data != NULL) *data = detached ? NULL : b->data;
  if (byte_offset != NULL)
    *byte_offset = (!detached && b->backing != NULL && b->data != NULL && owner->data != NULL)
                       ? (size_t)(b->data - owner->data)
                       : 0;
  if (arraybuffer != NULL) {
    ScrDyn *ab = scr_array_buffer_from_bytes(b);
    napi_status status = scr_napi_return_value(env, ab, arraybuffer);
    if (status != napi_ok) return status;
  }
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_dataview(napi_env env, napi_value value,
                                                            bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)value;
  *result = d->kind == SCR_DYN_BYTES && d->v.bytes->is_data_view;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_dataview(napi_env env, size_t length,
                                                                napi_value arraybuffer,
                                                                size_t byte_offset,
                                                                napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (arraybuffer == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)arraybuffer;
  if (!scr_buffer_storage_is(d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *owner = (ScrBytes *)d->v.handle.ptr;
  size_t avail = scr_napi_is_ab_detached_local(owner) ? 0 : (size_t)scr_bytes_byte_len(owner);
  if (byte_offset > avail || length > avail - byte_offset) {
    static const char msg[] = "Invalid DataView length";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return scr_napi_set_last_error(env, napi_pending_exception);
  }
  ScrBytes *dv = scr_dataview_new(owner, (double)byte_offset, true, (double)length);
  if (dv == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  ScrDyn *out = scr_dyn_new_bytes(dv);
  scr_bytes_release(dv);
  return scr_napi_return_value(env, out, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_dataview_info(
    napi_env env, napi_value dataview, size_t *bytelength, void **data, napi_value *arraybuffer,
    size_t *byte_offset) {
  if (env == NULL) return napi_invalid_arg;
  if (dataview == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)dataview;
  if (d->kind != SCR_DYN_BYTES || !d->v.bytes->is_data_view)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = d->v.bytes;
  ScrBytes *owner = b->backing ? b->backing : b;
  bool detached = scr_napi_view_detached(b);
  if (bytelength != NULL) *bytelength = detached ? 0 : b->len;
  if (data != NULL) *data = detached ? NULL : b->data;
  if (byte_offset != NULL)
    *byte_offset = (!detached && b->backing != NULL && b->data != NULL && owner->data != NULL)
                       ? (size_t)(b->data - owner->data)
                       : 0;
  if (arraybuffer != NULL) {
    ScrDyn *ab = scr_array_buffer_from_bytes(b);
    napi_status status = scr_napi_return_value(env, ab, arraybuffer);
    if (status != napi_ok) return status;
  }
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_buffer(napi_env env, napi_value value,
                                                          bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  /* Node's napi_is_buffer delegates to node::Buffer::HasInstance, which answers
   * true for any ArrayBufferView (Buffer, TypedArray, or DataView). */
  const ScrDyn *d = (const ScrDyn *)value;
  *result = d->kind == SCR_DYN_BYTES;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_buffer(napi_env env, size_t length,
                                                              void **data, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)length);
  if (b == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  b->is_buffer = true;
  if (data != NULL) *data = b->data;
  ScrDyn *out = scr_dyn_new_bytes(b);
  scr_bytes_release(b);
  return scr_napi_return_value(env, out, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_external_buffer(
    napi_env env, size_t length, void *data, napi_finalize finalize_cb, void *finalize_hint,
    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_from_external(data, length);
  b->is_buffer = true;
  ScrDyn *out = scr_dyn_new_bytes(b);
  /* The finalizer is registered only once the value exists: a creation that
   * failed runs none, so the caller still owns `data`. */
  napi_status status = scr_napi_return_value(env, out, result);
  if (status != napi_ok) {
    scr_bytes_release(b);
    return status;
  }
  bool registered = scr_napi_register_bytes_finalizer(b, env, data, finalize_cb, NULL, finalize_hint);
  scr_bytes_release(b);
  if (!registered) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_buffer_copy(napi_env env, size_t length,
                                                                   const void *data,
                                                                   void **result_data,
                                                                   napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL || (length > 0 && data == NULL))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = scr_bytes_from_data((const uint8_t *)data, length);
  b->is_buffer = true;
  if (result_data != NULL) *result_data = b->data;
  ScrDyn *out = scr_dyn_new_bytes(b);
  scr_bytes_release(b);
  return scr_napi_return_value(env, out, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_buffer_info(napi_env env, napi_value value,
                                                                void **data, size_t *length) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)value;
  if (d->kind != SCR_DYN_BYTES) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *b = d->v.bytes;
  bool detached = scr_napi_view_detached(b);
  if (data != NULL) *data = detached ? NULL : b->data;
  if (length != NULL) *length = detached ? 0 : b->len * scr_bytes_elem_size(b->elem);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_buffer_from_arraybuffer(
    napi_env env, napi_value arraybuffer, size_t byte_offset, size_t byte_length,
    napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (arraybuffer == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *d = (const ScrDyn *)arraybuffer;
  if (!scr_buffer_storage_is(d)) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrBytes *owner = (ScrBytes *)d->v.handle.ptr;
  size_t avail = scr_napi_is_ab_detached_local(owner) ? 0 : (size_t)scr_bytes_byte_len(owner);
  if (byte_offset > avail || byte_length > avail - byte_offset) {
    static const char msg[] = "Invalid buffer range";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return scr_napi_set_last_error(env, napi_pending_exception);
  }
  ScrBytes *view =
      scr_bytes_buffer_view(owner, SCR_BYTES_U8, (double)byte_offset, true, (double)byte_length);
  if (view == NULL) return scr_napi_set_last_error(env, napi_pending_exception);
  view->is_buffer = true;
  ScrDyn *out = scr_dyn_new_bytes(view);
  scr_bytes_release(view);
  return scr_napi_return_value(env, out, result);
}

/* ── Async contexts, callback scopes, async work and TSFNs (PR 8) ─────── */

typedef struct napi_async_context__ {
  napi_env env;
  ScrDyn *resource;
  ScrDyn *resource_name;
  ScrAlsCtx *als;
} ScrNapiAsyncContext;

typedef struct ScrNapiTsfnItem {
  void *data;
  struct ScrNapiTsfnItem *next;
} ScrNapiTsfnItem;

struct napi_async_work__;
struct napi_threadsafe_function__;

typedef struct ScrNapiLoopState {
#if defined(_WIN32)
  CRITICAL_SECTION mu;
  CONDITION_VARIABLE jobs_cv;
#else
  pthread_mutex_t mu;
  pthread_cond_t jobs_cv;
  int wake_fd[2];
#endif
  /* Job lifetime is separate from loop liveness. `jobs` counts the threads
   * inside a queued job, and teardown waits for it to reach zero before the
   * state is freed, so a detached job cannot lock or write what teardown
   * released. */
  size_t jobs;
  bool stopped;
  /* One reference for the thread that owns the state, plus one for every
   * call using it right now (a threadsafe-function wake). The registry is
   * searched under scr_napi_loops_mu, so a call that arrives after teardown
   * began gets no reference and touches nothing. */
  size_t refs;
  bool retired;
  struct ScrNapiLoopState *next_loop;
  size_t active_work;
  size_t reffed_tsfns;
  size_t pending_tsfn_items;
  /* Functions a producer left ready to finalize and the dispatcher has not
   * freed yet. The dispatcher must not clear its wake while one is waiting:
   * finalizing it is work it owes, and no producer will wake it again. */
  size_t finalizable_tsfns;
  struct napi_async_work__ *ready_work_head;
  struct napi_async_work__ *ready_work_tail;
  struct napi_threadsafe_function__ *tsfns;
} ScrNapiLoopState;

typedef struct napi_async_work__ {
  napi_env env;
  ScrNapiLoopState *loop;
  napi_async_execute_callback execute;
  napi_async_complete_callback complete;
  void *data;
  int state; /* 0 = idle, 1 = queued, 2 = running, 3 = done, 4 = cancelled */
  struct napi_async_work__ *next_ready;
} ScrNapiAsyncWork;

typedef struct napi_threadsafe_function__ {
  napi_env env;
  ScrNapiLoopState *loop;
  ScrDyn *js_func; /* retained on JS thread, NULL if omitted */
  void *context;
  void *finalize_data;
  napi_finalize finalize_cb;
  napi_threadsafe_function_call_js call_js_cb;
  size_t max_queue_size;
  size_t queue_len;
  size_t thread_count;
  /* Calls inside napi_call_threadsafe_function right now. The function is
   * freed only when this is zero and every acquired producer has released. */
  size_t in_flight;
  /* Producers that a call answered with napi_closing: each one stops calling,
   * so it counts as released for finalization even if it never calls
   * napi_release_threadsafe_function. */

  bool reffed;
  bool closing;
  bool aborted;
  /* Counted in the loop's finalizable_tsfns: set once, under this lock. */
  bool counted;
  ScrNapiTsfnItem *q_head;
  ScrNapiTsfnItem *q_tail;
#if defined(_WIN32)
  CRITICAL_SECTION mu;
  CONDITION_VARIABLE cv;
#else
  pthread_mutex_t mu;
  pthread_cond_t cv;
#endif
  struct napi_threadsafe_function__ *next;
  struct napi_threadsafe_function__ *prev;
} ScrNapiTsfn;

static SCR_TL ScrNapiLoopState *scr_napi_loop;

/* Every live loop state, so a call from another thread can take a reference
 * without first dereferencing a pointer its owner may be freeing. */
#if defined(_WIN32)
static SRWLOCK scr_napi_loops_mu = SRWLOCK_INIT;
#else
static pthread_mutex_t scr_napi_loops_mu = PTHREAD_MUTEX_INITIALIZER;
#endif
static ScrNapiLoopState *scr_napi_loops_head = NULL;

static void scr_napi_loop_lock(ScrNapiLoopState *st) {
#if defined(_WIN32)
  EnterCriticalSection(&st->mu);
#else
  (void)pthread_mutex_lock(&st->mu);
#endif
}

static void scr_napi_loop_unlock(ScrNapiLoopState *st) {
#if defined(_WIN32)
  LeaveCriticalSection(&st->mu);
#else
  (void)pthread_mutex_unlock(&st->mu);
#endif
}

static void scr_napi_loops_lock(void) {
#if defined(_WIN32)
  AcquireSRWLockExclusive(&scr_napi_loops_mu);
#else
  (void)pthread_mutex_lock(&scr_napi_loops_mu);
#endif
}

static void scr_napi_loops_unlock(void) {
#if defined(_WIN32)
  ReleaseSRWLockExclusive(&scr_napi_loops_mu);
#else
  (void)pthread_mutex_unlock(&scr_napi_loops_mu);
#endif
}

/** Takes a reference on `st` for a call that is about to use it. False when
 * teardown already retired the state: the call then touches nothing. */
static bool scr_napi_loop_retain(ScrNapiLoopState *st) {
  if (st == NULL) return false;
  scr_napi_loops_lock();
  bool live = false;
  for (ScrNapiLoopState *it = scr_napi_loops_head; it != NULL; it = it->next_loop) {
    if (it != st) continue;
    if (!st->retired) {
      st->refs++;
      live = true;
    }
    break;
  }
  scr_napi_loops_unlock();
  return live;
}

/** Drops one reference. The owner's final reference frees the state; one that
 * arrives later frees it instead, so the object outlives every call. */
static void scr_napi_loop_unref(ScrNapiLoopState *st) {
  if (st == NULL) return;
  bool last = false;
  scr_napi_loops_lock();
  if (st->refs > 0 && --st->refs == 0) {
    ScrNapiLoopState **link = &scr_napi_loops_head;
    while (*link != NULL && *link != st) link = &(*link)->next_loop;
    if (*link == st) *link = st->next_loop;
    last = true;
  }
  scr_napi_loops_unlock();
  if (!last) return;
#if defined(_WIN32)
  DeleteCriticalSection(&st->mu);
#else
  (void)pthread_cond_destroy(&st->jobs_cv);
  if (st->wake_fd[0] >= 0) close(st->wake_fd[0]);
  if (st->wake_fd[1] >= 0) close(st->wake_fd[1]);
  (void)pthread_mutex_destroy(&st->mu);
#endif
  free(st);
}

static void scr_napi_loop_wake(ScrNapiLoopState *st) {
#if !defined(_WIN32)
  if (st->wake_fd[1] >= 0) {
    char b = 1;
    (void)write(st->wake_fd[1], &b, 1);
  }
#else
  (void)st;
#endif
}

static void scr_napi_loop_drain_wake(ScrNapiLoopState *st) {
#if !defined(_WIN32)
  if (st->wake_fd[0] >= 0) {
    char buf[64];
    while (read(st->wake_fd[0], buf, sizeof buf) > 0) {}
  }
#else
  (void)st;
#endif
}

static bool scr_napi_loop_pending(void) {
  ScrNapiLoopState *st = scr_napi_loop;
  if (st == NULL) return false;
  scr_napi_loop_lock(st);
  bool alive = st->active_work > 0 || st->reffed_tsfns > 0 || st->ready_work_head != NULL ||
               st->pending_tsfn_items > 0;
  scr_napi_loop_unlock(st);
  return alive;
}

static int scr_napi_loop_pollfd(void) {
  ScrNapiLoopState *st = scr_napi_loop;
#if !defined(_WIN32)
  if (st != NULL) return st->wake_fd[0];
#else
  (void)st;
#endif
  return -1;
}

/** Whether the dispatcher has to free this function now. The caller holds the
 * function's lock. Declared here because the dispatcher above asks it. */
static bool scr_napi_tsfn_finished_locked(const ScrNapiTsfn *func);

static void scr_napi_tsfn_unlink(ScrNapiLoopState *st, ScrNapiTsfn *t) {
  if (t->prev) t->prev->next = t->next;
  else if (st->tsfns == t) st->tsfns = t->next;
  if (t->next) t->next->prev = t->prev;
  t->prev = t->next = NULL;
}

/** Hands every queued item that will never be delivered to the addon's
 * call_js_cb with a NULL env, Node's shutdown contract: that is how an addon
 * frees the per-call data. The items are detached first, so a callback that
 * makes progress on other state cannot race the queue. */
static void scr_napi_tsfn_finish_items(ScrNapiTsfn *t) {
  ScrNapiTsfnItem *it = t->q_head;
  t->q_head = NULL;
  t->q_tail = NULL;
  t->queue_len = 0;
  while (it != NULL) {
    ScrNapiTsfnItem *next = it->next;
    void *data = it->data;
    napi_threadsafe_function_call_js call_js = t->call_js_cb;
    free(it);
    if (call_js != NULL) call_js(NULL, NULL, t->context, data);
    it = next;
  }
}

static void scr_napi_tsfn_destroy_js(ScrNapiLoopState *st, ScrNapiTsfn *t) {
  scr_napi_loop_lock(st);
  scr_napi_tsfn_unlink(st, t);
  if (t->reffed && st->reffed_tsfns > 0) st->reffed_tsfns--;
  if (t->counted && st->finalizable_tsfns > 0) st->finalizable_tsfns--;
  scr_napi_loop_unlock(st);
  scr_napi_tsfn_finish_items(t);
  if (t->finalize_cb != NULL) {
    napi_handle_scope scope = NULL;
    bool opened = t->env != NULL && napi_open_handle_scope(t->env, &scope) == napi_ok;
    t->finalize_cb(t->env, t->finalize_data, t->context);
    if (opened) napi_close_handle_scope(t->env, scope);
  }
  if (t->js_func != NULL) scr_dyn_release(t->js_func);
  /* Nothing of the addon's reaches the function now: teardown waited for its
   * producers, and every other caller frees only a function whose thread
   * count, calls and queue are empty under this lock. */
#if defined(_WIN32)
  EnterCriticalSection(&t->mu);
  LeaveCriticalSection(&t->mu);
  DeleteCriticalSection(&t->mu);
#else
  (void)pthread_mutex_lock(&t->mu);
  (void)pthread_mutex_unlock(&t->mu);
  (void)pthread_cond_destroy(&t->cv);
  (void)pthread_mutex_destroy(&t->mu);
#endif
  free(t);
}

/* Delivers one queued notification. The wake pipe is drained only when there
 * is nothing left to deliver: one byte stands for everything a producer
 * queued, so clearing it before the batch is empty would leave the rest
 * waiting for a wakeup nothing sends — a producer that would write again is
 * blocked on the full queue. While items remain the byte stays, the next poll
 * is readable, and the loop comes straight back here. */
static bool scr_napi_loop_dispatch(void) {
  ScrNapiLoopState *st = scr_napi_loop;
  if (st == NULL) return false;
  /* 1. Deliver one completed async work item. */
  scr_napi_loop_lock(st);
  ScrNapiAsyncWork *work = st->ready_work_head;
  if (work != NULL) {
    st->ready_work_head = work->next_ready;
    if (st->ready_work_head == NULL) st->ready_work_tail = NULL;
    work->next_ready = NULL;
    if (st->active_work > 0) st->active_work--;
    int wstate = work->state;
    work->state = 0;
    scr_napi_loop_unlock(st);
    napi_status wst = wstate == 4 ? napi_cancelled : napi_ok;
    napi_env wenv = work->env;
    napi_async_complete_callback wcomp = work->complete;
    void *wdata = work->data;
    if (wcomp != NULL) {
      napi_handle_scope scope = NULL;
      bool opened = wenv != NULL && napi_open_handle_scope(wenv, &scope) == napi_ok;
      wcomp(wenv, wst, wdata);
      if (opened) napi_close_handle_scope(wenv, scope);
      (void)scr_loop_drain_checkpoint();
    }
    return true;
  }
  /* 2. Deliver one queued threadsafe-function item or finalize a closed TSFN. */
  ScrNapiTsfn *t = st->tsfns;
  while (t != NULL) {
    ScrNapiTsfn *next = t->next;
    scr_napi_loop_unlock(st);
#if defined(_WIN32)
    EnterCriticalSection(&t->mu);
#else
    (void)pthread_mutex_lock(&t->mu);
#endif
    if (!t->aborted && t->q_head != NULL) {
      ScrNapiTsfnItem *it = t->q_head;
      t->q_head = it->next;
      if (t->q_head == NULL) t->q_tail = NULL;
      t->queue_len--;
      void *item_data = it->data;
      free(it);
#if defined(_WIN32)
      WakeConditionVariable(&t->cv);
      LeaveCriticalSection(&t->mu);
#else
      (void)pthread_cond_signal(&t->cv);
      (void)pthread_mutex_unlock(&t->mu);
#endif
      scr_napi_loop_lock(st);
      if (st->pending_tsfn_items > 0) st->pending_tsfn_items--;
      scr_napi_loop_unlock(st);
      napi_env tenv = t->env;
      napi_handle_scope scope = NULL;
      bool opened = tenv != NULL && napi_open_handle_scope(tenv, &scope) == napi_ok;
      napi_value fn_val =
          t->js_func != NULL ? scr_napi_take(tenv, scr_dyn_retain(t->js_func)) : NULL;
      bool handle_ok = t->js_func == NULL || fn_val != NULL;
      if (handle_ok && t->call_js_cb != NULL) {
        t->call_js_cb(tenv, fn_val, t->context, item_data);
      } else if (handle_ok && fn_val != NULL) {
        napi_value global = NULL;
        if (napi_get_global(tenv, &global) == napi_ok) {
          (void)napi_call_function(tenv, global, fn_val, 0, NULL, NULL);
        }
      }
      if (opened) napi_close_handle_scope(tenv, scope);
      (void)scr_loop_drain_checkpoint();
      return true;
    }
    /* An aborted function delivers nothing more to JS, but every item it
     * still holds goes to call_js_cb with a NULL env, which is how the addon
     * frees the per-call data. The abort drains the queue here, so the closed
     * test below must read the queue after it: a function that was closed and
     * aborted with items still queued is finished once they are dropped, and
     * nothing would schedule another wakeup to notice it later. */
    ScrNapiTsfnItem *dropped = NULL;
    if (t->aborted) {
      dropped = t->q_head;
      t->q_head = NULL;
      t->q_tail = NULL;
      t->queue_len = 0;
    }
    bool done = scr_napi_tsfn_finished_locked(t);
    size_t dropped_count = 0;
    for (ScrNapiTsfnItem *it = dropped; it != NULL; it = it->next) dropped_count++;
    napi_threadsafe_function_call_js dropped_cb = t->call_js_cb;
    void *dropped_context = t->context;
#if defined(_WIN32)
    LeaveCriticalSection(&t->mu);
#else
    (void)pthread_mutex_unlock(&t->mu);
#endif
    if (dropped_count > 0) {
      scr_napi_loop_lock(st);
      st->pending_tsfn_items =
          st->pending_tsfn_items > dropped_count ? st->pending_tsfn_items - dropped_count : 0;
      scr_napi_loop_unlock(st);
      /* Each undelivered item reaches the addon with a NULL env, so it can
       * free the per-call data. */
      while (dropped != NULL) {
        ScrNapiTsfnItem *it = dropped;
        dropped = it->next;
        void *data = it->data;
        free(it);
        if (dropped_cb != NULL) dropped_cb(NULL, NULL, dropped_context, data);
      }
    }
    if (done) {
      scr_napi_tsfn_destroy_js(st, t);
      return true;
    }
    scr_napi_loop_lock(st);
    t = next;
  }
  /* Clear the wake only while holding the loop lock, and only when nothing is
   * left for this dispatcher: ready work, queued items, or a function a
   * producer left ready to finalize. Producers raise those under this same
   * lock before writing their wake byte, so a post that lands before this
   * check is seen here and one that lands after leaves its byte in the pipe.
   * Draining outside the lock lost the byte of a producer that posted between
   * the scan and the drain. The loop lock is held here, either from the scan's
   * last iteration or from the ready-work check at the top. */
  bool more = st->ready_work_head != NULL || st->pending_tsfn_items > 0 ||
              st->finalizable_tsfns > 0;
  if (!more) scr_napi_loop_drain_wake(st);
  scr_napi_loop_unlock(st);
  return false;
}

/** Closes every threadsafe function of the loop, so a producer blocked on a
 * full queue wakes with napi_closing instead of waiting for a dispatcher that
 * is no longer running. Without this the job wait below never ends: the
 * blocked producer is one of the jobs it waits for. The list is read once
 * because only this thread destroys functions during a stop. */
static void scr_napi_loop_close_tsfns(ScrNapiLoopState *st) {
  scr_napi_loop_lock(st);
  ScrNapiTsfn *list = st->tsfns;
  scr_napi_loop_unlock(st);
  for (ScrNapiTsfn *t = list; t != NULL; t = t->next) {
#if defined(_WIN32)
    EnterCriticalSection(&t->mu);
#else
    (void)pthread_mutex_lock(&t->mu);
#endif
    t->closing = true;
    t->aborted = true;
#if defined(_WIN32)
    WakeAllConditionVariable(&t->cv);
    LeaveCriticalSection(&t->mu);
#else
    (void)pthread_cond_broadcast(&t->cv);
    (void)pthread_mutex_unlock(&t->mu);
#endif
  }
}

static void scr_napi_loop_stop_state(ScrNapiLoopState *st) {
  if (st == NULL) return;
  scr_napi_loop_lock(st);
  st->stopped = true;
  scr_napi_loop_unlock(st);
  scr_napi_loop_close_tsfns(st);
  scr_napi_loop_lock(st);
  /* No new job starts after this point, and the jobs already running finish
   * before the state goes away: their threads lock it and publish a
   * completion. */
  while (st->jobs > 0) {
#if defined(_WIN32)
    SleepConditionVariableCS(&st->jobs_cv, &st->mu, INFINITE);
#else
    (void)pthread_cond_wait(&st->jobs_cv, &st->mu);
#endif
  }
  scr_napi_loop_unlock(st);
}

/** Frees the threadsafe functions a stopped loop still holds so the RC audit
 * sees zero leaks. This runs after the exit listeners and the environments'
 * cleanup hooks: an addon releases its function from one of those hooks, and
 * a function freed at loop stop would already be gone when it does. */
/** Waits until nothing outside the loop can still reach the function: no call
 * inside it and no thread reference left. A blocked producer was woken by the
 * closing mark, and a producer's release is what drops the last reference;
 * Node's teardown waits the same way, so an addon that never releases holds
 * the exit rather than being freed under its own thread. */
static void scr_napi_tsfn_wait_producers(ScrNapiTsfn *t) {
#if defined(_WIN32)
  EnterCriticalSection(&t->mu);
  while (t->in_flight > 0 || t->thread_count > 0)
    SleepConditionVariableCS(&t->cv, &t->mu, INFINITE);
  LeaveCriticalSection(&t->mu);
#else
  (void)pthread_mutex_lock(&t->mu);
  while (t->in_flight > 0 || t->thread_count > 0) (void)pthread_cond_wait(&t->cv, &t->mu);
  (void)pthread_mutex_unlock(&t->mu);
#endif
}

static void scr_napi_loop_free_tsfns(ScrNapiLoopState *st) {
  for (;;) {
    scr_napi_loop_lock(st);
    ScrNapiTsfn *t = st->tsfns;
    scr_napi_loop_unlock(st);
    if (t == NULL) break;
    scr_napi_tsfn_wait_producers(t);
    scr_napi_tsfn_destroy_js(st, t);
  }
}

static void scr_napi_loop_stop(void) { scr_napi_loop_stop_state(scr_napi_loop); }

static ScrNapiLoopState *scr_napi_loop_ensure(void) {
  if (scr_napi_loop != NULL) return scr_napi_loop;
  ScrNapiLoopState *st = (ScrNapiLoopState *)calloc(1, sizeof *st);
  if (st == NULL) return NULL;
#if defined(_WIN32)
  InitializeCriticalSection(&st->mu);
  InitializeConditionVariable(&st->jobs_cv);
#else
  (void)pthread_mutex_init(&st->mu, NULL);
  (void)pthread_cond_init(&st->jobs_cv, NULL);
  st->wake_fd[0] = st->wake_fd[1] = -1;
  if (pipe(st->wake_fd) == 0) {
    (void)fcntl(st->wake_fd[0], F_SETFL, O_NONBLOCK);
    (void)fcntl(st->wake_fd[1], F_SETFL, O_NONBLOCK);
    (void)fcntl(st->wake_fd[0], F_SETFD, FD_CLOEXEC);
    (void)fcntl(st->wake_fd[1], F_SETFD, FD_CLOEXEC);
  }
#endif
  st->refs = 1;
  scr_napi_loops_lock();
  st->next_loop = scr_napi_loops_head;
  scr_napi_loops_head = st;
  scr_napi_loops_unlock();
  scr_napi_loop = st;
  scr_loop_set_napi(scr_napi_loop_pending, scr_napi_loop_dispatch, scr_napi_loop_pollfd,
                    scr_napi_loop_stop);
  return st;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_async_init(napi_env env, napi_value async_resource,
                                                           napi_value async_resource_name,
                                                           napi_async_context *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (async_resource_name == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiAsyncContext *ctx = (ScrNapiAsyncContext *)calloc(1, sizeof *ctx);
  if (ctx == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ctx->env = env;
  ctx->resource =
      async_resource != NULL ? scr_dyn_retain((ScrDyn *)async_resource) : scr_dyn_new_obj();
  ctx->resource_name = scr_dyn_retain((ScrDyn *)async_resource_name);
  ctx->als = scr_als_capture();
  *result = ctx;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_async_destroy(napi_env env,
                                                              napi_async_context async_context) {
  if (env == NULL) return napi_invalid_arg;
  if (async_context == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiAsyncContext *ctx = (ScrNapiAsyncContext *)async_context;
  scr_als_ctx_release(ctx->als);
  scr_dyn_release(ctx->resource);
  scr_dyn_release(ctx->resource_name);
  free(ctx);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_open_callback_scope(napi_env env,
                                                                    napi_value resource_object,
                                                                    napi_async_context context,
                                                                    napi_callback_scope *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (resource_object == NULL || context == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiCallbackScope *scope = (ScrNapiCallbackScope *)calloc(1, sizeof *scope);
  if (scope == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  scope->env = env;
  scope->prev = env->callback_scope_top;
  scope->prev_als = scr_als_dispatch_enter(((ScrNapiAsyncContext *)context)->als);
  env->callback_scope_top = scope;
  *result = scope;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_close_callback_scope(napi_env env,
                                                                     napi_callback_scope scope) {
  if (env == NULL) return napi_invalid_arg;
  if (scope == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (env->callback_scope_top != scope)
    return scr_napi_set_last_error(env, napi_callback_scope_mismatch);
  env->callback_scope_top = scope->prev;
  ScrAlsCtx *prev_als = scope->prev_als;
  free(scope);
  if (env->callback_scope_top == NULL && !scr_exc_pending()) (void)scr_loop_drain_checkpoint();
  scr_als_dispatch_leave(prev_als);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_make_callback(
    napi_env env, napi_async_context async_context, napi_value recv, napi_value func, size_t argc,
    const napi_value *argv, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  ScrAlsCtx *prev_als = NULL;
  bool has_ctx = async_context != NULL;
  if (has_ctx) prev_als = scr_als_dispatch_enter(((ScrNapiAsyncContext *)async_context)->als);
  napi_status st = napi_call_function(env, recv, func, argc, argv, result);
  if (st == napi_ok && env->callback_scope_top == NULL && !scr_exc_pending()) {
    (void)scr_loop_drain_checkpoint();
  }
  if (has_ctx) scr_als_dispatch_leave(prev_als);
  return st;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_async_work(
    napi_env env, napi_value async_resource, napi_value async_resource_name,
    napi_async_execute_callback execute, napi_async_complete_callback complete, void *data,
    napi_async_work *result) {
  (void)async_resource;
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (async_resource_name == NULL || execute == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiLoopState *st = scr_napi_loop_ensure();
  if (st == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrNapiAsyncWork *work = (ScrNapiAsyncWork *)calloc(1, sizeof *work);
  if (work == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  work->env = env;
  work->loop = st;
  work->execute = execute;
  work->complete = complete;
  work->data = data;
  *result = work;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_delete_async_work(napi_env env,
                                                                  napi_async_work work) {
  if (env == NULL) return napi_invalid_arg;
  if (work == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  free(work);
  return scr_napi_clear_last_error(env);
}

#if defined(_WIN32)
static unsigned __stdcall scr_napi_async_work_thread(void *arg) {
#else
static void *scr_napi_async_work_thread(void *arg) {
#endif
  ScrNapiAsyncWork *work = (ScrNapiAsyncWork *)arg;
  ScrNapiLoopState *st = work->loop;
  scr_napi_loop_lock(st);
  bool run = work->state == 1;
  if (run) work->state = 2;
  scr_napi_loop_unlock(st);
  if (run && work->execute != NULL) work->execute(work->env, work->data);
  scr_napi_loop_lock(st);
  if (work->state == 2) work->state = 3;
  /* A stopped loop has already handed its ready queue to nobody: the
   * completion is dropped rather than published into a state the owner is
   * about to release. */
  if (!st->stopped) {
    work->next_ready = NULL;
    if (st->ready_work_tail != NULL) st->ready_work_tail->next_ready = work;
    else st->ready_work_head = work;
    st->ready_work_tail = work;
    scr_napi_loop_wake(st);
  }
  if (st->jobs > 0) st->jobs--;
  if (st->jobs == 0) {
#if defined(_WIN32)
    WakeAllConditionVariable(&st->jobs_cv);
#else
    (void)pthread_cond_broadcast(&st->jobs_cv);
#endif
  }
  scr_napi_loop_unlock(st);
#if defined(_WIN32)
  return 0;
#else
  return NULL;
#endif
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_queue_async_work(napi_env env,
                                                                 napi_async_work work) {
  if (env == NULL) return napi_invalid_arg;
  if (work == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiLoopState *st = work->loop;
  scr_napi_loop_lock(st);
  if (st->stopped) {
    scr_napi_loop_unlock(st);
    return scr_napi_set_last_error(env, napi_closing);
  }
  work->state = 1;
  st->active_work++;
  st->jobs++;
  scr_napi_loop_unlock(st);
#if defined(_WIN32)
  uintptr_t h = _beginthreadex(NULL, 0, scr_napi_async_work_thread, work, 0, NULL);
  if (h == 0) {
    scr_napi_loop_lock(st);
    work->state = 0;
    if (st->active_work > 0) st->active_work--;
    if (st->jobs > 0) st->jobs--;
    if (st->jobs == 0) WakeAllConditionVariable(&st->jobs_cv);
    scr_napi_loop_unlock(st);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  CloseHandle((HANDLE)h);
#else
  pthread_t tid;
  pthread_attr_t attr;
  (void)pthread_attr_init(&attr);
  (void)pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  int rc = pthread_create(&tid, &attr, scr_napi_async_work_thread, work);
  (void)pthread_attr_destroy(&attr);
  if (rc != 0) {
    scr_napi_loop_lock(st);
    work->state = 0;
    if (st->active_work > 0) st->active_work--;
    if (st->jobs > 0) st->jobs--;
    if (st->jobs == 0) (void)pthread_cond_broadcast(&st->jobs_cv);
    scr_napi_loop_unlock(st);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
#endif
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_cancel_async_work(napi_env env,
                                                                  napi_async_work work) {
  if (env == NULL) return napi_invalid_arg;
  if (work == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiLoopState *st = work->loop;
  scr_napi_loop_lock(st);
  bool cancelled = false;
  if (work->state == 1) {
    work->state = 4;
    cancelled = true;
  }
  scr_napi_loop_unlock(st);
  if (!cancelled) return scr_napi_set_last_error(env, napi_generic_failure);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_threadsafe_function(
    napi_env env, napi_value func, napi_value async_resource, napi_value async_resource_name,
    size_t max_queue_size, size_t initial_thread_count, void *thread_finalize_data,
    napi_finalize thread_finalize_cb, void *context, napi_threadsafe_function_call_js call_js_cb,
    napi_threadsafe_function *result) {
  (void)async_resource;
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (async_resource_name == NULL || initial_thread_count == 0 || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  if (func == NULL && call_js_cb == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  if (func != NULL && ((const ScrDyn *)func)->kind != SCR_DYN_FUNC)
    return scr_napi_set_last_error(env, napi_function_expected);
  ScrNapiLoopState *st = scr_napi_loop_ensure();
  if (st == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrNapiTsfn *t = (ScrNapiTsfn *)calloc(1, sizeof *t);
  if (t == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  t->env = env;
  t->loop = st;
  t->js_func = func != NULL ? scr_dyn_retain((ScrDyn *)func) : NULL;
  t->context = context;
  t->finalize_data = thread_finalize_data;
  t->finalize_cb = thread_finalize_cb;
  t->call_js_cb = call_js_cb;
  t->max_queue_size = max_queue_size;
  t->thread_count = initial_thread_count;
  t->reffed = true;
#if defined(_WIN32)
  InitializeCriticalSection(&t->mu);
  InitializeConditionVariable(&t->cv);
#else
  (void)pthread_mutex_init(&t->mu, NULL);
  (void)pthread_cond_init(&t->cv, NULL);
#endif
  scr_napi_loop_lock(st);
  t->next = st->tsfns;
  if (st->tsfns != NULL) st->tsfns->prev = t;
  st->tsfns = t;
  st->reffed_tsfns++;
  scr_napi_loop_unlock(st);
  *result = t;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL
napi_get_threadsafe_function_context(napi_threadsafe_function func, void **result) {
  if (func == NULL || result == NULL) return napi_invalid_arg;
  *result = func->context;
  return napi_ok;
}

/* Drops one in-flight call and answers whether the loop must look at the
 * function now: nothing holds it any more, so the dispatcher may free it.
 * The caller holds the function's lock and takes the loop reference before
 * it unlocks. */
/** Whether the dispatcher has to free this function now. The caller holds the
 * function's lock. */
/** A function is finished when nothing of the addon's can still reach it: no
 * queued item, no call inside it, and no thread reference. The references are
 * what a producer holds between acquire and release, so a call answered
 * napi_closing does not drop one: the release that follows is what frees the
 * function, as in Node. */
static bool scr_napi_tsfn_finished_locked(const ScrNapiTsfn *func) {
  return func->closing && func->queue_len == 0 && func->in_flight == 0 && func->thread_count == 0;
}

static bool scr_napi_tsfn_call_done(ScrNapiTsfn *func) {
  if (func->in_flight > 0) func->in_flight--;
  return func->closing && func->in_flight == 0 && func->thread_count == 0;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_call_threadsafe_function(
    napi_threadsafe_function func, void *data, napi_threadsafe_function_call_mode is_blocking) {
  if (func == NULL) return napi_invalid_arg;
#if defined(_WIN32)
  EnterCriticalSection(&func->mu);
#else
  (void)pthread_mutex_lock(&func->mu);
#endif
  func->in_flight++;
  napi_status status = napi_ok;
  while (!func->closing && !func->aborted && func->max_queue_size > 0 &&
         func->queue_len >= func->max_queue_size) {
    if (is_blocking == napi_tsfn_nonblocking) {
      status = napi_queue_full;
      break;
    }
#if defined(_WIN32)
    SleepConditionVariableCS(&func->cv, &func->mu, INFINITE);
#else
    (void)pthread_cond_wait(&func->cv, &func->mu);
#endif
  }
  if (status == napi_ok && (func->closing || func->aborted)) {
    status = napi_closing;
    /* The contract tells a producer answered napi_closing to stop using the
     * function, and a conforming addon does not call release afterwards: its
     * reference is spent with that answer. Counting it here is what keeps
     * teardown from waiting for a release that never comes, while a producer
     * that is still holding its reference (and has not been told) keeps the
     * wait alive. */
    if (func->thread_count > 0) func->thread_count--;
  }
  ScrNapiTsfnItem *it = NULL;
  if (status == napi_ok) {
    it = (ScrNapiTsfnItem *)malloc(sizeof *it);
    if (it == NULL) status = napi_generic_failure;
  }
  bool queued = false;
  if (it != NULL) {
    it->data = data;
    it->next = NULL;
    if (func->q_tail != NULL) func->q_tail->next = it;
    else func->q_head = it;
    func->q_tail = it;
    func->queue_len++;
    queued = true;
  }
  /* Both the wake and the loop reference happen while the function is still
   * locked: the dispatcher frees it the moment it sees nothing holding it.
   * The pending count is raised before the unlock too, so a dispatcher that
   * consumes the item first can never leave the count permanently positive
   * (the loop would then never reach idle). */
  bool finished = scr_napi_tsfn_call_done(func);
  bool count_finished = finished && !func->counted;
  if (count_finished) func->counted = true;
  /* Teardown waits for the producers under this lock: a call that ends is the
   * event its wait needs. */
  if (func->closing) {
#if defined(_WIN32)
    WakeAllConditionVariable(&func->cv);
#else
    (void)pthread_cond_broadcast(&func->cv);
#endif
  }
  ScrNapiLoopState *st =
      (queued || finished) && scr_napi_loop_retain(func->loop) ? func->loop : NULL;
  if (st != NULL) {
    scr_napi_loop_lock(st);
    if (queued) st->pending_tsfn_items++;
    if (count_finished) st->finalizable_tsfns++;
    scr_napi_loop_wake(st);
    scr_napi_loop_unlock(st);
  }
#if defined(_WIN32)
  LeaveCriticalSection(&func->mu);
#else
  (void)pthread_mutex_unlock(&func->mu);
#endif
  if (st != NULL) scr_napi_loop_unref(st);
  return status;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL
napi_acquire_threadsafe_function(napi_threadsafe_function func) {
  if (func == NULL) return napi_invalid_arg;
#if defined(_WIN32)
  EnterCriticalSection(&func->mu);
#else
  (void)pthread_mutex_lock(&func->mu);
#endif
  napi_status st = napi_ok;
  if (func->closing || func->aborted || func->thread_count == 0) {
    st = napi_closing;
  } else {
    func->thread_count++;
  }
#if defined(_WIN32)
  LeaveCriticalSection(&func->mu);
#else
  (void)pthread_mutex_unlock(&func->mu);
#endif
  return st;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_release_threadsafe_function(
    napi_threadsafe_function func, napi_threadsafe_function_release_mode mode) {
  if (func == NULL) return napi_invalid_arg;
#if defined(_WIN32)
  EnterCriticalSection(&func->mu);
#else
  (void)pthread_mutex_lock(&func->mu);
#endif
  if (func->thread_count == 0) {
#if defined(_WIN32)
    LeaveCriticalSection(&func->mu);
#else
    (void)pthread_mutex_unlock(&func->mu);
#endif
    return napi_closing;
  }
  func->thread_count--;
  if (mode == napi_tsfn_abort) {
    func->aborted = true;
    func->closing = true;
  }
  /* A function an abort closed stays allocated until every producer that
   * acquired it releases: only then does the dispatcher free it. */
  if (func->thread_count == 0) func->closing = true;
  /* Publish it as the dispatcher's work while the function is still locked,
   * before the wake that tells the dispatcher to look: a dispatcher that sees
   * this wake byte sees the count, so it cannot clear the wake and leave the
   * finalize for an unrelated event. */
  bool finished = scr_napi_tsfn_finished_locked(func);
  bool count_finished = finished && !func->counted;
  if (count_finished) func->counted = true;
  bool wake = func->closing;
  ScrNapiLoopState *st = NULL;
  /* Taken while the function is still locked: the dispatcher frees it the
   * moment it sees the function closing. */
  if (wake && scr_napi_loop_retain(func->loop)) st = func->loop;
  if (st != NULL && count_finished) {
    scr_napi_loop_lock(st);
    st->finalizable_tsfns++;
    scr_napi_loop_unlock(st);
  }
#if defined(_WIN32)
  if (wake) WakeAllConditionVariable(&func->cv);
  LeaveCriticalSection(&func->mu);
#else
  if (wake) (void)pthread_cond_broadcast(&func->cv);
  (void)pthread_mutex_unlock(&func->mu);
#endif
  /* Nothing reads `func` after the unlock: the JS dispatcher may free it as
   * soon as it sees the function closing, and the wake belongs to the loop
   * state, which the reference above keeps alive until the wake is done. */
  if (st != NULL) {
    scr_napi_loop_lock(st);
    scr_napi_loop_wake(st);
    scr_napi_loop_unlock(st);
    scr_napi_loop_unref(st);
  }
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL
napi_ref_threadsafe_function(napi_env env, napi_threadsafe_function func) {
  if (env == NULL) return napi_invalid_arg;
  if (func == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiLoopState *st = func->loop;
  scr_napi_loop_lock(st);
  if (!func->reffed) {
    func->reffed = true;
    st->reffed_tsfns++;
  }
  scr_napi_loop_unlock(st);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL
napi_unref_threadsafe_function(napi_env env, napi_threadsafe_function func) {
  if (env == NULL) return napi_invalid_arg;
  if (func == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiLoopState *st = func->loop;
  scr_napi_loop_lock(st);
  if (func->reffed) {
    func->reffed = false;
    if (st->reffed_tsfns > 0) st->reffed_tsfns--;
  }
  scr_napi_loop_unlock(st);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_uv_event_loop(napi_env env,
                                                                  struct uv_loop_s **loop) {
  if (env == NULL) return napi_invalid_arg;
  if (loop == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  /* scriptc uses its own event loop rather than libuv. */
  *loop = NULL;
  return scr_napi_set_last_error(env, napi_generic_failure);
}

/* ── Classes, constructors, prototypes, promises and env lifecycle (PR 7) ── */

typedef struct napi_deferred__ {
  ScrPromise *promise;
  struct napi_deferred__ *next;
  struct napi_deferred__ *prev;
} ScrNapiDeferred;

static SCR_TL ScrNapiDeferred *scr_napi_deferreds;
static SCR_TL int64_t scr_napi_external_memory;

static void scr_napi_unlink_deferred(ScrNapiDeferred *d) {
  if (d->prev) d->prev->next = d->next;
  else if (scr_napi_deferreds == d) scr_napi_deferreds = d->next;
  if (d->next) d->next->prev = d->prev;
  d->prev = d->next = NULL;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_new_target(napi_env env,
                                                               napi_callback_info cbinfo,
                                                               napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (cbinfo == NULL || result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = (napi_value)cbinfo->new_target;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_define_class(
    napi_env env, const char *utf8name, size_t length, napi_callback constructor, void *data,
    size_t property_count, const napi_property_descriptor *properties, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (constructor == NULL || result == NULL || (property_count > 0 && properties == NULL))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *ctor = scr_napi_new_function(env, utf8name, length, constructor, data);
  if (ctor == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  scr_closure_identity(ctor->v.fn.clo)->function_kind = SCR_CLOSURE_KIND_OWN_PROTOTYPE;
  napi_value ctor_val = scr_napi_take(env, ctor);
  if (ctor_val == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  ScrDyn *proto = scr_dyn_new_obj();
  if (proto == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  napi_value proto_val = scr_napi_take(env, proto);
  if (proto_val == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  /* Install ctor.prototype = proto (writable, non-enumerable, non-configurable)
   * and proto.constructor = ctor (writable, configurable, non-enumerable). */
  napi_property_descriptor proto_desc = {
      .utf8name = "prototype",
      .value = proto_val,
      .attributes = 1 /* napi_writable */,
  };
  napi_status st = napi_define_properties(env, ctor_val, 1, &proto_desc);
  if (st != napi_ok) {
    *result = NULL;
    return st;
  }
  napi_property_descriptor ctor_desc = {
      .utf8name = "constructor",
      .value = ctor_val,
      .attributes = 1 | 4 /* napi_writable | napi_configurable */,
  };
  st = napi_define_properties(env, proto_val, 1, &ctor_desc);
  if (st != napi_ok) {
    *result = NULL;
    return st;
  }
  for (size_t i = 0; i < property_count; i++) {
    napi_property_descriptor d = properties[i];
    bool is_static = (d.attributes & SCR_NAPI_STATIC) != 0;
    d.attributes &= ~SCR_NAPI_STATIC;
    st = napi_define_properties(env, is_static ? ctor_val : proto_val, 1, &d);
    if (st != napi_ok) {
      *result = NULL;
      return st;
    }
  }
  *result = ctor_val;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_new_instance(napi_env env, napi_value constructor,
                                                             size_t argc, const napi_value *argv,
                                                             napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (constructor == NULL || result == NULL || (argc > 0 && argv == NULL))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  const ScrDyn *ctor = (const ScrDyn *)constructor;
  if (ctor->kind != SCR_DYN_FUNC) return scr_napi_set_last_error(env, napi_function_expected);
  ScrDyn *args = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) {
    ScrDyn *arg = argv[i] != NULL ? (ScrDyn *)argv[i] : scr_dyn_undefined();
    scr_dyn_arr_push(args, scr_dyn_retain(arg));
  }
  ScrStr *what = scr_str_new("napi_new_instance", sizeof "napi_new_instance" - 1);
  ScrDyn *inst = scr_dyn_construct(ctor, args, what);
  scr_str_release(what);
  scr_dyn_release(args);
  if (inst == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  return scr_napi_return_value(env, inst, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_instanceof(napi_env env, napi_value object,
                                                           napi_value constructor, bool *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (object == NULL || constructor == NULL || result == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *ctor = (ScrDyn *)constructor;
  if (ctor->kind != SCR_DYN_FUNC) return scr_napi_set_last_error(env, napi_function_expected);
  ScrDyn *obj = (ScrDyn *)object;
  /* Symbol.hasInstance decides the operator's answer for every operand,
   * primitives included, before the ordinary prototype walk. */
  int hooked = scr_dyn_has_instance_hook(obj, ctor);
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (hooked >= 0) {
    *result = hooked == 1;
    return scr_napi_clear_last_error(env);
  }
  if (!scr_napi_object_like(obj)) {
    *result = false;
    return scr_napi_clear_last_error(env);
  }
  if (scr_bytes_instanceof(obj, ctor)) {
    *result = true;
    return scr_napi_clear_last_error(env);
  }
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  ScrDyn *ctor_proto = scr_dyn_fn_get(ctor, "prototype", 9);
  if (ctor_proto == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    *result = false;
    return scr_napi_clear_last_error(env);
  }
  if (!scr_napi_object_like(ctor_proto)) {
    scr_dyn_release(ctor_proto);
    static const char msg[] =
        "Function has non-object prototype 'undefined' in instanceof check";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return scr_napi_set_last_error(env, napi_pending_exception);
  }
  bool found = false;
  ScrDyn *cur = scr_dyn_get_prototype(obj);
  while (cur != NULL && cur->kind != SCR_DYN_NULL && cur->kind != SCR_DYN_UNDEF) {
    if (cur == ctor_proto) {
      found = true;
      scr_dyn_release(cur);
      break;
    }
    ScrDyn *next = scr_dyn_get_prototype(cur);
    scr_dyn_release(cur);
    cur = next;
  }
  if (cur != NULL && !found) scr_dyn_release(cur);
  scr_dyn_release(ctor_proto);
  *result = found;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_set_prototype(napi_env env, napi_value object,
                                                                  napi_value value) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (object == NULL || value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *obj = (ScrDyn *)object;
  if (!scr_napi_object_like(obj)) return scr_napi_set_last_error(env, napi_object_expected);
  ScrDyn *proto = (ScrDyn *)value;
  if (proto->kind != SCR_DYN_NULL && !scr_napi_object_like(proto))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *out = scr_dyn_set_prototype(obj, proto);
  if (out == NULL) {
    if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  scr_dyn_release(out);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_object_with_properties(
    napi_env env, napi_value prototype_or_null, const napi_value *property_names,
    const napi_value *property_values, size_t property_count, napi_value *result) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (result == NULL || (property_count > 0 && (property_names == NULL || property_values == NULL)))
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrDyn *obj = NULL;
  if (prototype_or_null == NULL) {
    obj = scr_dyn_new_obj();
  } else {
    ScrDyn *proto = (ScrDyn *)prototype_or_null;
    if (proto->kind != SCR_DYN_NULL && !scr_napi_object_like(proto))
      return scr_napi_set_last_error(env, napi_invalid_arg);
    obj = scr_dyn_obj_create(proto);
  }
  if (obj == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  napi_value obj_val = scr_napi_take(env, obj);
  if (obj_val == NULL) {
    *result = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  for (size_t i = 0; i < property_count; i++) {
    napi_property_descriptor d = {
        .name = property_names[i],
        .value = property_values[i],
        .attributes = 1 | 2 | 4 /* writable | enumerable | configurable */,
    };
    napi_status st = napi_define_properties(env, obj_val, 1, &d);
    if (st != napi_ok) {
      *result = NULL;
      return st;
    }
  }
  *result = obj_val;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_create_promise(napi_env env,
                                                               napi_deferred *deferred,
                                                               napi_value *promise) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (deferred == NULL || promise == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrPromise *p = scr_promise_new();
  if (p == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  ScrNapiDeferred *d = (ScrNapiDeferred *)calloc(1, sizeof *d);
  if (d == NULL) {
    scr_promise_release(p);
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  d->promise = scr_promise_retain(p);
  d->next = scr_napi_deferreds;
  if (scr_napi_deferreds != NULL) scr_napi_deferreds->prev = d;
  scr_napi_deferreds = d;
  ScrDyn *prom = scr_dyn_new_promise(p);
  scr_promise_release(p);
  napi_value prom_val = scr_napi_take(env, prom);
  if (prom_val == NULL) {
    scr_napi_unlink_deferred(d);
    scr_promise_release(d->promise);
    free(d);
    *deferred = NULL;
    *promise = NULL;
    return scr_napi_set_last_error(env, napi_generic_failure);
  }
  *deferred = d;
  *promise = prom_val;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_resolve_deferred(napi_env env,
                                                                 napi_deferred deferred,
                                                                 napi_value resolution) {
  if (env == NULL) return napi_invalid_arg;
  if (deferred == NULL || resolution == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiDeferred *d = (ScrNapiDeferred *)deferred;
  ScrPromise *p = d->promise;
  scr_napi_unlink_deferred(d);
  free(d);
  /* The resolution is the handle scope's value, and the settle procedure
   * takes the reference it is handed: the promise keeps its own. */
  scr_promise_resolve_dyn(p, scr_dyn_retain((ScrDyn *)resolution));
  scr_promise_release(p);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_reject_deferred(napi_env env,
                                                                napi_deferred deferred,
                                                                napi_value rejection) {
  if (env == NULL) return napi_invalid_arg;
  if (scr_exc_pending()) return scr_napi_set_last_error(env, napi_pending_exception);
  if (deferred == NULL || rejection == NULL)
    return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiDeferred *d = (ScrNapiDeferred *)deferred;
  ScrPromise *p = d->promise;
  scr_napi_unlink_deferred(d);
  free(d);
  (void)napi_throw(env, rejection);
  scr_promise_reject_pending(p);
  scr_promise_release(p);
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_is_promise(napi_env env, napi_value value,
                                                           bool *is_promise) {
  if (env == NULL) return napi_invalid_arg;
  if (value == NULL || is_promise == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *is_promise = ((const ScrDyn *)value)->kind == SCR_DYN_PROMISE;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_set_instance_data(napi_env env, void *data,
                                                                  napi_finalize finalize_cb,
                                                                  void *finalize_hint) {
  if (env == NULL) return napi_invalid_arg;
  /* A second call replaces the data the first one stored. Node does not run
   * the replaced finalizer here: it belongs to the data it was given, which
   * the addon may still be using, and the call keeps no record of it. */
  env->instance_data = data;
  env->instance_data_finalize = finalize_cb;
  env->instance_data_hint = finalize_hint;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_get_instance_data(napi_env env, void **data) {
  if (env == NULL) return napi_invalid_arg;
  if (data == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *data = env->instance_data;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_add_env_cleanup_hook(napi_env env,
                                                                     napi_cleanup_hook fun,
                                                                     void *arg) {
  if (env == NULL) return napi_invalid_arg;
  if (fun == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  for (ScrNapiCleanupHook *h = env->cleanup_hooks; h != NULL; h = h->next) {
    if (h->fun == fun && h->arg == arg) return scr_napi_clear_last_error(env);
  }
  ScrNapiCleanupHook *node = (ScrNapiCleanupHook *)malloc(sizeof *node);
  if (node == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  node->fun = fun;
  node->arg = arg;
  node->next = env->cleanup_hooks;
  env->cleanup_hooks = node;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_remove_env_cleanup_hook(napi_env env,
                                                                        napi_cleanup_hook fun,
                                                                        void *arg) {
  if (env == NULL) return napi_invalid_arg;
  if (fun == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiCleanupHook **pp = &env->cleanup_hooks;
  while (*pp != NULL) {
    if ((*pp)->fun == fun && (*pp)->arg == arg) {
      ScrNapiCleanupHook *dead = *pp;
      *pp = dead->next;
      free(dead);
      return scr_napi_clear_last_error(env);
    }
    pp = &(*pp)->next;
  }
  return scr_napi_clear_last_error(env);
}

#if defined(_WIN32)
static SRWLOCK scr_napi_async_hook_lock = SRWLOCK_INIT;
static CONDITION_VARIABLE scr_napi_async_hook_done = CONDITION_VARIABLE_INIT;
#define SCR_NAPI_ASYNC_HOOK_LOCK() AcquireSRWLockExclusive(&scr_napi_async_hook_lock)
#define SCR_NAPI_ASYNC_HOOK_UNLOCK() ReleaseSRWLockExclusive(&scr_napi_async_hook_lock)
#define SCR_NAPI_ASYNC_HOOK_WAIT()                                                                 \
  SleepConditionVariableSRW(&scr_napi_async_hook_done, &scr_napi_async_hook_lock, INFINITE, 0)
#define SCR_NAPI_ASYNC_HOOK_BROADCAST() WakeAllConditionVariable(&scr_napi_async_hook_done)
#else
static pthread_mutex_t scr_napi_async_hook_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t scr_napi_async_hook_done = PTHREAD_COND_INITIALIZER;
#define SCR_NAPI_ASYNC_HOOK_LOCK() (void)pthread_mutex_lock(&scr_napi_async_hook_lock)
#define SCR_NAPI_ASYNC_HOOK_UNLOCK() (void)pthread_mutex_unlock(&scr_napi_async_hook_lock)
#define SCR_NAPI_ASYNC_HOOK_WAIT()                                                                 \
  (void)pthread_cond_wait(&scr_napi_async_hook_done, &scr_napi_async_hook_lock)
#define SCR_NAPI_ASYNC_HOOK_BROADCAST() (void)pthread_cond_broadcast(&scr_napi_async_hook_done)
#endif

/** Drops one reference; the caller holds the lock. The handle is freed by
 * whoever drops the last one, so a teardown that is running the hook keeps it
 * valid while a helper thread completes the cleanup. */
static void scr_napi_async_hook_release_locked(ScrNapiAsyncCleanupHook *node) {
  if (node->refs > 0 && --node->refs == 0) free(node);
}

/** Marks a hook teardown invoked as finished and wakes a teardown waiting for
 * it. The caller holds the lock. A handle the addon removes itself during the
 * callback completes the same way, before teardown gets the lock back. */
static void scr_napi_async_hook_completed_locked(ScrNapiAsyncCleanupHook *node) {
  if (!node->outstanding) return;
  node->outstanding = false;
  if (node->env != NULL && node->env->async_hooks_pending > 0) {
    node->env->async_hooks_pending--;
    SCR_NAPI_ASYNC_HOOK_BROADCAST();
  }
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_add_async_cleanup_hook(
    napi_env env, napi_async_cleanup_hook hook, void *arg,
    napi_async_cleanup_hook_handle *remove_handle) {
  if (env == NULL) return napi_invalid_arg;
  if (hook == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  ScrNapiAsyncCleanupHook *node = (ScrNapiAsyncCleanupHook *)calloc(1, sizeof *node);
  if (node == NULL) return scr_napi_set_last_error(env, napi_generic_failure);
  node->env = env;
  node->hook = hook;
  node->arg = arg;
  node->refs = 1; /* the environment's list */
  /* The lock covers the list, not just the completion path: teardown walks
   * this list from another thread while an addon may add a hook. */
  SCR_NAPI_ASYNC_HOOK_LOCK();
  node->next = env->async_cleanup_hooks;
  if (env->async_cleanup_hooks != NULL) env->async_cleanup_hooks->prev = node;
  env->async_cleanup_hooks = node;
  SCR_NAPI_ASYNC_HOOK_UNLOCK();
  if (remove_handle != NULL) *remove_handle = node;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL
napi_remove_async_cleanup_hook(napi_async_cleanup_hook_handle remove_handle) {
  if (remove_handle == NULL) return napi_invalid_arg;
  ScrNapiAsyncCleanupHook *node = (ScrNapiAsyncCleanupHook *)remove_handle;
  SCR_NAPI_ASYNC_HOOK_LOCK();
  if (node->removed) {
    /* Teardown ran the hook and detached the handle, leaving the addon's
     * reference in place: this call completes the cleanup, so it releases
     * that last reference. An earlier remove of the same handle already
     * freed it, which is the addon's contract to keep. */
    if (node->detached) {
      node->detached = false;
      /* This is the completion the environment was waiting for. */
      scr_napi_async_hook_completed_locked(node);
      scr_napi_async_hook_release_locked(node);
    }
    SCR_NAPI_ASYNC_HOOK_UNLOCK();
    return napi_ok;
  }
  node->removed = true;
  if (node->prev) node->prev->next = node->next;
  else if (node->env != NULL && node->env->async_cleanup_hooks == node)
    node->env->async_cleanup_hooks = node->next;
  if (node->next) node->next->prev = node->prev;
  node->prev = node->next = NULL;
  /* A hook that removes its own handle inside the callback completes here. */
  scr_napi_async_hook_completed_locked(node);
  scr_napi_async_hook_release_locked(node);
  SCR_NAPI_ASYNC_HOOK_UNLOCK();
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL napi_adjust_external_memory(napi_env env,
                                                                       int64_t change_in_bytes,
                                                                       int64_t *adjusted_value) {
  if (env == NULL) return napi_invalid_arg;
  if (adjusted_value == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  int64_t next = scr_napi_external_memory + change_in_bytes;
  if (next < 0) next = 0;
  scr_napi_external_memory = next;
  *adjusted_value = next;
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_get_module_file_name(napi_env env,
                                                                         const char **result) {
  if (env == NULL) return napi_invalid_arg;
  if (result == NULL) return scr_napi_set_last_error(env, napi_invalid_arg);
  *result = env->module_filename != NULL ? env->module_filename : "";
  return scr_napi_clear_last_error(env);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_property_key_latin1(napi_env env,
                                                                               const char *str,
                                                                               size_t length,
                                                                               napi_value *result) {
  return napi_create_string_latin1(env, str, length, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_property_key_utf8(napi_env env,
                                                                             const char *str,
                                                                             size_t length,
                                                                             napi_value *result) {
  return napi_create_string_utf8(env, str, length, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_property_key_utf16(napi_env env,
                                                                              const uint16_t *str,
                                                                              size_t length,
                                                                              napi_value *result) {
  return napi_create_string_utf16(env, str, length, result);
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_external_string_latin1(
    napi_env env, char *str, size_t length, napi_finalize finalize_callback, void *finalize_hint,
    napi_value *result, bool *copied) {
  napi_status st = napi_create_string_latin1(env, str, length, result);
  if (st != napi_ok) return st;
  if (copied != NULL) *copied = true;
  if (finalize_callback != NULL) finalize_callback(env, str, finalize_hint);
  return napi_ok;
}

SCR_NAPI_EXPORT napi_status SCR_NAPI_CDECL node_api_create_external_string_utf16(
    napi_env env, uint16_t *str, size_t length, napi_finalize finalize_callback,
    void *finalize_hint, napi_value *result, bool *copied) {
  napi_status st = napi_create_string_utf16(env, str, length, result);
  if (st != napi_ok) return st;
  if (copied != NULL) *copied = true;
  if (finalize_callback != NULL) finalize_callback(env, str, finalize_hint);
  return napi_ok;
}


SCR_NAPI_EXPORT void SCR_NAPI_CDECL napi_fatal_error(const char *location, size_t location_len,
                                                      const char *message, size_t message_len) {
  size_t location_size =
      location == NULL ? 0 : (location_len == SCR_NAPI_AUTO_LENGTH ? strlen(location) : location_len);
  size_t message_size =
      message == NULL ? 0 : (message_len == SCR_NAPI_AUTO_LENGTH ? strlen(message) : message_len);
  if (location_size != 0) {
    fputs("FATAL ERROR: ", stderr);
    fwrite(location, 1, location_size, stderr);
    fputc(' ', stderr);
    fwrite(message, 1, message_size, stderr);
    fputc('\n', stderr);
  } else {
    fputs("FATAL ERROR: ", stderr);
    fwrite(message, 1, message_size, stderr);
    fputc('\n', stderr);
  }
  fflush(stderr);
  abort();
}

/* ── Module registration ─────────────────────────────────────────────── */

/* The deprecated constructor path: an addon's shared-object constructor
 * calls this while dlopen runs. The loader takes the registration right
 * after dlopen returns. */
SCR_NAPI_EXPORT void SCR_NAPI_CDECL napi_module_register(napi_module *mod) {
  if (mod == NULL) return;
  ScrNapiPendingModule *pending = (ScrNapiPendingModule *)malloc(sizeof *pending);
  if (pending == NULL) return;
  pending->module = mod;
  pending->next = scr_napi_pending_modules;
  scr_napi_pending_modules = pending;
}

/* ── process.dlopen ─────────────────────────────────────────────────── */

/** Node's ToInt32 over a checked-dynamic value. false means V8's
 * Int32Value refused the value (a Symbol or BigInt), which process.dlopen
 * reports as ERR_INVALID_ARG_TYPE. */
static bool scr_napi_to_int32(ScrDyn *value, int32_t *out) {
  double number;
  switch (value->kind) {
  case SCR_DYN_UNDEF:
  case SCR_DYN_NULL:
    *out = 0;
    return true;
  case SCR_DYN_BOOL:
    *out = value->v.b ? 1 : 0;
    return true;
  case SCR_DYN_NUM:
    number = value->v.num;
    break;
  case SCR_DYN_SYMBOL:
  case SCR_DYN_BIGINT:
    return false;
  default:
    if (!scr_dyn_number_coerce_js(value, &number)) return false;
    break;
  }
  if (number != number || number == 0.0 || number > 2147483647.0 || number < -2147483648.0) {
    /* ToInt32: NaN, ±0 and ±Infinity are 0; every other number truncates
     * toward zero and wraps modulo 2^32 into the signed range. */
    if (number != number || number == 0.0 || number == 1.0 / 0.0 || number == -1.0 / 0.0) {
      *out = 0;
      return true;
    }
    double truncated = number < 0 ? -__builtin_floor(-number) : __builtin_floor(number);
    double wrapped = __builtin_fmod(truncated, 4294967296.0);
    if (wrapped < 0) wrapped += 4294967296.0;
    if (wrapped >= 2147483648.0) wrapped -= 4294967296.0;
    *out = (int32_t)wrapped;
    return true;
  }
  *out = (int32_t)number;
  return true;
}

/** Whether a value is an object as Node's ToObject sees one: reading
 * `.exports` of anything else yields undefined (a primitive's wrapper has
 * no own members), which the loader reports with ToObject's TypeError. */
static bool scr_napi_object_like(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_FUNC:
  case SCR_DYN_BYTES:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROMISE:
  case SCR_DYN_TYPED_REF:
  case SCR_DYN_PROXY:
    return true;
  default:
    return false;
  }
}

static void scr_napi_throw_to_object(void) {
  static const char message[] = "Cannot convert undefined or null to object";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
}

static void scr_napi_throw_type(const char *message, size_t len, const char *code) {
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, len, code);
}

static void scr_napi_throw_dlopen(const char *message, size_t len) {
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, len, "ERR_DLOPEN_FAILED");
}

/** The module's `filename` member as Node's napi_module_register_by_symbol
 * reads it: a file URL when the member is a string, and NULL when it holds
 * anything else. Free with free(). `failed_out` tells a read that threw from
 * a member that carries no path: both answer NULL, but a failed read leaves
 * the getter's exception pending and stops the load. */
static char *scr_napi_module_filename(ScrDyn *module, bool *failed_out) {
  *failed_out = false;
  ScrDyn *filename = scr_dyn_option_read(module, "filename", 8);
  if (filename == NULL) {
    *failed_out = scr_exc_pending(); /* a throwing getter: exception pending */
    return NULL;
  }
  char *out = NULL;
  if (filename->kind == SCR_DYN_STR) {
    ScrStr *text = (ScrStr *)filename->v.str;
    char *owned = NULL;
    const char *bytes = scr_str_utf8(text, &owned);
    size_t len = text->len;
    /* An absolute path becomes one: file:// + /path = file:///path. */
    out = (char *)malloc(len + 8);
    if (out != NULL) {
      size_t at = 0;
      memcpy(out, "file://", 7);
      at = 7;
      memcpy(out + at, bytes, len);
      at += len;
      out[at] = '\0';
    }
    scr_str_utf8_end(owned);
  }
  scr_dyn_release(filename);
  return out;
}

/** Creates the env for one loaded addon and registers its teardown. */
static ScrNapiEnv *scr_napi_env_new(char *module_filename, uint32_t module_api_version) {
  ScrNapiEnv *env = (ScrNapiEnv *)calloc(1, sizeof *env);
  if (env == NULL) {
    free(module_filename);
    return NULL;
  }
  env->module_filename = module_filename;
  env->module_api_version = module_api_version;
  env->next = scr_napi_envs;
  scr_napi_envs = env;
  if (!scr_napi_teardown_registered) {
    scr_napi_teardown_registered = true;
    scr_atexit(scr_napi_teardown);
  }
  return env;
}

/* The AddonHost ABI version the symbol-registered addon declares. */
typedef int32_t(SCR_NAPI_CDECL *scr_napi_api_version_fn)(void);

/** Calls the addon's init and applies its answer to module.exports, as
 * napi_module_register_by_symbol does. Returns the env so the caller owns
 * nothing after the outer scope closed. */
static void scr_napi_call_init(ScrNapiEnv *env, ScrDyn *exports, ScrDyn *module,
                               napi_addon_register_func init) {
  ScrNapiHandleScope *outer = scr_napi_open_outer_scope((napi_env)env);
  if (outer == NULL) {
    scr_napi_throw_dlopen("out of memory", sizeof "out of memory" - 1);
    return;
  }
  napi_value outer_exports = scr_napi_handle((napi_env)env, exports);
  if (outer_exports == NULL) {
    ScrNapiHandleScope *stop = outer->prev;
    while (env->scope_top != NULL && env->scope_top != stop)
      scr_napi_close_scope(env, env->scope_top);
    scr_napi_throw_dlopen("out of memory", sizeof "out of memory" - 1);
    return;
  }
  napi_value result = init((napi_env)env, outer_exports);
  /* A non-null answer that is not the exports object replaces
   * module.exports. The comparison is on the cell, exactly Node's handle
   * identity. */
  if (result != NULL && (ScrDyn *)result != exports &&
      (module->kind == SCR_DYN_OBJ || module->kind == SCR_DYN_ARR)) {
    /* scr_dyn_obj_set moves its value: take one reference for the module
     * and hand it over. A module of another object kind (a native handle)
     * has no writable dyn table; its exports stay as they were. */
    scr_dyn_retain((ScrDyn *)result);
    scr_dyn_obj_set(module, "exports", 7, (ScrDyn *)result);
  }
  /* An uncaught exception (Node-API v10 policy): Node 24's module_api_version
   * < 10 path only warns (DEP0168) and drops it; a v10 addon's exception
   * becomes the process's uncaught exception. Both land in PR 4 with
   * napi_throw; nothing in PR 1 can leave one. */
  /* Close the scopes the call left open down to the one we opened. An
   * addon that balanced its scopes takes this once; one that did not has
   * its values released here instead of at thread teardown. Closing may
   * recycle `outer` through the scope pool, so its prev is read first. */
  ScrNapiHandleScope *stop = outer->prev;
  while (env->scope_top != NULL && env->scope_top != stop)
    scr_napi_close_scope(env, env->scope_top);
}

/** The init of a constructor-registered addon already loaded at `handle`,
 * or NULL when this process never saw a registration for it. */
static napi_addon_register_func scr_napi_legacy_lookup(void *handle) {
  napi_addon_register_func init = NULL;
  SCR_NAPI_LEGACY_LOCK();
  for (const ScrNapiLegacyModule *module = scr_napi_legacy_modules; module != NULL;
       module = module->next) {
    if (module->handle == handle) {
      init = module->init;
      break;
    }
  }
  SCR_NAPI_LEGACY_UNLOCK();
  return init;
}

/** Keeps a constructor-registered addon's init reachable for the next load
 * of the same handle. */
static void scr_napi_legacy_remember(void *handle, napi_addon_register_func init) {
  ScrNapiLegacyModule *module = (ScrNapiLegacyModule *)malloc(sizeof *module);
  if (module == NULL) return;
  module->handle = handle;
  module->init = init;
  SCR_NAPI_LEGACY_LOCK();
  module->next = scr_napi_legacy_modules;
  scr_napi_legacy_modules = module;
  SCR_NAPI_LEGACY_UNLOCK();
}

/** Forgets the registrations made by an earlier dlopen that never consumed
 * them, so a load only sees its own constructors' registrations. */
static void scr_napi_legacy_drop_pending(void) {
  while (scr_napi_pending_modules != NULL) {
    ScrNapiPendingModule *pending = scr_napi_pending_modules;
    scr_napi_pending_modules = pending->next;
    free(pending);
  }
}

/** The addon's registration entry: the symbol form first (NAPI_MODULE in the
 * Node 24 headers), then the constructor registered against this handle by
 * an earlier load, then the deprecated form the constructor that just ran
 * left behind. `pending_out` distinguishes "nothing registered" from "a
 * registration names no entry point". */
static napi_addon_register_func scr_napi_find_init(void *handle, bool *pending_out) {
  napi_addon_register_func init =
      (napi_addon_register_func)(void (*)(void))scr_napi_symbol(handle, "napi_register_module_v1");
  if (init != NULL) {
    *pending_out = false;
    return init;
  }
  init = scr_napi_legacy_lookup(handle);
  if (init != NULL) {
    *pending_out = false;
    return init;
  }
  /* The last registration wins, as with Node's single thread_local_modpending
   * slot; a shared object registers once. */
  napi_module *pending = NULL;
  while (scr_napi_pending_modules != NULL) {
    ScrNapiPendingModule *node = scr_napi_pending_modules;
    scr_napi_pending_modules = node->next;
    if (pending == NULL) pending = node->module;
    free(node);
  }
  *pending_out = pending != NULL;
  if (pending == NULL || pending->nm_register_func == NULL) return NULL;
  /* Node ignores nm_version here (napi_module_to_node_module stamps -1 on
   * the node_module it builds), so the registration's own version number
   * never refuses the addon. */
  scr_napi_legacy_remember(handle, pending->nm_register_func);
  return pending->nm_register_func;
}

static void *scr_napi_dlopen_platform(const char *filename, int flags) {
#if defined(_WIN32)
  (void)flags;
  /* Node's uv_dlopen uses the altered search path on Windows. */
  int wide_len = MultiByteToWideChar(CP_UTF8, 0, filename, -1, NULL, 0);
  if (wide_len <= 0) return NULL;
  wchar_t *wide = (wchar_t *)malloc((size_t)wide_len * sizeof *wide);
  if (wide == NULL) return NULL;
  MultiByteToWideChar(CP_UTF8, 0, filename, -1, wide, wide_len);
  HMODULE module = LoadLibraryExW(wide, NULL, LOAD_WITH_ALTERED_SEARCH_PATH);
  free(wide);
  return (void *)module;
#else
  return dlopen(filename, flags);
#endif
}

/** One symbol of a loaded shared object by its C name. */
static void *scr_napi_symbol(void *handle, const char *name) {
#if defined(_WIN32)
  return (void *)GetProcAddress((HMODULE)handle, name);
#else
  return dlsym(handle, name);
#endif
}

static const char *scr_napi_dlerror(void) {
#if defined(_WIN32)
  static char message[1024];
  DWORD code = GetLastError();
  snprintf(message, sizeof message, "LoadLibrary error %lu", (unsigned long)code);
  return message;
#else
  return dlerror();
#endif
}

void scr_process_dlopen(ScrDyn *module, ScrDyn *filename, ScrDyn *flags, double argc) {
  static const char missing_args[] = "process.dlopen needs at least 2 arguments";
  static const char bad_flags[] = "flag argument must be an integer.";
  if (argc < 2) {
    scr_napi_throw_type(missing_args, sizeof missing_args - 1, "ERR_MISSING_ARGS");
    return;
  }
  int32_t dlopen_flags;
#if defined(_WIN32)
  dlopen_flags = 0;
#else
  dlopen_flags = 1; /* RTLD_LAZY, Node's DLib::kDefaultFlags */
#endif
  /* Only a call that passed a third argument converts one: Node's
   * Int32Value(undefined) is 0, which the platform loader refuses, so an
   * explicit undefined must not fall back to the default flags. */
  if (argc >= 3 && flags != NULL) {
    if (!scr_napi_to_int32(flags, &dlopen_flags)) {
      if (scr_exc_pending()) return; /* the value's conversion threw */
      scr_napi_throw_type(bad_flags, sizeof bad_flags - 1, "ERR_INVALID_ARG_TYPE");
      return;
    }
  }
  if (module == NULL || !scr_napi_object_like(module)) {
    scr_napi_throw_to_object();
    return;
  }
  ScrDyn *exports = scr_dyn_option_read(module, "exports", 7);
  if (exports == NULL) return; /* a throwing getter: exception pending */
  if (!scr_napi_object_like(exports)) {
    scr_dyn_release(exports);
    scr_napi_throw_to_object();
    return;
  }
  /* The filename is Cast to UTF-8 without throwing; a Symbol casts to the
   * empty path, which the platform loader then reports on (Node's answer). */
  char *path;
  if (filename == NULL || filename->kind == SCR_DYN_SYMBOL) {
    path = (char *)calloc(1, 1);
  } else {
    ScrStr *text = scr_dyn_string_coerce(filename);
    if (text == NULL) {
      scr_dyn_release(exports);
      return; /* exception pending */
    }
    path = (char *)malloc(text->len + 1);
    if (path != NULL) {
      memcpy(path, text->data, text->len);
      path[text->len] = '\0';
    }
    scr_str_release(text);
  }
  if (path == NULL) {
    scr_dyn_release(exports);
    scr_napi_throw_dlopen("out of memory", sizeof "out of memory" - 1);
    return;
  }

  bool filename_failed = false;
  char *module_filename = scr_napi_module_filename(module, &filename_failed);
  if (filename_failed) {
    /* Reading module.filename threw: its exception is the answer, so the load
     * stops before the platform loader and every addon entry point. */
    free(module_filename); /* the failed read answered NULL */
    free(path);
    scr_dyn_release(exports);
    return;
  }
  /* Node reads the addon's requested API version before the addon's init
   * runs, and every env starts at least at the default (8). */
  uint32_t module_api_version = SCR_NAPI_DEFAULT_MODULE_API_VERSION;

  /* dlopen and the registration its constructor leaves are one atomic step
   * per process: another worker loading the same shared object waits here
   * instead of looking up the handle before this thread has recorded it. */
  bool registered = false;
  napi_addon_register_func init = NULL;
  SCR_NAPI_LOAD_LOCK();
  scr_napi_legacy_drop_pending();
  void *handle = scr_napi_dlopen_platform(path, (int)dlopen_flags);
  if (handle != NULL) init = scr_napi_find_init(handle, &registered);
  SCR_NAPI_LOAD_UNLOCK();
  if (handle == NULL) {
    const char *error = scr_napi_dlerror();
    size_t len = error == NULL ? 0 : strlen(error);
    if (len == 0) {
      error = path;
      len = strlen(path);
    }
    scr_napi_throw_dlopen(error, len);
    free(path);
    free(module_filename);
    scr_dyn_release(exports);
    return;
  }
  if (init == NULL) {
    if (!registered) {
      /* No Node-API registration at all: a raw V8/NAN addon, or a shared
       * object that is not an addon. Node's message names the path. */
      char message[1024];
      int n = snprintf(message, sizeof message, "Module did not self-register: '%s'.", path);
      if (n > 0) {
        size_t len = (size_t)n < sizeof message ? (size_t)n : sizeof message - 1;
        scr_napi_throw_dlopen(message, len);
      }
    } else {
      static const char no_entry[] = "Module has no declared entry point.";
      scr_napi_throw_dlopen(no_entry, sizeof no_entry - 1);
    }
#if defined(_WIN32)
    FreeLibrary((HMODULE)handle);
#else
    dlclose(handle);
#endif
    free(path);
    free(module_filename);
    scr_dyn_release(exports);
    return;
  }
  /* The symbol form declares its API version; the constructor form leaves
   * its registration struct and uses the default. */
  scr_napi_api_version_fn get_api_version = (scr_napi_api_version_fn)(void (*)(void))scr_napi_symbol(
      handle, "node_api_module_get_api_version_v1");
  if (get_api_version != NULL) {
    int32_t requested = get_api_version();
    if (requested > (int32_t)SCR_NAPI_VERSION_SUPPORTED &&
        requested != SCR_NAPI_VERSION_EXPERIMENTAL) {
      char message[512];
      const char *name = module_filename != NULL ? module_filename : "";
      int n = snprintf(message, sizeof message,
                       "%s requires Node-API version %d, but this version of Node.js only supports "
                       "version %d add-ons.",
                       name, (int)requested, (int)SCR_NAPI_VERSION_SUPPORTED);
      if (n > 0) {
        size_t len = (size_t)n < sizeof message ? (size_t)n : sizeof message - 1;
        scr_throw_error_msg(SCR_ERR_ERROR, message, len);
      }
      free(path);
      free(module_filename);
      scr_dyn_release(exports);
      return;
    }
    if (requested > (int32_t)SCR_NAPI_DEFAULT_MODULE_API_VERSION &&
        requested != SCR_NAPI_VERSION_EXPERIMENTAL)
      module_api_version = (uint32_t)requested;
  }

  ScrNapiEnv *env = scr_napi_env_new(module_filename != NULL ? module_filename : (char *)calloc(1, 1),
                                     module_api_version);
  if (env == NULL) {
    free(path);
    scr_dyn_release(exports);
    scr_napi_throw_dlopen("out of memory", sizeof "out of memory" - 1);
    return;
  }
  scr_napi_call_init(env, exports, module, init);
  free(path);
  scr_dyn_release(exports);
}

/* ── Teardown ────────────────────────────────────────────────────────── */

/* Every live env and pooled scope is released at thread exit, before the
 * RC audit runs: an addon that left a scope open shows up in the audit, and
 * one that closed everything leaves nothing behind. */
static void scr_napi_teardown(void) {
  /* Release the promises behind unresolved deferreds first: a buffer
   * finalizer their last reference queues is drained by the loop below. */
  /* The loop's reference stays here until the environments below ran their
   * cleanup hooks: an addon releases a threadsafe function from one of them,
   * and that function is freed only after every hook had its chance. */
  ScrNapiLoopState *stopped_loop = NULL;
  if (scr_napi_loop != NULL) {
    ScrNapiLoopState *st = scr_napi_loop;
    scr_napi_loop = NULL;
    /* Retire before stopping: a call arriving from another thread now gets
     * no reference and touches nothing. stop() waits for the jobs that are
     * already running, so when it returns no thread holds a job pointer into
     * the state. */
    scr_napi_loops_lock();
    st->retired = true;
    scr_napi_loops_unlock();
    scr_napi_loop_stop_state(st);
    scr_loop_set_napi(NULL, NULL, NULL, NULL);
    stopped_loop = st;
  }
  /* Release the promises behind unresolved deferreds before the environments
   * go: a wrap finalizer their last reference queues is drained below. */
  while (scr_napi_deferreds != NULL) {
    ScrNapiDeferred *d = scr_napi_deferreds;
    scr_napi_unlink_deferred(d);
    scr_promise_release(d->promise);
    free(d);
  }
  scr_napi_external_memory = 0;
  while (scr_napi_detached_abs != NULL) {
    ScrNapiDetachedAb *dead = scr_napi_detached_abs;
    scr_napi_detached_abs = dead->next;
    free(dead);
  }
  for (size_t i = 0; i < scr_napi_scope_pool_len; i++) {
    ScrNapiHandleScope *scope = scr_napi_scope_pool[i];
    free(scope->slots);
    free(scope);
  }
  scr_napi_scope_pool_len = 0;
  /* The environments stay allocated until the threadsafe functions below are
   * freed, because their finalize callbacks run with their env. Only the
   * records survive: every scope, hook and payload is released in this loop. */
  /* Hooks first: an addon releases its threadsafe functions from its cleanup
   * hooks, so every hook runs while those functions are still allocated. */
  for (ScrNapiEnv *env = scr_napi_envs; env != NULL; env = env->next) {
    while (env->callback_scope_top != NULL) {
      ScrNapiCallbackScope *cs = env->callback_scope_top;
      env->callback_scope_top = cs->prev;
      scr_als_dispatch_leave(cs->prev_als);
      free(cs);
    }
    /* The head is read under the lock: an async cleanup's completion runs on
     * the addon's own thread, unlinks its handle and may free it, so a head
     * read outside the lock can name a node that thread freed. */
    for (;;) {
      SCR_NAPI_ASYNC_HOOK_LOCK();
      ScrNapiAsyncCleanupHook *ah = env->async_cleanup_hooks;
      if (ah == NULL) {
        SCR_NAPI_ASYNC_HOOK_UNLOCK();
        break;
      }
      /* Teardown takes its own reference for the callback and the detach: a
       * helper thread that completes the cleanup in between removes the
       * handle from the list and drops the list's reference, but the storage
       * stays until this loop releases its own. The handle stays counted
       * until that completion, so the instance data below outlives it. */
      ah->refs++;
      ah->outstanding = true;
      env->async_hooks_pending++;
      SCR_NAPI_ASYNC_HOOK_UNLOCK();
      ah->hook(ah, ah->arg);
      SCR_NAPI_ASYNC_HOOK_LOCK();
      if (!ah->removed) {
        /* The addon kept the handle: it asked for asynchronous cleanup and
         * completes it with its own napi_remove_async_cleanup_hook call, so
         * teardown detaches the handle from the environment's list and leaves
         * that call's reference in place. Freeing here would leave the addon's
         * completion writing to released memory. The environment stays on the
         * handle: the completion is what ends this environment's wait.
         * Unlink it wherever it is, not only at the head: a callback may have
         * registered another hook, which makes this handle an inner node, and
         * a predecessor still pointing at it would walk freed memory once the
         * addon's completion frees it. */
        if (ah->prev != NULL) ah->prev->next = ah->next;
        else if (env->async_cleanup_hooks == ah) env->async_cleanup_hooks = ah->next;
        if (ah->next != NULL) ah->next->prev = ah->prev;
        ah->prev = ah->next = NULL;
        ah->removed = true;
        ah->detached = true;
      }
      /* The teardown's temporary reference goes; the addon's stays until its
       * remove call, and nothing is left when the hook removed the handle
       * itself. */
      scr_napi_async_hook_release_locked(ah);
      SCR_NAPI_ASYNC_HOOK_UNLOCK();
    }
    while (env->cleanup_hooks != NULL) {
      ScrNapiCleanupHook *h = env->cleanup_hooks;
      env->cleanup_hooks = h->next;
      h->fun(h->arg);
      free(h);
    }
    /* The instance data's finalizer frees the addon's own state, and an
     * asynchronous cleanup the addon has not reported as finished still runs
     * with that state: wait for the last outstanding hook, the way Node's
     * environment does, before the finalizer runs. */
    SCR_NAPI_ASYNC_HOOK_LOCK();
    while (env->async_hooks_pending > 0) SCR_NAPI_ASYNC_HOOK_WAIT();
    SCR_NAPI_ASYNC_HOOK_UNLOCK();
  }
  /* Every hook has run: the external buffers' finalizers come now, so a hook
   * that used an external buffer's storage saw it alive. */
  scr_napi_flush_bytes_finalizers();
  /* The addon's own finalizers come here too: every hook has run, so a
   * callback that reads the state a hook left sees it, and the instance
   * data's finalizer below still comes after them. Wrap, add_finalizer and
   * external callbacks run before the strong references they may own are
   * released, so the RC audit sees a clean exit. */
  while (scr_napi_finalizers != NULL) {
    ScrNapiFinalizer *f = scr_napi_finalizers;
    scr_napi_unlink_finalizer(f);
    scr_napi_finalizer_release_ref(f);
    scr_napi_run_finalize(f->env, f->finalize_cb, f->data, f->finalize_hint);
    free(f);
  }
  /* A finalizer above can drop the last box and view over an ArrayBuffer, so
   * its storage dies during this loop. The storage hook stays installed until
   * the storage list is drained: with it disabled, that storage's record would
   * be left in the index pointing at freed storage, and the drain below would
   * follow those links twice (a double free). */
  while (scr_napi_bytes_records != NULL) {
    ScrNapiFinalizer *f = scr_napi_bytes_records;
    scr_napi_unlink_finalizer(f);
    scr_napi_finalizer_release_ref(f);
    scr_napi_run_finalize(f->env, f->finalize_cb, f->data, f->finalize_hint);
    free(f);
  }
  scr_napi_bytes_dispose_hook = NULL;
  while (scr_napi_externals != NULL) {
    ScrNapiExternal *ext = scr_napi_externals;
    scr_napi_unlink_external(ext);
    if (!ext->finalized) {
      ext->finalized = true;
      scr_napi_run_finalize(ext->env, ext->finalize_cb, ext->data, ext->finalize_hint);
    }
  }
  /* The references go, and with them the weak index that points at them: a
   * weak reference's target is never released through a reference, so nothing
   * here reports a disposal the index would have to answer. */
  scr_napi_identity_clear(&scr_napi_weak_index);
  while (scr_napi_refs != NULL) {
    ScrNapiRef *r = scr_napi_refs;
    scr_napi_unlink_ref(r);
    ScrDyn *held = r->strong ? r->value : NULL;
    r->strong = false;
    r->value = NULL;
    free(r);
    if (held != NULL) scr_dyn_release(held);
  }
  while (scr_napi_type_tags != NULL) {
    ScrNapiTypeTagEntry *t = scr_napi_type_tags;
    scr_napi_unlink_type_tag(t);
    free(t);
  }
  scr_napi_identity_clear(&scr_napi_tag_index);
  scr_napi_identity_clear(&scr_napi_wrap_index);
  scr_napi_identity_clear(&scr_napi_storage_index);
  scr_napi_identity_clear(&scr_napi_bytes_index);
  scr_napi_dispose_hook = NULL;
  scr_napi_weak_clear_hook = NULL;
  /* Then the functions that are still here. A function's finalize callback
   * runs the addon's state for that function, which the instance data's
   * finalizer frees below, so this comes before it and after every hook. */
  if (stopped_loop != NULL) {
    scr_napi_loop_free_tsfns(stopped_loop);
    scr_napi_loop_unref(stopped_loop);
  }
  ScrNapiEnv *dead = NULL;
  for (ScrNapiEnv *env = scr_napi_envs; env != NULL;) {
    ScrNapiEnv *next = env->next;
    if (env->instance_data_finalize != NULL) {
      napi_finalize cb = env->instance_data_finalize;
      void *data = env->instance_data;
      void *hint = env->instance_data_hint;
      env->instance_data = NULL;
      env->instance_data_finalize = NULL;
      env->instance_data_hint = NULL;
      napi_handle_scope scope = NULL;
      bool opened = napi_open_handle_scope(env, &scope) == napi_ok;
      cb(env, data, hint);
      if (opened) napi_close_handle_scope(env, scope);
    }
    while (env->scope_top != NULL) scr_napi_close_scope(env, env->scope_top);
    free(env->module_filename);
    env->module_filename = NULL;
    env->next = dead;
    dead = env;
    env = next;
  }
  scr_napi_envs = NULL;
  while (dead != NULL) {
    ScrNapiEnv *next = dead->next;
    free(dead);
    dead = next;
  }
  scr_napi_teardown_registered = false;
}
