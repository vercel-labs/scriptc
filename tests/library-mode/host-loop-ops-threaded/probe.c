#define _GNU_SOURCE
/* Concurrent thread-instanced host operations: each thread registers its own
 * dispatch context, repeatedly starts and synchronously settles an operation,
 * and tears its instance down while siblings do the same. */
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
extern void hlt_one(double expected);
extern double hlt_summary(void);

enum { THREADS = 6, ROUNDS = 120 };

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)payload;
  (void)len;
  uint8_t out[2] = {0, 9};
  out[0] = (uint8_t)(uintptr_t)ctx;
  (void)hlt_op_resolve(handle, out, 2);
}

static int drive(void) {
  /* The owner wake descriptor stays present for the life of the instance,
   * so "no descriptors" is not an idle test. The settlement and its
   * continuation complete within a few turns. */
  for (int i = 0; i < 20; i++) {
    int32_t st = hlt_step(-1);
    if (st < 0) return st;
  }
  return 0;
}

typedef struct {
  int id;
  int status;
} Ctx;

static void *thread_main(void *payload) {
  Ctx *ctx = payload;
  for (int round = 0; round < ROUNDS; round++) {
    if (hlt_loop_init() < 0) {
      ctx->status = 1;
      return NULL;
    }
    if (hlt_callback("echo", (void (*)(void))dispatch, (void *)(uintptr_t)ctx->id) != 0) {
      ctx->status = 2;
      return NULL;
    }
    hlt_one((double)ctx->id);
    if (drive() != 0) {
      ctx->status = 4;
      return NULL;
    }
    if (hlt_summary() != 1) {
      ctx->status = 3;
      return NULL;
    }
    if (hlt_loop_shutdown() != 0) {
      ctx->status = 5;
      return NULL;
    }
  }
  return NULL;
}

int main(void) {
  pthread_t threads[THREADS];
  Ctx ctx[THREADS];
  for (int i = 0; i < THREADS; i++) {
    ctx[i].id = i + 1;
    ctx[i].status = 0;
    if (pthread_create(&threads[i], NULL, thread_main, &ctx[i]) != 0) return 1;
  }
  int ok = 1;
  for (int i = 0; i < THREADS; i++) {
    pthread_join(threads[i], NULL);
    if (ctx[i].status != 0) ok = 0;
  }
  for (int i = 0; i < THREADS; i++) printf("t%d:%d\n", i, ctx[i].status);
  printf("%s\n", ok ? "done" : "FAILED");
  return ok ? 0 : 1;
}
