/* Deterministic misuse fuzz: randomized pump/operation calls must return
 * documented status codes, never crash or corrupt the instance. */
#include <math.h>
#include <stdint.h>
#include <stdio.h>

extern void hlo_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlo_loop_init(void);
extern int32_t hlo_loop_step(double budget_ms);
extern int32_t hlo_loop_next_deadline(double *out_ms);
extern int32_t hlo_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hlo_loop_shutdown(void);
extern int32_t hlo_loop_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern int32_t hlo_loop_op_reject(uint64_t handle, const uint8_t *message, size_t len);
extern int32_t hlo_loop_op_cancel(uint64_t handle);

static uint32_t rng = 0x9e3779b9u;
static uint32_t next(void) {
  rng ^= rng << 13;
  rng ^= rng >> 17;
  rng ^= rng << 5;
  return rng;
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
}

int main(void) {
  hlo_set_panic_sink(sink, NULL);
  uint32_t bad = 0;
  for (int i = 0; i < 20000; i++) {
    uint32_t op = next() % 10;
    int32_t status = 0;
    switch (op) {
      case 0: status = hlo_loop_init(); break;
      case 1: status = hlo_loop_step(0); break;
      case 2: status = hlo_loop_step(-1); break;
      case 3: {
        double dl = 0;
        status = (next() & 1) ? hlo_loop_next_deadline(&dl) : hlo_loop_next_deadline(NULL);
        break;
      }
      case 4: {
        int32_t fds[4];
        size_t n = 0;
        status = hlo_loop_poll_fds((next() & 1) ? fds : NULL, next() & 3,
                                   (next() & 1) ? &n : NULL);
        break;
      }
      case 5: status = hlo_loop_shutdown(); break;
      case 6: {
        const uint8_t byte = 1;
        status = hlo_loop_op_resolve(next(), &byte, next() & 3);
        break;
      }
      case 7: status = hlo_loop_op_reject(next(), (const uint8_t *)"x", 1); break;
      case 8: status = hlo_loop_op_cancel(next()); break;
      default:
        status = hlo_loop_step(next() % 3 == 0 ? NAN : next() % 3 == 1 ? INFINITY : 1.5);
        break;
    }
    if (status > 1 || status < -8) bad++;
  }
  (void)hlo_loop_shutdown();
  printf("bad:%u\n", bad);
  return bad == 0 ? 0 : 1;
}
