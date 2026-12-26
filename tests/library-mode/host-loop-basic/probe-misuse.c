/* Host-loop P1 misuse matrix: every documented refusal returns its status
 * code, never a crash or leak. */
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>

extern int32_t hl_loop_init(void);
extern int32_t hl_loop_step(double budget_ms);
extern int32_t hl_loop_next_deadline(double *out_ms);
extern int32_t hl_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hl_loop_shutdown(void);

static int32_t from_other_thread;

static void *other(void *arg) {
  (void)arg;
  from_other_thread = hl_loop_step(0);
  return NULL;
}

int main(void) {
  double dl = 0;
  size_t n = 0;
  int32_t fd = -1;
  printf("before-init-step:%d\n", (int)hl_loop_step(0));
  printf("before-init-deadline:%d\n", (int)hl_loop_next_deadline(&dl));
  printf("init:%d\n", (int)hl_loop_init());
  printf("nan-budget:%d\n", (int)hl_loop_step(NAN));
  printf("inf-budget:%d\n", (int)hl_loop_step(INFINITY));
  printf("null-deadline:%d\n", (int)hl_loop_next_deadline(NULL));
  printf("cap-with-null-buf:%d\n", (int)hl_loop_poll_fds(NULL, 1, &n));
  printf("null-out-count:%d\n", (int)hl_loop_poll_fds(&fd, 1, NULL));
  pthread_t t;
  pthread_create(&t, NULL, other, NULL);
  pthread_join(t, NULL);
  printf("wrong-thread:%d\n", (int)from_other_thread);
  printf("shutdown:%d\n", (int)hl_loop_shutdown());
  printf("shutdown-again:%d\n", (int)hl_loop_shutdown());
  printf("after-shutdown-step:%d\n", (int)hl_loop_step(0));
  printf("after-shutdown-deadline:%d\n", (int)hl_loop_next_deadline(&dl));
  printf("reinit:%d\n", (int)hl_loop_init());
  printf("final-shutdown:%d\n", (int)hl_loop_shutdown());
  return 0;
}
