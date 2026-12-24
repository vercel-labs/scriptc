/* A promise allocation failure traps through the panic sink, which may
 * longjmp back to the host. The shared registry lock must not be held at
 * that point: a sibling/registration API must still make progress. */
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern void hlt_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hlt_callback(const char *name, void (*fn)(void), void *ctx);
extern int32_t hlt_loop_init(void);
extern void hlt_hold_one(void);
extern void scr_test_fail_next_promise_alloc(void);

static jmp_buf trap_jump;

static void dispatch(void *ctx, uint64_t handle, const uint8_t *payload, size_t len) {
  (void)ctx;
  (void)handle;
  (void)payload;
  (void)len;
}

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)msg;
  (void)len;
  (void)addr;
  longjmp(trap_jump, 1);
}

int main(void) {
  hlt_sink(sink, NULL);
  if (hlt_loop_init() < 0) return 1;
  if (hlt_callback("echo", (void (*)(void))dispatch, NULL) != 0) return 2;
  int trapped = 0;
  if (setjmp(trap_jump) == 0) {
    scr_test_fail_next_promise_alloc();
    hlt_hold_one(); /* hostOperation -> scr_promise_new traps -> sink */
  } else {
    trapped = 1;
  }
  if (!trapped) return 3;
  /* If the registry mutex were still held, this registration would block. */
  int32_t again = hlt_callback("echo", (void (*)(void))dispatch, NULL);
  printf("lockfree:%d\n", again == 0);
  return again == 0 ? 0 : 4;
}
