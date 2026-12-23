/* Host-operation dispatch is a host callback: re-entering an ordinary
 * library export from it must be refused as SC4026 before the operation's
 * promise is returned. */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void hlo_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlo_set_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlo_loop_init(void);
extern void hlo_run(void);
extern void hlo_drain(void);

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)handle;
  (void)payload;
  (void)len;
  hlo_drain(); /* must trap: an export entry from a host callback */
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  fprintf(stderr, "SINK:%.*s", (int)len, (const char *)msg);
  fflush(stderr);
}

int main(void) {
  hlo_set_panic_sink(sink, NULL);
  if (hlo_set_callback("clipboard.read", (void (*)(void))dispatch, NULL) != 0) return 1;
  if (hlo_loop_init() < 0) return 2;
  hlo_run();
  return 3; /* unreachable when the callback guard traps */
}
