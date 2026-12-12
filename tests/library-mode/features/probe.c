/* K9/K4 probe: process.features inside a library. A flag read answers the
 * compiled binary's value, a write lasts for the session, and a new session
 * starts from the object the binary builds rather than the written one. */
#include <stdint.h>
#include <stdio.h>

extern void kf_init(void);
extern void kf_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern void kf_collect(void);
extern uint8_t kf_tls_flag(void);
extern uint8_t kf_quic_flag(void);
extern double kf_flag_keys(void);
extern uint8_t kf_clear_tls(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)msg;
  (void)len;
  (void)addr;
  printf("UNEXPECTED SINK\n");
}

int main(void) {
  kf_set_panic_sink(sink, NULL);
  kf_init();
  printf("tls: %u\n", (unsigned)kf_tls_flag());
  printf("quic: %u\n", (unsigned)kf_quic_flag());
  printf("keys: %.0f\n", kf_flag_keys());
  printf("write: %u\n", (unsigned)kf_clear_tls());
  printf("after write: %u\n", (unsigned)kf_tls_flag());
  kf_collect();
  kf_init();
  printf("second tls: %u\n", (unsigned)kf_tls_flag());
  printf("second quic: %u\n", (unsigned)kf_quic_flag());
  printf("second keys: %.0f\n", kf_flag_keys());
  kf_collect();
  return 0;
}
