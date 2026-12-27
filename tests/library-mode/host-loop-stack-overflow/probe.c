/* Host-loop stack exhaustion probe: the embedder drives complete turns
 * while an async export recurses past its fiber's stack. The export catches
 * the RangeError and logs, so the process stays up and the pump finishes. */
#include <poll.h>
#include <stdint.h>
#include <stdio.h>

extern void hso_init(void);
extern void hso_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hso_loop_init(void);
extern int32_t hso_loop_step(double budget_ms);
extern int32_t hso_loop_next_deadline(double *out_ms);
extern int32_t hso_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hso_loop_shutdown(void);
extern void hso_overflow(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
}

/* Drain runnable work and wait out timer deadlines; stop when the pump has
 * nothing runnable and no deadline/watch fd. */
static int drive(void) {
  for (int i = 0; i < 1000; i++) {
    int32_t st = hso_loop_step(-1);
    if (st < 0) return st;
    size_t nfds = 0;
    if (hso_loop_poll_fds(NULL, 0, &nfds) < 0) return -20;
    double dl = -1;
    int32_t ds = hso_loop_next_deadline(&dl);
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
  hso_set_panic_sink(sink, NULL);
  int32_t st = hso_loop_init();
  printf("init:%d\n", (int)st);
  if (st < 0) return 1;
  hso_overflow();
  int32_t driven = drive();
  if (driven != 0) return 2;
  if (hso_loop_shutdown() != 0) return 3;
  printf("done\n");
  return 0;
}
