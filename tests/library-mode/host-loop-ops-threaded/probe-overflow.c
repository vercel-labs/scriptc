#include <stdint.h>
#include <stdio.h>

extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern int32_t hlt_step(double budget_ms);
extern int32_t hlt_loop_shutdown(void);
extern void hlt_overflow(void);
extern double hlt_overflow_result(void);

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  /* Deliberately never settles: the first budget's operations stay pending
   * and make the next one hit the per-owner budget. */
  (void)ctx;
  (void)handle;
  (void)payload;
  (void)len;
}

int main(void) {
  if (hlt_loop_init() < 0) return 1;
  if (hlt_callback("echo", (void (*)(void))dispatch, NULL) != 0) return 2;
  hlt_overflow();
  for (int i = 0; i < 40 && hlt_overflow_result() == 0; i++) {
    if (hlt_step(-1) < 0) return 3;
  }
  int result = hlt_overflow_result() != 0;
  if (hlt_loop_shutdown() != 0) return 4;
  printf("overflow:%d\n", result);
  return result ? 0 : 5;
}
