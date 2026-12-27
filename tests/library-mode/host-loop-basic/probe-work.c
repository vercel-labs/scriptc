/* Host-loop P1 fix probe: a worker job in flight is liveness, not runnable
 * work. loop_step(-1) must return IDLE immediately (no turn spinning), and
 * the host must wake through the pool's fd when the job publishes. */
#define _GNU_SOURCE
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

extern int32_t hl_loop_init(void);
extern int32_t hl_loop_step(double budget_ms);
extern int32_t hl_loop_next_deadline(double *out_ms);
extern int32_t hl_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hl_loop_shutdown(void);
typedef void (*ScrWorkFn)(void *);
extern void scr_work_submit(void *payload, ScrWorkFn work, ScrWorkFn after, ScrWorkFn destroy);

static int after_ran = 0;

static void work(void *payload) {
  (void)payload;
  struct timespec ts = {0, 200 * 1000 * 1000}; /* 200 ms: in flight across step */
  (void)nanosleep(&ts, NULL);
}

static void after(void *payload) {
  (void)payload;
  after_ran = 1;
}

static void destroy(void *payload) { free(payload); }

static double ms_between(const struct timespec *a, const struct timespec *b) {
  return (double)(b->tv_sec - a->tv_sec) * 1000.0 + (double)(b->tv_nsec - a->tv_nsec) / 1e6;
}

int main(void) {
  if (hl_loop_init() < 0) return 1;
  void *payload = malloc(1);
  if (payload == NULL) return 1;
  scr_work_submit(payload, work, after, destroy);

  struct timespec wall0, wall1, cpu0, cpu1;
  clock_gettime(CLOCK_MONOTONIC, &wall0);
  clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &cpu0);
  int32_t st = hl_loop_step(-1);
  clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &cpu1);
  clock_gettime(CLOCK_MONOTONIC, &wall1);
  printf("idle-step:%d\n", (int)st);
  long step_ms = (long)ms_between(&wall0, &wall1);
  long cpu_ms = (long)ms_between(&cpu0, &cpu1);
  printf("step-ms:%ld\n", step_ms);
  printf("cpu-ms:%ld\n", cpu_ms);

  double dl = 0;
  int32_t ds = hl_loop_next_deadline(&dl);
  printf("deadline-status:%d\n", (int)ds);
  printf("deadline-ms:%d\n", (int)dl);

  int32_t raw[4];
  size_t nfds = 0;
  if (hl_loop_poll_fds(raw, 4, &nfds) < 0) return 2;
  printf("fds:%d\n", (int)nfds);
  if (nfds != 1) return 3;
  struct pollfd pfd = {raw[0], POLLIN, 0};
  int woke = poll(&pfd, 1, 5000);
  printf("woke:%d\n", woke > 0 ? 1 : 0);
  if (hl_loop_step(-1) < 0) return 4;
  printf("after:%d\n", after_ran);
  if (hl_loop_shutdown() != 0) return 5;
  printf("done\n");
  return after_ran == 1 ? 0 : 6;
}
