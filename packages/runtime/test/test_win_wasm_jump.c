/* Win64 jump-pair oracle (run by win-wasm-jump.test.ts on a Windows host,
 * built with zig cc like the release lane). A WebAssembly trap resumes at the
 * export's saved context, so every register the Win64 ABI makes nonvolatile
 * must come back with the values it had when the jump was recorded: RDI and
 * RSI are callee-saved on Windows too, and their slots must not overlap the
 * sixteen bytes of any XMM6-XMM15 slot. The test pins RSI and RDI, gives
 * XMM15 distinct low and high halves, records the jump, zeroes all three, and
 * jumps back. */
#include "../src/scr_wasm_jump_win.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>

static int failures = 0;
static int checks = 0;

static void check(int ok, const char *name) {
  checks++;
  if (!ok) {
    failures++;
    printf("FAIL %s\n", name);
  }
}

static void load_xmm15(const void *src) {
  __asm__ volatile("movups (%0), %%xmm15" ::"r"(src) : "xmm15");
}

static void clear_xmm15(void) { __asm__ volatile("pxor %%xmm15, %%xmm15" ::: "xmm15"); }

static void store_xmm15(void *dst) {
  __asm__ volatile("movups %%xmm15, (%0)" ::"r"(dst) : "memory", "xmm15");
}

int main(void) {
  const uint64_t want_rsi = UINT64_C(0x1122334455667788);
  const uint64_t want_rdi = UINT64_C(0x99aabbccddeeff00);
  const unsigned char want_xmm15[16] = {
      0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
      0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10,
  };
  unsigned char got_xmm15[16];
  register uint64_t rsi_value __asm__("rsi") = want_rsi;
  register uint64_t rdi_value __asm__("rdi") = want_rdi;
  /* Keep the pinned values in their registers across the recording. */
  __asm__ volatile("" : "+r"(rsi_value), "+r"(rdi_value));
  load_xmm15(want_xmm15);

  ScrWasmJmp buf;
  if (scr_wasm_setjmp_win(buf) == 0) {
    __asm__ volatile("xorl %%esi, %%esi\n\txorl %%edi, %%edi" ::: "rsi", "rdi");
    clear_xmm15();
    scr_wasm_longjmp_win(buf);
  }
  store_xmm15(got_xmm15);

  check(rsi_value == want_rsi, "RSI is restored by the jump");
  check(rdi_value == want_rdi, "RDI is restored by the jump");
  check(memcmp(got_xmm15, want_xmm15, sizeof want_xmm15) == 0,
        "XMM15's low and high halves survive the RDI and RSI restore");
  printf("%d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
