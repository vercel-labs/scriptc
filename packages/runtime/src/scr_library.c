/* Library mode support: the panic sink, the poisoned-library flag, the
 * outbound-result arena, the reset registry, and the sink-routing trap
 * funnel. Linked ONLY into library artifacts (every TU of a library archive
 * compiles with -DSCR_LIB); executable builds never contain this file —
 * their funnel expansion lives in scr_console.c and their session teardown
 * stays atexit-driven.
 *
 * The profile-NAMED symbols (init, sink registration, reset, collect) are
 * emitted in the program TU and delegate here, so this file stays
 * profile-agnostic and the program TU carries every profile-named symbol —
 * one place for the conformance symbol audit to look.
 *
 * Multi-instance processes (the profile's abi.localize_runtime): the
 * archive build demotes this file's externals — and every other runtime
 * internal — to LOCAL symbols, so each linked archive carries its own
 * private copy of all the state here: its own sink registration, poison
 * flag, arena, and entry-symbol slot. Sinks therefore register per
 * instance, and a trap poisons only the instance it fired in. Nothing in
 * this file is thread-aware; the embedder contract is one thread per
 * instance (an instance is never entered from two threads).
 *
 * Thread-instanced archives (the profile's abi.instance_per_thread) take
 * the same story one level down: SCR_TL moves this file's state — and
 * every other mutable static in the archive — into thread-local storage,
 * so ONE linked archive serves one independent instance per embedder
 * thread. A thread registers its own sink and calls the init entry before
 * serving; its trap poisons only its own instance while sibling threads'
 * instances keep answering. The one-thread-per-instance contract is
 * unchanged — the calling thread IS the instance selector.
 *
 * State after a sink call: none is legal. The trap fired mid-operation with
 * no unwinding — heap, arena, and collector state are unspecified; the library
 * is POISONED. Every runtime-touching entry prologue aborts on the flag
 * (deterministic, never heap corruption); recovery is process restart. */
#include "scr_runtime.h"

#ifdef SCR_LIB

#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>

/* ── sink registration + poison ───────────────────────────────────────── */

static SCR_TL ScrLibSinkFn scr_library_sink = NULL;
static SCR_TL void *scr_library_sink_ctx = NULL;
static SCR_TL bool scr_library_poisoned = false;

#ifdef __wasi__
/* Reactor hosts receive the same structured panic bytes as native sinks.
 * A host exception may unwind out of Wasm; poison is set before delivery. */
__attribute__((import_module("scriptc"), import_name("panic")))
extern void scr_wasm_panic(const uint8_t *message, size_t length);
#endif

#ifdef SCR_HOST_LOOP
bool scr_library_poisoned_check(void) { return scr_library_poisoned; }
#endif

void scr_library_set_sink(ScrLibSinkFn fn, void *ctx) {
  /* Latest registration wins; re-registration is permitted before a trap.
   * Deliberately NOT poison-guarded: a pure store, touching no runtime
   * state — but a poisoned library's entries abort regardless of the sink. */
  scr_library_sink = fn;
  scr_library_sink_ctx = ctx;
}

/* ── host-callback channels (scr_runtime.h's contract) ────────────────────
 * Fixed slot storage, one pair per profile-declared channel (declaration
 * order = slot index, assigned by the generated registration symbol's
 * dispatch). SCR_TL gives thread-instanced archives per-instance
 * registration; localization gives multi-instance processes per-archive
 * slots — exactly the sink's story. The generated program TU is the only
 * caller, with slot indices proven in range at compile time (the profile
 * caps channels at SCR_LIB_MAX_CALLBACKS). */

/* The one object a host-call site addresses (scr_core.h's ScrLibHostState):
 * the generated module declares @scr_library_host_state with the same
 * layout and GEPs a channel's fn, its ctx, and the depth counter at
 * compile-time constants, so the hot call path pays one TLS base access
 * instead of an accessor call per field. A typed host callback runs
 * synchronously inside one ABI entry; like the sink, poison, arena, and
 * current-entry symbol, this state belongs to the localized /
 * thread-instanced library copy rather than the process.
 *
 * The initializer is load-bearing: without it this is a tentative
 * definition, which a -fcommon build emits as a COMMON symbol. A COMMON
 * is not a section definition, so localization leaves it global and two
 * archives linked into one process would share one instance. The
 * explicit zero fill makes it a real definition that is demoted with the
 * rest of this archive's runtime. */
SCR_TL ScrLibHostState scr_library_host_state = {0};
_Static_assert(offsetof(ScrLibHostState, ctxs) ==
                   SCR_LIB_MAX_CALLBACKS * sizeof(ScrLibCbFn),
               "ScrLibHostState.ctxs offset is the generated type's ctx array field");
_Static_assert(offsetof(ScrLibHostState, cb_depth) ==
                   SCR_LIB_MAX_CALLBACKS * (sizeof(ScrLibCbFn) + sizeof(void *)),
               "ScrLibHostState.cb_depth offset is the generated type's third field");

void scr_library_cb_set(size_t slot, ScrLibCbFn fn, void *ctx) {
  /* A pure store, the sink registration's rule: latest wins, NULL clears,
   * not poison-guarded, persists across init/reset. */
  scr_library_host_state.fns[slot] = fn;
  scr_library_host_state.ctxs[slot] = ctx;
}

ScrLibCbFn scr_library_cb_require(size_t slot, const char *trap_msg) {
  /* trap_msg is the call site's constant ("scriptc: library callback
   * '<name>' invoked before registration\n") — a DETECTED trap the funnel
   * classifies SC4025 and assembles with the entry the host called. */
  if (scr_library_host_state.fns[slot] == NULL) scr_trap(trap_msg);
  return scr_library_host_state.fns[slot];
}

void *scr_library_cb_ctx(size_t slot) { return scr_library_host_state.ctxs[slot]; }

void scr_library_callback_begin(void) { scr_library_host_state.cb_depth++; }

void scr_library_callback_end(void) {
  /* Generated calls pair this only with a normally returned host callback.
   * A callback that illegally unwinds leaves the depth set, so a later ABI
   * entry fails deterministically instead of reusing the instance. */
  if (scr_library_host_state.cb_depth != 0) scr_library_host_state.cb_depth--;
}

#ifdef SCR_RC_AUDIT
/* ── the abandoned heap, audit lane ─────────────────────────────────────────
 * A trap fires mid-operation, so the sink receives its message with the
 * entry's frames still holding the values the trapped call had live. A
 * conforming sink longjmps to a host frame BELOW the entry: those frames
 * never unwind, and every block they owned is abandoned. That heap is not a
 * defect to report — the instance is POISONED and recovery is a process
 * restart — but a LeakSanitizer host would report it as a leak when the
 * process exits, so the trap path names the blocks with
 * __lsan_ignore_object (scr_lsan_immortal: an ignored chunk is a leak-scan
 * root, so everything an abandoned block reaches is covered too).
 *
 * Naming them needs the blocks, and only the allocation funnel can keep
 * them: scr_rc.h routes every audit-lane allocation and free through the
 * registry below (SCR_SMALL_ALLOC is 0 there, so nothing bypasses it) while
 * library code links. The table is an ordinary heap block reached only
 * through this unit's status words, and a refused table allocation only
 * stops the tracking, never a free. Nothing here is linked outside library
 * audit builds. */
static SCR_TL void **scr_library_heap_slots;
static SCR_TL size_t scr_library_heap_cap;  /* 0, or a power of two */
static SCR_TL size_t scr_library_heap_live;

/* Slots hold the block address XOR this key. LeakSanitizer's reachability
 * pass follows pointers found in live chunks, so a literal list of every
 * live block would mark each of them reachable and hide real leaks; the
 * table is bookkeeping, not a set of references, and the trap path decodes
 * it before it names blocks. */
#define SCR_LIBRARY_HEAP_KEY ((uintptr_t)0x9e3779b97f4a7c15u)

static void *scr_library_heap_encode(void *p) { return (void *)((uintptr_t)p ^ SCR_LIBRARY_HEAP_KEY); }
static void *scr_library_heap_decode(const void *key) {
  return (void *)((uintptr_t)key ^ SCR_LIBRARY_HEAP_KEY);
}

static size_t scr_library_heap_slot(const void *key, size_t mask) {
  uintptr_t h = (uintptr_t)key >> 3;
  h ^= h >> 17;
  h *= (uintptr_t)0x9e3779b1u;
  h ^= h >> 13;
  return (size_t)h & mask;
}

/* Places a key the table does not hold yet. */
static bool scr_library_heap_place(void *key) {
  size_t mask = scr_library_heap_cap - 1;
  size_t i = scr_library_heap_slot(key, mask);
  for (;;) {
    if (scr_library_heap_slots[i] == NULL) {
      scr_library_heap_slots[i] = key;
      return true;
    }
    if (scr_library_heap_slots[i] == key) return false;
    i = (i + 1) & mask;
  }
}

/* Moves every held key into a table of `cap` slots. A refused allocation
 * leaves the registry untouched: its blocks still free normally. */
static void scr_library_heap_rehash(size_t cap) {
  void **slots = malloc(cap * sizeof *slots);
  if (slots == NULL) return;
  memset(slots, 0, cap * sizeof *slots);
  void **old = scr_library_heap_slots;
  size_t old_cap = scr_library_heap_cap;
  scr_library_heap_slots = slots;
  scr_library_heap_cap = cap;
  scr_library_heap_live = 0;
  for (size_t i = 0; i < old_cap; i++) {
    if (old[i] != NULL && scr_library_heap_place(old[i])) scr_library_heap_live++;
  }
  free(old);
}

/* The index of a key, or SIZE_MAX. */
static size_t scr_library_heap_find(const void *key) {
  size_t mask = scr_library_heap_cap - 1;
  for (size_t i = scr_library_heap_slot(key, mask);;) {
    if (scr_library_heap_slots[i] == NULL) return SIZE_MAX;
    if (scr_library_heap_slots[i] == key) return i;
    i = (i + 1) & mask;
  }
}

/* Empties a slot by moving the rest of its probe chain back, so no
 * tombstone can accumulate. `i` is in range and holds a key. */
static void scr_library_heap_remove(size_t i) {
  size_t mask = scr_library_heap_cap - 1;
  size_t hole = i;
  for (size_t j = (i + 1) & mask; scr_library_heap_slots[j] != NULL; j = (j + 1) & mask) {
    size_t ideal = scr_library_heap_slot(scr_library_heap_slots[j], mask);
    /* The chain entry at j is reachable through the hole only while the
     * hole lies on its probe path (which wraps at the table's end). */
    bool through_hole = hole <= j ? ideal <= hole || ideal > j : ideal <= hole && ideal > j;
    if (through_hole) {
      scr_library_heap_slots[hole] = scr_library_heap_slots[j];
      hole = j;
    }
  }
  scr_library_heap_slots[hole] = NULL;
}

void scr_library_heap_note_alloc(void *p) {
  if (p == NULL) return;
  if (scr_library_heap_cap == 0 || (scr_library_heap_live + 1) * 4 > scr_library_heap_cap * 3) {
    /* Widen while the live blocks crowd the table; a table at 0 exists to
     * be sized here. A refused rehash leaves the block untracked. */
    size_t cap = scr_library_heap_cap != 0 ? scr_library_heap_cap : 64;
    scr_library_heap_rehash((scr_library_heap_live + 1) * 2 > cap ? cap * 2 : cap);
    if ((scr_library_heap_live + 1) * 4 > scr_library_heap_cap * 3) return;
  }
  if (scr_library_heap_place(scr_library_heap_encode(p))) scr_library_heap_live++;
}

/* Frees the table itself. Empty, it is bookkeeping with nothing left to
 * name — and in a thread-instanced instance the thread is its only owner,
 * so a table left behind is an unreachable chunk that LeakSanitizer
 * reports once that thread is gone. */
static void scr_library_heap_release(void) {
  free(scr_library_heap_slots);
  scr_library_heap_slots = NULL;
  scr_library_heap_cap = 0;
  scr_library_heap_live = 0;
}

void scr_library_heap_note_free(void *p) {
  if (p == NULL || scr_library_heap_cap == 0) return;
  size_t i = scr_library_heap_find(scr_library_heap_encode(p));
  if (i == SIZE_MAX) return; /* untracked: an interior or foreign pointer */
  scr_library_heap_remove(i);
  if (--scr_library_heap_live == 0) scr_library_heap_release();
}

/* The trap fired: the entry will never run its epilogue, so every block
 * still held is unreachable by definition. Name each a deliberate root
 * before the message goes out, then hand the empty table back. */
static void scr_library_heap_abandon(void) {
  for (size_t i = 0; i < scr_library_heap_cap; i++) {
    if (scr_library_heap_slots[i] != NULL) {
      scr_lsan_immortal(scr_library_heap_decode(scr_library_heap_slots[i]));
    }
  }
  scr_library_heap_release();
}
#endif /* SCR_RC_AUDIT */

/* ── the trap funnel, library expansion ───────────────────────────────────
 * Poison first (the sink may longjmp to a host frame below the entry — the
 * conforming survival pattern), then deliver exactly once, then abort:
 * before registration, or if the sink returns (the ruled host-contract
 * violation). The address is the funnel frame's return address — the trap
 * site — 0 where the toolchain cannot supply one.
 *
 * Delivery shape (the ratified structured trap-teaching encoding): a
 * message that already begins with the 0x01 marker — a facade-authored
 * structured throw riding the verbatim rule, or the wrapper's compile-
 * time-assembled SC4012 contract trap — is delivered unchanged. Every
 * OTHER message is a trap the runtime DETECTED, and the funnel assembles
 * it here into 0x01 text 0x1F code 0x1F symbol [0x1F remediation]: the
 * baseline human line becomes field 0 unchanged (so plain-text hosts read
 * exactly what they always read), the code classifies the trap kind, the
 * symbol is the entry the trapping call came through (recorded by the
 * entry prologue below), and the remediation is the profile's for that
 * code when the program TU's overlay table declares one. */

#if !defined(__wasi__) && (defined(__GNUC__) || defined(__clang__))
#define SCR_TRAP_ADDR() ((uint64_t)(uintptr_t)__builtin_return_address(0))
#else
#define SCR_TRAP_ADDR() ((uint64_t)0)
#endif

/* The current-entry slot: every generated entry's prologue records its
 * external symbol before dispatching into core code. A single static slot
 * is sound — exactly one core is live per copy of this state (the sole
 * core in a classic process; each archive's own instance under
 * abi.localize_runtime, where this slot is a per-instance local), re-entry
 * from a host callback is rejected before core work begins, and a trap can
 * only fire while an entry is on the stack.
 * NULL (never entered) renders as the empty symbol field. */
static SCR_TL const char *scr_library_entry_symbol = NULL;

#ifdef SCR_HOST_LOOP
void scr_library_set_entry_symbol(const char *symbol) { scr_library_entry_symbol = symbol; }
#endif

/* Detected-trap classification: the runtime's trap sites self-classify
 * through their message conventions (the exact bytes the executable lane
 * prints), so the kind → code mapping keys on those prefixes. The codes are
 * the compiler registry's runtime family (diagnostics/diagnostic.ts —
 * documented beside SC4012); SC4019 is the family's residual for detected
 * traps outside the named kinds (environment failures, unsupported
 * operations, the RC audit). */
static const struct {
  const char *prefix;
  const char *code;
} scr_library_trap_kinds[] = {
  {"Uncaught ", "SC4013"},                  /* escaped exception at an entry */
  {"scriptc: RangeError: ", "SC4014"},      /* range trap */
  {"scriptc: TypeError: ", "SC4015"},       /* type trap */
  {"scriptc: SyntaxError: ", "SC4016"},     /* syntax trap (regex compile) */
  {"scriptc: out of memory", "SC4017"},     /* allocation failure */
  {"scriptc: internal error: ", "SC4018"},  /* internal invariant failure */
  {"scriptc: library callback ", "SC4025"}, /* unregistered host callback */
  {"scriptc: library entry ", "SC4026"},    /* host callback re-entry */
};

static const char *scr_library_trap_code(const char *msg, size_t len) {
  for (size_t i = 0; i < sizeof scr_library_trap_kinds / sizeof scr_library_trap_kinds[0]; i++) {
    size_t plen = strlen(scr_library_trap_kinds[i].prefix);
    if (len >= plen && memcmp(msg, scr_library_trap_kinds[i].prefix, plen) == 0) {
      return scr_library_trap_kinds[i].code;
    }
  }
  return "SC4019"; /* other detected trap */
}

#ifdef SCR_HOST_LOOP
void scr_host_loop_ops_shutdown_owner(void);
#endif

static _Noreturn void scr_library_trap_deliver(const char *msg, size_t len, uint64_t addr) {
  scr_library_poisoned = true;
#ifdef SCR_HOST_LOOP
  /* A poisoned instance keeps no reserved host-operation capacity: the
   * host may abandon it without a loop_shutdown, and a few failures must
   * not exhaust the process-wide registry for healthy instances. The
   * teardown call is idempotent, so a later shutdown finds nothing left. */
  scr_host_loop_ops_shutdown_owner();
#endif
#ifdef SCR_RC_AUDIT
  /* Before delivery: the sink may longjmp out of the entry, leaving the
   * heap it held live abandoned for good. Register those blocks as
   * deliberate so a LeakSanitizer host reports only real leaks. */
  scr_library_heap_abandon();
#endif
  if (!(len > 0 && (uint8_t)msg[0] == 0x01)) {
    /* A detected trap: assemble the structured message. Static buffer —
     * no malloc on the failure path; text truncates before structure ever
     * would (codes and symbols are short; an oversized remediation drops
     * whole, never split). */
    static SCR_TL char buf[2048];
    const char *code = scr_library_trap_code(msg, len);
    const char *text = msg;
    size_t text_len = len;
    const char *rem = NULL;
    for (size_t i = 0; i < scr_library_trap_overlays_len; i++) {
      const char *const *t = &scr_library_trap_overlays[3 * i];
      if (strcmp(t[0], code) == 0) {
        if (t[1] != NULL) {
          text = t[1];
          text_len = strlen(t[1]);
        }
        rem = t[2];
        break;
      }
    }
    const char *sym = scr_library_entry_symbol != NULL ? scr_library_entry_symbol : "";
    size_t tail = 2 + strlen(code) + strlen(sym);
    if (rem != NULL) {
      if (tail + 1 + strlen(rem) > sizeof buf - 1) rem = NULL; /* drop whole, keep structure */
      else tail += 1 + strlen(rem);
    }
    size_t n = 0;
    buf[n++] = '\x01';
    size_t cap = sizeof buf - 1 - tail;
    if (text_len > cap) text_len = cap;
    for (size_t i = 0; i < text_len; i++) {
      /* The encoding reserves 0x01/0x1F; runtime messages never contain
       * them, but an escaped exception's rendered text embeds user bytes. */
      char c = text[i];
      buf[n++] = (c == '\x01' || c == '\x1f') ? ' ' : c;
    }
    buf[n++] = '\x1f';
    memcpy(buf + n, code, strlen(code));
    n += strlen(code);
    buf[n++] = '\x1f';
    memcpy(buf + n, sym, strlen(sym));
    n += strlen(sym);
    if (rem != NULL) {
      buf[n++] = '\x1f';
      memcpy(buf + n, rem, strlen(rem));
      n += strlen(rem);
    }
    msg = buf;
    len = n;
  }
#ifdef __wasi__
  scr_wasm_panic((const uint8_t *)msg, len);
#else
  if (scr_library_sink != NULL) {
    scr_library_sink(scr_library_sink_ctx, (const uint8_t *)msg, len, addr);
  }
#endif
  abort();
}

__attribute__((noinline)) _Noreturn void scr_trap(const char *msg) {
  scr_library_trap_deliver(msg, strlen(msg), SCR_TRAP_ADDR());
}

__attribute__((noinline)) _Noreturn void scr_trap_len(const char *msg, size_t len) {
  /* The length-delimited funnel entry: structured trap-teaching messages
   * and verbatim 0x01-led thrown messages are byte-counted, never
   * NUL-scanned (a thrown JS string may embed NUL). Same poison-deliver-
   * abort discipline as scr_trap. */
  scr_library_trap_deliver(msg, len, SCR_TRAP_ADDR());
}

__attribute__((noinline)) _Noreturn void scr_trap_fmt(const char *fmt, ...) {
  static SCR_TL char buf[512]; /* no malloc on the invariant-failure path */
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  size_t len = n < 0 ? 0 : (size_t)n >= sizeof buf ? sizeof buf - 1 : (size_t)n;
  scr_library_trap_deliver(buf, len, SCR_TRAP_ADDR());
}

/* ── entry prologues ──────────────────────────────────────────────────── */

static _Noreturn void scr_library_callback_reentry(const char *entry_symbol) {
  /* Attribute the detected trap to the attempted INNER ABI symbol. Clear
   * depth before delivery: a conforming sink may longjmp to a host recovery
   * frame, and its poisoned instance must not retain stale callback-active
   * state that would change the established pure-registration behavior. */
  scr_library_entry_symbol = entry_symbol;
  scr_library_host_state.cb_depth = 0;
  scr_trap_fmt("scriptc: library entry '%s' invoked from a host callback\n", entry_symbol);
}

#if defined(__wasi__)
/* A Wasm host settles a host operation from inside its import callback
 * and needs the allocator exports to pass bytes back. Those two ABI
 * entries touch only the memory allocator, never program state, so they
 * stay legal inside a callback; every ordinary export still traps. */
static bool scr_library_allocator_entry(const char *entry_symbol) {
  return entry_symbol != NULL &&
         (strcmp(entry_symbol, "scriptc_alloc") == 0 ||
          strcmp(entry_symbol, "scriptc_free") == 0);
}
#endif

void scr_library_callback_entry_guard(const char *entry_symbol) {
#if defined(__wasi__)
  if (scr_library_host_state.cb_depth != 0 && !scr_library_allocator_entry(entry_symbol))
    scr_library_callback_reentry(entry_symbol);
#else
  if (scr_library_host_state.cb_depth != 0) scr_library_callback_reentry(entry_symbol);
#endif
}

void scr_library_entry(bool reset_arena, const char *entry_symbol) {
  /* Record the entry symbol FIRST so even a poisoned-abort's core dump
  * names the entry; a trap anywhere below (the arena reset's OOM
  * included) then reports the right symbol. */
  scr_library_entry_symbol = entry_symbol;
  /* Re-entry must win over poison and reset: no inner ABI entry may mutate
   * globals, release arena data, collect, or replace state from a callback.
   * On WASI the allocator entries have no program state and are exempt. */
#if defined(__wasi__)
  if (scr_library_host_state.cb_depth != 0 && !scr_library_allocator_entry(entry_symbol))
    scr_library_callback_reentry(entry_symbol);
#else
  if (scr_library_host_state.cb_depth != 0) scr_library_callback_reentry(entry_symbol);
#endif
  /* A poisoned library's entries abort deterministically — never through the
   * sink again (it received its exactly-once message when the trap fired),
   * never into a heap whose invariants already failed. */
  if (scr_library_poisoned) abort();
  if (reset_arena) scr_library_arena_reset();
}

/* ── the outbound-result arena ────────────────────────────────────────────
 * Buffer-class results (string/bytes) MOVE in here; the host reads through
 * borrowed pointers until the arena resets (per-entry under the auto
 * posture, host-cycled when the profile declares a reset symbol; init and
 * collect always reset). */

typedef struct {
  void *v;
  bool is_str; /* ScrStr vs ScrBytes — picks the release */
} ScrCoreArenaEnt;

static SCR_TL ScrCoreArenaEnt *scr_library_arena = NULL;
static SCR_TL size_t scr_library_arena_n = 0, scr_library_arena_cap = 0;

static void scr_library_arena_keep(void *v, bool is_str) {
  if (scr_library_arena_n == scr_library_arena_cap) {
    scr_library_arena_cap = scr_library_arena_cap ? scr_library_arena_cap * 2 : 16;
    scr_library_arena = realloc(scr_library_arena, scr_library_arena_cap * sizeof *scr_library_arena);
    if (!scr_library_arena) scr_trap("scriptc: out of memory\n");
  }
  scr_library_arena[scr_library_arena_n].v = v;
  scr_library_arena[scr_library_arena_n].is_str = is_str;
  scr_library_arena_n++;
}

void scr_library_arena_reset(void) {
  for (size_t i = 0; i < scr_library_arena_n; i++) {
    if (scr_library_arena[i].is_str) scr_str_release((ScrStr *)scr_library_arena[i].v);
    else scr_bytes_release((ScrBytes *)scr_library_arena[i].v);
  }
  scr_library_arena_n = 0;
}

void scr_library_collect(void) {
  scr_library_arena_reset();
  scr_collect_cycles();
}

/* ── marshalling helpers (both emissions call exactly these) ──────────── */

ScrStr *scr_library_str_in(const uint8_t *p, size_t len) {
  /* ptr may be NULL when len is 0 (the contract's empty-buffer form). */
  return scr_str_new(len == 0 ? "" : (const char *)p, len);
}

ScrBytes *scr_library_bytes_in(const uint8_t *p, size_t len, const char *trap_msg) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  if (b == NULL) {
    /* scr_bytes_new throws only for lengths past 2^53-1 — an impossible
     * host buffer; funnel the contract violation instead of a NULL deref.
     * The message is the wrapper's compiler-assembled structured
     * trap-teaching form (code SC4012, the trapping export's symbol, the
     * profile's teaching and remediation) — opaque bytes here. */
    scr_exc_clear();
    scr_trap(trap_msg);
  }
  if (len > 0 && p != NULL) memcpy(b->data, p, len);
  return b;
}

double scr_library_i64_in(int64_t v, const char *trap_msg) {
  /* The inbound declared-integer edge (ask 4): only |v| <= 2^53-1 rides
   * f64 exactly; past it, (double)v rounds without an error — a coercion the
   * author never wrote, so the wrapper funnels the host-contract
   * violation instead (same story as an impossible bytes length; the
   * message is the compiler-assembled structured trap-teaching form). */
  if (v > 9007199254740991LL || v < -9007199254740991LL) scr_trap(trap_msg);
  return (double)v;
}

double scr_library_u64_in(uint64_t v, const char *trap_msg) {
  if (v > 9007199254740991ULL) scr_trap(trap_msg);
  return (double)v;
}

void scr_library_str_out(ScrStr *s, const uint8_t **out, size_t *out_len) {
  scr_library_arena_keep(s, true);
  *out = (const uint8_t *)s->data; /* NUL-terminated after len (ScrStr layout) */
  *out_len = s->len;
}

void scr_library_bytes_out(ScrBytes *b, const uint8_t **out, size_t *out_len) {
  scr_library_arena_keep(b, false);
  *out = b->data; /* elem is always u8 at the boundary (v1 bytes class) */
  *out_len = b->len;
}

#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
/* The host-loop export epilogue copies a returned bytes value before the
 * return checkpoint runs. The checkpoint's microtasks can transfer or
 * resize the returned view's ArrayBuffer, moving the storage out from
 * under the pointer the host is about to receive; this snapshot owns
 * plain storage the object-model registry cannot move. A view already
 * detached when it reaches the boundary is a host-contract fault. */
ScrBytes *scr_library_bytes_snapshot(ScrBytes *b) {
  if (!scr_bytes_view_usable(b))
    scr_trap("scriptc: library export returned a detached bytes view\n");
  return scr_bytes_copy(b);
}
#endif

ScrStr *scr_library_cstr_in(const char *p, const char *trap_msg) {
  if (p == NULL) scr_trap(trap_msg);
  return scr_str_from_utf8_lossy((const uint8_t *)p, strlen(p));
}

/* A C string ends at its first NUL: text holding U+0000 cannot cross. */
static void scr_library_cstr_check(const ScrStr *s) {
  if (memchr(s->data, 0, s->len) != NULL) {
    scr_trap("scriptc: TypeError: a cstring value contains U+0000, which a C string cannot "
             "hold\n");
  }
}

const char *scr_library_cstr_out(ScrStr *s) {
  scr_library_arena_keep(s, true);
  scr_library_cstr_check(s);
  return s->data; /* NUL-terminated after len (ScrStr layout) */
}

const char *scr_library_cstr_arg(const ScrStr *s) {
  scr_library_cstr_check(s);
  return s->data;
}

/* ── the reset registry + session reset ─────────────────────────────────
 * Where an executable's always-linked units atexit() their lazy teardowns,
 * library builds register here (scr_atexit in scr_runtime.h): registered
 * once, drained on EVERY reset — re-registration guards in the units stay
 * satisfied because the entry persists. */

#define SCR_LIB_MAX_RESETS 32
static SCR_TL void (*scr_library_resets[SCR_LIB_MAX_RESETS])(void);
static SCR_TL size_t scr_library_nresets = 0;

void scr_library_register_reset(void (*fn)(void)) {
  for (size_t i = 0; i < scr_library_nresets; i++) {
    if (scr_library_resets[i] == fn) return;
  }
  if (scr_library_nresets == SCR_LIB_MAX_RESETS) {
    scr_trap("scriptc: internal error: library reset registry overflow\n");
  }
  scr_library_resets[scr_library_nresets++] = fn;
}

#ifdef SCR_RC_AUDIT
extern long scr_str_live_count(void);     /* scr_string.c */
extern long scr_arr_live_count(void);     /* scr_array.c */
extern long scr_map_live_count(void);     /* scr_map.c */
extern long scr_box_live_count(void);     /* scr_closure.c */
extern long scr_closure_live_count(void); /* scr_closure.c */
extern long scr_obj_live_count(void);     /* scr_object.c */
extern long scr_union_live_count(void);   /* scr_union.c */
extern long scr_dyn_live_count(void);     /* scr_json.c */
extern long scr_bytes_live_count(void);   /* scr_bytes.c */

/* The per-session heap-emptiness assertion (the audit flavor's determinism
 * seam): after a full reset the live counters must all read zero, or the
 * previous session leaked. A failure is a TRAP through the sink — the
 * executable audit's _Exit(99) stays exe-lane-only. */
static void scr_library_audit_zero(void) {
  long strings = scr_str_live_count(), arrays = scr_arr_live_count(),
       maps = scr_map_live_count(), boxes = scr_box_live_count(),
       closures = scr_closure_live_count(), objects = scr_obj_live_count(),
       unions = scr_union_live_count(), dyns = scr_dyn_live_count(),
       bytes = scr_bytes_live_count();
  if (strings != 0 || arrays != 0 || maps != 0 || boxes != 0 || closures != 0 ||
      objects != 0 || unions != 0 || dyns != 0 || bytes != 0) {
    scr_trap_fmt(
        "scriptc LIBRARY RC AUDIT FAILED: %ld heap string(s), %ld array(s), "
        "%ld map(s), %ld box(es), %ld closure(s), %ld object(s), "
        "%ld union(s), %ld dyn value(s), %ld bytes value(s) live across re-init\n",
        strings, arrays, maps, boxes, closures, objects, unions, dyns, bytes);
  }
}
#endif /* SCR_RC_AUDIT */

extern void scr_lib_session_cleanup(void); /* scr_lib.c: the interned process values */

void scr_library_reset(void) {
  /* Called by the generated init entry AFTER the program TU released and
   * zeroed its globals (run-once guards included) — the same order the
   * executable exit path runs: library cleanup → cycle collection → RC
   * audit. Everything here is re-runnable; the first call is a cheap
   * no-op pass. */
  scr_exc_clear();
  scr_env_no_warnings_init();
  scr_library_arena_reset();
  for (size_t i = 0; i < scr_library_nresets; i++) scr_library_resets[i]();
  scr_lib_session_cleanup();
  scr_collect_cycles();
#ifdef SCR_RC_AUDIT
  scr_library_audit_zero();
#endif
}

#endif /* SCR_LIB */
