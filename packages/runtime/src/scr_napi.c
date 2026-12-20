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
#include <windows.h>
#else
#include <dlfcn.h>
#include <pthread.h>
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

typedef struct napi_env__ {
  struct napi_env__ *next;      /* this thread's live envs, for teardown */
  char *module_filename;        /* file:// URL of module.filename, or "" */
  uint32_t module_api_version;
  ScrNapiHandleScope *scope_top;
  napi_extended_error_info last_error;
} ScrNapiEnv;

#define SCR_NAPI_SCOPE_POOL 16

static SCR_TL ScrNapiEnv *scr_napi_envs;
static SCR_TL ScrNapiHandleScope *scr_napi_scope_pool[SCR_NAPI_SCOPE_POOL];
static SCR_TL size_t scr_napi_scope_pool_len;
static SCR_TL bool scr_napi_teardown_registered;
static void scr_napi_teardown(void);
static void *scr_napi_symbol(void *handle, const char *name);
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

/* Takes ownership of `value`'s reference (the caller's +1 moves into the
 * scope). */
static void scr_napi_scope_push(ScrNapiHandleScope *scope, ScrDyn *value) {
  if (scope->slots == NULL &&
      scope->count < sizeof scope->inline_slots / sizeof scope->inline_slots[0]) {
    scope->inline_slots[scope->count++] = value;
    return;
  }
  if (scope->slots == NULL || scope->count == scope->cap) {
    size_t cap = scope->slots == NULL ? 32 : scope->cap * 2;
    ScrDyn **grown = (ScrDyn **)realloc(scope->slots, cap * sizeof *grown);
    if (grown == NULL) {
      /* Out of memory: drop the reference rather than leak the slot. The
       * caller's value is still owned by JS. */
      scr_dyn_release(value);
      return;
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
}

/* The value as an addon-visible napi_value, retained into the scope. */
static napi_value scr_napi_handle(napi_env env, ScrDyn *value) {
  if (value == NULL) return NULL;
  /* The env always has a scope open when an addon can see a value (the
   * loader opens one around init; PR 4 opens one around every callback).
   * Without one the reference stays with the env rather than dangling. */
  scr_dyn_retain(value);
  if (env->scope_top != NULL) scr_napi_scope_push(env->scope_top, value);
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
  open->escaped = true;
  /* The escaped value joins the parent scope, which owns one reference for
   * it; the original slot still releases its own reference when this scope
   * closes, so the value survives exactly once. An escape from the loader's
   * outermost scope has no parent to keep it: the addon's own scope stack
   * is then unbalanced (Node would have reclaimed it too). */
  if (open->prev != NULL) {
    scr_dyn_retain((ScrDyn *)escapee);
    scr_napi_scope_push(open->prev, (ScrDyn *)escapee);
  }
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
   * its values released here instead of at thread teardown. */
  while (env->scope_top != NULL && env->scope_top != outer->prev)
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
  for (size_t i = 0; i < scr_napi_scope_pool_len; i++) {
    ScrNapiHandleScope *scope = scr_napi_scope_pool[i];
    free(scope->slots);
    free(scope);
  }
  scr_napi_scope_pool_len = 0;
  ScrNapiEnv *env = scr_napi_envs;
  while (env != NULL) {
    ScrNapiEnv *next = env->next;
    while (env->scope_top != NULL) scr_napi_close_scope(env, env->scope_top);
    free(env->module_filename);
    free(env);
    env = next;
  }
  scr_napi_envs = NULL;
  scr_napi_teardown_registered = false;
}
