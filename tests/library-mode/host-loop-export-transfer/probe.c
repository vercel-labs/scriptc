#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

extern void het_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t het_loop_init(void);
extern int32_t het_loop_shutdown(void);
extern void het_leak(const uint8_t **out, size_t *out_len);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  fprintf(stderr, "SINK:%.*s", (int)len, (const char *)msg);
  fflush(stderr);
}

int main(void) {
  const uint8_t *out = NULL;
  size_t len = 0;
  het_set_panic_sink(sink, NULL);
  if (het_loop_init() < 0) return 1;
  het_leak(&out, &len);
  if (out == NULL || len != 8) return 2;
  printf("len:%zu first:%d last:%d\n", len, out[0], out[len - 1]);
  if (het_loop_shutdown() != 0) return 3;
  return 0;
}
