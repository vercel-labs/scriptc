/* After a completion is consumed, the owner's wake descriptor must be
 * drained so a poll-based host blocks again instead of busy-looping. */
#include <poll.h>
#include <stdint.h>
#include <stdio.h>

extern int32_t hlo_set_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlo_loop_init(void);
extern int32_t hlo_loop_step(double budget_ms);
extern int32_t hlo_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hlo_loop_shutdown(void);
extern int32_t hlo_loop_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern void hlo_start_one(void);

static uint64_t held;

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  held = handle;
}

int main(void) {
  if (hlo_set_callback("clipboard.read", (void (*)(void))dispatch, NULL) != 0) return 1;
  if (hlo_loop_init() < 0) return 2;
  hlo_start_one();
  if (held == 0) return 3;
  const uint8_t out[1] = {9};
  if (hlo_loop_op_resolve(held, out, 1) != 0) return 4;
  if (hlo_loop_step(-1) < 0) return 5;
  size_t nfds = 0;
  int32_t raw[4];
  if (hlo_loop_poll_fds(raw, 4, &nfds) < 0) return 6;
  int readable = 0;
  for (size_t i = 0; i < nfds; i++) {
    struct pollfd p = {raw[i], POLLIN, 0};
    if (poll(&p, 1, 0) > 0 && (p.revents & POLLIN) != 0) readable = 1;
  }
  if (hlo_loop_shutdown() != 0) return 7;
  printf("readable:%d\n", readable);
  return readable == 0 ? 0 : 8;
}
