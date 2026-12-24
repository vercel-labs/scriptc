/* A poisoned instance must release the host-operation capacity it reserved:
 * the host may abandon it without a loop_shutdown, and the settlement
 * registry is process-wide. Four poisoned instances reserve the whole
 * table; a healthy instance must still get a slot afterwards. */
#include <pthread.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>

extern void hlt_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern int32_t hlt_step(double budget_ms);
extern int32_t hlt_loop_shutdown(void);
extern int32_t hlt_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern void hlt_hold_one(void);
extern void hlt_hold_all(void);
extern void hlt_take_capacity(void);
extern double hlt_capacity_result(void);
extern void scr_test_fail_next_promise_alloc(void);

enum { POISON_THREADS = 4 };

static __thread jmp_buf trap_jump;

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)msg;
  (void)len;
  (void)addr;
  longjmp(trap_jump, 1);
}

/* The poison workers never settle: their reservations stay pending until
 * the instance is poisoned. */
static void pending_dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)handle;
  (void)payload;
  (void)len;
}

/* The healthy instance settles immediately so its await completes. */
static void resolving_dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  (void)hlt_op_resolve(handle, NULL, 0);
}

static void *poison_worker(void *arg) {
  (void)arg;
  hlt_sink(sink, NULL);
  if (hlt_loop_init() < 0) return (void *)1;
  if (hlt_callback("echo", (void (*)(void))pending_dispatch, NULL) != 0) return (void *)1;
  hlt_hold_all();
  if (setjmp(trap_jump) == 0) {
    scr_test_fail_next_promise_alloc();
    hlt_hold_one(); /* allocation traps -> sink longjmp -> instance poisoned */
    return (void *)2;
  }
  /* Poisoned and deliberately abandoned: no loop_shutdown, as a host that
   * longjmped out of the trap would leave it. */
  return NULL;
}

int main(void) {
  pthread_t threads[POISON_THREADS];
  for (int i = 0; i < POISON_THREADS; i++) {
    if (pthread_create(&threads[i], NULL, poison_worker, NULL) != 0) return 1;
  }
  for (int i = 0; i < POISON_THREADS; i++) {
    void *status = NULL;
    if (pthread_join(threads[i], &status) != 0 || status != NULL) return 2;
  }

  hlt_sink(sink, NULL);
  if (hlt_loop_init() < 0) return 3;
  if (hlt_callback("echo", (void (*)(void))resolving_dispatch, NULL) != 0) return 4;
  hlt_take_capacity();
  for (int i = 0; i < 40 && hlt_capacity_result() == 0; i++) {
    if (hlt_step(-1) < 0) return 5;
  }
  int ok = hlt_capacity_result() == 1;
  if (hlt_loop_shutdown() != 0) return 6;
  printf("capacity:%d\n", ok);
  return ok ? 0 : 7;
}
