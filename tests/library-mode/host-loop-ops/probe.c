#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void hlo_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlo_set_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlo_loop_init(void);
extern int32_t hlo_loop_step(double budget_ms);
extern int32_t hlo_loop_next_deadline(double *out_ms);
extern int32_t hlo_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hlo_loop_shutdown(void);
extern int32_t hlo_loop_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
extern int32_t hlo_loop_op_reject(uint64_t handle, const uint8_t *message, size_t len);
extern int32_t hlo_loop_op_cancel(uint64_t handle);
extern void hlo_run(void);
extern void hlo_drain(void);

static uint64_t held_handle;
static int calls;

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  calls++;
  switch (calls) {
    case 1:
      held_handle = handle; /* settled later from the host loop */
      break;
    case 2: {
      const uint8_t out[1] = {9};
      (void)hlo_loop_op_resolve(handle, out, 1); /* synchronous settle */
      break;
    }
    case 3:
      (void)hlo_loop_op_reject(handle, (const uint8_t *)"nope", 4);
      break;
    case 4:
      (void)hlo_loop_op_cancel(handle);
      break;
    default:
      break;
  }
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
}

static int drive(void) {
  for (int i = 0; i < 10000; i++) {
    int32_t st = hlo_loop_step(-1);
    if (st < 0) return st;
    hlo_drain();
    if (held_handle != 0) return 1; /* hand the handle to main */
    size_t nfds = 0;
    int32_t raw[4];
    if (hlo_loop_poll_fds(raw, 4, &nfds) < 0) return -20;
    double dl = -1;
    if (hlo_loop_next_deadline(&dl) < 0) return -21;
    if (st == 0 && dl < 0 && nfds == 0) return 0;
    struct pollfd pfds[4];
    size_t n = nfds < 4 ? nfds : 4;
    for (size_t k = 0; k < n; k++) {
      pfds[k].fd = raw[k];
      pfds[k].events = POLLIN;
      pfds[k].revents = 0;
    }
    (void)poll(pfds, n, dl < 0 ? 100 : (int)(dl + 0.999));
  }
  return -30;
}

int main(void) {
  hlo_set_panic_sink(sink, NULL);
  if (hlo_set_callback("clipboard.read", (void (*)(void))dispatch, NULL) != 0) return 1;
  if (hlo_set_callback("http.request", (void (*)(void))dispatch, NULL) != 0) return 2;
  if (hlo_loop_init() < 0) return 3;
  hlo_run();
  if (drive() != 1) return 4;
  const uint8_t out[1] = {7};
  if (hlo_loop_op_resolve(held_handle, out, 1) != 0) return 5;
  /* Drive to exhaustion now that every operation is settled. */
  for (int i = 0; i < 10000; i++) {
    int32_t st = hlo_loop_step(-1);
    if (st < 0) return 6;
    hlo_drain();
    size_t nfds = 0;
    int32_t raw[4];
    if (hlo_loop_poll_fds(raw, 4, &nfds) < 0) return 7;
    double dl = -1;
    if (hlo_loop_next_deadline(&dl) < 0) return 8;
    if (st == 0 && dl < 0 && nfds == 0) break;
    struct pollfd pfds[4];
    size_t n = nfds < 4 ? nfds : 4;
    for (size_t k = 0; k < n; k++) {
      pfds[k].fd = raw[k];
      pfds[k].events = POLLIN;
      pfds[k].revents = 0;
    }
    (void)poll(pfds, n, dl < 0 ? 100 : (int)(dl + 0.999));
  }
  if (hlo_loop_shutdown() != 0) return 9;
  printf("done\n");
  return 0;
}
