/* Win64 jump-pair oracle (run by win-wasm-jump.test.ts on a Windows host,
 * built with zig cc like the release lane). A WebAssembly trap resumes at the
 * export's saved context, so every register the Win64 ABI makes nonvolatile
 * must come back with the values it had when the jump was recorded: RDI and
 * RSI are callee-saved on Windows too. The test pins both registers, records
 * the jump, zeroes them, jumps back, and reads what survived. */
#include "../src/scr_wasm_jump_win.h"

#include <stdint.h>
#include <stdio.h>

static int failures = 0;
static int checks = 0;

static void check(int ok, const char *name) {
  checks++;
  if (!ok) {
    failures++;
    printf("FAIL %s\n", name);
  }
}

int main(void) {
  const uint64_t want_rsi = UINT64_C(0x1122334455667788);
  const uint64_t want_rdi = UINT64_C(0x99aabbccddeeff00);
  register uint64_t rsi_value __asm__("rsi") = want_rsi;
  register uint64_t rdi_value __asm__("rdi") = want_rdi;
  /* Keep the pinned values in their registers across the recording. */
  __asm__ volatile("" : "+r"(rsi_value), "+r"(rdi_value));

  ScrWasmJmp buf;
  if (scr_wasm_setjmp_win(buf) == 0) {
    __asm__ volatile("xorl %%esi, %%esi\n\txorl %%edi, %%edi" ::: "rsi", "rdi");
    scr_wasm_longjmp_win(buf);
  }

  check(rsi_value == want_rsi, "RSI is restored by the jump");
  check(rdi_value == want_rdi, "RDI is restored by the jump");
  printf("%d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
