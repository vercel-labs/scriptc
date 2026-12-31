/* The embedder link proves the archive carries scr_dyn_proxy_ops.o and
 * scr_dyn_array_iter.o; the probe also runs the entry. */
#include <stdint.h>
#include <stdio.h>

extern void pa_init(void);
extern void pa_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void pa_collect(void);
extern double pa_proxied_sum(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)addr;
  printf("UNEXPECTED SINK: %.*s\n", (int)len, (const char *)msg);
}

int main(void) {
  pa_set_panic_sink(sink, NULL);
  pa_init();
  printf("sum: %g\n", pa_proxied_sum());
  pa_collect();
  return 0;
}
