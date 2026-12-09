#define _GNU_SOURCE
/* Concurrent thread-instanced host operations: each thread repeatedly
 * creates an operation, settles it from the shared dispatch, and tears its
 * instance down. The operation table and owner list are process-wide. */
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern int32_t hlt_step(double budget_ms);
extern int32_t hlt_next_deadline(double *out_ms);
extern int32_t hlt_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hlt_loop_shutdown(void);
extern int32_t hlt_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern void hlt_one(void);
extern double hlt_summary(void);

enum { THREADS = 6, ROUNDS = 150 };

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  const uint8_t out[2] = {9, 9};
  (void)hlt_op_resolve(handle, out, 2);
}

static int drive(void) {
  for (int i = 0; i < 20000; i++) {
    int32_t st = hlt_step(-1);
    if (st < 0) return st;
    size_t nfds = 0;
    int32_t raw[4];
    if (hlt_poll_fds(raw, 4, &nfds) < 0) return -20;
    double dl = -1;
    if (hlt_next_deadline(&dl) < 0) return -21;
    if (st == 0 && dl < 0 && nfds == 0) return 0;
    struct pollfd pfds[4];
    size_t n = nfds < 4 ? nfds : 4;
    for (size_t k = 0; k < n; k++) {
      pfds[k].fd = raw[k];
      pfds[k].events = POLLIN;
      pfds[k].revents = 0;
    }
    int timeout = dl < 0 ? -1 : (dl > 2147483647.0 ? 2147483647 : (int)(dl + 0.999));
    (void)poll(pfds, n, timeout);
  }
  return -30;
}

static void *worker(void *payload) {
  int *status = payload;
  for (int round = 0; round < ROUNDS; round++) {
    if (hlt_loop_init() < 0) {
      *status = 1;
      return NULL;
    }
    /* The dispatch settles each operation synchronously; the slot claim and
     * completion queue are what race across threads. Shutdown drains the
     * unresolved promises. */
    for (int i = 0; i < 20; i++) hlt_one();
    if (hlt_loop_shutdown() != 0) {
      *status = 4;
      return NULL;
    }
  }
  return NULL;
}

int main(void) {
  if (hlt_callback("echo", (void (*)(void))dispatch, NULL) != 0) return 1;
  pthread_t threads[THREADS];
  int status[THREADS];
  memset(status, 0, sizeof status);
  for (int i = 0; i < THREADS; i++)
    if (pthread_create(&threads[i], NULL, worker, &status[i]) != 0) return 2;
  int ok = 1;
  for (int i = 0; i < THREADS; i++) {
    pthread_join(threads[i], NULL);
    if (status[i] != 0) ok = 0;
  }
  for (int i = 0; i < THREADS; i++) printf("t%d:%d\n", i, status[i]);
  printf("%s\n", ok ? "done" : "FAILED");
  return ok ? 0 : 1;
}
