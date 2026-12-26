/* If creating an owner's wake pipe or event fails, hostOperation must reject
 * catchably without claiming a pending op slot, inserting a wake-less owner,
 * or invoking the host dispatch callback; a later retry once setup succeeds
 * must expose a wake fd and settle normally. */
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern int32_t hlt_step(double budget_ms);
extern int32_t hlt_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hlt_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern void hlt_take_capacity(void);
extern double hlt_capacity_result(void);
extern void scr_test_fail_next_host_wake_init(void);

static int dispatch_count = 0;

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  dispatch_count++;
  (void)hlt_op_resolve(handle, NULL, 0);
}

int main(void) {
  if (hlt_loop_init() < 0) return 1;
  if (hlt_callback("echo", (void (*)(void))dispatch, NULL) != 0) return 2;

  /* First call: injected wake-setup failure must reject without dispatching
   * and leave no owner wake fd registered. */
  scr_test_fail_next_host_wake_init();
  hlt_take_capacity();
  if (hlt_step(-1.0) < 0) return 3;
  int32_t fds[4] = {-1, -1, -1, -1};
  size_t count = 99;
  if (hlt_poll_fds(fds, 4, &count) < 0) return 4;
  int first_dispatched = dispatch_count;
  int first_capacity = (int)hlt_capacity_result();
  size_t first_fds = count;

  /* Second call: wake setup succeeds, creates a waitable wake fd, dispatches
   * the operation, and settles the promise. */
  hlt_take_capacity();
  if (hlt_step(-1.0) < 0) return 5;
  count = 99;
  if (hlt_poll_fds(fds, 4, &count) < 0) return 6;
  int second_dispatched = dispatch_count;
  int second_capacity = (int)hlt_capacity_result();
  int has_wake_fd = count >= 1 && fds[0] >= 0;

  printf("first=%d,%d,%zu second=%d,%d,%d\n", first_dispatched, first_capacity, first_fds,
         second_dispatched, second_capacity, has_wake_fd);
  return (first_dispatched == 0 && first_capacity == 0 && first_fds == 0 &&
          second_dispatched == 1 && second_capacity == 1 && has_wake_fd == 1)
             ? 0
             : 7;
}
