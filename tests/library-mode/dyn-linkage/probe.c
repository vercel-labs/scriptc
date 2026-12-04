/* The embedder link proves the archive carries scr_decl_adopt.o and
 * scr_dyn_class_test.o; the probe also runs both entries. */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void dl_init(void);
extern void dl_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void dl_collect(void);
extern void dl_cast_field(const uint8_t **out, size_t *out_len);
extern uint8_t dl_is_marker(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)msg; (void)len; (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  dl_set_panic_sink(sink, NULL);
  dl_init();
  const uint8_t *field = NULL;
  size_t field_len = 0;
  dl_cast_field(&field, &field_len);
  printf("cast: %.*s\n", (int)field_len, field);
  printf("is marker: %u\n", (unsigned)dl_is_marker());
  dl_collect();
  return 0;
}
