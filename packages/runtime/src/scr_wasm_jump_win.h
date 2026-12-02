/* The runtime's own jump pair for Windows x64 WebAssembly traps.
 *
 * The CRT's longjmp unwinds through ntdll, which cannot run once the stack a
 * trap came from is exhausted (it answers STATUS_UNWIND_CONSOLIDATE and the
 * process dies), and the compiler's builtins are only valid in the functions
 * built for them. A trap only ever returns to the export's frame of the same
 * thread, past frames that hold nothing to clean up, so restoring the
 * nonvolatile registers and the stack pointer is the whole of it: no unwind,
 * no handler, no ntdll.
 *
 * The buffer holds the return address, the stack pointer it resumes with, and
 * every register the Win64 ABI makes nonvolatile: RBX, RBP, RDI, RSI,
 * R12-R15 and XMM6-XMM15. RDI and RSI are callee-saved on Windows and are
 * saved here too. */
#ifndef SCR_WASM_JUMP_WIN_H
#define SCR_WASM_JUMP_WIN_H

#if defined(_WIN32)
typedef void *ScrWasmJmp[30]; /* 8 GPR slots + 10 XMM slots + RDI + RSI, padded */

__attribute__((naked)) static int scr_wasm_setjmp_win(void **buf) {
  __asm__ volatile(
      "movq (%rsp), %rax\n\t"
      "movq %rax, 0(%rcx)\n\t"
      "leaq 8(%rsp), %rax\n\t"
      "movq %rax, 8(%rcx)\n\t"
      "movq %rbp, 16(%rcx)\n\t"
      "movq %rbx, 24(%rcx)\n\t"
      "movq %r12, 32(%rcx)\n\t"
      "movq %r13, 40(%rcx)\n\t"
      "movq %r14, 48(%rcx)\n\t"
      "movq %r15, 56(%rcx)\n\t"
      "movups %xmm6, 64(%rcx)\n\t"
      "movups %xmm7, 80(%rcx)\n\t"
      "movups %xmm8, 96(%rcx)\n\t"
      "movups %xmm9, 112(%rcx)\n\t"
      "movups %xmm10, 128(%rcx)\n\t"
      "movups %xmm11, 144(%rcx)\n\t"
      "movups %xmm12, 160(%rcx)\n\t"
      "movups %xmm13, 176(%rcx)\n\t"
      "movups %xmm14, 192(%rcx)\n\t"
      "movups %xmm15, 208(%rcx)\n\t"
      "movq %rdi, 216(%rcx)\n\t"
      "movq %rsi, 224(%rcx)\n\t"
      "xorl %eax, %eax\n\t"
      "ret\n\t");
}

__attribute__((naked, noreturn)) static void scr_wasm_longjmp_win(void **buf) {
  __asm__ volatile(
      "movups 64(%rcx), %xmm6\n\t"
      "movups 80(%rcx), %xmm7\n\t"
      "movups 96(%rcx), %xmm8\n\t"
      "movups 112(%rcx), %xmm9\n\t"
      "movups 128(%rcx), %xmm10\n\t"
      "movups 144(%rcx), %xmm11\n\t"
      "movups 160(%rcx), %xmm12\n\t"
      "movups 176(%rcx), %xmm13\n\t"
      "movups 192(%rcx), %xmm14\n\t"
      "movups 208(%rcx), %xmm15\n\t"
      "movq 16(%rcx), %rbp\n\t"
      "movq 24(%rcx), %rbx\n\t"
      "movq 216(%rcx), %rdi\n\t"
      "movq 224(%rcx), %rsi\n\t"
      "movq 32(%rcx), %r12\n\t"
      "movq 40(%rcx), %r13\n\t"
      "movq 48(%rcx), %r14\n\t"
      "movq 56(%rcx), %r15\n\t"
      "movq 0(%rcx), %rax\n\t"
      "movq 8(%rcx), %rdx\n\t"
      "movq %rdx, %rsp\n\t"
      "pushq %rax\n\t"
      "ret\n\t");
}
#endif

#endif
