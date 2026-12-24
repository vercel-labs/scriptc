/* The JavaScript WebAssembly API over modules translated to native code
 * when the program was built (scr_wasm_abi.h is the contract with the
 * translator).
 *
 * WebAssembly.compile, instantiate, validate and new Module hash the bytes
 * they are given and look the module up by SHA-256 and length in
 * scr_wasm_registry, which the compiler emits; bytes that were not
 * translated at build time reject with a CompileError that says so, and
 * that names the reason for modules the build saw but does not translate
 * (scr_wasm_untranslated).
 * Nothing is interpreted or compiled at run time, and a translated
 * module's bytes were validated when the program was built.
 *
 * Values: Module, Instance, Memory, Table and Global are native handles in
 * the checked-dynamic representation (the SCR_DYNH_WASM_* tags, installed
 * per thread on first use). An instance's exports object is a frozen
 * null-prototype object whose functions call the translated code through
 * its thunks under a trap guard; imports are checked-dynamic callables
 * called with `this` undefined, ToJSValue arguments and ToWebAssemblyValue
 * results.
 *
 * Traps. Translated code calls scr_wasm_trap, which siglongjmps to the
 * innermost export entry (scr_wasm_enter); the entry throws Node's
 * WebAssembly.RuntimeError. With guard pages, an out-of-bounds access
 * faults inside the memory's reservation and stack exhaustion faults near
 * the stack pointer: the SIGSEGV/SIGBUS handler (installed when the first
 * guarded instance is created, on a per-thread alternate stack, chaining
 * to the previous handler for every other fault) moves the interrupted
 * context to a trampoline that traps the same way, so the handler itself
 * returns normally. A fiber's stack mapping has the runtime's own guard page
 * at its low end (scr_async.c), and the first export call on a fiber also
 * protects the lowest page of the stack it runs on
 * (scr_wasm_guard_fiber), so translated frames stop at a page either way. An exception thrown by an import unwinds the
 * translated frames the same way and propagates unchanged. Translated
 * frames own nothing, so abandoning them leaks nothing; the module's own
 * shadow stack pointer is not restored, exactly as in V8.
 *
 * The error classes are Errors whose inherited name is CompileError,
 * LinkError or RuntimeError (not an own property, as in Node), which is
 * the brand instanceof tests.
 *
 * The Memory, Table and Global constructors build the same objects an
 * instance exports, so either kind can be imported; WebAssembly.Module.
 * imports, exports and customSections read the descriptor.
 *
 * Gaps (results/opt-wasm-design/DESIGN.md, stages W6-W9): shared memories
 * are not constructed; instances, their imports and exports are never
 * freed (the cycle collector does not trace them yet). */
#if !defined(_GNU_SOURCE) && defined(__linux__)
#define _GNU_SOURCE /* REG_RIP and friends in <ucontext.h> */
#endif
#include "scr_runtime.h"
#include "scr_wasm_abi.h"

/* Detected before scr_wasm_jump_win.h: a sanitized Windows build selects the
 * compiler's builtin jump pair, not the runtime's Win64 one, so the header
 * must stay out of that build (it defines the same buffer type). */
#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#define SCR_WASM_ASAN 1
#endif
#endif
#if !defined(SCR_WASM_ASAN) && defined(__SANITIZE_ADDRESS__)
#define SCR_WASM_ASAN 1
#endif

#include "scr_wasm_jump_win.h"

#include <math.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

#if !defined(_WIN32)
#define SCR_WASM_SIGNALS 1
#include <pthread.h>
#include <signal.h>
#include <sys/mman.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/ucontext.h>
#else
#include <ucontext.h>
#endif
#endif

/* Entry points of translated code. */
/* Sanitized builds do not declare it noreturn: AddressSanitizer would
 * call __asan_handle_no_return before every call, which warns on the
 * runtime's async fibers. */
#ifdef SCR_WASM_ASAN
void scr_wasm_trap(int32_t code);
#else
_Noreturn void scr_wasm_trap(int32_t code);
#endif
void scr_wasm_import_call(void *host, int32_t index, const uint64_t *args, uint64_t *results);
int32_t scr_wasm_memory_grow(void *inst, int32_t delta);
void scr_wasm_memory_fill(void *inst, int32_t d, int32_t value, int32_t n);
void scr_wasm_memory_copy(void *inst, int32_t d, int32_t s, int32_t n);
void scr_wasm_memory_init(void *inst, int32_t seg, int32_t d, int32_t s, int32_t n);
void scr_wasm_data_drop(void *inst, int32_t seg);
void *scr_wasm_table_get(void *inst, int32_t t, int32_t i);
void scr_wasm_table_set(void *inst, int32_t t, int32_t i, void *value);
int32_t scr_wasm_table_grow(void *inst, int32_t t, void *init, int32_t n);
void scr_wasm_table_fill(void *inst, int32_t t, int32_t i, void *value, int32_t n);
void scr_wasm_table_copy(void *inst, int32_t dt, int32_t st, int32_t d, int32_t s, int32_t n);
void scr_wasm_table_init(void *inst, int32_t t, int32_t seg, int32_t d, int32_t s, int32_t n);
void scr_wasm_elem_drop(void *inst, int32_t seg);
void scr_wasm_global_set_ref(void *cell, void *value);
void *scr_wasm_import_funcref(void *inst, int32_t index);

#define SCR_WASM_PAGE 65536u
#define SCR_WASM_MAX_PAGES 65536u
#define SCR_WASM_MAX_TABLE 10000000u
#define SCR_WASM_MAX_PARAMS 1000u
/* Every `base + zext(i32) + offset(u32) + size` the translated code can
 * form stays inside this reservation, so an access past the memory faults
 * on a PROT_NONE page instead of reaching other mappings. */
#define SCR_WASM_GUARD_RESERVATION ((uint64_t)8 << 30 | (uint64_t)SCR_WASM_PAGE)

/* ── instance state ──────────────────────────────────────────────────── */

typedef struct ScrWasmInst {
  size_t rc;
  const ScrWasmModuleDesc *desc;
  void **inst; /* the translated code's instance (layout in scr_wasm_abi.h) */
  ScrDyn **funcs; /* imported function values, by function index */
#ifdef SCR_WASM_JSPI
  /* Imported functions bound from a WebAssembly.Suspending value: the
   * import call suspends the calling stack on the promise its function
   * returns, adopting class-instance thenables through the paired reader. */
  bool *func_suspending;
  ScrDyn **func_suspending_readers;
#endif
  ScrWasmMemory *memory;
  ScrWasmTable **tables;
  ScrWasmGlobal **globals;
  ScrWasmFuncRef *funcrefs;
  ScrDyn **export_fns; /* exported function values, by function index (lazy) */
  char **export_names;
  bool *data_dropped;
  bool *elem_dropped;
  ScrDyn *exports;
  /* The Memory, Table and Global objects of the instance, by index: the
   * imported object itself, or the one created when the module exports it,
   * so every export of the same index is the same object, as in V8. */
  ScrDyn *memory_obj;
  ScrDyn **table_objs;
  ScrDyn **global_objs;
} ScrWasmInst;

static ScrWasmInst *scr_wasm_host_of(void *inst) { return ((ScrWasmInst **)inst)[0]; }

#ifdef SCR_RC_AUDIT
/* Instances are never freed yet (stage W6), so the sanitized lane's RC
 * audit would report everything they hold. Audited builds tear every
 * instance down at exit instead. */
static SCR_TL ScrWasmInst **scr_wasm_hosts;
static SCR_TL size_t scr_wasm_host_count, scr_wasm_host_cap;
static void scr_wasm_teardown(void);

static void scr_wasm_note_host(ScrWasmInst *host) {
  if (scr_wasm_host_count == 0 && scr_wasm_host_cap == 0) scr_atexit(scr_wasm_teardown);
  if (scr_wasm_host_count == scr_wasm_host_cap) {
    size_t cap = scr_wasm_host_cap ? scr_wasm_host_cap * 2 : 8;
    ScrWasmInst **grown = realloc(scr_wasm_hosts, cap * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    scr_wasm_hosts = grown;
    scr_wasm_host_cap = cap;
  }
  scr_wasm_hosts[scr_wasm_host_count++] = host;
}
#endif

/* ── SHA-256 (FIPS 180-4) ────────────────────────────────────────────── */

typedef struct {
  uint32_t h[8];
} ScrWasmSha;

static const uint32_t scr_wasm_sha_k[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

static uint32_t scr_wasm_rotr(uint32_t x, unsigned n) { return (x >> n) | (x << (32 - n)); }

static void scr_wasm_sha_block(ScrWasmSha *s, const uint8_t *p) {
  uint32_t w[64];
  for (int i = 0; i < 16; i++)
    w[i] = (uint32_t)p[4 * i] << 24 | (uint32_t)p[4 * i + 1] << 16 | (uint32_t)p[4 * i + 2] << 8 | p[4 * i + 3];
  for (int i = 16; i < 64; i++) {
    uint32_t s0 = scr_wasm_rotr(w[i - 15], 7) ^ scr_wasm_rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = scr_wasm_rotr(w[i - 2], 17) ^ scr_wasm_rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = s->h[0], b = s->h[1], c = s->h[2], d = s->h[3], e = s->h[4], f = s->h[5], g = s->h[6], h = s->h[7];
  for (int i = 0; i < 64; i++) {
    uint32_t t1 = h + (scr_wasm_rotr(e, 6) ^ scr_wasm_rotr(e, 11) ^ scr_wasm_rotr(e, 25)) + ((e & f) ^ (~e & g)) +
                  scr_wasm_sha_k[i] + w[i];
    uint32_t t2 = (scr_wasm_rotr(a, 2) ^ scr_wasm_rotr(a, 13) ^ scr_wasm_rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
    h = g;
    g = f;
    f = e;
    e = d + t1;
    d = c;
    c = b;
    b = a;
    a = t1 + t2;
  }
  s->h[0] += a;
  s->h[1] += b;
  s->h[2] += c;
  s->h[3] += d;
  s->h[4] += e;
  s->h[5] += f;
  s->h[6] += g;
  s->h[7] += h;
}

static void scr_wasm_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
  ScrWasmSha s = {{0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19}};
  size_t i = 0;
  for (; i + 64 <= len; i += 64) scr_wasm_sha_block(&s, data + i);
  uint8_t tail[128] = {0};
  size_t rest = len - i;
  if (rest) memcpy(tail, data + i, rest);
  tail[rest] = 0x80;
  size_t total = rest + 1 + 8 <= 64 ? 64 : 128;
  uint64_t bits = (uint64_t)len * 8;
  for (int k = 0; k < 8; k++) tail[total - 1 - k] = (uint8_t)(bits >> (8 * k));
  scr_wasm_sha_block(&s, tail);
  if (total == 128) scr_wasm_sha_block(&s, tail + 64);
  for (int k = 0; k < 8; k++) {
    out[4 * k] = (uint8_t)(s.h[k] >> 24);
    out[4 * k + 1] = (uint8_t)(s.h[k] >> 16);
    out[4 * k + 2] = (uint8_t)(s.h[k] >> 8);
    out[4 * k + 3] = (uint8_t)s.h[k];
  }
}

/* ── errors ──────────────────────────────────────────────────────────── */

enum {
  SCR_WASM_COMPILE_ERROR,
  SCR_WASM_LINK_ERROR,
  SCR_WASM_RUNTIME_ERROR,
#ifdef SCR_WASM_JSPI
  SCR_WASM_SUSPEND_ERROR,
#endif
};
#ifdef SCR_WASM_JSPI
#define SCR_WASM_ERROR_KINDS 4
static const char *const scr_wasm_error_names[] = {"CompileError", "LinkError", "RuntimeError",
                                                   "SuspendError"};
#else
#define SCR_WASM_ERROR_KINDS 3
static const char *const scr_wasm_error_names[] = {"CompileError", "LinkError", "RuntimeError"};
#endif

#ifdef SCR_WASM_JSPI
static ScrDyn *scr_wasm_error_proto_for_name(const ScrStr *name);
#endif

/* A WebAssembly error: an Error whose inherited (not own) name is the
 * class's. Borrows message. +1. */
static ScrError *scr_wasm_error_make(int which, ScrStr *message) {
#ifdef SCR_WASM_JSPI
  if (which == SCR_WASM_SUSPEND_ERROR)
    scr_error_custom_prototype_hook = scr_wasm_error_proto_for_name;
#endif
  ScrError *e = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(e->name);
  const char *name = scr_wasm_error_names[which];
  e->name = scr_str_new(name, strlen(name));
  e->name_present = false;
  return e;
}

static void scr_wasm_throw_kind(int which, const char *msg) {
  ScrStr *s = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_wasm_error_make(which, s);
  scr_str_release(s);
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

static int scr_wasm_error_brand(const ScrError *e) {
  if (!e || e->vt != &scr_error_vts[SCR_ERR_ERROR] || e->name_present || !e->name) return -1;
  for (int i = 0; i < SCR_WASM_ERROR_KINDS; i++) {
    size_t n = strlen(scr_wasm_error_names[i]);
    if (e->name->len == n && !memcmp(e->name->data, scr_wasm_error_names[i], n)) return i;
  }
  return -1;
}

static void scr_wasm_type_error(const char *msg) { scr_throw_error_msg(SCR_ERR_TYPE, msg, strlen(msg)); }
static void scr_wasm_range_error(const char *msg) { scr_throw_error_msg(SCR_ERR_RANGE, msg, strlen(msg)); }

static const char *scr_wasm_trap_message(int code) {
  switch (code) {
    case SCR_WASM_TRAP_MEMORY_OOB: return "memory access out of bounds";
    case SCR_WASM_TRAP_DIV_BY_ZERO: return "divide by zero";
    case SCR_WASM_TRAP_DIV_UNREPRESENTABLE: return "divide result unrepresentable";
    case SCR_WASM_TRAP_REM_BY_ZERO: return "remainder by zero";
    case SCR_WASM_TRAP_FLOAT_UNREPRESENTABLE: return "float unrepresentable in integer range";
    case SCR_WASM_TRAP_TABLE_OOB: return "table index is out of bounds";
    case SCR_WASM_TRAP_SIGNATURE: return "null function or function signature mismatch";
    case SCR_WASM_TRAP_NULL: return "dereferencing a null pointer";
    case SCR_WASM_TRAP_ELEM_SEGMENT: return "element segment out of bounds";
    default: return "unreachable";
  }
}

/* Throws the JavaScript error for a trap code (nothing for HOST: its
 * exception is already pending). */
static void scr_wasm_throw_trap(int code) {
  if (code == SCR_WASM_TRAP_HOST) return;
  if (code == SCR_WASM_TRAP_EXHAUSTION) {
    scr_wasm_range_error("Maximum call stack size exceeded");
    return;
  }
  scr_wasm_throw_kind(SCR_WASM_RUNTIME_ERROR, scr_wasm_trap_message(code));
}

#ifdef SCR_WASM_JSPI
/* ── WebAssembly.Suspending ──────────────────────────────────────────── */

/* The instance function an exported WebAssembly function value calls
 * (defined below the export call). */
static ScrWasmFuncRef *scr_wasm_funcref_of(const ScrDyn *v);

/* new WebAssembly.Suspending(fn): a handle wrapping the JavaScript function
 * that an imported function marked with it calls. scr_wasm_import_call
 * suspends the calling stack on the promise that function returns. */
typedef struct ScrWasmSuspending {
  size_t rc;
  ScrDyn *fn; /* owned */
  ScrDyn *reader; /* owned, or NULL when no program class defines `then` */
} ScrWasmSuspending;

static void *scr_wasm_suspending_retain(void *p) {
  ((ScrWasmSuspending *)p)->rc++;
  return p;
}

static void scr_wasm_suspending_release(void *p) {
  ScrWasmSuspending *s = p;
  if (--s->rc) return;
  scr_dyn_release(s->fn);
  scr_dyn_release(s->reader);
  free(s);
}

static ScrDyn *scr_wasm_suspending_prototype(void);

static const ScrDynHandleOps scr_wasm_suspending_ops = {
    .cls = "Suspending",
    .retain = scr_wasm_suspending_retain,
    .release = scr_wasm_suspending_release,
    .to_string_tag = "WebAssembly.Suspending",
    .prototype = scr_wasm_suspending_prototype,
};

/* Whether `v` is a WebAssembly.Suspending object. */
static bool scr_wasm_is_suspending(const ScrDyn *v) {
  return v && v->kind == SCR_DYN_HANDLE && v->v.handle.tag == SCR_DYNH_WASM_SUSPENDING;
}

static ScrWasmSuspending *scr_wasm_suspending_of(const ScrDyn *v) {
  return scr_wasm_is_suspending(v) ? v->v.handle.ptr : NULL;
}

/* The program's class-thenable reader, registered once per script thread at
 * startup by the code that reads WebAssembly.Suspending as a value: a wrapper
 * built from that value has no call site to carry the reader, and a class
 * instance returned by its import keeps `then` on the prototype, which only
 * the compiled reader finds. The registration is thread-local because the
 * reader belongs to the thread that made it: a worker registers its own at
 * its startup, from its own heap. */
static SCR_TL ScrDyn *scr_wasm_suspending_program_reader;
/* Whether this thread's reader cleanup is on its exit stack. The cleanup
 * clears it, matching scr_wasm_stack_accessor_cleanup, so a thread that is
 * past its cleanup and registers again still frees what it stores. */
static SCR_TL bool scr_wasm_suspending_reader_registered = false;

/* A script thread's reader dies with the thread: a short-lived worker that
 * built a Suspending from the constructor value would otherwise lose the
 * reference the registration took. */
static void scr_wasm_suspending_reader_cleanup(void) {
  scr_dyn_release(scr_wasm_suspending_program_reader);
  scr_wasm_suspending_program_reader = NULL;
  scr_wasm_suspending_reader_registered = false;
}

void scr_wasm_set_suspending_reader(ScrDyn *reader) {
  if (!scr_wasm_suspending_reader_registered) {
    /* Without the exit cleanup a reader this thread stored would never be
     * released, so a thread that cannot register one keeps its slot empty
     * (the wrapper then adopts nothing, as it did before any registration)
     * and the next call retries. */
    if (scr_atexit(scr_wasm_suspending_reader_cleanup) != 0) return;
    scr_wasm_suspending_reader_registered = true;
  }
  ScrDyn *kept = reader && scr_dyn_is_callable(reader) ? scr_dyn_retain(reader) : NULL;
  scr_dyn_release(scr_wasm_suspending_program_reader);
  scr_wasm_suspending_program_reader = kept;
}

ScrDyn *scr_wasm_suspending_new(ScrDyn *fn, ScrDyn *reader) {
  static SCR_TL bool installed;
  if (!installed) {
    installed = true;
    scr_dyn_handle_install(SCR_DYNH_WASM_SUSPENDING, &scr_wasm_suspending_ops);
  }
  if (!fn || !scr_dyn_is_callable(fn)) {
    scr_wasm_type_error("WebAssembly.Suspending(): Argument 0 must be a function");
    return NULL;
  }
  /* A WebAssembly function is callable, but V8 wraps only a JavaScript
   * function: a wasm export would be called through this module's import
   * type, which its own signature need not match. */
  if (scr_wasm_funcref_of(fn)) {
    scr_wasm_type_error("WebAssembly.Suspending(): Argument 0 must not be a WebAssembly function");
    return NULL;
  }
  ScrWasmSuspending *s = calloc(1, sizeof *s);
  if (!s) scr_trap("scriptc: out of memory\n");
  s->rc = 1;
  s->fn = scr_dyn_retain(fn);
  const ScrDyn *carried = reader != NULL ? reader : scr_wasm_suspending_program_reader;
  s->reader = carried && scr_dyn_is_callable(carried) ? scr_dyn_retain((ScrDyn *)carried) : NULL;
  ScrDyn *d = scr_dyn_new_handle(s, SCR_DYNH_WASM_SUSPENDING);
  scr_wasm_suspending_release(s); /* the box holds its own reference */
  return d;
}

#endif /* SCR_WASM_JSPI */

/* ── the trap guard ──────────────────────────────────────────────────── */

/* AddressSanitizer intercepts siglongjmp and warns when it cannot tell the
 * extent of the running stack, as on the runtime's async fibers. Sanitized
 * builds therefore jump with a pair no runtime intercepts and unpoison the
 * abandoned frames themselves: the compiler's builtin pair, or on AArch64,
 * where the compiler has no builtin setjmp lowering, the pair below. */
#if defined(SCR_WASM_ASAN) && defined(__aarch64__)
void __asan_unpoison_memory_region(void const volatile *addr, size_t size);
/* x19-x28, the frame and link registers, sp and d8-d15: the registers the
 * AArch64 procedure call standard has a callee preserve. */
typedef uint64_t ScrWasmJmp[21];
__attribute__((naked, noinline, returns_twice)) static int scr_wasm_setjmp(ScrWasmJmp buf) {
  __asm__ volatile("stp x19, x20, [x0, #0]\n"
                   "stp x21, x22, [x0, #16]\n"
                   "stp x23, x24, [x0, #32]\n"
                   "stp x25, x26, [x0, #48]\n"
                   "stp x27, x28, [x0, #64]\n"
                   "stp x29, x30, [x0, #80]\n"
                   "mov x16, sp\n"
                   "str x16, [x0, #96]\n"
                   "stp d8, d9, [x0, #104]\n"
                   "stp d10, d11, [x0, #120]\n"
                   "stp d12, d13, [x0, #136]\n"
                   "stp d14, d15, [x0, #152]\n"
                   "mov w0, #0\n"
                   "ret\n");
}
/* Returns 1 from the scr_wasm_setjmp call that filled buf. */
__attribute__((naked, noinline, noreturn)) static void scr_wasm_longjmp(ScrWasmJmp buf) {
  __asm__ volatile("ldp x19, x20, [x0, #0]\n"
                   "ldp x21, x22, [x0, #16]\n"
                   "ldp x23, x24, [x0, #32]\n"
                   "ldp x25, x26, [x0, #48]\n"
                   "ldp x27, x28, [x0, #64]\n"
                   "ldp x29, x30, [x0, #80]\n"
                   "ldr x16, [x0, #96]\n"
                   "mov sp, x16\n"
                   "ldp d8, d9, [x0, #104]\n"
                   "ldp d10, d11, [x0, #120]\n"
                   "ldp d12, d13, [x0, #136]\n"
                   "ldp d14, d15, [x0, #152]\n"
                   "mov w0, #1\n"
                   "ret\n");
}
#define SCR_WASM_SETJMP(buf) scr_wasm_setjmp(buf)
#define SCR_WASM_LONGJMP(buf) scr_wasm_longjmp(buf)
#elif defined(SCR_WASM_ASAN)
void __asan_unpoison_memory_region(void const volatile *addr, size_t size);
typedef void *ScrWasmJmp[5];
#define SCR_WASM_SETJMP(buf) __builtin_setjmp(buf)
#define SCR_WASM_LONGJMP(buf) __builtin_longjmp(buf, 1)
#elif defined(_WIN32)
/* The runtime's own jump pair, which saves and restores every Win64
 * nonvolatile register (scr_wasm_jump_win.h). */
#define SCR_WASM_SETJMP(buf) scr_wasm_setjmp_win(buf)
#define SCR_WASM_LONGJMP(buf) scr_wasm_longjmp_win(buf)
#else
typedef sigjmp_buf ScrWasmJmp;
#define SCR_WASM_SETJMP(buf) sigsetjmp(buf, 0)
#define SCR_WASM_LONGJMP(buf) siglongjmp(buf, 1)
#endif


typedef struct ScrWasmEntry {
  ScrWasmJmp jmp;
  struct ScrWasmEntry *prev;
  uintptr_t frame; /* the entry's frame address: exhaustion resumes below it */
} ScrWasmEntry;

/* Code with explicit bounds checks: the lowest stack address translated
 * code may use before it traps with stack exhaustion (translate.ts checks
 * it in the entry of every function through which the stack can grow
 * without bound): the runtime's own stack guard for the running stack
 * (thread or async fiber), read at each outermost export call. Declared
 * here because scr_wasm_fiber_enter mirrors it across a fiber switch; the
 * translated code loads it as a thread-local. */
_Thread_local uint64_t scr_wasm_stack_limit;

/* One stack's WebAssembly execution state: the trap entry stack, whether
 * translated code is on top, the trap code of the call being unwound, and
 * the stack limit translated code checks. A thread's main stack uses
 * scr_wasm_main_state. An async fiber carries a record of its own in a slot
 * scr_async.c's SCR_WASM_FIBER_STATE build hands to scr_wasm_fiber_enter on
 * every fiber switch; the record is created on the fiber's first entry into
 * Wasm and freed with the fiber. A fiber parked inside an import therefore
 * keeps its trap stack and stack limit while another fiber or the main
 * stack runs Wasm. */
typedef struct ScrWasmCall ScrWasmCall;

typedef struct ScrWasmFiberState {
  ScrWasmEntry *top;
  bool running; /* translated code (not an import) is on top */
  int trap_code;
  /* scr_wasm_stack_limit's value for this stack (see above). */
  uint64_t stack_limit;
  /* WebAssembly.Suspending (stack switching): whether translated code on
   * this stack may suspend, and the JavaScript frames between it and the
   * promising entry. */
  bool suspendable;
  uint32_t non_wasm_depth;
  /* The innermost live call on this stack. The chain follows the fiber (a
   * parked call's frames are on its stack), so two suspended promising calls
   * keep their own records while the other resumes. */
  ScrWasmCall *call_top;
} ScrWasmFiberState;

/* One live Wasm call's retained externrefs. Translated code holds references
 * without a count, so a value an import returned, or a store replaced, stays
 * retained until the call that can still use it returns. The innermost call
 * owns the values its imports returned (its frames receive them), and a
 * store's old value goes to every live call, because a frame on any of them
 * may hold it, one parked on another stack included. Each call releases its
 * own set when it returns, so a call stalled inside an import does not keep
 * the values of every call that finished after it. */
struct ScrWasmCall {
  ScrWasmCall *prev; /* the caller's call on this stack */
  /* Every live call record of the thread, so a store can retain its old value
   * for the frames of any stack (the caller's fiber and other fibers alike). */
  ScrWasmCall *thread_prev, *thread_next;
  ScrDyn **kept;
  size_t kept_count, kept_cap;
};
/* Every live call record on this thread, across fibers and stacks. */
static _Thread_local ScrWasmCall *scr_wasm_calls;
/* Returned records are reused, so an export called in a loop allocates none. */
static _Thread_local ScrWasmCall *scr_wasm_call_spare;

/* Thread-local in every build: each thread runs its own instances, and
 * the fault handler reads them. */
static _Thread_local ScrWasmFiberState scr_wasm_main_state;
/* The record of the running stack. NULL while a fiber's record has not been
 * created yet, with scr_wasm_state_slot naming its slot. */
static _Thread_local ScrWasmFiberState *scr_wasm_state;
/* The running fiber's slot for its record (NULL on the main stack). The
 * record is created on first entry into Wasm, so a fiber that never runs
 * Wasm costs nothing. */
static _Thread_local void **scr_wasm_state_slot;

/* The running stack's record, creating a fiber's on first use. */
static ScrWasmFiberState *scr_wasm_live(void) {
  ScrWasmFiberState *s = scr_wasm_state;
  if (s != NULL) return s;
  if (scr_wasm_state_slot == NULL) return &scr_wasm_main_state;
  s = *scr_wasm_state_slot;
  if (s == NULL) {
    s = calloc(1, sizeof *s);
    if (!s) scr_trap("scriptc: out of memory\n");
    *scr_wasm_state_slot = s;
  }
  scr_wasm_state = s;
  return s;
}

#if SCR_WASM_SIGNALS
/* The fault handler's reader. A fault inside translated code always has its
 * stack's record created, so this never allocates (handlers may not). */
static ScrWasmFiberState *scr_wasm_signal_live(void) {
  return scr_wasm_state != NULL ? scr_wasm_state : &scr_wasm_main_state;
}
#endif

/* Binds this thread's state to the stack that is now running (scr_async.c):
 * `slot` is the fiber's field for its record, NULL for the main stack. */
void scr_wasm_fiber_enter(void **slot) {
  scr_wasm_state_slot = slot;
  scr_wasm_state = slot != NULL ? *slot : &scr_wasm_main_state;
  scr_wasm_stack_limit = scr_wasm_state != NULL ? scr_wasm_state->stack_limit : 0;
}

/* Releases a finished fiber's record (scr_async.c; the slot dies with the
 * fiber). The references the fiber kept are on the thread's list and are
 * released when the last live Wasm call on the thread returns. */
void scr_wasm_fiber_state_free(void *state) {
  if (state == NULL) return;
  free(state);
}

static void scr_wasm_keep_in(ScrWasmCall *call, ScrDyn *d) {
  if (call->kept_count == call->kept_cap) {
    size_t cap = call->kept_cap ? call->kept_cap * 2 : 16;
    ScrDyn **grown = realloc(call->kept, cap * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    call->kept = grown;
    call->kept_cap = cap;
  }
  call->kept[call->kept_count++] = scr_dyn_retain(d);
}

/* An import's externref result: only the innermost call's frames hold it. */
static void scr_wasm_keep(ScrDyn *d) {
  ScrWasmCall *call = scr_wasm_live()->call_top;
  if (call) scr_wasm_keep_in(call, d);
  else scr_dyn_retain(d); /* no guest frame: unreachable from import calls */
}

/* A store's old value: any live call's frames may still hold it, on this
 * stack or on another fiber's. */
static void scr_wasm_keep_all(ScrDyn *d) {
  if (!scr_wasm_calls) return; /* a JavaScript store outside translated code */
  for (ScrWasmCall *call = scr_wasm_calls; call; call = call->thread_next)
    scr_wasm_keep_in(call, d);
}

static void scr_wasm_release_kept(ScrWasmCall *call) {
  while (call->kept_count) scr_dyn_release(call->kept[--call->kept_count]);
}

#ifdef SCR_WASM_ASAN
/* Uninstrumented, so the sanitizer inserts no __asan_handle_no_return
 * before the jump; the abandoned frames are unpoisoned below. */
__attribute__((no_sanitize("address")))
#else
_Noreturn
#endif
void scr_wasm_trap(int32_t code) {
  ScrWasmFiberState *state = scr_wasm_live();
  ScrWasmEntry *top = state->top;
  if (!top) scr_trap("scriptc: WebAssembly trap outside an export call\n");
  state->running = false;
  state->trap_code = code;
#ifdef SCR_WASM_ASAN
  /* The real frame address: a local's address may be on the sanitizer's
   * fake stack. */
  uintptr_t low = ((uintptr_t)__builtin_frame_address(0) & ~(uintptr_t)15) - 256;
  if (top->frame > low && top->frame - low < ((uintptr_t)256 << 20))
    __asan_unpoison_memory_region((void *)low, top->frame - low);
#endif
  SCR_WASM_LONGJMP(top->jmp);
}

#if SCR_WASM_SIGNALS
static void scr_wasm_thread_init(void);
static void scr_wasm_guard_fiber(uintptr_t frame);
#endif

/* Windows knows the running stack's extent too (GetCurrentThreadStackLimits,
 * in scr_context.c), so the check is armed there as well: without it a
 * module that recurses past the stack faults on the guard page instead of
 * trapping. The guard follows the running stack, so the limit is the one for
 * the thread or fiber this export call runs on. The trap must fire while
 * there is still room to build the RangeError and unwind to the export's
 * frame, so the limit sits this much above the runtime's guard reserve. */
#if defined(_WIN32)
#define SCR_WASM_STACK_MARGIN ((uint64_t)1 << 20)
#endif

static void scr_wasm_set_stack_limit(void) {
#if !defined(__wasi__)
  ScrWasmFiberState *state = scr_wasm_live();
  if (!scr_stack_guard) scr_stack_guard_init();
#if defined(_WIN32)
  if (scr_stack_guard != 0)
    state->stack_limit = (uint64_t)scr_stack_guard + SCR_WASM_STACK_MARGIN;
#else
  state->stack_limit = scr_stack_guard;
#endif
  scr_wasm_stack_limit = state->stack_limit;
#endif
}

/* Calls a thunk (or `call` on `code`, a function reference's code) with
 * traps caught; answers a SCR_WASM_TRAP_* code. */
static __attribute__((noinline)) int scr_wasm_enter_ref(ScrWasmThunk fn, ScrWasmCallThunk call, void *ref_code,
                                                        void *inst, const uint64_t *args, uint64_t *results) {
#if SCR_WASM_SIGNALS
  scr_wasm_thread_init();
#endif
  ScrWasmFiberState *state = scr_wasm_live();
  ScrWasmCall *frame = scr_wasm_call_spare;
  if (frame != NULL) scr_wasm_call_spare = frame->prev;
  else {
    frame = malloc(sizeof *frame);
    if (!frame) scr_trap("scriptc: out of memory\n");
    frame->kept = NULL;
    frame->kept_cap = 0;
  }
  frame->prev = state->call_top;
  frame->kept_count = 0;
  state->call_top = frame;
  frame->thread_prev = NULL;
  frame->thread_next = scr_wasm_calls;
  if (scr_wasm_calls) scr_wasm_calls->thread_prev = frame;
  scr_wasm_calls = frame;
  ScrWasmEntry entry;
  entry.prev = state->top;
  entry.frame = (uintptr_t)__builtin_frame_address(0);
  if (!entry.prev) {
    scr_wasm_set_stack_limit();
#if SCR_WASM_SIGNALS
    scr_wasm_guard_fiber(entry.frame);
#endif
  }
  bool was_running = state->running;
  state->top = &entry;
  int code = 0;
  if (SCR_WASM_SETJMP(entry.jmp) == 0) {
    state->running = true;
    if (call) call(ref_code, inst, args, results);
    else fn(inst, args, results);
  } else {
    code = state->trap_code;
  }
  state->running = was_running;
  state->top = entry.prev;
  return code;
}

static int scr_wasm_enter(ScrWasmThunk fn, void *inst, const uint64_t *args, uint64_t *results) {
  return scr_wasm_enter_ref(fn, NULL, NULL, inst, args, results);
}

/* Called by each caller of scr_wasm_enter once it has converted the
 * call's results: after the outermost call, the references kept for it
 * (import results, and references a table or global replaced while the
 * guest could still hold them) are released. The results' externrefs are
 * borrowed from that list until then. */
static void scr_wasm_leave(void) {
  /* The call that entered has returned: no frame of it can still hold a
   * reference it kept, and the caller's call (if any) keeps its own copies. */
  ScrWasmFiberState *state = scr_wasm_live();
  ScrWasmCall *call = state->call_top;
  if (call == NULL) return;
  scr_wasm_release_kept(call);
  state->call_top = call->prev;
  if (call->thread_prev) call->thread_prev->thread_next = call->thread_next;
  else scr_wasm_calls = call->thread_next;
  if (call->thread_next) call->thread_next->thread_prev = call->thread_prev;
  call->prev = scr_wasm_call_spare;
  scr_wasm_call_spare = call;
}

static void scr_wasm_init_thunk(void *inst, const uint64_t *args, uint64_t *results) {
  (void)args;
  (void)results;
  scr_wasm_host_of(inst)->desc->init(inst);
}

static void scr_wasm_start_thunk(void *inst, const uint64_t *args, uint64_t *results) {
  (void)args;
  (void)results;
  scr_wasm_host_of(inst)->desc->start(inst);
}

/* ── memories and the fault handler ──────────────────────────────────── */

#if SCR_WASM_SIGNALS
/* Reservations of this thread's guarded memories, read by the fault
 * handler (faults are synchronous, so nothing changes under it). */
typedef struct {
  uintptr_t start, end;
} ScrWasmRange;
static _Thread_local ScrWasmRange *scr_wasm_ranges;
static _Thread_local size_t scr_wasm_range_count, scr_wasm_range_cap;
static _Thread_local bool scr_wasm_altstack_ready;

static struct sigaction scr_wasm_prev_segv, scr_wasm_prev_bus;
static pthread_once_t scr_wasm_handler_once = PTHREAD_ONCE_INIT;
static bool scr_wasm_handler_installed;

static void scr_wasm_range_add(uint8_t *base, uint64_t len) {
  if (scr_wasm_range_count == scr_wasm_range_cap) {
    size_t cap = scr_wasm_range_cap ? scr_wasm_range_cap * 2 : 8;
    ScrWasmRange *grown = realloc(scr_wasm_ranges, cap * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    scr_wasm_ranges = grown;
    scr_wasm_range_cap = cap;
  }
  scr_wasm_ranges[scr_wasm_range_count++] = (ScrWasmRange){(uintptr_t)base, (uintptr_t)base + len};
}

static void scr_wasm_range_remove(uint8_t *base) {
  for (size_t i = 0; i < scr_wasm_range_count; i++) {
    if (scr_wasm_ranges[i].start == (uintptr_t)base) {
      scr_wasm_ranges[i] = scr_wasm_ranges[--scr_wasm_range_count];
      return;
    }
  }
}

static _Noreturn __attribute__((noinline, used)) void scr_wasm_fault_trampoline(int32_t code) {
  scr_wasm_trap(code);
  __builtin_unreachable();
}

/* Moves the interrupted context to scr_wasm_fault_trampoline(code). With
 * `stack` nonzero the trampoline runs at that stack address (exhaustion);
 * otherwise below the interrupted stack pointer. */
static bool scr_wasm_redirect(void *context, int32_t code, uintptr_t stack) {
  ucontext_t *uc = context;
  uintptr_t target = (uintptr_t)&scr_wasm_fault_trampoline;
#if defined(__APPLE__) && defined(__x86_64__)
  uintptr_t sp = stack ? stack : (uintptr_t)uc->uc_mcontext->__ss.__rsp - 256;
  sp = (sp & ~(uintptr_t)15) - 8; /* as after a call */
  uc->uc_mcontext->__ss.__rsp = sp;
  uc->uc_mcontext->__ss.__rdi = (uint64_t)(uint32_t)code;
  uc->uc_mcontext->__ss.__rip = target;
  return true;
#elif defined(__APPLE__) && defined(__aarch64__)
  uintptr_t sp = stack ? stack : (uintptr_t)__darwin_arm_thread_state64_get_sp(uc->uc_mcontext->__ss) - 256;
  sp &= ~(uintptr_t)15;
  __darwin_arm_thread_state64_set_sp(uc->uc_mcontext->__ss, sp);
  uc->uc_mcontext->__ss.__x[0] = (uint64_t)(uint32_t)code;
  __darwin_arm_thread_state64_set_lr_fptr(uc->uc_mcontext->__ss, (void *)target);
  __darwin_arm_thread_state64_set_pc_fptr(uc->uc_mcontext->__ss, (void *)target);
  return true;
#elif defined(__linux__) && defined(__x86_64__)
  uintptr_t sp = stack ? stack : (uintptr_t)uc->uc_mcontext.gregs[REG_RSP] - 256;
  sp = (sp & ~(uintptr_t)15) - 8;
  uc->uc_mcontext.gregs[REG_RSP] = (greg_t)sp;
  uc->uc_mcontext.gregs[REG_RDI] = (greg_t)(uint32_t)code;
  uc->uc_mcontext.gregs[REG_RIP] = (greg_t)target;
  return true;
#elif defined(__linux__) && defined(__aarch64__)
  uintptr_t sp = stack ? stack : (uintptr_t)uc->uc_mcontext.sp - 256;
  sp &= ~(uintptr_t)15;
  uc->uc_mcontext.sp = sp;
  uc->uc_mcontext.regs[0] = (uint64_t)(uint32_t)code;
  uc->uc_mcontext.regs[30] = target;
  uc->uc_mcontext.pc = target;
  return true;
#else
  (void)uc;
  (void)target;
  (void)code;
  (void)stack;
  return false;
#endif
}

static uintptr_t scr_wasm_context_sp(void *context) {
  ucontext_t *uc = context;
#if defined(__APPLE__) && defined(__x86_64__)
  return (uintptr_t)uc->uc_mcontext->__ss.__rsp;
#elif defined(__APPLE__) && defined(__aarch64__)
  return (uintptr_t)__darwin_arm_thread_state64_get_sp(uc->uc_mcontext->__ss);
#elif defined(__linux__) && defined(__x86_64__)
  return (uintptr_t)uc->uc_mcontext.gregs[REG_RSP];
#elif defined(__linux__) && defined(__aarch64__)
  return (uintptr_t)uc->uc_mcontext.sp;
#else
  (void)uc;
  return 0;
#endif
}

static void scr_wasm_chain(int sig, siginfo_t *info, void *context) {
  struct sigaction *prev = sig == SIGBUS ? &scr_wasm_prev_bus : &scr_wasm_prev_segv;
  if (prev->sa_flags & SA_SIGINFO) {
    if (prev->sa_sigaction) {
      prev->sa_sigaction(sig, info, context);
      return;
    }
  } else if (prev->sa_handler != SIG_DFL && prev->sa_handler != SIG_IGN) {
    prev->sa_handler(sig);
    return;
  }
  /* The default action: restore it and let the faulting instruction run
   * again, so the process dies of the original signal. */
  sigaction(sig, prev, NULL);
}

static void scr_wasm_fault(int sig, siginfo_t *info, void *context) {
  ScrWasmFiberState *state = scr_wasm_signal_live();
  if (state->running && state->top) {
    uintptr_t addr = (uintptr_t)info->si_addr;
    for (size_t i = 0; i < scr_wasm_range_count; i++) {
      if (addr >= scr_wasm_ranges[i].start && addr < scr_wasm_ranges[i].end) {
        if (scr_wasm_redirect(context, SCR_WASM_TRAP_MEMORY_OOB, 0)) return;
      }
    }
    uintptr_t sp = scr_wasm_context_sp(context);
    if (sp && addr + 65536 >= sp && addr <= sp + 65536) {
      /* Stack exhaustion: resume below the export entry's frame, over the
       * abandoned translated frames. */
      uintptr_t below = state->top->frame - 4096;
      if (scr_wasm_redirect(context, SCR_WASM_TRAP_EXHAUSTION, below)) return;
    }
  }
  scr_wasm_chain(sig, info, context);
}

static void scr_wasm_forget_stack(uintptr_t low);

static void scr_wasm_install_handler(void) {
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_sigaction = scr_wasm_fault;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGSEGV, &sa, &scr_wasm_prev_segv) == 0 && sigaction(SIGBUS, &sa, &scr_wasm_prev_bus) == 0) {
    scr_wasm_handler_installed = true;
    scr_wasm_stack_unmapped = scr_wasm_forget_stack;
  }
}

/* The thread's own stack, which the system ends with a guard page. */
static _Thread_local uintptr_t scr_wasm_thread_low, scr_wasm_thread_high;
/* The lowest page already protected for a fiber's own mapping, and the
 * stack guard of the last stack the fallback below reasoned about. */
static _Thread_local uintptr_t scr_wasm_guarded_low;
static _Thread_local uintptr_t scr_wasm_guarded_stack;

/* A fiber stack mapping is going away (scr_async.h scr_wasm_stack_unmapped):
 * forget its guarded-page record, or a later mmap that reuses the address
 * would skip installing the guard page on the fresh, writable mapping.
 * Clearing both entries is conservative and cheap: the next export call
 * re-checks, and an already-protected page takes a no-op mprotect. */
static void scr_wasm_forget_stack(uintptr_t low) {
  (void)low;
  scr_wasm_guarded_low = 0;
  scr_wasm_guarded_stack = 0;
}

/* Translated code checks no stack guard, so recursion in it runs to the
 * mapping's edge. The runtime's guard page ends the fiber's mapping (see
 * scr_async.h), and the first export call on a fiber additionally protects
 * the lowest page of the stack it runs on, so the fault lands one page
 * early and the handler reports stack exhaustion rather than a memory
 * access. The fiber names its own stack (scr_fiber_native_stack), which is
 * right for every fiber size — an ordinary 512 KiB stack and a module
 * evaluation body's SCR_MODULE_STACK alike. The page stays protected while
 * the runtime reuses a pooled stack. A stack the accessor does not name
 * falls back to the guard arithmetic, and a frame on the thread's own stack
 * needs no page. */
static void scr_wasm_guard_fiber(uintptr_t frame) {
  if (!scr_wasm_handler_installed) return;
  long page = sysconf(_SC_PAGESIZE);
  if (page <= 0) return;
  uintptr_t low;
  size_t size;
  if (scr_fiber_native_stack(&low, &size)) {
    if (frame >= low && frame < low + size) {
      if (frame <= low + (uintptr_t)page || low == scr_wasm_guarded_low) return;
      scr_wasm_guarded_low = low;
      (void)mprotect((void *)low, (size_t)page, PROT_NONE);
      return;
    }
    /* Another stack entirely (a nested entry switched the fiber away):
     * fall through to the generic checks. */
  }
  uintptr_t guard = scr_stack_guard;
  if (!guard || guard == scr_wasm_guarded_stack) return;
  scr_wasm_guarded_stack = guard;
  if (!scr_wasm_thread_high) {
#if defined(__APPLE__)
    pthread_t self = pthread_self();
    scr_wasm_thread_high = (uintptr_t)pthread_get_stackaddr_np(self);
    scr_wasm_thread_low = scr_wasm_thread_high - pthread_get_stacksize_np(self);
#else
    pthread_attr_t attr;
    if (pthread_getattr_np(pthread_self(), &attr) == 0) {
      void *addr;
      size_t got;
      if (pthread_attr_getstack(&attr, &addr, &got) == 0) {
        scr_wasm_thread_low = (uintptr_t)addr;
        scr_wasm_thread_high = (uintptr_t)addr + got;
      }
      pthread_attr_destroy(&attr);
    }
#endif
  }
  if (frame >= scr_wasm_thread_low && frame < scr_wasm_thread_high) return;
  low = guard - (scr_stack_guard_for(0, SCR_FIBER_STACK));
  if ((low & ((uintptr_t)page - 1)) != 0) return;
  if (frame <= low + (uintptr_t)page || frame >= low + SCR_FIBER_STACK) return;
  (void)mprotect((void *)low, (size_t)page, PROT_NONE);
}

/* Per thread: an alternate signal stack, so exhaustion faults can be
 * handled. A thread that already has one keeps it. */
static void scr_wasm_thread_init(void) {
  if (scr_wasm_altstack_ready || !scr_wasm_handler_installed) return;
  scr_wasm_altstack_ready = true;
  stack_t current;
  if (sigaltstack(NULL, &current) == 0 && !(current.ss_flags & SS_DISABLE) && current.ss_size >= 32768) return;
  size_t size = 65536;
  void *mem = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (mem == MAP_FAILED) return;
  stack_t ss = {.ss_sp = mem, .ss_size = size, .ss_flags = 0};
  sigaltstack(&ss, NULL);
}
#endif

/* Checked memories (explicit bounds checks, no guard pages) keep one base
 * address for their whole life: the ArrayBuffer of `memory.buffer` and
 * every view of it alias the storage, so growing must not move it. The
 * address space for the memory's largest size is reserved once and pages
 * are committed as the memory grows. Hosts without address-space
 * reservation (WASI) move the storage only while no buffer has been
 * handed out; after that, growth that would move it fails (-1, a
 * RangeError for Memory.prototype.grow). */
#if defined(_WIN32)
#define SCR_WASM_STABLE_RESERVE 1
static uint8_t *scr_wasm_reserve(uint64_t bytes) {
  return VirtualAlloc(NULL, (SIZE_T)bytes, MEM_RESERVE, PAGE_NOACCESS);
}
static bool scr_wasm_commit(uint8_t *base, uint64_t from, uint64_t to) {
  return to == from || VirtualAlloc(base + from, (SIZE_T)(to - from), MEM_COMMIT, PAGE_READWRITE) != NULL;
}
static void scr_wasm_unreserve(ScrWasmMemory *m) {
  if (m->base) VirtualFree(m->base, 0, MEM_RELEASE);
}
#elif !defined(__wasi__)
#define SCR_WASM_STABLE_RESERVE 1
static uint8_t *scr_wasm_reserve(uint64_t bytes) {
#if !defined(MAP_NORESERVE)
#define MAP_NORESERVE 0
#endif
  void *base = mmap(NULL, bytes, PROT_NONE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
  return base == MAP_FAILED ? NULL : base;
}
static bool scr_wasm_commit(uint8_t *base, uint64_t from, uint64_t to) {
  return to == from || mprotect(base + from, to - from, PROT_READ | PROT_WRITE) == 0;
}
static void scr_wasm_unreserve(ScrWasmMemory *m) {
  if (m->base) munmap(m->base, m->reserved);
}
#else
static void scr_wasm_unreserve(ScrWasmMemory *m) { free(m->base); }
#endif

static ScrWasmMemory *scr_wasm_memory_retain(ScrWasmMemory *m) {
  m->rc++;
  return m;
}

/* True when JavaScript holds none of the memory's ArrayBuffers or views
 * over them: each byte store's only reference is the memory's own. */
static bool scr_wasm_memory_unexposed(const ScrWasmMemory *m) {
  for (size_t i = 0; i < m->exposed_count; i++)
    if (m->exposed[i]->rc != 1) return false;
  return true;
}

static void scr_wasm_memory_free(ScrWasmMemory *m) {
  for (size_t i = 0; i < m->exposed_count; i++) scr_bytes_release(m->exposed[i]);
  free(m->exposed);
#if SCR_WASM_SIGNALS
  if (m->guarded) {
    scr_wasm_range_remove(m->base);
    munmap(m->base, m->reserved);
  } else
#endif
    scr_wasm_unreserve(m);
  free(m);
}

/* Released memories whose storage JavaScript still reaches through a
 * buffer; freed once it no longer does (checked whenever a memory is
 * created or released). */
static _Thread_local ScrWasmMemory *scr_wasm_parked;

static void scr_wasm_sweep_parked(void) {
  for (ScrWasmMemory **p = &scr_wasm_parked; *p;) {
    ScrWasmMemory *m = *p;
    if (scr_wasm_memory_unexposed(m)) {
      *p = m->next_parked;
      scr_wasm_memory_free(m);
    } else {
      p = &m->next_parked;
    }
  }
}

static void scr_wasm_memory_release(ScrWasmMemory *m) {
  if (!m || --m->rc) return;
  scr_dyn_release(m->buffer);
  m->buffer = NULL;
  scr_wasm_sweep_parked();
  if (scr_wasm_memory_unexposed(m)) {
    scr_wasm_memory_free(m);
  } else {
    m->next_parked = scr_wasm_parked;
    scr_wasm_parked = m;
  }
}

/* A memory of `min` pages growing to at most `max` pages (UINT64_MAX:
 * no declared maximum); NULL with Node's RangeError pending when the
 * address space or memory is short. */
static ScrWasmMemory *scr_wasm_memory_new(uint64_t min, uint64_t max, bool guarded, const char *what) {
  if (scr_wasm_parked) scr_wasm_sweep_parked();
  ScrWasmMemory *m = calloc(1, sizeof *m);
  if (!m) scr_trap("scriptc: out of memory\n");
  m->rc = 1;
  m->declared_max = max;
  m->max_pages = max > SCR_WASM_MAX_PAGES ? SCR_WASM_MAX_PAGES : max;
  m->size = min * SCR_WASM_PAGE;
#if SCR_WASM_SIGNALS
  if (guarded) {
#if !defined(MAP_NORESERVE)
#define MAP_NORESERVE 0
#endif
    void *base = mmap(NULL, SCR_WASM_GUARD_RESERVATION, PROT_NONE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
    if (base == MAP_FAILED ||
        (m->size && mprotect(base, m->size, PROT_READ | PROT_WRITE) != 0)) {
      if (base != MAP_FAILED) munmap(base, SCR_WASM_GUARD_RESERVATION);
      free(m);
      char msg[200];
      snprintf(msg, sizeof msg, "%s: Out of memory: Cannot allocate Wasm memory for new instance", what);
      scr_wasm_range_error(msg);
      return NULL;
    }
    m->base = base;
    m->reserved = SCR_WASM_GUARD_RESERVATION;
    m->guarded = true;
    scr_wasm_range_add(m->base, m->reserved);
    return m;
  }
#else
  (void)guarded;
#endif
#if SCR_WASM_STABLE_RESERVE
  uint64_t reserve = m->max_pages * SCR_WASM_PAGE;
  m->base = reserve ? scr_wasm_reserve(reserve) : NULL;
  if (reserve && (!m->base || !scr_wasm_commit(m->base, 0, m->size))) {
    if (m->base) {
      m->reserved = reserve;
      scr_wasm_unreserve(m);
    }
#else
  m->base = m->size ? calloc(1, m->size) : NULL;
  if (m->size && !m->base) {
#endif
    free(m);
    char msg[200];
    snprintf(msg, sizeof msg, "%s: Out of memory: Cannot allocate Wasm memory for new instance", what);
    scr_wasm_range_error(msg);
    return NULL;
  }
#if SCR_WASM_STABLE_RESERVE
  m->reserved = reserve;
#else
  m->reserved = m->size;
#endif
  return m;
}

/* Node detaches every ArrayBuffer a non-shared memory handed out when the
 * memory grows: their byteLength becomes 0 and their views become
 * unusable. The storage itself does not move here (guard pages and the
 * stable reservation keep the base), so the old owners are marked detached
 * instead of being released. */
static void scr_wasm_memory_detach_buffers(ScrWasmMemory *m) {
  for (size_t i = 0; i < m->exposed_count; i++) {
    ScrBytes *buffer = m->exposed[i];
    /* A zero-length buffer (a memory that started with no pages) is not a
     * detached one: the registry still has to mark it and its views. */
    buffer->len = 0;
    /* The registry refreshes every view over the buffer (a program that can
     * grow memory armed it); without it the owner's zero length still
     * answers ArrayBuffer.byteLength. */
    const ScrJsBufferOps *ops = scr_js_buffer_ops;
    if (ops != NULL && ops->detach != NULL) ops->detach(buffer);
  }
  scr_dyn_release(m->buffer);
  m->buffer = NULL;
}

/* Grows by `delta` pages; answers the previous page count or -1. */
static int64_t scr_wasm_memory_grow_by(ScrWasmMemory *m, uint64_t delta) {
  uint64_t old = m->size / SCR_WASM_PAGE;
  if (delta > m->max_pages || old + delta > m->max_pages) return -1;
  if (delta == 0) {
    scr_wasm_memory_detach_buffers(m);
    return (int64_t)old;
  }
  uint64_t size = (old + delta) * SCR_WASM_PAGE;
#if SCR_WASM_SIGNALS
  if (m->guarded) {
    if (mprotect(m->base + m->size, size - m->size, PROT_READ | PROT_WRITE) != 0) return -1;
    m->size = size;
    scr_wasm_memory_detach_buffers(m);
    return (int64_t)old;
  }
#endif
#if SCR_WASM_STABLE_RESERVE
  /* Committed pages read as zero; the base never moves. */
  if (size > m->reserved || !scr_wasm_commit(m->base, m->size, size)) return -1;
  m->size = size;
#else
  /* A buffer handed out aliases the storage: moving it would leave the
   * buffer's views reading freed memory. */
  if (m->buffer_exposed) return -1;
  uint8_t *grown = realloc(m->base, size);
  if (!grown) return -1;
  memset(grown + m->size, 0, size - m->size);
  m->base = grown;
  m->reserved = size;
  m->size = size;
#endif
  scr_wasm_memory_detach_buffers(m);
  return (int64_t)old;
}

static ScrWasmMemory *scr_wasm_inst_memory(void *inst) { return ((ScrWasmMemory **)inst)[2]; }

int32_t scr_wasm_memory_grow(void *inst, int32_t delta) {
  ScrWasmMemory *m = scr_wasm_inst_memory(inst);
  int64_t old = scr_wasm_memory_grow_by(m, (uint32_t)delta);
  ((void **)inst)[1] = m->base;
  return (int32_t)old;
}

static void scr_wasm_check_memory(ScrWasmMemory *m, uint32_t at, uint32_t n) {
  if ((uint64_t)at + n > m->size) scr_wasm_trap(SCR_WASM_TRAP_MEMORY_OOB);
}

void scr_wasm_memory_fill(void *inst, int32_t d, int32_t value, int32_t n) {
  ScrWasmMemory *m = scr_wasm_inst_memory(inst);
  scr_wasm_check_memory(m, (uint32_t)d, (uint32_t)n);
  if (n) memset(m->base + (uint32_t)d, value & 0xff, (uint32_t)n);
}

void scr_wasm_memory_copy(void *inst, int32_t d, int32_t s, int32_t n) {
  ScrWasmMemory *m = scr_wasm_inst_memory(inst);
  scr_wasm_check_memory(m, (uint32_t)d, (uint32_t)n);
  scr_wasm_check_memory(m, (uint32_t)s, (uint32_t)n);
  if (n) memmove(m->base + (uint32_t)d, m->base + (uint32_t)s, (uint32_t)n);
}

/* Instantiation reports an active data segment's failure with its
 * details (V8's "data segment N is out of bounds (offset ...)"). */
static _Thread_local bool scr_wasm_instantiating;
static _Thread_local struct {
  uint32_t seg, offset, length;
  uint64_t size;
} scr_wasm_segment_failure;

void scr_wasm_memory_init(void *inst, int32_t seg, int32_t d, int32_t s, int32_t n) {
  ScrWasmInst *host = scr_wasm_host_of(inst);
  const ScrWasmDataDesc *data = &host->desc->datas[seg];
  uint64_t len = host->data_dropped[seg] ? 0 : data->len;
  ScrWasmMemory *m = scr_wasm_inst_memory(inst);
  if ((uint64_t)(uint32_t)s + (uint32_t)n > len || (uint64_t)(uint32_t)d + (uint32_t)n > m->size) {
    if (scr_wasm_instantiating) {
      scr_wasm_segment_failure.seg = (uint32_t)seg;
      scr_wasm_segment_failure.offset = (uint32_t)d;
      scr_wasm_segment_failure.length = (uint32_t)n;
      scr_wasm_segment_failure.size = m->size;
      scr_wasm_trap(SCR_WASM_TRAP_DATA_SEGMENT);
    }
    scr_wasm_trap(SCR_WASM_TRAP_MEMORY_OOB);
  }
  if (n) memcpy(m->base + (uint32_t)d, data->data + (uint32_t)s, (uint32_t)n);
}

void scr_wasm_data_drop(void *inst, int32_t seg) { scr_wasm_host_of(inst)->data_dropped[seg] = true; }

/* ── tables ──────────────────────────────────────────────────────────── */

static ScrWasmTable *scr_wasm_table_new(char elem, uint64_t min, uint64_t max) {
  ScrWasmTable *t = calloc(1, sizeof *t);
  if (!t) scr_trap("scriptc: out of memory\n");
  t->rc = 1;
  t->elem = elem;
  t->size = (uint32_t)min;
  t->declared_max = max;
  t->max = max > SCR_WASM_MAX_TABLE ? SCR_WASM_MAX_TABLE : (uint32_t)max;
  t->elems = calloc(min ? min : 1, sizeof *t->elems);
  if (!t->elems) scr_trap("scriptc: out of memory\n");
  return t;
}

static ScrWasmTable *scr_wasm_table_retain(ScrWasmTable *t) {
  t->rc++;
  return t;
}

static void scr_wasm_table_release(ScrWasmTable *t) {
  if (!t || --t->rc) return;
  if (t->elem == 'x')
    for (uint32_t i = 0; i < t->size; i++) scr_dyn_release(t->elems[i]);
  free(t->elems);
  free(t);
}

static void *scr_wasm_ref_retain(char elem, void *v) {
  if (elem == 'x' && v) scr_dyn_retain(v);
  return v;
}

/* The reference a table or global slot drops: while a call runs, the guest
 * may still hold it in a local or on its operand stack (it read the slot
 * before the store), so it stays alive until the outermost call returns. */
static void scr_wasm_drop_ref(ScrDyn *old) {
  if (!old) return;
  scr_wasm_keep_all(old);
  scr_dyn_release(old);
}

static void scr_wasm_table_store(ScrWasmTable *t, uint32_t i, void *v) {
  void *old = t->elems[i];
  t->elems[i] = scr_wasm_ref_retain(t->elem, v);
  if (t->elem == 'x') scr_wasm_drop_ref(old);
}

static ScrWasmTable *scr_wasm_inst_table(void *inst, int32_t t) { return ((ScrWasmTable **)inst)[4 + t]; }

void *scr_wasm_table_get(void *inst, int32_t ti, int32_t i) {
  ScrWasmTable *t = scr_wasm_inst_table(inst, ti);
  if ((uint32_t)i >= t->size) scr_wasm_trap(SCR_WASM_TRAP_TABLE_OOB);
  return t->elems[(uint32_t)i];
}

void scr_wasm_table_set(void *inst, int32_t ti, int32_t i, void *value) {
  ScrWasmTable *t = scr_wasm_inst_table(inst, ti);
  if ((uint32_t)i >= t->size) scr_wasm_trap(SCR_WASM_TRAP_TABLE_OOB);
  scr_wasm_table_store(t, (uint32_t)i, value);
}

static int64_t scr_wasm_table_grow_by(ScrWasmTable *t, uint32_t n, void *init) {
  uint32_t old = t->size;
  if ((uint64_t)old + n > t->max) return -1;
  if (n == 0) return old;
  void **grown = realloc(t->elems, ((size_t)old + n) * sizeof *grown);
  if (!grown) return -1;
  t->elems = grown;
  for (uint32_t i = 0; i < n; i++) grown[old + i] = scr_wasm_ref_retain(t->elem, init);
  t->size = old + n;
  return old;
}

int32_t scr_wasm_table_grow(void *inst, int32_t ti, void *init, int32_t n) {
  return (int32_t)scr_wasm_table_grow_by(scr_wasm_inst_table(inst, ti), (uint32_t)n, init);
}

void scr_wasm_table_fill(void *inst, int32_t ti, int32_t i, void *value, int32_t n) {
  ScrWasmTable *t = scr_wasm_inst_table(inst, ti);
  if ((uint64_t)(uint32_t)i + (uint32_t)n > t->size) scr_wasm_trap(SCR_WASM_TRAP_TABLE_OOB);
  for (uint32_t k = 0; k < (uint32_t)n; k++) scr_wasm_table_store(t, (uint32_t)i + k, value);
}

void scr_wasm_table_copy(void *inst, int32_t dti, int32_t sti, int32_t d, int32_t s, int32_t n) {
  ScrWasmTable *dt = scr_wasm_inst_table(inst, dti), *st = scr_wasm_inst_table(inst, sti);
  uint32_t ud = (uint32_t)d, us = (uint32_t)s, un = (uint32_t)n;
  if ((uint64_t)ud + un > dt->size || (uint64_t)us + un > st->size) scr_wasm_trap(SCR_WASM_TRAP_TABLE_OOB);
  if (ud <= us) {
    for (uint32_t k = 0; k < un; k++) scr_wasm_table_store(dt, ud + k, st->elems[us + k]);
  } else {
    for (uint32_t k = un; k-- > 0;) scr_wasm_table_store(dt, ud + k, st->elems[us + k]);
  }
}

static void *scr_wasm_elem_item(ScrWasmInst *host, int64_t item) {
  if (item >= 0) return &host->funcrefs[item];
  if (item == -1) return NULL;
  return (void *)(uintptr_t)host->globals[-(item + 2)]->value;
}

void scr_wasm_table_init(void *inst, int32_t ti, int32_t seg, int32_t d, int32_t s, int32_t n) {
  ScrWasmInst *host = scr_wasm_host_of(inst);
  ScrWasmTable *t = scr_wasm_inst_table(inst, ti);
  const ScrWasmElemDesc *e = &host->desc->elems[seg];
  uint64_t len = host->elem_dropped[seg] ? 0 : e->count;
  uint32_t ud = (uint32_t)d, us = (uint32_t)s, un = (uint32_t)n;
  if ((uint64_t)ud + un > t->size) scr_wasm_trap(SCR_WASM_TRAP_TABLE_OOB);
  if ((uint64_t)us + un > len) scr_wasm_trap(SCR_WASM_TRAP_ELEM_SEGMENT);
  for (uint32_t k = 0; k < un; k++) scr_wasm_table_store(t, ud + k, scr_wasm_elem_item(host, e->items[us + k]));
}

void scr_wasm_elem_drop(void *inst, int32_t seg) { scr_wasm_host_of(inst)->elem_dropped[seg] = true; }

/* ── globals ─────────────────────────────────────────────────────────── */

static ScrWasmGlobal *scr_wasm_global_new(char type, bool mutable_) {
  ScrWasmGlobal *g = calloc(1, sizeof *g);
  if (!g) scr_trap("scriptc: out of memory\n");
  g->rc = 1;
  g->type = type;
  g->mutable_ = mutable_;
  return g;
}

static ScrWasmGlobal *scr_wasm_global_retain(ScrWasmGlobal *g) {
  g->rc++;
  return g;
}

static void scr_wasm_global_release(ScrWasmGlobal *g) {
  if (!g || --g->rc) return;
  if (g->type == 'x') scr_dyn_release((ScrDyn *)(uintptr_t)g->value);
  free(g);
}

void scr_wasm_global_set_ref(void *cell, void *value) {
  ScrWasmGlobal *g = cell;
  ScrDyn *old = (ScrDyn *)(uintptr_t)g->value;
  if (value) scr_dyn_retain(value);
  g->value = (uint64_t)(uintptr_t)value;
  scr_wasm_drop_ref(old);
}

/* A Tag's parameter types as one signature letter each ('i', 'I', 'f',
 * 'F', 'x', 'r', 'V' and 'e'; empty for no parameters). */
typedef struct ScrWasmTag {
  size_t rc;
  size_t count;
  char *params;
} ScrWasmTag;

/* An exception's values in the tag's signature order: the scalar bits for
 * i32, i64, f32 and f64, the retained value of an externref or funcref, and
 * the stack value the constructor's trace or an assignment gave it. `traced`
 * and `stack_traced` record, per value, whether the collector holds the edge
 * (an object-like value) or the teardown releases it; a teardown must not
 * read a value the collector may already have freed. */
typedef struct ScrWasmException {
  size_t rc;
  ScrWasmTag *tag;
  size_t count;
  uint64_t *args;
  unsigned char *traced;
  bool has_own_stack;
  bool stack_traced;
  ScrDyn *stack_val;
} ScrWasmException;

static ScrWasmTag *scr_wasm_tag_retain(ScrWasmTag *t) {
  t->rc++;
  return t;
}

static void scr_wasm_tag_release(ScrWasmTag *t) {
  if (!t || --t->rc) return;
  free(t->params);
  free(t);
}

/* A payload or stack value the collector traces: an object-like value, as
 * opposed to the reference-counted primitives (scr_dyn_region_inert is that
 * same partition), which a teardown releases instead. A dyn value keeps its
 * kind while a reference to it exists, so the answer is stable. */
static bool scr_wasm_traced_edge(const ScrDyn *v) { return v != NULL && !scr_dyn_region_inert(v); }

static ScrDyn *scr_wasm_exception_value(const ScrWasmException *e, size_t i) {
  return (ScrDyn *)(uintptr_t)e->args[i];
}

/* An exception's payload and stack values can point back at it, so its
 * referent is a collector node: the trace visits the object-like values a
 * cycle can run through. */
static void scr_wasm_exception_trace(void *p, ScrTraceVisit visit, void *ctx) {
  ScrWasmException *e = p;
  for (size_t i = 0; i < e->count; i++)
    if (e->traced[i]) visit(scr_wasm_exception_value(e, i), ctx);
  if (e->stack_val && e->stack_traced) visit(e->stack_val, ctx);
}

static void scr_wasm_exception_gcfree(void *p) {
  ScrWasmException *e = p;
  for (size_t i = 0; i < e->count; i++)
    if (!e->traced[i] && (e->tag->params[i] == 'x' || e->tag->params[i] == 'r'))
      scr_dyn_release(scr_wasm_exception_value(e, i));
  if (e->stack_val && !e->stack_traced) scr_dyn_release(e->stack_val);
  scr_wasm_tag_release(e->tag);
  free(e->traced);
  free(e->args);
  scr_cyc_free(e);
}

static ScrCycType scr_wasm_exception_cyc = {&scr_wasm_exception_trace, &scr_wasm_exception_gcfree,
                                            SCR_CYC_KIND_NONE, 0};

static void scr_wasm_exception_release(ScrWasmException *e) {
  if (!e || --e->rc) return;
  for (size_t i = 0; i < e->count; i++)
    if (e->tag->params[i] == 'x' || e->tag->params[i] == 'r') scr_dyn_release(scr_wasm_exception_value(e, i));
  scr_dyn_release(e->stack_val);
  scr_wasm_tag_release(e->tag);
  free(e->traced);
  free(e->args);
  scr_cyc_free(e);
}

/* ── handles ─────────────────────────────────────────────────────────── */

enum { SCR_WASM_K_MODULE, SCR_WASM_K_INSTANCE, SCR_WASM_K_MEMORY, SCR_WASM_K_TABLE, SCR_WASM_K_GLOBAL };
#ifdef SCR_WASM_JSPI
/* WebAssembly.Suspending's class kind, after the error classes so their
 * numbers stay what they were. Its value is not a ScrWasmObj: it wraps the
 * checked-dynamic function an import marked with it calls. */
#define SCR_WASM_K_SUSPENDING 9
#endif
/* The class kinds after the handles are the error classes, in
 * scr_wasm_error_names' order. */
#define SCR_WASM_K_ERROR_BASE 5

static const char *const scr_wasm_method_class_names[] = {
    [SCR_WASM_K_MODULE] = "Module",
    [SCR_WASM_K_INSTANCE] = "Instance",
    [SCR_WASM_K_MEMORY] = "Memory",
    [SCR_WASM_K_TABLE] = "Table",
    [SCR_WASM_K_GLOBAL] = "Global",
};
/* Tag and Exception, after the error classes and Suspending, so the kinds of
 * the classes before them do not move. */
#define SCR_WASM_K_TAG 10
#define SCR_WASM_K_EXCEPTION 11

typedef struct ScrWasmObj {
  size_t rc;
  int kind;
  const ScrWasmModuleDesc *desc; /* Module */
  ScrWasmInst *inst;             /* Instance; the owner of exported objects */
  ScrWasmMemory *memory;
  ScrWasmTable *table;
  ScrWasmGlobal *global;
  ScrWasmTag *tag;
  ScrWasmException *exception;
} ScrWasmObj;

/* Instances are never freed yet (stage W6 traces them for the cycle
 * collector), so the references their handles and exported functions hold
 * are not counted. */
static void *scr_wasm_inst_retain(void *p) { return p; }

static void scr_wasm_inst_release(void *p) { (void)p; }

static void *scr_wasm_obj_retain(void *p) {
  ((ScrWasmObj *)p)->rc++;
  return p;
}

/* An exception's handle wrapper is a collector node whose edge reaches the
 * exception: a payload that points back at its exception then forms a cycle
 * the collector can see and reclaim. Every other kind's wrapper holds no
 * collector node and keeps the plain allocation. */
static void scr_wasm_obj_trace(void *p, ScrTraceVisit visit, void *ctx) {
  ScrWasmObj *o = p;
  if (o->exception) visit(o->exception, ctx);
}

static void scr_wasm_obj_gcfree(void *p) { scr_cyc_free(p); }

static ScrCycType scr_wasm_obj_cyc = {&scr_wasm_obj_trace, &scr_wasm_obj_gcfree, SCR_CYC_KIND_NONE, 0};

static void scr_wasm_obj_release(void *p) {
  ScrWasmObj *o = p;
  if (--o->rc) return;
  if (o->inst) scr_wasm_inst_release(o->inst);
  scr_wasm_memory_release(o->memory);
  scr_wasm_table_release(o->table);
  scr_wasm_global_release(o->global);
  scr_wasm_tag_release(o->tag);
  scr_wasm_exception_release(o->exception);
  if (o->kind == SCR_WASM_K_EXCEPTION) scr_cyc_free(o);
  else free(o);
}

static ScrWasmObj *scr_wasm_obj_new(int kind) {
  ScrWasmObj *o = kind == SCR_WASM_K_EXCEPTION ? scr_cyc_alloc(sizeof *o, &scr_wasm_obj_cyc)
                                               : calloc(1, sizeof *o);
  if (!o) scr_trap("scriptc: out of memory\n");
  if (kind == SCR_WASM_K_EXCEPTION) memset(o, 0, sizeof *o);
  o->rc = 1;
  o->kind = kind;
  return o;
}

static ScrDyn *scr_wasm_empty_view(void *h) {
  (void)h;
  return scr_dyn_new_obj();
}

static const ScrDynHandleTag scr_wasm_tags[] = {
    [SCR_WASM_K_MODULE] = SCR_DYNH_WASM_MODULE,
    [SCR_WASM_K_INSTANCE] = SCR_DYNH_WASM_INSTANCE,
    [SCR_WASM_K_MEMORY] = SCR_DYNH_WASM_MEMORY,
    [SCR_WASM_K_TABLE] = SCR_DYNH_WASM_TABLE,
    [SCR_WASM_K_GLOBAL] = SCR_DYNH_WASM_GLOBAL,
    [SCR_WASM_K_TAG] = SCR_DYNH_WASM_TAG,
    [SCR_WASM_K_EXCEPTION] = SCR_DYNH_WASM_EXCEPTION,
};

static void scr_wasm_install(void);

static ScrDyn *scr_wasm_box(ScrWasmObj *o) {
  scr_wasm_install();
  ScrDyn *d = scr_dyn_new_handle(o, scr_wasm_tags[o->kind]);
  scr_wasm_obj_release(o);
  return d;
}

static ScrWasmObj *scr_wasm_unbox(const ScrDyn *v, int kind) {
  if (!v || v->kind != SCR_DYN_HANDLE || v->v.handle.tag != scr_wasm_tags[kind]) return NULL;
  return v->v.handle.ptr;
}

/* ── values ──────────────────────────────────────────────────────────── */

static ScrDyn *scr_wasm_function_value(ScrWasmInst *host, uint32_t func);

/* ToJSValue (+1; NULL with an exception pending). */
static ScrDyn *scr_wasm_to_js(char t, uint64_t v) {
  switch (t) {
    case 'i': return scr_dyn_new_num((double)(int32_t)(uint32_t)v);
    case 'I': {
      ScrBigInt *b = scr_bigint_from_i64((int64_t)v);
      ScrDyn *d = scr_dyn_new_bigint(b);
      scr_bigint_release(b);
      return d;
    }
    case 'f': {
      uint32_t bits = (uint32_t)v;
      float f;
      memcpy(&f, &bits, 4);
      return scr_dyn_new_num((double)f);
    }
    case 'F': {
      double d;
      memcpy(&d, &v, 8);
      return scr_dyn_new_num(d);
    }
    case 'V':
      scr_wasm_type_error("type incompatibility when transforming from/to JS");
      return NULL;
    case 'r': {
      ScrWasmFuncRef *ref = (ScrWasmFuncRef *)(uintptr_t)v;
      if (!ref) return scr_dyn_new_null();
      ScrWasmInst *host = scr_wasm_host_of(ref->inst);
      return scr_wasm_function_value(host, (uint32_t)(ref - host->funcrefs));
    }
    default: {
      ScrDyn *d = (ScrDyn *)(uintptr_t)v;
      return d ? scr_dyn_retain(d) : scr_dyn_new_null();
    }
  }
}

static uint32_t scr_wasm_to_int32(double n) {
  if (!isfinite(n)) return 0;
  double t = trunc(n);
  double m = fmod(t, 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return (uint32_t)m;
}

static ScrWasmFuncRef *scr_wasm_funcref_of(const ScrDyn *v);

/* V8's message for a value that is neither null nor an exported
 * WebAssembly function where a funcref is expected (behind a prefix that
 * names the operation). */
#define SCR_WASM_FUNCREF_EXPECTED "function-typed object must be null (if nullable) or a Wasm function object"

/* ToWebAssemblyValue: false with an exception pending. References are
 * borrowed from `v`. A funcref mismatch throws a TypeError with
 * `funcref_error` (the export-call message when NULL). */
static bool scr_wasm_from_js_as(char t, const ScrDyn *v, uint64_t *out, const char *funcref_error) {
  if (!v) v = scr_dyn_undefined();
  switch (t) {
    case 'i': {
      double n;
      if (!scr_dyn_number_coerce_js(v, &n)) return false;
      *out = scr_wasm_to_int32(n);
      return true;
    }
    case 'f': {
      double n;
      if (!scr_dyn_number_coerce_js(v, &n)) return false;
      float f = (float)n;
      uint32_t b;
      memcpy(&b, &f, 4);
      *out = b;
      return true;
    }
    case 'F': {
      double n;
      if (!scr_dyn_number_coerce_js(v, &n)) return false;
      memcpy(out, &n, 8);
      return true;
    }
    case 'I': {
      ScrBigInt *b = scr_dyn_bigint_coerce(v);
      if (!b) return false;
      *out = (uint64_t)scr_bigint_to_i64(b);
      scr_bigint_release(b);
      return true;
    }
    case 'V':
      scr_wasm_type_error("type incompatibility when transforming from/to JS");
      return false;
    case 'r': {
      if (v->kind == SCR_DYN_NULL) {
        *out = 0;
        return true;
      }
      ScrWasmFuncRef *ref = scr_wasm_funcref_of(v);
      if (!ref) {
        scr_wasm_type_error(funcref_error ? funcref_error : "type incompatibility when transforming from/to JS");
        return false;
      }
      *out = (uint64_t)(uintptr_t)ref;
      return true;
    }
    default:
      if (v->kind == SCR_DYN_NULL) {
        *out = 0;
        return true;
      }
      *out = (uint64_t)(uintptr_t)v;
      return true;
  }
}

static bool scr_wasm_from_js(char t, const ScrDyn *v, uint64_t *out) { return scr_wasm_from_js_as(t, v, out, NULL); }

/* DefaultValue(type): what a missing initial value of a constructed
 * global or table, or a missing table.grow/set value, stands for. */
static uint64_t scr_wasm_default_value(char t) {
  return t == 'x' ? (uint64_t)(uintptr_t)scr_dyn_undefined() : 0;
}

static size_t scr_wasm_params(const char *sig) {
  size_t n = 0;
  while (sig[n] && sig[n] != ':') n++;
  return n;
}

/* ── exported functions ──────────────────────────────────────────────── */

typedef struct {
  ScrWasmInst *host;
  uint32_t func;
  ScrWasmThunk thunk;
} ScrWasmExportCtx;

static ScrDyn *scr_wasm_export_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrWasmInst *host = scr_box_get_ref(clo->caps[0]);
  uint32_t func = (uint32_t)scr_box_get_f64(clo->caps[1]);
  const char *sig = host->desc->func_sigs[func];
  if (strchr(sig, 'V') != NULL) {
    /* v128 has no JavaScript representation: reject before converting any
     * argument (whose valueOf could otherwise run) or entering the body. */
    scr_wasm_inst_release(host);
    scr_wasm_type_error("type incompatibility when transforming from/to JS");
    return NULL;
  }
  ScrWasmThunk thunk = NULL;
  for (uint64_t i = 0; i < host->desc->export_count; i++) {
    const ScrWasmExportDesc *ex = &host->desc->exports[i];
    if (ex->kind == SCR_WASM_FUNC && ex->index == func) {
      thunk = ex->call;
      break;
    }
  }
  size_t np = scr_wasm_params(sig);
  const char *res = sig[np] == ':' ? sig + np + 1 : "";
  size_t nr = strlen(res);
  uint64_t stack_args[16], stack_res[8] = {0};
  uint64_t *a = np <= 16 ? stack_args : malloc(np * sizeof *a);
  uint64_t *r = nr <= 8 ? stack_res : calloc(nr, sizeof *r);
  if (!a || !r) scr_trap("scriptc: out of memory\n");
  ScrDyn *result = NULL;
  bool ok = true;
  for (size_t i = 0; i < np && ok; i++) ok = scr_wasm_from_js(sig[i], i < argc ? args[i] : NULL, &a[i]);
  if (ok) {
    /* A function the module does not export runs through its signature's
     * call thunk, on the code its reference record names. */
    int trap = thunk ? scr_wasm_enter(thunk, host->inst, a, r)
                     : scr_wasm_enter_ref(NULL, host->desc->func_call_thunks[func], host->funcrefs[func].code,
                                          host->inst, a, r);
    if (trap) {
      scr_wasm_throw_trap(trap);
    } else if (nr == 0) {
      result = scr_dyn_retain(scr_dyn_undefined());
    } else if (nr == 1) {
      result = scr_wasm_to_js(res[0], r[0]);
    } else {
      result = scr_dyn_new_arr();
      for (size_t i = 0; i < nr; i++) scr_dyn_arr_push(result, scr_wasm_to_js(res[i], r[i]));
    }
    scr_wasm_leave();
  }
  if (a != stack_args) free(a);
  if (r != stack_res) free(r);
  scr_wasm_inst_release(host);
  return result;
}

/* The function value of function `func` (+1), created once per instance
 * and function: exported functions call through their export thunk, other
 * referenced functions through their signature's call thunk. */
static ScrDyn *scr_wasm_function_value(ScrWasmInst *host, uint32_t func) {
  if (host->export_fns[func]) return scr_dyn_retain(host->export_fns[func]);
  bool callable = host->desc->func_call_thunks[func] != NULL && host->funcrefs[func].code != NULL;
  /* A v128 function has no slot thunk, but its wrapper still exists so it
   * can be passed to another instance or table; calling it from JavaScript
   * is rejected by scr_wasm_export_call. */
  if (strchr(host->desc->func_sigs[func], 'V') != NULL) callable = true;
  for (uint64_t i = 0; i < host->desc->export_count && !callable; i++) {
    const ScrWasmExportDesc *ex = &host->desc->exports[i];
    if (ex->kind == SCR_WASM_FUNC && ex->index == func) callable = true;
  }
  if (!callable) {
    /* Unreachable for valid modules: every function a reference can name
     * is exported or has a call thunk. */
    scr_wasm_type_error("type incompatibility when transforming from/to JS");
    return NULL;
  }
  char name[24];
  snprintf(name, sizeof name, "%u", func);
  size_t name_len = strlen(name) + 1;
  host->export_names[func] = malloc(name_len);
  if (!host->export_names[func]) scr_trap("scriptc: out of memory\n");
  memcpy(host->export_names[func], name, name_len);
  ScrClosure *closure = scr_closure_new(NULL, 2);
  closure->caps[0] = scr_box_new_obj(scr_wasm_inst_retain, scr_wasm_inst_release, NULL);
  scr_box_set_ref(closure->caps[0], scr_wasm_inst_retain(host));
  closure->caps[1] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(closure->caps[1], (double)func);
  uint32_t arity = (uint32_t)scr_wasm_params(host->desc->func_sigs[func]);
  host->export_fns[func] = scr_dyn_new_func(closure, scr_wasm_export_call, arity, "", host->export_names[func]);
  return scr_dyn_retain(host->export_fns[func]);
}

static ScrWasmFuncRef *scr_wasm_funcref_of(const ScrDyn *v) {
  if (!v || v->kind != SCR_DYN_FUNC || v->v.fn.thunk != scr_wasm_export_call) return NULL;
  ScrClosure *clo = v->v.fn.clo;
  ScrWasmInst *host = scr_box_get_ref(clo->caps[0]);
  uint32_t func = (uint32_t)scr_box_get_f64(clo->caps[1]);
  scr_wasm_inst_release(host);
  return &host->funcrefs[func];
}

/* Resolve a v128 import to its function reference, or throw Node's
 * TypeError when the import is a plain JavaScript function. */
void *scr_wasm_import_funcref(void *hostp, int32_t index) {
  ScrWasmInst *host = hostp;
  ScrWasmFuncRef *ref = scr_wasm_funcref_of(host->funcs[index]);
  if (!ref) {
    /* The import is a plain JavaScript function (or not a function at
     * all): Node throws this TypeError instead of calling it. The trap
     * abandons the call with the pending exception; this function never
     * returns a null reference to the stub. */
    scr_wasm_type_error("type incompatibility when transforming from/to JS");
    scr_wasm_trap(SCR_WASM_TRAP_HOST);
  }
  return ref;
}

#ifdef SCR_WASM_JSPI
/* ── WebAssembly.promising ──────────────────────────────────────────────
 * promising(export) returns a function that calls the export on a fiber of
 * its own and answers a promise. The export runs synchronously until an
 * import bound from a WebAssembly.Suspending value returns a promise: that
 * import parks the fiber (scr_wasm_import_call) and resumes it when the
 * promise settles. */

typedef struct ScrWasmJspiCall {
  ScrWasmInst *host; /* borrowed: instances are never freed */
  uint32_t func;
  size_t argc;
  ScrDyn **args; /* owned: they stay alive for the whole call */
  /* The arguments converted to Wasm slots before the call starts, as V8
   * converts them synchronously at the call and throws there on failure. */
  uint64_t *slots;
} ScrWasmJspiCall;

static void scr_wasm_jspi_call_free(ScrWasmJspiCall *call) {
  if (!call) return;
  for (size_t i = 0; i < call->argc; i++) scr_dyn_release(call->args[i]);
  free(call->args);
  free(call->slots);
  free(call);
}

/* The fiber body: runs the export under the trap guard on the slots its call
 * converted, and settles the fiber's promise with the converted result. A
 * trap or a rejected suspending import stays pending, so the fiber's
 * completion rejects the promise as an async function's throw does. */
static void scr_wasm_jspi_entry(ScrFiber *self, void *argpack) {
  ScrWasmJspiCall *call = argpack;
  ScrWasmFiberState *state = scr_wasm_live();
  state->suspendable = true;
  state->non_wasm_depth = 0;
  ScrWasmInst *host = call->host;
  const char *sig = host->desc->func_sigs[call->func];
  size_t np = scr_wasm_params(sig);
  const char *res = sig[np] == ':' ? sig + np + 1 : "";
  size_t nr = strlen(res);
  uint64_t *a = call->slots;
  uint64_t stack_res[8] = {0};
  uint64_t *r = nr <= 8 ? stack_res : calloc(nr, sizeof *r);
  if (!r) scr_trap("scriptc: out of memory\n");
  ScrDyn *value = NULL;
  ScrWasmThunk thunk = NULL;
  for (uint64_t i = 0; i < host->desc->export_count; i++) {
    const ScrWasmExportDesc *ex = &host->desc->exports[i];
    if (ex->kind == SCR_WASM_FUNC && ex->index == call->func) {
      thunk = ex->call;
      break;
    }
  }
  int trap;
  if (thunk == NULL &&
      (host->desc->func_call_thunks[call->func] == NULL || host->funcrefs[call->func].code == NULL)) {
    /* No call path exists for this signature (a v128 signature reaches here
     * only through a stale wrapper): refuse it instead of calling a null
     * pointer. */
    scr_wasm_type_error("type incompatibility when transforming from/to JS");
    trap = SCR_WASM_TRAP_HOST;
  } else {
    trap = thunk ? scr_wasm_enter(thunk, host->inst, a, r)
                 : scr_wasm_enter_ref(NULL, host->desc->func_call_thunks[call->func],
                                      host->funcrefs[call->func].code, host->inst, a, r);
  }
  if (trap) {
    scr_wasm_throw_trap(trap);
  } else if (nr == 0) {
    value = scr_dyn_retain(scr_dyn_undefined());
  } else if (nr == 1) {
    value = scr_wasm_to_js(res[0], r[0]);
  } else {
    value = scr_dyn_new_arr();
    for (size_t i = 0; i < nr; i++) {
      ScrDyn *item = scr_wasm_to_js(res[i], r[i]);
      if (!item) {
        scr_dyn_release(value);
        value = NULL;
        break;
      }
      scr_dyn_arr_push(value, item);
    }
  }
  scr_wasm_leave();
  if (r != stack_res) free(r);
  scr_wasm_jspi_call_free(call);
  if (value) scr_promise_resolve_dyn(scr_fiber_promise(self), value);
}

static ScrDyn *scr_wasm_promising_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrWasmInst *host = scr_box_get_ref(clo->caps[0]);
  uint32_t func = (uint32_t)scr_box_get_f64(clo->caps[1]);
  /* A v128 signature has no JavaScript representation and no call thunk, so
   * the export call refuses it; a promised call refuses it the same way,
   * synchronously, as Node does. */
  const char *sig = host->desc->func_sigs[func];
  if (strchr(sig, 'V') != NULL) {
    scr_wasm_inst_release(host);
    scr_wasm_type_error("type incompatibility when transforming from/to JS");
    return NULL;
  }
  ScrWasmJspiCall *call = calloc(1, sizeof *call);
  if (!call) scr_trap("scriptc: out of memory\n");
  call->host = host;
  call->func = func;
  call->argc = argc;
  call->args = calloc(argc ? argc : 1, sizeof *call->args);
  if (!call->args) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < argc; i++) call->args[i] = scr_dyn_retain(args[i]);
  /* Convert the arguments now, on the caller's stack: V8 throws a conversion
   * error synchronously from the promising call, before any suspension. */
  size_t np = scr_wasm_params(sig);
  call->slots = calloc(np ? np : 1, sizeof *call->slots);
  if (!call->slots) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < np; i++) {
    if (!scr_wasm_from_js(sig[i], i < argc ? args[i] : NULL, &call->slots[i])) {
      scr_wasm_jspi_call_free(call);
      scr_wasm_inst_release(host);
      return NULL; /* the conversion's exception is pending */
    }
  }
  scr_wasm_inst_release(host);
  ScrPromise *p = scr_async_spawn(scr_wasm_jspi_entry, call);
  ScrDyn *boxed = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return boxed;
}

/* `new WebAssembly.promising(fn)`: the argument evaluated, then Node's
 * TypeError. */
ScrDyn *scr_wasm_not_constructor(ScrDyn *arg) {
  (void)arg;
  scr_wasm_type_error("WebAssembly.promising is not a constructor");
  return NULL;
}

/* WebAssembly.promising(fn): a fresh function each call that answers a
 * promise, named and with the length of the export it wraps, as in Node. */
ScrDyn *scr_wasm_promising(ScrDyn *fn) {
  if (!fn || !scr_dyn_is_callable(fn)) {
    scr_wasm_type_error("WebAssembly.promising(): Argument 0 must be a function");
    return NULL;
  }
  if (!scr_wasm_funcref_of(fn)) {
    scr_wasm_type_error(
        "WebAssembly.promising(): Argument 0 must be a WebAssembly exported function");
    return NULL;
  }
  ScrClosure *from = fn->v.fn.clo;
  ScrWasmInst *host = scr_box_get_ref(from->caps[0]);
  uint32_t func = (uint32_t)scr_box_get_f64(from->caps[1]);
  if (host->export_names[func] == NULL) {
    char name[24];
    snprintf(name, sizeof name, "%u", func);
    size_t len = strlen(name) + 1;
    host->export_names[func] = malloc(len);
    if (!host->export_names[func]) scr_trap("scriptc: out of memory\n");
    memcpy(host->export_names[func], name, len);
  }
  ScrClosure *closure = scr_closure_new(NULL, 2);
  closure->caps[0] = scr_box_new_obj(scr_wasm_inst_retain, scr_wasm_inst_release, NULL);
  scr_box_set_ref(closure->caps[0], host);
  closure->caps[1] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(closure->caps[1], (double)func);
  uint32_t arity = (uint32_t)scr_wasm_params(host->desc->func_sigs[func]);
  ScrDyn *wrapped = scr_dyn_new_func(closure, scr_wasm_promising_call, arity, "",
                                     host->export_names[func]);
  scr_wasm_inst_release(host);
  return wrapped;
}

#endif /* SCR_WASM_JSPI */

/* ── imported functions ──────────────────────────────────────────────── */

#ifdef SCR_WASM_JSPI
/* The await of a suspending import's answer. Resolution reads the answer's
 * `then` once, so a getter runs once as in Node, adopting a thenable or
 * fulfilling at once for any other value; the caller resumes after the one
 * microtask turn either way. A rejection, including one this read throws,
 * is left pending for the trap below to carry out. */
static ScrDyn *scr_wasm_await_suspending(ScrDyn *v, const ScrDyn *reader) {
  if (v->kind == SCR_DYN_PROMISE) return scr_await_dyn(v->v.promise);
  ScrPromise *adopted = scr_dyn_promise_resolve(v, reader);
  ScrDyn *fulfilled = scr_await_dyn(adopted);
  scr_promise_release(adopted);
  return fulfilled;
}
#endif

/* Calls JavaScript for an import, or returns the results of a suspending
 * one. The import is called with `this` undefined, its arguments converted
 * from slots, and its answer converted back (the fulfilled value for a
 * suspending import). */
void scr_wasm_import_call(void *hostp, int32_t index, const uint64_t *args, uint64_t *results) {
  ScrWasmInst *host = hostp;
  ScrWasmFiberState *state = scr_wasm_live();
  const char *sig = host->desc->func_sigs[index];
  size_t np = scr_wasm_params(sig);
  ScrDyn *stack_argv[16];
  ScrDyn **argv = np <= 16 ? stack_argv : malloc(np * sizeof *argv);
  if (!argv) scr_trap("scriptc: out of memory\n");
  bool ok = true;
  size_t made = 0;
  for (; made < np; made++) {
    argv[made] = scr_wasm_to_js(sig[made], args[made]);
    if (!argv[made]) {
      ok = false;
      break;
    }
  }
#ifdef SCR_WASM_JSPI
  bool suspending = host->func_suspending != NULL && host->func_suspending[index];
  /* The JavaScript frames between this import and the promising entry, not
   * counting the call below: an import reached from inside another import's
   * callback, a suspending one included, cannot suspend past it. */
  uint32_t depth = state->non_wasm_depth;
#endif
  state->running = false;
  ScrDyn *res = NULL;
  if (ok) {
#ifdef SCR_WASM_JSPI
    /* Every import's callback is a JavaScript frame (a suspending import's
     * may re-enter Wasm), and the callback runs before the stack is checked:
     * an exception it throws wins over the SuspendError a suspension would
     * raise, as in Node. */
    state->non_wasm_depth++;
#endif
    scr_dyn_this_push_dyn(scr_dyn_undefined());
    res = scr_dyn_call(host->funcs[index], argv, np, "WebAssembly import");
    scr_dyn_this_pop();
#ifdef SCR_WASM_JSPI
    state->non_wasm_depth--;
    if (res != NULL && suspending) {
      if (!state->suspendable) {
        scr_wasm_throw_kind(SCR_WASM_SUSPEND_ERROR,
                            "trying to suspend without WebAssembly.promising");
        scr_dyn_release(res);
        res = NULL;
      } else if (depth > 0) {
        scr_wasm_throw_kind(SCR_WASM_SUSPEND_ERROR, "trying to suspend JS frames");
        scr_dyn_release(res);
        res = NULL;
      } else {
        /* The suspending import's answer: parks the fiber until its promise
         * settles (a thenable is adopted), or takes the one microtask turn a
         * plain value's await takes. A rejection is left pending for the
         * trap below to carry out. */
        const ScrDyn *reader = host->func_suspending_readers ? host->func_suspending_readers[index] : NULL;
        ScrDyn *fulfilled = scr_wasm_await_suspending(res, reader);
        scr_dyn_release(res);
        res = fulfilled;
      }
    }
#endif
  }
  for (size_t i = 0; i < made; i++) scr_dyn_release(argv[i]);
  if (argv != stack_argv) free(argv);
  if (res) {
#ifdef SCR_WASM_JSPI
    /* Converting the answer back runs JavaScript, for an object's valueOf or
     * toString, so it is a JavaScript frame of its own: a suspending import
     * the conversion reaches cannot suspend past it either, as in Node. */
    state->non_wasm_depth++;
#endif
    const char *want = sig[np] == ':' ? sig + np + 1 : "";
    size_t nr = strlen(want);
    if (nr == 1) {
      ok = scr_wasm_from_js(want[0], res, &results[0]);
      if (ok && want[0] == 'x' && results[0]) scr_wasm_keep((ScrDyn *)(uintptr_t)results[0]);
    } else if (nr > 1) {
      for (size_t i = 0; ok && i < nr; i++) {
        ScrDyn *item = scr_dyn_index_get(res, (double)i);
        ok = item && scr_wasm_from_js(want[i], item, &results[i]);
        if (ok && want[i] == 'x' && results[i]) scr_wasm_keep((ScrDyn *)(uintptr_t)results[i]);
        scr_dyn_release(item);
      }
    }
    scr_dyn_release(res);
#ifdef SCR_WASM_JSPI
    state->non_wasm_depth--;
#endif
  } else {
    ok = false;
  }
  if (!ok) scr_wasm_trap(SCR_WASM_TRAP_HOST);
  state->running = true;
}

/* ── handle members ──────────────────────────────────────────────────── */

static ScrDyn *scr_wasm_memory_buffer(ScrWasmMemory *m) {
  /* memory.grow in translated code changes the size without telling the
   * cached buffer. */
  if (m->buffer && m->buffer_size != m->size) {
    scr_dyn_release(m->buffer);
    m->buffer = NULL;
  }
  if (!m->buffer) {
    m->buffer_exposed = true;
    m->buffer_size = m->size;
    ScrBytes *bytes = scr_bytes_from_external(m->base, (size_t)m->size);
    /* The storage is the engine's mapped memory, not a malloc block this
     * runtime owns: a transfer cannot detach or free it, and Node refuses
     * the transfer too (its buffer is untransferable). */
    bytes->untransferable = true;
    /* Earlier buffers JavaScript no longer holds need no tracking. */
    size_t kept = 0;
    for (size_t i = 0; i < m->exposed_count; i++) {
      if (m->exposed[i]->rc == 1) scr_bytes_release(m->exposed[i]);
      else m->exposed[kept++] = m->exposed[i];
    }
    m->exposed_count = kept;
    ScrBytes **grown = realloc(m->exposed, (m->exposed_count + 1) * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    m->exposed = grown;
    m->exposed[m->exposed_count++] = bytes; /* the memory's reference */
    m->buffer = scr_array_buffer_from_bytes(bytes);
  }
  return scr_dyn_retain(m->buffer);
}

static ScrDyn *scr_wasm_global_value(ScrWasmGlobal *g, const char *prefix) {
  if (g->type == 'V') {
    char msg[160];
    snprintf(msg, sizeof msg, "%sCan't get the value of s128 WebAssembly.Global", prefix);
    scr_wasm_type_error(msg);
    return NULL;
  }
  return scr_wasm_to_js(g->type, g->value);
}

static bool scr_wasm_u32_arg(const ScrDyn *v, const char *what, uint32_t *out);

/* WebAssembly.Memory.prototype.grow: the page count from before the growth. */
static ScrDyn *scr_wasm_memory_member_grow(ScrWasmObj *o, ScrDyn *const *args, size_t argc) {
  uint32_t delta;
  if (!scr_wasm_u32_arg(argc ? args[0] : NULL, "WebAssembly.Memory.grow(): Argument 0", &delta)) return NULL;
  int64_t old = scr_wasm_memory_grow_by(o->memory, delta);
  if (old < 0) {
    scr_wasm_range_error("WebAssembly.Memory.grow(): Maximum memory size exceeded");
    return NULL;
  }
  if (o->inst && o->inst->memory == o->memory) o->inst->inst[1] = o->memory->base;
  scr_dyn_release(o->memory->buffer);
  o->memory->buffer = NULL;
  return scr_dyn_new_num((double)old);
}

/* WebAssembly.Table.prototype.get, set and grow on a table handle. */
static ScrDyn *scr_wasm_table_member(ScrWasmObj *o, const char *method, ScrDyn *const *args, size_t argc) {
  ScrWasmTable *t = o->table;
  uint32_t index = 0;
  uint64_t value = 0;
  if (!strcmp(method, "get")) {
    if (!scr_wasm_u32_arg(argc ? args[0] : NULL, "WebAssembly.Table.get(): Argument 0", &index)) return NULL;
    if (index >= t->size) {
      char msg[160];
      snprintf(msg, sizeof msg, "WebAssembly.Table.get(): invalid address %u in %s table of size %u", index,
               t->elem == 'x' ? "externref" : "funcref", t->size);
      scr_wasm_range_error(msg);
      return NULL;
    }
    return scr_wasm_to_js(t->elem, (uint64_t)(uintptr_t)t->elems[index]);
  }
  if (!strcmp(method, "set")) {
    if (!scr_wasm_u32_arg(argc ? args[0] : NULL, "WebAssembly.Table.set(): Argument 0", &index)) return NULL;
    if (index >= t->size) {
      char msg[160];
      snprintf(msg, sizeof msg, "WebAssembly.Table.set(): invalid address %u in %s table of size %u", index,
               t->elem == 'x' ? "externref" : "funcref", t->size);
      scr_wasm_range_error(msg);
      return NULL;
    }
    if (argc > 1) {
      if (!scr_wasm_from_js_as(t->elem, args[1], &value,
                               "WebAssembly.Table.set(): Argument 1 is invalid for table: " SCR_WASM_FUNCREF_EXPECTED))
        return NULL;
    } else {
      value = scr_wasm_default_value(t->elem);
    }
    scr_wasm_table_store(t, index, (void *)(uintptr_t)value);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  uint32_t delta;
  if (!scr_wasm_u32_arg(argc ? args[0] : NULL, "WebAssembly.Table.grow(): Argument 0", &delta)) return NULL;
  if (argc > 1) {
    if (!scr_wasm_from_js_as(t->elem, args[1], &value,
                             "WebAssembly.Table.grow(): Argument 1 is invalid: " SCR_WASM_FUNCREF_EXPECTED))
      return NULL;
  } else {
    value = scr_wasm_default_value(t->elem);
  }
  int64_t old = scr_wasm_table_grow_by(t, delta, (void *)(uintptr_t)value);
  if (old < 0) {
    char msg[160];
    snprintf(msg, sizeof msg, "WebAssembly.Table.grow(): failed to grow table by %u", delta);
    scr_wasm_range_error(msg);
    return NULL;
  }
  return scr_dyn_new_num((double)old);
}

/* WebAssembly.Global.prototype.valueOf: the global's value. */
static ScrDyn *scr_wasm_global_valueof(ScrWasmObj *o) {
  return scr_wasm_global_value(o->global, "WebAssembly.Global.valueOf(): ");
}

typedef struct ScrWasmMethodDef {
  int kind;
  int method;
  const char *name;
  uint32_t arity;
} ScrWasmMethodDef;

static const ScrWasmMethodDef scr_wasm_method_defs[] = {
    {SCR_WASM_K_MEMORY, 0, "grow", 1},
    {SCR_WASM_K_TABLE, 0, "get", 1},
    {SCR_WASM_K_TABLE, 1, "set", 1},
    {SCR_WASM_K_TABLE, 2, "grow", 1},
    {SCR_WASM_K_GLOBAL, 0, "valueOf", 0},
};
#define SCR_WASM_METHOD_DEF_COUNT (sizeof scr_wasm_method_defs / sizeof scr_wasm_method_defs[0])

static SCR_TL ScrDyn *scr_wasm_method_values[SCR_WASM_METHOD_DEF_COUNT];

static SCR_TL int scr_wasm_caches_registered;


static void scr_wasm_release_cached_values(void) {
  for (size_t i = 0; i < SCR_WASM_METHOD_DEF_COUNT; i++) {
    scr_dyn_release(scr_wasm_method_values[i]);
    scr_wasm_method_values[i] = NULL;
  }
}

static bool scr_wasm_caches_release_registered(void) {
  if (scr_wasm_caches_registered == 0)
    scr_wasm_caches_registered = scr_atexit(scr_wasm_release_cached_values) == 0 ? 1 : -1;
  return scr_wasm_caches_registered == 1;
}

/* Whether `value` is the exact integer `limit` bounds. */
static bool scr_wasm_exact_index(double value, int limit) {
  return value >= 0 && value < (double)limit && trunc(value) == value;
}

/* The definition of the method `name` on class `kind`, or NULL. */
static const ScrWasmMethodDef *scr_wasm_method_named(int kind, const char *name, size_t len) {
  for (size_t i = 0; i < SCR_WASM_METHOD_DEF_COUNT; i++) {
    const ScrWasmMethodDef *def = &scr_wasm_method_defs[i];
    if (def->kind == kind && strlen(def->name) == len && !memcmp(def->name, name, len)) return def;
  }
  return NULL;
}

/* Runs the member operation `def` names on its class's handle. */
static ScrDyn *scr_wasm_run_method(const ScrWasmMethodDef *def, ScrWasmObj *o, ScrDyn *const *args, size_t argc) {
  if (def->kind == SCR_WASM_K_MEMORY) return scr_wasm_memory_member_grow(o, args, argc);
  if (def->kind == SCR_WASM_K_TABLE) return scr_wasm_table_member(o, def->name, args, argc);
  return scr_wasm_global_valueof(o);
}

/* The closure a method value calls through: its capability carries the
 * definition's index. */
static ScrClosure *scr_wasm_method_closure(size_t index) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  closure->caps[0] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(closure->caps[0], (double)index);
  return closure;
}

/* The call of a method value: the receiver `this` names runs the member
 * operation, and any other receiver throws Node's TypeError. */
static ScrDyn *scr_wasm_method_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  const ScrWasmMethodDef *def = &scr_wasm_method_defs[(size_t)scr_box_get_f64(clo->caps[0])];
  ScrDyn *self = scr_dyn_this_get();
  ScrWasmObj *o = scr_wasm_unbox(self, def->kind);
  scr_dyn_release(self);
  if (!o) {
    char msg[120];
    snprintf(msg, sizeof msg, "WebAssembly.%s.%s(): Receiver is not a WebAssembly.%s",
             scr_wasm_method_class_names[def->kind], def->name, scr_wasm_method_class_names[def->kind]);
    scr_wasm_type_error(msg);
    return NULL;
  }
  return scr_wasm_run_method(def, o, args, argc);
}

/* The method value for a class kind and method number (+1), one per thread
 * and method, as Node's prototypes hold one function object each. It stays
 * cached only while the thread's cleanup is registered: a value whose
 * registration failed belongs to its caller. */
static ScrDyn *scr_wasm_method_value(size_t index) {
  if (!scr_wasm_method_values[index]) {
    const ScrWasmMethodDef *def = &scr_wasm_method_defs[index];
    ScrDyn *value = scr_dyn_new_func(scr_wasm_method_closure(index), scr_wasm_method_call, def->arity, "", def->name);
    if (!scr_wasm_caches_release_registered()) return value;
    scr_wasm_method_values[index] = value;
  }
  return scr_dyn_retain(scr_wasm_method_values[index]);
}

ScrDyn *scr_wasm_prototype_method(double kind, double method) {
  if (!scr_wasm_exact_index(kind, SCR_WASM_K_GLOBAL + 1) ||
      !scr_wasm_exact_index(method, SCR_WASM_METHOD_DEF_COUNT))
    return scr_dyn_retain(scr_dyn_undefined());
  for (size_t i = 0; i < SCR_WASM_METHOD_DEF_COUNT; i++) {
    const ScrWasmMethodDef *def = &scr_wasm_method_defs[i];
    if (def->kind == (int)kind && def->method == (int)method) return scr_wasm_method_value(i);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_wasm_method_member(int kind, const char *name, size_t len) {
  const ScrWasmMethodDef *def = scr_wasm_method_named(kind, name, len);
  if (!def) return NULL;
  return scr_wasm_method_value((size_t)(def - scr_wasm_method_defs));
}

static ScrDyn *scr_wasm_get(void *h, const char *key, size_t len) {
  ScrWasmObj *o = h;
  switch (o->kind) {
    case SCR_WASM_K_INSTANCE:
      if (len == 7 && !memcmp(key, "exports", 7)) return scr_dyn_retain(o->inst->exports);
      return NULL;
    case SCR_WASM_K_MEMORY: {
      if (len == 6 && !memcmp(key, "buffer", 6)) return scr_wasm_memory_buffer(o->memory);
      return scr_wasm_method_member(o->kind, key, len);
    }
    case SCR_WASM_K_TABLE: {
      if (len == 6 && !memcmp(key, "length", 6)) return scr_dyn_new_num(o->table->size);
      return scr_wasm_method_member(o->kind, key, len);
    }
    case SCR_WASM_K_GLOBAL: {
      if (len == 5 && !memcmp(key, "value", 5)) return scr_wasm_global_value(o->global, "get WebAssembly.Global.value): ");
      return scr_wasm_method_member(o->kind, key, len);
    }
    case SCR_WASM_K_EXCEPTION:
      if (len != 5 || memcmp(key, "stack", 5) != 0) return NULL;
      return scr_dyn_retain(o->exception->has_own_stack ? o->exception->stack_val : scr_dyn_undefined());
    default:
      return NULL;
  }
}

static bool scr_wasm_global_assign(ScrWasmGlobal *g, const ScrDyn *value) {
  if (g->type == 'V') {
    scr_wasm_type_error("set WebAssembly.Global.value): Can't set the value of s128 WebAssembly.Global");
    return false;
  }
  if (!g->mutable_) {
    scr_wasm_type_error("set WebAssembly.Global.value): Can't set the value of an immutable global.");
    return false;
  }
  uint64_t v;
  if (!scr_wasm_from_js_as(g->type, value, &v, "set WebAssembly.Global.value): " SCR_WASM_FUNCREF_EXPECTED))
    return false;
  if (g->type == 'x') scr_wasm_global_set_ref(g, (void *)(uintptr_t)v);
  else g->value = v;
  return true;
}

/* Store an exception's internal stack value, with the flag that says whether
 * the collector owns the edge. */
static void scr_wasm_exception_store_stack(ScrWasmException *e, const ScrDyn *value) {
  ScrDyn *next = value ? (ScrDyn *)(uintptr_t)value : scr_dyn_undefined();
  ScrDyn *old = e->stack_val;
  e->stack_val = scr_dyn_retain(next);
  e->stack_traced = (unsigned char)scr_wasm_traced_edge(next);
  scr_dyn_release(old);
}

static bool scr_wasm_set(void *h, const char *key, size_t len, const ScrDyn *value) {
  ScrWasmObj *o = h;
  if (o->kind == SCR_WASM_K_GLOBAL && len == 5 && !memcmp(key, "value", 5)) {
    scr_wasm_global_assign(o->global, value);
    return true;
  }
  if (o->kind == SCR_WASM_K_EXCEPTION && len == 5 && !memcmp(key, "stack", 5)) {
    if (!o->exception->has_own_stack) {
      scr_wasm_type_error("Cannot set property stack of #<Exception> which has only a getter");
      return true;
    }
    scr_wasm_exception_store_stack(o->exception, value);
    return true;
  }
  return false;
}

/* V8's EnforceUint32: ToNumber (its own TypeError for symbols and
 * BigInts), then finite, non-negative and at most 2^32-1, truncated.
 * `what` names the value ("WebAssembly.Memory.grow(): Argument 0",
 * "WebAssembly.Memory(): Property 'initial'"). */
static bool scr_wasm_u32_arg(const ScrDyn *v, const char *what, uint32_t *out) {
  double n;
  if (!scr_dyn_number_coerce_js(v ? v : scr_dyn_undefined(), &n)) return false;
  const char *problem = !isfinite(n)        ? "must be convertible to a valid number"
                        : n < 0             ? "must be non-negative"
                        : n > 4294967295.0  ? "must be in the unsigned long range"
                                            : NULL;
  if (problem) {
    char msg[200];
    snprintf(msg, sizeof msg, "%s %s", what, problem);
    scr_wasm_type_error(msg);
    return false;
  }
  *out = (uint32_t)trunc(n);
  return true;
}

/* WebAssembly.Exception.prototype.getArg(tag, index): the value at `index`
 * read with the parameter type `tag` names, which must be the exception's
 * own tag. */
static ScrDyn *scr_wasm_exception_get_arg(ScrWasmException *e, ScrDyn *const *args, size_t argc) {
  ScrWasmObj *tag = scr_wasm_unbox(argc > 0 ? args[0] : NULL, SCR_WASM_K_TAG);
  if (!tag) {
    scr_wasm_type_error("WebAssembly.Exception.getArg(): Argument 0 must be a WebAssembly.Tag");
    return NULL;
  }
  uint32_t index;
  if (!scr_wasm_u32_arg(argc > 1 ? args[1] : NULL, "WebAssembly.Exception.getArg(): Index", &index)) return NULL;
  if (tag->tag != e->tag) {
    scr_wasm_type_error("WebAssembly.Exception.getArg(): First argument does not match the exception tag");
    return NULL;
  }
  if (index >= e->count) {
    scr_wasm_range_error("WebAssembly.Exception.getArg(): Index out of range");
    return NULL;
  }
  char type = e->tag->params[index];
  if (type == 'x' || type == 'r') return scr_dyn_retain((ScrDyn *)(uintptr_t)e->args[index]);
  return scr_wasm_to_js(type, e->args[index]);
}

/* WebAssembly.Exception.prototype.is(tag): whether `tag` is the exception's
 * own tag. */
static ScrDyn *scr_wasm_exception_is(ScrWasmException *e, ScrDyn *const *args, size_t argc) {
  ScrWasmObj *tag = scr_wasm_unbox(argc > 0 ? args[0] : NULL, SCR_WASM_K_TAG);
  if (!tag) {
    scr_wasm_type_error("WebAssembly.Exception.is(): Argument 0 must be a WebAssembly.Tag");
    return NULL;
  }
  return scr_dyn_new_bool(tag->tag == e->tag);
}

static ScrDyn *scr_wasm_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                               const char *what) {
  (void)self;
  ScrWasmObj *o = h;
  const ScrWasmMethodDef *def = scr_wasm_method_named(o->kind, method, strlen(method));
  if (def) return scr_wasm_run_method(def, o, args, argc);
  if (o->kind == SCR_WASM_K_EXCEPTION) {
    if (!strcmp(method, "getArg")) return scr_wasm_exception_get_arg(o->exception, args, argc);
    if (!strcmp(method, "is")) return scr_wasm_exception_is(o->exception, args, argc);
  }
  char msg[200];
  snprintf(msg, sizeof msg, "%s is not a function", what ? what : method);
  scr_wasm_type_error(msg);
  return NULL;
}

/* Module transfer between threads (postMessage, workerData): a module is
 * immutable code plus its descriptor, so the payload is the descriptor
 * itself, which every thread of the executable shares. */
static void *scr_wasm_module_share(void *h) { return (void *)((ScrWasmObj *)h)->desc; }

static ScrDyn *scr_wasm_module_adopt(void *payload) {
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_MODULE);
  o->desc = payload;
  return scr_wasm_box(o);
}

static void scr_wasm_module_drop(void *payload) { (void)payload; }

static const ScrDynHandleTransfer scr_wasm_module_transfer = {
    .share = scr_wasm_module_share, .adopt = scr_wasm_module_adopt, .drop = scr_wasm_module_drop};

static SCR_TL ScrDyn *scr_wasm_stack_accessors[2];
static SCR_TL bool scr_wasm_stack_accessors_registered;

static void scr_wasm_stack_accessor_cleanup(void) {
  for (size_t i = 0; i < 2; i++) {
    scr_dyn_release(scr_wasm_stack_accessors[i]);
    scr_wasm_stack_accessors[i] = NULL;
  }
  scr_wasm_stack_accessors_registered = false;
}

static ScrDyn *scr_wasm_exception_stack_get_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrDyn *self = scr_dyn_this_get();
  ScrWasmObj *o = scr_wasm_unbox(self, SCR_WASM_K_EXCEPTION);
  ScrDyn *out = o && o->exception->stack_val ? scr_dyn_retain(o->exception->stack_val)
                                             : scr_dyn_retain(scr_dyn_undefined());
  scr_dyn_release(self);
  return out;
}

static ScrDyn *scr_wasm_exception_stack_set_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  ScrDyn *self = scr_dyn_this_get();
  ScrWasmObj *o = scr_wasm_unbox(self, SCR_WASM_K_EXCEPTION);
  if (o && o->exception->stack_val)
    scr_wasm_exception_store_stack(o->exception, argc ? args[0] : scr_dyn_undefined());
  scr_dyn_release(self);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_wasm_stack_accessor(int which) {
  if (!scr_wasm_stack_accessors[which]) {
    ScrDynThunk thunk = which ? scr_wasm_exception_stack_set_call
                              : scr_wasm_exception_stack_get_call;
    scr_wasm_stack_accessors[which] = scr_dyn_new_func(
        scr_closure_new(NULL, 0), thunk, which ? 1 : 0, "native:WebAssembly.Exception", "");
    if (!scr_wasm_stack_accessors_registered)
      scr_wasm_stack_accessors_registered = scr_atexit(scr_wasm_stack_accessor_cleanup) == 0;
  }
  return scr_dyn_retain(scr_wasm_stack_accessors[which]);
}

static ScrDyn *scr_wasm_exception_own_names(void *h) {
  ScrWasmObj *o = h;
  ScrDyn *names = scr_dyn_new_arr();
  if (o->exception->has_own_stack) {
    ScrStr *name = scr_str_new("stack", 5);
    scr_dyn_arr_push(names, scr_dyn_new_str(name));
    scr_str_release(name);
  }
  return names;
}

static ScrDyn *scr_wasm_exception_own_descriptor(void *h, const char *key, size_t len) {
  ScrWasmObj *o = h;
  if (len != 5 || memcmp(key, "stack", 5) != 0 || !o->exception->has_own_stack)
    return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, scr_wasm_stack_accessor(0));
  scr_dyn_obj_set(descriptor, "set", 3, scr_wasm_stack_accessor(1));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  return descriptor;
}

/* `delete exception.stack`: the own accessor is configurable, so the delete
 * removes it and the read falls back to undefined. */
static bool scr_wasm_exception_delete(void *h, const char *key, size_t len) {
  ScrWasmObj *o = h;
  if (len == 5 && !memcmp(key, "stack", 5)) o->exception->has_own_stack = false;
  return true;
}

static ScrDyn *scr_wasm_empty_names(void *h) {
  (void)h;
  return scr_dyn_new_arr();
}

static const ScrDynHandleMethod scr_wasm_exception_methods[] = {
    {"getArg", 2, false, "WebAssembly.Exception.getArg(): Receiver is not a WebAssembly.Exception", NULL},
    {"is", 1, false, "WebAssembly.Exception.is(): Receiver is not a WebAssembly.Exception", NULL},
    {NULL, 0, false, NULL, NULL}};

#define SCR_WASM_OPS(name, tag, xfer, m)                                                       \
  static const ScrDynHandleOps scr_wasm_ops_##name = {                                         \
      .cls = #name, .retain = scr_wasm_obj_retain, .release = scr_wasm_obj_release,            \
      .invoke = scr_wasm_invoke, .get = scr_wasm_get, .set = scr_wasm_set,                     \
      .inspect_view = scr_wasm_empty_view, .json_empty_object = true,                          \
      .to_string_tag = tag, .inspect_view_empty = true, .transfer = xfer, .methods = m,        \
  };
SCR_WASM_OPS(Module, "WebAssembly.Module", &scr_wasm_module_transfer, NULL)
SCR_WASM_OPS(Instance, "WebAssembly.Instance", NULL, NULL)
SCR_WASM_OPS(Memory, "WebAssembly.Memory", NULL, NULL)
SCR_WASM_OPS(Table, "WebAssembly.Table", NULL, NULL)
SCR_WASM_OPS(Global, "WebAssembly.Global", NULL, NULL)
SCR_WASM_OPS(Tag, "WebAssembly.Tag", NULL, NULL)

static const ScrDynHandleOps scr_wasm_ops_Exception = {
    .cls = "Exception", .retain = scr_wasm_obj_retain, .release = scr_wasm_obj_release,
    .invoke = scr_wasm_invoke, .get = scr_wasm_get, .set = scr_wasm_set,
    .inspect_view = scr_wasm_empty_view, .json_empty_object = true,
    .to_string_tag = "WebAssembly.Exception", .inspect_view_empty = true,
    .methods = scr_wasm_exception_methods, .own_names = scr_wasm_exception_own_names,
    .own_enumerable_names = scr_wasm_empty_names, .own_descriptor = scr_wasm_exception_own_descriptor,
    .delete_key = scr_wasm_exception_delete,
};

static void scr_wasm_install(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_dyn_handle_install(SCR_DYNH_WASM_MODULE, &scr_wasm_ops_Module);
  scr_dyn_handle_install(SCR_DYNH_WASM_INSTANCE, &scr_wasm_ops_Instance);
  scr_dyn_handle_install(SCR_DYNH_WASM_MEMORY, &scr_wasm_ops_Memory);
  scr_dyn_handle_install(SCR_DYNH_WASM_TABLE, &scr_wasm_ops_Table);
  scr_dyn_handle_install(SCR_DYNH_WASM_GLOBAL, &scr_wasm_ops_Global);
  scr_dyn_handle_install(SCR_DYNH_WASM_TAG, &scr_wasm_ops_Tag);
  scr_dyn_handle_install(SCR_DYNH_WASM_EXCEPTION, &scr_wasm_ops_Exception);
}

/* ── modules ─────────────────────────────────────────────────────────── */

/* The bytes of a BufferSource, or false with Node's TypeError pending. */
static bool scr_wasm_bytes_of(const ScrDyn *v, const char *what, const char *expected, const uint8_t **data,
                              size_t *len) {
  if (v && v->kind == SCR_DYN_BYTES) {
    *data = v->v.bytes->data;
    *len = (size_t)scr_bytes_byte_len(v->v.bytes);
    return true;
  }
  if (v && v->kind == SCR_DYN_HANDLE && scr_array_buffer_is(v)) {
    ScrBytes *b = v->v.handle.ptr;
    *data = b->data;
    *len = (size_t)scr_bytes_byte_len(b);
    return true;
  }
  char msg[200];
  snprintf(msg, sizeof msg, "%s: Argument 0 must be %s", what, expected);
  scr_wasm_type_error(msg);
  return false;
}

static const ScrWasmModuleDesc *scr_wasm_lookup(const uint8_t *data, size_t len) {
  uint8_t digest[32];
  bool hashed = false;
  for (uint64_t i = 0; i < scr_wasm_registry.count; i++) {
    const ScrWasmModuleDesc *d = scr_wasm_registry.modules[i];
    if (d->byte_length != len || (d->abi_version != 2 && d->abi_version != SCR_WASM_ABI_VERSION)) continue;
    if (!hashed) {
      scr_wasm_sha256(data, len, digest);
      hashed = true;
    }
    if (!memcmp(d->sha256, digest, 32)) return d;
  }
  return NULL;
}

/* The CompileError for bytes the registry does not hold: the reason the
 * build recorded for a module it saw but does not translate, or the
 * message for bytes it did not see. */
static void scr_wasm_not_translated(const char *what, const uint8_t *data, size_t len) {
  const ScrWasmUntranslatedDesc *found = NULL;
  uint8_t digest[32];
  bool hashed = false;
  for (uint64_t i = 0; i < scr_wasm_untranslated.count && !found; i++) {
    const ScrWasmUntranslatedDesc *d = &scr_wasm_untranslated.modules[i];
    if (d->byte_length != len) continue;
    if (!hashed) {
      scr_wasm_sha256(data, len, digest);
      hashed = true;
    }
    if (!memcmp(d->sha256, digest, 32)) found = d;
  }
  char msg[800];
  if (found) {
    int reason_len = found->reason_len > 600 ? 600 : (int)found->reason_len;
    snprintf(msg, sizeof msg,
             "%s: this module was found when the program was built but not translated (%.*s; see "
             "https://scriptc.dev/limitations)",
             what, reason_len, found->reason);
  } else {
    snprintf(msg, sizeof msg,
             "%s: this module was not translated when the program was built (scriptc compiles WebAssembly ahead of "
             "time and cannot compile modules whose bytes it did not see; see https://scriptc.dev/limitations)",
             what);
  }
  scr_wasm_throw_kind(SCR_WASM_COMPILE_ERROR, msg);
}

static ScrDyn *scr_wasm_module_from(ScrDyn *bytes, const char *what, const char *expected) {
  const uint8_t *data;
  size_t len;
  if (!scr_wasm_bytes_of(bytes, what, expected, &data, &len)) return NULL;
  const ScrWasmModuleDesc *desc = scr_wasm_lookup(data, len);
  if (!desc) {
    scr_wasm_not_translated(what, data, len);
    return NULL;
  }
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_MODULE);
  o->desc = desc;
  return scr_wasm_box(o);
}

ScrDyn *scr_wasm_module_from_bytes(ScrDyn *bytes, const char *what) {
  return scr_wasm_module_from(bytes, what, "a buffer source");
}

ScrDyn *scr_wasm_module_new(ScrDyn *bytes) {
  return scr_wasm_module_from(bytes, "WebAssembly.Module()", "a buffer source");
}

bool scr_wasm_validate(ScrDyn *bytes) {
  const uint8_t *data;
  size_t len;
  if (!scr_wasm_bytes_of(bytes, "WebAssembly.validate()", "a buffer source", &data, &len)) return false;
  return scr_wasm_lookup(data, len) != NULL;
}

/* ── instances ───────────────────────────────────────────────────────── */

/* A member of an import object (+1, NULL when absent or undefined, or with
 * an exception pending from a getter). */
static ScrDyn *scr_wasm_member(const ScrDyn *obj, const char *key, size_t len) {
  ScrDyn *v = NULL;
  switch (obj->kind) {
    case SCR_DYN_OBJ:
    case SCR_DYN_FUNC:
    case SCR_DYN_ARR:
    case SCR_DYN_PROXY:
      v = scr_dyn_obj_read(obj, key, len);
      break;
    case SCR_DYN_TYPED_REF: {
      ScrDyn *view = scr_dyn_typed_ref_materialize((ScrDyn *)obj);
      if (!view) return NULL;
      v = scr_wasm_member(view, key, len);
      scr_dyn_release(view);
      return v;
    }
    case SCR_DYN_BYTES:
      v = scr_bytes_named_get(obj, key, len);
      break;
    case SCR_DYN_PROMISE:
      v = scr_dyn_obj_read(obj, key, len);
      break;
    case SCR_DYN_HANDLE: {
      ScrStr *k = scr_str_new(key, len);
      v = scr_dyn_handle_key_get(obj, k);
      scr_str_release(k);
      break;
    }
    default:
      break;
  }
  if (v && v->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(v);
    v = NULL;
  }
  return v;
}

/* V8's IsJSReceiver: every object, a typed array and a promise included. */
bool scr_wasm_is_object(const ScrDyn *v) {
  if (!v) return false;
  switch (v->kind) {
    case SCR_DYN_NULL:
    case SCR_DYN_UNDEF:
    case SCR_DYN_BOOL:
    case SCR_DYN_NUM:
    case SCR_DYN_STR:
    case SCR_DYN_BIGINT:
    case SCR_DYN_SYMBOL:
      return false;
    default:
      return true;
  }
}

static void scr_wasm_link_error(const char *what, uint64_t i, const ScrWasmImportDesc *im, const char *reason) {
  char msg[600];
  snprintf(msg, sizeof msg, "%s: Import #%llu \"%.*s\" \"%.*s\": %s", what, (unsigned long long)i,
           (int)im->module_len, im->module, (int)im->name_len, im->name, reason);
  scr_wasm_throw_kind(SCR_WASM_LINK_ERROR, msg);
}

static bool scr_wasm_guarded(const ScrWasmModuleDesc *desc) {
#if SCR_WASM_SIGNALS
  return !(desc->flags & SCR_WASM_DESC_BOUNDS_CHECKS);
#else
  (void)desc;
  return false;
#endif
}

static ScrDyn *scr_wasm_instance_from(const ScrWasmModuleDesc *desc, ScrDyn *imports, const char *what) {
  scr_wasm_install();
  char msg[400];
  bool have_imports = imports && imports->kind != SCR_DYN_UNDEF;
  if (have_imports && !scr_wasm_is_object(imports)) {
    snprintf(msg, sizeof msg, "%s: Argument 1 must be an object", what);
    scr_wasm_type_error(msg);
    return NULL;
  }
  if (desc->import_count && !have_imports) {
    snprintf(msg, sizeof msg, "%s: Imports argument must be present and must be an object", what);
    scr_wasm_type_error(msg);
    return NULL;
  }
  /* Read every import value first (V8's order), then check memories, then
   * the rest in order. */
  uint64_t n = desc->import_count;
  ScrDyn **values = calloc(n ? n : 1, sizeof *values);
  if (!values) scr_trap("scriptc: out of memory\n");
  bool ok = true;
  for (uint64_t i = 0; ok && i < n; i++) {
    const ScrWasmImportDesc *im = &desc->imports[i];
    ScrDyn *ns = scr_wasm_member(imports, im->module, (size_t)im->module_len);
    if (scr_exc_pending()) {
      ok = false;
    } else if (!scr_wasm_is_object(ns)) {
      snprintf(msg, sizeof msg, "%s: Import #%llu \"%.*s\": module is not an object or function", what,
               (unsigned long long)i, (int)im->module_len, im->module);
      scr_wasm_type_error(msg);
      ok = false;
    } else {
      values[i] = scr_wasm_member(ns, im->name, (size_t)im->name_len);
      if (scr_exc_pending()) ok = false;
    }
    scr_dyn_release(ns);
  }
  for (uint64_t i = 0; ok && i < n; i++) {
    const ScrWasmImportDesc *im = &desc->imports[i];
    if (im->kind != SCR_WASM_MEMORY) continue;
    ScrWasmObj *mo = scr_wasm_unbox(values[i], SCR_WASM_K_MEMORY);
    if (!mo) {
      scr_wasm_link_error(what, i, im, "memory import must be a WebAssembly.Memory object");
      ok = false;
      break;
    }
    /* V8's limit checks, with its messages (a missing maximum prints as
     * the unsigned -1). */
    char reason[200];
    uint64_t pages = mo->memory->size / SCR_WASM_PAGE;
    if (pages < desc->memory_min) {
      snprintf(reason, sizeof reason, "memory import has %llu pages which is smaller than the declared initial of %llu",
               (unsigned long long)pages, (unsigned long long)desc->memory_min);
    } else if (desc->memory_max != UINT64_MAX && mo->memory->declared_max == UINT64_MAX) {
      snprintf(reason, sizeof reason, "memory import has no maximum limit, expected at most 4294967295");
    } else if (desc->memory_max != UINT64_MAX && mo->memory->declared_max > desc->memory_max) {
      snprintf(reason, sizeof reason, "memory import has a larger maximum size %llu than the module's declared maximum %llu",
               (unsigned long long)mo->memory->declared_max, (unsigned long long)desc->memory_max);
    } else {
      continue;
    }
    scr_wasm_link_error(what, i, im, reason);
    ok = false;
  }
  for (uint64_t i = 0; ok && i < n; i++) {
    const ScrWasmImportDesc *im = &desc->imports[i];
    const ScrDyn *v = values[i];
    /* The function a function import calls: the import itself, or the
     * function a WebAssembly.Suspending value wraps. Both answer the same
     * checks, because the call runs the wrapped function under this import's
     * signature. */
    const ScrDyn *fn = v;
#ifdef SCR_WASM_JSPI
    if (im->kind == SCR_WASM_FUNC && scr_wasm_is_suspending(v)) {
      ScrWasmSuspending *s = scr_wasm_suspending_of(v);
      fn = s ? s->fn : NULL;
    }
#endif
    if (im->kind == SCR_WASM_FUNC && !(fn && scr_dyn_is_callable(fn))) {
      scr_wasm_link_error(what, i, im, "function import requires a callable");
      ok = false;
    } else if (im->kind == SCR_WASM_FUNC && scr_wasm_funcref_of(fn) &&
               scr_wasm_funcref_of(fn)->type != desc->func_types[im->index]) {
      /* An exported WebAssembly function keeps its signature. */
      scr_wasm_link_error(what, i, im, "imported function does not match the expected type");
      ok = false;
    } else if (im->kind == SCR_WASM_TABLE) {
      ScrWasmObj *t = scr_wasm_unbox(v, SCR_WASM_K_TABLE);
      const ScrWasmTableDesc *td = &desc->tables[im->index];
      if (!t) {
        scr_wasm_link_error(what, i, im, "table import requires a WebAssembly.Table");
        ok = false;
      } else if (t->table->size < td->min || (td->max != UINT64_MAX && t->table->declared_max > td->max)) {
        /* V8's size checks name the import by number only; the imported
         * maximum prints in hexadecimal. */
        char msg[300];
        if (t->table->size < td->min)
          snprintf(msg, sizeof msg, "%s: table import %llu is smaller than initial %llu, got %u", what,
                   (unsigned long long)i, (unsigned long long)td->min, t->table->size);
        else if (t->table->declared_max == UINT64_MAX)
          snprintf(msg, sizeof msg, "%s: table import %llu has no maximum length; required: %llu", what,
                   (unsigned long long)i, (unsigned long long)td->max);
        else
          snprintf(msg, sizeof msg, "%s: table import %llu has a larger maximum size %llx than the module's declared maximum %llu",
                   what, (unsigned long long)i, (unsigned long long)t->table->declared_max,
                   (unsigned long long)td->max);
        scr_wasm_throw_kind(SCR_WASM_LINK_ERROR, msg);
        ok = false;
      } else if (t->table->elem != im->type[0]) {
        scr_wasm_link_error(what, i, im, "imported table does not match the expected type");
        ok = false;
      }
    } else if (im->kind == SCR_WASM_GLOBAL) {
      ScrWasmObj *g = scr_wasm_unbox(v, SCR_WASM_K_GLOBAL);
      bool mutable_ = desc->globals[im->index].mutable_ != 0;
      char type = im->type[0];
      if (g) {
        if (g->global->mutable_ != mutable_) {
          scr_wasm_link_error(what, i, im, "imported global does not match the expected mutability");
          ok = false;
        } else if (g->global->type != type) {
          scr_wasm_link_error(what, i, im, "imported global does not match the expected type");
          ok = false;
        }
      } else if (type == 'V') {
        scr_wasm_link_error(what, i, im, "global import of type v128 must be a WebAssembly.Global");
        ok = false;
      } else if (mutable_) {
        scr_wasm_link_error(what, i, im, "imported mutable global must be a WebAssembly.Global object");
        ok = false;
      } else if (type == 'r') {
        if (!v || (v->kind != SCR_DYN_NULL && !scr_wasm_funcref_of(v))) {
          scr_wasm_link_error(what, i, im, SCR_WASM_FUNCREF_EXPECTED);
          ok = false;
        }
      } else if (type == 'I' ? !(v && v->kind == SCR_DYN_BIGINT)
                 : type == 'x' ? false
                               : !(v && v->kind == SCR_DYN_NUM)) {
        scr_wasm_link_error(what, i, im,
                            "global import must be a number, valid Wasm reference, or WebAssembly.Global object");
        ok = false;
      }
    }
  }
  if (!ok) {
    for (uint64_t k = 0; k < n; k++) scr_dyn_release(values[k]);
    free(values);
    return NULL;
  }

  ScrWasmInst *host = calloc(1, sizeof *host);
  if (!host) scr_trap("scriptc: out of memory\n");
  host->rc = 1;
  host->desc = desc;
  size_t nf = (size_t)desc->func_count;
  size_t slots = 4 + (size_t)desc->table_count + (size_t)desc->global_count;
  host->inst = calloc(slots, sizeof(void *));
  host->funcs = calloc(nf ? nf : 1, sizeof *host->funcs);
#ifdef SCR_WASM_JSPI
  host->func_suspending = calloc(nf ? nf : 1, sizeof *host->func_suspending);
  host->func_suspending_readers = calloc(nf ? nf : 1, sizeof *host->func_suspending_readers);
#endif
  host->funcrefs = calloc(nf ? nf : 1, sizeof *host->funcrefs);
  host->export_fns = calloc(nf ? nf : 1, sizeof *host->export_fns);
  host->export_names = calloc(nf ? nf : 1, sizeof *host->export_names);
  host->tables = calloc(desc->table_count ? desc->table_count : 1, sizeof *host->tables);
  host->globals = calloc(desc->global_count ? desc->global_count : 1, sizeof *host->globals);
  host->data_dropped = calloc(desc->data_count ? desc->data_count : 1, 1);
  host->elem_dropped = calloc(desc->elem_count ? desc->elem_count : 1, 1);
  host->table_objs = calloc(desc->table_count ? desc->table_count : 1, sizeof *host->table_objs);
  host->global_objs = calloc(desc->global_count ? desc->global_count : 1, sizeof *host->global_objs);
  if (!host->inst || !host->funcs ||
#ifdef SCR_WASM_JSPI
      !host->func_suspending || !host->func_suspending_readers ||
#endif
      !host->funcrefs || !host->export_fns || !host->export_names ||
      !host->tables || !host->globals || !host->data_dropped || !host->elem_dropped || !host->table_objs ||
      !host->global_objs)
    scr_trap("scriptc: out of memory\n");
  void **inst = host->inst;
  inst[0] = host;
#ifdef SCR_RC_AUDIT
  scr_wasm_note_host(host);
#endif
  for (size_t f = 0; f < nf; f++) {
    host->funcrefs[f].code = desc->func_codes[f];
    host->funcrefs[f].type = desc->func_types[f];
    host->funcrefs[f].inst = inst;
  }
  inst[3] = host->funcrefs;
  for (uint64_t i = 0; i < n; i++) {
    const ScrWasmImportDesc *im = &desc->imports[i];
    ScrDyn *v = values[i];
    switch (im->kind) {
#ifdef SCR_WASM_JSPI
      case SCR_WASM_FUNC: {
        ScrWasmSuspending *s = scr_wasm_suspending_of(v);
        if (s) {
          /* The import calls the wrapped function and suspends on its
           * promise; the handle itself is not what runs. */
          host->funcs[im->index] = scr_dyn_retain(s->fn);
          host->func_suspending[im->index] = true;
          host->func_suspending_readers[im->index] = s->reader ? scr_dyn_retain(s->reader) : NULL;
          scr_dyn_release(v);
        } else {
          host->funcs[im->index] = v;
        }
        values[i] = NULL;
        break;
      }
#else
      case SCR_WASM_FUNC:
        host->funcs[im->index] = v;
        values[i] = NULL;
        break;
#endif
      case SCR_WASM_MEMORY:
        host->memory = scr_wasm_memory_retain(scr_wasm_unbox(v, SCR_WASM_K_MEMORY)->memory);
        host->memory_obj = v;
        values[i] = NULL;
        break;
      case SCR_WASM_TABLE:
        host->tables[im->index] = scr_wasm_table_retain(scr_wasm_unbox(v, SCR_WASM_K_TABLE)->table);
        host->table_objs[im->index] = v;
        values[i] = NULL;
        break;
      default: {
        ScrWasmObj *g = scr_wasm_unbox(v, SCR_WASM_K_GLOBAL);
        if (g) {
          host->globals[im->index] = scr_wasm_global_retain(g->global);
          host->global_objs[im->index] = v;
          values[i] = NULL;
        } else {
          char type = im->type[0];
          ScrWasmGlobal *cell = scr_wasm_global_new(type, false);
          uint64_t value = 0;
          scr_wasm_from_js(type, v, &value);
          if (type == 'x') scr_wasm_global_set_ref(cell, (void *)(uintptr_t)value);
          else cell->value = value;
          host->globals[im->index] = cell;
        }
        break;
      }
    }
    scr_dyn_release(values[i]);
  }
  free(values);
  if (desc->memory_count && !host->memory) {
    host->memory = scr_wasm_memory_new(desc->memory_min, desc->memory_max, scr_wasm_guarded(desc), what);
    if (!host->memory) return NULL;
  }
  if (host->memory) {
    inst[1] = host->memory->base;
    inst[2] = host->memory;
  }
  for (uint64_t t = 0; t < desc->table_count; t++) {
    const ScrWasmTableDesc *td = &desc->tables[t];
    if (!host->tables[t]) host->tables[t] = scr_wasm_table_new((char)td->elem, td->min, td->max);
    inst[4 + t] = host->tables[t];
  }
  for (uint64_t g = 0; g < desc->global_count; g++) {
    const ScrWasmGlobalDesc *gd = &desc->globals[g];
    if (!host->globals[g]) host->globals[g] = scr_wasm_global_new((char)gd->type, gd->mutable_ != 0);
    inst[4 + desc->table_count + g] = host->globals[g];
  }
#if SCR_WASM_SIGNALS
  if (scr_wasm_guarded(desc)) pthread_once(&scr_wasm_handler_once, scr_wasm_install_handler);
#endif
  /* Globals and segments, then the start function. */
  bool was = scr_wasm_instantiating;
  scr_wasm_instantiating = true;
  int trap = scr_wasm_enter(scr_wasm_init_thunk, inst, NULL, NULL);
  scr_wasm_leave();
  scr_wasm_instantiating = was;
  if (trap) {
    if (trap == SCR_WASM_TRAP_DATA_SEGMENT) {
      snprintf(msg, sizeof msg, "%s: data segment %u is out of bounds (offset %u, length %u, memory size %llu)", what,
               scr_wasm_segment_failure.seg, scr_wasm_segment_failure.offset, scr_wasm_segment_failure.length,
               (unsigned long long)scr_wasm_segment_failure.size);
      scr_wasm_throw_kind(SCR_WASM_RUNTIME_ERROR, msg);
    } else if (trap == SCR_WASM_TRAP_TABLE_OOB) {
      snprintf(msg, sizeof msg, "%s: table index is out of bounds", what);
      scr_wasm_throw_kind(SCR_WASM_RUNTIME_ERROR, msg);
    } else {
      scr_wasm_throw_trap(trap);
    }
    return NULL;
  }
  if (desc->start) {
    trap = scr_wasm_enter(scr_wasm_start_thunk, inst, NULL, NULL);
    scr_wasm_leave();
    if (trap) {
      scr_wasm_throw_trap(trap);
      return NULL;
    }
  }

  ScrDyn *exports = scr_dyn_new_obj_null_proto();
  for (uint64_t i = 0; i < desc->export_count; i++) {
    const ScrWasmExportDesc *ex = &desc->exports[i];
    ScrDyn *value;
    if (ex->kind == SCR_WASM_FUNC) {
      value = scr_wasm_function_value(host, (uint32_t)ex->index);
    } else {
      int kind = ex->kind == SCR_WASM_MEMORY  ? SCR_WASM_K_MEMORY
                 : ex->kind == SCR_WASM_TABLE ? SCR_WASM_K_TABLE
                                              : SCR_WASM_K_GLOBAL;
      /* V8 exports an imported object itself, and one object per memory
       * and table; a defined global gets a new object per export. */
      ScrDyn **slot = kind == SCR_WASM_K_MEMORY  ? &host->memory_obj
                      : kind == SCR_WASM_K_TABLE ? &host->table_objs[ex->index]
                                                 : &host->global_objs[ex->index];
      if (*slot) {
        value = scr_dyn_retain(*slot);
      } else {
        ScrWasmObj *o = scr_wasm_obj_new(kind);
        o->inst = scr_wasm_inst_retain(host);
        if (kind == SCR_WASM_K_MEMORY) o->memory = scr_wasm_memory_retain(host->memory);
        else if (kind == SCR_WASM_K_TABLE) o->table = scr_wasm_table_retain(host->tables[ex->index]);
        else o->global = scr_wasm_global_retain(host->globals[ex->index]);
        value = scr_wasm_box(o);
        if (kind != SCR_WASM_K_GLOBAL) *slot = scr_dyn_retain(value);
      }
    }
    scr_dyn_obj_set(exports, ex->name, (size_t)ex->name_len, value);
  }
  ScrDyn *frozen = scr_dyn_freeze_data(exports);
  scr_dyn_release(frozen);
  host->exports = exports;
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_INSTANCE);
  o->inst = host; /* takes the creation reference */
  return scr_wasm_box(o);
}

ScrDyn *scr_wasm_instance_new(ScrDyn *module, ScrDyn *imports) {
  scr_wasm_install();
  ScrWasmObj *m = scr_wasm_unbox(module, SCR_WASM_K_MODULE);
  if (!m) {
    scr_wasm_type_error("WebAssembly.Instance(): Argument 0 must be a WebAssembly.Module");
    return NULL;
  }
  return scr_wasm_instance_from(m->desc, imports, "WebAssembly.Instance()");
}

ScrDyn *scr_wasm_instantiate_record(ScrDyn *module, ScrDyn *imports, const char *what) {
  ScrWasmObj *m = scr_wasm_unbox(module, SCR_WASM_K_MODULE);
  ScrDyn *instance = m ? scr_wasm_instance_from(m->desc, imports, what) : NULL;
  if (!instance) {
    scr_dyn_release(module);
    return NULL;
  }
  ScrDyn *record = scr_dyn_new_obj();
  scr_dyn_obj_set(record, "module", 6, module);
  scr_dyn_obj_set(record, "instance", 8, instance);
  return record;
}

/* ── constructors and Module's static functions ────────────────────── */

/* Memories the program constructs are guarded exactly when the translated
 * modules are (every module of a build shares the mode), so any of them
 * can import one. */
static bool scr_wasm_build_guarded(void) {
#if SCR_WASM_SIGNALS
  return scr_wasm_registry.count > 0 && !(scr_wasm_registry.modules[0]->flags & SCR_WASM_DESC_BOUNDS_CHECKS);
#else
  return false;
#endif
}

/* V8's GetOptionalIntegerProperty: the descriptor's `name` property as an
 * unsigned 32-bit integer within [lower, upper]. An absent or undefined
 * property leaves *out unchanged, or throws "is required" when
 * `required`. False with an exception pending. */
static bool scr_wasm_limit(const ScrDyn *descriptor, const char *name, bool required, const char *what,
                           uint64_t lower, uint64_t upper, uint64_t *out) {
  ScrDyn *v = scr_wasm_member(descriptor, name, strlen(name));
  if (scr_exc_pending()) return false;
  char msg[240];
  if (!v) {
    if (!required) return true;
    snprintf(msg, sizeof msg, "%s: Property '%s' is required", what, name);
    scr_wasm_type_error(msg);
    return false;
  }
  char label[120];
  snprintf(label, sizeof label, "%s: Property '%s'", what, name);
  uint32_t n;
  bool ok = scr_wasm_u32_arg(v, label, &n);
  scr_dyn_release(v);
  if (!ok) return false;
  /* V8 prints the lower bound in hexadecimal. */
  if (n < lower) {
    snprintf(msg, sizeof msg, "%s: Property '%s': value %u is below the lower bound %llx", what, name, n,
             (unsigned long long)lower);
    scr_wasm_range_error(msg);
    return false;
  }
  if (n > upper) {
    snprintf(msg, sizeof msg, "%s: Property '%s': value %u is above the upper bound %llu", what, name, n,
             (unsigned long long)upper);
    scr_wasm_range_error(msg);
    return false;
  }
  *out = n;
  return true;
}

/* ToString of a descriptor's type property (+1; NULL with an exception
 * pending). An absent property reads as "undefined". */
static ScrStr *scr_wasm_type_name(const ScrDyn *descriptor, const char *name) {
  ScrDyn *v = scr_wasm_member(descriptor, name, strlen(name));
  if (scr_exc_pending()) return NULL;
  if (!v) return scr_str_new("undefined", 9);
  ScrStr *s = scr_dyn_string_coerce_js(v);
  scr_dyn_release(v);
  return s;
}

static bool scr_wasm_str_is(const ScrStr *s, const char *text) {
  size_t n = strlen(text);
  return s->len == n && !memcmp(s->data, text, n);
}

/* A descriptor's boolean property (ToBoolean; false when absent). */
static bool scr_wasm_flag(const ScrDyn *descriptor, const char *name, bool *out) {
  ScrDyn *v = scr_wasm_member(descriptor, name, strlen(name));
  if (scr_exc_pending()) return false;
  *out = v && scr_dyn_truthy(v);
  scr_dyn_release(v);
  return true;
}

static bool scr_wasm_absent(const ScrDyn *v) { return !v || v->kind == SCR_DYN_UNDEF; }

ScrDyn *scr_wasm_memory_construct(ScrDyn *descriptor) {
  scr_wasm_install();
  const char *what = "WebAssembly.Memory()";
  if (!scr_wasm_is_object(descriptor)) {
    scr_wasm_type_error("WebAssembly.Memory(): Argument 0 must be a memory descriptor");
    return NULL;
  }
  uint64_t initial = 0, maximum = UINT64_MAX;
  bool shared;
  if (!scr_wasm_limit(descriptor, "initial", true, what, 0, SCR_WASM_MAX_PAGES, &initial) ||
      !scr_wasm_limit(descriptor, "maximum", false, what, initial, SCR_WASM_MAX_PAGES, &maximum) ||
      !scr_wasm_flag(descriptor, "shared", &shared))
    return NULL;
  if (shared && maximum == UINT64_MAX) {
    scr_wasm_type_error("WebAssembly.Memory(): If shared is true, maximum property should be defined.");
    return NULL;
  }
  if (shared) {
    static const char refused[] = "WebAssembly.Memory(): shared memories are not supported yet (scriptc does not "
                                  "translate WebAssembly threads; see https://scriptc.dev/limitations)";
    scr_throw_error_msg_code(SCR_ERR_TYPE, refused, sizeof refused - 1, "SC2020");
    return NULL;
  }
  ScrWasmMemory *m = scr_wasm_memory_new(initial, maximum, scr_wasm_build_guarded(), what);
  if (!m) return NULL;
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_MEMORY);
  o->memory = m;
  return scr_wasm_box(o);
}

ScrDyn *scr_wasm_table_construct(ScrDyn *descriptor, ScrDyn *value) {
  scr_wasm_install();
  const char *what = "WebAssembly.Table()";
  if (!scr_wasm_is_object(descriptor)) {
    scr_wasm_type_error("WebAssembly.Table(): Argument 0 must be a table descriptor");
    return NULL;
  }
  ScrStr *type = scr_wasm_type_name(descriptor, "element");
  if (!type) return NULL;
  char elem = scr_wasm_str_is(type, "anyfunc") ? 'r' : scr_wasm_str_is(type, "externref") ? 'x' : 0;
  scr_str_release(type);
  if (!elem) {
    scr_wasm_type_error("WebAssembly.Table(): Descriptor property 'element' must be a WebAssembly reference type");
    return NULL;
  }
  uint64_t initial = 0, maximum = UINT64_MAX;
  if (!scr_wasm_limit(descriptor, "initial", true, what, 0, SCR_WASM_MAX_TABLE, &initial) ||
      !scr_wasm_limit(descriptor, "maximum", false, what, initial, 4294967295u, &maximum))
    return NULL;
  uint64_t init = scr_wasm_default_value(elem);
  if (!scr_wasm_absent(value) &&
      !scr_wasm_from_js_as(elem, value, &init,
                           "WebAssembly.Table(): Argument 2 must be undefined or a value of type compatible with the "
                           "type of the new table: " SCR_WASM_FUNCREF_EXPECTED "."))
    return NULL;
  ScrWasmTable *t = scr_wasm_table_new(elem, initial, maximum);
  for (uint32_t i = 0; i < t->size; i++) t->elems[i] = scr_wasm_ref_retain(elem, (void *)(uintptr_t)init);
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_TABLE);
  o->table = t;
  return scr_wasm_box(o);
}

ScrDyn *scr_wasm_global_construct(ScrDyn *descriptor, ScrDyn *value) {
  scr_wasm_install();
  if (!scr_wasm_is_object(descriptor)) {
    scr_wasm_type_error("WebAssembly.Global(): Argument 0 must be a global descriptor");
    return NULL;
  }
  bool mutable_;
  if (!scr_wasm_flag(descriptor, "mutable", &mutable_)) return NULL;
  ScrStr *name = scr_wasm_type_name(descriptor, "value");
  if (!name) return NULL;
  static const char *const names[] = {"i32", "i64", "f32", "f64", "externref", "anyfunc"};
  static const char letters[] = {'i', 'I', 'f', 'F', 'x', 'r'};
  char type = 0;
  for (size_t i = 0; i < sizeof letters; i++)
    if (scr_wasm_str_is(name, names[i])) type = letters[i];
  bool v128 = scr_wasm_str_is(name, "v128");
  scr_str_release(name);
  if (v128) {
    scr_wasm_type_error("WebAssembly.Global(): A global of type 'v128' cannot be created in JavaScript");
    return NULL;
  }
  if (!type) {
    scr_wasm_type_error("WebAssembly.Global(): Descriptor property 'value' must be a WebAssembly type");
    return NULL;
  }
  uint64_t v = scr_wasm_default_value(type);
  if (!scr_wasm_absent(value) &&
      !scr_wasm_from_js_as(type, value, &v, "WebAssembly.Global(): " SCR_WASM_FUNCREF_EXPECTED))
    return NULL;
  ScrWasmGlobal *g = scr_wasm_global_new(type, mutable_);
  if (type == 'x') scr_wasm_global_set_ref(g, (void *)(uintptr_t)v);
  else g->value = v;
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_GLOBAL);
  o->global = g;
  return scr_wasm_box(o);
}

/* The signature letter of a WebAssembly value type name, or 0 for a name
 * that is not one of the types a Tag accepts. */
static char scr_wasm_value_type_letter(const ScrStr *name) {
  static const char *const names[] = {"i32", "i64", "f32", "f64", "v128", "externref", "anyfunc", "exnref"};
  static const char letters[] = {'i', 'I', 'f', 'F', 'V', 'x', 'r', 'e'};
  for (size_t i = 0; i < sizeof letters; i++)
    if (scr_wasm_str_is(name, names[i])) return letters[i];
  return 0;
}

/* A property read of an array-like the WebAssembly API takes: a typed
 * array answers through its element storage, everything else through the
 * ordinary member read. */
static ScrDyn *scr_wasm_array_like_read(const ScrDyn *v, const char *key, size_t len) {
  if (v->kind != SCR_DYN_BYTES) return scr_wasm_member(v, key, len);
  ScrStr *name = scr_str_new(key, len);
  ScrDyn *result = scr_dyn_bytes_key_get(v, name);
  scr_str_release(name);
  return result;
}

/* V8's ToArrayIndex, as a tag type's parameters and an exception's values
 * read an array-like's length: a number must be an integer in [0, 2^32-2],
 * and any other value must spell one in its string form, without a sign,
 * leading zero or whitespace. */
static bool scr_wasm_array_index(const ScrDyn *v, size_t *out) {
  if (!v) return false;
  if (v->kind == SCR_DYN_NUM) {
    double n = v->v.num;
    if (!(n >= 0 && n <= 4294967294.0) || trunc(n) != n) return false;
    *out = (size_t)n;
    return true;
  }
  ScrStr *text = scr_dyn_string_coerce_js(v);
  if (!text) return false;
  bool ok = text->len > 0 && text->len <= 10 && (text->len == 1 || text->data[0] != '0');
  size_t value = 0;
  for (size_t i = 0; ok && i < text->len; i++) {
    char digit = text->data[i];
    if (digit < '0' || digit > '9') {
      ok = false;
      break;
    }
    value = value * 10 + (size_t)(digit - '0');
  }
  scr_str_release(text);
  if (!ok || value > 4294967294u) return false;
  *out = value;
  return true;
}

/* An array-like's length for `message`: the value at `length`, through
 * ToArrayIndex. False with `message` pending. */
static bool scr_wasm_array_length(const ScrDyn *list, const char *message, size_t *out) {
  ScrDyn *length = scr_wasm_array_like_read(list, "length", 6);
  if (scr_exc_pending()) {
    scr_dyn_release(length);
    return false;
  }
  bool ok = scr_wasm_array_index(length, out);
  scr_dyn_release(length);
  if (!ok && !scr_exc_pending()) scr_wasm_type_error(message);
  return ok;
}

/* The element at `index` of an array-like (+1; NULL for a missing one, or
 * with an exception pending when its getter threw). */
static ScrDyn *scr_wasm_element(const ScrDyn *list, size_t index) {
  char key[24];
  int len = snprintf(key, sizeof key, "%zu", index);
  return scr_wasm_array_like_read(list, key, (size_t)len);
}

ScrDyn *scr_wasm_tag_construct(ScrDyn *descriptor) {
  scr_wasm_install();
  if (!scr_wasm_is_object(descriptor)) {
    scr_wasm_type_error("WebAssembly.Tag(): Argument 0 must be a tag type");
    return NULL;
  }
  ScrDyn *parameters = scr_wasm_member(descriptor, "parameters", 10);
  if (scr_exc_pending()) return NULL;
  if (!parameters || !scr_wasm_is_object(parameters)) {
    scr_dyn_release(parameters);
    scr_wasm_type_error("WebAssembly.Tag(): Argument 0 must be a tag type with 'parameters'");
    return NULL;
  }
  size_t count;
  if (!scr_wasm_array_length(parameters, "WebAssembly.Tag(): Argument 0 contains parameters without 'length'",
                             &count)) {
    scr_dyn_release(parameters);
    return NULL;
  }
  if (count > SCR_WASM_MAX_PARAMS) {
    scr_dyn_release(parameters);
    scr_wasm_type_error("WebAssembly.Tag(): Argument 0 contains too many parameters");
    return NULL;
  }
  bool ok = true;
  char *params = malloc(count + 1);
  if (!params) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < count && ok; i++) {
    ScrDyn *item = scr_wasm_element(parameters, i);
    if (scr_exc_pending()) {
      ok = false;
      break;
    }
    ScrStr *name = item ? scr_dyn_string_coerce_js(item) : scr_str_new("undefined", 9);
    scr_dyn_release(item);
    if (!name) {
      ok = false;
      break;
    }
    params[i] = scr_wasm_value_type_letter(name);
    scr_str_release(name);
    if (params[i] == 0) {
      char msg[160];
      snprintf(msg, sizeof msg, "WebAssembly.Tag(): Argument 0 parameter type at index #%zu must be a value type", i);
      scr_wasm_type_error(msg);
      ok = false;
    }
  }
  scr_dyn_release(parameters);
  if (!ok) {
    free(params);
    return NULL;
  }
  params[count] = '\0';
  ScrWasmTag *tag = calloc(1, sizeof *tag);
  if (!tag) scr_trap("scriptc: out of memory\n");
  tag->rc = 1;
  tag->count = count;
  tag->params = params;
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_TAG);
  o->tag = tag;
  return scr_wasm_box(o);
}

ScrDyn *scr_wasm_exception_construct(ScrDyn *tag_value, ScrDyn *values, ScrDyn *options) {
  scr_wasm_install();
  ScrWasmObj *tag = scr_wasm_unbox(tag_value, SCR_WASM_K_TAG);
  if (!tag) {
    scr_wasm_type_error("WebAssembly.Exception(): Argument 0 must be a WebAssembly tag");
    return NULL;
  }
  if (!scr_wasm_is_object(values)) {
    scr_wasm_type_error("WebAssembly.Exception(): Exception values must be an iterable object");
    return NULL;
  }
  size_t count;
  if (!scr_wasm_array_length(values, "WebAssembly.Exception(): Exception values argument has no length", &count))
    return NULL;
  if (count != tag->tag->count) {
    scr_wasm_type_error("WebAssembly.Exception(): Number of exception values does not match signature length");
    return NULL;
  }
  ScrWasmException *e = scr_cyc_alloc(sizeof *e, &scr_wasm_exception_cyc);
  if (!e) scr_trap("scriptc: out of memory\n");
  memset(e, 0, sizeof *e);
  e->rc = 1;
  e->tag = scr_wasm_tag_retain(tag->tag);
  e->count = count;
  e->args = count ? calloc(count, sizeof *e->args) : NULL;
  e->traced = count ? calloc(count, 1) : NULL;
  if (count && (!e->args || !e->traced)) scr_trap("scriptc: out of memory\n");
  bool ok = true;
  for (size_t i = 0; i < count && ok; i++) {
    ScrDyn *item = scr_wasm_element(values, i);
    if (scr_exc_pending()) {
      ok = false;
      break;
    }
    switch (e->tag->params[i]) {
      case 'x': {
        ScrDyn *value = item ? item : scr_dyn_undefined();
        e->traced[i] = (unsigned char)scr_wasm_traced_edge(value);
        e->args[i] = (uint64_t)(uintptr_t)scr_dyn_retain(value);
        break;
      }
      case 'r':
        if (!item || (item->kind != SCR_DYN_NULL && !scr_wasm_funcref_of(item))) {
          scr_wasm_type_error("WebAssembly.Exception(): function-typed object must be null (if nullable) or a Wasm "
                              "function object");
          ok = false;
        } else {
          e->traced[i] = (unsigned char)scr_wasm_traced_edge(item);
          e->args[i] = (uint64_t)(uintptr_t)scr_dyn_retain(item);
        }
        break;
      case 'V':
        scr_wasm_type_error("WebAssembly.Exception(): Invalid type v128");
        ok = false;
        break;
      case 'e':
        scr_wasm_type_error(item && item->kind == SCR_DYN_NULL ? "WebAssembly.Exception(): invalid type (ref null exn)"
                                                               : "WebAssembly.Exception(): invalid type (ref exn)");
        ok = false;
        break;
      default:
        ok = scr_wasm_from_js_as(e->tag->params[i], item, &e->args[i], NULL);
        break;
    }
    scr_dyn_release(item);
  }
  if (!ok) {
    scr_wasm_exception_release(e);
    return NULL;
  }
  if (options && options->kind != SCR_DYN_UNDEF && options->kind != SCR_DYN_NULL) {
    if (!scr_wasm_is_object(options)) {
      scr_wasm_type_error("WebAssembly.Exception(): Argument 2 is not an object");
      scr_wasm_exception_release(e);
      return NULL;
    }
    ScrDyn *trace = scr_wasm_member(options, "traceStack", 10);
    if (scr_exc_pending()) {
      scr_dyn_release(trace);
      scr_wasm_exception_release(e);
      return NULL;
    }
    bool trace_stack = trace && scr_dyn_truthy(trace);
    scr_dyn_release(trace);
    if (trace_stack) {
      ScrStr *heading = scr_str_new("Error", 5);
      ScrStr *frames = scr_stack_capture();
      ScrStr *text = frames ? scr_str_concat(heading, frames) : scr_str_retain(heading);
      scr_str_release(frames);
      scr_str_release(heading);
      e->stack_val = scr_dyn_new_str(text);
      e->stack_traced = (unsigned char)scr_wasm_traced_edge(e->stack_val);
      e->has_own_stack = true;
      scr_str_release(text);
    }
  }
  ScrWasmObj *o = scr_wasm_obj_new(SCR_WASM_K_EXCEPTION);
  o->exception = e;
  return scr_wasm_box(o);
}

/* The classes a call without `new` refuses, in wasm.newRefusal's kind
 * order. Suspending is last because the default build does not carry its
 * name: the lowering selects the stack-switching build for that kind. */
static const char *const scr_wasm_class_names[] = {
    "Module", "Instance", "Memory", "Table", "Global", "Tag", "Exception",
#ifdef SCR_WASM_JSPI
    "Suspending",
#endif
};

#define SCR_WASM_REFUSAL_KINDS (sizeof scr_wasm_class_names / sizeof scr_wasm_class_names[0])

static SCR_TL ScrDyn *scr_wasm_refusal_fns[SCR_WASM_REFUSAL_KINDS];
static SCR_TL bool scr_wasm_refusal_registered;

static void scr_wasm_refusal_cleanup(void) {
  for (size_t i = 0; i < SCR_WASM_REFUSAL_KINDS; i++) {
    scr_dyn_release(scr_wasm_refusal_fns[i]);
    scr_wasm_refusal_fns[i] = NULL;
  }
  scr_wasm_refusal_registered = false;
}

/* A class called without `new` throws once its arguments have evaluated, and
 * a spread argument's length is known only at run time: the call reaches
 * this function value instead, whose arguments the call machinery already
 * evaluated in order. */
static ScrDyn *scr_wasm_refusal_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  const char *name = scr_wasm_class_names[(int)scr_box_get_f64(closure->caps[0])];
  char msg[160];
  snprintf(msg, sizeof msg, "WebAssembly.%s(): WebAssembly.%s must be invoked with 'new'", name, name);
  scr_wasm_type_error(msg);
  return NULL;
}

ScrDyn *scr_wasm_new_refusal(double kind) {
  if (!isfinite(kind) || trunc(kind) != kind || kind < 0 || kind >= (double)SCR_WASM_REFUSAL_KINDS)
    scr_trap("scriptc: invalid WebAssembly class index\n");
  int k = (int)kind;
  if (!scr_wasm_refusal_fns[k]) {
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new(SCR_BOX_F64);
    scr_box_set_f64(closure->caps[0], (double)k);
    scr_wasm_refusal_fns[k] =
        scr_dyn_new_func(closure, scr_wasm_refusal_call, 0, "native:WebAssembly",
                         scr_wasm_class_names[k]);
    if (!scr_wasm_refusal_registered)
      scr_wasm_refusal_registered = scr_atexit(scr_wasm_refusal_cleanup) == 0;
  }
  return scr_dyn_retain(scr_wasm_refusal_fns[k]);
}

static const ScrWasmModuleDesc *scr_wasm_module_arg(const ScrDyn *v, const char *what) {
  ScrWasmObj *m = scr_wasm_unbox(v, SCR_WASM_K_MODULE);
  if (m) return m->desc;
  char msg[160];
  snprintf(msg, sizeof msg, "%s: Argument 0 must be a WebAssembly.Module", what);
  scr_wasm_type_error(msg);
  return NULL;
}

static void scr_wasm_set_text(ScrDyn *obj, const char *key, const char *text, size_t len) {
  ScrStr *s = scr_str_new(text, len);
  scr_dyn_obj_set(obj, key, strlen(key), scr_dyn_new_str(s));
  scr_str_release(s);
}

static const char *const scr_wasm_kind_names[] = {"function", "table", "memory", "global"};

ScrDyn *scr_wasm_module_imports(ScrDyn *module) {
  const ScrWasmModuleDesc *desc = scr_wasm_module_arg(module, "WebAssembly.Module.imports()");
  if (!desc) return NULL;
  ScrDyn *out = scr_dyn_new_arr();
  for (uint64_t i = 0; i < desc->import_count; i++) {
    const ScrWasmImportDesc *im = &desc->imports[i];
    ScrDyn *row = scr_dyn_new_obj();
    scr_wasm_set_text(row, "module", im->module, (size_t)im->module_len);
    scr_wasm_set_text(row, "name", im->name, (size_t)im->name_len);
    scr_wasm_set_text(row, "kind", scr_wasm_kind_names[im->kind], strlen(scr_wasm_kind_names[im->kind]));
    scr_dyn_arr_push(out, row);
  }
  return out;
}

ScrDyn *scr_wasm_module_exports(ScrDyn *module) {
  const ScrWasmModuleDesc *desc = scr_wasm_module_arg(module, "WebAssembly.Module.exports()");
  if (!desc) return NULL;
  ScrDyn *out = scr_dyn_new_arr();
  for (uint64_t i = 0; i < desc->export_count; i++) {
    const ScrWasmExportDesc *ex = &desc->exports[i];
    ScrDyn *row = scr_dyn_new_obj();
    scr_wasm_set_text(row, "name", ex->name, (size_t)ex->name_len);
    scr_wasm_set_text(row, "kind", scr_wasm_kind_names[ex->kind], strlen(scr_wasm_kind_names[ex->kind]));
    scr_dyn_arr_push(out, row);
  }
  return out;
}

/* A fresh ArrayBuffer per matching custom section, in module order. */
ScrDyn *scr_wasm_module_custom_sections(ScrDyn *module, ScrDyn *name) {
  const ScrWasmModuleDesc *desc = scr_wasm_module_arg(module, "WebAssembly.Module.customSections()");
  if (!desc) return NULL;
  if (scr_wasm_absent(name)) {
    scr_wasm_type_error("WebAssembly.Module.customSections(): Argument 1 is required");
    return NULL;
  }
  ScrStr *wanted = scr_dyn_string_coerce_js(name);
  if (!wanted) return NULL;
  ScrDyn *out = scr_dyn_new_arr();
  for (uint64_t i = 0; i < desc->custom_count; i++) {
    const ScrWasmCustomDesc *c = &desc->customs[i];
    if (c->name_len != wanted->len || memcmp(c->name, wanted->data, wanted->len) != 0) continue;
    ScrBytes *bytes = scr_bytes_from_data(c->data, (size_t)c->len);
    scr_dyn_arr_push(out, scr_array_buffer_from_bytes(bytes));
    scr_bytes_release(bytes);
  }
  scr_str_release(wanted);
  return out;
}

/* `v.valueOf()` on a WebAssembly-typed receiver: a Global's value; any
 * other value answers what the generic valueOf answers. */
ScrDyn *scr_wasm_value_of(ScrDyn *value) {
  ScrWasmObj *g = scr_wasm_unbox(value, SCR_WASM_K_GLOBAL);
  if (g) return scr_wasm_global_value(g->global, "WebAssembly.Global.valueOf(): ");
  ScrStr *what = scr_str_new("valueOf", 7);
  ScrDyn *out = scr_dyn_value_of(value, what);
  scr_str_release(what);
  return out;
}

/* ── promises ────────────────────────────────────────────────────────── */

/* A promise settled now: fulfilled with value, or rejected with the
 * pending exception. */
static ScrPromise *scr_wasm_settled(ScrDyn *value) {
  if (value) {
    ScrPromise *p = scr_promise_settled_ref(value, &scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
    return p;
  }
  ScrPromise *p = scr_promise_new();
  scr_promise_reject_pending(p);
  return p;
}

/* compile and instantiate over bytes settle on a later loop turn, after
 * the current microtasks, as V8's compile task does. */
enum { SCR_WASM_JOB_COMPILE, SCR_WASM_JOB_INSTANTIATE };

static void scr_wasm_job_fire(ScrClosure *clo) {
  ScrPromise *p = scr_box_get_ref(clo->caps[0]);
  ScrDyn *source = scr_box_get_ref(clo->caps[1]);
  ScrDyn *imports = scr_box_get_ref(clo->caps[2]);
  int job = (int)scr_box_get_f64(clo->caps[3]);
  const char *what = job == SCR_WASM_JOB_COMPILE ? "WebAssembly.compile()" : "WebAssembly.instantiate()";
  ScrDyn *module = scr_wasm_module_from(source, what, "a buffer source");
  ScrDyn *result = module && job == SCR_WASM_JOB_INSTANTIATE
                       ? scr_wasm_instantiate_record(module, imports, what)
                       : module;
  if (result) {
    scr_promise_resolve_dyn(p, result); /* moves result in */
  } else {
    scr_promise_reject_pending(p);
  }
  scr_dyn_release(source);
  scr_dyn_release(imports);
  scr_promise_release(p);
}

static ScrPromise *scr_wasm_defer(int job, ScrDyn *source, ScrDyn *imports) {
  ScrPromise *p = scr_promise_new();
  ScrClosure *clo = scr_closure_new((void *)scr_wasm_job_fire, 4);
  clo->caps[0] = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v, NULL);
  scr_box_set_ref(clo->caps[0], scr_promise_retain(p));
  clo->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(clo->caps[1], scr_dyn_retain(source ? source : scr_dyn_undefined()));
  clo->caps[2] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(clo->caps[2], scr_dyn_retain(imports ? imports : scr_dyn_undefined()));
  clo->caps[3] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(clo->caps[3], (double)job);
  scr_loop_defer(clo);
  return p;
}

static bool scr_wasm_is_buffer_source(const ScrDyn *v) {
  return v && (v->kind == SCR_DYN_BYTES || (v->kind == SCR_DYN_HANDLE && scr_array_buffer_is(v)));
}

ScrPromise *scr_wasm_compile(ScrDyn *bytes) {
  scr_wasm_install();
  if (!scr_wasm_is_buffer_source(bytes)) {
    scr_wasm_type_error("WebAssembly.compile(): Argument 0 must be a buffer source");
    return scr_wasm_settled(NULL);
  }
  return scr_wasm_defer(SCR_WASM_JOB_COMPILE, bytes, NULL);
}

ScrPromise *scr_wasm_instantiate(ScrDyn *source, ScrDyn *imports) {
  scr_wasm_install();
  ScrWasmObj *m = scr_wasm_unbox(source, SCR_WASM_K_MODULE);
  if (m) return scr_wasm_settled(scr_wasm_instance_from(m->desc, imports, "WebAssembly.instantiate()"));
  if (!scr_wasm_is_buffer_source(source)) {
    scr_wasm_type_error("WebAssembly.instantiate(): Argument 0 must be a buffer source or a WebAssembly.Module object");
    return scr_wasm_settled(NULL);
  }
  if (imports && imports->kind != SCR_DYN_UNDEF && !scr_wasm_is_object(imports)) {
    scr_wasm_type_error("WebAssembly.instantiate(): Argument 1 must be an object");
    return scr_wasm_settled(NULL);
  }
  return scr_wasm_defer(SCR_WASM_JOB_INSTANTIATE, source, imports);
}

/* ── instanceof and the error constructors ───────────────────────────── */

bool scr_wasm_is(const ScrDyn *value, double kind) {
  int k = (int)kind;
#ifdef SCR_WASM_JSPI
  if (k == SCR_WASM_K_SUSPENDING) return scr_wasm_is_suspending(value);
#endif
  if (k < SCR_WASM_K_ERROR_BASE || k == SCR_WASM_K_TAG || k == SCR_WASM_K_EXCEPTION)
    return scr_wasm_unbox(value, k) != NULL;
  ScrError *e = value ? scr_errdyn_err_of(value) : NULL;
  if (!e) return false;
  int brand = scr_wasm_error_brand(e);
  scr_error_release(e);
  return brand == k - SCR_WASM_K_ERROR_BASE;
}

ScrDyn *scr_wasm_error_new(double kind, ScrDyn *message, ScrDyn *options) {
  ScrStr *text = NULL;
  if (message && message->kind != SCR_DYN_UNDEF) {
    text = scr_dyn_string_coerce_js(message);
    if (!text) return NULL;
  }
  ScrError *e = scr_wasm_error_make((int)kind - SCR_WASM_K_ERROR_BASE, text);
  if (!text) e->message_present = false;
  scr_str_release(text);
  if (options && scr_wasm_is_object(options)) {
    ScrDyn *cause = scr_wasm_member(options, "cause", 5);
    if (cause) {
      scr_error_define_cause(e, cause);
      scr_dyn_release(cause);
    }
  }
  ScrDyn *d = scr_dyn_from_error(e);
  scr_error_release(e);
  return d;
}

/* ── the namespace and its functions as values ───────────────────────── */

enum {
  SCR_WASM_FN_COMPILE,
  SCR_WASM_FN_INSTANTIATE,
  SCR_WASM_FN_VALIDATE,
#ifdef SCR_WASM_JSPI
  SCR_WASM_FN_PROMISING,
  SCR_WASM_FN_SUSPENDING,
  SCR_WASM_FN_SUSPEND_ERROR,
#endif
  SCR_WASM_FN_KINDS
};
#ifdef SCR_WASM_JSPI
static const char *const scr_wasm_fn_names[] = {
    "compile", "instantiate", "validate", "promising", "Suspending", "SuspendError"};
#else
static const char *const scr_wasm_fn_names[] = {"compile", "instantiate", "validate"};
#endif

static ScrDyn *scr_wasm_fn_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  int kind = (int)scr_box_get_f64(clo->caps[0]);
  ScrDyn *a0 = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *a1 = argc > 1 ? args[1] : scr_dyn_undefined();
#ifdef SCR_WASM_JSPI
  if (kind == SCR_WASM_FN_PROMISING) return scr_wasm_promising(a0);
#endif
  if (kind == SCR_WASM_FN_VALIDATE) {
    bool ok = scr_wasm_validate(a0);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(ok);
  }
  ScrPromise *p = kind == SCR_WASM_FN_COMPILE ? scr_wasm_compile(a0) : scr_wasm_instantiate(a0, a1);
  ScrDyn *boxed = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return boxed;
}

/* WebAssembly.compile, instantiate, validate and (in the stack-switching
 * build) promising, Suspending and SuspendError as function values (+1),
 * one per thread and function, as in Node. */
static SCR_TL ScrDyn *scr_wasm_fns[SCR_WASM_FN_KINDS];
static SCR_TL ScrDyn *scr_wasm_ns;
#ifdef SCR_WASM_JSPI
static SCR_TL ScrDyn *scr_wasm_suspending_proto;
static SCR_TL ScrDyn *scr_wasm_suspend_error_proto;

static void scr_wasm_define_prop(ScrDyn *target, const char *name, ScrDyn *value, bool writable,
                                 bool enumerable, bool configurable) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, value);
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(writable));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(configurable));
  ScrStr *text = scr_str_new(name, strlen(name));
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  if (defined) scr_dyn_release(defined);
}

static ScrDyn *scr_wasm_suspending_prototype(void) {
  if (!scr_wasm_suspending_proto) {
    ScrDyn *ctor = scr_wasm_function((double)SCR_WASM_FN_SUSPENDING);
    scr_dyn_release(ctor);
  }
  return scr_wasm_suspending_proto ? scr_dyn_retain(scr_wasm_suspending_proto) : NULL;
}

static ScrDyn *scr_wasm_error_proto_for_name(const ScrStr *name) {
  if (name && name->len == 12 && memcmp(name->data, "SuspendError", 12) == 0) {
    if (!scr_wasm_suspend_error_proto) {
      ScrDyn *ctor = scr_wasm_function((double)SCR_WASM_FN_SUSPEND_ERROR);
      scr_dyn_release(ctor);
    }
    return scr_wasm_suspend_error_proto ? scr_dyn_retain(scr_wasm_suspend_error_proto) : NULL;
  }
  return NULL;
}

static ScrDyn *scr_wasm_suspending_ctor_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  ScrDyn *self = scr_dyn_this_get();
  bool constructing = false;
  if (self && self->kind == SCR_DYN_OBJ && scr_wasm_suspending_proto) {
    ScrDyn *proto = scr_dyn_get_prototype(self);
    constructing = proto && proto == scr_wasm_suspending_proto;
    if (proto) scr_dyn_release(proto);
    if (scr_exc_pending()) scr_exc_clear();
  }
  scr_dyn_release(self);
  if (!constructing) {
    scr_wasm_type_error(
        "WebAssembly.Suspending(): WebAssembly.Suspending must be invoked with 'new'");
    return NULL;
  }
  /* Built from the constructor value there is no call site to carry a
   * reader, so the wrapper takes the program's registered one
   * (scr_wasm_set_suspending_reader): a class instance its import returns
   * keeps `then` on the prototype, and without the reader the promise
   * adoption would resolve it as a plain value. */
  return scr_wasm_suspending_new(argc > 0 ? args[0] : scr_dyn_undefined(), NULL);
}

static ScrDyn *scr_wasm_suspend_error_ctor_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  ScrDyn *a0 = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *a1 = argc > 1 ? args[1] : scr_dyn_undefined();
  return scr_wasm_error_new((double)(SCR_WASM_K_ERROR_BASE + SCR_WASM_SUSPEND_ERROR), a0, a1);
}
#endif

ScrDyn *scr_wasm_function(double kind) {
  ScrDyn **fns = scr_wasm_fns;
  int k = (int)kind;
  if (!fns[k]) {
#ifdef SCR_WASM_JSPI
    if (k == SCR_WASM_FN_SUSPENDING) {
      ScrClosure *closure = scr_closure_new(NULL, 0);
      closure->function_kind = SCR_CLOSURE_KIND_OWN_PROTOTYPE;
      ScrDyn *ctor =
          scr_dyn_new_func(closure, scr_wasm_suspending_ctor_call, 1, "native:constructor",
                           "Suspending");
      ScrDyn *proto = scr_dyn_new_obj();
      fns[k] = ctor;
      scr_wasm_suspending_proto = proto;
      scr_wasm_define_prop(proto, "constructor", scr_dyn_retain(ctor), true, false, true);
      scr_wasm_define_prop(ctor, "prototype", scr_dyn_retain(proto), false, false, false);
    } else if (k == SCR_WASM_FN_SUSPEND_ERROR) {
      ScrClosure *closure = scr_closure_new(NULL, 0);
      closure->function_kind = SCR_CLOSURE_KIND_OWN_PROTOTYPE;
      ScrDyn *ctor =
          scr_dyn_new_func(closure, scr_wasm_suspend_error_ctor_call, 1, "native:constructor",
                           "SuspendError");
      ScrDyn *proto = scr_dyn_new_obj();
      ScrError *base_err = scr_error_new(SCR_ERR_ERROR, NULL);
      ScrDyn *base_dyn = scr_dyn_from_error(base_err);
      scr_error_release(base_err);
      ScrDyn *err_proto = scr_dyn_get_prototype(base_dyn);
      scr_dyn_release(base_dyn);
      if (err_proto) {
        scr_dyn_release(scr_dyn_set_prototype(proto, err_proto));
        scr_dyn_release(err_proto);
      }
      ScrStr *nm = scr_str_new("SuspendError", 12);
      ScrStr *empty = scr_str_new("", 0);
      scr_wasm_define_prop(proto, "name", scr_dyn_new_str(nm), true, false, true);
      scr_wasm_define_prop(proto, "message", scr_dyn_new_str(empty), true, false, true);
      scr_str_release(nm);
      scr_str_release(empty);
      fns[k] = ctor;
      scr_wasm_suspend_error_proto = proto;
      scr_wasm_define_prop(proto, "constructor", scr_dyn_retain(ctor), true, false, true);
      scr_wasm_define_prop(ctor, "prototype", scr_dyn_retain(proto), false, false, false);
      scr_error_custom_prototype_hook = scr_wasm_error_proto_for_name;
    } else
#endif
    {
      ScrClosure *closure = scr_closure_new(NULL, 1);
      closure->caps[0] = scr_box_new(SCR_BOX_F64);
      scr_box_set_f64(closure->caps[0], (double)k);
      fns[k] = scr_dyn_new_func(closure, scr_wasm_fn_call, 1, "", scr_wasm_fn_names[k]);
    }
  }
  return scr_dyn_retain(fns[k]);
}

/* globalThis.WebAssembly as a value (+1): an object with the namespace's
 * functions. The classes are not values yet: their constructors and
 * instanceof lower at their use sites. */
ScrDyn *scr_wasm_namespace(void) {
  if (!scr_wasm_ns) {
    scr_wasm_ns = scr_dyn_new_obj();
    for (int k = 0; k < SCR_WASM_FN_KINDS; k++)
      scr_dyn_obj_set(scr_wasm_ns, scr_wasm_fn_names[k], strlen(scr_wasm_fn_names[k]), scr_wasm_function(k));
  }
  return scr_dyn_retain(scr_wasm_ns);
}

/* The global object seen through a cast to a type with a `WebAssembly`
 * member (`globalThis as unknown as { WebAssembly: ... }`): an object
 * whose WebAssembly member is the namespace (+1). */
ScrDyn *scr_wasm_global_view(void) {
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "WebAssembly", 11, scr_wasm_namespace());
  return view;
}

#ifdef SCR_RC_AUDIT
static void scr_wasm_teardown(void) {
  for (size_t i = 0; i < scr_wasm_host_count; i++) {
    ScrWasmInst *host = scr_wasm_hosts[i];
    const ScrWasmModuleDesc *desc = host->desc;
    scr_dyn_release(host->exports);
    scr_dyn_release(host->memory_obj);
    for (uint64_t t = 0; t < desc->table_count; t++) scr_dyn_release(host->table_objs[t]);
    for (uint64_t g = 0; g < desc->global_count; g++) scr_dyn_release(host->global_objs[g]);
    free(host->table_objs);
    free(host->global_objs);
    for (uint64_t f = 0; f < desc->func_count; f++) {
      scr_dyn_release(host->export_fns[f]);
      scr_dyn_release(host->funcs[f]);
#ifdef SCR_WASM_JSPI
      if (host->func_suspending_readers) scr_dyn_release(host->func_suspending_readers[f]);
#endif
      free(host->export_names[f]);
    }
    scr_wasm_memory_release(host->memory);
    for (uint64_t t = 0; t < desc->table_count; t++) scr_wasm_table_release(host->tables[t]);
    for (uint64_t g = 0; g < desc->global_count; g++) scr_wasm_global_release(host->globals[g]);
    free(host->funcs);
#ifdef SCR_WASM_JSPI
    free(host->func_suspending);
    free(host->func_suspending_readers);
#endif
    free(host->funcrefs);
    free(host->export_fns);
    free(host->export_names);
    free(host->tables);
    free(host->globals);
    free(host->data_dropped);
    free(host->elem_dropped);
    free(host->inst);
    free(host);
  }
  free(scr_wasm_hosts);
  scr_wasm_hosts = NULL;
  scr_wasm_host_count = scr_wasm_host_cap = 0;
#ifdef SCR_WASM_JSPI
  scr_error_custom_prototype_hook = NULL;
  if (scr_wasm_suspending_proto) {
    ScrStr *key = scr_str_new("constructor", 11);
    scr_dyn_key_set(scr_wasm_suspending_proto, key, scr_dyn_undefined());
    scr_str_release(key);
    if (scr_exc_pending()) scr_exc_clear();
  }
  if (scr_wasm_suspend_error_proto) {
    ScrStr *key = scr_str_new("constructor", 11);
    scr_dyn_key_set(scr_wasm_suspend_error_proto, key, scr_dyn_undefined());
    scr_str_release(key);
    if (scr_exc_pending()) scr_exc_clear();
  }
  scr_dyn_release(scr_wasm_suspending_proto);
  scr_wasm_suspending_proto = NULL;
  scr_dyn_release(scr_wasm_suspend_error_proto);
  scr_wasm_suspend_error_proto = NULL;
#endif
  for (int k = 0; k < SCR_WASM_FN_KINDS; k++) {
    scr_dyn_release(scr_wasm_fns[k]);
    scr_wasm_fns[k] = NULL;
  }
  scr_dyn_release(scr_wasm_ns);
  scr_wasm_ns = NULL;
}
#endif
