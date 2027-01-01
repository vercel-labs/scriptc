/* A queueMicrotask throw inside a timer callback must reach the panic sink
 * and poison the instance, never leave loop_step returning IDLE. */
#include <poll.h>
#include <stdint.h>
#include <stdio.h>

extern void hl_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hl_loop_init(void);
extern int32_t hl_loop_step(double budget_ms);
extern int32_t hl_loop_next_deadline(double *out_ms);
extern int32_t hl_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hl_loop_shutdown(void);
extern void hl_mic_throw(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
  fflush(stdout);
}

int main(void) {
  hl_set_panic_sink(sink, NULL);
  if (hl_loop_init() < 0) return 1;
  hl_mic_throw();
  for (int i = 0; i < 100; i++) {
    int32_t st = hl_loop_step(-1);
    if (st < 0) return 2;
    size_t nfds = 0;
    int32_t raw[4];
    if (hl_loop_poll_fds(raw, 4, &nfds) < 0) return 3;
    double dl = -1;
    if (hl_loop_next_deadline(&dl) < 0) return 4;
    if (st == 0 && dl < 0 && nfds == 0) break;
    struct pollfd pfd = {nfds > 0 ? raw[0] : -1, POLLIN, 0};
    (void)poll(&pfd, nfds > 0 ? 1 : 0, dl < 0 ? 100 : (int)(dl + 0.999));
  }
  printf("NO-SINK\n");
  (void)hl_loop_shutdown();
  return 0;
}
