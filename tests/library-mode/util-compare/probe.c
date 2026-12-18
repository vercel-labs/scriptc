/* The embedder link proves the archive carries scr_util_compare.o; the probe
 * also runs both comparison entries. */
#include <stdint.h>
#include <stdio.h>

extern void uc_init(void);
extern void uc_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void uc_collect(void);
extern uint8_t uc_same(void);
extern uint8_t uc_different(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)msg; (void)len; (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  uc_set_panic_sink(sink, NULL);
  uc_init();
  printf("same: %u different: %u\n", (unsigned)uc_same(), (unsigned)uc_different());
  uc_collect();
  return 0;
}
