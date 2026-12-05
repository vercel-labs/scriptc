/* The split piece goes into a library-side Set<string | undefined> and is
 * used as a Map key of the same type; both collections box the union. The
 * values are what Node prints for the same calls. */
#include <stdint.h>
#include <stdio.h>

extern void ku_init(void);
extern void ku_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void ku_collect(void);
extern double ku_in_set(const uint8_t *p, size_t len);
extern double ku_as_key(const uint8_t *p, size_t len);
extern double ku_in_set_each(const uint8_t *p, size_t len);
extern double ku_kept_each(const uint8_t *p, size_t len);
extern double ku_kept_of(const uint8_t *p, size_t len);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx; (void)addr;
  printf("SINK: %.*s\n", (int)len, msg);
}

int main(void) {
  ku_set_panic_sink(sink, NULL);
  ku_init();
  printf("set: %.0f\n", ku_in_set((const uint8_t *)"a b a", 5));
  printf("key: %.0f\n", ku_as_key((const uint8_t *)"x y x z", 7));
  printf("each set: %.0f\n", ku_in_set_each((const uint8_t *)"a b a", 5));
  printf("kept each: %.0f\n", ku_kept_each((const uint8_t *)"aa b ccc", 8));
  printf("kept of: %.0f\n", ku_kept_of((const uint8_t *)"aa b ccc", 8));
  ku_collect();
  return 0;
}
