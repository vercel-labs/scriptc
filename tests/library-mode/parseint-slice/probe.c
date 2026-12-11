/* Row slices parsed in place: 1+2+3+4+5+6 = 21; "(42)" -> 42. */
#include <stdint.h>
#include <stdio.h>

extern void kp_init(void);
extern void kp_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void kp_collect(void);
extern double kp_total(const uint8_t *p, size_t len);
extern double kp_wide(const uint8_t *p, size_t len);
extern double kp_astral_split(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)addr;
  printf("SINK: %.*s\n", (int)len, msg);
}

int main(void) {
  kp_set_panic_sink(sink, NULL);
  kp_init();
  printf("total: %.0f\n", kp_total((const uint8_t *)"1,2;3,4;5,6", 11));
  printf("wide: %.0f\n", kp_wide((const uint8_t *)"(42)", 4));
  printf("astral: %.0f\n", kp_astral_split());
  kp_collect();
  return 0;
}
