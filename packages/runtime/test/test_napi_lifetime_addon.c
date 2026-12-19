/* A Node-API addon fixture for napi-lifetime.test.ts, loaded by
 * test_napi_lifetime.c. It declares the ABI pieces it uses instead of
 * including Node's headers: every napi_* reference stays undefined in the
 * shared object and resolves from the host executable, which is what a real
 * addon does.
 *
 * NAPI_LIFETIME_MODE picks the case:
 *   deferred — resolve a deferred with a string that belongs to a handle
 *              scope this init closes, and hand the promise back as
 *              module.exports.
 *   cleanup  — register an async cleanup hook and hand back a string. The
 *              hook starts a helper thread that removes the handle, and a
 *              synchronous cleanup hook runs after the async hooks, starts
 *              that thread and waits for it. The addon's reference is the
 *              last one that may free the handle.
 *   cleanup-order — the async hook starts a helper that uses the instance
 *              data's state after a delay and then reports completion by
 *              removing the handle. The instance data's finalizer must run
 *              only after that completion. */
#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L /* nanosleep */
#endif
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef _WIN32
#include <pthread.h>
#include <time.h>
#endif

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_deferred__ *napi_deferred;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_async_cleanup_hook_handle__ *napi_async_cleanup_hook_handle;

typedef enum { napi_ok = 0 } napi_status;

extern napi_status napi_create_promise(napi_env env, napi_deferred *deferred, napi_value *promise);
extern napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred,
                                         napi_value resolution);
extern napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result);
extern napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_add_async_cleanup_hook(napi_env env,
                                               void (*hook)(napi_async_cleanup_hook_handle handle,
                                                            void *data),
                                               void *arg,
                                               napi_async_cleanup_hook_handle *remove_handle);
extern napi_status napi_remove_async_cleanup_hook(napi_async_cleanup_hook_handle remove_handle);
extern napi_status napi_add_env_cleanup_hook(napi_env env, void (*fun)(void *arg), void *arg);
extern napi_status napi_set_instance_data(napi_env env, void *data,
                                          void (*finalize_cb)(napi_env env, void *data,
                                                              void *hint),
                                          void *finalize_hint);

static napi_value make_string(napi_env env, const char *text) {
  napi_value value = NULL;
  if (napi_create_string_utf8(env, text, strlen(text), &value) != napi_ok) return NULL;
  return value;
}

/** Resolves the deferred inside a scope the init closes before it returns. */
static napi_value deferred_case(napi_env env) {
  napi_value promise = NULL;
  napi_deferred deferred = NULL;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return NULL;
  napi_value resolution = make_string(env, "scope-owned");
  if (resolution == NULL) return NULL;
  if (napi_resolve_deferred(env, deferred, resolution) != napi_ok) return NULL;
  napi_close_handle_scope(env, scope);
  return promise;
}

#ifndef _WIN32
static pthread_mutex_t cleanup_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cleanup_wake = PTHREAD_COND_INITIALIZER;
static pthread_t cleanup_thread;
static bool cleanup_start = false;
static bool cleanup_done = false;
static napi_async_cleanup_hook_handle cleanup_handle = NULL;

/* Removes the handle the teardown invoked, from the helper thread: the
 * addon's reference is the one that runs the cleanup to completion. */
static void *cleanup_helper(void *arg) {
  (void)arg;
  pthread_mutex_lock(&cleanup_lock);
  while (!cleanup_start) pthread_cond_wait(&cleanup_wake, &cleanup_lock);
  pthread_mutex_unlock(&cleanup_lock);
  napi_remove_async_cleanup_hook(cleanup_handle);
  printf("cleanup removed one handle\n");
  fflush(stdout);
  pthread_mutex_lock(&cleanup_lock);
  cleanup_done = true;
  pthread_cond_broadcast(&cleanup_wake);
  pthread_mutex_unlock(&cleanup_lock);
  return NULL;
}

static void cleanup_async_hook(napi_async_cleanup_hook_handle handle, void *arg) {
  (void)arg;
  cleanup_handle = handle;
  if (pthread_create(&cleanup_thread, NULL, cleanup_helper, NULL) != 0)
    fprintf(stderr, "the cleanup helper did not start\n");
}

/* Runs after the async hooks were invoked: lets the helper remove the
 * handle, and waits for it. */
static void cleanup_plain_hook(void *arg) {
  (void)arg;
  pthread_mutex_lock(&cleanup_lock);
  cleanup_start = true;
  pthread_cond_broadcast(&cleanup_wake);
  while (!cleanup_done) pthread_cond_wait(&cleanup_wake, &cleanup_lock);
  pthread_mutex_unlock(&cleanup_lock);
  pthread_join(cleanup_thread, NULL);
}
#endif

static napi_value cleanup_case(napi_env env) {
#ifdef _WIN32
  (void)env;
  return NULL;
#else
  if (napi_add_async_cleanup_hook(env, cleanup_async_hook, NULL, NULL) != napi_ok) return NULL;
  if (napi_add_env_cleanup_hook(env, cleanup_plain_hook, NULL) != napi_ok) return NULL;
  return make_string(env, "cleanup-registered");
#endif
}

#ifndef _WIN32
static napi_async_cleanup_hook_handle order_handle = NULL;
static int *order_state = NULL;
static int order_state_used = 0;

/* Runs on the addon's own thread after teardown invoked the hook: it is the
 * addon's state, and only the completion below says teardown may free it. */
static void *order_helper(void *arg) {
  (void)arg;
  /* Long enough that a teardown which does not wait reaches the instance
   * data's finalizer first. */
  struct timespec pause = {0, 100 * 1000 * 1000};
  nanosleep(&pause, NULL);
  printf("helper read id=%d\n", *order_state);
  fflush(stdout);
  order_state_used = 1;
  napi_remove_async_cleanup_hook(order_handle);
  printf("helper removed the handle\n");
  fflush(stdout);
  return NULL;
}

static void order_async_hook(napi_async_cleanup_hook_handle handle, void *arg) {
  (void)arg;
  order_handle = handle;
  pthread_t thread;
  if (pthread_create(&thread, NULL, order_helper, NULL) != 0)
    fprintf(stderr, "the order helper did not start\n");
  else
    pthread_detach(thread);
}

static void order_state_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  printf("instance data finalized id=%d after cleanup=%d\n", *(int *)data, order_state_used);
  fflush(stdout);
  free(data);
}

static napi_value cleanup_order_case(napi_env env) {
  order_state = malloc(sizeof *order_state);
  if (order_state == NULL) return NULL;
  *order_state = 7;
  if (napi_set_instance_data(env, order_state, order_state_finalize, NULL) != napi_ok) return NULL;
  if (napi_add_async_cleanup_hook(env, order_async_hook, NULL, NULL) != napi_ok) return NULL;
  return make_string(env, "order-registered");
}
#endif

#ifndef _WIN32
/* A cleanup hook that registers another hook from its callback: the head moves
 * to the new hook, so the invoking handle is an inner node when teardown
 * detaches it. The addon completes the first handle from a helper once the
 * second ran, and a plain hook joins the helper. */
static napi_env chain_env = NULL;
static pthread_mutex_t chain_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t chain_wake = PTHREAD_COND_INITIALIZER;
static bool chain_b_ran = false;
static pthread_t chain_thread;

static void *chain_helper(void *arg) {
  napi_async_cleanup_hook_handle handle = (napi_async_cleanup_hook_handle)arg;
  pthread_mutex_lock(&chain_lock);
  while (!chain_b_ran) pthread_cond_wait(&chain_wake, &chain_lock);
  pthread_mutex_unlock(&chain_lock);
  napi_remove_async_cleanup_hook(handle);
  printf("p14 a completed\n");
  fflush(stdout);
  return NULL;
}

static void chain_b_hook(napi_async_cleanup_hook_handle handle, void *arg) {
  (void)arg;
  printf("p14 b ran\n");
  fflush(stdout);
  /* Completes at once: a hook the addon keeps would hold teardown's wait. */
  napi_remove_async_cleanup_hook(handle);
  pthread_mutex_lock(&chain_lock);
  chain_b_ran = true;
  pthread_cond_broadcast(&chain_wake);
  pthread_mutex_unlock(&chain_lock);
}

static void chain_a_hook(napi_async_cleanup_hook_handle handle, void *arg) {
  (void)arg;
  printf("p14 a ran\n");
  fflush(stdout);
  if (napi_add_async_cleanup_hook(chain_env, chain_b_hook, NULL, NULL) != napi_ok)
    fprintf(stderr, "the chained hook did not register\n");
  if (pthread_create(&chain_thread, NULL, chain_helper, handle) != 0)
    fprintf(stderr, "the chain helper did not start\n");
}

static void chain_join(void *arg) {
  (void)arg;
  pthread_join(chain_thread, NULL);
}

static napi_value chain_case(napi_env env) {
  chain_env = env;
  if (napi_add_async_cleanup_hook(env, chain_a_hook, NULL, NULL) != napi_ok) return NULL;
  if (napi_add_env_cleanup_hook(env, chain_join, NULL) != napi_ok) return NULL;
  return make_string(env, "chain-registered");
}
#endif

NAPI_FIXTURE_EXPORT int32_t node_api_module_get_api_version_v1(void);
NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 8; }

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  (void)exports;
  const char *mode = getenv("NAPI_LIFETIME_MODE");
  if (mode == NULL) mode = "deferred";
  napi_value result = deferred_case(env);
  if (strcmp(mode, "cleanup") == 0) result = cleanup_case(env);
#ifdef _WIN32
  else if (strcmp(mode, "cleanup-order") == 0) result = make_string(env, "order-registered");
#else
  else if (strcmp(mode, "cleanup-order") == 0) result = cleanup_order_case(env);
#ifdef _WIN32
  else if (strcmp(mode, "cleanup-chain") == 0) result = make_string(env, "chain-registered");
#else
  else if (strcmp(mode, "cleanup-chain") == 0) result = chain_case(env);
#endif
#endif
  return result != NULL ? result : exports;
}
