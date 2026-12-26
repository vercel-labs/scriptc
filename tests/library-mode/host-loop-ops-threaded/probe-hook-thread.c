/* The promise-allocation test hook is per-thread: a hook armed by another
 * thread must not make this instance trap before it has set up its own
 * longjmp recovery frame. */
#define _GNU_SOURCE
#include <pthread.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

extern void hlt_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern void hlt_hold_one(void);
extern void scr_test_fail_next_promise_alloc(void);

/* A two-party barrier built from mutex+cond: pthread_barrier_t is not
 * available on macOS, where this harness also runs. */
typedef struct {
  pthread_mutex_t mutex;
  pthread_cond_t cond;
  int count;
  int waiting;
  int generation;
} barrier_t;

static void barrier_init(barrier_t *barrier, int count) {
  pthread_mutex_init(&barrier->mutex, NULL);
  pthread_cond_init(&barrier->cond, NULL);
  barrier->count = count;
  barrier->waiting = 0;
  barrier->generation = 0;
}

static void barrier_wait(barrier_t *barrier) {
  pthread_mutex_lock(&barrier->mutex);
  int generation = barrier->generation;
  if (++barrier->waiting == barrier->count) {
    barrier->waiting = 0;
    barrier->generation++;
    pthread_cond_broadcast(&barrier->cond);
  } else {
    while (generation == barrier->generation)
      pthread_cond_wait(&barrier->cond, &barrier->mutex);
  }
  pthread_mutex_unlock(&barrier->mutex);
}

static barrier_t ready, armed;
static __thread jmp_buf trap_jump;
static __thread int recovery_armed;

static void pending_dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)handle;
  (void)payload;
  (void)len;
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)msg;
  (void)len;
  (void)addr;
  if (!recovery_armed) {
    /* A sibling's hook was consumed here; a longjmp would use an
     * uninitialized frame. Report the bug instead of crashing the runner. */
    printf("unarmed-trap\n");
    _exit(9);
  }
  longjmp(trap_jump, 1);
}

static void *worker(void *arg) {
  (void)arg;
  hlt_sink(sink, NULL);
  if (hlt_loop_init() < 0) return (void *)1;
  if (hlt_callback("echo", (void (*)(void))pending_dispatch, NULL) != 0) return (void *)1;
  barrier_wait(&ready); /* main arms its hook */
  barrier_wait(&armed); /* main's hook is armed and must stay on main */
  hlt_hold_one();               /* pre-fix: consumes main's process-wide hook */
  recovery_armed = 1;
  if (setjmp(trap_jump) == 0) {
    scr_test_fail_next_promise_alloc();
    hlt_hold_one(); /* this thread's own hook traps */
    return (void *)2;
  }
  return NULL;
}

int main(void) {
  barrier_init(&ready, 2);
  barrier_init(&armed, 2);
  pthread_t thread;
  if (pthread_create(&thread, NULL, worker, NULL) != 0) return 1;
  barrier_wait(&ready);
  scr_test_fail_next_promise_alloc(); /* main's hook */
  barrier_wait(&armed);
  void *status = NULL;
  if (pthread_join(thread, &status) != 0) return 2;
  int ok = status == NULL;
  printf("hook:%d\n", ok);
  return ok ? 0 : 3;
}
