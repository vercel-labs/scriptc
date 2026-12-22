/* Two operations resolve before one checkpoint. Settlement must follow the
 * host's completion order (b then a), not the drain's list order. */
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
extern void hlo_start_order(void);
extern void hlo_drain(void);

static uint64_t handles[2];
static int calls;

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)payload;
  (void)len;
  if (calls < 2) handles[calls] = handle;
  calls++;
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  fprintf(stderr, "SINK:%.*s", (int)len, (const char *)msg);
  fflush(stderr);
}

static int drive(void) {
  /* The owner wake descriptor stays readable while the owner exists, so
   * "no descriptors" is not an idle test here. The two settlements and
   * their continuations run within a few complete turns. */
  for (int i = 0; i < 20; i++) {
    int32_t st = hlo_loop_step(-1);
    if (st < 0) return st;
    hlo_drain();
  }
  return 0;
}

int main(void) {
  hlo_set_panic_sink(sink, NULL);
  if (hlo_set_callback("clipboard.read", (void (*)(void))dispatch, NULL) != 0) return 1;
  if (hlo_set_callback("http.request", (void (*)(void))dispatch, NULL) != 0) return 2;
  if (hlo_loop_init() < 0) return 3;
  hlo_start_order();
  if (calls != 2) return 4;
  const uint8_t b[1] = {2};
  const uint8_t a[1] = {1};
  if (hlo_loop_op_resolve(handles[1], b, 1) != 0) return 5; /* b first */
  if (hlo_loop_op_resolve(handles[0], a, 1) != 0) return 6; /* then a */
  if (drive() != 0) return 7;
  if (hlo_loop_shutdown() != 0) return 8;
  return 0;
}
