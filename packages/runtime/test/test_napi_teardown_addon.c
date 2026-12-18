/* A Node-API addon fixture for napi-teardown.test.ts, loaded by
 * test_napi_teardown.c. It declares the ABI pieces it uses instead of
 * including Node's headers: every napi_* reference stays undefined in the
 * shared object and resolves from the host executable, which is what a real
 * addon does.
 *
 * Two lifetimes are exercised here, both of them a teardown meeting work that
 * is still in flight:
 *   job     — a queued async job outlives the module load. The host exits
 *             right after dlopen, so the job's execute callback is still
 *             inside the worker loop's state when the loader tears that state
 *             down. The completion must never be published into a state the
 *             owner released.
 *   release — a threadsafe function's final release races the JS dispatcher
 *             that frees it. The release must not read the function after its
 *             last unlock.
 *
 * Everything it prints is deterministic, so Node and a compiled program can
 * be compared byte for byte. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef _WIN32
#include <pthread.h>
#include <unistd.h>
#endif

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#define NAPI_TEST_SLEEP_MS(ms) Sleep(ms)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#define NAPI_TEST_SLEEP_MS(ms) usleep((useconds_t)((ms) * 1000))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_async_work__ *napi_async_work;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;

typedef enum { napi_ok = 0 } napi_status;

typedef enum {
  napi_tsfn_release = 0,
  napi_tsfn_abort = 1,
} napi_threadsafe_function_release_mode;

typedef void (*napi_async_execute_callback)(napi_env env, void *data);
typedef void (*napi_async_complete_callback)(napi_env env, napi_status status, void *data);
typedef void (*napi_threadsafe_function_call_js)(napi_env env, napi_value js_callback, void *context,
                                                 void *data);

extern napi_status napi_create_async_work(napi_env env, napi_value async_resource,
                                          napi_value async_resource_name,
                                          napi_async_execute_callback execute,
                                          napi_async_complete_callback complete, void *data,
                                          napi_async_work *result);
extern napi_status napi_queue_async_work(napi_env env, napi_async_work work);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern int32_t node_api_module_get_api_version_v1(void);
extern napi_status napi_create_threadsafe_function(
    napi_env env, napi_value func, napi_value async_resource, napi_value async_resource_name,
    size_t max_queue_size, size_t initial_thread_count, void *thread_finalize_data,
    void (*thread_finalize_cb)(napi_env env, void *data, void *hint), void *context,
    napi_threadsafe_function_call_js call_js_cb, napi_threadsafe_function *result);
extern napi_status napi_release_threadsafe_function(napi_threadsafe_function func,
                                                    napi_threadsafe_function_release_mode mode);

static void job_execute(napi_env env, void *data) {
  (void)env;
  (void)data;
  /* Long enough that the loader's teardown runs while this callback does. */
  NAPI_TEST_SLEEP_MS(300);
  printf("p9 job execute done\n");
  fflush(stdout);
}

static void job_complete(napi_env env, napi_status status, void *data) {
  (void)env;
  (void)status;
  (void)data;
  printf("p9 job complete\n");
  fflush(stdout);
}

#ifndef _WIN32
static void *release_thread(void *arg) {
  napi_release_threadsafe_function((napi_threadsafe_function)arg, napi_tsfn_abort);
  return NULL;
}
#endif

/* Final releases still in flight when the loader tears the environment down:
 * each thread holds its function's lock while it publishes the closing wake. */
static void release_case(napi_env env, napi_value name) {
#ifndef _WIN32
  for (int i = 0; i < 64; i++) {
    napi_threadsafe_function tsfn = NULL;
    if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, NULL, NULL,
                                        &tsfn) != napi_ok)
      break;
    pthread_t thread;
    if (pthread_create(&thread, NULL, release_thread, tsfn) != 0) break;
    (void)pthread_detach(thread);
  }
  printf("p9 release spawned\n");
  fflush(stdout);
#else
  (void)env;
  (void)name;
  printf("p9 release done\n");
  fflush(stdout);
#endif
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 9; }

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value name = NULL;
  napi_create_string_utf8(env, "p9", 2, &name);
  napi_async_work work = NULL;
  if (napi_create_async_work(env, NULL, name, job_execute, job_complete, NULL, &work) == napi_ok) {
    if (napi_queue_async_work(env, work) == napi_ok) {
      printf("p9 job queued\n");
      fflush(stdout);
    }
  }
  release_case(env, name);
  return exports;
}
