/* The embedder links the archive and calls the export that renders a record
 * through assert.ifError. The link itself proves the archive defines
 * scr_inspect_install (the library's initializer calls it). */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void ai_init(void);
extern void ai_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void ai_collect(void);
extern void ai_check(const uint8_t *p, size_t len, const uint8_t **out, size_t *out_len);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)msg; (void)len; (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  ai_set_panic_sink(sink, NULL);
  ai_init();
  const uint8_t *message = NULL;
  size_t message_len = 0;
  ai_check((const uint8_t *)"x", 1, &message, &message_len);
  printf("message: %.*s\n", (int)message_len, message);
  ai_collect();
  return 0;
}
