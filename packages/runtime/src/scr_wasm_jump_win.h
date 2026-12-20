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
 * R12-R15 and XMM6-XMM15. Each XMM slot is 16-byte aligned and sixteen bytes
 * long; RDI and RSI follow all ten of them, so restoring a GPR never touches
 * an XMM slot's upper half.
 *
 * A sanitized Windows build keeps the compiler's builtin pair instead (its
 * scr_wasm.c selects that first), and that build must not see this header's
 * ScrWasmJmp: the builtin pair's buffer is five pointers, and the two
 * definitions would collide in one translation unit. */
#ifndef SCR_WASM_JUMP_WIN_H
#define SCR_WASM_JUMP_WIN_H

#if defined(_WIN32) && !defined(SCR_WASM_ASAN)
#if defined(_M_ARM64) || defined(__aarch64__)
/* Windows ARM64: x19-x28, the frame and link registers, sp and the low half
 * of d8-d15 are the registers Windows ARM64 has a callee preserve, the same
 * set AAPCS64 names. The buffer matches scr_wasm.c's AArch64 sanitizer pair,
 * so the offsets are the ones that pair already documents. */
typedef uint64_t ScrWasmJmp[21];

_Static_assert(sizeof(ScrWasmJmp) == 21 * sizeof(uint64_t), "the buffer is every slot");

__attribute__((naked)) static int scr_wasm_setjmp_win(void *buf) {
  __asm__ volatile(
      "stp x19, x20, [x0, #0]\n\t"
      "stp x21, x22, [x0, #16]\n\t"
      "stp x23, x24, [x0, #32]\n\t"
      "stp x25, x26, [x0, #48]\n\t"
      "stp x27, x28, [x0, #64]\n\t"
      "stp x29, x30, [x0, #80]\n\t"
      "mov x16, sp\n\t"
      "str x16, [x0, #96]\n\t"
      "stp d8, d9, [x0, #104]\n\t"
      "stp d10, d11, [x0, #120]\n\t"
      "stp d12, d13, [x0, #136]\n\t"
      "stp d14, d15, [x0, #152]\n\t"
      "mov w0, #0\n\t"
      "ret\n\t");
}

/* Returns 1 from the scr_wasm_setjmp_win call that filled buf. */
__attribute__((naked, noreturn)) static void scr_wasm_longjmp_win(void *buf) {
  __asm__ volatile(
      "ldp x19, x20, [x0, #0]\n\t"
      "ldp x21, x22, [x0, #16]\n\t"
      "ldp x23, x24, [x0, #32]\n\t"
      "ldp x25, x26, [x0, #48]\n\t"
      "ldp x27, x28, [x0, #64]\n\t"
      "ldp x29, x30, [x0, #80]\n\t"
      "ldr x16, [x0, #96]\n\t"
      "mov sp, x16\n\t"
      "ldp d8, d9, [x0, #104]\n\t"
      "ldp d10, d11, [x0, #120]\n\t"
      "ldp d12, d13, [x0, #136]\n\t"
      "ldp d14, d15, [x0, #152]\n\t"
      "mov w0, #1\n\t"
      "ret\n\t");
}
#else
#define SCR_WASM_JMP_RET 0
#define SCR_WASM_JMP_RSP 8
#define SCR_WASM_JMP_RBP 16
#define SCR_WASM_JMP_RBX 24
#define SCR_WASM_JMP_R12 32
#define SCR_WASM_JMP_R13 40
#define SCR_WASM_JMP_R14 48
#define SCR_WASM_JMP_R15 56
#define SCR_WASM_JMP_XMM6 64
#define SCR_WASM_JMP_XMM_SLOT(i) (SCR_WASM_JMP_XMM6 + (i) * 16)
#define SCR_WASM_JMP_XMM15 SCR_WASM_JMP_XMM_SLOT(9)
#define SCR_WASM_JMP_RDI (SCR_WASM_JMP_XMM15 + 16)
#define SCR_WASM_JMP_RSI (SCR_WASM_JMP_RDI + 8)
#define SCR_WASM_JMP_BYTES (SCR_WASM_JMP_RSI + 8)

typedef void *ScrWasmJmp[SCR_WASM_JMP_BYTES / sizeof(void *)];

_Static_assert(SCR_WASM_JMP_XMM6 % 16 == 0, "XMM6 slot is 16-byte aligned");
_Static_assert(SCR_WASM_JMP_XMM15 % 16 == 0, "XMM15 slot is 16-byte aligned");
_Static_assert(SCR_WASM_JMP_RDI >= SCR_WASM_JMP_XMM15 + 16, "RDI clears XMM15");
_Static_assert(SCR_WASM_JMP_RDI % 8 == 0, "RDI slot is 8-byte aligned");
_Static_assert(SCR_WASM_JMP_RSI == SCR_WASM_JMP_RDI + 8, "RSI follows RDI");
_Static_assert(SCR_WASM_JMP_BYTES % sizeof(void *) == 0, "the buffer is whole words");
_Static_assert(sizeof(ScrWasmJmp) == SCR_WASM_JMP_BYTES, "the buffer is every slot");

#define SCR_WASM_JMP_STR_(x) #x
#define SCR_WASM_JMP_STR(x) SCR_WASM_JMP_STR_(x)
#define SCR_WASM_JMP_MEM(offset) SCR_WASM_JMP_STR(offset) "(%rcx)"

__attribute__((naked)) static int scr_wasm_setjmp_win(void **buf) {
  __asm__ volatile(
      "movq (%rsp), %rax\n\t"
      "movq %rax, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RET) "\n\t"
      "leaq 8(%rsp), %rax\n\t"
      "movq %rax, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RSP) "\n\t"
      "movq %rbp, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RBP) "\n\t"
      "movq %rbx, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RBX) "\n\t"
      "movq %r12, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R12) "\n\t"
      "movq %r13, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R13) "\n\t"
      "movq %r14, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R14) "\n\t"
      "movq %r15, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R15) "\n\t"
      "movups %xmm6, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(0)) "\n\t"
      "movups %xmm7, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(1)) "\n\t"
      "movups %xmm8, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(2)) "\n\t"
      "movups %xmm9, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(3)) "\n\t"
      "movups %xmm10, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(4)) "\n\t"
      "movups %xmm11, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(5)) "\n\t"
      "movups %xmm12, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(6)) "\n\t"
      "movups %xmm13, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(7)) "\n\t"
      "movups %xmm14, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(8)) "\n\t"
      "movups %xmm15, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM15) "\n\t"
      "movq %rdi, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RDI) "\n\t"
      "movq %rsi, " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RSI) "\n\t"
      "xorl %eax, %eax\n\t"
      "ret\n\t");
}

__attribute__((naked, noreturn)) static void scr_wasm_longjmp_win(void **buf) {
  __asm__ volatile(
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(0)) ", %xmm6\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(1)) ", %xmm7\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(2)) ", %xmm8\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(3)) ", %xmm9\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(4)) ", %xmm10\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(5)) ", %xmm11\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(6)) ", %xmm12\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(7)) ", %xmm13\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM_SLOT(8)) ", %xmm14\n\t"
      "movups " SCR_WASM_JMP_MEM(SCR_WASM_JMP_XMM15) ", %xmm15\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RBP) ", %rbp\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RBX) ", %rbx\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RDI) ", %rdi\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RSI) ", %rsi\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R12) ", %r12\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R13) ", %r13\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R14) ", %r14\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_R15) ", %r15\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RET) ", %rax\n\t"
      "movq " SCR_WASM_JMP_MEM(SCR_WASM_JMP_RSP) ", %rdx\n\t"
      "movq %rdx, %rsp\n\t"
      "pushq %rax\n\t"
      "ret\n\t");
}
#endif /* _M_ARM64 || __aarch64__ */

#endif

#endif
