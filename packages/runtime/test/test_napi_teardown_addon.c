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
#include <time.h>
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

typedef enum { napi_ok = 0, napi_closing = 16 } napi_status;

typedef enum {
  napi_tsfn_release = 0,
  napi_tsfn_abort = 1,
} napi_threadsafe_function_release_mode;

typedef enum {
  napi_tsfn_nonblocking = 0,
  napi_tsfn_blocking = 1,
} napi_threadsafe_function_call_mode;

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
extern napi_status napi_unref_threadsafe_function(napi_env env, napi_threadsafe_function func);
extern napi_status napi_release_threadsafe_function(napi_threadsafe_function func,
                                                    napi_threadsafe_function_release_mode mode);
extern napi_status napi_acquire_threadsafe_function(napi_threadsafe_function func);
extern napi_status napi_call_threadsafe_function(napi_threadsafe_function func, void *data,
                                                 napi_threadsafe_function_call_mode mode);
extern napi_status napi_delete_async_work(napi_env env, napi_async_work work);
extern napi_status napi_create_external_arraybuffer(napi_env env, void *external_data,
                                                    size_t byte_length,
                                                    void (*finalize_cb)(napi_env env, void *data,
                                                                        void *hint),
                                                    void *finalize_hint, napi_value *result);
typedef struct napi_handle_scope__ *napi_handle_scope;
extern napi_status node_api_create_external_sharedarraybuffer(napi_env env, void *external_data,
                                                               size_t byte_length,
                                                               void (*finalize_cb)(napi_env env,
                                                                                   void *data,
                                                                                   void *hint),
                                                               void *finalize_hint,
                                                               napi_value *result);
extern napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result);
extern napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value value);
extern napi_status napi_add_env_cleanup_hook(napi_env env, void (*fun)(void *arg), void *arg);
extern napi_status napi_set_instance_data(napi_env env, void *data,
                                          void (*finalize_cb)(napi_env env, void *data,
                                                              void *hint),
                                          void *finalize_hint);
typedef struct napi_ref__ *napi_ref;
typedef struct {
  uint64_t lower;
  uint64_t upper;
} napi_type_tag;
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_type_tag_object(napi_env env, napi_value js_object,
                                        const napi_type_tag *type_tag);
extern napi_status napi_create_reference(napi_env env, napi_value value, uint32_t initial_refcount,
                                         napi_ref *result);
extern napi_status napi_create_arraybuffer(napi_env env, size_t byte_length, void **data,
                                           napi_value *result);
extern napi_status napi_wrap(napi_env env, napi_value js_object, void *native_object,
                             void (*finalize_cb)(napi_env env, void *data, void *hint),
                             void *finalize_hint, napi_ref *result);
extern napi_status napi_delete_reference(napi_env env, napi_ref ref);
extern napi_status napi_add_finalizer(napi_env env, napi_value js_object, void *finalize_data,
                                      void (*finalize_cb)(napi_env env, void *data, void *hint),
                                      void *finalize_hint, napi_ref *result);

/* A threadsafe-function producer that the shutdown meets blocked on a full
 * queue: it can only return once the function closes. */
static volatile int tsfn_producer_status = -1;
static volatile int tsfn_undelivered = 0;

static void tsfn_call_js(napi_env env, napi_value js_callback, void *context, void *data) {
  (void)js_callback;
  (void)context;
  (void)data;
  /* Undelivered items arrive with a NULL env at shutdown. */
  if (env == NULL) tsfn_undelivered++;
}

static void tsfn_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p9 tsfn finalize undelivered=%d closing=%d\n", tsfn_undelivered,
         tsfn_producer_status == napi_closing ? 1 : 0);
  fflush(stdout);
}

static void tsfn_producer_execute(napi_env env, void *data) {
  (void)env;
  tsfn_producer_status = napi_call_threadsafe_function((napi_threadsafe_function)data, NULL, 1);
}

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

/* The abort case of napi-teardown.test.ts, driven by the host's own event
 * loop: one producer acquires the function and calls it from an async work,
 * a second async work aborts it first. The abort closes the function and
 * rejects what comes after it, and the function itself stays allocated until
 * the producer releases it, which is what the loop does next. A run that
 * frees at the abort makes the producer's call touch memory that is gone. */
#ifndef _WIN32
static napi_threadsafe_function abort_tsfn;
/* The holder does not sleep: it waits on this condition, which the finalize
 * callback signals. A run that frees the function at the abort signals it
 * from the loop before the holder's call, and the holder reports that. */
static pthread_mutex_t abort_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t abort_cv = PTHREAD_COND_INITIALIZER;
static int abort_finalized;

static void abort_wait_for_finalize(int cap_ms) {
  struct timespec deadline;
  clock_gettime(CLOCK_REALTIME, &deadline);
  deadline.tv_sec += cap_ms / 1000;
  deadline.tv_nsec += (long)(cap_ms % 1000) * 1000000L;
  if (deadline.tv_nsec >= 1000000000L) {
    deadline.tv_sec += 1;
    deadline.tv_nsec -= 1000000000L;
  }
  pthread_mutex_lock(&abort_mu);
  while (!abort_finalized) {
    if (pthread_cond_timedwait(&abort_cv, &abort_mu, &deadline) != 0) break;
  }
  pthread_mutex_unlock(&abort_mu);
}

static void abort_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p10 finalize\n");
  fflush(stdout);
  pthread_mutex_lock(&abort_mu);
  abort_finalized = 1;
  pthread_cond_broadcast(&abort_cv);
  pthread_mutex_unlock(&abort_mu);
}

static void abort_call_js(napi_env env, napi_value js_cb, void *context, void *data) {
  (void)env;
  (void)js_cb;
  (void)context;
  (void)data;
}

static void abort_work_complete(napi_env env, napi_status status, void *data) {
  (void)status;
  napi_delete_async_work(env, (napi_async_work)data);
}

static void abort_holder_execute(napi_env env, void *data) {
  (void)env;
  (void)data;
  /* The abort runs first, on the producer's thread. This thread waits for
   * the function to be finalized, or for the cap when the function stays
   * allocated: a run that frees it at the abort finalizes it here, before
   * the call below. */
  abort_wait_for_finalize(1500);
  pthread_mutex_lock(&abort_mu);
  int seen = abort_finalized;
  pthread_mutex_unlock(&abort_mu);
  napi_status called = napi_call_threadsafe_function(abort_tsfn, NULL, napi_tsfn_nonblocking);
  printf("p10 call %s seen_finalize=%d\n", called == napi_ok ? "ok" : "closing", seen);
  fflush(stdout);
  /* napi_closing: the thread stops using the function and never releases its
   * thread reference. The function still finalizes once the queue drains,
   * which is what this holder waits for next. */
  if (called == napi_closing) abort_wait_for_finalize(1500);
  pthread_mutex_lock(&abort_mu);
  int finalized_after = abort_finalized;
  pthread_mutex_unlock(&abort_mu);
  printf("p10 finalized_after %d\n", finalized_after);
  fflush(stdout);
}

static void abort_producer_execute(napi_env env, void *data) {
  (void)env;
  (void)data;
  NAPI_TEST_SLEEP_MS(20);
  napi_status aborted = napi_release_threadsafe_function(abort_tsfn, napi_tsfn_abort);
  /* The release published its wake before it returned: the holder waits for
   * the loop's answer, never for a clock. */
  printf("p10 abort %s\n", aborted == napi_ok ? "ok" : "closing");
  fflush(stdout);
}

/* The queued-abort case: one item is queued and the producer's own release
 * aborts the function before the loop runs. The abort drops the item to
 * call_js with a NULL env and finishes the function in the same turn; a drain
 * that read the queue before the abort emptied it would leave the function
 * allocated, with nothing reffed and no wakeup left to finalize it. */
static napi_threadsafe_function queued_abort_tsfn;

static void queued_abort_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p11 finalize\n");
  fflush(stdout);
}

static void queued_abort_call_js(napi_env env, napi_value js_cb, void *context, void *data) {
  (void)js_cb;
  (void)context;
  (void)data;
  if (env == NULL) {
    printf("p11 dropped\n");
    fflush(stdout);
  }
}

/* The turn after the drain: a slow job keeps the loop alive long enough for
 * the finalize's placement to show. It runs after the queued item is dropped,
 * so a finalize that waits for the loop's stop prints behind it. */
static void queued_abort_job_execute(napi_env env, void *data) {
  (void)env;
  (void)data;
  NAPI_TEST_SLEEP_MS(200);
}

static void queued_abort_job_complete(napi_env env, napi_status status, void *data) {
  (void)status;
  printf("p11 tick\n");
  fflush(stdout);
  napi_delete_async_work(env, (napi_async_work)data);
}

static void queued_abort_case(napi_env env, napi_value name) {
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 4, 1, NULL, queued_abort_finalize,
                                      NULL, queued_abort_call_js,
                                      &queued_abort_tsfn) != napi_ok) {
    printf("p11 create failed\n");
    fflush(stdout);
    return;
  }
  if (napi_acquire_threadsafe_function(queued_abort_tsfn) != napi_ok) {
    printf("p11 acquire failed\n");
    fflush(stdout);
    return;
  }
  if (napi_call_threadsafe_function(queued_abort_tsfn, NULL, napi_tsfn_nonblocking) != napi_ok) {
    printf("p11 call failed\n");
    fflush(stdout);
  }
  printf("p11 queued\n");
  fflush(stdout);
  /* Unref'd, the function keeps the loop from turning again on its own: the
   * turn that drops the item is the last work the process has. */
  if (napi_unref_threadsafe_function(env, queued_abort_tsfn) != napi_ok) {
    printf("p11 unref failed\n");
    fflush(stdout);
  }
  napi_status aborted = napi_release_threadsafe_function(queued_abort_tsfn, napi_tsfn_abort);
  printf("p11 abort %s\n", aborted == napi_ok ? "ok" : "closing");
  fflush(stdout);
  napi_async_work job = NULL;
  if (napi_create_async_work(env, NULL, name, queued_abort_job_execute,
                             queued_abort_job_complete, NULL, &job) == napi_ok) {
    if (napi_queue_async_work(env, job) != napi_ok) {
      printf("p11 job failed\n");
      fflush(stdout);
    }
  }
  /* The create's own thread reference: with it released, the only work the
   * function has left is the item the abort drains. */
  if (aborted == napi_ok) {
    napi_status released = napi_release_threadsafe_function(queued_abort_tsfn, napi_tsfn_release);
    printf("p11 release %s\n", released == napi_ok ? "ok" : "closing");
    fflush(stdout);
  }
}

static void abort_case(napi_env env, napi_value name) {
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, abort_finalize, NULL,
                                      abort_call_js, &abort_tsfn) != napi_ok) {
    printf("p10 create failed\n");
    fflush(stdout);
    return;
  }
  if (napi_acquire_threadsafe_function(abort_tsfn) != napi_ok) {
    printf("p10 acquire failed\n");
    fflush(stdout);
    return;
  }
  napi_async_work holder = NULL, producer = NULL;
  if (napi_create_async_work(env, NULL, name, abort_holder_execute, abort_work_complete, NULL,
                             &holder) != napi_ok ||
      napi_create_async_work(env, NULL, name, abort_producer_execute, abort_work_complete, NULL,
                             &producer) != napi_ok) {
    printf("p10 work failed\n");
    fflush(stdout);
    return;
  }
  /* The producer is queued first so the pool runs the abort while the
   * holder is still sleeping in its work. */
  if (napi_queue_async_work(env, producer) != napi_ok || napi_queue_async_work(env, holder) != napi_ok) {
    printf("p10 queue failed\n");
    fflush(stdout);
    return;
  }
  printf("p10 started\n");
  fflush(stdout);
}
/* A burst: 1,000 calls queued before the loop starts. Every delivery has to
 * be followed by another turn, not by a wait for an unrelated wake, so the
 * host measures the loop run below. */
static int burst_delivered = 0;
static napi_threadsafe_function burst_tsfn = NULL;

static void burst_call_js(napi_env env, napi_value js_callback, void *context, void *data) {
  (void)env;
  (void)js_callback;
  (void)context;
  (void)data;
  burst_delivered++;
  if (burst_delivered == 1000) {
    printf("p13 delivered 1000\n");
    fflush(stdout);
    /* The addon's last reference goes once the last item arrived: the loop
     * has nothing left and returns. */
    napi_release_threadsafe_function(burst_tsfn, 0);
  }
}

static void burst_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
}

static void burst_case(napi_env env, napi_value name) {
  burst_delivered = 0;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, burst_finalize, NULL,
                                      burst_call_js, &burst_tsfn) != napi_ok) {
    printf("p13 create failed\n");
    fflush(stdout);
    return;
  }
  for (int i = 0; i < 1000; i++) {
    if (napi_call_threadsafe_function(burst_tsfn, NULL, 0) != napi_ok) {
      printf("p13 queue failed at %d\n", i);
      fflush(stdout);
      return;
    }
  }
  printf("p13 queued\n");
  fflush(stdout);
}

/* The addon keeps an unref'd threadsafe function and releases it from its
 * environment cleanup hook, which runs after the loop stopped. The function
 * must still be allocated when the hook runs, and freed only after it. */
static void hook_release_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p12 finalize\n");
  fflush(stdout);
}

static void hook_release_cleanup(void *arg) {
  napi_threadsafe_function tsfn = (napi_threadsafe_function)arg;
  printf("p12 released from cleanup hook\n");
  fflush(stdout);
  napi_release_threadsafe_function(tsfn, 0);
}

/* The addon's state, freed by its instance data finalizer: the threadsafe
 * function's finalize callback runs before it, so that state is still there. */
static void hook_instance_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p12 instance data finalized\n");
  fflush(stdout);
}

static void hook_release_case(napi_env env, napi_value name) {
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, hook_release_finalize,
                                      NULL, tsfn_call_js, &tsfn) != napi_ok) {
    printf("p12 create failed\n");
    fflush(stdout);
    return;
  }
  if (napi_set_instance_data(env, NULL, hook_instance_finalize, NULL) != napi_ok) {
    printf("p12 instance data failed\n");
    fflush(stdout);
    return;
  }
  if (napi_unref_threadsafe_function(env, tsfn) != napi_ok ||
      napi_add_env_cleanup_hook(env, hook_release_cleanup, tsfn) != napi_ok) {
    printf("p12 hook failed\n");
    fflush(stdout);
    return;
  }
  printf("p12 tsfn ready\n");
  fflush(stdout);
}
#endif

#ifndef _WIN32
/* A producer of the addon's own that outlives the loop: the function is
 * unref'd, so the loop returns at once, and the thread calls and releases it
 * well after teardown started. The instance data's finalizer keeps the
 * process in teardown long enough for that to happen, so a run that frees the
 * function without waiting out its producers touches freed memory here. */
static int outside_call_closing;

static void outside_instance_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  NAPI_TEST_SLEEP_MS(300);
  printf("p14 instance finalize closing_call=%d\n", outside_call_closing);
  fflush(stdout);
}

static void *outside_producer(void *arg) {
  napi_threadsafe_function tsfn = (napi_threadsafe_function)arg;
  NAPI_TEST_SLEEP_MS(200);
  napi_status called = napi_call_threadsafe_function(tsfn, NULL, napi_tsfn_nonblocking);
  /* A refused call spends this thread's reference: the producer neither calls
   * again nor releases, the way a conforming addon behaves after napi_closing.
   * Teardown must still finish, and must not free the function while this
   * call is inside it. */
  if (called == napi_closing) outside_call_closing = 1;
  return NULL;
}

static void outside_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p14 tsfn finalize\n");
  fflush(stdout);
}

static void outside_case(napi_env env, napi_value name) {
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 4, 1, NULL, outside_finalize, NULL,
                                      tsfn_call_js, &tsfn) != napi_ok) {
    printf("p14 create failed\n");
    fflush(stdout);
    return;
  }
  if (napi_set_instance_data(env, NULL, outside_instance_finalize, NULL) != napi_ok) {
    printf("p14 instance data failed\n");
    fflush(stdout);
    return;
  }
  pthread_t thread;
  if (pthread_create(&thread, NULL, outside_producer, tsfn) != 0) {
    printf("p14 spawn failed\n");
    fflush(stdout);
    return;
  }
  (void)pthread_detach(thread);
  printf("p14 producer started\n");
  fflush(stdout);
}
#endif

/* A large batch of external shared buffers, all alive at once, then dropped:
 * each store's deleter must find its own finalizers without walking every
 * store's, so the batch is linear in its size. */
static int shared_batch_disposed;

static void wrapper_batch_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  free(data);
}

static void shared_batch_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  shared_batch_disposed++;
  free(data);
}

static void shared_batch_case(napi_env env, napi_value name) {
  (void)name;
  enum { COUNT = 20000 };
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  for (int i = 0; i < COUNT; i++) {
    void *storage = malloc(4);
    napi_value sab = NULL;
    if (storage == NULL ||
        node_api_create_external_sharedarraybuffer(env, storage, 4, shared_batch_finalize, NULL,
                                                   &sab) != napi_ok) {
      free(storage);
      break;
    }
  }
  struct timespec start, end;
  clock_gettime(CLOCK_MONOTONIC, &start);
  napi_close_handle_scope(env, scope);
  clock_gettime(CLOCK_MONOTONIC, &end);
  double elapsed = (double)(end.tv_sec - start.tv_sec) * 1000.0 +
                   (double)(end.tv_nsec - start.tv_nsec) / 1000000.0;
  printf("p16 shared disposed=%d elapsed_ms=%.0f\n", shared_batch_disposed, elapsed);
  fflush(stdout);

  /* The same batch of plain external buffers, whose registry is already keyed
   * by the wrapper's address. */
  napi_handle_scope wrappers = NULL;
  if (napi_open_handle_scope(env, &wrappers) != napi_ok) return;
  for (int i = 0; i < COUNT; i++) {
    void *storage = malloc(4);
    napi_value ab = NULL;
    if (storage == NULL ||
        napi_create_external_arraybuffer(env, storage, 4, wrapper_batch_finalize, NULL, &ab) != napi_ok) {
      free(storage);
      break;
    }
  }
  clock_gettime(CLOCK_MONOTONIC, &start);
  napi_close_handle_scope(env, wrappers);
  clock_gettime(CLOCK_MONOTONIC, &end);
  elapsed = (double)(end.tv_sec - start.tv_sec) * 1000.0 +
            (double)(end.tv_nsec - start.tv_nsec) / 1000000.0;
  printf("p16 wrapper disposed=20000 elapsed_ms=%.0f\n", elapsed);
  fflush(stdout);
}

/* The identity indexes at size: a batch of tagged and wrapped objects, and a
 * batch of weak references whose targets all die together. Both are found by
 * the address the record or reference belongs to, so each batch is linear in
 * its length; a lookup that walks a registry of every record costs the
 * batch's length per object, and the weak-clear hook would run over every
 * reference for every object. */
static void tagged_batch_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
}

static void tagged_batch_case(napi_env env) {
  enum { COUNT = 20000 };
  napi_type_tag tag = { UINT64_C(0x0000000000000001), UINT64_C(0x0000000000000002) };
  napi_value objects[COUNT];
  napi_ref refs[COUNT];
  size_t made = 0;
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  for (; made < COUNT; made++) {
    if (napi_create_object(env, &objects[made]) != napi_ok) break;
    if (napi_type_tag_object(env, objects[made], &tag) != napi_ok) break;
    if (napi_wrap(env, objects[made], NULL, tagged_batch_finalize, NULL, NULL) != napi_ok) break;
    refs[made] = NULL;
    if (napi_create_reference(env, objects[made], 0, &refs[made]) != napi_ok) break;
  }
  struct timespec start, end;
  clock_gettime(CLOCK_MONOTONIC, &start);
  napi_close_handle_scope(env, scope);
  clock_gettime(CLOCK_MONOTONIC, &end);
  double elapsed = (double)(end.tv_sec - start.tv_sec) * 1000.0 +
                   (double)(end.tv_nsec - start.tv_nsec) / 1000000.0;
  printf("p18 tagged disposed=%zu elapsed_ms=%.0f\n", made, elapsed);
  fflush(stdout);
  /* The weak references answer nothing now: their targets are gone. */
  for (size_t i = 0; i < made; i++)
    if (refs[i] != NULL) napi_delete_reference(env, refs[i]);
}

static void weak_batch_case(napi_env env) {
  enum { COUNT = 20000 };
  napi_value objects[COUNT];
  napi_ref refs[COUNT];
  size_t made = 0;
  napi_handle_scope scope = NULL;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  for (; made < COUNT; made++) {
    if (napi_create_object(env, &objects[made]) != napi_ok) break;
    refs[made] = NULL;
    if (napi_create_reference(env, objects[made], 0, &refs[made]) != napi_ok) break;
  }
  struct timespec start, end;
  clock_gettime(CLOCK_MONOTONIC, &start);
  napi_close_handle_scope(env, scope);
  clock_gettime(CLOCK_MONOTONIC, &end);
  double elapsed = (double)(end.tv_sec - start.tv_sec) * 1000.0 +
                   (double)(end.tv_nsec - start.tv_nsec) / 1000000.0;
  printf("p19 weak cleared=%zu elapsed_ms=%.0f\n", made, elapsed);
  fflush(stdout);
  for (size_t i = 0; i < made; i++)
    if (refs[i] != NULL) napi_delete_reference(env, refs[i]);
}

/* An external buffer whose storage an environment cleanup hook reads: the
 * hook runs before the finalizer that frees the storage, as in Node, where the
 * cleanup hooks run before the remaining handles are collected. */
static void ext_order_hook(void *arg) {
  int *value = (int *)arg;
  printf("p15 hook value=%d\n", *value);
  fflush(stdout);
}

static void ext_order_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  int *value = (int *)data;
  printf("p15 finalize value=%d\n", *value);
  fflush(stdout);
  free(value);
}

static void ext_order_case(napi_env env, napi_value name, napi_value exports) {
  (void)name;
  int *storage = (int *)malloc(sizeof *storage);
  if (storage == NULL) return;
  *storage = 7;
  napi_value ext = NULL;
  if (napi_create_external_arraybuffer(env, storage, sizeof *storage, ext_order_finalize, NULL,
                                       &ext) != napi_ok ||
      napi_set_named_property(env, exports, "extbuf", ext) != napi_ok ||
      napi_add_env_cleanup_hook(env, ext_order_hook, storage) != napi_ok) {
    free(storage);
    printf("p15 setup failed\n");
    fflush(stdout);
    return;
  }
  printf("p15 registered\n");
  fflush(stdout);
}

/* Buffer records at teardown: each wrap follows an ArrayBuffer's storage, and
 * the strong references the addon keeps are the storages' last owners. The
 * object finalizer below drops them while the teardown is running its object
 * finalizers, so each storage dies then. Its record must leave the storage's
 * list as it goes: a record left behind points at freed storage, and the
 * teardown's drain of the storage list follows it a second time (a double
 * free the sanitizer lane catches). */
static int g_buffer_records;
static int g_buffer_finalizers;
static napi_ref g_buffer_refs[4];

static void buffer_record_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  free(data);
  g_buffer_finalizers++;
}

static void buffer_refs_release(napi_env env, void *data, void *hint) {
  (void)data;
  (void)hint;
  for (size_t i = 0; i < sizeof g_buffer_refs / sizeof g_buffer_refs[0]; i++) {
    if (g_buffer_refs[i] == NULL) continue;
    napi_delete_reference(env, g_buffer_refs[i]);
    g_buffer_refs[i] = NULL;
  }
}

/* Runs after the dropper: a storage that dies with its last box runs its
 * record right there, so every buffer's finalizer has run by now. A storage
 * hook disabled at that point leaves the record for the teardown's drain, and
 * this count is 0. */
static void buffer_report_after_drop(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p17 after-drop buffers=%d\n", g_buffer_finalizers);
  fflush(stdout);
}

/* The instance data's finalizer runs last in the teardown, after every record
 * has had its callback, so it reports what actually ran. */
static void buffer_report_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p17 records=%d finalizers=%d\n", g_buffer_records, g_buffer_finalizers);
  fflush(stdout);
}

static void buffer_record_case(napi_env env, napi_value exports) {
  napi_value reporter = NULL;
  napi_value dropper = NULL;
  /* Filed first, so the dropper (filed second, at the list's head) runs
   * before it and this one observes what the drop did. */
  if (napi_create_object(env, &reporter) != napi_ok) return;
  if (napi_add_finalizer(env, reporter, NULL, buffer_report_after_drop, NULL, NULL) != napi_ok)
    return;
  if (napi_set_named_property(env, exports, "bufferReporter", reporter) != napi_ok) return;
  if (napi_create_object(env, &dropper) != napi_ok) return;
  for (size_t i = 0; i < sizeof g_buffer_refs / sizeof g_buffer_refs[0]; i++) {
    int *block = (int *)malloc(sizeof *block);
    if (block == NULL) return;
    *block = (int)i;
    napi_value ab = NULL;
    if (napi_create_arraybuffer(env, sizeof *block, NULL, &ab) != napi_ok) {
      free(block);
      return;
    }
    /* The wrap follows the buffer's storage: its callback runs when the last
     * box and view over that storage are gone. */
    if (napi_wrap(env, ab, block, buffer_record_finalize, NULL, NULL) != napi_ok) {
      free(block);
      return;
    }
    if (napi_create_reference(env, ab, 1, &g_buffer_refs[i]) != napi_ok) return;
    g_buffer_records++;
  }
  if (napi_add_finalizer(env, dropper, NULL, buffer_refs_release, NULL, NULL) != napi_ok) return;
  if (napi_set_named_property(env, exports, "bufferDropper", dropper) != napi_ok) return;
  if (napi_set_instance_data(env, NULL, buffer_report_finalize, NULL) != napi_ok) return;
  printf("p17 registered=%d\n", g_buffer_records);
  fflush(stdout);
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 9; }

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value name = NULL;
  napi_create_string_utf8(env, "p9", 2, &name);
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tsfn-abort") == 0) {
#ifndef _WIN32
    abort_case(env, name);
#endif
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tsfn-burst") == 0) {
#ifndef _WIN32
    burst_case(env, name);
#endif
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tsfn-hook-release") == 0) {
#ifndef _WIN32
    hook_release_case(env, name);
#endif
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "shared-batch") == 0) {
    shared_batch_case(env, name);
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "ext-order") == 0) {
    ext_order_case(env, name, exports);
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tagged-batch") == 0) {
    tagged_batch_case(env);
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "weak-batch") == 0) {
    weak_batch_case(env);
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "buffer-record") == 0) {
    buffer_record_case(env, exports);
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tsfn-outside") == 0) {
#ifndef _WIN32
    outside_case(env, name);
#endif
    return exports;
  }
  if (getenv("NAPI_FIXTURE_MODE") != NULL &&
      strcmp(getenv("NAPI_FIXTURE_MODE"), "tsfn-abort-queued") == 0) {
#ifndef _WIN32
    queued_abort_case(env, name);
#endif
    return exports;
  }
  napi_async_work work = NULL;
  if (napi_create_async_work(env, NULL, name, job_execute, job_complete, NULL, &work) == napi_ok) {
    if (napi_queue_async_work(env, work) == napi_ok) {
      printf("p9 job queued\n");
      fflush(stdout);
    }
  }
  /* One item fills the queue, and the producer blocks on the next one. */
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 1, 1, NULL, tsfn_finalize, NULL,
                                      tsfn_call_js, &tsfn) == napi_ok) {
    if (napi_call_threadsafe_function(tsfn, NULL, 0) == napi_ok) {
      napi_async_work producer = NULL;
      if (napi_create_async_work(env, NULL, name, tsfn_producer_execute, NULL, tsfn, &producer) ==
          napi_ok) {
        if (napi_queue_async_work(env, producer) == napi_ok) {
          printf("p9 tsfn queued\n");
          fflush(stdout);
        }
      }
    }
  }
  release_case(env, name);
  return exports;
}
