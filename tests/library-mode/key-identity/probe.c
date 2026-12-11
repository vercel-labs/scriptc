/* The library's key conversion adopts the dynamic value, so inserting the
 * same value twice keeps one key: parse() answers 1, as Node's Set does. */
#include <stdint.h>
#include <stdio.h>

extern void kk_init(void);
extern void kk_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void kk_collect(void);
extern double kk_parse(const char *json);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)msg;
  (void)len;
  (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  kk_set_panic_sink(sink, NULL);
  kk_init();
  printf("size: %.0f\n", kk_parse("{\"id\":1,\"tag\":\"x\"}"));
  kk_collect();
  return 0;
}
