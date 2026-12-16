/* The embedder link proves the archive carries scr_js_wrapper.o; the probe
 * also runs the boxed type entry. */
#include <stdint.h>
#include <stdio.h>

extern void pw_init(void);
extern void pw_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void pw_collect(void);
extern void pw_boxed_type(const uint8_t **out, size_t *out_len);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)msg; (void)len; (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  pw_set_panic_sink(sink, NULL);
  pw_init();
  const uint8_t *type = NULL;
  size_t type_len = 0;
  pw_boxed_type(&type, &type_len);
  printf("type: %.*s\n", (int)type_len, (const char *)type);
  pw_collect();
  return 0;
}
