#include <stdint.h>
#include <stdio.h>

extern void hga_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hga_loop_init(void);
extern int32_t hga_loop_shutdown(void);
extern void hga_abandon(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  fprintf(stderr, "SINK:%.*s", (int)len, (const char *)msg);
  fflush(stderr);
}

int main(void) {
  hga_set_panic_sink(sink, NULL);
  if (hga_loop_init() < 0) return 1;
  hga_abandon();
  if (hga_loop_shutdown() != 0) return 2;
  printf("done\n");
  return 0;
}
