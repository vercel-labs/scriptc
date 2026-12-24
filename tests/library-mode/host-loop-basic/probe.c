/* Host-loop P1 probe: the embedder owns the thread, drives complete turns
 * with loop_step, and waits on its own timeout using next_deadline. No
 * runtime sleep, poll, or fd of its own participates. */
#include <math.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void hl_init(void);
extern void hl_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hl_loop_init(void);
extern int32_t hl_loop_step(double budget_ms);
extern int32_t hl_loop_next_deadline(double *out_ms);
extern int32_t hl_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hl_loop_shutdown(void);
extern void hl_start(void);
extern void hl_drain(void);
extern void hl_later(void);
extern void hl_refresh(void);
extern void hl_stuck(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
}

/* Drain runnable work and wait out timer deadlines; stop when the pump has
 * nothing runnable and no deadline/watch fd. */
static int drive(void) {
  for (int i = 0; i < 1000; i++) {
    int32_t st = hl_loop_step(-1);
    if (st < 0) return st;
    hl_drain();
    size_t nfds = 0;
    if (hl_loop_poll_fds(NULL, 0, &nfds) < 0) return -20;
    double dl = -1;
    int32_t ds = hl_loop_next_deadline(&dl);
    if (ds < 0) return ds;
    if (st == 0 && dl < 0 && nfds == 0) return 0;
    if (dl > 0) {
      int ms = (int)(dl + 0.999);
      (void)poll(NULL, 0, ms);
    }
  }
  return -30;
}

int main(void) {
  hl_set_panic_sink(sink, NULL);
  int32_t st = hl_loop_init();
  printf("init:%d\n", (int)st);
  if (st < 0) return 1;
  printf("phase-1\n");
  hl_start();
  hl_drain();
  if (drive() != 0) return 2;
  printf("phase-2\n");
  hl_later();
  hl_drain();
  if (drive() != 0) return 2;
  printf("phase-3\n");
  hl_refresh();
  hl_drain();
  if (drive() != 0) return 3;
  printf("phase-4\n");
  hl_stuck(); /* suspends forever; shutdown unwinds without running finally */
  hl_drain();
  if (hl_loop_shutdown() != 0) return 4;
  printf("after-shutdown\n");
  st = hl_loop_init();
  printf("reinit:%d\n", (int)st);
  if (st < 0) return 5;
  hl_drain();
  if (hl_loop_shutdown() != 0) return 6;
  printf("done\n");
  return 0;
}
