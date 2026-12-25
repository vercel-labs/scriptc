/* Async runtime: stackful fibers, promises, and a dependency-free event
 * loop (microtask queue + timer min-heap).
 *
 * Model (see docs/ir.md):
 * - An async function's body is ordinary compiled C, run on its own fiber
 *   (dedicated stack). Calling it runs the body EAGERLY until
 *   the first suspension (JS's synchronous-prefix rule), then control
 *   returns to the spawner with a +1 promise.
 * - `await` on a pending promise parks the fiber on the promise's waiter
 *   list and switches back to whoever resumed it. Fulfillment moves waiters
 *   to the microtask queue (microtasks run before timers, like Node).
 * - Each fiber carries its own exception cell (scr_exc_swap_cell) so a
 *   pending exception can't leak across concurrent execution contexts. A
 *   throw escaping an async body rejects its promise; awaiting a rejected
 *   promise re-throws into the awaiter.
 * - Loop exhaustion with still-suspended fibers exits normally (Node's
 *   behavior); those stacks are deliberately not unwound, and the RC audit
 *   downgrades to a note in that case.
 */
#define _XOPEN_SOURCE 700
/* Anonymous mappings alongside the XSI ucontext API on Darwin and glibc. */
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE 1
#endif
#include "scr_runtime.h"
#include "scr_dir_private.h"
#ifdef SCR_NODE_ISLANDS
#include "scr_node_bridge.h"
#include "scr_node_island.h"
#endif

#include <errno.h>
#include <fcntl.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef _WIN32
/* Windows arm: fibers come from the Win32 Fibers API (CreateFiberEx /
 * SwitchToFiber — the direct ucontext analog: cooperatively scheduled,
 * same thread, own stack); the idle sleep is nanosleep (mingw-w64 ships
 * it, over Sleep). poll(2) has no Windows arm — see the sleep seam in
 * scr_loop_run: the poller-backed units (net/dgram/watch) are not built
 * for win32 targets (native-toolchain.ts gates them), so their fds never appear; the
 * events unit DOES cross-compile (scr_events.c's win32 arm) and is
 * served by a capped nanosleep — dispatch at the next turn's top, the
 * cap bounding signal/stdin latency instead of a pollable wake fd. */
#include <windows.h>
#elif defined(__wasi__)
#include <poll.h>
#else
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>
#ifdef __APPLE__
#include <sys/event.h>
#endif
#endif

#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#define SCR_ASAN_FIBERS 1
void __sanitizer_start_switch_fiber(void **fake_stack_save, const void *bottom, size_t size);
void __sanitizer_finish_switch_fiber(void *fake_stack_save, const void **bottom_old, size_t *size_old);
/* LeakSanitizer scans thread stacks, not the mapped fiber stacks, so a
 * suspended fiber's locals would look unreferenced at exit. Each stack is
 * a root region while it exists. Weak: platforms whose ASan runtime has
 * no leak checker leave them NULL. */
void __lsan_register_root_region(const void *p, size_t size) __attribute__((weak));
void __lsan_unregister_root_region(const void *p, size_t size) __attribute__((weak));
/* The allocator's view of an address: where its allocation starts, and its
 * size. An abandoned fiber's leak-scan roots are named through these
 * (scr_lsan_keep_fiber_values). Weak like the leak-region hooks: a
 * sanitizer runtime without an allocator interface leaves them NULL. */
const void *__sanitizer_get_allocated_begin(const void *p) __attribute__((weak));
/* scr_json.c: the dynamic nodes this program allocated (SCR_LSAN_IMMORTAL). */
bool scr_lsan_dyns_has(const void *node);
size_t __sanitizer_get_allocated_size(const volatile void *p) __attribute__((weak));
/* Whether any byte of [beg, beg+size) is poisoned. A suspended frame's
 * redzones (and the padding between its locals) stay poisoned while the
 * fiber is parked, so the leak scan must not read them: an instrumented
 * read of a redzone aborts the process instead of scanning it. Weak like
 * the hooks above. */
void *__asan_region_is_poisoned(void *beg, size_t size) __attribute__((weak));
#endif
#endif


#if !defined(_WIN32) && !defined(__wasi__)
/* Keep stacks out of malloc's size classes. Reuse a bounded number of
 * finished stacks, which avoids both heap fragmentation and per-call mmap
 * overhead. A server's loop sleeps between nearly every pair of requests,
 * so unmapping the spares at each sleep would map, fault in and unmap a
 * stack for every request that awaits. Spares therefore outlive short
 * sleeps: at most once per SCR_FIBER_TRIM_MS, a sleep unmaps the spares
 * that no fiber took since the previous trim (the pool's low-water mark),
 * and a sleep longer than twice that unmaps every spare, so an idle
 * program gives the memory back as before. The sanitizer lane unmaps
 * every finished stack immediately. */
#ifndef SCR_ASAN_FIBERS
#define SCR_FIBER_SPARES 64
#define SCR_FIBER_TRIM_MS 1000.0
static SCR_TL void *scr_fiber_spares[SCR_FIBER_SPARES];
static SCR_TL size_t scr_fiber_nspares;
static SCR_TL bool scr_fiber_cleanup_registered;
/* The fewest spares the pool held since the last trim: the spares below
 * this index went unused for the whole window. */
static SCR_TL size_t scr_fiber_spares_low;
static SCR_TL double scr_fiber_trimmed_at;
#endif

/* See scr_async.h: the wasm trap guard's record of guarded mappings must
 * forget a mapping when it is unmapped, or a later mmap at the same address
 * would skip its guard page. */
void (*scr_wasm_stack_unmapped)(uintptr_t low) = NULL;

static void scr_fiber_stack_forget(void *stack) {
  if (scr_wasm_stack_unmapped != NULL) scr_wasm_stack_unmapped((uintptr_t)stack);
}

/* Every fiber stack mapping begins with one PROT_NONE page, and the stack
 * the fiber runs on starts above it. Compiled code compares the stack
 * pointer against scr_stack_guard before it reaches the mapping's low end;
 * the page is what stops a recursion that check does not cover (a C-level
 * nest, a frame larger than the reserve left above the guard) on the
 * fiber's own mapping instead of in the stack the pool handed out next.
 * The page belongs to the mapping, so a pooled stack keeps it. */
static size_t scr_fiber_guard_page(void) {
  static size_t page;
  if (page == 0) {
    long got = sysconf(_SC_PAGESIZE);
    page = got > 0 ? (size_t)got : 4096;
  }
  return page;
}

/** The mapping a fiber stack handed out by scr_fiber_stack_new starts at. */
static void *scr_fiber_mapping_base(void *stack) {
  return (char *)stack - scr_fiber_guard_page();
}

/* Unmap a fiber stack mapping, its guard page included. */
static void scr_fiber_mapping_unmap(void *stack, size_t size) {
  void *base = scr_fiber_mapping_base(stack);
  scr_fiber_stack_forget(base);
  (void)munmap(base, size + scr_fiber_guard_page());
}


static void scr_fiber_stacks_clear(void) {
#ifndef SCR_ASAN_FIBERS
  while (scr_fiber_nspares > 0) {
    void *stack = scr_fiber_spares[--scr_fiber_nspares];
    scr_fiber_mapping_unmap(stack, SCR_FIBER_STACK);
    scr_fiber_spares[scr_fiber_nspares] = NULL;
  }
  scr_fiber_spares_low = 0;
#endif
}

/* The loop is about to sleep for `wait` ms (see above). */
static void scr_fiber_stacks_trim(double now, double wait) {
#ifndef SCR_ASAN_FIBERS
  if (wait > 2 * SCR_FIBER_TRIM_MS) {
    scr_fiber_stacks_clear();
    scr_fiber_trimmed_at = now;
    return;
  }
  if (now - scr_fiber_trimmed_at < SCR_FIBER_TRIM_MS) return;
  size_t unused = scr_fiber_spares_low;
  for (size_t i = 0; i < unused; i++)
    scr_fiber_mapping_unmap(scr_fiber_spares[i], SCR_FIBER_STACK);
  scr_fiber_nspares -= unused;
  memmove(scr_fiber_spares, scr_fiber_spares + unused, scr_fiber_nspares * sizeof *scr_fiber_spares);
  memset(scr_fiber_spares + scr_fiber_nspares, 0, unused * sizeof *scr_fiber_spares);
  scr_fiber_spares_low = scr_fiber_nspares;
  scr_fiber_trimmed_at = now;
#else
  (void)now;
  (void)wait;
#endif
}

static void *scr_fiber_stack_new(size_t size) {
#ifndef SCR_ASAN_FIBERS
  /* Only an ordinary fiber's stack is pooled: module evaluation bodies'
   * larger stacks are rare and single-use, so they map and unmap directly. */
  if (size == SCR_FIBER_STACK && scr_fiber_nspares > 0) {
    void *stack = scr_fiber_spares[--scr_fiber_nspares];
    scr_fiber_spares[scr_fiber_nspares] = NULL;
    if (scr_fiber_nspares < scr_fiber_spares_low) scr_fiber_spares_low = scr_fiber_nspares;
    return stack;
  }
  if (!scr_fiber_cleanup_registered) {
    scr_fiber_cleanup_registered = true;
    scr_atexit(scr_fiber_stacks_clear);
  }
#endif
  size_t page = scr_fiber_guard_page();
  char *base = mmap(NULL, size + page, PROT_NONE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (base == MAP_FAILED) scr_trap("scriptc: out of memory\n");
  void *stack = base + page;
  if (mprotect(stack, size, PROT_READ | PROT_WRITE) != 0) {
    (void)munmap(base, size + page);
    scr_trap("scriptc: out of memory\n");
  }
#ifdef SCR_ASAN_FIBERS
  if (__lsan_register_root_region) __lsan_register_root_region(stack, size);
#endif
  return stack;
}

static void scr_fiber_stack_free(void *stack, size_t size) {
  if (!stack) return;
#ifndef SCR_ASAN_FIBERS
  if (size == SCR_FIBER_STACK && scr_fiber_nspares < SCR_FIBER_SPARES) {
    scr_fiber_spares[scr_fiber_nspares++] = stack;
    return;
  }
#endif
#ifdef SCR_ASAN_FIBERS
  if (__lsan_unregister_root_region) __lsan_unregister_root_region(stack, size);
#endif
  scr_fiber_mapping_unmap(stack, size);
}
#endif

/* ── promises ─────────────────────────────────────────────────────────── */

enum { SCR_PROM_PENDING = 0, SCR_PROM_FULFILLED = 1, SCR_PROM_REJECTED = 2 };

#define SCR_CB_SYNC SIZE_MAX
#ifdef SCR_NODE_ISLANDS
#define SCR_CB_ANY SIZE_MAX /* all_idx of an any-settlement callback */
#endif
#define SCR_CB_BATCH (SIZE_MAX - 1)

typedef struct ScrFiber ScrFiber;

#ifdef SCR_NODE_ISLANDS
enum { SCR_LAZY_MIRROR = 1, SCR_LAZY_VIEW = 2 };
#endif

struct ScrPromise {
  size_t rc; /* The cycle collector reads the reference count at offset zero. */
  /* Shared identity cell for promises adopted across inner types (NULL
   * until scr_promise_share_identity first links this promise or a Set or
   * Map keys it, scr_promise_map_identity). */
  ScrPromiseIdentity *identity;
  int state;
  bool top_level_handled; /* uncaughtException handled entry evaluation */
  /* Unhandled-rejection tracking: set when rejected, cleared on await. */
  bool rejection_observed;
  /* Set when the checkpoint report delivered THIS promise to
   * 'unhandledRejection' listeners — a handler attached after that is
   * Node's 'rejectionHandled' moment (scr_prom_observe below). */
  bool reported_unhandled;
  bool b; /* the boolean payload */
#ifdef SCR_NODE_ISLANDS
  /* Node islands: SCR_LAZY_MIRROR for the mirror of an island promise that
   * native code has not reacted to yet, SCR_LAZY_VIEW for a conversion of
   * such a promise at another inner type; 0 otherwise (scr_promise_reacted
   * below). The flag takes padding: the size is the same in every build. */
  uint8_t island_lazy;
  /* An executor resolved this promise with an island thenable, which has
   * not settled it yet: the promise is resolved, so the executor's own
   * resolve, reject and throw no longer change it (SCR_PROMISE_RESOLVED). */
  bool island_resolved;
#endif
  /* Payload (fulfillment value or rejection reason), ScrExcCell-style.
   * trace_fn is non-NULL iff the REF payload type carries a cycle header
   * (a promise settled with a cycle-capable value can be a cycle member —
   * e.g. a closure that captures a box holding this very promise). */
  ScrExcKind payload_kind; /* NONE = void fulfillment */
  double f64;
#ifdef SCR_NODE_ISLANDS
  /* A pending SCR_LAZY_VIEW has no payload yet: the two words hold the
   * promise it converts (+1) and its adapter until the first reaction. */
  union {
    void *payload;
    ScrPromise *lazy_src;
  };
  union {
    void *(*retain_fn)(void *);
    void (*lazy_adapt)(ScrPromise *dst, ScrPromise *src);
  };
#else
  void *payload;
  void *(*retain_fn)(void *);
#endif
  void (*release_fn)(void *);
  ScrTraceFn trace_fn;
  /* Fibers parked on this promise. */
  ScrFiber **waiters; /* waiter_inline until a second fiber parks */
  size_t nwaiters, waiters_cap;
  ScrFiber *waiter_inline;
  /* Callback waiters: fulfilled promises run adapt(dst, this) — an
   * emitted adapter converting the payload into the destination's inner
   * type — and rejections copy raw (reasons are dynamically tagged). Each
   * entry owns a reference on its dst. Promise.all entries carry the
   * shared countdown state (`all` non-NULL, `all_idx` the entry's INPUT
   * index); the others leave both zeroed and keep the adapt dispatch.
   * Combinator entries (Promise.all / Promise.race) are reaction jobs:
   * `job_at` is the number of waiters parked before the entry subscribed,
   * so settlement queues the job in subscription order among the waking
   * fibers. Conversions (SCR_CB_SYNC) run inside the settle itself.
   * Native reactions (scr_promise_react) are reaction jobs with no dst:
   * `reaction` and `ctx` take the places of adapt and all_idx. */
  struct ScrPromiseCbWaiter {
    union {
      void (*adapt)(ScrPromise *dst, ScrPromise *src);
      const ScrPromiseReaction *reaction;
    };
    ScrPromise *dst;
    struct ScrAllState *all;
    union {
      size_t all_idx;
      void *ctx;
    };
    size_t job_at;
    ScrDyn *traced;
  } *cbs;
  size_t ncbs, cbs_cap;
};
/* The flags share the word after `state`, so a promise and its cycle header
 * take a 144-byte block rather than a 160-byte one (one per pending
 * `await`). */
#if UINTPTR_MAX == UINT64_MAX
_Static_assert(sizeof(ScrPromise) == 128, "ScrPromise packs its flags after state");
#endif
_Static_assert(offsetof(ScrPromise, rc) == offsetof(ScrPromiseHead, rc) &&
                   offsetof(ScrPromise, identity) == offsetof(ScrPromiseHead, identity),
               "weak collections read a promise's identity cell through ScrPromiseHead");

/* Whether a reaction handled the rejection of `p`: one attached to `p`, or
 * to another promise of its identity cell (a view of it, or the promise it
 * is a view of). */
static inline bool scr_prom_observed(const ScrPromise *p) {
  return p->rejection_observed || (p->identity != NULL && p->identity->observed);
}

/* After `p` was delivered as an unhandled rejection: it is not reported
 * again, and neither is another promise of its identity cell (a second view
 * of the same promise). */
static inline void scr_prom_reported(ScrPromise *p) {
  p->rejection_observed = true;
  p->reported_unhandled = true;
  if (p->identity != NULL) p->identity->observed = true;
}

#ifdef SCR_RC_AUDIT
static SCR_TL long scr_live_promises = 0;
long scr_promise_live_count(void) { return scr_live_promises; }
#endif

/* ── Promise.all shared state ─────────────────────────────────────────
 * One per Promise.all call: the values array filled per INPUT index as
 * entries fulfill, the countdown of fulfillments still missing, and the
 * per-element-kind store helper. The state holds +1 on `values` (NULL for
 * void-element all) and is itself refcounted by the entries that still
 * point at it (parked cb waiters plus the builder while it subscribes);
 * the RESULT promise is NOT held here — each parked entry's cb.dst is the
 * retained result, so promise teardown paths need no all-specific
 * destination handling. */
typedef struct ScrAllState {
  size_t rc;
  size_t remaining;
  ScrArr *values;
  ScrAllStore store;
  int mode;        /* SCR_COMBINE_* */
  ScrAnyFail fail; /* Promise.any's exhaustion (rejects the result) */
} ScrAllState;

static void scr_promise_all_state_release(ScrAllState *st) {
  if (--st->rc == 0) {
    if (st->values) scr_arr_release(st->values);
    scr_mem_free(st);
  }
}

static void scr_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

#ifdef SCR_NODE_ISLANDS
/* A lazy promise that is freed or settled without a first reaction: a view
 * drops the promise it converts (its two words are the payload's from here
 * on). Every free and every settlement runs this before it touches the
 * payload. */
static void scr_promise_lazy_drop(ScrPromise *p) {
  uint8_t lazy = p->island_lazy;
  p->island_lazy = 0;
  if (lazy != SCR_LAZY_VIEW) return;
  ScrPromise *src = p->lazy_src;
  p->lazy_src = NULL;
  p->lazy_adapt = NULL;
  scr_promise_release(src);
}
#define SCR_PROMISE_LAZY_DROP(p)                                           \
  do {                                                                     \
    if (__builtin_expect((p)->island_lazy != 0, 0)) scr_promise_lazy_drop(p); \
  } while (0)
#else
#define SCR_PROMISE_LAZY_DROP(p) ((void)0)
#endif

/* Whether an executor's resolving functions and its throw still settle `p`:
 * it is pending and no resolution of it is under way. */
#ifdef SCR_NODE_ISLANDS
#define SCR_PROMISE_UNRESOLVED(p) ((p)->state == SCR_PROM_PENDING && !(p)->island_resolved)
#else
#define SCR_PROMISE_UNRESOLVED(p) ((p)->state == SCR_PROM_PENDING)
#endif

static void scr_promise_free_side(ScrPromise *p) {
  SCR_PROMISE_LAZY_DROP(p);
  if (p->identity && --p->identity->rc == 0) free(p->identity);
  /* Most promises never park a fiber or a second waiter: skip the calls. */
  if (p->waiters && p->waiters != &p->waiter_inline) free(p->waiters);
}

#ifdef SCR_NODE_ISLANDS
/* A promise that stands for an island promise (its mirror, below) subscribes
 * to it when native code first reacts to it, not when it crosses, so a
 * promise that only passes through native code (the promise argument of an
 * unhandledRejection listener) does not become handled by passing.
 *
 * The other direction: a runtime promise whose V8 promise exists
 * (scr_node_island_export.c). V8 tracks its unhandled rejection from here
 * on, so the two must agree on whether it is handled. true: native code
 * already observed it, and the caller marks the V8 promise handled; else
 * the first native observation does (scr_rjh_notify_fn, through
 * scr_prom_observe). A parked fiber or a conversion to another inner type
 * is not an observation: the fiber observes when it resumes, in the
 * checkpoint the rejection belongs to, and a conversion handles nothing. */
bool scr_promise_tracked_by_node(ScrPromise *p) {
  bool handled = scr_prom_observed(p);
  p->rejection_observed = true;
  p->reported_unhandled = !handled;
  return handled;
}
#endif

static void scr_promise_add_waiter(ScrPromise *p, ScrFiber *f) {
  if (p->nwaiters == p->waiters_cap) {
    if (p->waiters_cap == 0) {
      p->waiters = &p->waiter_inline;
      p->waiters_cap = 1;
    } else {
      size_t cap = p->waiters_cap < 4 ? 4 : p->waiters_cap * 2;
      ScrFiber **grown = p->waiters == &p->waiter_inline
                             ? malloc(cap * sizeof *grown)
                             : realloc(p->waiters, cap * sizeof *grown);
      if (!grown) scr_oom();
      if (p->waiters == &p->waiter_inline) grown[0] = p->waiter_inline;
      p->waiters = grown;
      p->waiters_cap = cap;
    }
  }
  p->waiters[p->nwaiters++] = f;
}

/* A native reaction's steps (scr_promise_react): the callback waiter
 * without a destination. */
static void scr_promise_reaction_free_ctx(struct ScrPromiseCbWaiter *cb) {
  if (cb->reaction->drop) cb->reaction->drop(cb->ctx);
}

static void scr_promise_reaction_drop(struct ScrPromiseCbWaiter *cb) {
  scr_promise_reaction_free_ctx(cb);
  scr_dyn_release(cb->traced);
  cb->traced = NULL;
}

static void scr_promise_reaction_run(struct ScrPromiseCbWaiter *cb, ScrPromise *src) {
  cb->reaction->react(cb->ctx, src);
  scr_promise_reaction_drop(cb);
}
#define SCR_PROMISE_IS_REACTION(cb) ((cb)->dst == NULL)

static bool scr_promise_has_traced_children(const ScrPromise *p) {
  return p->ncbs != 0 ||
         ((p->payload_kind == SCR_EXC_REF || p->payload_kind == SCR_EXC_OBJ ||
           p->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
          p->trace_fn && p->payload);
}

static void scr_promise_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrPromise *p = (ScrPromise *)o;
  /* Waiters are fibers (not refcounted objects) — the settled payload and
   * the combinator destinations are the strong references this promise
   * owns (destination promises are cycle-headered). */
  if ((p->payload_kind == SCR_EXC_REF || p->payload_kind == SCR_EXC_OBJ ||
       p->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
      p->trace_fn) {
    visit(p->payload, ctx);
  }
  for (size_t i = 0; i < p->ncbs; i++) {
    if (SCR_PROMISE_IS_REACTION(&p->cbs[i])) {
      if (p->cbs[i].reaction->traced) visit(p->cbs[i].ctx, ctx);
    } else {
      visit(p->cbs[i].dst, ctx);
    }
    if (p->cbs[i].traced) visit(p->cbs[i].traced, ctx);
  }
}

/* Teardown for the collector: release the payload only when the trace does
 * NOT visit it (the complement — see the contract in scr_runtime.h). The
 * cb destinations are always visited, so only the array frees here. */
/* node:async_hooks PROMISE resources (defined with the hook core below). */
static void scr_async_prom_init(ScrPromise *p);
static void scr_async_prom_settled(ScrPromise *p);
static void scr_async_prom_dropped(ScrPromise *p);

static void scr_promise_gcfree(void *o) {
  ScrPromise *p = (ScrPromise *)o;
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) scr_async_prom_dropped(p);
  if (p->payload_kind == SCR_EXC_STR) {
    scr_str_release((ScrStr *)p->payload);
  } else if ((p->payload_kind == SCR_EXC_REF || p->payload_kind == SCR_EXC_OBJ ||
              p->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
             p->payload && !p->trace_fn) {
    p->release_fn(p->payload);
  }
  /* Parked Promise.all states are NOT traced children (their values array
   * is reachable only through them) — release like the untraced payload
   * above; the cb destinations stay untouched (trace visits them). */
  for (size_t i = 0; i < p->ncbs; i++) {
    if (SCR_PROMISE_IS_REACTION(&p->cbs[i])) {
      if (!p->cbs[i].reaction->traced) scr_promise_reaction_free_ctx(&p->cbs[i]);
    } else if (p->cbs[i].all) scr_promise_all_state_release(p->cbs[i].all);
  }
  scr_promise_free_side(p);
  if (p->cbs) free(p->cbs);
#ifdef SCR_RC_AUDIT
  scr_live_promises--;
#endif
  scr_cyc_free_inline(p);
}

#ifdef SCR_RC_AUDIT
/* Runtime-test hook: make the next promise allocation take the OOM trap,
 * so tests can check that callers' locks are not held across the sink. */
/* Per-thread: a test that arms the hook wants the next allocation on ITS
 * thread to trap. A process-wide flag would let a concurrent instance
 * consume it and trap before that instance armed its own recovery frame. */
static SCR_TL _Atomic int scr_test_promise_alloc_fail = 0;
void scr_test_fail_next_promise_alloc(void) {
  atomic_store_explicit(&scr_test_promise_alloc_fail, 1, memory_order_release);
}
#endif

ScrPromise *scr_promise_new(void) {
#ifdef SCR_RC_AUDIT
  if (atomic_exchange_explicit(&scr_test_promise_alloc_fail, 0, memory_order_acq_rel))
    scr_trap("scriptc: out of memory\n");
#endif
  static ScrCycType cyc_type = { &scr_promise_trace, &scr_promise_gcfree, SCR_CYC_KIND_PROMISE };
  ScrPromise *p = scr_cyc_alloc_inline(sizeof *p, &cyc_type); /* constant size: zeroing inlines */
  p->rc = 1;
#ifdef SCR_RC_AUDIT
  scr_live_promises++;
#endif
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) scr_async_prom_init(p);
  return p;
}

/* Makes `dst` a view of `src`: the same promise to the program, at another
 * inner type. The view copies the source's settlement and, for a rejection,
 * becomes the promise that is tracked as unhandled (scr_promise_settle_from).
 * A reaction on either one handles the promise for both: the cell they share
 * carries the answer (ScrPromiseIdentity.observed), and a reaction the
 * source already had when its first view is made counts too. So a rejection
 * the program handled on the promise is not reported because the promise was
 * also passed through an untyped position, and one nobody handled is
 * reported once. */
void scr_promise_share_identity(ScrPromise *dst, ScrPromise *src) {
  if (dst == src) return;
  if (!src->identity) {
    src->identity = malloc(sizeof *src->identity);
    if (!src->identity) scr_oom();
    src->identity->rc = 1;
    src->identity->observed = false;
    src->identity->transferred = false;
  }
  /* Until a view has taken the tracking over, the source's own mark is a
   * reaction's (or says that it was reported, or that Node tracks it). */
  if (!src->identity->transferred && src->rejection_observed) src->identity->observed = true;
  if (dst->identity == src->identity) return;
  if (dst->identity && --dst->identity->rc == 0) free(dst->identity);
  dst->identity = src->identity;
  dst->identity->rc++;
}

/* A Set's or Map's key identity of a promise (ScrMapIdentityOps): the
 * identity cell its adapter boxes share, created on the first call so a
 * stored key's hash does not change when a box of it appears later. */
void *scr_promise_map_identity(void *promise) {
  ScrPromise *p = promise;
  if (!p->identity) {
    p->identity = malloc(sizeof *p->identity);
    if (!p->identity) scr_oom();
    p->identity->rc = 1;
    p->identity->observed = false;
    p->identity->transferred = false;
  }
  return p->identity;
}

#ifdef SCR_NODE_ISLANDS
/* Node islands (NI-5) key their export table by a promise's identity
 * (scr_node_island_export.c); other programs link none of this. */
const void *scr_promise_identity_key(ScrPromise *p) { return scr_promise_map_identity(p); }

void scr_promise_identity_hold(const void *key) { ((ScrPromiseIdentity *)key)->rc++; }

void scr_promise_identity_drop(const void *key) {
  ScrPromiseIdentity *identity = (ScrPromiseIdentity *)key;
  if (--identity->rc == 0) free(identity);
}
#endif

bool scr_promise_identity_equal(ScrPromise *a, ScrPromise *b) {
  if (a == b) return true;
  if (a == NULL || b == NULL) return false;
  return a->identity != NULL && a->identity == b->identity;
}

/* The 'rejectionHandled' hook (scr_async_dyn.c installs it at listener
 * registration — the scr_urj_deliver_fn pattern, so listener-free
 * binaries keep their size class): called when a promise the checkpoint
 * report already delivered as unhandled gains a handler. */
SCR_TL void (*scr_rjh_notify_fn)(ScrPromise *p) = NULL;
#ifdef SCR_NODE_ISLANDS
SCR_TL void (*scr_urj_node_fn)(ScrPromise *p) = NULL;
#endif

/* The promises whose late handling raised 'rejectionHandled' since the
 * last rejection checkpoint, in attach order. Each holds a reference of
 * its own until a checkpoint delivers it (with the listeners registered
 * then, so a listener removed meanwhile sees nothing, as in Node) or the
 * loop drops it. */
static SCR_TL ScrPromise **scr_rjh_queue = NULL;
static SCR_TL size_t scr_rjh_head = 0, scr_rjh_len = 0, scr_rjh_cap = 0;

static bool scr_rjh_pending(void) { return scr_rjh_head < scr_rjh_len; }

static void scr_rjh_enqueue(ScrPromise *p) {
  if (scr_rjh_len == scr_rjh_cap) {
    size_t cap = scr_rjh_cap == 0 ? 8 : scr_rjh_cap * 2;
    ScrPromise **next = realloc(scr_rjh_queue, cap * sizeof *next);
    if (next == NULL) scr_oom();
    scr_rjh_queue = next;
    scr_rjh_cap = cap;
  }
  scr_rjh_queue[scr_rjh_len++] = scr_promise_retain(p);
}

/* Events a throwing listener stopped before delivery: Node keeps them
 * queued, so a handler that recovers continues with them, and the process
 * ends with them undelivered when none does. Entries own their reference
 * until they are delivered or dropped. */
static SCR_TL ScrPromise **scr_rjh_owed = NULL;
static SCR_TL size_t scr_rjh_owed_head = 0, scr_rjh_owed_len = 0, scr_rjh_owed_cap = 0;

static void scr_rjh_owe(ScrPromise *const *entries, size_t count) {
  if (count == 0) return;
  size_t need = scr_rjh_owed_len + count;
  if (need > scr_rjh_owed_cap) {
    size_t cap = scr_rjh_owed_cap == 0 ? 8 : scr_rjh_owed_cap;
    while (cap < need) cap *= 2;
    ScrPromise **next = realloc(scr_rjh_owed, cap * sizeof *next);
    if (next == NULL) scr_oom();
    scr_rjh_owed = next;
    scr_rjh_owed_cap = cap;
  }
  memcpy(scr_rjh_owed + scr_rjh_owed_len, entries, count * sizeof *entries);
  scr_rjh_owed_len = need;
}

/* The owed queue exists only for a program that can register a rejection
 * listener: process.onRejectionHandled / process.onUnhandledRejection (or
 * any process-event registration, or a Node island). The compiler emits
 * scr_rjh_owed_install() from main, and the library initializer, for
 * exactly those; every other program leaves the ops NULL, no section
 * references this queue, and the linker drops it. A NULL ops table is
 * unobservable: without a listener no notification can run, so no listener
 * throw can owe events. */
struct ScrRjhOwedOps {
  bool (*drain)(void);
  void (*owe)(ScrPromise *const *entries, size_t count);
  void (*clear)(void);
};

static bool scr_rjh_owed_drain(void) {
  while (scr_rjh_owed_head < scr_rjh_owed_len) {
    ScrPromise *p = scr_rjh_owed[scr_rjh_owed_head++];
    if (scr_rjh_notify_fn != NULL) scr_rjh_notify_fn(p);
    scr_promise_release(p);
    if (scr_exc_pending()) return false;
  }
  scr_rjh_owed_head = scr_rjh_owed_len = 0;
  return true;
}

static void scr_rjh_owed_clear(void) {
  for (size_t i = scr_rjh_owed_head; i < scr_rjh_owed_len; i++)
    scr_promise_release(scr_rjh_owed[i]);
  scr_rjh_owed_head = scr_rjh_owed_len = 0;
}

static const ScrRjhOwedOps scr_rjh_owed_impl = {scr_rjh_owed_drain, scr_rjh_owe,
                                                scr_rjh_owed_clear};
/* Every thread's entry, and the library initializer, install the hooks, so
 * the pointer is written while other threads read it. Its value is one
 * immutable address once installed, and the reads are relaxed atomics. */
_Atomic(const ScrRjhOwedOps *) scr_rjh_owed_ops = NULL;
void scr_rjh_owed_install(void) {
  atomic_store_explicit(&scr_rjh_owed_ops, &scr_rjh_owed_impl, memory_order_relaxed);
}
static const ScrRjhOwedOps *scr_rjh_owed_ops_load(void) {
  return atomic_load_explicit(&scr_rjh_owed_ops, memory_order_relaxed);
}

/* Drops what no checkpoint delivered (loop exit, context shutdown). */
static void scr_rjh_clear(void) {
  for (size_t i = scr_rjh_head; i < scr_rjh_len; i++) scr_promise_release(scr_rjh_queue[i]);
  scr_rjh_head = scr_rjh_len = 0;
  const ScrRjhOwedOps *owed = scr_rjh_owed_ops_load();
  if (owed) owed->clear();
}

/* Delivers what was queued since the previous checkpoint. A listener
 * throw leaves a pending exception: the caller takes the loop's uncaught
 * path. The batch leaves the queue before any listener runs: a listener
 * that attaches a handler to another reported promise enqueues into a
 * fresh queue, and that entry must reach the next checkpoint instead of
 * overwriting a promise whose delivery is still due. Each entry's
 * reference moves with it into this batch, so a promise is released once. */
static bool scr_drain_rejection_handled(void) {
  /* Events a recovered throw stopped earlier run first: Node resumes its
   * rejection queue where the handler left off, in the same order. */
  const ScrRjhOwedOps *owed = scr_rjh_owed_ops_load();
  if (owed && !owed->drain()) return false;
  if (!scr_rjh_pending()) return true;
  bool ok = true;
  ScrPromise **batch = scr_rjh_queue;
  size_t head = scr_rjh_head, len = scr_rjh_len;
  scr_rjh_queue = NULL;
  scr_rjh_head = scr_rjh_len = scr_rjh_cap = 0;
  for (size_t i = head; i < len; i++) {
    ScrPromise *p = batch[i];
    if (scr_rjh_notify_fn != NULL) scr_rjh_notify_fn(p);
    scr_promise_release(p);
    if (scr_exc_pending()) {
      /* A throwing listener stops delivery here and keeps the rest of the
       * batch for the next drain, so a handler that recovers still sees
       * every event. */
      const ScrRjhOwedOps *owed_ops = scr_rjh_owed_ops_load();
      if (owed_ops) owed_ops->owe(batch + i + 1, len - i - 1);
      ok = false;
      break;
    }
  }
  free(batch);
  return ok;
}

/* The 'beforeExit' hook (scr_events.c sets it in scr_events_install — the
 * loop-hook pattern, so listener-free binaries keep their size class):
 * called with process.exitCode when the loop runs out of ref'd work;
 * false = no listener is registered. */
SCR_TL bool (*scr_process_before_exit_hook)(double code) = NULL;

/* The IPC process-listener introspection hooks (scr_child.c installs them
 * when the child_process unit is linked; scr_async_dyn.c reads them). */
ScrProcessIpcListenerHooks *scr_process_ipc_listener_hooks = NULL;

/* The 'multipleResolves' hook (scr_async_dyn.c installs it while a listener
 * is registered — the same listener-free-binaries pattern): called by the
 * settle paths when a resolution or rejection arrives at a promise that
 * already resolved. `type` is 0 (resolve) or 1 (reject) for the settle that
 * lost, and `value` is the value it passed, +1 (the hook owns it). */
SCR_TL void (*scr_multiple_resolves_fn)(ScrPromise *p, int type, ScrDyn *value) = NULL;

/* Whether 'rejectionHandled' is Node's own to raise: with Node's process
 * events in charge (the island lane), the hook only tells Node that the
 * promise is handled, and Node raises the event in its own turn. Nothing is
 * queued then: the hook call is the notification, and a queue entry would
 * hold the promise — and the island handle it carries — until a native
 * checkpoint that lane may not reach before the program ends. */
static bool scr_rjh_reports_to_node(void) {
#ifdef SCR_NODE_ISLANDS
  return scr_rjh_notify_fn == scr_ni_promise_handled;
#else
  return false;
#endif
}

/* Every handler attach funnels here: mark the rejection observed, and
 * queue Node's 'rejectionHandled' when the attach arrived AFTER the
 * report delivered this promise to 'unhandledRejection' listeners (the
 * model's one late-handling window — earlier handling keeps the promise
 * out of the report entirely). Node raises that event on a later turn of
 * the loop, not inside the attach, so it is queued and delivered at the
 * next rejection checkpoint; a listener throw then reaches the loop's
 * uncaught path instead of the attach's derived promise. The flag clears
 * on the first attach, so one report queues at most one notification —
 * Node's pairing. */
static void scr_prom_observe(ScrPromise *p) {
  p->rejection_observed = true;
  if (p->identity != NULL) p->identity->observed = true;
  if (p->reported_unhandled) {
    p->reported_unhandled = false;
    if (scr_rjh_reports_to_node()) scr_rjh_notify_fn(p);
    else scr_rjh_enqueue(p);
  }
}

/* The attach-time handled mark (scr_async_dyn.c's dyn then/catch with a
 * rejection handler, plus the module loader's ownership of every module
 * evaluation promise): Node marks a promise handled at ATTACH, including
 * while it is still pending, not when a later reaction runs. The pending
 * mark is essential for a module dependency whose importer aborts while
 * evaluating a later sibling — the loader still owns that dependency's
 * eventual rejection, so it must never surface as an unrelated unhandled
 * rejection. */
void scr_promise_mark_handled(ScrPromise *p) {
  scr_prom_observe(p);
}

#ifdef SCR_NODE_ISLANDS
/* ── mirrors of island promises (scr_node_island_handle.c) ────────────────
 * An island promise the program holds is a native promise, its mirror. The
 * mirror reacts to the V8 promise only once native code reacts to the
 * mirror: until then the island promise has exactly the reactions island
 * code gave it, so V8 decides whether its rejection is unhandled (a promise
 * island code handles is not reported by the runtime, and one nobody
 * handles is reported by Node), and no reaction of the runtime's stands
 * between the promise and its island reactions. Every attach of a fiber or
 * a callback ends in scr_promise_reacted, which fires once: a mirror
 * subscribes to its V8 promise (scr_promise_subscribe_fn, the handle
 * unit's), and a view (a conversion of a lazy promise at another inner
 * type, which typed code makes when it reads an island promise) attaches to
 * the promise it converts, so a chain of conversions waits as one. Neither
 * is ever reported as unhandled by the runtime: a reaction observes it, and
 * without one V8 reports the island promise. */
void (*scr_promise_subscribe_fn)(ScrPromise *mirror) = NULL;

void scr_promise_mark_island_mirror(ScrPromise *p) {
  p->island_lazy = SCR_LAZY_MIRROR;
  p->rejection_observed = true;
}

static void scr_promise_view_attach(ScrPromise *view, ScrPromise *in,
                                    void (*adapt)(ScrPromise *dst, ScrPromise *src));

static void scr_promise_first_reaction(ScrPromise *p) {
  uint8_t lazy = p->island_lazy;
  p->island_lazy = 0;
  if (lazy == SCR_LAZY_VIEW) {
    ScrPromise *src = p->lazy_src;
    void (*adapt)(ScrPromise *dst, ScrPromise *src) = p->lazy_adapt;
    p->lazy_src = NULL;
    p->lazy_adapt = NULL;
    scr_promise_view_attach(p, src, adapt);
    scr_promise_release(src);
  } else if (scr_promise_subscribe_fn != NULL) {
    scr_promise_subscribe_fn(p);
  }
}

/* After a fiber or a callback attached to `p`. */
#define scr_promise_reacted(p)                                             \
  do {                                                                     \
    if (__builtin_expect((p)->island_lazy != 0, 0)) scr_promise_first_reaction(p); \
  } while (0)
#else
#define scr_promise_reacted(p) ((void)0)
#endif

ScrPromise *scr_promise_retain(ScrPromise *p) {
  if (p && p->rc != SIZE_MAX) {
    p->rc++;
  }
  return p;
}

static void scr_promise_release_payload(ScrPromise *p) {
  if (p->payload_kind == SCR_EXC_STR) scr_str_release((ScrStr *)p->payload);
  else if ((p->payload_kind == SCR_EXC_REF || p->payload_kind == SCR_EXC_OBJ ||
            p->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
           p->payload) p->release_fn(p->payload);
  p->payload_kind = SCR_EXC_NONE;
  p->payload = NULL;
}

void scr_promise_release(ScrPromise *p) {
  if (!p || p->rc == SIZE_MAX) return;
  if (--p->rc == 0) {
    scr_cyc_dead(p);
    /* node:async_hooks: the resource dies with the promise. The side table
     * keys entries by address and is probed from the hash home, so an entry
     * left behind here is both a leak and — once the address is handed to a
     * new promise — an entry that find() answers for the wrong promise. */
    if (__builtin_expect(scr_async_hook_ops != NULL, 0)) scr_async_prom_dropped(p);
    SCR_PROMISE_LAZY_DROP(p);
    scr_promise_release_payload(p);
    scr_promise_free_side(p);
    for (size_t i = 0; i < p->ncbs; i++) {
      if (SCR_PROMISE_IS_REACTION(&p->cbs[i])) {
        scr_promise_reaction_drop(&p->cbs[i]);
        continue;
      }
      scr_promise_release(p->cbs[i].dst);
      if (p->cbs[i].all) scr_promise_all_state_release(p->cbs[i].all);
    }
    if (p->cbs) free(p->cbs);
#ifdef SCR_RC_AUDIT
    scr_live_promises--;
#endif
    scr_cyc_free_inline(p);
  } else if (scr_promise_has_traced_children(p)) {
    scr_cyc_released(p); /* possible cycle root; may collect — p is done */
  }
  /* A promise the trace walks nothing from cannot be on a cycle at this
   * decrement, so it is not a candidate root. If it later gains traced
   * children (a cycle-capable payload or a combinator destination) while
   * still referenced, the decrement that could strand a cycle through it
   * sees them and buffers it then. */
}

void *scr_promise_retain_v(void *p) { return scr_promise_retain((ScrPromise *)p); }
void scr_promise_release_v(void *p) { scr_promise_release((ScrPromise *)p); }
void scr_promise_trace_v(void *p, ScrTraceVisit visit, void *ctx) {
  scr_promise_trace(p, visit, ctx);
}

/* ── fibers and the scheduler ─────────────────────────────────────────── */

/* One saved execution context. x86_64/AArch64 POSIX: the callee-saved
 * register file (scr_ctx_swap below). Other POSIX targets: a ucontext_t
 * (swapcontext saves the outgoing context INTO the `from` slot). Windows:
 * the fiber HANDLE — SwitchToFiber saves the outgoing state inside the
 * fiber object itself, so the slot only needs to name the destination;
 * `from` is unused. */
#if !defined(_WIN32) && !defined(__wasi__) && (defined(__x86_64__) || defined(__aarch64__))
#define SCR_FAST_CTX 1
#endif

#if defined(SCR_FAST_CTX) && defined(__x86_64__)
/* rsp, rbp, rbx, r12..r15, resume address; then MXCSR and the x87 control
 * word (callee-saved control state in the SysV ABI). */
typedef struct {
  void *gpr[8];
  uint32_t mxcsr;
  uint16_t fpcw;
} ScrCtx;
#elif defined(SCR_FAST_CTX)
/* x19..x28, x29 (fp), x30 (lr), sp, d8..d15. */
typedef struct {
  uint64_t reg[13];
  uint64_t fpr[8];
} ScrCtx;
#elif defined(_WIN32)
typedef void *ScrCtx;
#elif defined(__wasi__)
typedef unsigned char ScrCtx;
#else
typedef ucontext_t ScrCtx;
#endif

#ifdef SCR_FAST_CTX
/* User-space context switch: the fibers only need the ABI's callee-saved
 * state preserved across a cooperative switch. swapcontext additionally
 * saves and restores the process signal mask (one rt_sigprocmask syscall
 * per switch on glibc; sigprocmask + sigaltstack + getrlimit on Darwin),
 * which dominated await-heavy programs. The runtime never uses a context
 * to change the signal mask, so the mask simply stays the process's.
 *
 * scr_ctx_swap(from, to) stores the callee-saved registers, the stack
 * pointer, and the resume address into *from, then loads *to and resumes
 * there. The register file lives in the ScrCtx itself — inside the heap
 * ScrFiber for fibers, on the C stack for a resumer — exactly where
 * ucontext_t kept it, so LeakSanitizer still sees pointers a suspended
 * fiber holds in callee-saved registers. A fresh fiber's ScrCtx is seeded
 * by scr_fiber_context_init so its first switch-in enters the trampoline.
 * x18 (the Darwin platform register) is never touched. */
#if defined(__APPLE__)
#define SCR_CTX_FN(name) \
  ".globl _" name "\n.private_extern _" name "\n.p2align 4\n_" name ":\n"
#define SCR_CTX_END(name) ""
#elif defined(__x86_64__)
#define SCR_CTX_FN(name) \
  ".globl " name "\n.hidden " name "\n.type " name ", @function\n.p2align 4\n" name ":\n"
#define SCR_CTX_END(name) ".size " name ", .-" name "\n"
#else
#define SCR_CTX_FN(name) \
  ".globl " name "\n.hidden " name "\n.type " name ", %function\n.p2align 4\n" name ":\n"
#define SCR_CTX_END(name) ".size " name ", .-" name "\n"
#endif

#if defined(__x86_64__)
__asm__(".text\n"
        SCR_CTX_FN("scr_ctx_swap")
#ifdef __CET__
        "  endbr64\n"
#endif
        "  movq (%rsp), %rax\n"   /* resume address */
        "  leaq 8(%rsp), %rcx\n"  /* rsp after our return */
        "  movq %rcx, 0(%rdi)\n"
        "  movq %rbp, 8(%rdi)\n"
        "  movq %rbx, 16(%rdi)\n"
        "  movq %r12, 24(%rdi)\n"
        "  movq %r13, 32(%rdi)\n"
        "  movq %r14, 40(%rdi)\n"
        "  movq %r15, 48(%rdi)\n"
        "  movq %rax, 56(%rdi)\n"
        "  stmxcsr 64(%rdi)\n"
        "  fnstcw 68(%rdi)\n"
        "  movq 0(%rsi), %rsp\n"
        "  movq 8(%rsi), %rbp\n"
        "  movq 16(%rsi), %rbx\n"
        "  movq 24(%rsi), %r12\n"
        "  movq 32(%rsi), %r13\n"
        "  movq 40(%rsi), %r14\n"
        "  movq 48(%rsi), %r15\n"
        "  ldmxcsr 64(%rsi)\n"
        "  fldcw 68(%rsi)\n"
        "  jmpq *56(%rsi)\n"
        SCR_CTX_END("scr_ctx_swap"));
#else
__asm__(".text\n"
        SCR_CTX_FN("scr_ctx_swap")
        "  stp x19, x20, [x0, #0]\n"
        "  stp x21, x22, [x0, #16]\n"
        "  stp x23, x24, [x0, #32]\n"
        "  stp x25, x26, [x0, #48]\n"
        "  stp x27, x28, [x0, #64]\n"
        "  stp x29, x30, [x0, #80]\n"
        "  mov x9, sp\n"
        "  str x9, [x0, #96]\n"
        "  stp d8, d9, [x0, #104]\n"
        "  stp d10, d11, [x0, #120]\n"
        "  stp d12, d13, [x0, #136]\n"
        "  stp d14, d15, [x0, #152]\n"
        "  ldp x19, x20, [x1, #0]\n"
        "  ldp x21, x22, [x1, #16]\n"
        "  ldp x23, x24, [x1, #32]\n"
        "  ldp x25, x26, [x1, #48]\n"
        "  ldp x27, x28, [x1, #64]\n"
        "  ldp x29, x30, [x1, #80]\n"
        "  ldr x9, [x1, #96]\n"
        "  mov sp, x9\n"
        "  ldp d8, d9, [x1, #104]\n"
        "  ldp d10, d11, [x1, #120]\n"
        "  ldp d12, d13, [x1, #136]\n"
        "  ldp d14, d15, [x1, #152]\n"
        "  ret\n"
        SCR_CTX_END("scr_ctx_swap")
        /* First switch-in of a fresh fiber: x19 holds the trampoline. Clear
         * fp and lr so unwinders stop at the fiber's base, and branch
         * through x16 (a valid BTI `bti c` landing source). */
        SCR_CTX_FN("scr_ctx_boot")
        "  mov x16, x19\n"
        "  mov x29, xzr\n"
        "  mov x30, xzr\n"
        "  br x16\n"
        SCR_CTX_END("scr_ctx_boot"));
extern void scr_ctx_boot(void);
#endif
#if defined(__x86_64__)
_Static_assert(offsetof(ScrCtx, mxcsr) == 64 && offsetof(ScrCtx, fpcw) == 68,
               "scr_ctx_swap's x86_64 register-file offsets");
#else
_Static_assert(offsetof(ScrCtx, fpr) == 104, "scr_ctx_swap's AArch64 register-file offsets");
#endif
extern void scr_ctx_swap(ScrCtx *from, ScrCtx *to);
#endif

typedef struct {
  double id;
  double trigger;
  bool tracked;
} ScrAsyncPromCapture;

struct ScrFiber {
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_HOST_LOOP))
  /* The teardown registry: every live fiber (suspended bodies and generator
   * frames) is reachable so a context shutdown can resume only its
   * compiler-owned unwind path, without running JS catch/finally. Worker
   * executables and host-loop libraries both need it. */
  struct ScrFiber *context_next;
  struct ScrFiber **context_previous;
#endif
#ifdef SCR_WORKERS
  ScrPromise *waiting;
#endif
  ScrCtx ctx;
  /* wasm32 uses LLVM's stackless switched-coroutine frame instead of a
   * native saved stack. The compiler emits these two generic wrappers in
   * every WASI module. */
  void *coro;
  ScrCtx *return_to; /* whoever resumed us last (spawner or the loop) */
  char *stack;       /* POSIX only; Windows fibers own their stack (NULL) */
  /* Bytes of this fiber's native stack: SCR_FIBER_STACK for an ordinary
   * body, SCR_MODULE_STACK for a module evaluation body that stays a fiber
   * (scr_async_spawn_module). The guard, the sanitizer switch and the free
   * path all use it. */
  size_t stack_size;
  ScrPromise *promise; /* the promise this fiber settles (owned +1); NULL
                        * for generator fibers (gen non-NULL instead) */
  ScrGen *gen;         /* the generator this fiber runs (borrowed — the
                        * ScrGen owns the fiber, never the reverse) */
  ScrExcCell exc;
  /* AsyncLocalStorage context (owned; NULL = empty). Inherited from the
   * SPAWNER at spawn (Node's init-time capture), swapped active with the
   * fiber (the exc-cell pattern) so run()'s window rides awaits. */
  ScrAlsCtx *als;
  /* The lifetime region the body was spawned in (scr_region_fiber_hooks;
   * NULL = the default region): the loop makes it current again whenever
   * it resumes the fiber, stackful or stackless. Async bodies only;
   * generators run in their resumer's region. */
  void *region;
  bool done;
  /* A native synchronous generator compiled as an LLVM coroutine (see coro
   * above): no stack or saved context; resumes call into the frame on the
   * resumer's stack. */
  bool stackless;
  /* The fiber a stackless hop resumed this body from (scr_gen_coro_hop),
   * parked here so the hop keeps fewer values live across the body. */
  struct ScrFiber *resumer;
  /* Fiberless async bodies (scr_async_inline_enter) currently running on
   * this fiber's stack. Such a body was proven never to park, so a park
   * or hop while this is nonzero is a compiler bug — trap instead of
   * resuming the caller out of order. */
  unsigned inline_depth;
  /* Trampoline args: the spawn wrapper stores a pointer to a stack-local
   * argpack; the trampoline copies it out before the spawner resumes. */
  void *argpack;
  void (*entry)(ScrFiber *self, void *argpack);
  /* queueMicrotask entries: a stackless pseudo-fiber — the READY queue's
   * FIFO IS the microtask queue, so a closure rides it as a fiber-shaped
   * envelope and scr_resume_fiber runs it on the main stack (a throw is
   * an UNCAUGHT exception, like Node's queueMicrotask, never a
   * rejection). Owned; NULL on real fibers. */
  ScrClosure *micro_cb;
  /* Async-generator settlement jobs: stackless READY-queue envelopes.
   * The retained generator is pumped on the main stack. */
  ScrGen *gen_job;
  /* Promise.all / Promise.race reaction jobs (cb_job set): stackless
   * READY-queue envelopes carrying the settled entry (owned) and its
   * callback waiter (which owns its destination and countdown state). A
   * combinator batch job (cb.job_at == SCR_CB_BATCH) carries the batch's
   * first deciding entry, or none. */
  bool cb_job;
  ScrPromise *cb_src;
  struct ScrPromiseCbWaiter cb;
  /* Set during the eager prefix of a fiber spawned by an await-call entry
   * (scr_async_spawn_await_*): the spawner that awaits this fiber's promise
   * as soon as the spawn returns. The first suspension parks it on the
   * promise right away (scr_fiber_park_awaiters) instead of switching back
   * just so it can park itself. */
  struct ScrFiber *awaiter;
  /* This fiber was parked by such a child; set before the switch away. */
  bool await_parked;
  ScrPromise *wake_promise;
  ScrAsyncPromCapture wake_capture;
  /* A stackless body spawned for a direct await (scr_async_spawn_direct):
   * its promise lives in the same block (ScrDirectFiber) and nothing else
   * sees it. Once the awaiting coroutine suspends it is direct_awaiter, the
   * finished body wakes it in place of the promise's settlement, and the
   * awaiter destroys the record when it takes the result. */
  bool direct;
  struct ScrFiber *direct_awaiter;
  /* While an async body runs its synchronous prefix (until its first await
   * or its end), the AsyncLocalStorage slot of the execution that spawned
   * it; NULL afterwards (scr_als_prefix_end). */
  ScrAlsCtx **prefix_slot;
#ifdef SCR_WASM_FIBER_STATE
  /* The WebAssembly unit's record for Wasm this fiber runs (scr_wasm.c):
   * its trap stack, externref keeps and stack limit. Created on the first
   * entry into Wasm, released by scr_fiber_destroy. */
  void *wasm_state;
#endif
#ifdef SCR_ASAN_FIBERS
  void *fake_stack;
  /* Live stackless async fibers (scr_async_spawn_stackless) form a list
   * rooted in a global, the stack root regions' counterpart: a suspended
   * coroutine frame that never resumes stays reachable for the leak check
   * as an abandoned fiber stack does. */
  struct ScrFiber *stackless_next;
  struct ScrFiber **stackless_previous;
#endif
};

/* ── node:async_hooks execution ids and hooks (scr_async.h) ──────────
 * One execution-id pair and one NULL hook table, kept in the always-linked
 * core. Nothing here allocates while the table is NULL; the gated dyn-async
 * unit installs it (and the createHook callbacks) when the IR uses
 * async_hooks, which is what starts id allocation too. */
SCR_TL const ScrAsyncHookOps *scr_async_hook_ops = NULL;
typedef struct {
  double id;
  double trigger;
  ScrDyn *resource;
} ScrAsyncIds;
static SCR_TL double scr_async_id_counter = 1;
static SCR_TL double scr_async_exec_id_value = 1;
static SCR_TL double scr_async_exec_trigger_value = 0;
static SCR_TL ScrDyn *scr_async_exec_resource_value = NULL;
static SCR_TL ScrPromise *scr_async_exec_promise_value = NULL;

ScrDyn *scr_async_execution_resource(void) { return scr_async_exec_resource_value; }

ScrPromise *scr_async_execution_promise(void) { return scr_async_exec_promise_value; }

double scr_async_next_id(void) { return ++scr_async_id_counter; }

double scr_async_execution_id(void) { return scr_async_exec_id_value; }

double scr_async_execution_trigger(void) { return scr_async_exec_trigger_value; }

ScrAsyncExecState scr_async_exec_enter(double id, double trigger) {
  ScrAsyncExecState prev;
  prev.id = scr_async_exec_id_value;
  prev.trigger = scr_async_exec_trigger_value;
  prev.resource = scr_async_exec_resource_value;
  prev.promise = scr_async_exec_promise_value;
  scr_async_exec_id_value = id;
  scr_async_exec_trigger_value = trigger;
  scr_async_exec_resource_value = NULL;
  scr_async_exec_promise_value = NULL;
  return prev;
}

void scr_async_exec_leave(ScrAsyncExecState prev) {
  scr_async_exec_id_value = prev.id;
  scr_async_exec_trigger_value = prev.trigger;
  scr_async_exec_resource_value = prev.resource;
  scr_async_exec_promise_value = prev.promise;
}

static ScrDyn *scr_async_kind_resource(void) {
  return scr_async_hook_ops != NULL ? scr_dyn_new_obj() : NULL;
}

static ScrDyn *scr_async_tick_callback_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ((void (*)(ScrClosure *))clo->fn)(clo);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_async_tick_resource(ScrClosure *cb) {
  if (scr_async_hook_ops == NULL) return NULL;
  ScrDyn *resource = scr_dyn_new_obj();
  if (cb == NULL) return resource;
  ScrDyn *callback =
      scr_dyn_new_func(scr_closure_retain(cb), scr_async_tick_callback_call, 0, "()", "callback");
  scr_dyn_obj_set(resource, "callback", 8, callback);
  scr_dyn_obj_set(resource, "args", 4, scr_dyn_undefined());
  return resource;
}

static void scr_async_ids_free(ScrAsyncIds *ids) {
  scr_dyn_release(ids->resource);
  free(ids);
}

static ScrAsyncIds *scr_async_track(const char *type, size_t type_len, ScrDyn *resource) {
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops == NULL || resource == NULL) {
    scr_dyn_release(resource);
    return NULL;
  }
  ScrAsyncIds *ids = malloc(sizeof *ids);
  if (ids == NULL) {
    fputs("scriptc: out of memory\n", stderr);
    abort();
  }
  ids->id = scr_async_next_id();
  ids->trigger = scr_async_exec_id_value;
  ids->resource = resource;
  if (ops->init != NULL) ops->init(ids->id, type, type_len, ids->trigger, resource);
  return ids;
}

static ScrAsyncExecState scr_async_fire_begin(ScrAsyncIds *ids) {
  ScrAsyncExecState prev = {0, 0};
  if (ids == NULL) return prev;
  prev = scr_async_exec_enter(ids->id, ids->trigger);
  scr_async_exec_resource_value = ids->resource;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->before != NULL) ops->before(ids->id);
  return prev;
}

static void scr_async_fire_end(ScrAsyncIds *ids, ScrAsyncExecState prev, bool destroy) {
  if (ids == NULL) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->after != NULL) ops->after(ids->id);
  scr_async_exec_leave(prev);
  if (destroy && ops != NULL && ops->destroy != NULL) ops->destroy(ids->id);
  scr_async_ids_free(ids);
}

/* The after hook alone: the timer loop decides destruction after it runs, so
 * an after hook that refreshes the still-firing timer keeps the ids it
 * re-arms with. */
static void scr_async_fire_after(ScrAsyncIds *ids, ScrAsyncExecState prev) {
  if (ids == NULL) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->after != NULL) ops->after(ids->id);
  scr_async_exec_leave(prev);
}

static void scr_async_fire_destroy(ScrAsyncIds *ids) {
  if (ids == NULL) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->destroy != NULL) ops->destroy(ids->id);
  scr_async_ids_free(ids);
}

static void scr_async_fire_end_keep(ScrAsyncIds *ids, ScrAsyncExecState prev) {
  if (ids == NULL) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->after != NULL) ops->after(ids->id);
  scr_async_exec_leave(prev);
}

static void scr_async_fire_cancel(ScrAsyncIds *ids) {
  if (ids == NULL) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->destroy != NULL) ops->destroy(ids->id);
  scr_async_ids_free(ids);
}

/* ── PROMISE resources of node:async_hooks ────────────────────────────
 * Promises are the most numerous async resource, so their ids live in a
 * side table keyed by the promise pointer: a program that does not use
 * async_hooks pays one NULL test at creation, settlement and release, and
 * allocates nothing. The table opens only when the hook table is
 * installed, and ids are reported as Node's: init at creation with the
 * creating execution as the trigger, promiseResolve once at settlement, and
 * destroy once when the promise's native lifetime ends. */
typedef struct {
  ScrPromise *key; /* NULL empty, SCR_PROM_TOMBSTONE deleted */
  double id;
  double trigger;
  bool resolved;
} ScrAsyncPromEntry;
#define SCR_PROM_TOMBSTONE ((ScrPromise *)(uintptr_t)1)
static SCR_TL ScrAsyncPromEntry *scr_async_proms = NULL;
static SCR_TL size_t scr_async_proms_cap = 0, scr_async_proms_len = 0;
/* The slots an insert has to walk past: live entries plus tombstones. The
 * resize test uses this, not the live count: dropping entries leaves
 * tombstones that still occupy buckets, and a table can fill with them
 * while few entries are live. */
static SCR_TL size_t scr_async_proms_used = 0;

static size_t scr_async_prom_home_cap(const ScrPromise *p, size_t cap) {
  uint64_t h = (uint64_t)(uintptr_t)p * UINT64_C(0x9E3779B97F4A7C15);
  return (size_t)(h >> 32) & (cap - 1);
}

static size_t scr_async_prom_home(const ScrPromise *p) {
  return scr_async_prom_home_cap(p, scr_async_proms_cap);
}

/* Destroy events a promise's last reference queues. Node emits a promise's
 * destroy from a later iteration than the end of its life, and hook
 * callbacks never run inside a reference-count release or a collector pass,
 * so the core only records the id here; the drain below dispatches it
 * to whichever destroy hooks are enabled when it runs. */
static SCR_TL double *scr_async_prom_destroy_ids = NULL;
static SCR_TL size_t scr_async_prom_destroy_len = 0, scr_async_prom_destroy_cap = 0;
static SCR_TL bool scr_async_prom_destroy_scheduled = false;
/* Hosted only: ids are recorded but their drain waits for a runtime
 * checkpoint, because process.nextTick is Node's and runs a TickObject's
 * init hook inside the call (see scr_async_prom_destroy_arm). */
static SCR_TL bool scr_async_prom_destroy_pending = false;

static void scr_async_prom_destroy_arm(void);
static void scr_async_prom_destroy_cancel(void);

static void scr_async_prom_flush_destroy(void) {
  scr_async_prom_destroy_scheduled = false;
  scr_async_prom_destroy_pending = false;
  size_t n = scr_async_prom_destroy_len;
  double *ids = scr_async_prom_destroy_ids;
  scr_async_prom_destroy_ids = NULL;
  scr_async_prom_destroy_len = scr_async_prom_destroy_cap = 0;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  for (size_t i = 0; i < n; i++) {
    if (ops != NULL && ops->destroy != NULL) ops->destroy(ids[i]);
  }
  free(ids);
}

/* The queue is the drain marker's state: a marker the loop never runs
 * (teardown drops it) cancels the ids it carried instead of leaving them
 * behind the freed marker, so the next drop arms a fresh drain. */
static void scr_async_prom_destroy_cancel(void) {
  scr_async_prom_destroy_scheduled = false;
  scr_async_prom_destroy_pending = false;
  free(scr_async_prom_destroy_ids);
  scr_async_prom_destroy_ids = NULL;
  scr_async_prom_destroy_len = scr_async_prom_destroy_cap = 0;
}

static void scr_async_prom_queue_destroy(double id) {
  if (scr_async_prom_destroy_len == scr_async_prom_destroy_cap) {
    scr_async_prom_destroy_cap = scr_async_prom_destroy_cap ? scr_async_prom_destroy_cap * 2 : 4;
    scr_async_prom_destroy_ids =
        realloc(scr_async_prom_destroy_ids,
                scr_async_prom_destroy_cap * sizeof *scr_async_prom_destroy_ids);
    if (!scr_async_prom_destroy_ids) scr_oom();
  }
  scr_async_prom_destroy_ids[scr_async_prom_destroy_len++] = id;
  if (scr_async_prom_destroy_scheduled) return;
  scr_async_prom_destroy_scheduled = true;
  scr_async_prom_destroy_arm();
}

static void scr_async_prom_teardown(void) {
  free(scr_async_proms);
  scr_async_proms = NULL;
  scr_async_proms_cap = scr_async_proms_len = scr_async_proms_used = 0;
  /* Ids queued behind a drain that this exit never reaches go with it. */
  scr_async_prom_destroy_cancel();
}

static ScrAsyncPromEntry *scr_async_prom_find(const ScrPromise *p) {
  if (scr_async_proms_cap == 0) return NULL;
  size_t at = scr_async_prom_home(p);
  /* Bounded by the capacity: a table of live entries and tombstones can
   * have no empty bucket left, and an absent key is ordinary (a promise
   * created while no hook was active is not registered), so an unbounded
   * probe would wrap forever on the event-loop thread. */
  for (size_t probes = 0; probes < scr_async_proms_cap; probes++) {
    ScrAsyncPromEntry *e = &scr_async_proms[at];
    if (e->key == p) return e;
    if (e->key == NULL) return NULL;
    at = (at + 1) & (scr_async_proms_cap - 1);
  }
  return NULL;
}

static void scr_async_prom_insert(ScrPromise *p, double id, double trigger) {
  if ((scr_async_proms_used + 1) * 4 >= scr_async_proms_cap * 3) {
    size_t cap = scr_async_proms_cap ? scr_async_proms_cap * 2 : 64;
    ScrAsyncPromEntry *grown = calloc(cap, sizeof *grown);
    if (!grown) scr_oom();
    for (size_t i = 0; i < scr_async_proms_cap; i++) {
      ScrAsyncPromEntry *old = &scr_async_proms[i];
      if (old->key == NULL || old->key == SCR_PROM_TOMBSTONE) continue;
      /* The table is being rehashed INTO the new capacity: hashing with the
       * old one would place entries where the new mask cannot find them. */
      size_t at = scr_async_prom_home_cap(old->key, cap);
      while (grown[at].key != NULL) at = (at + 1) & (cap - 1);
      grown[at] = *old;
    }
    free(scr_async_proms);
    scr_async_proms = grown;
    scr_async_proms_cap = cap;
    /* The rehash dropped every tombstone: only live entries were moved. */
    scr_async_proms_used = scr_async_proms_len;
    if (scr_async_proms_len == 0 && scr_async_proms_cap != 0) scr_atexit(scr_async_prom_teardown);
  }
  size_t at = scr_async_prom_home(p);
  while (scr_async_proms[at].key != NULL && scr_async_proms[at].key != SCR_PROM_TOMBSTONE)
    at = (at + 1) & (scr_async_proms_cap - 1);
  /* A tombstone is a reusable slot; a never-used one adds to the walked
   * slots. */
  if (scr_async_proms[at].key == NULL) scr_async_proms_used++;
  scr_async_proms[at].key = p;
  scr_async_proms[at].id = id;
  scr_async_proms[at].trigger = trigger;
  scr_async_proms[at].resolved = false;
  scr_async_proms_len++;
}

static void scr_async_prom_init(ScrPromise *p) {
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops == NULL) return;
  double id = scr_async_next_id();
  double trigger = scr_async_exec_id_value;
  scr_async_prom_insert(p, id, trigger);
  if (ops->init != NULL) {
    ScrDyn *resource = ops->box_promise != NULL ? ops->box_promise(p) : NULL;
    ops->init(id, "PROMISE", 7, trigger, resource);
    scr_dyn_release(resource);
  }
}

static void scr_async_prom_settled(ScrPromise *p) {
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops == NULL) return;
  ScrAsyncPromEntry *e = scr_async_prom_find(p);
  if (e == NULL || e->resolved) return;
  e->resolved = true;
  if (ops->promise_resolve != NULL) ops->promise_resolve(e->id);
}

/* The execution pair a promise resource's callbacks run under: entered
 * around the reaction job or the fiber resume a settlement wakes, so
 * executionAsyncId() inside an awaited continuation is the promise's id,
 * as in Node. */
typedef struct {
  ScrAsyncExecState prev;
  double id;
  bool tracked;
} ScrAsyncPromScope;

static ScrAsyncPromScope scr_async_prom_scope_enter(ScrPromise *p) {
  ScrAsyncPromScope scope = {{0, 0, NULL, NULL}, 0, false};
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops == NULL) return scope;
  ScrAsyncPromEntry *e = scr_async_prom_find(p);
  if (e == NULL) return scope;
  scope.prev = scr_async_exec_enter(e->id, e->trigger);
  scope.id = e->id;
  scope.tracked = true;
  scr_async_exec_promise_value = p;
  if (ops->before != NULL) ops->before(e->id);
  return scope;
}

static ScrAsyncPromCapture scr_async_prom_scope_capture(const ScrPromise *p) {
  ScrAsyncPromCapture captured = {0, 0, false};
  if (scr_async_hook_ops == NULL) return captured;
  ScrAsyncPromEntry *e = scr_async_prom_find(p);
  if (e == NULL) return captured;
  captured.id = e->id;
  captured.trigger = e->trigger;
  captured.tracked = true;
  return captured;
}

static ScrAsyncPromScope scr_async_prom_scope_enter_captured(ScrAsyncPromCapture captured) {
  ScrAsyncPromScope scope = {{0, 0, NULL, NULL}, 0, false};
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops == NULL || !captured.tracked) return scope;
  scope.prev = scr_async_exec_enter(captured.id, captured.trigger);
  scope.id = captured.id;
  scope.tracked = true;
  if (ops->before != NULL) ops->before(captured.id);
  return scope;
}

static void scr_async_prom_scope_leave(ScrAsyncPromScope scope) {
  if (!scope.tracked) return;
  const ScrAsyncHookOps *ops = scr_async_hook_ops;
  if (ops != NULL && ops->after != NULL) ops->after(scope.id);
  scr_async_exec_leave(scope.prev);
}

/* The end of a tracked promise's native lifetime: its last reference went
 * (scr_promise_release) or the collector reclaimed it (scr_promise_gcfree).
 * The entry leaves the table here, so an address handed to a new promise
 * cannot answer this one's id, and the id it carried is queued for the
 * destroy that closes it. Tombstoning first is also the double-destroy
 * guard: the second drop this promise could see (the collector freeing what
 * a release already dropped) finds no entry and queues nothing. */
static void scr_async_prom_dropped(ScrPromise *p) {
  if (scr_async_hook_ops == NULL) return;
  ScrAsyncPromEntry *e = scr_async_prom_find(p);
  if (e == NULL) return;
  const double id = e->id;
  e->key = SCR_PROM_TOMBSTONE;
  if (scr_async_proms_len > 0) scr_async_proms_len--;
  scr_async_prom_queue_destroy(id);
}

/* ── AsyncLocalStorage (node:async_hooks) ─────────────────────────────
 * Stores are process-lived ids; the CONTEXT is an immutable refcounted
 * snapshot of (store id → dyn value) entries. One ACTIVE SLOT pointer
 * (the exc-cell pattern): main owns a static slot, every fiber owns its
 * own field, scr_switch repoints the active slot — so run()'s window
 * rides the fiber across awaits, and a spawned fiber INHERITS the
 * spawner's snapshot (Node's init-time capture through AsyncResource).
 * Snapshots are immutable: enter builds a fresh one (entries retained),
 * restore swaps the previous back — timer capture retains pointers. */

/* The ScrAlsCtx layout and the API over it live in scr_runtime.h /
 * scr_async_dyn.c (gated — the size-class stance); this always-linked
 * core keeps only what the fiber machinery and the test runner touch: the
 * active slot, the snapshot RC pair, enter/restore, and the
 * switch/spawn/destroy wiring. */
static SCR_TL ScrAlsCtx *scr_als_main_slot = NULL;
#ifdef SCR_ISOLATED_TLS
SCR_TL ScrAlsCtx **scr_als_active;
ScrAlsCtx **scr_als_slot(void) {
  return scr_als_active ? scr_als_active : &scr_als_main_slot;
}
#else
ScrAlsCtx **scr_als_active = &scr_als_main_slot;
#endif

ScrAlsCtx *scr_als_ctx_retain(ScrAlsCtx *c) {
  if (c) c->rc++;
  return c;
}

/* Snapshots are collector objects: a store can hold a callback that captured a
 * resource that captured the same store, so the entry values are the snapshot's
 * traced children and the collector walks the whole loop. A collected snapshot
 * frees nothing itself — the collector already accounted for every entry
 * value. */
static SCR_TL long scr_als_ctx_live = 0;

long scr_als_live_contexts(void) { return scr_als_ctx_live; }

#ifdef SCR_RC_AUDIT
void (*scr_als_ctx_release_probe)(void) = NULL;
#endif

static void scr_als_ctx_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrAlsCtx *c = o;
  for (size_t i = 0; i < c->len; i++) visit(c->entries[i].value, ctx);
}

static void scr_als_ctx_gcfree(void *o) {
  scr_als_ctx_live--;
  scr_cyc_free(o);
}

void scr_als_ctx_release(ScrAlsCtx *c) {
  if (!c) return;
  if (--c->rc != 0) {
    scr_cyc_released(c); /* possible cycle root; may collect — c is done */
    return;
  }
  scr_cyc_dead(c);
  for (size_t i = 0; i < c->len; i++) {
    scr_dyn_release(c->entries[i].value);
#ifdef SCR_RC_AUDIT
    if (i == 0 && scr_als_ctx_release_probe != NULL) {
      void (*probe)(void) = scr_als_ctx_release_probe;
      scr_als_ctx_release_probe = NULL;
      probe();
    }
#endif
  }
  scr_als_ctx_live--;
  scr_cyc_free(c);
}

/* enterWith on the main stack lasts until that code returns to the loop,
 * so the store does not reach callbacks scheduled without it: the loop
 * clears the main slot when the main module's body returns, and an
 * enterWith inside a callback the loop runs puts a tick that clears it at
 * the front of the tick queue, so it runs as soon as that callback
 * returns. A store that an async callee's prefix or a generator step
 * enters becomes the caller's at scr_als_prefix_end and is cleared the
 * same way. */
static SCR_TL bool scr_loop_started = false;

static void scr_als_main_clear(void) {
  scr_als_ctx_release(scr_als_main_slot);
  scr_als_main_slot = NULL;
}

static void scr_next_tick_raw_first(void (*fn)(void));

/* A new store on the main slot: one a loop callback enters ends with it. */
static void scr_als_main_entered(void) {
  if (scr_loop_started) scr_next_tick_raw_first(scr_als_main_clear);
}

void scr_als_entered_with(void) {
  if (SCR_ALS_SLOT() == &scr_als_main_slot) scr_als_main_entered();
}

/* The end of an async body's synchronous prefix: its first await, or its
 * end. Node runs that prefix inside the caller's execution, so a store it
 * entered (enterWith) is still the caller's store after the call; the body
 * keeps its own copy of the context for what runs after its await. */
static void scr_als_prefix_end(ScrFiber *f) {
  ScrAlsCtx **slot = f->prefix_slot;
  if (slot == NULL) return;
  f->prefix_slot = NULL;
  if (*slot != f->als) {
    scr_als_ctx_release(*slot);
    *slot = scr_als_ctx_retain(f->als);
    if (f->als != NULL && slot == &scr_als_main_slot) scr_als_main_entered();
  }
}

/* A generator step runs in its resumer's execution, as Node runs it. A
 * fiber-backed generator switches to its own slot, so its step starts from
 * the resumer's store and a store it enters is the resumer's after the
 * step (scr_als_prefix_end on the way back); a stackless synchronous one
 * runs in the resumer's slot (scr_gen_coro_hop). An async generator's step
 * starts the same way, and after an await it continues in its own copy of
 * the context, as an async function's body does after its prefix. */
static void scr_als_step_begin(ScrFiber *f) {
  ScrAlsCtx **slot = SCR_ALS_SLOT();
  if (f->als != *slot) {
    scr_als_ctx_release(f->als);
    f->als = scr_als_ctx_retain(*slot);
  }
  f->prefix_slot = slot;
}

/* The lifetime region a new async fiber carries (ScrFiber.region). */
static inline void *scr_fiber_region_capture(void) {
  const ScrRgnFiberHooks *regions = atomic_load_explicit(&scr_region_fiber_hooks, memory_order_relaxed);
  return regions != NULL ? regions->capture() : NULL;
}

/* Fresh snapshot storage. */
ScrAlsCtx *scr_als_ctx_alloc(size_t len) {
  static ScrCycType cyc_type = {&scr_als_ctx_trace, &scr_als_ctx_gcfree, SCR_CYC_KIND_NONE};
  ScrAlsCtx *c = scr_cyc_alloc(sizeof *c + len * sizeof(ScrAlsEntry), &cyc_type);
  if (!c) scr_oom();
  c->rc = 1;
  c->len = len;
  scr_als_ctx_live++;
  return c;
}

/* Fresh snapshot with (id → value) replaced-or-appended (value borrowed,
 * retained in), installed as the active context; the PREVIOUS snapshot
 * returns (ownership moves out) for scr_als_restore. The test runner
 * enters its own entry through this too, so it lives in the core. */
ScrAlsCtx *scr_als_enter(double id, ScrDyn *value) {
  ScrAlsCtx *prev = *SCR_ALS_SLOT();
  size_t n = prev ? prev->len : 0;
  bool have = false;
  for (size_t i = 0; i < n; i++) {
    if (prev->entries[i].id == id) { have = true; break; }
  }
  ScrAlsCtx *next = scr_als_ctx_alloc(have ? n : n + 1);
  size_t w = 0;
  for (size_t i = 0; i < n; i++) {
    if (prev->entries[i].id == id) continue;
    next->entries[w].id = prev->entries[i].id;
    next->entries[w].value = scr_dyn_retain(prev->entries[i].value);
    w++;
  }
  next->entries[w].id = id;
  next->entries[w].value = scr_dyn_retain(value);
  *SCR_ALS_SLOT() = next;
  return prev; /* ownership moves to the caller */
}

void scr_als_restore(ScrAlsCtx *prev) {
  scr_als_ctx_release(*SCR_ALS_SLOT());
  *SCR_ALS_SLOT() = prev; /* ownership moves back in */
}

ScrAlsCtx *scr_als_dispatch_enter(ScrAlsCtx *ctx) {
  ScrAlsCtx **slot = SCR_ALS_SLOT();
  ScrAlsCtx *prev = *slot;
  *slot = scr_als_ctx_retain(ctx);
  return prev;
}

void scr_als_dispatch_leave(ScrAlsCtx *prev) { scr_als_restore(prev); }

ScrAlsCtx *scr_als_capture(void) { return scr_als_ctx_retain(*SCR_ALS_SLOT()); }

/* The value of `id` in the active snapshot (borrowed), or NULL. */
ScrDyn *scr_als_peek(double id) {
  const ScrAlsCtx *c = *SCR_ALS_SLOT();
  if (c) {
    for (size_t i = 0; i < c->len; i++) {
      if (c->entries[i].id == id) return c->entries[i].value;
    }
  }
  return NULL;
}

static SCR_TL ScrCtx scr_loop_ctx; /* the main stack (scheduler home) */
static SCR_TL ScrFiber *scr_current = NULL;

/* Makes `f` the current fiber and binds the state that follows it. Every
 * change of scr_current goes through here, including the manual restores a
 * spawner makes after a switch back (the switch targeted NULL, the main
 * stack): the WebAssembly unit keeps each stack's trap entries, externref
 * keeps and stack limit in a record of its own, created on that stack's
 * first entry into Wasm. */
static void scr_current_set(ScrFiber *f) {
  scr_current = f;
#ifdef SCR_WASM_FIBER_STATE
  scr_wasm_fiber_enter(f != NULL ? &f->wasm_state : NULL);
#endif
}

/* A finished fiber whose last switch went to the loop (scr_resume_fiber). */
static SCR_TL ScrFiber *scr_loop_reap = NULL;
static SCR_TL long scr_fibers_live = 0;
static SCR_TL long scr_fibers_abandoned = 0;

#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_HOST_LOOP))
static SCR_TL ScrFiber *scr_context_fibers;
static void scr_fiber_track(ScrFiber *fiber) {
  fiber->context_next = scr_context_fibers;
  fiber->context_previous = &scr_context_fibers;
  if (scr_context_fibers) scr_context_fibers->context_previous = &fiber->context_next;
  scr_context_fibers = fiber;
}
#else
static void scr_fiber_track(ScrFiber *fiber) { (void)fiber; }
#endif

long scr_abandoned_fiber_count(void) { return scr_fibers_abandoned; }

/* The running fiber's own stack mapping, for the wasm trap guard: it
 * protects the real lowest page instead of reconstructing the mapping from
 * SCR_FIBER_STACK, which stopped matching once a module evaluation body's
 * fiber got SCR_MODULE_STACK. False on a thread's own stack, inside a
 * stackless body, and where the fiber owns no mapping the runtime can name
 * (Windows fibers come with the system's own guard page). */
bool scr_fiber_native_stack(uintptr_t *low, size_t *size) {
#if !defined(_WIN32) && !defined(__wasi__)
  ScrFiber *f = scr_current;
  if (f == NULL || f->stack == NULL || f->stack_size == 0) return false;
  *low = (uintptr_t)f->stack;
  *size = f->stack_size;
  return true;
#else
  (void)low;
  (void)size;
  return false;
#endif
}

#ifdef SCR_RC_AUDIT
/* Reactions of the dynamic promise unit that are subscribed and have not
 * run (scr_async_dyn.c). Each stands where a parked fiber stood: one left
 * at loop exhaustion counts as a fiber never resumed, so the count audit
 * is skipped for it as it was for that fiber. */
SCR_TL long scr_dyn_reactions_pending = 0;
#endif

#ifdef SCR_ASAN_FIBERS
/* Deliberately abandoned fibers stay referenced for the process lifetime,
 * as their stacks do: the sanitizer lane's leak check then reports only
 * memory nothing can reach, matching the RC audit's abandoned-fiber note. */
static SCR_TL ScrFiber **scr_abandoned_fibers;
static SCR_TL size_t scr_abandoned_len, scr_abandoned_cap;
static void scr_fiber_keep_abandoned(ScrFiber *fiber) {
  if (scr_abandoned_len == scr_abandoned_cap) {
    size_t cap = scr_abandoned_cap ? scr_abandoned_cap * 2 : 8;
    ScrFiber **grown = realloc(scr_abandoned_fibers, cap * sizeof *grown);
    if (!grown) scr_oom();
    scr_abandoned_fibers = grown;
    scr_abandoned_cap = cap;
  }
  scr_abandoned_fibers[scr_abandoned_len++] = fiber;
}

/* ── leak-scan roots of an abandoned fiber ──────────────────────────────
 * A suspended fiber's stack, and a stackless generator's coroutine frame,
 * stay referenced for the process's life on purpose (see above). But
 * LeakSanitizer's reachability scan follows plain pointers only: a dynamic
 * value a live frame keeps through an object's layout slot would be
 * reported although the frame owns it, because a slot holds the cell word,
 * not the pointer. Before abandoning the fiber, name every dynamic value
 * the frame reaches for the scan (scr_lsan_immortal), walking the dynamic
 * edges the scan cannot follow. Scans the saved stack, the coroutine frame
 * and the fiber record, follows plain pointers into heap blocks, and stops
 * after a fixed budget: an abandoned frame is small, and the budget bounds
 * a pathological chain. Sanitizer lane only. */
typedef struct {
  const char *p;
  size_t words;
} ScrLsanRange;

typedef struct {
  const void **seen; /* allocation begins and dynamic values processed */
  size_t seen_cap, seen_len;
  ScrLsanRange *range;
  size_t nrange, cap_range;
  ScrDyn **dyn;
  size_t ndyn, cap_dyn;
  size_t budget; /* words left to scan */
} ScrLsanScan;

static void scr_lsan_seen_grow(ScrLsanScan *s) {
  size_t cap = s->seen_cap ? s->seen_cap * 2 : 64;
  const void **old = s->seen;
  size_t old_cap = s->seen_cap;
  const void **grown = calloc(cap, sizeof *grown);
  if (!grown) scr_oom();
  for (size_t i = 0; i < old_cap; i++) {
    const void *v = old[i];
    if (!v) continue;
    size_t j = ((uintptr_t)v >> 4) & (cap - 1);
    while (grown[j]) j = (j + 1) & (cap - 1);
    grown[j] = v;
  }
  free(old);
  s->seen = grown;
  s->seen_cap = cap;
}

/* Adds `p` to the processed set; false when it was already there. */
static bool scr_lsan_seen(ScrLsanScan *s, const void *p) {
  if ((s->seen_len + 1) * 2 > s->seen_cap) scr_lsan_seen_grow(s);
  size_t mask = s->seen_cap - 1;
  size_t i = ((uintptr_t)p >> 4) & mask;
  while (s->seen[i]) {
    if (s->seen[i] == p) return false;
    i = (i + 1) & mask;
  }
  s->seen[i] = p;
  s->seen_len++;
  return true;
}

static void scr_lsan_push_range(ScrLsanScan *s, const void *p, size_t bytes) {
  if (!p || bytes < sizeof(void *)) return;
  if (s->nrange == s->cap_range) {
    size_t cap = s->cap_range ? s->cap_range * 2 : 32;
    ScrLsanRange *grown = realloc(s->range, cap * sizeof *grown);
    if (!grown) scr_oom();
    s->range = grown;
    s->cap_range = cap;
  }
  s->range[s->nrange].p = p;
  s->range[s->nrange].words = bytes / sizeof(void *);
  s->nrange++;
}

static void scr_lsan_push_dyn(ScrLsanScan *s, ScrDyn *d) {
  if (!d || !scr_lsan_seen(s, d)) return;
  if (s->ndyn == s->cap_dyn) {
    size_t cap = s->cap_dyn ? s->cap_dyn * 2 : 32;
    ScrDyn **grown = realloc(s->dyn, cap * sizeof *grown);
    if (!grown) scr_oom();
    s->dyn = grown;
    s->cap_dyn = cap;
  }
  s->dyn[s->ndyn++] = d;
}

/* A word that lies exactly one cycle header into an allocation of at least
 * a dynamic value's size, that scr_json.c records as a node it allocated,
 * and whose own fields still look like one. */
static bool scr_lsan_is_dyn(const void *w, size_t bytes) {
  if (bytes < sizeof(ScrCycHdr) + sizeof(ScrDyn)) return false;
  /* Provenance, not the bytes at the address: a Buffer holds data the
   * program controls, and the scan dereferences what it takes for a node. */
  if (!scr_lsan_dyns_has(w)) return false;
  const ScrDyn *d = w;
  return (unsigned)d->kind <= (unsigned)SCR_DYN_PROXY && d->rc != 0;
}

static void scr_lsan_scan(ScrLsanScan *s) {
  for (;;) {
    if (s->nrange && s->budget) {
      ScrLsanRange range = s->range[--s->nrange];
      const uintptr_t *word = (const uintptr_t *)range.p;
      for (size_t i = 0; i < range.words && s->budget; i++, s->budget--) {
        /* A parked frame keeps its redzones (and any inter-local padding)
         * poisoned: reading one is exactly the fault the sanitizer is
         * there to report, and it would abort the leak scan it is part
         * of. Skip those words; the live words around them are scanned. */
        if (__asan_region_is_poisoned &&
            __asan_region_is_poisoned((char *)range.p + i * sizeof *word, sizeof *word))
          continue;
        uintptr_t w = word[i];
        if (!w) continue;
        const void *begin = __sanitizer_get_allocated_begin((const void *)w);
        if (!begin) continue;
        size_t bytes = __sanitizer_get_allocated_size(begin);
        if ((const char *)w == (const char *)begin + sizeof(ScrCycHdr)) {
          if (scr_lsan_is_dyn((const void *)w, bytes)) scr_lsan_push_dyn(s, (ScrDyn *)w);
          continue;
        }
        if ((const char *)w == (const char *)begin && scr_lsan_seen(s, begin))
          scr_lsan_push_range(s, begin, bytes);
      }
      continue;
    }
    if (!s->ndyn) break;
    ScrDyn *d = s->dyn[--s->ndyn];
    scr_lsan_immortal(d);
    /* Its own words carry plain pointers to native blocks (a handle's
     * record, a closure, a container's items and entries) that may in turn
     * hold dynamic values: scan them like any other allocation. */
    {
      const void *begin = __sanitizer_get_allocated_begin(d);
      if (begin) scr_lsan_push_range(s, begin, __sanitizer_get_allocated_size(begin));
    }
    switch (d->kind) {
    case SCR_DYN_ARR:
      for (size_t i = 0; i < d->v.arr.len; i++)
        if (!d->v.arr.presence || d->v.arr.presence[i])
          scr_lsan_push_dyn(s, d->v.arr.items[i]);
      scr_lsan_push_dyn(s, d->v.arr.properties);
      break;
    case SCR_DYN_OBJ:
      for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
        ScrDynProp e = scr_dyn_obj_prop_at(d, i);
        if (e.accessor) {
          scr_lsan_push_dyn(s, e.getter);
          scr_lsan_push_dyn(s, e.setter);
        } else scr_lsan_push_dyn(s, e.value);
      }
      break;
    case SCR_DYN_TYPED_REF: scr_lsan_push_dyn(s, d->v.typed_ref.materialized); break;
    case SCR_DYN_PROXY:
      scr_lsan_push_dyn(s, d->v.proxy.target);
      scr_lsan_push_dyn(s, d->v.proxy.handler);
      break;
    default: break;
    }
    scr_lsan_push_dyn(s, d->prototype);
    scr_lsan_push_dyn(s, d->symbol_properties);
    scr_lsan_push_dyn(s, d->symbol_keys);
  }
}

static void scr_lsan_keep_fiber_values(ScrFiber *fiber) {
  if (!__sanitizer_get_allocated_begin || !__sanitizer_get_allocated_size) return;
  ScrLsanScan s;
  memset(&s, 0, sizeof s);
  s.budget = (size_t)1 << 22; /* 32 MiB of frame/heap words */
  scr_lsan_push_range(&s, fiber, sizeof *fiber);
  if (fiber->coro) {
    const void *begin = __sanitizer_get_allocated_begin(fiber->coro);
    if (begin) scr_lsan_push_range(&s, begin, __sanitizer_get_allocated_size(begin));
  }
  scr_lsan_push_range(&s, fiber->stack, fiber->stack_size);
  scr_lsan_scan(&s);
  free(s.seen);
  free(s.range);
  free(s.dyn);
}

static SCR_TL ScrFiber *scr_stackless_fibers;
#endif

void *scr_fiber_self(void) { return scr_current; }

#ifndef __wasi__
/* LLVM's switched-resume coroutine frame begins with its resume and destroy
 * functions (what llvm.coro.resume / llvm.coro.destroy call). */
typedef void (*ScrCoroFn)(void *);
static inline void scr_coro_resume(void *handle) { ((ScrCoroFn *)handle)[0](handle); }
static inline void scr_coro_destroy(void *handle) { ((ScrCoroFn *)handle)[1](handle); }

void scr_coro_started(void *handle) {
  if (scr_current == NULL || !scr_current->stackless) {
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
    scr_trap("scriptc: internal error: coroutine started outside a stackless generator\n");
#else
    fputs("scriptc: internal error: coroutine started outside a stackless generator\n", stderr);
    abort();
#endif
  }
  scr_current->coro = handle;
}
#endif

#ifdef __wasi__
extern void scr_wasi_coro_resume(void *handle);
extern void scr_wasi_coro_destroy(void *handle);

void scr_wasi_coro_started(void *handle) {
  if (scr_current == NULL) {
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
    scr_trap("scriptc: internal error: coroutine started outside a fiber\n");
#else
    fputs("scriptc: internal error: coroutine started outside a fiber\n", stderr);
    abort();
#endif
  }
  scr_current->coro = handle;
}
#endif

/* Microtask queue: ready fibers, FIFO. */
static SCR_TL ScrFiber **scr_ready = NULL;
static SCR_TL size_t scr_ready_head = 0, scr_ready_len = 0, scr_ready_cap = 0;

#ifdef SCR_NODE_ISLANDS
/* The hosted loop (scope-B NI-3, defined below the loop hooks): once Node
 * is loaded, the runtime's queues live on Node's and this names the
 * libnode bridge that schedules them. NULL until then, and in programs
 * that never load Node. */
static SCR_TL const ScrNodeBridge *scr_loop_hosted = NULL;
/* Runtime ticks and microtasks queued on Node and not yet run: the
 * dispatch stations' yield signal (scr_loop_has_ready). */
static SCR_TL size_t scr_hosted_queued = 0;
/* The main module's evaluation promise while scr_loop_run runs (NULL: the
 * program has none). */
static SCR_TL ScrPromise *scr_loop_root = NULL;
/* The end of the check phase the loop pass is running (0: none). */
static SCR_TL size_t scr_check_end = 0;
/* Where the loop pass is, for a switch in the middle of it: the turn
 * continues at Node's poll phase after a timers or I/O phase, and a
 * microtask drain in progress finishes before the ticks. */
enum { SCR_PASS_START, SCR_PASS_IO, SCR_PASS_TIMERS, SCR_PASS_CHECK };
static SCR_TL int scr_pass_phase = SCR_PASS_START;
static SCR_TL bool scr_in_microtask = false;
static SCR_TL bool scr_hosted_continue_turn = false;
static SCR_TL bool scr_hosted_microtasks_first = false;
#define SCR_PASS_PHASE(phase) (scr_pass_phase = (phase))
#define SCR_RESUME_JOB(f) (scr_in_microtask = true, scr_resume_fiber(f), scr_in_microtask = false)
static void scr_hosted_microtask(ScrFiber *f);
/* The jobs a settlement inside one of V8's reaction jobs queued: they run
 * in that job (scr_loop_hosted_settle_begin/_run), not as microtasks of
 * their own. */
static SCR_TL ScrFiber **scr_settle_jobs = NULL;
static SCR_TL size_t scr_settle_jobs_len = 0, scr_settle_jobs_cap = 0;
static SCR_TL bool scr_settle_collect = false;
/* A microtask turn may continue in place only while the runtime's own
 * queue is the whole queue: hosted, V8's queue may hold Node's jobs. */
#define SCR_READY_IDLE() (scr_ready_len == 0 && scr_loop_hosted == NULL)
/* Node loaded inside the callback that just returned (scr_loop_host): the
 * loop pass ends there. The jobs that callback queued, and the ones the
 * switch moved, are on Node's queues, so the runtime's own queues look
 * drained although the checkpoint is not over. The pass therefore decides
 * no rejection and runs no further callback: scr_loop_run gives the rest
 * of the checkpoint to Node (scr_loop_run_hosted), which decides the
 * rejections when its queues are drained. */
#define SCR_PASS_HANDED_OVER() (scr_loop_hosted != NULL)
#else
#define SCR_READY_IDLE() (scr_ready_len == 0)
#define SCR_PASS_HANDED_OVER() false
#define SCR_PASS_PHASE(phase) ((void)0)
#define SCR_RESUME_JOB(f) scr_resume_fiber(f)
#endif

static void scr_ready_push(ScrFiber *f) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    if (scr_settle_collect) {
      if (scr_settle_jobs_len == scr_settle_jobs_cap) {
        scr_settle_jobs_cap = scr_settle_jobs_cap ? scr_settle_jobs_cap * 2 : 8;
        scr_settle_jobs = realloc(scr_settle_jobs, scr_settle_jobs_cap * sizeof *scr_settle_jobs);
        if (!scr_settle_jobs) scr_oom();
      }
      scr_settle_jobs[scr_settle_jobs_len++] = f;
      return;
    }
    scr_hosted_microtask(f);
    return;
  }
#endif
  if (scr_ready_head + scr_ready_len == scr_ready_cap) {
    if (scr_ready_len > 0) {
      memmove(scr_ready, scr_ready + scr_ready_head, scr_ready_len * sizeof *scr_ready);
    }
    scr_ready_head = 0;
    if (scr_ready_len == scr_ready_cap) {
      scr_ready_cap = scr_ready_cap ? scr_ready_cap * 2 : 16;
      scr_ready = realloc(scr_ready, scr_ready_cap * sizeof *scr_ready);
      if (!scr_ready) scr_oom();
    }
  }
  scr_ready[scr_ready_head + scr_ready_len++] = f;
}

static void scr_async_gen_job(ScrGen *g);
static void scr_async_gen_resume_ready(ScrGen *g);

/* Timer min-heap, FIFO tiebreak via sequence numbers. `id` is nonzero only
 * for setInterval entries (the clearInterval handle; setTimeout has no
 * clear surface, so plain timeouts never need one) and `repeat_ms` is the
 * interval's period — a fired interval re-enters the heap with a fresh
 * deadline and seq, so ties against later timers stay FIFO like Node's. */
typedef struct {
  double deadline_ms;
  /* The tiebreak and the turn's eligibility snapshot compare this counter
   * with `<`, so it must outlive any program's timer arming: a 32-bit
   * counter (unsigned long on Windows) would wrap, and a timer armed before
   * the wrap would read as armed by the current turn forever, blocking the
   * heap's root. Same width as the net unit's registration sequence. */
  unsigned long long seq;
  ScrClosure *cb; /* owned */
  double repeat_ms;
  unsigned long id;
  bool reffed;     /* keeps the loop alive; unref() clears it (Node semantics) */
  double delay_ms; /* the original delay — refresh() re-arms to now + this */
  ScrAsyncIds *async_ids; /* NULL unless async_hooks tracks; intervals keep it */
} ScrTimer;

static SCR_TL ScrTimer *scr_timers = NULL;
static SCR_TL size_t scr_ntimers = 0, scr_timers_cap = 0;
static SCR_TL unsigned long long scr_timer_seq = 0;
/* REF'd armed timers — the loop's timer-liveness count (an unref'd timer
 * sits in the heap and still FIRES if the loop runs for other reasons, but
 * does not by itself keep the loop alive). Kept in sync by push/pop/remove
 * and by ref/unref. */
static SCR_TL size_t scr_reffed_timers = 0;

double scr_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

static void scr_wait_async_fulfill(ScrPromise *promise, bool notified) {
  scr_promise_fulfill_str(promise,
                          scr_str_new(notified ? "ok" : "timed-out", notified ? 2 : 9));
}

static const ScrWaitAsyncHooks scr_wait_async_hooks_impl = {
    scr_promise_new, scr_promise_retain, scr_promise_release, scr_wait_async_fulfill, scr_now_ms,
};

const ScrWaitAsyncHooks *scr_wait_async_hooks = &scr_wait_async_hooks_impl;

/* The loop's sleep to its next timer when nothing else can wake it. macOS
 * gives nanosleep the timer slack of the thread's QoS class: a 5 ms sleep
 * takes about 38 ms at utility QoS and 180 ms at background QoS, which is
 * where launchd services, CI jobs among them, run. A kevent timeout keeps
 * its deadline at every QoS, as libuv's loop does. */
#if defined(__APPLE__)
/* One queue with no events for every thread that sleeps (worker loops
 * included), created on first use. */
static _Atomic int scr_sleep_kq = -1;
#endif
static void scr_loop_sleep(double wait_ms) {
  struct timespec ts = {(time_t)(wait_ms / 1000.0),
                        (long)((wait_ms - (double)((time_t)(wait_ms / 1000.0)) * 1000.0) * 1e6)};
#if defined(__APPLE__)
  int kq = atomic_load_explicit(&scr_sleep_kq, memory_order_acquire);
  if (kq < 0) {
    int created = kqueue();
    if (created >= 0) {
      (void)fcntl(created, F_SETFD, FD_CLOEXEC);
      int none = -1;
      if (atomic_compare_exchange_strong(&scr_sleep_kq, &none, created)) {
        kq = created;
      } else {
        close(created);
        kq = none;
      }
    }
  }
  if (kq >= 0) {
    /* An interrupted wait returns early, as nanosleep does. */
    struct kevent ignored;
    (void)kevent(kq, NULL, 0, &ignored, 1, &ts);
    return;
  }
#endif
  nanosleep(&ts, NULL);
}

static bool scr_timer_before(const ScrTimer *a, const ScrTimer *b) {
  if (a->deadline_ms != b->deadline_ms) return a->deadline_ms < b->deadline_ms;
  return a->seq < b->seq;
}

/* Heap slot of every handle-carrying timer (id != 0), so clear, ref,
 * unref, refresh, and hasRef find their entry without scanning the heap.
 * The scan made a server that arms and clears a timeout per request
 * quadratic in the number of live timers. Open addressing with linear
 * probing; deletion shifts the probe run back (no tombstones). Every heap
 * write goes through scr_timer_set so the slots stay exact. */
typedef struct {
  unsigned long id; /* 0 = empty */
  size_t slot;
} ScrTimerSlot;
static SCR_TL ScrTimerSlot *scr_timer_slots = NULL;
static SCR_TL size_t scr_timer_slots_cap = 0, scr_timer_slots_len = 0;

static size_t scr_timer_slot_home(unsigned long id) {
  uint64_t h = (uint64_t)id * UINT64_C(0x9E3779B97F4A7C15);
  return (size_t)(h >> 32) & (scr_timer_slots_cap - 1);
}

static size_t scr_timer_slot_find(unsigned long id) {
  if (scr_timer_slots_cap == 0) return SIZE_MAX;
  size_t mask = scr_timer_slots_cap - 1;
  for (size_t i = scr_timer_slot_home(id); scr_timer_slots[i].id != 0; i = (i + 1) & mask) {
    if (scr_timer_slots[i].id == id) return i;
  }
  return SIZE_MAX;
}

static void scr_timer_slot_put(unsigned long id, size_t slot);

static void scr_timer_slots_grow(void) {
  ScrTimerSlot *old = scr_timer_slots;
  size_t old_cap = scr_timer_slots_cap;
  scr_timer_slots_cap = old_cap ? old_cap * 2 : 64;
  scr_timer_slots = calloc(scr_timer_slots_cap, sizeof *scr_timer_slots);
  if (!scr_timer_slots) scr_oom();
  scr_timer_slots_len = 0;
  for (size_t i = 0; i < old_cap; i++) {
    if (old[i].id != 0) scr_timer_slot_put(old[i].id, old[i].slot);
  }
  free(old);
}

static void scr_timer_slot_put(unsigned long id, size_t slot) {
  if ((scr_timer_slots_len + 1) * 2 > scr_timer_slots_cap) scr_timer_slots_grow();
  size_t mask = scr_timer_slots_cap - 1;
  size_t i = scr_timer_slot_home(id);
  while (scr_timer_slots[i].id != 0 && scr_timer_slots[i].id != id) i = (i + 1) & mask;
  if (scr_timer_slots[i].id == 0) scr_timer_slots_len++;
  scr_timer_slots[i].id = id;
  scr_timer_slots[i].slot = slot;
}

static void scr_timer_slot_delete(unsigned long id) {
  if (id == 0) return;
  size_t i = scr_timer_slot_find(id);
  if (i == SIZE_MAX) return;
  size_t mask = scr_timer_slots_cap - 1;
  for (size_t j = (i + 1) & mask; scr_timer_slots[j].id != 0; j = (j + 1) & mask) {
    size_t home = scr_timer_slot_home(scr_timer_slots[j].id);
    /* Entry j stays when its home lies cyclically in (i, j]. */
    bool stays = i <= j ? (i < home && home <= j) : (i < home || home <= j);
    if (stays) continue;
    scr_timer_slots[i] = scr_timer_slots[j];
    i = j;
  }
  scr_timer_slots[i].id = 0;
  scr_timer_slots_len--;
}

static void scr_timer_set(size_t i, ScrTimer t) {
  scr_timers[i] = t;
  if (t.id != 0) scr_timer_slot_put(t.id, i);
}

static void scr_timer_swap(size_t i, size_t j) {
  ScrTimer tmp = scr_timers[i];
  scr_timer_set(i, scr_timers[j]);
  scr_timer_set(j, tmp);
}

#ifdef SCR_NODE_ISLANDS
static void scr_hosted_timer_push(ScrTimer t);
/* The hosted timer, immediate and tick operations (defined with the
 * hosted loop below). Each answers false when the handle names nothing. */
enum { SCR_HOSTED_CLEAR, SCR_HOSTED_REF, SCR_HOSTED_UNREF, SCR_HOSTED_REFRESH, SCR_HOSTED_HAS_REF };
/* A scr_loop_hosted_run kind beyond the SCR_NODE_JOB_* jobs: island code
 * cleared one of the program's timers, or immediates, by its number. Bits 8
 * and up hold the bits of the id's offset above the token's 32. */
#define SCR_HOSTED_ISLAND_CLEAR 16u
#define SCR_HOSTED_ISLAND_IMMEDIATE 8u
static bool scr_hosted_timer_op(unsigned long id, int op);
static double scr_hosted_set_immediate(ScrClosure *cb);
static bool scr_hosted_immediate_op(unsigned long id, int op);
static size_t scr_hosted_count(int kind);
static void scr_hosted_teardown(void);
#endif

static void scr_timer_push(ScrTimer t) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_timer_push(t);
    return;
  }
#endif
  if (scr_ntimers == scr_timers_cap) {
    scr_timers_cap = scr_timers_cap ? scr_timers_cap * 2 : 16;
    scr_timers = realloc(scr_timers, scr_timers_cap * sizeof *scr_timers);
    if (!scr_timers) scr_oom();
  }
  if (t.reffed) scr_reffed_timers++;
  size_t i = scr_ntimers++;
  scr_timer_set(i, t);
  while (i > 0) {
    size_t parent = (i - 1) / 2;
    if (!scr_timer_before(&scr_timers[i], &scr_timers[parent])) break;
    scr_timer_swap(i, parent);
    i = parent;
  }
}

static ScrTimer scr_timer_pop(void) {
  ScrTimer top = scr_timers[0];
  if (top.reffed && scr_reffed_timers > 0) scr_reffed_timers--;
  scr_timer_slot_delete(top.id);
  if (--scr_ntimers == 0) return top;
  scr_timer_set(0, scr_timers[scr_ntimers]);
  size_t i = 0;
  for (;;) {
    size_t l = 2 * i + 1, r = 2 * i + 2, min = i;
    if (l < scr_ntimers && scr_timer_before(&scr_timers[l], &scr_timers[min])) min = l;
    if (r < scr_ntimers && scr_timer_before(&scr_timers[r], &scr_timers[min])) min = r;
    if (min == i) break;
    scr_timer_swap(i, min);
    i = min;
  }
  return top;
}

/* Node's delay coercion (lib/internal/timers.js): NaN/negative/sub-ms
 * clamp to 1, the delay TRUNCATES to integer milliseconds (setTimeout(cb,
 * 1.8) and setTimeout(cb, 1.1) both land in the 1ms bucket, so a batch of
 * fractional delays fires in REGISTRATION order — test-timers-non-integer-
 * delay's contract), and anything past TIMEOUT_MAX (2^31-1) becomes 1. */
static double scr_timer_coerce_ms(double ms) {
  if (!(ms >= 1)) return 1;
  if (ms > 2147483647.0) return 1; /* past TIMEOUT_MAX (also +Infinity) */
  return (double)(unsigned long long)ms; /* trunc: positive, finite, in range */
}

/* The warnings Node's Timeout constructor emits for a delay it sets to 1
 * (lib/internal/timers.js): TimeoutOverflowWarning for one past
 * TIMEOUT_MAX, and, once per process each, TimeoutNegativeWarning and
 * TimeoutNaNWarning. process.emitWarning delivers them on the next tick:
 * to the 'warning' listeners and the default report when the
 * process-warning unit is linked, otherwise the default report alone. */
static SCR_TL bool scr_timer_warned_negative = false;
static SCR_TL bool scr_timer_warned_nan = false;
SCR_TL int scr_timer_mocked_apis = 0;

/* process.emitWarning's string form on the next tick: the 'warning'
 * listeners see it through the process-warning hook when that unit is
 * linked, and the default report prints it otherwise. Shared with units
 * that warn but need not link the dyn unit (the events unit's
 * experimental-feature warnings). */
static void scr_warning_string_tick(ScrClosure *self) {
  ScrStr *name = (ScrStr *)scr_box_get_ref(self->caps[0]);
  ScrStr *message = (ScrStr *)scr_box_get_ref(self->caps[1]);
  /* Node's queued doEmitWarning emits the 'warning' event, so a
   * process.emitWarning replacement installed after the warning was queued
   * does not see it: the delivery below skips the replacement. */
  scr_warning_queued_delivery = true;
  if (scr_warning_emit_hook) {
    char type[32];
    snprintf(type, sizeof type, "%.*s", (int)name->len, name->data);
    scr_warning_emit_hook(type, NULL, message);
  } else if (!scr_env_no_warnings()) {
    /* NODE_NO_WARNINGS=1 leaves out the default report, while the
     * 'warning' listeners still run (Node's onWarning rule). */
    scr_stdout_settle();
    fflush(stdout);
    fprintf(stderr, "(node:%ld) %.*s: %.*s\n", (long)scr_process_pid(), (int)name->len, name->data,
            (int)message->len, message->data);
    if (!scr_warning_trace_hint_shown) {
      scr_warning_trace_hint_shown = true;
      fputs("(Use `node --trace-warnings ...` to show where the warning was created)\n", stderr);
    }
  }
  scr_warning_queued_delivery = false;
  scr_str_release(name);
  scr_str_release(message);
}

/* Queues one process.emitWarning(message, { type }); `message` moves in. */
/* Set by the warning-replacement unit (scr_async_dyn.c) when the program
 * replaced process.emitWarning: a runtime warning then calls the program's
 * own function synchronously, as Node's internals do, so a throw reaches the
 * caller; the default emission stays on the next tick. */
bool (*scr_warning_emit_sync_hook)(const char *type, ScrStr *message) = NULL;

void scr_warning_emit_string_next_tick(const char *type, ScrStr *message) {
  if (scr_warning_emit_sync_hook != NULL && scr_warning_emit_sync_hook(type, message)) {
    scr_str_release(message);
    return;
  }
  ScrClosure *tick = scr_closure_new((void *)&scr_warning_string_tick, 2);
  tick->caps[0] = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(tick->caps[0], scr_str_new(type, strlen(type)));
  tick->caps[1] = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(tick->caps[1], message);
  scr_next_tick(tick);
}

double scr_timer_user_delay(double after, double kind) {
  if (after >= 1 && after <= 2147483647.0) return after;
  int k = (int)kind;
  /* mock.timers replaces the global function, which then builds no
   * Timeout. */
  if ((k & 3) < 2 && (scr_timer_mocked_apis & ((k & 3) == 1 ? 2 : 1))) return after;
  /* An element read past the end of a number array is undefined in Node,
   * the default delay, and reads as NaN here. */
  if (after != after && (k & 4)) return after;
  const char *type = NULL, *tail = NULL;
  if (after > 2147483647.0) {
    type = "TimeoutOverflowWarning";
    tail = " does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.";
  } else if (after < 0 && !scr_timer_warned_negative) {
    scr_timer_warned_negative = true;
    type = "TimeoutNegativeWarning";
    tail = " is a negative number.\nTimeout duration was set to 1.";
  } else if (after != after && !scr_timer_warned_nan) {
    scr_timer_warned_nan = true;
    type = "TimeoutNaNWarning";
    tail = " is not a number.\nTimeout duration was set to 1.";
  }
  if (type == NULL) return after;
  ScrStr *number = scr_num_to_string_radix_f64(after, 10);
  ScrStr *suffix = scr_str_new(tail, strlen(tail));
  ScrStr *message = scr_str_concat(number, suffix);
  scr_str_release(number);
  scr_str_release(suffix);
  scr_warning_emit_string_next_tick(type, message);
  return after;
}

void scr_set_timeout(ScrClosure *cb, double ms) {
  ms = scr_timer_coerce_ms(ms);
  ScrTimer t = {scr_now_ms() + ms, scr_timer_seq++, cb /* ownership moves in */, 0, 0, true, ms,
                scr_async_track("Timeout", 7, scr_async_kind_resource())};
  scr_timer_push(t);
}

/* ── setInterval / clearInterval ─────────────────────────────────────
 * Intervals ride the same heap: the entry carries its period and a
 * nonzero id (the compiled handle — Node's Timeout object reduced to the
 * number the fallback declarations promise). A live interval keeps the
 * loop alive exactly because it sits in the heap; clearInterval removes
 * the entry EAGERLY (a lazily-cancelled entry would hold the loop open
 * until its deadline — an interval cleared at t=0 with a one-hour period
 * must let the program exit NOW, like Node). Clearing the interval whose
 * callback is currently running (the self-clearing spinner pattern) is
 * handled by the firing pair below: the entry is out of the heap while
 * its callback runs, so the run loop re-pushes it only if the callback
 * did not clear it. */

/* The first timer and immediate id is 1 above this base, and both kinds
 * take their ids from that one sequence: a number names at most one handle,
 * whichever side created it. A program with Node islands starts the
 * sequence at 2^52, a range Node's own timer ids (async ids, counted from
 * 1) do not reach, so island code that clears a number clears the program's
 * handle or one of its own, never the other side's, and clearTimeout of an
 * Immediate (or clearImmediate of a Timeout) finds nothing to clear, as in
 * Node. */
#if defined(SCR_NODE_ISLANDS) && __SIZEOF_LONG__ >= 8
#define SCR_TIMER_ID_BASE (1UL << 52)
#else
#define SCR_TIMER_ID_BASE 0UL
#endif
static SCR_TL unsigned long scr_interval_next_id = SCR_TIMER_ID_BASE + 1;
static SCR_TL unsigned long scr_firing_id = 0; /* interval currently running */
/* The immediate whose callback is running (0 outside one). */
static SCR_TL unsigned long scr_immediate_firing = 0;
#ifdef SCR_NODE_ISLANDS
/* The handle of the timer or immediate running on the hosted loop (0
 * outside one). Kept out of the pair above: the hosted loop's timer lives
 * in Node, so clear/ref/refresh/hasRef of this id must keep routing through
 * the job table rather than the runtime's own queues. */
static SCR_TL unsigned long scr_hosted_firing = 0;
#endif

double scr_timer_running_handle(void) {
#ifdef SCR_NODE_ISLANDS
  if (scr_hosted_firing != 0) return (double)scr_hosted_firing;
#endif
  return (double)(scr_immediate_firing != 0 ? scr_immediate_firing : scr_firing_id);
}
static SCR_TL bool scr_firing_cleared = false;
static SCR_TL bool scr_firing_reffed = true;  /* the running interval's ref state */
static SCR_TL bool scr_firing_refresh = false; /* refresh() called mid-callback */

/* Removes heap entry i (swap-with-last, then sift whichever way the moved
 * entry needs). */
static void scr_timer_remove_at(size_t i) {
  if (scr_timers[i].reffed && scr_reffed_timers > 0) scr_reffed_timers--;
  scr_timer_slot_delete(scr_timers[i].id);
  if (i >= --scr_ntimers) return;
  scr_timer_set(i, scr_timers[scr_ntimers]);
  /* Sift up if the moved entry beats its parent, else sift down. */
  while (i > 0) {
    size_t parent = (i - 1) / 2;
    if (!scr_timer_before(&scr_timers[i], &scr_timers[parent])) break;
    scr_timer_swap(i, parent);
    i = parent;
  }
  for (;;) {
    size_t l = 2 * i + 1, r = 2 * i + 2, min = i;
    if (l < scr_ntimers && scr_timer_before(&scr_timers[l], &scr_timers[min])) min = l;
    if (r < scr_ntimers && scr_timer_before(&scr_timers[r], &scr_timers[min])) min = r;
    if (min == i) break;
    scr_timer_swap(i, min);
    i = min;
  }
}

double scr_set_interval(ScrClosure *cb, double ms) {
  ms = scr_timer_coerce_ms(ms); /* Node's clamp-and-trunc, like setTimeout */
  unsigned long id = scr_interval_next_id++;
  ScrTimer t = {scr_now_ms() + ms, scr_timer_seq++, cb /* ownership moves in */, ms, id, true, ms,
                scr_async_track("Timeout", 7, scr_async_kind_resource())};
  scr_timer_push(t);
  return (double)id;
}

SCR_TL void (*scr_mt_abort_timeout_arm)(ScrClosure *cb, double ms) = NULL;
SCR_TL int scr_mt_wait_state = 0;

double scr_set_timeout_handle(ScrClosure *cb, double ms) {
  ms = scr_timer_coerce_ms(ms);
  unsigned long id = scr_interval_next_id++;
  ScrTimer t = {scr_now_ms() + ms, scr_timer_seq++, cb /* ownership moves in */, 0, id, true, ms,
                scr_async_track("Timeout", 7, scr_async_kind_resource())};
  scr_timer_push(t);
  return (double)id;
}

/* process.env-style timer ref bookkeeping: unref() drops a timer from the
 * loop's liveness count (it still fires if the loop runs on), ref() puts
 * it back. Node-exact for the static timer surface; NaN/0/absent handles
 * are tolerated (never a handle). The one-shot setTimeout with NO clear
 * handle (id 0) cannot be unref'd by id — the compiler routes .unref()
 * only over handle-returning timers, so id 0 never reaches here. */
static ScrTimer *scr_timer_find(unsigned long id) {
  size_t i = scr_timer_slot_find(id);
  return i == SIZE_MAX ? NULL : &scr_timers[scr_timer_slots[i].slot];
}

void scr_timer_unref(double handle) {
  if (!(handle >= 1)) return;
  unsigned long id = (unsigned long)handle;
  if (id == scr_firing_id) {
    /* Firing interval unref'ing itself: the re-arm carries the flag. */
    scr_firing_reffed = false;
    return;
  }
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_timer_op(id, SCR_HOSTED_UNREF);
    return;
  }
#endif
  ScrTimer *t = scr_timer_find(id);
  if (t && t->reffed) {
    t->reffed = false;
    if (scr_reffed_timers > 0) scr_reffed_timers--;
  }
}

void scr_timer_ref(double handle) {
  if (!(handle >= 1)) return;
  unsigned long id = (unsigned long)handle;
  if (id == scr_firing_id) {
    scr_firing_reffed = true;
    return;
  }
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_timer_op(id, SCR_HOSTED_REF);
    return;
  }
#endif
  ScrTimer *t = scr_timer_find(id);
  if (t && !t->reffed) {
    t->reffed = true;
    scr_reffed_timers++;
  }
}

/* refresh(): re-arm to now + the original delay — Node's Timeout.refresh.
 * A HEAP entry (armed timeout or interval between ticks) re-enters the
 * heap with a fresh deadline and seq (FIFO against later same-deadline
 * timers, like a brand-new timer); the timer whose callback is RUNNING
 * sets the firing flag and the loop re-arms the one-shot after the
 * callback returns (the interval re-arm already does). A one-shot that
 * fired on an earlier turn is gone — its closure released — so refresh
 * of a dead handle is a tolerated no-op (SEMANTICS: Node re-activates
 * even a fired Timeout; the compiled handle cannot). */
void scr_timer_refresh(double handle) {
  if (!(handle >= 1)) return;
  unsigned long id = (unsigned long)handle;
  if (id == scr_firing_id) {
    scr_firing_refresh = true;
    return;
  }
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_timer_op(id, SCR_HOSTED_REFRESH);
    return;
  }
#endif
  ScrTimer *found = scr_timer_find(id);
  if (found) {
    ScrTimer t = *found;
    scr_timer_remove_at((size_t)(found - scr_timers));
    t.deadline_ms = scr_now_ms() + t.delay_ms;
    t.seq = scr_timer_seq++;
    scr_timer_push(t);
  }
}

/* hasRef(): true iff the handle names a live, still-reffed timer. */
bool scr_timer_has_ref(double handle) {
  if (!(handle >= 1)) return false;
  unsigned long id = (unsigned long)handle;
  if (id == scr_firing_id) return scr_firing_reffed;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) return scr_hosted_timer_op(id, SCR_HOSTED_HAS_REF);
#endif
  ScrTimer *t = scr_timer_find(id);
  return t != NULL && t->reffed;
}

/* ── process.getActiveResourcesInfo (the loop's own bookkeeping) ──────
 * 'Timeout' per armed heap timer — plus the firing, uncleared one (Node
 * counts a Timeout as active while its callback runs, until clearTimeout
 * drops it) — and 'Immediate' per queued, unfired immediate (a FIRED
 * immediate no longer counts, Node's current answer inside the
 * callback). Resource kinds this runtime does not model as loop handles
 * (TCP wraps, FS requests, ...) are absent — SEMANTICS.md names the
 * divergence. Result +1. */
static SCR_TL size_t scr_pending_immediates; /* defined below with the queue */
ScrArr *scr_active_resources(void) {
  ScrArr *arr = scr_arr_new(SCR_ELEM_STR, 8);
  size_t timeouts = scr_ntimers + ((scr_firing_id != 0 && !scr_firing_cleared) ? 1 : 0);
#ifdef SCR_NODE_ISLANDS
  /* Hosted: the runtime's own (Node's are Node's to report). */
  size_t immediates = scr_pending_immediates;
  if (scr_loop_hosted != NULL) {
    timeouts = scr_hosted_count(0);
    immediates = scr_hosted_count(1);
  }
  for (size_t i = 0; i < timeouts; i++) scr_arr_push_ref(arr, scr_str_new("Timeout", 7));
  for (size_t i = 0; i < immediates; i++) scr_arr_push_ref(arr, scr_str_new("Immediate", 9));
#else
  for (size_t i = 0; i < timeouts; i++) scr_arr_push_ref(arr, scr_str_new("Timeout", 7));
  for (size_t i = 0; i < scr_pending_immediates; i++) scr_arr_push_ref(arr, scr_str_new("Immediate", 9));
#endif
  return arr;
}

/* ── process.nextTick (the user tick queue) ───────────────────────────
 * A FIFO of user callbacks drained BEFORE promise jobs at every loop
 * checkpoint, to joint exhaustion with them — Node's tick-then-microtask
 * order. Pending ticks are always-ready work: the loop neither sleeps
 * nor exits while any exist. Ticks scheduled from 'exit' listeners (or
 * left queued on the uncaught paths) never run — the teardown releases
 * them, like Node dropping the queue at exit. */
typedef struct ScrNtick {
  ScrClosure *cb;             /* owned; NULL for a raw C-hook entry */
  ScrFsRenameFn error_cb;     /* process-write success adapter, or NULL */
  void (*raw)(void);          /* hook when cb == NULL (stream markers) */
  /* State a raw marker owns and would release when it ran: called instead
   * when the marker is dropped, so teardown releases it too. */
  void (*raw_cancel)(void);
  ScrAsyncIds *async_ids;     /* NULL unless async_hooks tracks */
  struct ScrNtick *next;
} ScrNtick;

static SCR_TL ScrNtick *scr_nt_head = NULL;
static SCR_TL ScrNtick *scr_nt_tail = NULL;

/* Public: releases every queued tick without running it — the loop-exit
 * teardown below AND the exit-listener runner (scr_events.c) both call
 * it, because 'exit' listeners run AFTER the loop's teardown and may
 * enqueue ticks that must never run (Node) yet must not leak. */

#ifdef SCR_NODE_ISLANDS
static void scr_hosted_tick(ScrNtick *t);
#endif
static ScrClosure *scr_als_bind(ScrClosure *cb /*moves*/);

/* A tick runs with the AsyncLocalStorage context active when it was
 * queued, as Node's process.nextTick does. */
void scr_next_tick(ScrClosure *cb /*moves*/) {
  if (scr_process_exiting()) {
    scr_closure_release(cb);
    return;
  }
  ScrNtick *t = scr_mem_calloc(sizeof *t);
  if (!t) scr_oom();
  t->cb = scr_als_bind(cb);
  t->async_ids = scr_async_track("TickObject", 10, scr_async_tick_resource(t->cb));
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_tick(t);
    return;
  }
#endif
  if (scr_nt_tail) scr_nt_tail->next = t;
  else scr_nt_head = t;
  scr_nt_tail = t;
}

/* stdout/stderr write completions are Node nextTicks too, but their
 * callback receives the success `null` argument. Reuse the error-first
 * adapter ABI also used by fs.rename: emitted adapters construct the
 * program's Error | null union, and NULL selects its null arm. */
void scr_process_write_callback(ScrClosure *cb /*moves*/, ScrFsRenameFn fn) {
  ScrNtick *t = scr_mem_calloc(sizeof *t);
  if (!t) scr_oom();
  t->cb = cb;
  t->error_cb = fn;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_tick(t);
    return;
  }
#endif
  if (scr_nt_tail) scr_nt_tail->next = t;
  else scr_nt_head = t;
  scr_nt_tail = t;
}

/* A raw marker's hook, plus what to release instead when teardown drops the
 * marker before it runs (NULL: the marker owns nothing). */
void scr_next_tick_raw_owned(void (*fn)(void), void (*cancel)(void)) {
  ScrNtick *t = scr_mem_calloc(sizeof *t);
  if (!t) scr_oom();
  t->raw = fn;
  t->raw_cancel = cancel;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_tick(t);
    return;
  }
#endif
  if (scr_nt_tail) scr_nt_tail->next = t;
  else scr_nt_head = t;
  scr_nt_tail = t;
}

/* A RAW C-hook tick: the stream unit enqueues one marker per deferred
 * stream emission so those emissions interleave with user nextTicks in
 * true FIFO order — in Node they ARE nextTicks (resume_, emitReadable_,
 * endReadableNT, ...). The hook dispatches exactly one stream tick;
 * teardown just drops markers (the stream queue owns its entries). */
void scr_next_tick_raw(void (*fn)(void)) { scr_next_tick_raw_owned(fn, NULL); }

/* Arms the promise destroy drain. The ids arrive from a reference release or
 * a collector pass, where hook code must not run: on the runtime's own loop a
 * raw marker is an ordinary enqueue there, so the drain runs at the next
 * checkpoint. Hosted, process.nextTick is Node's own and Node runs a
 * TickObject's init hook inside the call, which would put user code on the
 * releasing stack; there the ids wait for the runtime's next dispatch pass
 * on Node's loop (scr_async_prom_destroy_dispatch) instead. */
static void scr_async_prom_destroy_arm(void) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_async_prom_destroy_pending = true;
    return;
  }
#endif
  scr_next_tick_raw_owned(scr_async_prom_flush_destroy, scr_async_prom_destroy_cancel);
}

#ifdef SCR_NODE_ISLANDS
/* The runtime's dispatch pass on Node's loop (scr_loop_hosted_io, which the
 * bridge runs from a libuv callback, never inside the runtime's own release
 * or collector): the point where a drain waiting on the hosted loop joins
 * Node's tick queue. The caller's checkpoint (a Node callback scope's close)
 * then runs it at once. A plain process.nextTick from a loop phase handle
 * would only queue it: with nothing but an idle referenced handle (a
 * listening server) and no timer, Node's poll would sleep with the drain
 * queued until some unrelated callback woke the loop. */
static bool scr_async_prom_destroy_dispatch(void) {
  if (!scr_async_prom_destroy_pending) return false;
  scr_async_prom_destroy_pending = false;
  scr_next_tick_raw_owned(scr_async_prom_flush_destroy, scr_async_prom_destroy_cancel);
  return true;
}
#endif

/* A raw tick at the front of the queue: it runs before the ticks already
 * queued. */
static void scr_next_tick_raw_first(void (*fn)(void)) {
  ScrNtick *t = scr_mem_calloc(sizeof *t);
  if (!t) scr_oom();
  t->raw = fn;
  /* Hosted, Node's tick queue has no front: the tick queues last. */
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_tick(t);
    return;
  }
#endif
  t->next = scr_nt_head;
  scr_nt_head = t;
  if (scr_nt_tail == NULL) scr_nt_tail = t;
}

/* Thread-local like every other piece of a script thread's loop state: the
 * queues a hook releases belong to the exiting thread, so one thread's
 * teardown must not disarm another's registration. */
SCR_TL void (*scr_raw_tick_teardown_hook)(void) = NULL;

void scr_nticks_teardown(void) {
  while (scr_nt_head != NULL) {
    ScrNtick *t = scr_nt_head;
    scr_nt_head = t->next;
    /* Take the tick out of the tail before anything below runs: releasing
     * the last reference to a tracked Promise queues a destroy marker, and a
     * stale tail would append it to the tick being freed, leaving the marker
     * off the queue and its state unreleased. */
    if (scr_nt_head == NULL) scr_nt_tail = NULL;
    scr_async_fire_cancel(t->async_ids);
    if (t->cb) {
      scr_closure_release(t->cb);
    } else if (t->raw_cancel != NULL) {
      t->raw_cancel();
    }
    scr_mem_free(t);
  }
  scr_nt_tail = NULL;
  /* A raw tick whose state the marker owns (a queue it drains) releases it
   * now: the markers never run. */
  if (scr_raw_tick_teardown_hook != NULL) scr_raw_tick_teardown_hook();
}

/* One dequeued tick (released here): its callback runs between the tracked
 * resource's hooks, which also destroy it. The runtime's own queue drain and
 * the hosted dispatch on Node's loop both run a tick this way. */
static void scr_ntick_run(ScrNtick *t) {
  ScrClosure *cb = t->cb;
  ScrFsRenameFn error_cb = t->error_cb;
  void (*raw)(void) = t->raw;
  ScrAsyncIds *async_ids = t->async_ids;
  scr_mem_free(t);
  if (cb) {
    ScrAsyncExecState async_prev = scr_async_fire_begin(async_ids);
    if (error_cb) error_cb(cb, NULL);
    else ((void (*)(ScrClosure *))cb->fn)(cb);
    scr_async_fire_end(async_ids, async_prev, true);
    scr_closure_release(cb);
  } else {
    raw();
  }
}

static void scr_immediates_teardown(void);
static SCR_TL void (**scr_check_raw)(void) = NULL;
static SCR_TL size_t scr_check_raw_head = 0, scr_check_raw_len = 0, scr_check_raw_cap = 0;
void scr_timers_teardown(void) {
#ifdef SCR_NODE_ISLANDS
  scr_hosted_teardown();
#endif
  for (size_t i = 0; i < scr_ntimers; i++) scr_closure_release(scr_timers[i].cb);
  scr_ntimers = 0;
  scr_reffed_timers = 0;
  free(scr_timer_slots);
  scr_timer_slots = NULL;
  scr_timer_slots_cap = scr_timer_slots_len = 0;
  scr_immediates_teardown();
  scr_nticks_teardown();
  free(scr_check_raw);
  scr_check_raw = NULL;
  scr_check_raw_head = scr_check_raw_len = scr_check_raw_cap = 0;
  /* Pending Atomics.waitAsync waiters hold no loop reference: Node exits
   * with their promises unresolved. */
  scr_atomics_waitasync_teardown();
}

void scr_clear_interval(double handle) {
  if (!(handle >= 1)) return; /* NaN/0/negative: never a handle; Node tolerates */
  unsigned long id = (unsigned long)handle;
  if (id == scr_firing_id) {
    scr_firing_cleared = true; /* the run loop drops the callback */
    return;
  }
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_timer_op(id, SCR_HOSTED_CLEAR);
    return;
  }
#endif
  ScrTimer *found = scr_timer_find(id);
  if (found) {
    /* Take the entry out of the heap BEFORE the destroy hook runs. The hook
     * is program code: queueing timers or immediates here reallocates or
     * reorders this storage, so neither the entry pointer nor its heap index
     * survives the call. Its owned fields move to locals first. */
    ScrClosure *cb = found->cb;
    ScrAsyncIds *async_ids = found->async_ids;
    scr_timer_remove_at((size_t)(found - scr_timers));
    scr_async_fire_cancel(async_ids);
    scr_closure_release(cb);
  }
}

void scr_set_check_raw(void (*fn)(void)) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_next_tick_raw(fn);
    return;
  }
#endif
  if (scr_check_raw_len == scr_check_raw_cap) {
    scr_check_raw_cap = scr_check_raw_cap ? scr_check_raw_cap * 2 : 4;
    scr_check_raw = realloc(scr_check_raw, scr_check_raw_cap * sizeof *scr_check_raw);
    if (!scr_check_raw) scr_oom();
  }
  scr_check_raw[scr_check_raw_len++] = fn;
}

static void scr_check_raw_flush(void) {
  const size_t end = scr_check_raw_len;
  while (scr_check_raw_head < end) {
    void (*fn)(void) = scr_check_raw[scr_check_raw_head++];
    fn();
    if (scr_check_raw_len < end) break;
  }
  if (scr_check_raw_head > scr_check_raw_len) scr_check_raw_head = scr_check_raw_len;
  const size_t remaining = scr_check_raw_len - scr_check_raw_head;
  if (remaining > 0)
    memmove(scr_check_raw, scr_check_raw + scr_check_raw_head, remaining * sizeof *scr_check_raw);
  scr_check_raw_len = remaining;
  scr_check_raw_head = 0;
}

/* ── immediates (Node's check phase) ──────────────────────────────────
 * setImmediate callbacks run once per loop turn, AFTER due timers, in
 * FIFO order — and immediates queued while the phase runs wait for the
 * NEXT turn (the phase snapshots its end index). The queue is an array
 * with a head cursor that is appended to; clearImmediate NULLs the slot in
 * place (order and indices stay stable mid-phase), and the loop reuses the
 * fired and cleared slots between phases (scr_loop_run_pass). An
 * immediate's id comes
 * from the sequence timers use, so its number never names a timeout:
 * clearTimeout of an Immediate is a no-op, like Node. */
typedef struct {
  unsigned long id;
  ScrClosure *cb; /* owned; NULL once fired or cleared */
  bool reffed;    /* keeps the loop alive; unref() clears it (Node semantics) */
  ScrAsyncIds *async_ids; /* NULL unless async_hooks tracks */
} ScrImmediate;

static SCR_TL ScrImmediate *scr_immediates = NULL;
static SCR_TL size_t scr_nimmediates = 0, scr_immediates_head = 0, scr_immediates_cap = 0;
/* Pending (queued, uncleared) immediates and the reffed subset — the
 * loop's no-sleep signal and liveness count respectively. */
static SCR_TL size_t scr_pending_immediates = 0;
static SCR_TL size_t scr_reffed_immediates = 0;

double scr_set_immediate(ScrClosure *cb) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) return scr_hosted_set_immediate(cb);
#endif
  /* The init hook runs program code and may queue immediates of its own:
   * track FIRST, then commit this entry, so the hook's entries land in
   * slots of their own (Node queues them before this one, and they run
   * first). Tracking also may grow the queue, so the capacity check must
   * follow it, not precede it. */
  ScrAsyncIds *async_ids = scr_async_track("Immediate", 9, scr_async_kind_resource());
  if (scr_nimmediates == scr_immediates_cap) {
    scr_immediates_cap = scr_immediates_cap ? scr_immediates_cap * 2 : 16;
    scr_immediates = realloc(scr_immediates, scr_immediates_cap * sizeof *scr_immediates);
    if (!scr_immediates) scr_oom();
  }
  unsigned long id = scr_interval_next_id++;
  ScrImmediate *im = &scr_immediates[scr_nimmediates++];
  im->id = id;
  im->cb = cb; /* ownership moves in */
  im->reffed = true;
  im->async_ids = async_ids;
  scr_pending_immediates++;
  scr_reffed_immediates++;
  return (double)id;
}

/* The queued, uncleared immediate of this id, searched from the newest: a
 * turn that queues an immediate and clears it, many times over (a debounce
 * re-armed at every event), finds each at the queue's end. Searched from
 * the oldest, each clear walked the slots of all those cleared before it
 * in the turn. */
static ScrImmediate *scr_immediate_find(unsigned long id) {
  for (size_t i = scr_nimmediates; i-- > scr_immediates_head;) {
    if (scr_immediates[i].id == id && scr_immediates[i].cb != NULL) return &scr_immediates[i];
  }
  return NULL;
}

void scr_clear_immediate(double handle) {
  if (!(handle >= 1)) return; /* NaN/0/negative: never a handle; Node tolerates */
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_immediate_op((unsigned long)handle, SCR_HOSTED_CLEAR);
    return;
  }
#endif
  ScrImmediate *im = scr_immediate_find((unsigned long)handle);
  if (im == NULL) return; /* already fired/cleared: no-op, like Node */
  /* The slot is cleared before the destroy hook runs: the hook is program
   * code, and queueing an immediate from it reallocates this array, so the
   * entry pointer cannot survive the call. */
  ScrClosure *cb = im->cb;
  ScrAsyncIds *async_ids = im->async_ids;
  im->cb = NULL;
  im->async_ids = NULL;
  if (scr_pending_immediates > 0) scr_pending_immediates--;
  if (im->reffed) {
    im->reffed = false;
    if (scr_reffed_immediates > 0) scr_reffed_immediates--;
  }
  scr_async_fire_cancel(async_ids);
  scr_closure_release(cb);
}

/* Immediate.unref()/ref()/hasRef(): the Timeout trio's exact story over
 * the immediate queue. A fired or cleared handle is a tolerated no-op
 * (Node's Immediate methods on a dead handle do nothing). */
void scr_immediate_unref(double handle) {
  if (!(handle >= 1)) return;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_immediate_op((unsigned long)handle, SCR_HOSTED_UNREF);
    return;
  }
#endif
  ScrImmediate *im = scr_immediate_find((unsigned long)handle);
  if (im && im->reffed) {
    im->reffed = false;
    if (scr_reffed_immediates > 0) scr_reffed_immediates--;
  }
}

void scr_immediate_ref(double handle) {
  if (!(handle >= 1)) return;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) {
    scr_hosted_immediate_op((unsigned long)handle, SCR_HOSTED_REF);
    return;
  }
#endif
  ScrImmediate *im = scr_immediate_find((unsigned long)handle);
  if (im && !im->reffed) {
    im->reffed = true;
    scr_reffed_immediates++;
  }
}

bool scr_immediate_has_ref(double handle) {
  if (!(handle >= 1)) return false;
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) return scr_hosted_immediate_op((unsigned long)handle, SCR_HOSTED_HAS_REF);
#endif
  ScrImmediate *im = scr_immediate_find((unsigned long)handle);
  return im != NULL && im->reffed;
}

/* The teardown sweep's immediate arm (called from scr_timers_teardown):
 * unref'd immediates left queued at normal loop exit never fire (Node),
 * so their closures release here or the RC audit counts them as leaks. */
static void scr_immediates_teardown(void) {
  for (size_t i = scr_immediates_head; i < scr_nimmediates; i++) {
    if (scr_immediates[i].cb != NULL) scr_closure_release(scr_immediates[i].cb);
  }
  scr_nimmediates = 0;
  scr_immediates_head = 0;
  scr_pending_immediates = 0;
  scr_reffed_immediates = 0;
}

/* Unhandled rejections: rejected promises retained here until observed. */
static SCR_TL ScrPromise **scr_maybe_unhandled = NULL;
static SCR_TL size_t scr_nunhandled = 0, scr_unhandled_cap = 0;

static void scr_track_rejection(ScrPromise *p) {
  if (scr_nunhandled == scr_unhandled_cap) {
    scr_unhandled_cap = scr_unhandled_cap ? scr_unhandled_cap * 2 : 8;
    scr_maybe_unhandled = realloc(scr_maybe_unhandled, scr_unhandled_cap * sizeof *scr_maybe_unhandled);
    if (!scr_maybe_unhandled) scr_oom();
  }
  scr_maybe_unhandled[scr_nunhandled++] = scr_promise_retain(p);
}

/* ── context switching (ASan-annotated) ───────────────────────────────── */

#ifdef SCR_ASAN_FIBERS
static SCR_TL void *scr_main_fake_stack; /* fake-stack slot for the main context */
#endif

#ifdef _WIN32
/* The current context's handle, converting the main thread to a fiber on
 * first need (SwitchToFiber requires the caller BE a fiber; the runtime is
 * single-threaded, so one lazy conversion covers the process). Also the
 * loop-home keeper: whenever main is the caller this IS scr_loop_ctx's
 * value — assigned at the conversion so parked fibers can always switch
 * back to it. The island runtime converts the same thread for Node's stack
 * (scr_node_island.c), so the thread may already be a fiber. */
static void *scr_win_self(void) {
  if (scr_loop_ctx == NULL) {
    scr_loop_ctx = IsThreadAFiber() ? GetCurrentFiber() : ConvertThreadToFiber(NULL);
    if (scr_loop_ctx == NULL) {
      fputs("scriptc: ConvertThreadToFiber failed\n", stderr);
      abort();
    }
  }
  return GetCurrentFiber();
}
#endif

#ifdef SCR_NODE_ISLANDS
/* The lowest frame of Node's stack that is still live while a fiber runs:
 * where runtime code on Node's stack (a job or host callback, however deep
 * it went) last switched to a fiber. A call into Node from that fiber runs
 * on Node's stack below it (scr_node_island.c), never over those frames.
 * 0: none. scr_node_stack_has (set when Node starts) tells Node's stack. */
uintptr_t scr_node_stack_low = 0;
bool (*scr_node_stack_has)(uintptr_t sp) = NULL;
#endif

static void scr_switch(ScrCtx *from, ScrCtx *to, ScrFiber *to_fiber) {
#ifdef SCR_ASAN_FIBERS
  ScrFiber *from_fiber = scr_current;
#endif
#ifdef SCR_NODE_ISLANDS
  uintptr_t node_low = scr_node_stack_low;
  if (to_fiber != NULL && scr_node_stack_has != NULL) {
    uintptr_t here = (uintptr_t)__builtin_frame_address(0);
    if (scr_node_stack_has(here)) scr_node_stack_low = here;
  }
#endif
  scr_current_set(to_fiber);
  scr_exc_swap_cell(to_fiber ? &to_fiber->exc : NULL);
  scr_als_active = to_fiber ? &to_fiber->als : &scr_als_main_slot;
#if !defined(_WIN32) && !defined(__wasi__)
  /* The stack guard follows the running stack. A fresh fiber starts with
   * its own; every resumed context restores the guard it saved here. */
  uintptr_t guard = scr_stack_guard;
  if (to_fiber)
    SCR_STACK_GUARD_SET(scr_stack_guard_for((uintptr_t)to_fiber->stack, to_fiber->stack_size));
#endif
#ifdef SCR_NODE_ISLANDS
  /* Leaving Node's stack keeps this frame and those above it live. */
  scr_node_island_leave_stack((uintptr_t)__builtin_frame_address(0));
#endif
#ifdef _WIN32
  /* SwitchToFiber snapshots the outgoing fiber's state inside its own
   * fiber object — `from` has nothing to record. */
  (void)from;
  SwitchToFiber(*to);
  /* Back on the stack that switched away: the guard follows the running
   * stack the way the other platforms' save/restore below does. */
  scr_stack_guard_follow_current_stack();
#elif defined(__wasi__)
  (void)from;
  (void)to;
  scr_trap("scriptc: internal error: native stack switch reached on WASI\n");
#elif defined(SCR_ASAN_FIBERS)
  /* A finished fiber leaves for the last time: a NULL slot has
   * AddressSanitizer free its fake stack, which otherwise stays mapped
   * until exit. */
  void **save = from_fiber ? (from_fiber->done ? NULL : &from_fiber->fake_stack)
                           : &scr_main_fake_stack;
  const void *bottom = to_fiber ? to_fiber->stack : NULL;
  size_t size = to_fiber ? to_fiber->stack_size : 0;
  __sanitizer_start_switch_fiber(save, bottom, size);
#ifdef SCR_FAST_CTX
  scr_ctx_swap(from, to);
#else
  swapcontext(from, to);
#endif
  /* Back in this frame: the context that saved into `save` above runs
   * again, whichever fiber `scr_current` names (a finished fiber returns
   * to its resumer with no fiber to switch to). */
  const void *old_bottom;
  size_t old_size;
  __sanitizer_finish_switch_fiber(from_fiber ? from_fiber->fake_stack : scr_main_fake_stack,
                                  &old_bottom, &old_size);
#elif defined(SCR_FAST_CTX)
  scr_ctx_swap(from, to);
#else
  swapcontext(from, to);
#endif
#if !defined(_WIN32) && !defined(__wasi__)
  SCR_STACK_GUARD_SET(guard);
#endif
#ifdef SCR_NODE_ISLANDS
  scr_node_stack_low = node_low; /* back on the stack that switched away */
#endif
}

#ifdef SCR_NODE_ISLANDS
/* A nested entry into Node (scr_node_island.c) runs on Node's stack in a
 * context of its own while the fiber that made the call stays suspended in
 * it. Runtime code that Node calls back there runs as the loop's code does:
 * no current fiber, the main exception cell and ALS slot. It may resume
 * other fibers, which saves the resumer's context in scr_loop_ctx (and,
 * under ASan, its fake stack in the main slot); those belong to whoever
 * resumed the calling fiber, so they are saved here and put back when the
 * nested entry returns, or the calling fiber's next park would return to a
 * context that no longer exists. */
typedef struct {
  ScrFiber *current;
  ScrAlsCtx **als;
  ScrCtx loop_ctx;
#ifdef SCR_ASAN_FIBERS
  void *main_fake;
#endif
} ScrNestedSave;

void *scr_loop_nested_enter(void) {
  ScrNestedSave *s = malloc(sizeof *s);
  if (s == NULL) scr_oom();
  s->current = scr_current;
  s->als = scr_als_active;
  s->loop_ctx = scr_loop_ctx;
#ifdef SCR_ASAN_FIBERS
  s->main_fake = scr_main_fake_stack;
  scr_main_fake_stack = NULL;
#endif
  scr_current_set(NULL);
  scr_exc_swap_cell(NULL);
  scr_als_active = &scr_als_main_slot;
  return s;
}

void scr_loop_nested_leave(void *save) {
  ScrNestedSave *s = save;
  scr_loop_ctx = s->loop_ctx;
#ifdef SCR_ASAN_FIBERS
  scr_main_fake_stack = s->main_fake;
#endif
  scr_current_set(s->current);
  scr_exc_swap_cell(s->current ? &s->current->exc : NULL);
  scr_als_active = s->als;
  free(s);
}
#endif

static void scr_promise_settle_wake(ScrPromise *p);

/* Copies src's settlement into a still-pending dst (payload RETAINED —
 * src can settle other destinations and still be awaited) and wakes dst's
 * waiters. A rejection consumed this way counts as HANDLED on src (a
 * combinator attached a handler, like Node's race). The Promise.race
 * same-inner-type adapter and the rejection path both land here. */
static void scr_promise_settle_from(ScrPromise *dst, ScrPromise *src) {
  if (dst->state == SCR_PROM_PENDING) {
    SCR_PROMISE_LAZY_DROP(dst);
    dst->state = src->state;
    dst->payload_kind = src->payload_kind;
    dst->f64 = src->f64;
    dst->b = src->b;
    dst->retain_fn = src->retain_fn;
    dst->release_fn = src->release_fn;
    dst->trace_fn = src->trace_fn;
    dst->payload = NULL;
    if (src->payload_kind == SCR_EXC_STR && src->payload) {
      dst->payload = scr_str_retain((ScrStr *)src->payload);
    } else if ((src->payload_kind == SCR_EXC_REF || src->payload_kind == SCR_EXC_OBJ ||
                src->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
               src->payload) {
      dst->payload = src->retain_fn(src->payload);
    }
    scr_promise_settle_wake(dst);
  }
  if (src->state != SCR_PROM_REJECTED) return;
  if (dst->identity != NULL && dst->identity == src->identity) {
    /* A view takes the tracking over from its source without handling
     * anything: the source is marked, and the cell does not count that mark
     * as a reaction (scr_promise_share_identity). */
    src->rejection_observed = true;
    src->identity->transferred = true;
    return;
  }
  /* Any other destination that takes the rejection over handles it for the
   * source. */
  scr_prom_observe(src);
}

/* The emitted same-type Promise.race adapter (see raceAdapterFor). */
void scr_promise_adapt_copy(ScrPromise *dst, ScrPromise *src) {
  scr_promise_settle_from(dst, src);
}

/* One combinator entry's reaction job. An entry DECIDES the result when
 * its settlement alone settles it — a Promise.all rejection, a
 * Promise.any fulfillment — and copies raw into the result (the first job
 * to run wins through the destination's own pending check; the entries
 * stay HANDLED from the subscription, exactly Node's subscribe-to-
 * everything behavior). Every other settlement stores through the mode's
 * helper at the entry's INPUT index (input order regardless of
 * settlement order: all's values, allSettled's records, any's reasons)
 * and counts down; the last one finishes the result — all/allSettled
 * fulfill with the array (void-element all fulfills void), any rejects
 * through its fail hook. */
static bool scr_promise_all_decides(const ScrAllState *st, const ScrPromise *src) {
  if (st->mode == SCR_COMBINE_ALL) return src->state == SCR_PROM_REJECTED;
  if (st->mode == SCR_COMBINE_ANY) return src->state == SCR_PROM_FULFILLED;
  return false;
}

static void scr_promise_all_fulfill(ScrAllState *st, ScrPromise *result) {
  if (st->mode == SCR_COMBINE_ANY) {
    st->fail(result, st->values);
  } else if (st->values) {
    scr_promise_fulfill_ref(result, scr_arr_retain(st->values), scr_arr_retain_v,
                             scr_arr_release_v, st->values->cyc ? scr_arr_trace_v : NULL);
  } else {
    scr_promise_fulfill_void(result);
  }
}

static void scr_promise_all_count(ScrAllState *st, ScrPromise *result, size_t counted) {
  st->remaining -= counted;
  if (st->remaining == 0 && result->state == SCR_PROM_PENDING) scr_promise_all_fulfill(st, result);
}

static void scr_promise_all_settle(ScrAllState *st, ScrPromise *result, size_t idx,
                                    ScrPromise *src) {
  if (scr_promise_all_decides(st, src)) {
    scr_promise_settle_from(result, src);
  } else {
    if (st->store) st->store(st->values, (double)idx, src);
    scr_promise_all_count(st, result, 1);
  }
}

static inline void scr_promise_wake_one(ScrPromise *p, ScrFiber *f) {
#ifdef SCR_WORKERS
  f->waiting = NULL;
#endif
  scr_promise_release(f->wake_promise);
  f->wake_promise = NULL;
  f->wake_capture.id = 0;
  f->wake_capture.trigger = 0;
  f->wake_capture.tracked = false;
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) {
    if (p->rc == SIZE_MAX) f->wake_capture = scr_async_prom_scope_capture(p);
    else f->wake_promise = scr_promise_retain(p);
  }
  scr_ready_push(f);
}

/* Runs one callback waiter against its settled source and drops the
 * waiter's references (its destination and countdown state). */
static void scr_promise_cb_run(struct ScrPromiseCbWaiter *cb, ScrPromise *src) {
  bool async_tracked = __builtin_expect(scr_async_hook_ops != NULL, 0);
  ScrAsyncPromScope async_scope;
  if (async_tracked) async_scope = scr_async_prom_scope_enter(src);
  if (SCR_PROMISE_IS_REACTION(cb)) {
    scr_promise_reaction_run(cb, src);
    /* The scope this waiter entered closes with it, as every other branch
     * here does: an early return left one async-hook scope open per
     * reaction. */
    if (async_tracked) scr_async_prom_scope_leave(async_scope);
    return;
  }
  if (cb->all) {
    scr_promise_all_settle(cb->all, cb->dst, cb->all_idx, src);
    scr_promise_all_state_release(cb->all);
  } else if (src->state == SCR_PROM_FULFILLED) {
    cb->adapt(cb->dst, src);
#ifdef SCR_NODE_ISLANDS
  } else if (cb->all_idx == SCR_CB_ANY) {
    cb->adapt(cb->dst, src); /* scr_promise_on_settle_sync: rejections too */
#endif
  } else {
    scr_promise_settle_from(cb->dst, src);
  }
  scr_promise_release(cb->dst);
  if (async_tracked) scr_async_prom_scope_leave(async_scope);
}

/* Queues a combinator's reaction job for a settled entry. The waiter's
 * references move into the envelope, which also retains the entry. */
static void scr_promise_cb_queue(const struct ScrPromiseCbWaiter *cb, ScrPromise *src) {
  ScrFiber *job = scr_mem_calloc(sizeof *job);
  if (!job) scr_oom();
  job->cb_job = true;
  job->cb_src = scr_promise_retain(src);
  job->cb = *cb;
  scr_ready_push(job);
}

/* Runs and frees a reaction job envelope. */
static void scr_promise_job_run(ScrFiber *f) {
  ScrPromise *src = f->cb_src;
  struct ScrPromiseCbWaiter cb = f->cb;
  scr_mem_free(f);
  if (cb.job_at != SCR_CB_BATCH) {
    scr_promise_cb_run(&cb, src);
  } else {
    if (src != NULL) scr_promise_settle_from(cb.dst, src);
    else scr_promise_all_count(cb.all, cb.dst, cb.all_idx);
    scr_promise_all_state_release(cb.all);
    scr_promise_release(cb.dst);
  }
  scr_promise_release(src);
}

static struct ScrPromiseCbWaiter *scr_promise_cb_push(ScrPromise *in) {
  if (in->ncbs == in->cbs_cap) {
    in->cbs_cap = in->cbs_cap ? in->cbs_cap * 2 : 4;
    in->cbs = realloc(in->cbs, in->cbs_cap * sizeof *in->cbs);
    if (!in->cbs) scr_oom();
  }
  return &in->cbs[in->ncbs++];
}

/* The subscription itself: a settled entry queues its reaction job now, a
 * pending one when it settles. */
static void scr_promise_cb_attach(ScrPromise *in, struct ScrPromiseCbWaiter cb) {
  if (in->state != SCR_PROM_PENDING) {
    scr_promise_cb_queue(&cb, in);
  } else {
    cb.job_at = in->nwaiters;
    *scr_promise_cb_push(in) = cb;
    scr_promise_reacted(in);
  }
}

/* A combinator subscribing to an entry: Node's `then` on the entry. The
 * entry counts as handled from here on. */
static void scr_promise_cb_subscribe(ScrPromise *in, struct ScrPromiseCbWaiter cb) {
  scr_prom_observe(in);
  scr_promise_cb_attach(in, cb);
}

void scr_promise_react(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx) {
  struct ScrPromiseCbWaiter cb = {0};
  cb.reaction = reaction;
  cb.ctx = ctx;
  scr_promise_cb_subscribe(p, cb);
}

void scr_promise_react_dyn(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx,
                           ScrDyn *traced) {
  struct ScrPromiseCbWaiter cb = {0};
  cb.reaction = reaction;
  cb.ctx = ctx;
  cb.traced = traced;
  scr_promise_cb_subscribe(p, cb);
}

void scr_promise_react_unmarked(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx) {
  struct ScrPromiseCbWaiter cb = {0};
  cb.reaction = reaction;
  cb.ctx = ctx;
  scr_promise_cb_attach(p, cb);
}

void scr_promise_react_next(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx) {
  struct ScrPromiseCbWaiter cb = {0};
  cb.reaction = reaction;
  cb.ctx = ctx;
  scr_promise_cb_queue(&cb, p);
}

/* Settlement with callback waiters: combinator jobs enter the microtask
 * queue interleaved with the waking fibers in subscription order, then
 * the conversions run in place (they settle their destinations now, so
 * those destinations' waiters queue behind this promise's).
 *
 * The callback waiters leave the promise before the first of them runs:
 * a job envelope takes over its waiter's references and a conversion
 * releases its destination, and either can reach a collection (a release
 * that leaves its object alive buffers a candidate), whose trace of this
 * promise must not name a destination whose reference is already given
 * up (unlink before release, scr_cycle.c). The waiters not yet run are
 * held by the detached list, which nothing traces, so the collector
 * counts their destinations as referenced from outside. */
static void scr_promise_settle_wake_cbs(ScrPromise *p) {
  struct ScrPromiseCbWaiter *cbs = p->cbs;
  size_t ncbs = p->ncbs;
  p->cbs = NULL;
  p->ncbs = 0;
  p->cbs_cap = 0;
  size_t w = 0;
  for (size_t i = 0; i < ncbs; i++) {
    const struct ScrPromiseCbWaiter *cb = &cbs[i];
    if (cb->job_at == SCR_CB_SYNC) continue;
    for (; w < cb->job_at && w < p->nwaiters; w++) scr_promise_wake_one(p, p->waiters[w]);
    scr_promise_cb_queue(cb, p);
  }
  for (; w < p->nwaiters; w++) scr_promise_wake_one(p, p->waiters[w]);
  p->nwaiters = 0;
  for (size_t i = 0; i < ncbs; i++) {
    if (cbs[i].job_at == SCR_CB_SYNC) scr_promise_cb_run(&cbs[i], p);
  }
  free(cbs);
}

/* Settle helpers wake waiters into the microtask queue and dispatch the
 * callback waiters. */
static void scr_promise_settle_wake(ScrPromise *p) {
  /* A promiseResolve hook runs inside the settlement and can drop the last
   * reference the program held to this promise (a reader's closed promise,
   * for one); hold it for the whole wake so the settlement below never runs
   * on a freed promise. */
  scr_promise_retain(p);
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) scr_async_prom_settled(p);
  if (p->ncbs != 0) {
    scr_promise_settle_wake_cbs(p);
  } else {
    for (size_t i = 0; i < p->nwaiters; i++) scr_promise_wake_one(p, p->waiters[i]);
    p->nwaiters = 0;
  }
  if (p->state == SCR_PROM_REJECTED) scr_track_rejection(p);
  scr_promise_release(p);
}

/* ── Promise.race ─────────────────────────────────────────────────────
 * The compiler emits: a fresh result promise, then one race_join per
 * entry. Each entry settles the result from its reaction job (first job
 * wins), one microtask turn after the entry settles or, for an entry
 * already settled, after the join. Losing entries keep their own
 * settlements (payloads are retained, not moved).
 *
 * race_add is the same callback without the job: the destination is a
 * view of the entry at another inner type (dyn boxes, typed reads of
 * dyn promises), so it settles inside the entry's own settlement. */

void scr_promise_race_join(ScrPromise *race, ScrPromise *in,
                            void (*adapt)(ScrPromise *dst, ScrPromise *src)) {
  scr_promise_cb_subscribe(
      in, (struct ScrPromiseCbWaiter){ .adapt = adapt, .dst = scr_promise_retain(race) });
}

#ifdef SCR_NODE_ISLANDS
/* Node islands (NI-5): runs `cb(in, in)` inside `in`'s settlement, for
 * fulfillments and rejections alike (a native promise's V8 representative
 * settles at the same moment, so its reactions queue where a JavaScript
 * promise's would). `in` must be pending. */
void scr_promise_on_settle_sync(ScrPromise *in, void (*cb)(ScrPromise *dst, ScrPromise *src)) {
  *scr_promise_cb_push(in) =
      (struct ScrPromiseCbWaiter){ cb, scr_promise_retain(in), NULL, SCR_CB_ANY, SCR_CB_SYNC };
  scr_promise_reacted(in);
}

/* Node islands (NI-8): a settled promise's dyn payload when the promise
 * owns a reference to it that its trace does not visit (settled without a
 * trace function), else NULL. The cross-heap analysis counts that edge. */
void *scr_promise_untraced_dyn_payload(const ScrPromise *p) {
  if ((p->payload_kind == SCR_EXC_REF || p->payload_kind == SCR_EXC_OBJ ||
       p->payload_kind == SCR_EXC_PRIMITIVE_REF) &&
      p->payload != NULL && p->trace_fn == NULL && p->release_fn == scr_dyn_release_v)
    return p->payload;
  return NULL;
}
#endif

void scr_promise_race_add(ScrPromise *race, ScrPromise *in,
                           void (*adapt)(ScrPromise *dst, ScrPromise *src)) {
  if (in->state != SCR_PROM_PENDING) {
    if (in->state == SCR_PROM_FULFILLED) adapt(race, in);
    else scr_promise_settle_from(race, in);
    return;
  }
#ifdef SCR_NODE_ISLANDS
  /* A view of an island promise nobody reacted to waits with it: the view
   * holds the promise and the adapter, and attaches at its own first
   * reaction (scr_promise_reacted). A view something already reacted to
   * (the destination of a promise being resolved) attaches now. */
  if (in->island_lazy != 0 && race->state == SCR_PROM_PENDING && race->nwaiters == 0 &&
      race->ncbs == 0 && race->island_lazy == 0) {
    race->island_lazy = SCR_LAZY_VIEW;
    race->rejection_observed = true;
    race->lazy_src = scr_promise_retain(in);
    race->lazy_adapt = adapt;
    return;
  }
#endif
  *scr_promise_cb_push(in) =
      (struct ScrPromiseCbWaiter){ .adapt = adapt, .dst = scr_promise_retain(race), .job_at = SCR_CB_SYNC };
  scr_promise_reacted(in);
}

#ifdef SCR_NODE_ISLANDS
/* A lazy view's first reaction: the attach scr_promise_race_add put off.
 * The promise it converts may have settled since through another view. */
static void scr_promise_view_attach(ScrPromise *view, ScrPromise *in,
                                    void (*adapt)(ScrPromise *dst, ScrPromise *src)) {
  if (in->state != SCR_PROM_PENDING) {
    if (in->state == SCR_PROM_FULFILLED) adapt(view, in);
    else scr_promise_settle_from(view, in);
    return;
  }
  *scr_promise_cb_push(in) =
      (struct ScrPromiseCbWaiter){ .adapt = adapt, .dst = scr_promise_retain(view), .job_at = SCR_CB_SYNC };
  scr_promise_reacted(in);
}
#endif

/* ── Promise.all / allSettled / any ───────────────────────────────────
 * The builder takes the entries in input order. Every entry subscribes a
 * countdown reaction job (Node's `then` on each entry): it runs one
 * microtask turn after the entry settles, or after its add for an entry
 * already settled, and every entry is marked handled at the subscription.
 * The jobs of entries already settled would run back to back with nothing
 * in between, so they run as one batch job: non-deciding settlements
 * store now (the array is unobservable until the result settles) and
 * count down in the job; the batch's first deciding entry in input order
 * settles the result there. A caller that queues other jobs between
 * entries flushes the batch first, so the queue keeps Node's order.
 * `values` arrives EMPTY with cap >= n (the emitted construction passes
 * the length) and is pre-sized here: every slot's zero bits are the
 * per-kind placeholder (0.0 / false / NULL), legal to overwrite through
 * the store helpers and to release. The empty input finishes immediately
 * (awaiters take the settled-await microtask hop, like Node's one-tick
 * resolve). */
__attribute__((always_inline)) static inline void scr_combine_begin(ScrCombine *c, int mode,
                                                                    size_t n, ScrArr *values,
                                                                    ScrAllStore store,
                                                                    ScrAnyFail fail) {
  c->result = scr_promise_new();
  if (values && n > 0) {
    /* Pre-size as holes. Promise settlement writes the present slots through
     * the normal setters; this also remains safe when n is sparse-sized and
     * the array intentionally has no dense allocation. */
    scr_arr_set_len(values, (double)n);
  }
  ScrAllState *st = scr_mem_alloc(sizeof *st);
  if (!st) scr_oom();
  st->rc = 1; /* the builder's reference, dropped at the end */
  st->remaining = n;
  st->values = values ? scr_arr_retain(values) : NULL;
  st->store = store;
  st->mode = mode;
  st->fail = fail;
  c->st = st;
  c->next = 0;
  c->batched = 0;
  c->decided = NULL;
  c->open = false;
}

#ifdef SCR_NODE_ISLANDS
static inline void scr_combine_flush(ScrCombine *c);
#endif

__attribute__((always_inline)) static inline void scr_combine_add(ScrCombine *c,
                                                                  ScrPromise *in) {
  ScrAllState *st = c->st;
  size_t i = c->next++;
  if (in->state == SCR_PROM_PENDING) {
#ifdef SCR_NODE_ISLANDS
    /* Subscribing to an island promise that already settled queues its
     * reaction job in V8 now: the jobs of the settled entries before it
     * come first, as in Node's iteration. */
    if (in->island_lazy != 0) scr_combine_flush(c);
#endif
    st->rc++;
    scr_promise_cb_subscribe(
        in, (struct ScrPromiseCbWaiter){ .dst = scr_promise_retain(c->result), .all = st, .all_idx = i });
    return;
  }
  scr_prom_observe(in);
  c->open = true;
  if (scr_promise_all_decides(st, in)) {
    if (c->decided == NULL) c->decided = scr_promise_retain(in);
  } else {
    if (st->store) st->store(st->values, (double)i, in);
    c->batched++;
  }
}

__attribute__((always_inline)) static inline void scr_combine_flush(ScrCombine *c) {
  if (!c->open) return;
  ScrFiber *job = scr_mem_calloc(sizeof *job);
  if (!job) scr_oom();
  c->st->rc++;
  job->cb_job = true;
  job->cb_src = c->decided; /* the reference moves in */
  job->cb = (struct ScrPromiseCbWaiter){
      .dst = scr_promise_retain(c->result), .all = c->st, .all_idx = c->batched, .job_at = SCR_CB_BATCH};
  scr_ready_push(job);
  c->decided = NULL;
  c->batched = 0;
  c->open = false;
}

__attribute__((always_inline)) static inline ScrPromise *scr_combine_end(ScrCombine *c) {
  scr_combine_flush(c);
  /* The empty input. */
  if (c->next == 0) scr_promise_all_fulfill(c->st, c->result);
  scr_promise_all_state_release(c->st);
  return c->result;
}

/* The builder for callers in other units (the dyn combinators). */
void scr_promise_combine_begin(ScrCombine *c, int mode, size_t n, ScrArr *values,
                               ScrAllStore store, ScrAnyFail fail) {
  scr_combine_begin(c, mode, n, values, store, fail);
}
void scr_promise_combine_add(ScrCombine *c, ScrPromise *in) { scr_combine_add(c, in); }
void scr_promise_combine_flush(ScrCombine *c) { scr_combine_flush(c); }
ScrPromise *scr_promise_combine_end(ScrCombine *c) { return scr_combine_end(c); }

/* One specialization per mode for the compiled Promise<T>[] combinators. */
__attribute__((always_inline)) static inline ScrPromise *
scr_promise_combine_array(int mode, ScrArr *ps, ScrArr *values, ScrAllStore store,
                          ScrAnyFail fail) {
  size_t n = ps->len;
  ScrCombine c;
  scr_combine_begin(&c, mode, n, values, store, fail);
  for (size_t i = 0; i < n; i++) {
    ScrPromise *in = (ScrPromise *)scr_arr_get_ref(ps, (double)i); /* +1 */
    scr_combine_add(&c, in);
    scr_promise_release(in);
  }
  return scr_combine_end(&c);
}

/* Promise.all: BORROWS the entries array `ps` and the pre-capacity values
 * array `values` (NULL for void elements), retains what it keeps, and
 * returns the result promise +1. */
ScrPromise *scr_promise_all(ScrArr *ps, ScrArr *values,
                             void (*store)(ScrArr *a, double i, ScrPromise *src)) {
  return scr_promise_combine_array(SCR_COMBINE_ALL, ps, values, store, NULL);
}

ScrPromise *scr_promise_all_settled(ScrArr *ps, ScrArr *values, ScrAllStore store) {
  return scr_promise_combine_array(SCR_COMBINE_ALL_SETTLED, ps, values, store, NULL);
}

ScrPromise *scr_promise_any(ScrArr *ps, ScrArr *errors, ScrAllStore store, ScrAnyFail fail) {
  return scr_promise_combine_array(SCR_COMBINE_ANY, ps, errors, store, fail);
}

/* Per-element-kind store helpers for the emitted Promise.all: write the
 * entry's fulfillment payload into the values array at its input index.
 * The payload accessors return retained/by-value (losing a reference is
 * impossible: set_* takes ownership and releases the zero placeholder). */
void scr_promise_all_store_f64(ScrArr *a, double i, ScrPromise *src) {
  scr_arr_set_f64(a, i, scr_promise_payload_f64(src));
}
void scr_promise_all_store_bool(ScrArr *a, double i, ScrPromise *src) {
  scr_arr_set_bool(a, i, scr_promise_payload_bool(src));
}
void scr_promise_all_store_str(ScrArr *a, double i, ScrPromise *src) {
  scr_arr_set_ref(a, i, scr_promise_payload_str(src));
}
void scr_promise_all_store_ref(ScrArr *a, double i, ScrPromise *src) {
  scr_arr_set_ref(a, i, scr_promise_payload_ref(src));
}

/* The entry promise itself: Promise.all's tuple form reads each fulfilled
 * entry at its own type once the combinator fulfills. */
void scr_promise_all_store_promise(ScrArr *a, double i, ScrPromise *src) {
  scr_arr_set_ref(a, i, scr_promise_retain(src));
}

/* Fulfillment payload accessors for the emitted race adapters — all
 * retained/by-value (the source keeps its settlement). */
double scr_promise_payload_f64(ScrPromise *p) { return p->f64; }
bool scr_promise_payload_bool(ScrPromise *p) { return p->b; }
ScrStr *scr_promise_payload_str(ScrPromise *p) {
  return scr_str_retain((ScrStr *)p->payload);
}
/* Thin views for the gated dyn-async TU (scr_async_dyn.c): the payload
 * KIND, whether a REF payload is a dyn value (the dyn adapters), and the
 * settled-await primitive (park/hop + rejection re-throw; true =
 * fulfilled). */
static bool scr_await_settled(ScrPromise *p); /* defined with the await family */
int scr_promise_payload_kind(const ScrPromise *p) { return (int)p->payload_kind; }
bool scr_promise_is_rejected(const ScrPromise *p) { return p->state == SCR_PROM_REJECTED; }
bool scr_promise_is_pending(const ScrPromise *p) { return p->state == SCR_PROM_PENDING; }
bool scr_promise_payload_is_dyn(const ScrPromise *p) { return p->retain_fn == scr_dyn_retain_v; }

/* Weak fallback for the gated dyn-promise unit (scr_async_dyn.c): always-linked
 * callers such as fs.cp's promise filter resolve with a checked-dynamic value,
 * and the unit's strong definition takes over whenever a program links it. */
__attribute__((weak)) void scr_dyn_promise_resolve_with(ScrPromise *target, ScrDyn *value) {
  scr_promise_fulfill_ref(target, scr_dyn_retain(value), scr_dyn_retain_v, scr_dyn_release_v,
                          scr_dyn_trace_v);
}

double scr_promise_payload_num(const ScrPromise *p) { return p->f64; }
bool scr_promise_payload_flag(const ScrPromise *p) { return p->b; }
bool scr_promise_await_settled(ScrPromise *p) { return scr_await_settled(p); }
void scr_promise_payload_release(const ScrPromise *p, void *v) { p->release_fn(v); }

void *scr_promise_payload_ref(ScrPromise *p) {
  return p->payload ? p->retain_fn(p->payload) : NULL;
}

/* MOVES a pending exception out of `cell` into `p` as its rejection payload
 * (the cell resets to NONE). Shared by fiber completion and the new-Promise
 * executor runners; callers wake waiters themselves. */
static void scr_promise_reject_from_cell(ScrPromise *p, ScrExcCell *cell) {
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_REJECTED;
  p->payload_kind = cell->kind;
  p->f64 = cell->f64;
  p->b = cell->b;
  p->payload = cell->payload;
  p->retain_fn = cell->retain_fn;
  p->release_fn = cell->release_fn;
  p->trace_fn = cell->trace_fn;
  cell->kind = SCR_EXC_NONE;
  cell->payload = NULL;
  cell->trace_fn = NULL;
  scr_exc_cell_changed();
}

static void scr_fiber_finish(ScrFiber *self) {
  if (self->gen != NULL) {
    /* Generator completion: the emitted trampoline already stored the
     * completion value (or consumed the GENRET sentinel); a real body
     * exception stays pending in this fiber's cell — the consumer-side
     * resume moves it into the resumer's cell. No promise to settle. */
    self->done = true;
    return;
  }
  ScrPromise *p = self->promise;
#ifdef SCR_CONTEXT_STOPS
  /* Checkpoint, not just test: the body may have unwound for a stop
   * request that its cell does not show yet. */
  if (scr_context_checkpoint()) {
    scr_promise_reject_from_cell(p, &self->exc);
    p->rejection_observed = true;
    self->done = true;
    return;
  }
#endif
  if (scr_exc_pending()) {
    /* The body's exception escaped: the promise rejects with the payload
     * (moved from the fiber's cell into the promise). */
    scr_promise_reject_from_cell(p, &self->exc);
  }
  /* A returned checked promise may still be resolving after its function
   * body finishes. Its resolver owns settlement and must not wake awaiters
   * until adoption completes (WASI continuations cannot park a C stack). */
  if (p->state != SCR_PROM_PENDING) scr_promise_settle_wake(p);
  self->done = true;
}

#ifdef _WIN32
static void CALLBACK scr_trampoline(void *param) {
  (void)param;
#else
static void scr_trampoline(void) {
#endif
#ifdef SCR_ASAN_FIBERS
  const void *ob;
  size_t os;
  __sanitizer_finish_switch_fiber(scr_current->fake_stack, &ob, &os);
#endif
  ScrFiber *self = scr_current;
#ifdef _WIN32
  /* A fresh fiber runs on its own stack; the guard follows it before any
   * compiled code checks it. */
  scr_stack_guard_follow_current_stack();
#endif
  self->entry(self, self->argpack);
  scr_fiber_finish(self);
  scr_als_prefix_end(self);
  /* The loop reaps the fiber that comes back to it finished, which need
   * not be the one it resumed: a fiber that continued in place for the
   * awaiters it parked (scr_await_yield) returns to the loop too. */
  if (self->gen == NULL && self->return_to == &scr_loop_ctx) scr_loop_reap = self;
  /* Dead fiber: hop back to whoever resumed us. The loop frees us. */
  scr_switch(&self->ctx, self->return_to, NULL);
  /* unreachable */
}

#ifdef SCR_FAST_CTX
/* Seeds a fresh fiber's register file so its first switch-in enters the
 * trampoline with an ABI-conforming stack. The stack itself is only
 * written at its top word, so the mapping stays lazily committed. */
static void scr_fiber_context_start(ScrFiber *f, void (*start)(void)) {
  f->stack = scr_fiber_stack_new(f->stack_size);
  uintptr_t top = ((uintptr_t)f->stack + f->stack_size) & ~(uintptr_t)15;
  memset(&f->ctx, 0, sizeof f->ctx);
#if defined(__x86_64__)
  /* The trampoline starts like a called function: rsp ≡ 8 (mod 16) with a
   * NULL return address at [rsp]; rbp = 0 ends frame-pointer unwinding. */
  void **sp = (void **)top;
  *--sp = NULL;
  f->ctx.gpr[0] = sp;
  f->ctx.gpr[7] = (void *)start;
  f->ctx.mxcsr = __builtin_ia32_stmxcsr();
  __asm__ volatile("fnstcw %0" : "=m"(f->ctx.fpcw));
#else
  f->ctx.reg[0] = (uint64_t)(uintptr_t)start;        /* x19, for scr_ctx_boot */
  f->ctx.reg[11] = (uint64_t)(uintptr_t)scr_ctx_boot; /* x30: resume address */
  f->ctx.reg[12] = (uint64_t)top;                     /* sp */
#endif
}
#elif !defined(_WIN32) && !defined(__wasi__)
/* Apple Silicon's makecontext clears all of uc_stack before installing the
 * initial registers. Passing the whole mapping eagerly commits all of it
 * (8 MiB under ASan) per call, defeating the lazy allocation above. Its
 * zero-argument startup frame only needs the top of the downward-growing
 * stack. Initialize that window, then publish the FULL stack bounds before
 * any execution or sanitizer switch. The stack top and saved SP are the
 * same as when initializing the full mapping; ordinary calls can still
 * use all of the fiber's stack.
 * See libplatform/src/ucontext/generic/makecontext.c's arm64 implementation. */
static void scr_fiber_context_start(ScrFiber *f, void (*start)(void)) {
  f->stack = scr_fiber_stack_new(f->stack_size);
  if (getcontext(&f->ctx) != 0) scr_trap("scriptc: getcontext failed\n");
  f->ctx.uc_stack.ss_sp = f->stack;
  f->ctx.uc_stack.ss_size = f->stack_size;
  f->ctx.uc_stack.ss_flags = 0;
  f->ctx.uc_link = NULL;
#if defined(__APPLE__) && defined(__aarch64__)
  const size_t bootstrap = 16 * 1024;
  f->ctx.uc_stack.ss_sp = f->stack + f->stack_size - bootstrap;
  f->ctx.uc_stack.ss_size = bootstrap;
#endif
  makecontext(&f->ctx, start, 0);
  f->ctx.uc_stack.ss_sp = f->stack;
  f->ctx.uc_stack.ss_size = f->stack_size;
}
#endif
#if !defined(_WIN32) && !defined(__wasi__)
static void scr_fiber_context_init(ScrFiber *f) { scr_fiber_context_start(f, scr_trampoline); }
#endif

/* Frees a finished fiber's execution resources (the promise release and
 * bookkeeping stay at the call sites). Windows: DeleteFiber tears down the
 * fiber object and its stack — legal here because a finished fiber has
 * switched away and can never be current again. */
static void scr_fiber_destroy(ScrFiber *f) {
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_HOST_LOOP))
  if (f->context_previous) {
    *f->context_previous = f->context_next;
    if (f->context_next) f->context_next->context_previous = f->context_previous;
  }
#endif
#ifdef SCR_ASAN_FIBERS
  if (f->stackless_previous) {
    *f->stackless_previous = f->stackless_next;
    if (f->stackless_next) f->stackless_next->stackless_previous = f->stackless_previous;
  }
#endif
#ifdef __wasi__
  if (f->coro != NULL) scr_wasi_coro_destroy(f->coro);
#else
  if (f->coro != NULL) scr_coro_destroy(f->coro);
#ifdef _WIN32
  if (!f->stackless) DeleteFiber(f->ctx);
#endif
#endif
  scr_als_ctx_release(f->als);
  scr_promise_release(f->wake_promise);
  if (f->region != NULL) atomic_load_explicit(&scr_region_fiber_hooks, memory_order_relaxed)->drop(f->region);
#ifdef SCR_WASM_FIBER_STATE
  /* The fiber can never run again: release the trap entries it kept and the
   * references they held (an abandoned fiber's record goes with its stack
   * and is never reached here). */
  scr_wasm_fiber_state_free(f->wasm_state);
#endif
#if !defined(_WIN32) && !defined(__wasi__)
  scr_fiber_stack_free(f->stack, f->stack_size);
#else
  free(f->stack);
#endif
  scr_mem_free(f);
}

#if !defined(_WIN32) && !defined(__wasi__) && !defined(SCR_WORKERS)
#define SCR_SPAWN_AWAIT 1
#endif

/* Spawns and EAGERLY runs an async body until its first suspension (JS's
 * synchronous-prefix rule). Returns the fiber's promise, +1. A non-NULL
 * `awaiter` (the current fiber, SCR_SPAWN_AWAIT only) awaits that promise
 * immediately: the child saves into and returns to the awaiter's own
 * context, so a child suspension can park the awaiter and switch past
 * it (scr_fiber_park_awaiters). The promise is retained before the child
 * runs, as the child may then finish and be reaped by the loop before the
 * awaiter resumes. */
static ScrPromise *scr_async_spawn_impl(void (*entry)(ScrFiber *, void *), void *argpack,
                                        ScrFiber *awaiter, size_t stack_size) {
  ScrFiber *f = scr_mem_calloc(sizeof *f);
  if (!f) scr_oom();
  scr_fiber_track(f);
  f->promise = scr_promise_new();
  f->entry = entry;
  f->argpack = argpack;
  f->stack_size = stack_size;
  /* AsyncLocalStorage: the child runs in the SPAWNER's context (Node's
   * init-time capture); snapshots are immutable, so a retain suffices. */
  f->als = scr_als_ctx_retain(*SCR_ALS_SLOT());
  f->prefix_slot = SCR_ALS_SLOT();
  f->region = scr_fiber_region_capture();
  scr_fibers_live++;

#ifdef _WIN32
  /* Commit one page initially; Windows commits further pages as the stack
   * grows. An ordinary fiber keeps the executable's stack reserve, as with
   * CreateFiber; a module evaluation body's fiber asks for SCR_MODULE_STACK,
   * the process stack budget its synchronous import graph needs. */
  ScrCtx here = scr_win_self();
  const SIZE_T reserve = stack_size == SCR_MODULE_STACK ? (SIZE_T)SCR_MODULE_STACK : 0;
  f->ctx = CreateFiberEx(4096, reserve, 0, scr_trampoline, NULL);
  if (f->ctx == NULL) scr_oom();
#elif defined(__wasi__)
  (void)awaiter;
  ScrFiber *spawner = scr_current;
  ScrAlsCtx **spawner_slot = scr_als_active;
  scr_current_set(f);
  scr_exc_swap_cell(&f->exc);
  scr_als_active = &f->als;
  entry(f, argpack); /* eager prefix; returns at suspend/final suspend */
  scr_als_prefix_end(f);
  scr_current_set(spawner);
  scr_exc_swap_cell(spawner ? &spawner->exc : NULL);
  scr_als_active = spawner_slot;
  ScrPromise *result = scr_promise_retain(f->promise);
  if (f->done) {
    scr_promise_release(f->promise);
    scr_fiber_destroy(f);
    scr_fibers_live--;
  }
  return result;
#else
  scr_fiber_context_init(f);

  ScrCtx here;
#endif
#ifndef __wasi__
  ScrCtx *home = &here;
  ScrPromise *awaited = NULL;
#ifdef SCR_SPAWN_AWAIT
  if (awaiter != NULL) {
    f->awaiter = awaiter;
    awaiter->await_parked = false;
    home = &awaiter->ctx;
    awaited = scr_promise_retain(f->promise);
  }
#else
  (void)awaiter;
#endif
  f->return_to = home;
  ScrFiber *spawner = scr_current;
  ScrAlsCtx **spawner_slot = scr_als_active;
  scr_switch(home, &f->ctx, f);
  /* back: the fiber suspended or finished. The switch back targeted NULL
   * (the child doesn't know who spawned it), which pointed both the current
   * fiber AND the exception machinery at main — restore the spawner's cell
   * too, or a fiber that eagerly spawned another keeps throwing/catching
   * against main's cell and completes with its own cell empty (a phantom
   * `undefined` rejection while the real payload leaks). */
  scr_current_set(spawner);
  scr_exc_swap_cell(spawner ? &spawner->exc : NULL);
  scr_als_active = spawner_slot;
  if (awaited != NULL) {
    /* Parked by the child: the loop owns (and may have reaped) it. */
    if (awaiter->await_parked) return awaited;
    f->awaiter = NULL;
  }
  ScrPromise *result = awaited != NULL ? awaited : scr_promise_retain(f->promise);
  if (f->done) {
    scr_promise_release(f->promise);
    scr_fiber_destroy(f);
    scr_fibers_live--;
  }
  return result;
#endif
}

ScrPromise *scr_async_spawn(void (*entry)(ScrFiber *, void *), void *argpack) {
  return scr_async_spawn_impl(entry, argpack, NULL, SCR_FIBER_STACK);
}

ScrPromise *scr_async_spawn_module(void (*entry)(ScrFiber *, void *), void *argpack) {
  return scr_async_spawn_impl(entry, argpack, NULL, SCR_MODULE_STACK);
}

#ifndef __wasi__
/* ── stackless async functions ────────────────────────────────────────
 * The compiler lowers an async body that suspends only at its own awaits
 * to an LLVM switched coroutine (scr_async.h). Its fiber is a scheduler
 * envelope without a stack or saved context: the eager prefix runs on the
 * spawner's stack (the WASI spawn's shape), and every later step runs on
 * the loop's (scr_resume_fiber). The exception cell, AsyncLocalStorage
 * context, and Error.stack chain swap exactly as a fiber switch swaps them,
 * and the promise settles and wakes its waiters through the same paths. */
#ifndef _WIN32
/* The stack a nest of eager prefixes leaves above the running stack's
 * guard before the next prefix moves to a fresh stack. Each fiber of the
 * stackful form brought its own stack, so an async recursion as deep as
 * memory allows keeps working; between moves the stack guard (with its
 * reserve below the guard) still covers synchronous recursion. */
#define SCR_STACKLESS_PREFIX_ROOM ((uintptr_t)64 << 10)

static SCR_TL struct {
  ScrFiber *body;
  void (*entry)(ScrFiber *, void *);
  void *argpack;
} scr_prefix_call;

/* Runs on the carrier's fresh stack: the body's prefix as the body's own
 * fiber, then back to the spawner, which frees the stack. */
static void scr_prefix_trampoline(void) {
#ifdef SCR_ASAN_FIBERS
  const void *ob;
  size_t os;
  __sanitizer_finish_switch_fiber(scr_current->fake_stack, &ob, &os);
#endif
  ScrFiber *carrier = scr_current;
  ScrFiber *f = scr_prefix_call.body;
  void (*entry)(ScrFiber *, void *) = scr_prefix_call.entry;
  void *argpack = scr_prefix_call.argpack;
  scr_current_set(f);
  scr_exc_swap_cell(&f->exc);
  scr_als_active = &f->als;
  entry(f, argpack);
  scr_current_set(carrier);
  carrier->done = true; /* its stack is freed once the spawner is back */
  scr_switch(&carrier->ctx, carrier->return_to, NULL);
  /* unreachable */
}

static void scr_prefix_on_fresh_stack(ScrFiber *f, void (*entry)(ScrFiber *, void *),
                                      void *argpack) {
  ScrFiber carrier;
  memset(&carrier, 0, sizeof carrier);
  carrier.stack_size = SCR_FIBER_STACK;
  scr_fiber_context_start(&carrier, scr_prefix_trampoline);
  ScrCtx here;
  carrier.return_to = &here;
  scr_prefix_call.body = f;
  scr_prefix_call.entry = entry;
  scr_prefix_call.argpack = argpack;
  scr_switch(&here, &carrier.ctx, &carrier);
  scr_fiber_stack_free(carrier.stack, carrier.stack_size);
}
#endif

/* A directly awaited body's fiber record and its promise, one block. */
typedef struct {
  ScrFiber fiber;
  ScrPromise promise;
} ScrDirectFiber;

/* Creates a stackless body's fiber and runs its eager prefix, which
 * returns at the first suspension or the end. A direct fiber's promise is
 * embedded (immortal) or, with a hook active, a tracked heap promise. */
static ScrFiber *scr_spawn_stackless_fiber(void (*entry)(ScrFiber *, void *), void *argpack,
                                           bool direct) {
  ScrFiber *f;
  if (direct) {
    ScrDirectFiber *block = scr_mem_calloc(sizeof *block);
    if (!block) scr_oom();
    f = &block->fiber;
    f->promise = &block->promise;
    f->promise->rc = SIZE_MAX;
    f->direct = true;
    if (__builtin_expect(scr_async_hook_ops != NULL, 0)) f->promise = scr_promise_new();
  } else {
    f = scr_mem_calloc(sizeof *f);
    if (!f) scr_oom();
    f->promise = scr_promise_new();
  }
  scr_fiber_track(f);
  f->stackless = true;
  f->als = scr_als_ctx_retain(*SCR_ALS_SLOT());
  f->prefix_slot = SCR_ALS_SLOT();
  /* The lifetime region the eager prefix runs in, which every later step
   * resumes in (scr_resume_fiber), as a fiber's body does. */
  f->region = scr_fiber_region_capture();
  scr_fibers_live++;
#ifdef SCR_ASAN_FIBERS
  f->stackless_next = scr_stackless_fibers;
  f->stackless_previous = &scr_stackless_fibers;
  if (scr_stackless_fibers) scr_stackless_fibers->stackless_previous = &f->stackless_next;
  scr_stackless_fibers = f;
#endif
  ScrFiber *spawner = scr_current;
  ScrAlsCtx **spawner_slot = scr_als_active;
#ifndef _WIN32
  uintptr_t guard = scr_stack_guard;
  if (guard != 0 && (uintptr_t)__builtin_frame_address(0) < guard + SCR_STACKLESS_PREFIX_ROOM) {
    scr_prefix_on_fresh_stack(f, entry, argpack);
  } else
#endif
  {
    scr_current_set(f);
    scr_exc_swap_cell(&f->exc);
    scr_als_active = &f->als;
    entry(f, argpack); /* the eager prefix: returns at a suspension or the end */
  }
  scr_als_prefix_end(f);
  scr_current_set(spawner);
  scr_exc_swap_cell(spawner ? &spawner->exc : NULL);
  scr_als_active = spawner_slot;
  return f;
}

ScrPromise *scr_async_spawn_stackless(void (*entry)(ScrFiber *, void *), void *argpack) {
  ScrFiber *f = scr_spawn_stackless_fiber(entry, argpack, false);
  ScrPromise *result = scr_promise_retain(f->promise);
  if (f->done) {
    scr_promise_release(f->promise);
    scr_fiber_destroy(f);
    scr_fibers_live--;
  }
  return result;
}

/* A stackless body that a stackless coroutine awaits right away (the
 * compiler's direct await): its promise never escapes, so it is embedded
 * in the fiber record, which the awaiter takes the result from
 * (scr_coro_direct_*) and then destroys. */
ScrFiber *scr_async_spawn_direct(void (*entry)(ScrFiber *, void *), void *argpack) {
  return scr_spawn_stackless_fiber(entry, argpack, true);
}
#endif

static void scr_await_park(ScrPromise *p);
static void scr_promise_rethrow(ScrPromise *p);

/* `await f(...)` of a fiber-backed async f in one call (the compiler's
 * await-call entry): spawn, then await the promise, with the same turns
 * as the two steps. When the child suspends in its eager prefix, the
 * awaiter is already parked on the pending promise, so the settle wake
 * resumes it with the result and no further hop; a child that finished
 * eagerly leaves a settled promise, which the ordinary await hops on.
 * Returns the promise +1; `ok` false means the rejection was re-thrown. */

static ScrPromise *scr_async_spawn_await(void (*entry)(ScrFiber *, void *), void *argpack,
                                         bool *ok) {
#ifdef SCR_SPAWN_AWAIT
  ScrFiber *self = scr_current;
  if (self != NULL && self->gen == NULL && self->inline_depth == 0 && !self->stackless) {
    ScrPromise *p = scr_async_spawn_impl(entry, argpack, self, SCR_FIBER_STACK);
    if (self->await_parked) {
      self->await_parked = false;
      while (p->state == SCR_PROM_PENDING) scr_await_park(p);
      scr_prom_observe(p);
      if (p->state == SCR_PROM_REJECTED) {
        scr_promise_rethrow(p);
        *ok = false;
      } else {
        *ok = true;
      }
      return p;
    }
    *ok = scr_await_settled(p);
    return p;
  }
#endif
  ScrPromise *p = scr_async_spawn(entry, argpack);
  *ok = scr_await_settled(p);
  return p;
}

void scr_async_spawn_await_void(void (*entry)(ScrFiber *, void *), void *argpack) {
  bool ok;
  scr_promise_release(scr_async_spawn_await(entry, argpack, &ok));
}
double scr_async_spawn_await_f64(void (*entry)(ScrFiber *, void *), void *argpack) {
  bool ok;
  ScrPromise *p = scr_async_spawn_await(entry, argpack, &ok);
  double v = ok ? p->f64 : 0;
  scr_promise_release(p);
  return v;
}
bool scr_async_spawn_await_bool(void (*entry)(ScrFiber *, void *), void *argpack) {
  bool ok;
  ScrPromise *p = scr_async_spawn_await(entry, argpack, &ok);
  bool v = ok ? p->b : false;
  scr_promise_release(p);
  return v;
}
ScrStr *scr_async_spawn_await_str(void (*entry)(ScrFiber *, void *), void *argpack) {
  bool ok;
  ScrPromise *p = scr_async_spawn_await(entry, argpack, &ok);
  ScrStr *v = ok && p->payload ? scr_str_retain((ScrStr *)p->payload) : NULL;
  scr_promise_release(p);
  return v;
}
void *scr_async_spawn_await_ref(void (*entry)(ScrFiber *, void *), void *argpack) {
  bool ok;
  ScrPromise *p = scr_async_spawn_await(entry, argpack, &ok);
  void *v = ok && p->payload ? p->retain_fn(p->payload) : NULL;
  scr_promise_release(p);
  return v;
}

/* ── fiberless async calls ─────────────────────────────────────────────
 * An async function whose body the compiler proved can never park its
 * execution context (no await, no other suspending runtime call, directly
 * or through the functions it calls) completes synchronously on every
 * path, exactly like a fiber that never suspends: JS runs an async body
 * eagerly to its first await, and the promise settles before the call
 * returns. Running it on the caller's stack skips the fiber, its stack,
 * and two context switches while keeping every observable effect: the
 * settled promise is created and settled in the same order, rejections
 * enter the unhandled ledger through the same settle path, and the frame
 * isolates what a fresh fiber would — the Error.stack frame chain
 * (cell->stack). The AsyncLocalStorage context is the caller's throughout:
 * the whole body is the synchronous prefix Node runs in the caller's
 * execution, so a store it enters stays entered after the call
 * (scr_als_prefix_end). The caller's exception cell is clean at any call
 * (try/finally stashes in-flight exceptions), so a pending exception
 * after the body is the body's own throw. */
static void scr_inline_park_trap(void) {
  scr_trap("scriptc: internal error: fiberless async body suspended\n");
}

/* A stackless body has no stack to park: only its own emitted awaits may
 * suspend it (scr_coro_await_prepare). */
static void scr_stackless_park_trap(void) {
  scr_trap("scriptc: internal error: stackless async body parked its stack\n");
}

void scr_async_inline_enter(ScrAsyncInline *frame) {
  ScrExcCell *cell = scr_exc_current_cell();
  frame->stack = cell->stack;
  cell->stack = NULL;
  if (scr_current != NULL) scr_current->inline_depth++;
}

void scr_async_inline_exit(ScrAsyncInline *frame) {
  if (scr_current != NULL) scr_current->inline_depth--;
  scr_exc_current_cell()->stack = (ScrStackFrame *)frame->stack;
}

ScrPromise *scr_async_inline_leave(ScrAsyncInline *frame) {
  scr_async_inline_exit(frame);
  return scr_promise_new();
}

/* A runtime-authored C continuation whose first operation awaits one known
 * dependency. Native fibers can park normally. wasm32 has no resumable C
 * stack, so queue the fiber only after the dependency settles; the entry's
 * await then extracts the result without attempting a stack switch. The
 * READY queue supplies the settled-await microtask hop in both cases. */
ScrPromise *scr_async_spawn_after(ScrPromise *dependency,
                                  void (*entry)(ScrFiber *, void *),
                                  void *argpack) {
#ifndef __wasi__
  (void)dependency;
  return scr_async_spawn(entry, argpack);
#else
  ScrFiber *f = scr_mem_calloc(sizeof *f);
  if (!f) scr_oom();
  f->promise = scr_promise_new();
  f->entry = entry;
  f->argpack = argpack;
  f->als = scr_als_ctx_retain(*SCR_ALS_SLOT());
  f->region = scr_fiber_region_capture();
  scr_fibers_live++;

  if (dependency->state == SCR_PROM_PENDING) {
    scr_promise_add_waiter(dependency, f);
    scr_promise_reacted(dependency);
  } else {
    scr_ready_push(f);
  }
  return scr_promise_retain(f->promise);
#endif
}

/* Where a suspending async fiber switches to. During the eager prefix
 * under an await-call entry (awaiter set), control would return to the
 * awaiter only for it to park on this fiber's still-pending promise and
 * switch to its own resumer: park it here, for each such awaiter up the
 * chain, and switch there directly. Nothing runs in between either way. */
static ScrCtx *scr_fiber_park_awaiters(ScrFiber *self) {
  scr_als_prefix_end(self);
  ScrCtx *to = self->return_to;
#ifdef SCR_SPAWN_AWAIT
  for (ScrFiber *cur = self; cur->awaiter != NULL;) {
    ScrFiber *aw = cur->awaiter;
    cur->awaiter = NULL;
    /* The awaiter's await is its own suspension: its prefix ends here. */
    scr_als_prefix_end(aw);
    scr_promise_add_waiter(cur->promise, aw);
    aw->await_parked = true;
    to = aw->return_to;
    cur = aw;
  }
  /* Whoever resumes this fiber next (the loop) becomes its return target;
   * also right when the caller continues in place without switching. */
  self->return_to = to;
#endif
  return to;
}

/* Parks the current fiber on `p` until it settles. Only fibers await. */
static void scr_await_park(ScrPromise *p) {
  ScrFiber *self = scr_current;
  if (!self) {
    fputs("scriptc: internal error: await outside an async function\n", stderr);
    abort();
  }
  if (self->inline_depth != 0) scr_inline_park_trap();
  if (self->stackless) scr_stackless_park_trap();
  scr_promise_add_waiter(p, self);
#ifdef SCR_WORKERS
  self->waiting = p;
#endif
  scr_promise_reacted(p);
  scr_switch(&self->ctx, scr_fiber_park_awaiters(self), NULL);
#ifdef SCR_WORKERS
  /* Shutdown resumes suspended stacks without settling their dependencies.
   * Remove the borrowed waiter before the stack releases its promise. */
  if (self->waiting) {
    for (size_t i = 0; i < p->nwaiters; i++) {
      if (p->waiters[i] != self) continue;
      memmove(p->waiters + i, p->waiters + i + 1, (--p->nwaiters - i) * sizeof(*p->waiters));
      break;
    }
    self->waiting = NULL;
  }
#endif
  /* Resumed by the loop: return_to must now point at the loop's context. */
}

/* A stackless async body's await. A pending promise owns the continuation
 * through its waiter list. A settled one (or a non-promise operand) takes
 * one microtask turn on the READY queue, except where scr_await_yield
 * continues a fiber in place: resumed by the loop's drain with nothing
 * else queued, this body is the very next job either way. The WASI
 * preparation calls it for a settled promise, so both targets need it. */
static void scr_coro_hop_push(ScrFiber *self) {
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) {
    ScrPromise *hop = scr_promise_new();
    scr_promise_fulfill_void(hop);
    scr_promise_release(self->wake_promise);
    self->wake_promise = hop;
  }
  scr_ready_push(self);
}

#ifdef __wasi__
/* The emitted coroutine suspends immediately after these preparation
 * calls. Settled promises still queue one ready turn; pending promises own
 * the continuation through their waiter list. */
void scr_wasi_await_prepare(ScrFiber *self, ScrPromise *p) {
  if (p->state == SCR_PROM_PENDING) {
    scr_promise_add_waiter(p, self);
    scr_promise_reacted(p);
  } else {
    scr_coro_hop_push(self);
  }
}

void scr_wasi_await_hop_prepare(ScrFiber *self) { scr_coro_hop_push(self); }

bool scr_wasi_module_await_prepare(ScrFiber *self, ScrPromise *p) {
  if (p->state != SCR_PROM_PENDING) return false;
  scr_wasi_await_prepare(self, p);
  return true;
}

void scr_wasi_async_finish(ScrFiber *self) { scr_fiber_finish(self); }

void scr_wasi_gen_finish(ScrFiber *self) {
  if (scr_exc_genret_pending()) {
    scr_exc_clear();
    scr_gen_ret_to_out(self->gen);
  }
  scr_fiber_finish(self);
}
#else
/* A stackless generator body's final block: the native trampoline
 * epilogue (consume a GENRET unwind, promoting the parked .return value)
 * plus the fiber's completion mark. */
void scr_gen_coro_finish(ScrFiber *self) {
  if (scr_exc_genret_pending()) {
    scr_exc_clear();
    scr_gen_ret_to_out(self->gen);
  }
  scr_fiber_finish(self);
}

static bool scr_coro_hop_needed(ScrFiber *self) {
  if (self->return_to == &scr_loop_ctx && SCR_READY_IDLE() &&
      !__builtin_expect(scr_async_hook_ops != NULL, 0))
    return false;
  scr_coro_hop_push(self);
  return true;
}

bool scr_coro_await_prepare(ScrFiber *self, ScrPromise *p) {
  if (p->state == SCR_PROM_PENDING) {
    scr_promise_add_waiter(p, self);
    scr_promise_reacted(p);
    return true;
  }
  return scr_coro_hop_needed(self);
}

#ifdef SCR_CONTEXT_STOPS
/* Shutdown resumes suspended stacks without settling their dependencies
 * (scr_loop_context_shutdown). A resumed stack must leave the promise's
 * waiter list first, as a resumed fiber's park epilogue does, or a later
 * settlement would wake a fiber that is gone. */
static void scr_coro_waiter_drop(ScrPromise *p) {
  ScrFiber *self = scr_current;
  for (size_t i = 0; i < p->nwaiters; i++) {
    if (p->waiters[i] != self) continue;
    memmove(p->waiters + i, p->waiters + i + 1, (--p->nwaiters - i) * sizeof(*p->waiters));
    break;
  }
}
#endif

/* Every stackless await extraction uses this before it reads the promise:
 * a stopping worker resumed the body without settling the dependency, so
 * the body leaves the waiter list and unwinds through the termination
 * sentinel instead of trapping on a still-pending promise. */
bool scr_coro_await_abort(ScrPromise *p) {
#ifdef SCR_CONTEXT_STOPS
  if (!scr_context_checkpoint()) return false;
  scr_coro_waiter_drop(p);
  return true;
#else
  (void)p;
  return false;
#endif
}

bool scr_coro_hop_prepare(ScrFiber *self) { return scr_coro_hop_needed(self); }

/* A directly awaited body's end: its awaiter is the promise's only waiter,
 * and it observes a rejection when it takes the result, so the body wakes
 * it where the settlement would, without the unhandled-rejection ledger. */
static void scr_direct_finish(ScrFiber *self) {
  ScrPromise *p = self->promise;
  bool stopped = false;
#ifdef SCR_WORKERS
  /* A stop request rejects like the fiber epilogue does (scr_fiber_finish). */
  stopped = scr_context_checkpoint();
#endif
  if (stopped || scr_exc_pending()) scr_promise_reject_from_cell(p, &self->exc);
  if (stopped) p->rejection_observed = true;
  if (p->state == SCR_PROM_PENDING)
    scr_trap("scriptc: internal error: directly awaited body finished unsettled\n");
  self->done = true;
  if (self->direct_awaiter != NULL) scr_promise_wake_one(p, self->direct_awaiter);
}

void scr_coro_async_finish(ScrFiber *self) {
  if (self->direct) scr_direct_finish(self);
  else scr_fiber_finish(self);
}

/* Extraction after the await's suspension: the promise has settled. */
static bool scr_coro_await_settled_impl(ScrPromise *p, bool observe) {
  if (scr_coro_await_abort(p)) return false;
  if (p->state == SCR_PROM_PENDING)
    scr_trap("scriptc: internal error: resumed before awaited promise settled\n");
  if (observe) scr_prom_observe(p);
  if (p->state == SCR_PROM_REJECTED) {
    scr_promise_rethrow(p);
    return false;
  }
  return true;
}

static bool scr_coro_await_settled(ScrPromise *p) {
  return scr_coro_await_settled_impl(p, true);
}

void scr_coro_await_void(ScrPromise *p) { scr_coro_await_settled(p); }
double scr_coro_await_f64(ScrPromise *p) { return scr_coro_await_settled(p) ? p->f64 : 0; }
bool scr_coro_await_bool(ScrPromise *p) { return scr_coro_await_settled(p) ? p->b : false; }
ScrStr *scr_coro_await_str(ScrPromise *p) {
  return scr_coro_await_settled(p) && p->payload ? scr_str_retain((ScrStr *)p->payload) : NULL;
}
void *scr_coro_await_ref(ScrPromise *p) {
  return scr_coro_await_settled(p) && p->payload ? p->retain_fn(p->payload) : NULL;
}

/* The mapper's internal await: extract without marking the promise handled.
 * A rejection still re-throws into the mapper, whose own promise carries it
 * to the program. */
void scr_coro_await_void_unobserved(ScrPromise *p) {
  scr_coro_await_settled_impl(p, false);
}
double scr_coro_await_f64_unobserved(ScrPromise *p) {
  return scr_coro_await_settled_impl(p, false) ? p->f64 : 0;
}
bool scr_coro_await_bool_unobserved(ScrPromise *p) {
  return scr_coro_await_settled_impl(p, false) ? p->b : false;
}
ScrStr *scr_coro_await_str_unobserved(ScrPromise *p) {
  return scr_coro_await_settled_impl(p, false) && p->payload
             ? scr_str_retain((ScrStr *)p->payload)
             : NULL;
}
void *scr_coro_await_ref_unobserved(ScrPromise *p) {
  return scr_coro_await_settled_impl(p, false) && p->payload ? p->retain_fn(p->payload) : NULL;
}

/* A direct await of a stackless body (scr_async_spawn_direct): a body
 * still running gets the coroutine as its only awaiter, which its finish
 * wakes as a settlement wakes a promise's waiter; a finished body is a
 * settled promise, which takes one microtask turn. */
bool scr_coro_direct_prepare(ScrFiber *self, ScrFiber *callee) {
  if (!callee->done) {
    callee->direct_awaiter = self;
    return true;
  }
  return scr_coro_hop_needed(self);
}

/* The result of a finished direct body: its promise's settlement, read as
 * scr_coro_await_* reads it (a rejection re-throws), then the record goes. */
static inline void scr_direct_destroy(ScrFiber *f) {
  /* Only a rejection reason is left: values moved out, and nothing waits
   * on or shares the promise. */
  if (f->promise->payload_kind != SCR_EXC_NONE) scr_promise_release_payload(f->promise);
  scr_promise_release(f->promise);
  scr_fiber_destroy(f);
  scr_fibers_live--;
}

void scr_coro_direct_void(ScrFiber *f) {
  scr_coro_await_settled(f->promise);
  scr_direct_destroy(f);
}
double scr_coro_direct_f64(ScrFiber *f) {
  double v = scr_coro_await_settled(f->promise) ? f->promise->f64 : 0;
  scr_direct_destroy(f);
  return v;
}
bool scr_coro_direct_bool(ScrFiber *f) {
  bool v = scr_coro_await_settled(f->promise) ? f->promise->b : false;
  scr_direct_destroy(f);
  return v;
}
/* String and reference results move out of the record (+1). */
ScrStr *scr_coro_direct_str(ScrFiber *f) {
  ScrPromise *p = f->promise;
  ScrStr *v = NULL;
  if (scr_coro_await_settled(p)) {
    v = (ScrStr *)p->payload;
    p->payload = NULL;
    p->payload_kind = SCR_EXC_NONE;
  }
  scr_direct_destroy(f);
  return v;
}
void *scr_coro_direct_ref(ScrFiber *f) {
  ScrPromise *p = f->promise;
  void *v = NULL;
  if (scr_coro_await_settled(p)) {
    v = p->payload;
    p->payload = NULL;
    p->payload_kind = SCR_EXC_NONE;
  }
  scr_direct_destroy(f);
  return v;
}
#endif

/* One microtask hop: park the current fiber on the READY queue itself and
 * yield. JS's `await` ALWAYS suspends — even on an already-settled promise
 * the continuation runs as a microtask — so without this hop an awaiter of
 * a settled promise would continue synchronously inside the spawner,
 * observably earlier than Node (corpus 1428 pins the ordering). */
static void scr_await_yield(void) {
  ScrFiber *self = scr_current;
  if (!self) {
    fputs("scriptc: internal error: await outside an async function\n", stderr);
    abort();
  }
  if (self->inline_depth != 0) scr_inline_park_trap();
  if (self->stackless) scr_stackless_park_trap();
  if (self->gen != NULL) {
    scr_ready_push(self);
    scr_switch(&self->ctx, self->return_to, NULL);
    return;
  }
  /* The hop would return control to the loop's microtask drain with
   * nothing else queued (this async fiber, or the awaiters parked for it,
   * were resumed by the drain), so this fiber would be the very next job:
   * the drain runs to exhaustion with no checkpoint in between. Continuing
   * in place is the same turn order without the two switches. A fiber
   * resumed by its spawner (the eager prefix) must still hop: the spawner
   * has code to run first. */
  ScrCtx *to = scr_fiber_park_awaiters(self);
  if (__builtin_expect(scr_async_hook_ops != NULL, 0)) {
    ScrPromise *hop = scr_promise_new();
    scr_promise_add_waiter(hop, self);
#ifdef SCR_WORKERS
    self->waiting = hop;
#endif
    scr_promise_reacted(hop);
    scr_promise_fulfill_void(hop);
    scr_promise_release(hop);
    scr_switch(&self->ctx, to, NULL);
    return;
  }
  if (to == &scr_loop_ctx && SCR_READY_IDLE()) return;
  scr_ready_push(self);
  scr_switch(&self->ctx, to, NULL);
}

/* The emitted promise-or-absent await's unit arm (`await u` where u holds
 * undefined/null): JS awaits non-thenables through exactly one microtask
 * turn — the same hop a settled promise takes. */
void scr_await_hop(void) { scr_await_yield(); }

/* Copies a rejection into the active execution context's exception cell.
 * The payload is RETAINED, not moved — a promise can be awaited more than
 * once, and the executable's top-level completion probe consumes the same
 * settlement from the main stack after the loop drains. */
static void scr_promise_rethrow(ScrPromise *p) {
  switch (p->payload_kind) {
  case SCR_EXC_F64: scr_throw_f64(p->f64); break;
  case SCR_EXC_BOOL: scr_throw_bool(p->b); break;
  case SCR_EXC_STR: scr_throw_str(scr_str_retain((ScrStr *)p->payload)); break;
#ifdef SCR_PROMISE_REJECT_DYN
  /* A checked-dynamic reason re-throws like `throw reason` does: a boxed
   * native Error arrives as that %Error instance (the dyn cache keeps it
   * reference-equal both ways), a primitive as the primitive, anything
   * else as the REF payload its typeof deserves. Re-throwing the raw dyn
   * payload instead left an `await`ed Error reason opaque to a caught
   * `(e as Error)` cast, which failed its instance check. */
  case SCR_EXC_REF:
  case SCR_EXC_PRIMITIVE_REF:
    if (p->retain_fn == scr_dyn_retain_v) {
      scr_dyn_throw(scr_dyn_retain((ScrDyn *)p->payload));
      break;
    }
    if (p->payload_kind == SCR_EXC_REF)
      scr_throw_ref(p->retain_fn(p->payload), p->retain_fn, p->release_fn, p->trace_fn);
    else
      scr_throw_primitive_ref(p->retain_fn(p->payload), p->retain_fn, p->release_fn, p->trace_fn);
    break;
#else
  case SCR_EXC_REF: scr_throw_ref(p->retain_fn(p->payload), p->retain_fn, p->release_fn, p->trace_fn); break;
  case SCR_EXC_PRIMITIVE_REF: scr_throw_primitive_ref(p->retain_fn(p->payload), p->retain_fn, p->release_fn, p->trace_fn); break;
#endif
  case SCR_EXC_OBJ: scr_throw_obj(p->retain_fn(p->payload), p->retain_fn, p->release_fn, p->trace_fn); break;
  case SCR_EXC_NONE:
  case SCR_EXC_TERMINATE:
  case SCR_EXC_GENRET: /* unreachable: the sentinel never settles a promise */
    scr_throw_str(scr_str_new("undefined", 9));
    break;
  }
}

/* Await result extraction. Rejection re-throws into the awaiter. */
static bool scr_await_settled_impl(ScrPromise *p, bool observe) {
#ifdef SCR_CONTEXT_STOPS
  if (scr_context_checkpoint()) return false;
#endif
#ifdef __wasi__
  if (p->state == SCR_PROM_PENDING) {
    fputs("scriptc: internal error: resumed before awaited promise settled\n", stderr);
    abort();
  }
#else
  if (p->state != SCR_PROM_PENDING) scr_await_yield();
  while (p->state == SCR_PROM_PENDING) {
#ifdef SCR_CONTEXT_STOPS
    if (scr_context_checkpoint()) return false;
#endif
    scr_await_park(p);
  }
#ifdef SCR_CONTEXT_STOPS
  if (scr_context_checkpoint()) return false;
#endif
#endif
  if (observe) scr_prom_observe(p);
  if (p->state == SCR_PROM_REJECTED) {
    scr_promise_rethrow(p);
    return false;
  }
  return true;
}

static bool scr_await_settled(ScrPromise *p) {
  return scr_await_settled_impl(p, true);
}

bool scr_promise_settled_now(ScrPromise *p) {
  if (p->state == SCR_PROM_PENDING) return false;
  scr_prom_observe(p);
  if (p->state == SCR_PROM_REJECTED) scr_promise_rethrow(p);
  return true;
}

bool scr_promise_payload_truthy(const ScrPromise *p) {
  switch (p->payload_kind) {
    case SCR_EXC_NONE: return false;
    case SCR_EXC_F64: return p->f64 != 0 && p->f64 == p->f64;
    case SCR_EXC_BOOL: return p->b;
    case SCR_EXC_STR: return p->payload && ((const ScrStr *)p->payload)->len > 0;
    default:
      if (p->retain_fn == scr_dyn_retain_v) return p->payload && scr_dyn_truthy(p->payload);
      return p->payload != NULL;
  }
}

double scr_await_f64(ScrPromise *p) {
  return scr_await_settled(p) ? p->f64 : 0;
}
bool scr_await_bool(ScrPromise *p) {
  return scr_await_settled(p) ? p->b : false;
}
void *scr_await_ref(ScrPromise *p) {
  return scr_await_settled(p) && p->payload ? p->retain_fn(p->payload) : NULL;
}
void scr_await_void(ScrPromise *p) { scr_await_settled(p); }
void scr_await_void_unobserved(ScrPromise *p) { scr_await_settled_impl(p, false); }
double scr_await_f64_unobserved(ScrPromise *p) {
  return scr_await_settled_impl(p, false) ? p->f64 : 0;
}
bool scr_await_bool_unobserved(ScrPromise *p) {
  return scr_await_settled_impl(p, false) ? p->b : false;
}
ScrStr *scr_await_str_unobserved(ScrPromise *p) {
  return scr_await_settled_impl(p, false) && p->payload
             ? scr_str_retain((ScrStr *)p->payload)
             : NULL;
}
void *scr_await_ref_unobserved(ScrPromise *p) {
  return scr_await_settled_impl(p, false) && p->payload ? p->retain_fn(p->payload) : NULL;
}

/* ECMAScript's INTERNAL module-dependency wait. Unlike a user-authored
 * await, an already-completed dependency does not introduce a promise-job
 * hop: the evaluator continues synchronously into the importer. A pending
 * dependency still parks this module fiber, and rejection propagates into
 * it exactly like an ordinary await. */
void scr_module_await(ScrPromise *p) {
#ifndef __wasi__
  while (p->state == SCR_PROM_PENDING) scr_await_park(p);
#endif
  scr_prom_observe(p);
  if (p->state == SCR_PROM_REJECTED) scr_promise_rethrow(p);
}

/* The same internal module wait in a stackless coroutine body, which has no
 * stack to park: a pending dependency records the continuation and suspends
 * the coroutine, and a completed one lets the importer continue in place. */
bool scr_coro_module_await_prepare(ScrFiber *self, ScrPromise *p) {
  if (p->state == SCR_PROM_PENDING) {
    scr_promise_add_waiter(p, self);
    scr_promise_reacted(p);
    return true;
  }
  return false;
}

void scr_module_await_settled(ScrPromise *p) {
  if (scr_coro_await_abort(p)) return;
  scr_prom_observe(p);
  if (p->state == SCR_PROM_REJECTED) scr_promise_rethrow(p);
}

int scr_promise_finish_top_level(ScrPromise *p) {
  if (p->state == SCR_PROM_PENDING) {
    /* ECMAScript module evaluation is still pending, but Node's ref'd
     * event-loop work is exhausted. Node exits with its dedicated
     * unsettled-top-level-await status unless the program set a nonzero
     * process.exitCode (`process.exitCode || 13`). Uncaught errors and
     * reported rejections leave through other exits, so a nonzero hint
     * here is the program's own. */
    if (scr_exit_code_hint_get() == 0) scr_exit_code_note(13);
    return 13;
  }
  scr_prom_observe(p);
  return p->state == SCR_PROM_REJECTED && !p->top_level_handled ? 1 : 0;
}

void scr_promise_rethrow_top_level(ScrPromise *p) {
  if (p->state == SCR_PROM_REJECTED) scr_promise_rethrow(p);
}

/* Fulfillment storers, called by the compiled trampolines / resolve thunks. */
void scr_promise_fulfill_f64(ScrPromise *p, double v) {
  if (p->state != SCR_PROM_PENDING) return; /* first settle wins */
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = SCR_EXC_F64;
  p->f64 = v;
  scr_promise_settle_wake(p);
}
void scr_promise_fulfill_bool(ScrPromise *p, bool v) {
  if (p->state != SCR_PROM_PENDING) return;
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = SCR_EXC_BOOL;
  p->b = v;
  scr_promise_settle_wake(p);
}
void scr_promise_fulfill_ref(ScrPromise *p, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace) {
  if (p->state != SCR_PROM_PENDING) {
    if (release) release(v); /* value was +1 for us; drop it */
    return;
  }
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = v ? SCR_EXC_REF : SCR_EXC_NONE;
  p->payload = v;
  p->retain_fn = retain;
  p->release_fn = release;
  p->trace_fn = trace;
  scr_promise_settle_wake(p);
}
void scr_promise_fulfill_like(ScrPromise *p, const ScrPromise *src) {
  if (p->state != SCR_PROM_PENDING) return;
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = src->payload_kind;
  p->f64 = src->f64;
  p->b = src->b;
  p->payload = src->payload && src->retain_fn ? src->retain_fn(src->payload) : src->payload;
  p->retain_fn = src->retain_fn;
  p->release_fn = src->release_fn;
  p->trace_fn = src->trace_fn;
  scr_promise_settle_wake(p);
}
void scr_promise_fulfill_void(ScrPromise *p) {
  if (p->state != SCR_PROM_PENDING) return;
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = SCR_EXC_NONE;
  scr_promise_settle_wake(p);
}

/* String payloads ride the STR kind so awaits type them precisely. */
void scr_promise_fulfill_str(ScrPromise *p, ScrStr *v) {
  if (p->state != SCR_PROM_PENDING) {
    scr_str_release(v);
    return;
  }
  SCR_PROMISE_LAZY_DROP(p);
  p->state = SCR_PROM_FULFILLED;
  p->payload_kind = SCR_EXC_STR;
  p->payload = v; /* ownership moves in */
  p->retain_fn = scr_str_retain_v;
  p->release_fn = scr_str_release_v;
  scr_promise_settle_wake(p);
}
ScrStr *scr_await_str(ScrPromise *p) {
  return scr_await_settled(p) && p->payload ? scr_str_retain((ScrStr *)p->payload) : NULL;
}

void scr_promise_reject_pending(ScrPromise *p) {
  if (!scr_exc_pending()) return;
  if (p->state == SCR_PROM_PENDING) {
    scr_promise_reject_from_cell(p, scr_exc_current_cell());
    scr_promise_settle_wake(p);
  } else {
    scr_exc_clear();
  }
}

/* ── settled-promise minting (the fs/promises bridge) ─────────────────
 * The promise-returning stdlib functions run their syscall SYNCHRONOUSLY
 * (the documented non-interleaving divergence, SEMANTICS.md) and wrap the
 * outcome here: a pending exception in the active cell becomes the
 * promise's REJECTION (moved out of the cell — the caller's pending check
 * then sees a clean cell, exactly like Node where fs/promises failures
 * reject instead of throwing), anything else fulfills with the payload.
 * The rejected case still enters the unhandled-rejection ledger, so a
 * never-awaited failure reports at exit like any other rejection. */

static ScrPromise *scr_promise_settled_common(void) {
  if (!scr_exc_pending()) return NULL;
  ScrPromise *p = scr_promise_new();
  scr_promise_reject_from_cell(p, scr_exc_current_cell());
  scr_promise_settle_wake(p); /* no waiters yet; enters the ledger */
  return p;
}

ScrPromise *scr_promise_settled_str(ScrStr *v) {
  ScrPromise *rejected = scr_promise_settled_common();
  if (rejected) {
    scr_str_release(v); /* NULL-tolerant; the op returned a dummy */
    return rejected;
  }
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_str(p, v); /* moves in */
  return p;
}

ScrPromise *scr_promise_settled_void(void) {
  ScrPromise *rejected = scr_promise_settled_common();
  if (rejected) return rejected;
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_void(p);
  return p;
}

/* The pending exception as a rejected promise (the option reads a hostile
 * value or getter throws): a promise-returning entry point must reject, not
 * answer NULL. */
ScrPromise *scr_promise_rejected_pending(void) {
  ScrPromise *rejected = scr_promise_settled_common();
  if (rejected != NULL) return rejected;
  return scr_promise_settled_void();
}

ScrPromise *scr_promise_settled_ref(void *v, void *(*retain)(void *), void (*release)(void *),
                                     ScrTraceFn trace) {
  ScrPromise *rejected = scr_promise_settled_common();
  if (rejected) {
    if (v && release) release(v);
    return rejected;
  }
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_ref(p, v, retain, release, trace); /* moves in */
  return p;
}

/* A dynamic Promise.race entry. A native promise is passed through by the
 * lowering's run-time test; a THENABLE would be adopted by Node's
 * PromiseResolve, and the dynamic resolve path does not model that adoption
 * yet, so the entry REFUSES by name rather than settling the race with the
 * thenable object as if it were the winner. */
/* A dynamic race entry whose reads throw. Node's PromiseResolve rejects the
 * promise it makes for the entry with the thrown value, so the race joins
 * that rejection (a handler on the race promise runs); the throw must not
 * escape the Promise.race call. The pending exception becomes the entry
 * promise's reason. */
static ScrPromise *scr_promise_race_entry_rejected(void) {
  ScrPromise *rejected = scr_promise_settled_common();
  if (rejected != NULL) return rejected;
  /* No pending exception: no such path exists today; answer a fulfilled
   * undefined entry rather than a NULL the caller would crash on. */
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_void(p);
  return p;
}

ScrPromise *scr_promise_race_dyn_entry(ScrDyn *value) {
  /* PromiseResolve reads `then` only from an OBJECT: a primitive fulfills as
   * itself without a property read. A typed capsule answers through its
   * materialized view, as every checked-dynamic member read does. */
  ScrDyn *subject = value;
  ScrDyn *view = NULL;
  if (value->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize(value);
    if (view == NULL) return scr_promise_race_entry_rejected();
    subject = view;
  }
  bool objectLike = subject->kind == SCR_DYN_OBJ || subject->kind == SCR_DYN_ARR ||
                    subject->kind == SCR_DYN_HANDLE || subject->kind == SCR_DYN_FUNC ||
                    subject->kind == SCR_DYN_PROXY;
  bool thenable = false;
  if (objectLike) {
    ScrStr *name = scr_str_new("then", 4);
    ScrDyn *boxed = scr_dyn_new_str(name);
    scr_str_release(name);
    ScrDyn *thenValue = scr_dyn_reflect_get(subject, boxed, subject);
    scr_dyn_release(boxed);
    if (thenValue == NULL) {
      if (view != NULL) scr_dyn_release(view);
      return scr_promise_race_entry_rejected();
    }
    thenable = thenValue->kind != SCR_DYN_UNDEF && thenValue->kind != SCR_DYN_NULL &&
               scr_dyn_is_callable(thenValue);
    scr_dyn_release(thenValue);
  }
  if (view != NULL) scr_dyn_release(view);
  if (thenable) {
    static const char message[] =
      "Promise.race over a dynamic entry that holds a thenable is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC1090");
    return NULL;
  }
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_ref(p, scr_dyn_retain(value), scr_dyn_retain_v, scr_dyn_release_v,
                          scr_dyn_trace_v);
  return p;
}

/* ── fs/promises ─────────────────────────────────────────────────────
 * The promise forms run the SAME sync operations and mint an already-
 * settled promise (scr_promise_settled_*): success fulfills, a pending
 * exception moves in as the rejection — catchable at the await, like
 * Node. DOCUMENTED DIVERGENCE (SEMANTICS.md): the syscall blocks the
 * event loop, so I/O never interleaves with timers or other fibers —
 * observable only in concurrent code, not in the sequential await
 * chains CLIs are made of. */









ScrPromise *scr_fsp_read_file(ScrStr *path) {
  return scr_promise_settled_str(scr_fs_read_file_checked(path));
}

ScrPromise *scr_fsp_write_file(ScrStr *path, ScrStr *data) {
  scr_fs_write_file(path, data);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_write_file_mode(ScrStr *path, ScrStr *data, double mode) {
  scr_fs_write_file_mode(path, data, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_mkdir(ScrStr *path) {
  scr_fs_mkdir(path);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_mkdir_mode(ScrStr *path, double mode) {
  scr_fs_mkdir_mode(path, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_mkdir_recursive(ScrStr *path) {
  scr_fs_mkdir_recursive(path);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_mkdir_recursive_mode(ScrStr *path, double mode) {
  scr_fs_mkdir_recursive_mode(path, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_unlink(ScrStr *path) {
  scr_fs_unlink(path);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_chmod(ScrStr *path, double mode) {
  scr_fs_chmod(path, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_chown(ScrStr *path, double uid, double gid) {
  scr_fs_chown(path, uid, gid);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_lchown(ScrStr *path, double uid, double gid) {
  scr_fs_lchown(path, uid, gid);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_access(ScrStr *path, double mode) {
  scr_fs_access(path, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_append_file(ScrStr *path, ScrStr *data) {
  scr_fs_append_file(path, data);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_append_file_bytes(ScrStr *path, ScrBytes *data) {
  scr_fs_append_file_bytes(path, data);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_copyfile(ScrStr *src, ScrStr *dest) {
  scr_fs_copyfile(src, dest);
  return scr_promise_settled_void();
}

/* readFile(path, encoding | { encoding }): the encoding is checked first,
 * so an unknown name rejects before the read. */
ScrPromise *scr_fsp_read_file_encoded(ScrStr *path, ScrStr *encoding) {
  return scr_promise_settled_str(scr_fs_read_file_encoded_checked(path, encoding));
}

ScrPromise *scr_fsp_mkdtemp(ScrStr *prefix) {
  return scr_promise_settled_str(scr_fs_mkdtemp_async(prefix));
}

ScrPromise *scr_fsp_rmdir(ScrStr *path) {
  scr_fs_rmdir(path);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_truncate(ScrStr *path, double length) {
  scr_fs_truncate(path, length);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_utimes(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime) {
  scr_fs_utimes_checked(path, atime, mtime);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_link(const ScrDyn *existing, const ScrDyn *destination) {
  scr_fs_link_checked(existing, destination);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_symlink(const ScrDyn *target, const ScrDyn *destination, const ScrDyn *type) {
  scr_fs_symlink_promise_checked(target, destination, type);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_readlink_dyn(const ScrDyn *path, const ScrDyn *options) {
  ScrDyn *result = scr_fs_readlink_checked(path, options, true);
  return scr_promise_settled_ref(result, scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
}

ScrPromise *scr_fsp_statfs(const ScrDyn *path, const ScrDyn *options) {
  ScrDyn *result = scr_fs_statfs_checked(path, options);
  return scr_promise_settled_ref(result, scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
}

ScrPromise *scr_fsp_readlink_str(const ScrDyn *path, const ScrDyn *options) {
  ScrDyn *result = scr_fs_readlink_checked(path, options, true);
  ScrStr *text = result && result->kind == SCR_DYN_STR ? scr_str_retain(result->v.str) : NULL;
  scr_dyn_release(result);
  return scr_promise_settled_str(text);
}

ScrPromise *scr_fsp_readlink_buffer(const ScrDyn *path, const ScrDyn *options) {
  ScrDyn *result = scr_fs_readlink_checked(path, options, true);
  ScrBytes *bytes = result ? scr_dyn_bytes_unbox(result) : NULL;
  scr_dyn_release(result);
  return scr_promise_settled_ref(bytes, scr_bytes_retain_v, scr_bytes_release_v, NULL);
}

ScrPromise *scr_fsp_lutimes(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime) {
  scr_fs_lutimes_checked(path, atime, mtime);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_readdir(ScrStr *path) {
  ScrArr *names = scr_fs_readdir(path);
  return scr_promise_settled_ref(names, &scr_arr_retain_v, &scr_arr_release_v, NULL);
}

ScrPromise *scr_fsp_readdir_recursive(ScrStr *path) {
  ScrArr *names = scr_fs_readdir_recursive_async(path);
  return scr_promise_settled_ref(names, &scr_arr_retain_v, &scr_arr_release_v, NULL);
}

ScrPromise *scr_fsp_readdir_bytes(ScrStr *path) {
  ScrArr *names = scr_fs_readdir_bytes(path);
  return scr_promise_settled_ref(names, &scr_arr_retain_v, &scr_arr_release_v, NULL);
}

ScrPromise *scr_fsp_readdir_encoded(ScrStr *path, ScrStr *encoding) {
  ScrArr *names = scr_fs_readdir_encoded(path, encoding);
  return scr_promise_settled_ref(names, &scr_arr_retain_v, &scr_arr_release_v, NULL);
}

ScrPromise *scr_fsp_rm(ScrStr *path) {
  scr_fs_rm(path);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_rm_opts(ScrStr *path, bool recursive, bool force) {
  scr_fs_rm_opts(path, recursive, force);
  return scr_promise_settled_void();
}

/* fs.promises.rm validates the path before its options, unlike rmSync. */
ScrPromise *scr_fsp_rm_opts_retry(ScrStr *path, bool recursive, bool force, double max_retries,
                                  double retry_delay) {
  if (scr_fs_path_ok(path, "path") && scr_fs_rm_retry_options_ok(max_retries, retry_delay))
    scr_fs_rm_opts_retry(path, recursive, force, max_retries, retry_delay);
  return scr_promise_settled_void();
}

ScrPromise *scr_fsp_stat(ScrStr *path) {
  ScrStats *st = scr_fs_stat(path);
  return scr_promise_settled_ref(st, &scr_stats_retain_v, &scr_stats_release_v, NULL);
}

ScrPromise *scr_fsp_realpath(ScrStr *path) {
  return scr_promise_settled_str(scr_fs_realpath_promise(path));
}

ScrPromise *scr_fsp_lstat(ScrStr *path) {
  ScrStats *st = scr_fs_lstat(path);
  return scr_promise_settled_ref(st, &scr_stats_retain_v, &scr_stats_release_v, NULL);
}

/* fs.promises.stat/lstat(path, options): the options ladder from the
 * synchronous forms, with a pending exception or a real error becoming the
 * rejection and a suppressed miss fulfilling undefined. Only stat honors
 * throwIfNoEntry; lstat always rejects a missing entry, as Node's binding
 * does (it never reads the member). */
ScrPromise *scr_fsp_stat_opts(ScrStr *path, const ScrDyn *options) {
  ScrStats *st = scr_fs_stat_opts(path, options, false);
  return scr_promise_settled_ref(st, &scr_stats_retain_v, &scr_stats_release_v, NULL);
}

ScrPromise *scr_fsp_lstat_opts(ScrStr *path, const ScrDyn *options) {
  ScrStats *st = scr_fs_stat_opts(path, options, true);
  return scr_promise_settled_ref(st, &scr_stats_retain_v, &scr_stats_release_v, NULL);
}

ScrPromise *scr_fsp_opendir(ScrStr *path, double buffer_size) {
  ScrDir *d = scr_fs_opendir(path, buffer_size);
  return scr_promise_settled_ref(d, &scr_dir_retain_v, &scr_dir_release_v, NULL);
}

/* ── asynchronous Dir operations ────────────────────────────────────
 * The call's work runs immediately (a batch read or the close); the
 * result is delivered in Node's phase: a read served from an earlier
 * batch answers on a next tick, anything that filled a batch answers on
 * the loop's deferred queue. Until the next tick after a batch read or a
 * close, the handle counts as busy, like Node's operation queue.
 *
 * The handle, its entry batch and the synchronous operations live in
 * scr_lib.c, and the Dirent a callback read receives lives in
 * scr_symbol.c with the Dirent prototype; scr_dir_private.h holds the
 * layout the units share. */

static void scr_dir_op_destroy(ScrDirOp *op) {
  scr_dyn_release(op->callback);
  scr_dyn_release(op->argument);
  scr_dyn_release(op->error);
  scr_promise_release(op->promise);
  if (op->release) op->release(op->value);
  scr_dir_release(op->dir);
  free(op);
}

void *scr_dir_op_retain_v(void *p) {
  ScrDirOp *op = p;
  op->rc++;
  return op;
}

void scr_dir_op_release_v(void *p) {
  ScrDirOp *op = p;
  if (--op->rc) return;
  scr_dir_op_destroy(op);
}

ScrDirOp *scr_dir_op_new(ScrDir *d, bool is_close) {
  ScrDirOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->rc = 1;
  op->dir = scr_dir_retain(d);
  op->is_close = is_close;
  return op;
}

ScrDyn *scr_dir_error_dyn(void) {
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  return error;
}

/* The delayed callback frame: scr_dir_deliver_op borrows the operation
 * from the closure's box. */
static void scr_dir_deliver_op(ScrDirOp *op);

static void scr_dir_op_thunk(ScrClosure *closure) {
  ScrDirOp *op = scr_box_get_ref(closure->caps[0]);
  scr_dir_deliver_op(op);
  scr_dir_op_release_v(op);
}

static void scr_dir_clear_thunk(ScrClosure *closure);

static ScrClosure *scr_dir_op_closure(ScrDirOp *op) {
  ScrClosure *closure = scr_closure_new((void *)scr_dir_op_thunk, 1);
  closure->caps[0] = scr_box_new_obj(scr_dir_op_retain_v, scr_dir_op_release_v, NULL);
  scr_box_set_ref(closure->caps[0], scr_dir_op_retain_v(op));
  return closure;
}

static void scr_dir_throw_thunk(ScrClosure *closure) {
  ScrDyn *error = scr_box_get_ref(closure->caps[0]);
  scr_dyn_throw(error); /* moves */
}

/* Throws `error` from a later next tick, as Node's queued continuation
 * does when the Dir closed before it ran. */
static void scr_dir_defer_throw(ScrDyn *error) {
  ScrClosure *closure = scr_closure_new((void *)scr_dir_throw_thunk, 1);
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(closure->caps[0], error);
  scr_next_tick(closure);
}

/* The next tick after a delivered batch read or close: the handle is no
 * longer busy, and the operations that waited start in order. */
static void scr_dir_clear_thunk(ScrClosure *closure) {
  ScrDir *d = scr_box_get_ref(closure->caps[0]);
  d->inflight = false;
  while (d->ops_head) {
    ScrDirOp *op = d->ops_head;
    d->ops_head = op->next;
    if (!d->ops_head) d->ops_tail = NULL;
    op->next = NULL;
    if (op->is_close) {
      if (d->closed) {
        op->error = (scr_dir_closed(), scr_dir_error_dyn());
        op->buffered = true;
        scr_next_tick(scr_dir_op_closure(op));
        scr_dir_op_release_v(op);
        continue;
      }
      d->closed = true;
      scr_dir_batch_clear(d);
      scr_dir_close_stream(d);
      d->inflight = true;
      scr_loop_defer(scr_dir_op_closure(op));
      scr_dir_op_release_v(op);
      break;
    }
    if (d->closed) {
      /* Node's queued read continuation re-enters readImpl, which throws
       * ERR_DIR_CLOSED from the next tick. */
      scr_dir_closed();
      scr_dir_defer_throw(scr_dir_error_dyn());
      scr_dir_op_release_v(op);
      continue;
    }
    if (op->promise) {
      if (op->error) {
        scr_dyn_throw(op->error);
        op->error = NULL;
        scr_promise_reject_pending(op->promise);
        scr_dir_op_release_v(op);
        continue;
      }
      if (op->buffered) {
        scr_promise_fulfill_ref(op->promise, op->value, op->retain, op->release, op->trace);
        op->value = NULL;
        scr_dir_op_release_v(op);
        continue;
      }
      d->inflight = true;
      scr_loop_defer(scr_dir_op_closure(op));
      scr_dir_op_release_v(op);
      break;
    }
    /* A callback read that waited delivers the entry it took when it was
     * called. */
    if (op->buffered && !op->error) {
      scr_next_tick(scr_dir_op_closure(op));
      scr_dir_op_release_v(op);
      continue;
    }
    d->inflight = true;
    scr_loop_defer(scr_dir_op_closure(op));
    scr_dir_op_release_v(op);
    break;
  }
  scr_dir_release(d);
}

static void scr_dir_schedule_clear(ScrDir *d) {
  ScrClosure *closure = scr_closure_new((void *)scr_dir_clear_thunk, 1);
  closure->caps[0] = scr_box_new_obj(scr_dir_retain_v, scr_dir_release_v, NULL);
  scr_box_set_ref(closure->caps[0], scr_dir_retain(d));
  scr_next_tick(closure);
}

/* Queues the operation: one runs at a time, the rest wait in call order. */
void scr_dir_push(ScrDirOp *op) {
  ScrDir *d = op->dir;
  if (d->inflight || d->ops_head) {
    if (d->ops_tail) d->ops_tail->next = op;
    else d->ops_head = op;
    d->ops_tail = op;
    return;
  }
  if (op->is_close) {
    d->closed = true;
    scr_dir_batch_clear(d);
    scr_dir_close_stream(d);
    d->inflight = true;
    scr_loop_defer(scr_dir_op_closure(op));
    scr_dir_op_release_v(op);
    return;
  }
  if (op->promise) {
    if (op->buffered) {
      scr_promise_fulfill_ref(op->promise, op->value, op->retain, op->release, op->trace);
      op->value = NULL;
      scr_dir_op_release_v(op);
      return;
    }
    d->inflight = true;
    scr_loop_defer(scr_dir_op_closure(op));
    scr_dir_op_release_v(op);
    return;
  }
  if (op->buffered) {
    scr_next_tick(scr_dir_op_closure(op));
    scr_dir_op_release_v(op);
    return;
  }
  d->inflight = true;
  scr_loop_defer(scr_dir_op_closure(op));
  scr_dir_op_release_v(op);
}

static void scr_dir_deliver_op(ScrDirOp *op) {
  ScrDir *d = op->dir;
  if (!op->buffered) scr_dir_schedule_clear(d); /* before the callback, as Node does */
  if (op->promise) {
    if (op->error) {
      /* An operation that finds the Dir closed rejects: the second close
       * of a Dir answers ERR_DIR_CLOSED, not a second fulfillment. */
      scr_dyn_throw(op->error);
      op->error = NULL;
      scr_promise_reject_pending(op->promise);
    } else if (op->is_close) {
      scr_promise_fulfill_void(op->promise);
    } else {
      scr_promise_fulfill_ref(op->promise, op->value, op->retain, op->release, op->trace);
      op->value = NULL;
    }
    return;
  }
  ScrDyn *arguments = scr_dyn_new_arr();
  if (op->error) {
    scr_dyn_arr_push(arguments, scr_dyn_retain(op->error));
  } else {
    scr_dyn_arr_push(arguments, scr_dyn_new_null());
    if (!op->is_close) {
      scr_dyn_arr_push(arguments, op->argument ? scr_dyn_retain(op->argument) : scr_dyn_new_null());
    }
  }
  ScrDyn *result = scr_dyn_apply(op->callback, arguments, "the filesystem callback");
  if (result) scr_dyn_release(result);
  scr_dyn_release(arguments);
}

/* dir.close(callback): the callback is validated before anything else
 * (Node's validateFunction runs ahead of its closed check), a closed Dir
 * reports ERR_DIR_CLOSED on a next tick, and otherwise the handle closes
 * now and the callback follows on the loop. A library link excludes the
 * event loop, so scr_lib.c answers this surface instead (SC4005). */
#ifndef SCR_LIB
void scr_dir_close_callback(ScrDir *d, ScrDyn *callback) {
  if (callback->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("callback", "of type function", callback);
    return;
  }
  ScrDirOp *op = scr_dir_op_new(d, true);
  op->callback = scr_dyn_retain(callback);
  if (d->closed) {
    scr_dir_closed();
    op->error = scr_dir_error_dyn();
    op->buffered = true;
    scr_next_tick(scr_dir_op_closure(op));
    scr_dir_op_release_v(op);
    return;
  }
  scr_dir_push(op);
}
#endif

/* dir.read() promise form: the emitter consumed the entry when the call
 * ran and passes the built Dirent | null union; a closed Dir (or a failed
 * read) answers a rejected promise through the pending exception. */
ScrPromise *scr_dir_read_promise(ScrDir *d, void *value, bool buffered, void *(*retain)(void *),
                                 void (*release)(void *), ScrTraceFn trace) {
  if (scr_exc_pending()) return scr_promise_settled_ref(value, retain, release, trace);
  ScrDirOp *op = scr_dir_op_new(d, false);
  op->promise = scr_promise_new();
  op->value = value;
  op->retain = retain;
  op->release = release;
  op->trace = trace;
  op->buffered = buffered;
  ScrPromise *promise = scr_promise_retain(op->promise);
  scr_dir_push(op);
  return promise;
}

/* dir.close(): a closed Dir rejects with ERR_DIR_CLOSED; otherwise the
 * handle closes now and the promise settles after the loop's turn. */
ScrPromise *scr_dir_close_promise(ScrDir *d) {
  if (d->closed) {
    scr_dir_closed();
    return scr_promise_settled_void();
  }
  ScrDirOp *op = scr_dir_op_new(d, true);
  op->promise = scr_promise_new();
  ScrPromise *promise = scr_promise_retain(op->promise);
  scr_dir_push(op);
  return promise;
}

/* dir[Symbol.asyncDispose](): close() when the Dir is still open. */
ScrPromise *scr_dir_async_dispose(ScrDir *d) {
  if (d->closed) return scr_promise_settled_void();
  return scr_dir_close_promise(d);
}

/* Throws the pending exception from a later next tick (a completion
 * callback that finds invalid options after the open). */
void scr_defer_pending_throw(void) {
  ScrDyn *error = scr_dir_error_dyn();
  scr_dir_defer_throw(error);
}


ScrPromise *scr_fsp_rename(ScrStr *oldpath, ScrStr *newpath) {
  scr_fs_rename(oldpath, newpath);
  return scr_promise_settled_void();
}

/* Shared native work queue, initially introduced by fs.rename and also used
 * by node:zlib's callback codecs. Work starts immediately on a native worker,
 * matching libuv's key contract while JS/main is synchronously occupied.
 * Error/Buffer construction, callback invocation, and every RC mutation stay
 * on the main runtime thread when a later loop turn observes completion.
 *
 * A compact operation queue is also the liveness handle: an outstanding
 * callback-style request keeps the loop alive. Four persistent workers mirror
 * libuv's default pool size without creating one OS thread per request. A
 * platform mutex publishes each result before the loop removes it from the
 * completion queue. */
#if (!defined(SCR_LIB) || defined(SCR_HOST_LOOP)) && !defined(__wasi__)
/* The completion wake: a worker signals it when it publishes a completion,
 * so the loop's sleep ends for the completion — a pipe the poll(2) sleep
 * watches on POSIX, an auto-reset event the Windows sleep waits on. On
 * POSIX, `posted` (guarded by the queue lock) records that the pipe holds
 * a byte: a worker writes one only when none is there, and the loop reads
 * it when it takes the last completion, so the pipe holds a byte exactly
 * while completions wait. */
typedef struct ScrFsRenameWake {
#ifdef _WIN32
  HANDLE event; /* NULL until created */
#else
  int fds[2]; /* -1 until created */
  bool posted;
#endif
} ScrFsRenameWake;
#ifdef _WIN32
#define SCR_FS_RENAME_WAKE_NONE {NULL}
#else
#define SCR_FS_RENAME_WAKE_NONE {{-1, -1}, false}
#endif
#ifdef SCR_ISOLATED_TLS
typedef struct ScrFsRenameOwner ScrFsRenameOwner;
#endif
typedef struct ScrFsRenameOp {
  bool generic;
  bool ran;
  void *payload;
  ScrWorkFn work;
  ScrWorkFn after;
  ScrWorkFn destroy;
  ScrStr *oldpath;
  ScrStr *newpath;
  ScrClosure *cb;
  ScrFsRenameFn fn;
  int error;
  struct ScrFsRenameOp *next;
#ifdef SCR_ISOLATED_TLS
  ScrFsRenameOwner *owner;
#endif
} ScrFsRenameOp;

static ScrFsRenameOp *scr_fs_rename_work = NULL;
static ScrFsRenameOp **scr_fs_rename_work_tail = &scr_fs_rename_work;
#ifdef SCR_ISOLATED_TLS
struct ScrFsRenameOwner {
  ScrFsRenameOp *done;
  ScrFsRenameOp **tail;
  size_t pending;
  ScrFsRenameWake wake;
  ScrFsRenameOp *next_turn;
  ScrFsRenameOp **next_turn_tail;
};
static SCR_TL ScrFsRenameOwner *scr_fs_rename_owner;
#define scr_fs_rename_done (scr_fs_rename_owner->done)
#define scr_fs_rename_done_tail (scr_fs_rename_owner->tail)
#define scr_fs_rename_pending_count (scr_fs_rename_owner->pending)
#define scr_fs_rename_next_turn (scr_fs_rename_owner->next_turn)
#define scr_fs_rename_next_turn_tail (scr_fs_rename_owner->next_turn_tail)
#else
static ScrFsRenameOp *scr_fs_rename_done = NULL;
static ScrFsRenameOp **scr_fs_rename_done_tail = &scr_fs_rename_done;
static size_t scr_fs_rename_pending_count = 0;
/* Jobs the main thread completed itself (scr_work_submit_done): they join
 * the done queue at the loop's next sleep step (scr_fs_renames_promote), so
 * their completions wait one loop turn as a pool job's do. Main thread
 * only, so no lock. */
static ScrFsRenameOp *scr_fs_rename_next_turn = NULL;
static ScrFsRenameOp **scr_fs_rename_next_turn_tail = &scr_fs_rename_next_turn;
static ScrFsRenameWake scr_fs_rename_wake_global = SCR_FS_RENAME_WAKE_NONE;
#endif
static size_t scr_fs_rename_worker_count = 0;
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP) && defined(SCR_THREAD_INSTANCES)
/* A thread-instanced host-loop library shares one pool across thread
 * instances; only the last instance to shut down joins it. */
#define SCR_HOST_LOOP_POOL_OWNERS 1
static _Atomic size_t scr_work_active_owners = 0;
/* Serializes owner registration against the last owner's pool join.
 * Guarded by scr_fs_rename_lock: a new owner waits here while the last
 * owner is stopping the shared pool, so it cannot enqueue into a worker
 * set that is being joined. */
static bool scr_work_pool_owner_stopping = false;
static void scr_work_pool_stop(void);
#endif
static bool scr_fs_rename_stopping = false;
static bool scr_fs_rename_shutdown_registered = false;

#ifdef _WIN32
static HANDLE scr_fs_rename_workers[4];
static SRWLOCK scr_fs_rename_lock = SRWLOCK_INIT;
static CONDITION_VARIABLE scr_fs_rename_cond = CONDITION_VARIABLE_INIT;
static void scr_fs_rename_lock_enter(void) { AcquireSRWLockExclusive(&scr_fs_rename_lock); }
static void scr_fs_rename_lock_leave(void) { ReleaseSRWLockExclusive(&scr_fs_rename_lock); }
static void scr_fs_rename_wait(void) {
  (void)SleepConditionVariableSRW(&scr_fs_rename_cond, &scr_fs_rename_lock, INFINITE, 0);
}
static void scr_fs_rename_signal(void) { WakeConditionVariable(&scr_fs_rename_cond); }
static void scr_fs_rename_broadcast(void) { WakeAllConditionVariable(&scr_fs_rename_cond); }
#else
static pthread_t scr_fs_rename_workers[4];
static pthread_mutex_t scr_fs_rename_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t scr_fs_rename_cond = PTHREAD_COND_INITIALIZER;
static void scr_fs_rename_lock_enter(void) { (void)pthread_mutex_lock(&scr_fs_rename_lock); }
static void scr_fs_rename_lock_leave(void) { (void)pthread_mutex_unlock(&scr_fs_rename_lock); }
static void scr_fs_rename_wait(void) {
  (void)pthread_cond_wait(&scr_fs_rename_cond, &scr_fs_rename_lock);
}
static void scr_fs_rename_signal(void) { (void)pthread_cond_signal(&scr_fs_rename_cond); }
static void scr_fs_rename_broadcast(void) { (void)pthread_cond_broadcast(&scr_fs_rename_cond); }
#endif

#ifdef SCR_ISOLATED_TLS
#define SCR_FS_RENAME_WAKE(owner) (&(owner)->wake)
#else
#define SCR_FS_RENAME_WAKE(owner) (&scr_fs_rename_wake_global)
#endif

/* Creation failure leaves the wake unset; the loop then bounds its sleep
 * at the child-reap cap, as it did before the wake existed. */
static void scr_fs_rename_wake_open(ScrFsRenameWake *wake) {
#ifdef _WIN32
  /* Manual-reset: the event stays set until the loop consumed the whole
   * done queue, so a budgeted step that leaves completions cannot lose the
   * wake. */
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
  if (wake->event == NULL) wake->event = CreateEventW(NULL, TRUE, FALSE, NULL);
#else
  if (wake->event == NULL) wake->event = CreateEventW(NULL, FALSE, FALSE, NULL);
#endif
#else
  if (wake->fds[0] >= 0) return;
  int fds[2];
  if (pipe(fds) != 0) return;
  for (int i = 0; i < 2; i++) {
    (void)fcntl(fds[i], F_SETFD, FD_CLOEXEC);
    (void)fcntl(fds[i], F_SETFL, fcntl(fds[i], F_GETFL) | O_NONBLOCK);
  }
  wake->fds[0] = fds[0];
  wake->fds[1] = fds[1];
#endif
}

/* Called with the queue lock held. */
static void scr_fs_rename_wake_post(ScrFsRenameWake *wake) {
#ifdef _WIN32
  if (wake->event != NULL) (void)SetEvent(wake->event);
#else
  if (wake->fds[1] >= 0 && !wake->posted) {
    char byte = 1;
    wake->posted = write(wake->fds[1], &byte, 1) == 1;
  }
#endif
}

/* POSIX, with the queue lock held: the loop took the last completion, so
 * the pipe's byte is read and the next completion writes a new one. The
 * Windows event resets when a wait consumes it. */
static void scr_fs_rename_wake_drain(ScrFsRenameWake *wake) {
#ifdef _WIN32
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
  /* Called only when the done queue is empty. */
  if (wake->event != NULL) (void)ResetEvent(wake->event);
#else
  (void)wake;
#endif
#else
  if (wake->fds[0] < 0 || !wake->posted) return;
  wake->posted = false;
  char buf[64];
  while (read(wake->fds[0], buf, sizeof buf) == (ssize_t)sizeof buf) {
  }
#endif
}

#ifdef SCR_ISOLATED_TLS
static void scr_fs_rename_wake_close(ScrFsRenameWake *wake) {
#ifdef _WIN32
  if (wake->event != NULL) CloseHandle(wake->event);
  wake->event = NULL;
#else
  for (int i = 0; i < 2; i++) {
    if (wake->fds[i] >= 0) close(wake->fds[i]);
    wake->fds[i] = -1;
  }
#endif
}
#endif

static void scr_fs_rename_op_release(ScrFsRenameOp *op) {
  if (op->generic) {
    op->destroy(op->payload);
    free(op);
    return;
  }
  scr_str_release(op->oldpath);
  scr_str_release(op->newpath);
  scr_closure_release(op->cb);
  free(op);
}

#ifdef SCR_ISOLATED_TLS
static void scr_fs_rename_context_cleanup(void) {
  ScrFsRenameOwner *owner = scr_fs_rename_owner;
  /* Jobs completed on this thread need no wait. */
  while (owner->next_turn) {
    ScrFsRenameOp *op = owner->next_turn;
    owner->next_turn = op->next;
    owner->pending--;
    scr_fs_rename_op_release(op);
  }
  /* Outstanding native work may still borrow payload storage. Wait for its
   * publication before reclaiming it, without invoking script callbacks
   * during context teardown. Other script contexts keep using the pool. */
  while (owner->pending) {
    scr_fs_rename_lock_enter();
    while (!owner->done) scr_fs_rename_wait();
    ScrFsRenameOp *op = owner->done;
    owner->done = op->next;
    if (!owner->done) owner->tail = &owner->done;
    scr_fs_rename_lock_leave();
    owner->pending--;
    scr_fs_rename_op_release(op);
  }
  scr_fs_rename_owner = NULL;
  scr_fs_rename_wake_close(&owner->wake);
  free(owner);
#ifdef SCR_HOST_LOOP_POOL_OWNERS
  /* The shared pool lives until the last live thread instance shuts down;
   * Thread A must never join workers under Thread B. The decrement and the
   * stop decision happen under the pool lock, and a new owner waits for
   * the join to finish before registering. */
  scr_fs_rename_lock_enter();
  bool last_owner =
    atomic_fetch_sub_explicit(&scr_work_active_owners, 1, memory_order_acq_rel) == 1;
  if (last_owner) scr_work_pool_owner_stopping = true;
  scr_fs_rename_lock_leave();
  if (last_owner) {
    scr_work_pool_stop();
    scr_fs_rename_lock_enter();
    scr_work_pool_owner_stopping = false;
    scr_fs_rename_broadcast();
    scr_fs_rename_lock_leave();
  }
#endif
}

static ScrFsRenameOwner *scr_fs_rename_context(void) {
  if (!scr_fs_rename_owner) {
    ScrFsRenameOwner *owner = calloc(1, sizeof(*owner));
    if (!owner) scr_oom();
    owner->tail = &owner->done;
    owner->next_turn_tail = &owner->next_turn;
    owner->wake = (ScrFsRenameWake)SCR_FS_RENAME_WAKE_NONE;
#if !(defined(SCR_LIB) && defined(SCR_HOST_LOOP))
    /* A library has no libc atexit lifecycle: loop_shutdown drains the
     * context explicitly, and the last instance joins the pool. */
    if (scr_atexit(scr_fs_rename_context_cleanup) != 0) {
      free(owner);
      scr_trap("scriptc: could not register work context cleanup\n");
    }
#endif
    scr_fs_rename_owner = owner;
#ifdef SCR_HOST_LOOP_POOL_OWNERS
    /* Wait out a last-owner pool join before joining the owner set, then
     * register under the same lock the join decision uses. */
    scr_fs_rename_lock_enter();
    while (scr_work_pool_owner_stopping) scr_fs_rename_wait();
    atomic_fetch_add_explicit(&scr_work_active_owners, 1, memory_order_acq_rel);
    scr_fs_rename_lock_leave();
#endif
  }
  return scr_fs_rename_owner;
}
#endif

static void scr_fs_rename_worker_loop(void) {
  for (;;) {
    scr_fs_rename_lock_enter();
    while (scr_fs_rename_work == NULL && !scr_fs_rename_stopping) scr_fs_rename_wait();
    if (scr_fs_rename_stopping) {
      scr_fs_rename_lock_leave();
      return;
    }
    ScrFsRenameOp *op = scr_fs_rename_work;
    scr_fs_rename_work = op->next;
    if (scr_fs_rename_work == NULL) scr_fs_rename_work_tail = &scr_fs_rename_work;
    scr_fs_rename_lock_leave();

    if (op->generic) op->work(op->payload);
    else op->error = scr_fs_rename_raw(op->oldpath, op->newpath);
    op->ran = true;

    scr_fs_rename_lock_enter();
    op->next = NULL;
#ifdef SCR_ISOLATED_TLS
    *op->owner->tail = op;
    op->owner->tail = &op->next;
    scr_fs_rename_broadcast();
    scr_fs_rename_wake_post(&op->owner->wake);
#else
    *scr_fs_rename_done_tail = op;
    scr_fs_rename_done_tail = &op->next;
    scr_fs_rename_wake_post(&scr_fs_rename_wake_global);
#endif
    scr_fs_rename_lock_leave();
  }
}

#ifdef _WIN32
static DWORD WINAPI scr_fs_rename_worker(LPVOID payload) {
  (void)payload;
  scr_fs_rename_worker_loop();
  return 0;
}
#else
static void *scr_fs_rename_worker(void *payload) {
  (void)payload;
#ifdef SCR_LIB
  /* In a library, a pool thread keeps SIGPIPE and SIGXFSZ blocked: its file
   * writes then report EPIPE and EFBIG without changing the signal mask per
   * write (scr_fs_write_once). Executables ignore both signals (scr_init). */
  sigset_t write_set;
  sigemptyset(&write_set);
#ifdef SIGPIPE
  sigaddset(&write_set, SIGPIPE);
#endif
#ifdef SIGXFSZ
  sigaddset(&write_set, SIGXFSZ);
#endif
  (void)pthread_sigmask(SIG_BLOCK, &write_set, NULL);
#endif
  scr_fs_rename_worker_loop();
  return NULL;
}
#endif

/** Releases every queued callback-style operation without running it: the
 * work queue, the completions the loop has not dispatched, and the jobs an
 * earlier turn completed. WASI runs these operations on the loop thread, so a
 * shut-down host-loop session leaves the closures it queued here, and the
 * next session must not run them. */
#ifndef SCR_ISOLATED_TLS
static void scr_fs_rename_drop_queues(void) {
  ScrFsRenameOp *work = scr_fs_rename_work;
  ScrFsRenameOp *done = scr_fs_rename_done;
  scr_fs_rename_work = NULL;
  scr_fs_rename_work_tail = &scr_fs_rename_work;
  scr_fs_rename_done = NULL;
  scr_fs_rename_done_tail = &scr_fs_rename_done;
  scr_fs_rename_pending_count = 0;
  while (work != NULL) {
    ScrFsRenameOp *next = work->next;
    scr_fs_rename_op_release(work);
    work = next;
  }
  while (done != NULL) {
    ScrFsRenameOp *next = done->next;
    scr_fs_rename_op_release(done);
    done = next;
  }
  while (scr_fs_rename_next_turn != NULL) {
    ScrFsRenameOp *next = scr_fs_rename_next_turn->next;
    scr_fs_rename_op_release(scr_fs_rename_next_turn);
    scr_fs_rename_next_turn = next;
  }
  scr_fs_rename_next_turn_tail = &scr_fs_rename_next_turn;
}
#endif

/* Runs before the ordinary runtime atexit cleanup/audit (it is registered
 * lazily by the first rename request, after scr_init/scr_lib_init). Fatal
 * top-level or callback exceptions can stop the loop with requests still in
 * flight; join the workers before releasing their retained path/callback
 * payloads so sanitized builds keep the program's real exit verdict. */
static void scr_fs_renames_shutdown(void) {
  scr_fs_rename_lock_enter();
  scr_fs_rename_stopping = true;
  scr_fs_rename_broadcast();
  scr_fs_rename_lock_leave();

  for (size_t i = 0; i < scr_fs_rename_worker_count; i++) {
#ifdef _WIN32
    (void)WaitForSingleObject(scr_fs_rename_workers[i], INFINITE);
    CloseHandle(scr_fs_rename_workers[i]);
#else
    (void)pthread_join(scr_fs_rename_workers[i], NULL);
#endif
  }

  scr_fs_rename_lock_enter();
#ifdef SCR_ISOLATED_TLS
  /* Every context drains its in-flight work before it exits. This final
   * process hook owns only the pool threads and cannot touch runtime heaps. */
  if (scr_fs_rename_work) {
    scr_fs_rename_lock_leave();
    scr_trap("scriptc: work queue survived context teardown\n");
  }
  scr_fs_rename_lock_leave();
#else
  scr_fs_rename_lock_leave();
  scr_fs_rename_drop_queues();
#endif
  /* A host-loop library reopens the pool on the next loop_init; executable
   * builds keep their historical shutdown bytes. */
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
  scr_fs_rename_worker_count = 0;
  scr_fs_rename_stopping = false;
  scr_fs_rename_shutdown_registered = false;
#ifdef SCR_ISOLATED_TLS
  /* Worker contexts own their wakes. */
#else
#ifdef _WIN32
  if (scr_fs_rename_wake_global.event != NULL) {
    CloseHandle(scr_fs_rename_wake_global.event);
    scr_fs_rename_wake_global.event = NULL;
  }
#else
  for (int i = 0; i < 2; i++) {
    if (scr_fs_rename_wake_global.fds[i] >= 0) {
      close(scr_fs_rename_wake_global.fds[i]);
      scr_fs_rename_wake_global.fds[i] = -1;
    }
  }
  scr_fs_rename_wake_global.posted = false;
#endif
#endif
#endif /* SCR_LIB && SCR_HOST_LOOP */
}

/* The last live thread instance shut down: stop and join the shared pool,
 * then reset its process-wide state so a later loop_init can spawn fresh
 * workers. Called with no owner left, so no RC payloads remain. */
#ifdef SCR_HOST_LOOP_POOL_OWNERS
static void scr_work_pool_stop(void) {
#ifdef SCR_ISOLATED_TLS
  scr_fs_rename_lock_enter();
  scr_fs_rename_stopping = true;
  scr_fs_rename_broadcast();
  scr_fs_rename_lock_leave();
  for (size_t i = 0; i < scr_fs_rename_worker_count; i++) {
#ifdef _WIN32
    (void)WaitForSingleObject(scr_fs_rename_workers[i], INFINITE);
    CloseHandle(scr_fs_rename_workers[i]);
#else
    (void)pthread_join(scr_fs_rename_workers[i], NULL);
#endif
  }
  scr_fs_rename_lock_enter();
  scr_fs_rename_worker_count = 0;
  scr_fs_rename_stopping = false;
  scr_fs_rename_shutdown_registered = false;
  if (scr_fs_rename_work != NULL) {
    scr_fs_rename_lock_leave();
    scr_trap("scriptc: work queue survived its last host-loop instance\n");
  }
  scr_fs_rename_lock_leave();
#endif
}
#endif /* SCR_HOST_LOOP_POOL_OWNERS */

/* At the loop's sleep step: the jobs this thread completed during the turn
 * join the done queue, so the next turn delivers them, one per checkpoint
 * as pool completions are. Answers whether any joined (the sleep is then
 * skipped). */
static bool scr_fs_renames_promote(void) {
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false;
#endif
  if (scr_fs_rename_next_turn == NULL) return false;
  scr_fs_rename_lock_enter();
  *scr_fs_rename_done_tail = scr_fs_rename_next_turn;
  scr_fs_rename_done_tail = scr_fs_rename_next_turn_tail;
  scr_fs_rename_lock_leave();
  scr_fs_rename_next_turn = NULL;
  scr_fs_rename_next_turn_tail = &scr_fs_rename_next_turn;
  return true;
}

static bool scr_fs_renames_pending(void) {
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false;
#endif
  return scr_fs_rename_pending_count != 0;
}

/* POSIX: the loop polls this fd while completions are pending (-1: none). */
static int scr_fs_renames_pollfd(void) {
#if defined(_WIN32)
  return -1;
#else
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return -1;
#endif
  return SCR_FS_RENAME_WAKE(scr_fs_rename_owner)->fds[0];
#endif
}

/* Windows: the loop's sleep waits on the event (false: no event). */
static bool scr_fs_renames_can_wait(void) {
#if defined(_WIN32)
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false;
#endif
  return SCR_FS_RENAME_WAKE(scr_fs_rename_owner)->event != NULL;
#else
  return false;
#endif
}

#ifdef _WIN32
static void scr_fs_renames_wait(double ms) {
  DWORD timeout = ms >= 4294967294.0 ? 4294967294u : (DWORD)(ms + 0.999);
  (void)WaitForSingleObject(SCR_FS_RENAME_WAKE(scr_fs_rename_owner)->event, timeout);
}
#endif

static bool scr_fs_renames_dispatch(void) {
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false;
#endif
  scr_fs_rename_lock_enter();
  ScrFsRenameOp *op = scr_fs_rename_done;
  if (op != NULL) {
    scr_fs_rename_done = op->next;
    if (scr_fs_rename_done == NULL) scr_fs_rename_done_tail = &scr_fs_rename_done;
  }
  if (scr_fs_rename_done == NULL) scr_fs_rename_wake_drain(SCR_FS_RENAME_WAKE(scr_fs_rename_owner));
  scr_fs_rename_lock_leave();
  if (op == NULL) return false;
  scr_fs_rename_pending_count--;
  if (op->generic) {
    if (!op->ran) op->work(op->payload);
    op->after(op->payload);
    scr_fs_rename_op_release(op);
    return true;
  }
  ScrCaught *caught = NULL;
  ScrError *err = NULL;
  if (op->error != 0) {
    scr_fs_rename_error(op->error, op->oldpath, op->newpath);
    caught = scr_exc_take();
    if (caught && caught->kind == SCR_EXC_OBJ && scr_error_is(caught->payload)) {
      err = (ScrError *)caught->payload;
    }
  }
  op->fn(op->cb, err);
  scr_caught_release(caught);
  scr_fs_rename_op_release(op);
  return true;
}

static void scr_work_submit_op(ScrFsRenameOp *op) {
#ifdef SCR_ISOLATED_TLS
  op->owner = scr_fs_rename_context();
  scr_fs_rename_wake_open(&op->owner->wake);
  scr_fs_rename_pending_count++;
  scr_fs_rename_lock_enter();
#else
  scr_fs_rename_wake_open(&scr_fs_rename_wake_global);
#endif
#if !(defined(SCR_LIB) && defined(SCR_HOST_LOOP))
  if (!scr_fs_rename_shutdown_registered) {
    if (atexit(scr_fs_renames_shutdown) != 0) {
      scr_trap("scriptc: could not register worker cleanup\n");
    }
    scr_fs_rename_shutdown_registered = true;
  }
#endif
#ifndef SCR_ISOLATED_TLS
  scr_fs_rename_pending_count++;
  scr_fs_rename_lock_enter();
#endif
  *scr_fs_rename_work_tail = op;
  scr_fs_rename_work_tail = &op->next;
  int create_error = 0;
  if (scr_fs_rename_worker_count < 4) {
#ifdef _WIN32
    HANDLE worker = CreateThread(NULL, 0, scr_fs_rename_worker, NULL, 0, NULL);
    if (worker != NULL) {
      scr_fs_rename_workers[scr_fs_rename_worker_count] = worker;
      scr_fs_rename_worker_count++;
    } else {
      create_error = EAGAIN;
    }
#else
    pthread_t worker;
    create_error = pthread_create(&worker, NULL, scr_fs_rename_worker, NULL);
    if (create_error == 0) {
      scr_fs_rename_workers[scr_fs_rename_worker_count] = worker;
      scr_fs_rename_worker_count++;
    }
#endif
  }
  if (create_error != 0 && scr_fs_rename_worker_count == 0) {
    /* Submission failure remains asynchronous. Rename preserves its
     * resource error; generic work falls back to the main loop turn. */
    while (scr_fs_rename_work != NULL) {
      ScrFsRenameOp *failed = scr_fs_rename_work;
      scr_fs_rename_work = failed->next;
      failed->error = create_error;
      failed->ran = !failed->generic;
      failed->next = NULL;
#ifdef SCR_ISOLATED_TLS
      *failed->owner->tail = failed;
      failed->owner->tail = &failed->next;
      scr_fs_rename_broadcast();
      scr_fs_rename_wake_post(&failed->owner->wake);
#else
      *scr_fs_rename_done_tail = failed;
      scr_fs_rename_done_tail = &failed->next;
      scr_fs_rename_wake_post(&scr_fs_rename_wake_global);
#endif
    }
    scr_fs_rename_work_tail = &scr_fs_rename_work;
  } else {
    scr_fs_rename_signal();
  }
  scr_fs_rename_lock_leave();
}
#elif defined(__wasi__)
/* WASI Preview 1 has no threads, but rename itself is available. Queue the
 * request and perform it on the next loop turn so callback timing remains
 * asynchronous and the request remains a liveness handle. */
typedef struct ScrFsRenameOp {
  bool generic;
  void *payload;
  ScrWorkFn work;
  ScrWorkFn after;
  ScrWorkFn destroy;
  ScrStr *oldpath;
  ScrStr *newpath;
  ScrClosure *cb;
  ScrFsRenameFn fn;
  struct ScrFsRenameOp *next;
} ScrFsRenameOp;

static ScrFsRenameOp *scr_fs_rename_done = NULL;
static ScrFsRenameOp **scr_fs_rename_done_tail = &scr_fs_rename_done;
static size_t scr_fs_rename_pending_count = 0;

static bool scr_fs_renames_pending(void) { return scr_fs_rename_pending_count != 0; }
static int scr_fs_renames_pollfd(void) { return -1; }
static bool scr_fs_renames_can_wait(void) { return false; }
static bool scr_fs_renames_promote(void) { return false; }

static bool scr_fs_renames_dispatch(void) {
  ScrFsRenameOp *op = scr_fs_rename_done;
  if (op == NULL) return false;
  scr_fs_rename_done = op->next;
  if (scr_fs_rename_done == NULL) scr_fs_rename_done_tail = &scr_fs_rename_done;
  scr_fs_rename_pending_count--;

  if (op->generic) {
    op->work(op->payload);
    op->after(op->payload);
    op->destroy(op->payload);
    free(op);
    return true;
  }

  int error = scr_fs_rename_raw(op->oldpath, op->newpath);
  ScrCaught *caught = NULL;
  ScrError *err = NULL;
  if (error != 0) {
    scr_fs_rename_error(error, op->oldpath, op->newpath);
    caught = scr_exc_take();
    if (caught && caught->kind == SCR_EXC_OBJ && scr_error_is(caught->payload)) {
      err = (ScrError *)caught->payload;
    }
  }
  op->fn(op->cb, err);
  scr_caught_release(caught);
  scr_str_release(op->oldpath);
  scr_str_release(op->newpath);
  scr_closure_release(op->cb);
  free(op);
  return true;
}

#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
/** Releases every queued operation without running it. The WASI arm queues
 * operations straight onto the done queue and performs them on a later loop
 * turn, so a shut-down host-loop session releases them here: their syscalls
 * and callbacks never run, and the paths, callbacks and generic payloads they
 * hold are released with them. */
static void scr_fs_rename_drop_queues(void) {
  ScrFsRenameOp *op = scr_fs_rename_done;
  scr_fs_rename_done = NULL;
  scr_fs_rename_done_tail = &scr_fs_rename_done;
  scr_fs_rename_pending_count = 0;
  while (op != NULL) {
    ScrFsRenameOp *next = op->next;
    if (op->generic) {
      op->destroy(op->payload);
    } else {
      scr_str_release(op->oldpath);
      scr_str_release(op->newpath);
      scr_closure_release(op->cb);
    }
    free(op);
    op = next;
  }
}
#endif
#else
static bool scr_fs_renames_pending(void) { return false; }
static bool scr_fs_renames_dispatch(void) { return false; }
static int scr_fs_renames_pollfd(void) { return -1; }
static bool scr_fs_renames_can_wait(void) { return false; }
static bool scr_fs_renames_promote(void) { return false; }
#endif

void scr_fs_rename_async(ScrStr *oldpath, ScrStr *newpath,
                         ScrClosure *cb, ScrFsRenameFn fn) {
  /* Node validates both paths before queueing the rename: a null byte
   * throws here and the callback never runs. */
  if (!scr_fs_path_ok(oldpath, "oldPath") || !scr_fs_path_ok(newpath, "newPath")) {
    scr_closure_release(cb);
    return;
  }
#if defined(SCR_LIB) && !defined(SCR_HOST_LOOP)
  (void)oldpath; (void)newpath; (void)fn;
  scr_closure_release(cb);
  scr_trap("scriptc: callback-style fs.rename is not supported by this target\n");
#elif defined(__wasi__)
  ScrFsRenameOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->oldpath = scr_str_retain(oldpath);
  op->newpath = scr_str_retain(newpath);
  op->cb = cb;
  op->fn = fn;
  *scr_fs_rename_done_tail = op;
  scr_fs_rename_done_tail = &op->next;
  scr_fs_rename_pending_count++;
#else
  ScrFsRenameOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->oldpath = scr_str_retain(oldpath);
  op->newpath = scr_str_retain(newpath);
  op->cb = cb;
  op->fn = fn;
  scr_work_submit_op(op);
#endif
}

void scr_work_submit(void *payload, ScrWorkFn work, ScrWorkFn after,
                     ScrWorkFn destroy) {
#if defined(SCR_LIB) && !defined(SCR_HOST_LOOP)
  (void)work; (void)after;
  destroy(payload);
  scr_trap("scriptc: native worker jobs are not supported by this target\n");
#elif defined(__wasi__)
  ScrFsRenameOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->generic = true;
  op->payload = payload;
  op->work = work;
  op->after = after;
  op->destroy = destroy;
  *scr_fs_rename_done_tail = op;
  scr_fs_rename_done_tail = &op->next;
  scr_fs_rename_pending_count++;
#else
  ScrFsRenameOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->generic = true;
  op->payload = payload;
  op->work = work;
  op->after = after;
  op->destroy = destroy;
  scr_work_submit_op(op);
#endif
}

#if defined(__wasi__)
static void scr_work_already_done(void *payload) { (void)payload; }
#endif

void scr_work_submit_done(void *payload, ScrWorkFn after, ScrWorkFn destroy) {
#if defined(SCR_LIB) && !defined(SCR_HOST_LOOP)
  (void)after;
  destroy(payload);
  scr_trap("scriptc: native worker jobs are not supported by this target\n");
#else
  ScrFsRenameOp *op = calloc(1, sizeof *op);
  if (!op) scr_trap("scriptc: out of memory\n");
  op->generic = true;
  op->payload = payload;
  op->after = after;
  op->destroy = destroy;
#if defined(__wasi__)
  op->work = &scr_work_already_done; /* the dispatch runs work, then after */
  *scr_fs_rename_done_tail = op;
  scr_fs_rename_done_tail = &op->next;
#else
  op->ran = true;
#ifdef SCR_ISOLATED_TLS
  op->owner = scr_fs_rename_context();
#endif
#if !(defined(SCR_LIB) && defined(SCR_HOST_LOOP))
  if (!scr_fs_rename_shutdown_registered) {
    if (atexit(scr_fs_renames_shutdown) != 0) {
      scr_trap("scriptc: could not register worker cleanup\n");
    }
    scr_fs_rename_shutdown_registered = true;
  }
#endif
  *scr_fs_rename_next_turn_tail = op;
  scr_fs_rename_next_turn_tail = &op->next;
#endif
  scr_fs_rename_pending_count++;
#endif
}

void scr_fs_rename_thunk0(ScrClosure *cb, ScrError *err) {
  (void)err;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* Callback-style crypto completions. The operation validates and computes
 * before enqueueing; delivery is a later macrotask, never synchronous with
 * the API call. The queue owns both references and transfers the Buffer to
 * the emitted callback adapter. */
typedef struct ScrCryptoBytesOp {
  ScrBytes *value; /* a ScrDyn when value_is_dyn */
  bool value_is_dyn;
  ScrError *error;
  ScrClosure *cb;
  ScrCryptoBytesFn fn;
  struct ScrCryptoBytesOp *next;
} ScrCryptoBytesOp;

static SCR_TL ScrCryptoBytesOp *scr_crypto_bytes_head = NULL;
#ifdef SCR_ISOLATED_TLS
static SCR_TL ScrCryptoBytesOp **scr_crypto_bytes_tail;
#else
static SCR_TL ScrCryptoBytesOp **scr_crypto_bytes_tail = &scr_crypto_bytes_head;
#endif
static SCR_TL size_t scr_crypto_bytes_pending_count = 0;
static SCR_TL ScrCryptoBytesOp *scr_crypto_bytes_last = NULL; /* the newest entry */
static SCR_TL bool scr_crypto_bytes_cleanup_registered = false;

static void scr_crypto_bytes_shutdown(void) {
  while (scr_crypto_bytes_head != NULL) {
    ScrCryptoBytesOp *op = scr_crypto_bytes_head;
    scr_crypto_bytes_head = op->next;
    if (op->value_is_dyn) {
      if (op->value) scr_dyn_release((ScrDyn *)op->value);
    } else {
      scr_bytes_release(op->value);
    }
    scr_error_release(op->error);
    scr_closure_release(op->cb);
    free(op);
  }
  scr_crypto_bytes_tail = &scr_crypto_bytes_head;
  scr_crypto_bytes_pending_count = 0;
}

static bool scr_crypto_bytes_pending(void) {
  return scr_crypto_bytes_pending_count != 0;
}

static bool scr_crypto_bytes_dispatch(void) {
  ScrCryptoBytesOp *op = scr_crypto_bytes_head;
  if (op == NULL) return false;
  scr_crypto_bytes_head = op->next;
  if (scr_crypto_bytes_head == NULL) scr_crypto_bytes_tail = &scr_crypto_bytes_head;
  scr_crypto_bytes_pending_count--;
  op->fn(op->cb, op->error, op->value); /* adapter consumes value */
  scr_error_release(op->error);
  scr_closure_release(op->cb);
  free(op);
  return true;
}

void scr_crypto_defer_bytes(ScrBytes *value, ScrError *error, ScrClosure *cb, ScrCryptoBytesFn fn) {
  if (!scr_crypto_bytes_cleanup_registered) {
    if (scr_atexit(scr_crypto_bytes_shutdown) != 0) {
      scr_bytes_release(value);
      scr_error_release(error);
      scr_closure_release(cb);
      scr_trap("scriptc: could not register crypto callback cleanup\n");
    }
    scr_crypto_bytes_cleanup_registered = true;
    scr_crypto_bytes_tail = &scr_crypto_bytes_head;
  }
  ScrCryptoBytesOp *op = malloc(sizeof *op);
  if (!op) {
    scr_bytes_release(value);
    scr_error_release(error);
    scr_closure_release(cb);
    scr_trap("scriptc: out of memory\n");
  }
  op->value = value;
  op->value_is_dyn = false;
  op->error = error;
  op->cb = cb;
  op->fn = fn;
  op->next = NULL;
  *scr_crypto_bytes_tail = op;
  scr_crypto_bytes_tail = &op->next;
  scr_crypto_bytes_last = op;
  scr_crypto_bytes_pending_count++;
}

/* The same queue with a dyn value, which the callback adapter receives in
 * the value slot unchanged (randomFill over an ArrayBuffer passes back the
 * ArrayBuffer itself). */
void scr_crypto_defer_dyn(ScrDyn *value, ScrError *error, ScrClosure *cb, ScrCryptoBytesFn fn) {
  scr_crypto_defer_bytes(NULL, error, cb, fn);
  scr_crypto_bytes_last->value = (ScrBytes *)value;
  scr_crypto_bytes_last->value_is_dyn = true;
}

/* Deferred native callbacks: the fs error-first callbacks (and fs.exists)
 * do their work synchronously and deliver the callback on a later loop
 * turn. The queue is FIFO and its callbacks are macrotasks, one per
 * checkpoint like the worker-pool completions, so nextTicks and microtasks
 * drain between them. Before this queue they rode zero-delay timers,
 * whose 1 ms floor made every callback wait for a timer turn. */
typedef struct ScrLoopDeferred {
  ScrClosure *cb;
  struct ScrLoopDeferred *next;
} ScrLoopDeferred;

static SCR_TL ScrLoopDeferred *scr_loop_deferred_head = NULL;
static SCR_TL ScrLoopDeferred **scr_loop_deferred_tail = NULL;
static SCR_TL size_t scr_loop_deferred_count = 0;
/* Callbacks this turn may deliver: the queue as it stood when the turn's
 * timers ran (libuv's poll phase runs the callbacks that were ready when
 * it began), so a callback that queues another cannot starve timers and
 * immediates. */
static SCR_TL size_t scr_loop_deferred_ready = 0;
static SCR_TL bool scr_loop_deferred_cleanup_registered = false;

static void scr_loop_deferred_shutdown(void) {
  while (scr_loop_deferred_head != NULL) {
    ScrLoopDeferred *d = scr_loop_deferred_head;
    scr_loop_deferred_head = d->next;
    scr_closure_release(d->cb);
    free(d);
  }
  scr_loop_deferred_tail = &scr_loop_deferred_head;
  scr_loop_deferred_count = 0;
  scr_loop_deferred_ready = 0;
}

static bool scr_loop_deferred_pending(void) { return scr_loop_deferred_count != 0; }

static bool scr_loop_deferred_dispatch(void) {
  ScrLoopDeferred *d = scr_loop_deferred_head;
  if (d == NULL || scr_loop_deferred_ready == 0) return false;
  scr_loop_deferred_ready--;
  scr_loop_deferred_head = d->next;
  if (scr_loop_deferred_head == NULL) scr_loop_deferred_tail = &scr_loop_deferred_head;
  scr_loop_deferred_count--;
  ScrClosure *cb = d->cb;
  free(d);
  ((void (*)(ScrClosure *))cb->fn)(cb);
  scr_closure_release(cb);
  return true;
}

void scr_loop_defer(ScrClosure *cb) {
  if (!scr_loop_deferred_cleanup_registered) {
    if (scr_atexit(scr_loop_deferred_shutdown) != 0) {
      scr_closure_release(cb);
      scr_trap("scriptc: could not register deferred callback cleanup\n");
    }
    scr_loop_deferred_cleanup_registered = true;
    scr_loop_deferred_tail = &scr_loop_deferred_head;
  }
  ScrLoopDeferred *d = malloc(sizeof *d);
  if (!d) {
    scr_closure_release(cb);
    scr_trap("scriptc: out of memory\n");
  }
  d->cb = cb;
  d->next = NULL;
  *scr_loop_deferred_tail = d;
  scr_loop_deferred_tail = &d->next;
  scr_loop_deferred_count++;
}

/* ── node:timers/promises ────────────────────────────────────────────
 * The promisified pair: a PENDING void promise a one-shot heap timer
 * (setTimeout) or the immediate queue (setImmediate) fulfills — the
 * resolve closure is scr_make_resolve's void thunk, so settlement wakes
 * awaiting fibers exactly like every other promise, and the armed
 * timer/immediate keeps the loop alive until it fires (Node: an awaited
 * timers/promises sleep holds the process open). Neither throws; the
 * delay rides scr_set_timeout's own Node-exact coercion (clamp to 1,
 * truncate). */

ScrPromise *scr_tp_set_timeout(double ms) {
  ScrPromise *p = scr_promise_new();
  scr_set_timeout(scr_make_resolve(p, 3 /* void */), ms);
  return p;
}

ScrPromise *scr_tp_set_immediate(void) {
  ScrPromise *p = scr_promise_new();
  scr_set_immediate(scr_make_resolve(p, 3 /* void */));
  return p;
}

/* setTimeout(delay, value[, { ref }]) and setImmediate(value[, { ref }]):
 * the value arrives as an already-settled promise of its own type (the
 * Promise.resolve lowering, borrowed), whose settlement the result copies
 * when the timer or immediate fires. `ref: false` unrefs it, so it no
 * longer keeps the loop alive, as in Node. */
static void scr_tp_settle_thunk(ScrClosure *self) {
  ScrPromise *dst = (ScrPromise *)scr_box_get_ref(self->caps[0]);
  ScrPromise *src = (ScrPromise *)scr_box_get_ref(self->caps[1]);
  scr_promise_settle_from(dst, src);
  scr_promise_release(dst);
  scr_promise_release(src);
}

static ScrClosure *scr_tp_settle_closure(ScrPromise *dst, ScrPromise *src) {
  ScrClosure *c = scr_closure_new((void *)&scr_tp_settle_thunk, 2);
  for (int i = 0; i < 2; i++) {
    ScrBox *b = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v, scr_promise_trace_v);
    scr_box_set_ref(b, scr_promise_retain(i == 0 ? dst : src));
    c->caps[i] = b;
  }
  return c;
}

ScrPromise *scr_tp_set_timeout_value(double ms, ScrPromise *value, bool ref) {
  ScrPromise *p = scr_promise_new();
  double handle = scr_set_timeout_handle(scr_tp_settle_closure(p, value), ms);
  if (!ref) scr_timer_unref(handle);
  return p;
}

ScrPromise *scr_tp_set_immediate_value(ScrPromise *value, bool ref) {
  ScrPromise *p = scr_promise_new();
  double handle = scr_set_immediate(scr_tp_settle_closure(p, value));
  if (!ref) scr_immediate_unref(handle);
  return p;
}

/* ── setImmediate as a first-class dyn value ─────────────────────────
 * The global passed AS A FUNCTION VALUE into untyped code (the Node-suite
 * traceCallback shape: `channel.traceCallback(setImmediate, 0, ctx, null,
 * cb)`). The minted dyn callable schedules its own immediate that calls
 * args[0] with the remaining arguments (Node's setImmediate(cb, ...args)
 * contract) and answers undefined (the Immediate handle object has no dyn
 * story — clearImmediate over this value is not modeled). A non-function
 * first argument throws Node's ERR_INVALID_ARG_TYPE synchronously. */

static void scr_imm_dyn_fire(ScrClosure *c) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(c->caps[0]);
  ScrDyn *args = (ScrDyn *)scr_box_get_ref(c->caps[1]);
  ScrDyn *r = scr_dyn_call(fn, args->v.arr.items, args->v.arr.len, "immediate callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
  scr_dyn_release(args);
}

static ScrDyn *scr_imm_dyn_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  if (argc == 0 || args[0]->kind != SCR_DYN_FUNC) {
    static const char msg[] = "The \"callback\" argument must be of type function.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  ScrDyn *rest = scr_dyn_new_arr();
  for (size_t i = 1; i < argc; i++) scr_dyn_arr_push(rest, scr_dyn_retain(args[i]));
  ScrClosure *c = scr_closure_new((void *)scr_imm_dyn_fire, 2);
  c->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[0], scr_dyn_retain(args[0]));
  c->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[1], rest); /* moves */
  scr_set_immediate(c);
  return scr_dyn_retain(scr_dyn_undefined());
}

ScrDyn *scr_set_immediate_dyn_value(void) {
  return scr_dyn_new_func(scr_closure_new((void *)scr_imm_dyn_thunk, 0), scr_imm_dyn_thunk,
                          1, "(cb,...)", "setImmediate");
}

/* ── queueMicrotask ──────────────────────────────────────────────────
 * The READY queue's FIFO is the microtask queue (promise continuations
 * ride it as parked fibers), so a queueMicrotask callback enters the SAME
 * queue as a stackless envelope — one order across both producers, like
 * V8's single microtask queue. scr_resume_fiber runs the closure on the
 * main stack; a throw is an uncaught exception (Node's queueMicrotask),
 * never a rejection. */
void scr_queue_microtask(ScrClosure *cb) {
  ScrFiber *f = scr_mem_calloc(sizeof *f);
  if (!f) scr_oom();
  f->micro_cb = cb; /* ownership moves in */
  scr_ready_push(f);
}

/* ── scheduling in an AsyncLocalStorage context ───────────────────────
 * Programs that enter AsyncLocalStorage stores schedule their timer,
 * interval, setImmediate, process.nextTick and queueMicrotask callbacks
 * through these entry points (the emitter picks them when the program
 * uses the store API), so each callback runs with the stores that were
 * active when it was scheduled, as Node's async resources capture them.
 * With a snapshot active, the callback is wrapped in a closure that
 * installs it around the call; other programs keep the plain entry
 * points. */
static void *scr_als_ctx_retain_v(void *c) { return scr_als_ctx_retain(c); }
static void scr_als_ctx_release_v(void *c) { scr_als_ctx_release(c); }

static void scr_als_bound_fire(ScrClosure *self) {
  ScrClosure *cb = scr_box_get_ref(self->caps[0]);
  ScrAlsCtx **slot = SCR_ALS_SLOT();
  ScrAlsCtx *prev = *slot;
  *slot = scr_box_get_ref(self->caps[1]); /* the slot owns this reference */
  ((void (*)(ScrClosure *))cb->fn)(cb);
  /* An enterWith inside the callback replaced the slot's snapshot; either
   * way the slot's reference is released here. */
  slot = SCR_ALS_SLOT();
  scr_als_ctx_release(*slot);
  *slot = prev;
  scr_closure_release(cb);
}

static ScrClosure *scr_als_bind(ScrClosure *cb /*moves*/) {
  ScrAlsCtx *active = *SCR_ALS_SLOT();
  if (active == NULL) return cb;
  ScrClosure *bound = scr_closure_new((void *)scr_als_bound_fire, 2);
  bound->caps[0] = scr_box_new(SCR_BOX_FUNC);
  scr_box_set_ref(bound->caps[0], cb);
  bound->caps[1] = scr_box_new_obj(scr_als_ctx_retain_v, scr_als_ctx_release_v, NULL);
  scr_box_set_ref(bound->caps[1], scr_als_ctx_retain(active));
  return bound;
}

void scr_set_timeout_als(ScrClosure *cb, double ms) { scr_set_timeout(scr_als_bind(cb), ms); }
double scr_set_interval_als(ScrClosure *cb, double ms) {
  return scr_set_interval(scr_als_bind(cb), ms);
}
double scr_set_timeout_handle_als(ScrClosure *cb, double ms) {
  return scr_set_timeout_handle(scr_als_bind(cb), ms);
}
double scr_set_immediate_als(ScrClosure *cb) { return scr_set_immediate(scr_als_bind(cb)); }
void scr_next_tick_als(ScrClosure *cb) { scr_next_tick(cb); } /* scr_next_tick binds */
void scr_queue_microtask_als(ScrClosure *cb) { scr_queue_microtask(scr_als_bind(cb)); }

/* A typed callback bound to the context active when it was bound: the
 * completion callbacks of callback-style APIs in programs that use
 * AsyncLocalStorage, and AsyncLocalStorage.bind. The bound closure's entry
 * is a thunk the compiler emits per callback signature; it reads the
 * target (scr_als_bound_target), enters the captured context
 * (scr_als_bound_enter), calls the target with its own arguments and
 * restores the caller's context (scr_als_bound_leave). With `always`
 * false an empty context leaves the callback unbound, since the loop runs
 * callbacks with an empty context; AsyncLocalStorage.bind passes true, so
 * a bound function called later inside run() still sees no store. */
ScrClosure *scr_als_bind_closure(ScrClosure *cb /*moves*/, void *thunk, bool always) {
  ScrAlsCtx *active = *SCR_ALS_SLOT();
  if (cb == NULL || (active == NULL && !always)) return cb;
  ScrClosure *bound = scr_closure_new(thunk, 2);
  bound->caps[0] = scr_box_new(SCR_BOX_FUNC);
  scr_box_set_ref(bound->caps[0], cb);
  bound->caps[1] = scr_box_new_obj(scr_als_ctx_retain_v, scr_als_ctx_release_v, NULL);
  scr_box_set_ref(bound->caps[1], scr_als_ctx_retain(active));
  return bound;
}

/* The bound target (+1, released by scr_als_bound_leave). */
ScrClosure *scr_als_bound_target(ScrClosure *self) {
  return scr_box_get_ref(self->caps[0]);
}

/* Enters the captured context; returns the caller's (owned). */
ScrAlsCtx *scr_als_bound_enter(ScrClosure *self) {
  ScrAlsCtx **slot = SCR_ALS_SLOT();
  ScrAlsCtx *prev = *slot;
  *slot = scr_box_get_ref(self->caps[1]); /* the slot owns this reference */
  return prev;
}

/* Restores the caller's context, replacing whatever the target entered
 * (an enterWith inside it), and releases the target. */
void scr_als_bound_leave(ScrAlsCtx *prev, ScrClosure *target) {
  scr_als_restore(prev);
  scr_closure_release(target);
}

/* The checked-dynamic argument form (JS files — common.mustCall wrappers
 * and the suite's invalid-input probes): a non-function throws Node's
 * ERR_INVALID_ARG_TYPE synchronously; a function value is called with
 * zero arguments (Node passes none — extra queueMicrotask arguments are
 * ignored). */
static void scr_micro_dyn_fire(ScrClosure *c) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(c->caps[0]);
  ScrDyn *r = scr_dyn_call(fn, NULL, 0, "queueMicrotask callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
}

/* Node's ERR_INVALID_ARG_TYPE gate over a checked-dynamic timer callback
 * (its "Received ..." rendering): raised after every argument expression
 * evaluates, before the delay converts and before anything schedules.
 * scr_dyn_check_listener carries the identical gate, but scr_dyn_handle.c
 * compiles only for the emitter/net families — a timer-only program must
 * not link that unit, so the gate is inlined here beside the other
 * checked-dynamic entry points the loop owns. */
void scr_timers_check_callback(const ScrDyn *cb) {
  if (cb->kind == SCR_DYN_FUNC) return;
#ifdef SCR_NODE_ISLANDS
  /* A function a Node island made is a function: the timer calls it
   * through its typed view. */
  if (scr_ni_dyn_handle(cb) && scr_ni_dyn_ops != NULL && scr_ni_dyn_ops->is_function(cb)) return;
#endif
  scr_dyn_arg_type_fail("callback", "of type function", cb);
}

/* The closure that calls a dyn function value, or NULL with Node's
 * ERR_INVALID_ARG_TYPE pending for a non-function. The message names what
 * arrived ("Received type number (1)"), as the timer calls' gate does. */
static ScrClosure *scr_micro_dyn_closure(const ScrDyn *cb) {
  if (cb->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("callback", "of type function", cb);
    return NULL;
  }
  ScrClosure *c = scr_closure_new((void *)scr_micro_dyn_fire, 1);
  c->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[0], scr_dyn_retain((ScrDyn *)cb));
  return c;
}

void scr_queue_microtask_dyn(const ScrDyn *cb) {
  ScrClosure *c = scr_micro_dyn_closure(cb);
  if (c) scr_queue_microtask(c);
}

void scr_queue_microtask_dyn_als(const ScrDyn *cb) {
  ScrClosure *c = scr_micro_dyn_closure(cb);
  if (c) scr_queue_microtask_als(c);
}

/* ── the event hooks (scr_events.c) ──────────────────────────────────
 * Process signal/exit events and the piped-stdin surface live in
 * scr_events.c, which links ONLY into binaries whose IR uses those
 * surfaces (the io-hook precedent, gated like scr_regex/scr_fetch):
 * scr_events_install() fills these slots before %main. Event-free
 * builds keep every slot NULL and the loop is byte-identical in
 * behavior. The scr_lib.c hooks live in scr_lib.c and the abnormal-exit
 * code hint in scr_exception.c, so each unit stays self-contained (the
 * runtime C tests link them separately). */

static SCR_TL bool (*scr_events_pending_fn)(void) = NULL;  /* keeps the loop alive */
static SCR_TL bool (*scr_events_watching_fn)(void) = NULL; /* wants the poll sleep */
static SCR_TL void (*scr_events_dispatch_fn)(void) = NULL; /* fire due listeners */
static SCR_TL int (*scr_events_pollfds_fn)(int out[2]) = NULL;

void scr_loop_set_events(bool (*pending)(void), bool (*watching)(void),
                          void (*dispatch)(void), int (*pollfds)(int out[2])) {
  scr_events_pending_fn = pending;
  scr_events_watching_fn = watching;
  scr_events_dispatch_fn = dispatch;
  scr_events_pollfds_fn = pollfds;
}

/* ── the event loop ───────────────────────────────────────────────────── */

static void scr_fiber_wake_scope_leave(ScrPromise *wake, ScrAsyncPromScope scope) {
  scr_async_prom_scope_leave(scope);
  scr_promise_release(wake);
}

static void scr_resume_fiber(ScrFiber *f) {
  if (f->gen_job != NULL) {
    ScrGen *g = f->gen_job;
    scr_mem_free(f);
    scr_async_gen_job(g);
    scr_gen_release(g);
    return;
  }
  /* A queueMicrotask envelope: run the closure on the main stack, no
   * context switch. A throw leaves the exception cell pending — every
   * drain site returns to main's uncaught report, Node's queueMicrotask
   * semantics (uncaughtException, never an unhandled rejection). */
  if (f->micro_cb != NULL) {
    ScrClosure *cb = f->micro_cb;
    scr_mem_free(f);
    ((void (*)(ScrClosure *))cb->fn)(cb);
    scr_closure_release(cb);
    return;
  }
  /* A Promise.all / Promise.race reaction job, also on the main stack. */
  if (f->cb_job) {
    scr_promise_job_run(f);
    return;
  }
  if (f->gen != NULL) {
    scr_async_gen_resume_ready(f->gen);
    return;
  }
#ifdef _WIN32
  /* The loop runs on the main stack; make sure scr_loop_ctx names its
   * fiber handle (a no-op after the first conversion). */
  (void)scr_win_self();
#endif
  ScrPromise *wake = f->wake_promise;
  f->wake_promise = NULL;
  ScrAsyncPromCapture capture = f->wake_capture;
  f->wake_capture.id = 0;
  f->wake_capture.trigger = 0;
  f->wake_capture.tracked = false;
  ScrAsyncPromScope async_scope = {{0, 0, NULL, NULL}, 0, false};
  bool async_tracked = wake != NULL;
  if (async_tracked) async_scope = scr_async_prom_scope_enter(wake);
  else async_scope = scr_async_prom_scope_enter_captured(capture);
  f->return_to = &scr_loop_ctx;
  /* The body continues in the lifetime region it was spawned in. */
  const ScrRgnFiberHooks *regions = atomic_load_explicit(&scr_region_fiber_hooks, memory_order_relaxed);
  void *region_before = regions != NULL ? regions->resume(f->region) : NULL;
#ifdef __wasi__
  scr_current_set(f);
  scr_exc_swap_cell(&f->exc);
  scr_als_active = &f->als;
  if (f->coro != NULL) {
    scr_wasi_coro_resume(f->coro);
  } else {
    /* scr_async_spawn_after's runtime C continuation. Its dependency is
     * settled, so the entry can extract through scr_await_* without a
     * stack switch and then completes in this turn. */
    f->entry(f, f->argpack);
    scr_fiber_finish(f);
  }
  scr_current_set(NULL);
  scr_exc_swap_cell(NULL);
  scr_als_active = &scr_als_main_slot;
  if (regions != NULL) regions->suspend(region_before);
  scr_fiber_wake_scope_leave(wake, async_scope);
#else
  if (f->stackless) {
    /* A stackless async body continues on the loop's stack. */
    scr_current_set(f);
    scr_exc_swap_cell(&f->exc);
    scr_als_active = &f->als;
    scr_coro_resume(f->coro);
    scr_current_set(NULL);
    scr_exc_swap_cell(NULL);
    scr_als_active = &scr_als_main_slot;
    if (regions != NULL) regions->suspend(region_before);
    scr_fiber_wake_scope_leave(wake, async_scope);
  } else {
    scr_switch(&scr_loop_ctx, &f->ctx, f);
    if (regions != NULL) regions->suspend(region_before);
    scr_fiber_wake_scope_leave(wake, async_scope);
    f = scr_loop_reap;
    if (f == NULL) return;
    scr_loop_reap = NULL;
  }
#endif
  if (f->done && !f->direct) {
    scr_promise_release(f->promise);
    scr_fiber_destroy(f);
    scr_fibers_live--;
  }
}

/* Reap granularity while children are pending on the POLLING fallback:
 * the loop polls waitpid(WNOHANG) at least this often instead of sleeping
 * to the next timer deadline. The primary path has no cap — the sleep
 * waits on the child watch (scr_children_wait — kqueue NOTE_EXIT on BSD,
 * pidfd epoll on Linux, the timer deadline riding the wait timeout) and a
 * child's exit wakes it immediately. The fallback covers platforms with
 * neither backend, children whose exit watch could not be armed, and
 * turns where the io poll takes the sleep (curl's fds can't join it). */
#define SCR_CHILD_POLL_MS 1.0

/* Sleep cap while only external io is pending (no timer models its
 * wakeup): the io poll sleeps on REAL fds inside this window (a fetch
 * transfer's sockets wake it early), so a generous cap costs nothing. */
#define SCR_IO_POLL_MS 1000.0

/* Sleep cap while signal handlers or stdin consumers are pending AND the
 * io poll owns the sleep (curl's fd wait retries on EINTR and can't watch
 * the wake pipe): bounded signal/stdin latency during a fetch at 20
 * wakeups/second. The dedicated poll(2) sleep needs no cap — it waits on
 * the wake pipe and fd 0 directly. */
#define SCR_SIGNAL_POLL_MS 50.0

/* The net hook (scr_net.c, when linked — the events-hook shape):
 * `pending` keeps the loop alive while servers/sockets are live,
 * `dispatch` fires at every turn top, and `pollfd` is the unit's poller
 * fd for the idle poll(2) sleep (readable while events are pending —
 * kqueue and epoll fds both behave this way).
 * Net-free builds keep every slot NULL and the loop is byte-identical. */
static SCR_TL bool (*scr_net_pending_fn)(void) = NULL;
static SCR_TL void (*scr_net_dispatch_fn)(void) = NULL;
static SCR_TL int (*scr_net_pollfd_fn)(void) = NULL;

/* Net io without liveness: unref'd sockets and servers still deliver
 * events while the loop runs for other work, but do not keep it alive. */
static SCR_TL bool (*scr_net_io_fn)(void) = NULL;

void scr_loop_set_net_io(bool (*io)(void)) { scr_net_io_fn = io; }

void scr_loop_set_net(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void)) {
  scr_net_pending_fn = pending;
  scr_net_dispatch_fn = dispatch;
  scr_net_pollfd_fn = pollfd;
}

/* The dgram hook (scr_dgram.c, when linked) — the net hook's exact shape:
 * one more set of nullable slots, byte-identical loop behavior when
 * unset. */
static SCR_TL bool (*scr_dgram_pending_fn)(void) = NULL;
static SCR_TL void (*scr_dgram_dispatch_fn)(void) = NULL;
static SCR_TL int (*scr_dgram_pollfd_fn)(void) = NULL;

void scr_loop_set_dgram(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void)) {
  scr_dgram_pending_fn = pending;
  scr_dgram_dispatch_fn = dispatch;
  scr_dgram_pollfd_fn = pollfd;
}

/* The fs.watch hook (scr_watch.c, when linked) — the net hook's exact
 * shape: one more set of nullable slots, byte-identical loop behavior
 * when unset. */
static SCR_TL bool (*scr_watch_pending_fn)(void) = NULL;
static SCR_TL void (*scr_watch_dispatch_fn)(void) = NULL;
static SCR_TL int (*scr_watch_pollfd_fn)(void) = NULL;

void scr_loop_set_watch(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void)) {
  scr_watch_pending_fn = pending;
  scr_watch_dispatch_fn = dispatch;
  scr_watch_pollfd_fn = pollfd;
}

/* Watch io without liveness: an unref'd (or persistent: false) watcher
 * still delivers events while the loop runs for other work, but does not
 * keep it alive — the net_io story one slot over. */
static SCR_TL bool (*scr_watch_io_fn)(void) = NULL;

void scr_loop_set_watch_io(bool (*io)(void)) { scr_watch_io_fn = io; }

/* The child-process hook (scr_child.c, installed with the first spawned
 * child or IPC channel). Programs that never create one keep it NULL and
 * do not link the child unit; WASI never links it. */
static SCR_TL const ScrLoopChildren *scr_loop_children = NULL;

void scr_loop_set_children(const ScrLoopChildren *hooks) { scr_loop_children = hooks; }

/* The foreign-FFI queue hook (scr_ffi.c when a format-5 descriptor exists).
 * Its pending count includes live registrations (reffed by default) and
 * queued deliveries; dispatch runs exactly one callback per loop turn. */
static SCR_TL bool (*scr_ffi_pending_fn)(void) = NULL;
static SCR_TL bool (*scr_ffi_dispatch_fn)(void) = NULL;
static SCR_TL int (*scr_ffi_pollfd_fn)(void) = NULL;
static SCR_TL void (*scr_ffi_stop_fn)(void) = NULL;

void scr_loop_set_ffi(bool (*pending)(void), bool (*dispatch)(void),
                      int (*pollfd)(void), void (*stop)(void)) {
  scr_ffi_pending_fn = pending;
  scr_ffi_dispatch_fn = dispatch;
  scr_ffi_pollfd_fn = pollfd;
  scr_ffi_stop_fn = stop;
}

/* The Node-API async-work and threadsafe-function loop station (scr_napi.c). */
static SCR_TL bool (*scr_napi_pending_fn)(void) = NULL;
static SCR_TL bool (*scr_napi_dispatch_fn)(void) = NULL;
static SCR_TL int (*scr_napi_pollfd_fn)(void) = NULL;
static SCR_TL void (*scr_napi_stop_fn)(void) = NULL;

void scr_loop_set_napi(bool (*pending)(void), bool (*dispatch)(void),
                       int (*pollfd)(void), void (*stop)(void)) {
  scr_napi_pending_fn = pending;
  scr_napi_dispatch_fn = dispatch;
  scr_napi_pollfd_fn = pollfd;
  scr_napi_stop_fn = stop;
}

/* The stream hook (scr_stream.c, when linked): `pending` keeps the loop
 * alive while deferred stream ticks exist, `dispatch` drains them at the
 * TOP of every turn — before the events/net stations, the closest
 * placement to Node's process.nextTick (whose stream emissions these
 * are). No poller fd: ticks are pure CPU work, always ready. */
static SCR_TL bool (*scr_stream_pending_fn)(void) = NULL;
static SCR_TL void (*scr_stream_dispatch_fn)(void) = NULL;

void scr_loop_set_stream(bool (*pending)(void), void (*dispatch)(void)) {
  scr_stream_pending_fn = pending;
  scr_stream_dispatch_fn = dispatch;
}

/* The event-loop metrics hook (scr_perf_loop.c, when linked): `turn` counts
 * one loop turn, `exit` records the loop's end. scr_perf_loop_mark installs
 * them only in programs that read the metrics. */
static SCR_TL void (*scr_loop_metrics_turn_fn)(void) = NULL;
static SCR_TL void (*scr_loop_metrics_exit_fn)(void) = NULL;

void scr_loop_set_metrics_hooks(void (*turn)(void), void (*exit)(void)) {
  scr_loop_metrics_turn_fn = turn;
  scr_loop_metrics_exit_fn = exit;
}

#ifdef SCR_WORKERS
static SCR_TL bool (*scr_workers_pending_fn)(void);
static SCR_TL void (*scr_workers_dispatch_fn)(void);
static SCR_TL bool (*scr_workers_more_fn)(void);
static SCR_TL int (*scr_workers_pollfd_fn)(void);
static SCR_TL bool (*scr_workers_ready_fn)(void);
static SCR_TL void (*scr_workers_wait_fn)(double);

void scr_loop_set_workers(bool (*pending)(void), bool (*ready)(void), void (*dispatch)(void),
                          int (*pollfd)(void), void (*wait)(double)) {
  scr_workers_pending_fn = pending;
  scr_workers_dispatch_fn = dispatch;
  scr_workers_pollfd_fn = pollfd;
  scr_workers_ready_fn = ready;
  scr_workers_wait_fn = wait;
}

void scr_loop_set_workers_more(bool (*more)(void)) { scr_workers_more_fn = more; }
#endif

static bool scr_workers_pending(void) {
#ifdef SCR_WORKERS
  return scr_workers_pending_fn && scr_workers_pending_fn();
#else
  return false;
#endif
}

static void scr_workers_dispatch(void) {
#ifdef SCR_WORKERS
  if (scr_workers_dispatch_fn) scr_workers_dispatch_fn();
#endif
}

static int scr_workers_pollfd(void) {
#ifdef SCR_WORKERS
  return scr_workers_pollfd_fn ? scr_workers_pollfd_fn() : -1;
#else
  return -1;
#endif
}

/* Dispatch hooks yield between event batches when process.nextTick
 * callbacks or fibers are already queued, so ticks and promise jobs
 * interleave with event delivery (Node's checkpoint after each
 * macrotask). */
bool scr_loop_has_ready(void) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) return scr_hosted_queued > 0;
#endif
  return scr_ready_len > 0 || scr_nt_head != NULL;
}

/* The poll phase runs once per loop iteration, like libuv's: the net unit
 * drains the poller at most once between check phases. I/O that becomes
 * ready while this iteration's callbacks run (a loopback connect started
 * by one of them) waits for the next iteration, so immediates queued in
 * the meantime fire first — Node's poll → check order. A full batch polls
 * again without waiting, at most SCR_LOOP_IO_BATCHES times per phase (the
 * count libuv's uv__io_poll uses); later events wait for the next
 * iteration, so timers and immediates still run while sockets stay busy. */
enum { SCR_LOOP_IO_BATCHES = 48 };
static SCR_TL bool scr_loop_io_open = true;
static SCR_TL int scr_loop_io_batches = 0;
bool scr_loop_io_take(void) {
  bool open = scr_loop_io_open;
  scr_loop_io_open = false;
  return open;
}
bool scr_loop_io_more(void) { return ++scr_loop_io_batches < SCR_LOOP_IO_BATCHES; }
void scr_loop_io_reopen(void) { scr_loop_io_open = true; }

#ifdef SCR_NODE_ISLANDS
/* ── the hosted loop (scope-B NI-3) ───────────────────────────────────────
 * Once Node is loaded into the process there is one event loop, Node's,
 * and one set of queues. scr_loop_host (called by scr_node_island.c right
 * after Node starts) migrates the runtime's pending work onto Node's
 * queues in order and points every scheduling primitive at the bridge:
 *
 * - promise jobs and queueMicrotask envelopes (the READY queue) become V8
 *   microtasks, ticks become process.nextTick callbacks, so the jobs of
 *   both sides interleave in one FIFO each, exactly as in Node;
 * - timers become Node timers, created in (deadline, sequence) order with
 *   their remaining delay measured from the moment Node began loading (the
 *   load itself is invisible to timer order, as it is to a program that
 *   runs on Node from the start); immediates become Node immediates;
 * - the runtime's I/O hooks (the scr_loop_set_* slots) are watched by the
 *   bridge: their fds as uv_poll handles, their liveness as the ref of one
 *   handle, always-ready work as an idle handle; scr_loop_hosted_io runs
 *   the dispatch stations with Node's checkpoint after each.
 *
 * Every runtime job runs through scr_loop_hosted_run on the stack of
 * Node's own dispatch, so Node drains ticks and microtasks after it as
 * after any callback. A throw that escapes a job goes through the
 * runtime's uncaught machinery (process 'uncaughtException' listeners)
 * and, unhandled, ends the process as the runtime's main would. */

typedef enum {
  SCR_HJ_FREE = 0,
  SCR_HJ_MICRO = SCR_NODE_JOB_MICROTASK,
  SCR_HJ_TICK = SCR_NODE_JOB_TICK,
  SCR_HJ_TIMER = SCR_NODE_JOB_TIMER,
  SCR_HJ_IMMEDIATE = SCR_NODE_JOB_IMMEDIATE,
  /* Not a scheduled job: the bootstrap's word that the turn the runtime
   * asked it to finish ran to its end (scr_hosted_finish_turn). */
  SCR_HJ_TURN = 5,
} ScrHJobKind;

/* One scheduled runtime job; its token (index + 1) travels through the
 * bridge. Entries move when the table grows: never hold a pointer across
 * a callback. */
typedef struct {
  uint8_t kind;
  bool reffed;
  bool firing;    /* a timer whose callback is running */
  bool cleared;   /* ... and cleared from inside it */
  bool refreshed; /* ... and refreshed from inside it */
  bool due;       /* runs before Node's loop starts (handle 0 until then) */
  uint32_t handle; /* the bridge's timer or immediate */
  uint32_t next_free;
  unsigned long id; /* the program's handle; 0 for plain setTimeout */
  double repeat_ms;
  double delay_ms; /* the original delay: refresh() of a due timer re-arms with it */
  void *p; /* ScrFiber *, ScrNtick *, or the owned ScrClosure * */
} ScrHJob;


static SCR_TL ScrHJob *scr_hjobs = NULL;
static SCR_TL uint32_t scr_hjobs_len = 0, scr_hjobs_cap = 0, scr_hjobs_free = 0;

static uint32_t scr_hjob_new(uint8_t kind, void *p) {
  uint32_t token;
  if (scr_hjobs_free != 0) {
    token = scr_hjobs_free;
    scr_hjobs_free = scr_hjobs[token - 1].next_free;
  } else {
    if (scr_hjobs_len == scr_hjobs_cap) {
      scr_hjobs_cap = scr_hjobs_cap ? scr_hjobs_cap * 2 : 64;
      scr_hjobs = realloc(scr_hjobs, scr_hjobs_cap * sizeof *scr_hjobs);
      if (!scr_hjobs) scr_oom();
    }
    token = ++scr_hjobs_len;
  }
  ScrHJob *j = &scr_hjobs[token - 1];
  memset(j, 0, sizeof *j);
  j->kind = kind;
  j->p = p;
  return token;
}

static ScrHJob *scr_hjob(uint32_t token, uint8_t kind) {
  if (token == 0 || token > scr_hjobs_len) return NULL;
  ScrHJob *j = &scr_hjobs[token - 1];
  return j->kind == kind ? j : NULL;
}

static void scr_hjob_free(uint32_t token) {
  ScrHJob *j = &scr_hjobs[token - 1];
  j->kind = SCR_HJ_FREE;
  j->due = false;
  j->p = NULL;
  j->next_free = scr_hjobs_free;
  scr_hjobs_free = token;
}

/* Work the loop pass was about to run when Node loaded: immediates left in
 * the check phase being run, and timers already due. They run, in that
 * order, before Node's loop starts (scr_loop_run_hosted), as they would
 * have in the phase the switch interrupted; Node would never have started
 * a new turn first. */
static SCR_TL uint32_t *scr_hosted_due = NULL;
static SCR_TL size_t scr_hosted_due_len = 0, scr_hosted_due_cap = 0;

static void scr_hosted_due_push(uint32_t token) {
  if (scr_hosted_due_len == scr_hosted_due_cap) {
    scr_hosted_due_cap = scr_hosted_due_cap ? scr_hosted_due_cap * 2 : 16;
    scr_hosted_due = realloc(scr_hosted_due, scr_hosted_due_cap * sizeof *scr_hosted_due);
    if (!scr_hosted_due) scr_oom();
  }
  scr_hosted_due[scr_hosted_due_len++] = token;
  scr_hjobs[token - 1].due = true;
}

/* Program handle → token, for timers (key id*2) and immediates (id*2+1).
 * Open addressing with linear probing and backward-shift deletion. */
typedef struct {
  unsigned long key; /* 0 = empty */
  uint32_t token;
} ScrHSlot;
static SCR_TL ScrHSlot *scr_hmap = NULL;
static SCR_TL size_t scr_hmap_cap = 0, scr_hmap_len = 0;

static size_t scr_hmap_home(unsigned long key) {
  uint64_t h = (uint64_t)key * UINT64_C(0x9E3779B97F4A7C15);
  return (size_t)(h >> 32) & (scr_hmap_cap - 1);
}

static void scr_hmap_put(unsigned long key, uint32_t token);

static void scr_hmap_grow(void) {
  ScrHSlot *old = scr_hmap;
  size_t old_cap = scr_hmap_cap;
  scr_hmap_cap = old_cap ? old_cap * 2 : 64;
  scr_hmap = calloc(scr_hmap_cap, sizeof *scr_hmap);
  if (!scr_hmap) scr_oom();
  scr_hmap_len = 0;
  for (size_t i = 0; i < old_cap; i++)
    if (old[i].key != 0) scr_hmap_put(old[i].key, old[i].token);
  free(old);
}

static void scr_hmap_put(unsigned long key, uint32_t token) {
  if ((scr_hmap_len + 1) * 2 > scr_hmap_cap) scr_hmap_grow();
  size_t mask = scr_hmap_cap - 1, i = scr_hmap_home(key);
  while (scr_hmap[i].key != 0 && scr_hmap[i].key != key) i = (i + 1) & mask;
  if (scr_hmap[i].key == 0) scr_hmap_len++;
  scr_hmap[i].key = key;
  scr_hmap[i].token = token;
}

static size_t scr_hmap_find(unsigned long key) {
  if (scr_hmap_cap == 0) return SIZE_MAX;
  size_t mask = scr_hmap_cap - 1;
  for (size_t i = scr_hmap_home(key); scr_hmap[i].key != 0; i = (i + 1) & mask)
    if (scr_hmap[i].key == key) return i;
  return SIZE_MAX;
}

static void scr_hmap_delete(unsigned long key) {
  size_t i = scr_hmap_find(key);
  if (i == SIZE_MAX) return;
  size_t mask = scr_hmap_cap - 1;
  for (size_t j = (i + 1) & mask; scr_hmap[j].key != 0; j = (j + 1) & mask) {
    size_t home = scr_hmap_home(scr_hmap[j].key);
    bool stays = i <= j ? (i < home && home <= j) : (i < home || home <= j);
    if (stays) continue;
    scr_hmap[i] = scr_hmap[j];
    i = j;
  }
  scr_hmap[i].key = 0;
  scr_hmap_len--;
}

static uint32_t scr_hmap_token(unsigned long key) {
  size_t i = scr_hmap_find(key);
  return i == SIZE_MAX ? 0 : scr_hmap[i].token;
}

/* ── scheduling ── */

static void scr_hosted_microtask(ScrFiber *f) {
  uint32_t token = scr_hjob_new(SCR_HJ_MICRO, f);
  scr_hosted_queued++;
  scr_loop_hosted->microtask(token);
}

static void scr_hosted_tick(ScrNtick *t) {
  /* Node drops what process.nextTick is given once the exit sequence began
   * (an 'exit' listener's ticks never run), and so does the hosted queue. */
  if (scr_process_exiting()) {
    scr_async_fire_cancel(t->async_ids);
    if (t->cb) scr_closure_release(t->cb);
    else if (t->raw_cancel != NULL) t->raw_cancel();
    scr_mem_free(t);
    return;
  }
  uint32_t token = scr_hjob_new(SCR_HJ_TICK, t);
  scr_hosted_queued++;
  scr_loop_hosted->tick(token);
}

/* Node's timer delay for a remaining time: whole milliseconds, at least
 * one (Node's clamp), rounded up so a timer never fires before its
 * deadline. */
static double scr_hosted_delay(double remaining) {
  if (!(remaining >= 1)) return 1;
  if (remaining > 2147483647.0) return 2147483647.0;
  double delay = (double)(long long)remaining;
  return delay < remaining - 1e-6 ? delay + 1 : delay;
}

/* A runtime timer on Node's loop; a `due` one waits for scr_loop_run_hosted
 * and is armed only if it runs again. */
static void scr_hosted_timer_arm(ScrClosure *cb, double delay, double repeat, double delay_ms,
                                 unsigned long id, bool reffed, bool due) {
  uint32_t token = scr_hjob_new(SCR_HJ_TIMER, cb);
  ScrHJob *j = &scr_hjobs[token - 1];
  j->id = id;
  j->repeat_ms = repeat;
  j->delay_ms = delay_ms;
  j->reffed = reffed;
  if (id != 0) scr_hmap_put(id * 2, token);
  if (due) {
    scr_hosted_due_push(token);
    return;
  }
  uint32_t handle = scr_loop_hosted->timer(delay, repeat, reffed ? 1 : 0, token);
  scr_hjobs[token - 1].handle = handle;
}

static void scr_hosted_timer_push(ScrTimer t) {
  scr_hosted_timer_arm(t.cb, scr_hosted_delay(t.deadline_ms - scr_now_ms()), t.repeat_ms,
                       t.delay_ms, t.id, t.reffed, false);
}

static void scr_hosted_timer_drop(uint32_t token) {
  ScrHJob *j = &scr_hjobs[token - 1];
  ScrClosure *cb = (ScrClosure *)j->p;
  if (j->id != 0) scr_hmap_delete(j->id * 2);
  scr_hjob_free(token);
  scr_closure_release(cb);
}

/* refresh(): re-arm to now + the delay the timer was created with, Node's
 * Timeout.refresh(). A migrated timer's Node handle was created with its
 * remaining delay at handoff, and a due one has no handle yet, so the
 * handle is replaced rather than refreshed. A firing timer's flag makes the
 * run loop keep the re-armed handle when its callback returns. */
static void scr_hosted_timer_rearm(uint32_t token) {
  ScrHJob *j = &scr_hjobs[token - 1];
  if (j->handle != 0) scr_loop_hosted->timer_clear(j->handle);
  j->due = false;
  j->handle = scr_loop_hosted->timer(scr_hosted_delay(j->delay_ms), j->repeat_ms,
                                     j->reffed ? 1 : 0, token);
}

static bool scr_hosted_timer_op(unsigned long id, int op) {
  uint32_t token = scr_hmap_token(id * 2);
  ScrHJob *j = scr_hjob(token, SCR_HJ_TIMER);
  if (j == NULL) return false;
  switch (op) {
  case SCR_HOSTED_CLEAR:
    scr_loop_hosted->timer_clear(j->handle);
    if (j->firing) {
      j->cleared = true; /* dropped when its callback returns */
      scr_hmap_delete(id * 2);
    } else {
      scr_hosted_timer_drop(token);
    }
    return true;
  case SCR_HOSTED_REF:
  case SCR_HOSTED_UNREF:
    j->reffed = op == SCR_HOSTED_REF;
    scr_loop_hosted->timer_ref(j->handle, j->reffed ? 1 : 0);
    return true;
  case SCR_HOSTED_REFRESH:
    if (j->firing) j->refreshed = true;
    scr_hosted_timer_rearm(token);
    return true;
  default:
    return j->reffed;
  }
}

static double scr_hosted_set_immediate(ScrClosure *cb) {
  unsigned long id = scr_interval_next_id++;
  uint32_t token = scr_hjob_new(SCR_HJ_IMMEDIATE, cb);
  scr_hjobs[token - 1].id = id;
  scr_hjobs[token - 1].reffed = true;
  scr_hmap_put(id * 2 + 1, token);
  uint32_t handle = scr_loop_hosted->immediate(1, token);
  scr_hjobs[token - 1].handle = handle;
  return (double)id;
}

static bool scr_hosted_immediate_op(unsigned long id, int op) {
  uint32_t token = scr_hmap_token(id * 2 + 1);
  ScrHJob *j = scr_hjob(token, SCR_HJ_IMMEDIATE);
  if (j == NULL) return false;
  switch (op) {
  case SCR_HOSTED_CLEAR: {
    ScrClosure *cb = (ScrClosure *)j->p;
    scr_loop_hosted->immediate_clear(j->handle);
    scr_hmap_delete(id * 2 + 1);
    scr_hjob_free(token);
    scr_closure_release(cb);
    return true;
  }
  case SCR_HOSTED_REF:
  case SCR_HOSTED_UNREF:
    j->reffed = op == SCR_HOSTED_REF;
    scr_loop_hosted->immediate_ref(j->handle, j->reffed ? 1 : 0);
    return true;
  default:
    return j->reffed;
  }
}

/* Live runtime timers (kind 0) or immediates (kind 1). */
static size_t scr_hosted_count(int kind) {
  uint8_t want = kind == 0 ? SCR_HJ_TIMER : SCR_HJ_IMMEDIATE;
  size_t n = 0;
  for (uint32_t i = 0; i < scr_hjobs_len; i++)
    if (scr_hjobs[i].kind == want && !scr_hjobs[i].cleared) n++;
  return n;
}

/* Loop exit: timers and immediates that never ran (unref'd ones, or what
 * remained at process exit) release their closures, like the plain heap's
 * teardown; Node keeps its objects, which can no longer fire. */
static void scr_hosted_teardown(void) {
  for (uint32_t i = 0; i < scr_hjobs_len; i++) {
    ScrHJob *j = &scr_hjobs[i];
    if ((j->kind == SCR_HJ_TIMER || j->kind == SCR_HJ_IMMEDIATE) && !j->firing) {
      ScrClosure *cb = (ScrClosure *)j->p;
      j->kind = SCR_HJ_FREE;
      j->p = NULL;
      j->next_free = scr_hjobs_free;
      scr_hjobs_free = i + 1;
      scr_closure_release(cb);
    }
  }
  free(scr_hmap);
  scr_hmap = NULL;
  scr_hmap_cap = scr_hmap_len = 0;
}

/* ── running jobs ── */

/* After a runtime callback: an escaped throw goes to the runtime's
 * uncaught machinery (scr_exception.c's scr_exc_settle_hosted), which an
 * FFI program reaches without the loop units too. */



/* The 'rejectionHandled' queue with Node's throw behaviour: a listener
 * throw is an uncaught exception, and the uncaught path decides whether the
 * program continues. A handler that recovers keeps the events the throw
 * had left queued, so delivery resumes with them (Node's own order);
 * without one scr_exc_settle_hosted prints and ends the process. */
static void scr_drain_rejection_handled_or_uncaught(void) {
  while (!scr_drain_rejection_handled()) {
    scr_exc_settle_hosted();
    if (scr_exc_pending()) return; /* the fatal path left it pending */
  }
}

static SCR_TL bool scr_hosted_turn_ran = false;

void scr_loop_hosted_run(uint32_t kind, uint32_t token) {
  switch (kind) {
  case SCR_HJ_MICRO: {
    ScrHJob *j = scr_hjob(token, SCR_HJ_MICRO);
    if (j == NULL) return;
    ScrFiber *f = (ScrFiber *)j->p;
    scr_hjob_free(token);
    scr_hosted_queued--;
    scr_resume_fiber(f);
    break;
  }
  case SCR_HJ_TICK: {
    ScrHJob *j = scr_hjob(token, SCR_HJ_TICK);
    if (j == NULL) return;
    ScrNtick *t = (ScrNtick *)j->p;
    scr_hjob_free(token);
    scr_hosted_queued--;
    scr_ntick_run(t);
    break;
  }
  case SCR_HJ_TIMER: {
    ScrHJob *j = scr_hjob(token, SCR_HJ_TIMER);
    if (j == NULL || j->cleared) return;
    ScrClosure *cb = (ScrClosure *)j->p;
    j->firing = true;
    j->refreshed = false;
    unsigned long firing = scr_hosted_firing;
    scr_hosted_firing = j->id;
    ((void (*)(ScrClosure *))cb->fn)(cb);
    scr_hosted_firing = firing;
    j = &scr_hjobs[token - 1];
    j->firing = false;
    if (j->cleared) {
      j->cleared = false;
      scr_hjob_free(token);
      scr_closure_release(cb);
    } else if (j->due) {
      /* A due timer ran before Node's loop: arm it only to run again. */
      j->due = false;
      if (j->repeat_ms > 0 || j->refreshed) {
        double delay = j->repeat_ms > 0 ? j->repeat_ms : j->delay_ms;
        uint32_t handle =
            scr_loop_hosted->timer(delay, j->repeat_ms, j->reffed ? 1 : 0, token);
        scr_hjobs[token - 1].handle = handle;
      } else {
        scr_hosted_timer_drop(token);
      }
    } else if (j->repeat_ms <= 0 && !j->refreshed) {
      /* A fired one-shot: Node drops its Timeout; the bridge forgets it. */
      scr_loop_hosted->timer_clear(j->handle);
      scr_hosted_timer_drop(token);
    }
    break;
  }
  case SCR_HJ_IMMEDIATE: {
    ScrHJob *j = scr_hjob(token, SCR_HJ_IMMEDIATE);
    if (j == NULL) return;
    ScrClosure *cb = (ScrClosure *)j->p;
    scr_hmap_delete(j->id * 2 + 1);
    unsigned long id = j->id;
    scr_hjob_free(token);
    unsigned long firing = scr_hosted_firing;
    scr_hosted_firing = id;
    ((void (*)(ScrClosure *))cb->fn)(cb);
    scr_hosted_firing = firing;
    scr_closure_release(cb);
    break;
  }
  case SCR_HJ_TURN:
    scr_hosted_turn_ran = true;
    return;
  default:
    /* Island code cleared one of the program's handles by its number
     * (scr_node_island_host.cjs): the runtime's own clear of that handle,
     * as if the program had called it, so its callback is released and the
     * count of live timers stays right. Timers and immediates draw from one
     * id sequence, so the other kind's clear finds nothing here, as in
     * Node. */
    if ((kind & SCR_HOSTED_ISLAND_CLEAR) != 0) {
      double id = (double)((uint64_t)SCR_TIMER_ID_BASE + (((uint64_t)(kind >> 8)) << 32) + token);
      if ((kind & SCR_HOSTED_ISLAND_IMMEDIATE) != 0) scr_clear_immediate(id);
      else scr_clear_interval(id);
    }
    return;
  }
  scr_exc_settle_hosted();
}

/* A promise settled from inside one of V8's reaction jobs (the mirror of an
 * island promise, scr_node_island_handle.c): the reaction job is the turn
 * its native reactions take in Node, so the jobs the settlement queues run
 * in it, in order, instead of each waiting for a microtask of its own.
 * Between _begin and _run the caller only settles promises; a job that
 * queues further jobs queues them on V8 as usual. */
void scr_loop_hosted_settle_begin(void) {
  if (scr_loop_hosted != NULL) scr_settle_collect = true;
}

void scr_loop_hosted_settle_run(void) {
  scr_settle_collect = false;
  size_t n = scr_settle_jobs_len;
  if (n == 0) return;
  /* A job may settle another mirror from a nested reaction job: the list
   * is this call's from here on. */
  ScrFiber **jobs = scr_settle_jobs;
  scr_settle_jobs = NULL;
  scr_settle_jobs_len = scr_settle_jobs_cap = 0;
  for (size_t i = 0; i < n; i++) {
    scr_resume_fiber(jobs[i]);
    scr_exc_settle_hosted();
  }
  if (scr_settle_jobs == NULL) {
    scr_settle_jobs = jobs;
    scr_settle_jobs_cap = n;
  } else {
    free(jobs);
  }
}

/* The rejections the runtime tracks that nobody observed yet; entries
 * observed since they were tracked leave the ledger, as they leave it in
 * a report. */
static bool scr_hosted_unobserved_rejections(void) {
  size_t kept = 0;
  for (size_t i = 0; i < scr_nunhandled; i++) {
    ScrPromise *p = scr_maybe_unhandled[i];
    if (p->state == SCR_PROM_REJECTED && !scr_prom_observed(p)) scr_maybe_unhandled[kept++] = p;
    else scr_promise_release(p);
  }
  scr_nunhandled = kept;
  return kept > 0;
}

/* Runs the rest of Node's turn from inside a tick: the tick queue to
 * exhaustion, the microtasks, and again while a tick is queued, then
 * Node's decision about its own rejections (the bootstrap calls Node's
 * tick callback). Ticks of island code, which the runtime cannot see, run
 * like its own. false: a tick threw, which leaves through Node as an
 * uncaught exception, and the turn is not over. */
static bool scr_hosted_finish_turn(void) {
  ScrStr *name = scr_str_new("turn", 4);
  scr_hosted_turn_ran = false;
  scr_node_island_emit(SCR_NODE_ISLAND_EVENT_TURN, 0, name, 0);
  scr_str_release(name);
  return scr_hosted_turn_ran;
}

/* A deciding tick is queued or running. */
static SCR_TL bool scr_hosted_deciding = false;

/* The deciding tick: the rest of the turn runs inside it, and what is
 * still unobserved then is unhandled. An unhandled rejection ends the
 * process like main's reported-rejection path. When listeners handled
 * them, the turn goes round once more, as Node's does after its own
 * listeners: what they queued belongs to this turn. */
static void scr_hosted_deciding_tick(void) {
  while (scr_hosted_finish_turn() && scr_hosted_unobserved_rejections()) {
    scr_drain_rejection_handled_or_uncaught();
    if (scr_report_unhandled_rejections()) {
      scr_discard_unhandled_rejections();
      scr_process_exit((double)scr_exit_code_hint_get());
    }
    scr_exc_settle_hosted();
  }
  scr_hosted_deciding = false;
}

/* V8 finished a microtask checkpoint. Node decides its unhandled
 * rejections at the end of a turn's processTicksAndRejections: the tick
 * queue to exhaustion, the microtasks, and again while a tick is queued;
 * only then the rejections. A handler that a later tick of the same turn
 * attaches is in time, so V8's checkpoint alone is too early. A rejection
 * nobody observed by now is therefore decided by a tick of the runtime's
 * own, which first runs the rest of the turn. (V8 runs no microtasks from
 * inside this callback, so the turn cannot be finished here.)
 *
 * A rejected main module is the exception: Node's loader ends the program
 * at the promise-job checkpoint that rejects it, before the turn's ticks
 * (the loop pass's root check), so it is decided at once. */
void scr_loop_hosted_microtasks_done(void) {
  /* A handler native code attached since the last checkpoint raises its
   * 'rejectionHandled' now, in this turn's tick phase. */
  scr_drain_rejection_handled_or_uncaught();
  if (scr_nunhandled == 0 || scr_hosted_deciding) return;
  if (!scr_hosted_unobserved_rejections()) return;
  const ScrPromise *root = scr_loop_root;
  if (root != NULL && root->state == SCR_PROM_REJECTED && !scr_prom_observed(root) &&
      !root->top_level_handled) {
    /* Also when Node holds the listeners (below): the report raises the
     * rejection through Node's process._fatalException
     * (scr_uncaught_exception_hook), at once, where handing it to Node's
     * tracking would let the turn's ticks run first. */
    if (scr_report_unhandled_rejections()) {
      scr_discard_unhandled_rejections();
      scr_process_exit((double)scr_exit_code_hint_get());
    }
    scr_exc_settle_hosted();
  }
  if (scr_urj_node_fn != NULL) {
    if (scr_nunhandled == 0) return; /* the main module's rejection was all there was */
    /* Node's `process` holds the listeners (scr_node_island_events.c), so
     * Node decides: each rejection nobody observed becomes the rejection
     * of the promise's V8 promise, which Node tracks like its own. The
     * runtime promise counts as reported: a handler native code attaches
     * later tells Node (scr_rjh_notify_fn). */
    size_t count = scr_nunhandled;
    ScrPromise **reported = malloc(count * sizeof *reported);
    if (!reported) scr_oom();
    memcpy(reported, scr_maybe_unhandled, count * sizeof *reported);
    scr_nunhandled = 0;
    for (size_t i = 0; i < count; i++) {
      ScrPromise *p = reported[i];
      if (p->state == SCR_PROM_REJECTED && !scr_prom_observed(p)) {
        scr_urj_node_fn(p);
        scr_prom_reported(p);
      }
      scr_promise_release(p);
    }
    free(reported);
    return;
  }
  scr_hosted_deciding = true;
  scr_next_tick_raw(scr_hosted_deciding_tick);
}

/* ── the runtime's I/O on Node's loop ── */

static void scr_hosted_io_fd(ScrNodeIoState *st, int fd) {
  if (fd < 0 || st->nfds >= SCR_NODE_IO_MAX_FDS) return;
  st->fds[st->nfds++] = fd;
}

static void scr_hosted_io_cap(ScrNodeIoState *st, double ms) {
  int cap = (int)ms;
  if (st->cap_ms < 0 || cap < st->cap_ms) st->cap_ms = cap;
}

/* The loop pass's liveness and sleep decisions, as Node's loop needs them
 * before each poll phase and after each check phase. */
void scr_loop_hosted_io_state(ScrNodeIoState *st) {
  /* Quiescent before the poll phase: run the turn's scheduled cycle collection
   * first so any tracked promises it reclaims are reported as destroy_pending
   * work on this same pass (the loop wakes for the dispatch that drains it). */
  if (st->phase == SCR_NODE_IO_PREPARE) scr_cyc_collect_scheduled();
  /* A recorded promise destroy waits for the runtime's next dispatch pass
   * (scr_async_prom_destroy_dispatch), which runs its drain inside a Node
   * callback scope. The state report never schedules it: it runs from loop
   * phase handles and the microtasks-completed callback, where a queued tick
   * would not run until something else woke Node's loop. Until the pass, the
   * destroy is live and ready work with a zero cap: the bridge keeps the
   * prepare handle ref'd and the idle handle running, so the loop neither
   * exits nor sleeps in poll while it is queued, even with only an idle
   * referenced handle of Node's own and no timer. */
  bool destroy_pending = scr_async_prom_destroy_pending;
  st->nfds = 0;
  st->alive = 0;
  st->ready = 0;
  st->cap_ms = -1;
  if (destroy_pending) scr_hosted_io_cap(st, 0);
  bool kids = scr_loop_children != NULL && scr_loop_children->pending();
  bool kids_reffed = scr_loop_children != NULL && scr_loop_children->reffed_pending();
  bool kids_failed = scr_loop_children != NULL && scr_loop_children->failed_pending();
  /* exec/execFile's timeout: Node's setTimeout timer keeps the loop alive
   * and wakes it, even for an unref'd child. */
  double kids_deadline =
      scr_loop_children != NULL ? scr_loop_children->next_deadline() : -1;
  bool events = scr_events_pending_fn != NULL && scr_events_pending_fn();
  bool evw = scr_events_watching_fn != NULL && scr_events_watching_fn();
  bool net = scr_net_pending_fn != NULL && scr_net_pending_fn();
  bool net_io = net || (scr_net_io_fn != NULL && scr_net_io_fn());
  bool dgram = scr_dgram_pending_fn != NULL && scr_dgram_pending_fn();
  bool watch = scr_watch_pending_fn != NULL && scr_watch_pending_fn();
  bool watch_io = watch || (scr_watch_io_fn != NULL && scr_watch_io_fn());
  bool ffi = scr_ffi_pending_fn != NULL && scr_ffi_pending_fn();
  bool napi = scr_napi_pending_fn != NULL && scr_napi_pending_fn();
  bool stream = scr_stream_pending_fn != NULL && scr_stream_pending_fn();
  bool renames = scr_fs_renames_pending();
  bool crypto = scr_crypto_bytes_pending();
  bool deferred = scr_loop_deferred_pending();
  bool workers = scr_workers_pending();
#ifdef SCR_NODE_ISLANDS
  /* Island operations another thread posted to this one (the island's
   * thread): ready work that an fd announces. */
  bool islands = scr_ni_remote_pending();
#endif
  /* Deferred native callbacks (the fs callbacks) become deliverable at the
   * end of the turn that queued them and run in the next one, as the loop
   * pass delivers them; Node's own fs requests take a turn or more too. */
  if (st->phase == SCR_NODE_IO_CHECK) scr_loop_deferred_ready = scr_loop_deferred_count;
  /* jobs this thread completed during the turn: delivered next turn */
  bool promoted = st->phase == SCR_NODE_IO_CHECK && scr_fs_renames_promote();
#ifdef SCR_NODE_ISLANDS
  st->alive = kids_reffed || kids_failed || kids_deadline >= 0 || events || net || dgram ||
              watch || ffi || napi || stream || renames || crypto || deferred || workers || islands ||
              destroy_pending;
#else
  st->alive = kids_reffed || kids_failed || kids_deadline >= 0 || events || net || dgram ||
              watch || ffi || napi || stream || renames || crypto || deferred || workers || destroy_pending;
#endif
  /* Queued deferred callbacks keep the poll from sleeping (their work is
   * done; only the delivery waits for the next turn). */
#ifdef SCR_NODE_ISLANDS
  st->ready = stream || crypto || deferred || promoted || kids_failed || islands ||
              destroy_pending || (scr_loop_children != NULL && scr_loop_children->ready());
#else
  st->ready = stream || crypto || deferred || promoted || kids_failed || destroy_pending ||
              (scr_loop_children != NULL && scr_loop_children->ready());
#endif
#ifdef SCR_WORKERS
  if (scr_workers_ready_fn && scr_workers_ready_fn()) st->ready = 1;
#endif
#if !defined(_WIN32) && !defined(__wasi__)
  if (evw && scr_events_pollfds_fn != NULL) {
    int evfds[2];
    int nev = scr_events_pollfds_fn(evfds);
    for (int i = 0; i < nev; i++) scr_hosted_io_fd(st, evfds[i]);
  }
  if (net_io) {
    int fd = scr_net_pollfd_fn != NULL ? scr_net_pollfd_fn() : -1;
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_SIGNAL_POLL_MS);
  }
  if (dgram) {
    int fd = scr_dgram_pollfd_fn != NULL ? scr_dgram_pollfd_fn() : -1;
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_SIGNAL_POLL_MS);
  }
  if (watch_io) {
    int fd = scr_watch_pollfd_fn != NULL ? scr_watch_pollfd_fn() : -1;
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_SIGNAL_POLL_MS);
  }
  if (ffi) {
    int fd = scr_ffi_pollfd_fn != NULL ? scr_ffi_pollfd_fn() : -1;
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
  if (napi) {
    int fd = scr_napi_pollfd_fn != NULL ? scr_napi_pollfd_fn() : -1;
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
  if (kids) {
    int fd = scr_loop_children->wake_fd();
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
  if (renames) {
    int fd = scr_fs_renames_pollfd();
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
  if (workers) {
    int fd = scr_workers_pollfd();
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
#ifdef SCR_NODE_ISLANDS
  /* The wake fd is watched whether or not an operation is queued already:
   * one posted between this state and the poll must wake the poll, and the
   * pending count alone cannot. It is not liveness: an idle process still
   * sleeps until its own next deadline. */
  {
    int fd = scr_ni_remote_pollfd();
    if (fd >= 0) scr_hosted_io_fd(st, fd);
    else if (islands) scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
  }
#endif
#else
  (void)evw;
#ifdef SCR_NODE_ISLANDS
  if (evw || net_io || dgram || watch_io || ffi || kids || renames || workers || napi || islands)
#else
  /* The win32 and WASI hosted arms have no waitable fd for a Node-API
   * notification: the capped sleep is what notices it, and without `napi`
   * here a queued threadsafe-function callback waits for Node's own next
   * deadline. */
  if (evw || net_io || dgram || watch_io || ffi || kids || renames || workers || napi)
#endif
    scr_hosted_io_cap(st, SCR_CHILD_POLL_MS);
#endif
  /* exec/execFile's timeout deadline caps the sleep, as Node's timer does. */
  if (kids_deadline >= 0) {
    double wait = kids_deadline - scr_now_ms();
    scr_hosted_io_cap(st, wait > 0 ? wait : 0);
  }
}

/* The end of one runtime macrotask inside a dispatch station: the throw
 * it left, then Node's checkpoint (ticks and microtasks of both sides). */
static void scr_hosted_macrotask_done(void) {
  scr_exc_settle_hosted();
  scr_drain_rejection_handled_or_uncaught();
  scr_loop_hosted->checkpoint(0);
}

/* One pass over the dispatch stations, in the loop pass's order: worker
 * completions and deferred callbacks one per checkpoint, then the event,
 * socket, watch and child stations. */
void scr_loop_hosted_io(void) {
  /* Once per loop iteration (the bridge calls this at most once per turn):
   * the poll phase is open again, as after the pass's check phase. */
  scr_loop_io_open = true;
  scr_loop_io_batches = 0;
  /* Island operations posted by other threads run first: their callers are
   * blocked until they answer. */
#ifdef SCR_NODE_ISLANDS
  scr_ni_remote_dispatch();
#endif
  while (scr_fs_renames_pending() && scr_fs_renames_dispatch()) scr_hosted_macrotask_done();
  while (scr_crypto_bytes_pending() && scr_crypto_bytes_dispatch()) scr_hosted_macrotask_done();
  while (scr_loop_deferred_dispatch()) scr_hosted_macrotask_done();
  if (scr_ffi_dispatch_fn != NULL && scr_ffi_dispatch_fn()) scr_hosted_macrotask_done();
  if (scr_napi_dispatch_fn != NULL && scr_napi_dispatch_fn()) scr_hosted_macrotask_done();
  if (scr_stream_dispatch_fn != NULL) {
    scr_stream_dispatch_fn();
    scr_hosted_macrotask_done();
  }
  scr_workers_dispatch();
  scr_hosted_macrotask_done();
  if (scr_events_dispatch_fn != NULL) {
    scr_events_dispatch_fn();
    scr_hosted_macrotask_done();
  }
  if (scr_net_dispatch_fn != NULL) {
    scr_net_dispatch_fn();
    scr_hosted_macrotask_done();
  }
  if (scr_dgram_dispatch_fn != NULL) {
    scr_dgram_dispatch_fn();
    scr_hosted_macrotask_done();
  }
  if (scr_watch_dispatch_fn != NULL) {
    scr_watch_dispatch_fn();
    scr_hosted_macrotask_done();
  }
  if (scr_loop_children != NULL && scr_loop_children->pending()) {
#if !defined(_WIN32) && !defined(__wasi__)
    (void)scr_loop_children->wait(0);
#endif
    scr_loop_children->poll();
    scr_hosted_macrotask_done();
  }
  /* Last, so the destroys of promises the stations above released drain in
   * this same pass: the checkpoint runs the drain's tick before the bridge
   * returns to Node's loop. */
  if (scr_async_prom_destroy_dispatch()) scr_hosted_macrotask_done();
}

/* ── the switch ── */

void scr_loop_host(const ScrNodeBridge *bridge, double since_ms) {
  if (scr_loop_hosted != NULL) return;
  scr_loop_hosted = bridge;
  scr_hosted_continue_turn = scr_pass_phase == SCR_PASS_IO || scr_pass_phase == SCR_PASS_TIMERS;
  scr_hosted_microtasks_first = scr_in_microtask;
  bridge->host_loop();
  /* Promise jobs, FIFO. */
  while (scr_ready_len > 0) {
    ScrFiber *f = scr_ready[scr_ready_head++];
    scr_ready_len--;
    scr_hosted_microtask(f);
  }
  scr_ready_head = 0;
  /* Ticks, FIFO. */
  ScrNtick *t = scr_nt_head;
  scr_nt_head = scr_nt_tail = NULL;
  while (t != NULL) {
    ScrNtick *next = t->next;
    t->next = NULL;
    scr_hosted_tick(t);
    t = next;
  }
  /* Immediates in queue order, keeping their handles. Those of a check
   * phase the switch interrupted finish it before Node's loop starts. */
  for (size_t i = scr_immediates_head; i < scr_nimmediates; i++) {
    ScrImmediate *im = &scr_immediates[i];
    if (im->cb == NULL) continue;
    ScrClosure *cb = im->cb;
    bool reffed = im->reffed;
    unsigned long id = im->id;
    im->cb = NULL;
    uint32_t token = scr_hjob_new(SCR_HJ_IMMEDIATE, cb);
    scr_hjobs[token - 1].id = id;
    scr_hjobs[token - 1].reffed = reffed;
    scr_hmap_put(id * 2 + 1, token);
    if (i < scr_check_end) {
      scr_hosted_due_push(token);
      continue;
    }
    uint32_t handle = bridge->immediate(reffed ? 1 : 0, token);
    scr_hjobs[token - 1].handle = handle;
  }
  scr_check_end = 0;
  /* Timers in (deadline, sequence) order; those already due when Node
   * began loading run before Node's loop starts, as the interrupted pass
   * would have run them. */
  while (scr_ntimers > 0) {
    ScrTimer tm = scr_timer_pop();
    scr_hosted_timer_arm(tm.cb, scr_hosted_delay(tm.deadline_ms - since_ms), tm.repeat_ms,
                         tm.delay_ms, tm.id, tm.reffed, tm.deadline_ms <= since_ms);
  }
  scr_reffed_timers = 0;
  scr_nimmediates = scr_immediates_head = 0;
  scr_pending_immediates = scr_reffed_immediates = 0;
  for (size_t i = scr_check_raw_head; i < scr_check_raw_len; i++)
    scr_next_tick_raw(scr_check_raw[i]);
  scr_check_raw_len = scr_check_raw_head;
}

bool scr_loop_is_hosted(void) { return scr_loop_hosted != NULL; }

static void scr_loop_run_hosted(bool first_checkpoint) {
  scr_loop_hosted->checkpoint(first_checkpoint || scr_hosted_microtasks_first ? 1 : 0);
  /* The interrupted phase's work, each followed by Node's checkpoint. A
   * due entry cleared meanwhile is gone (or its token reused, not due). */
  for (size_t i = 0; i < scr_hosted_due_len; i++) {
    uint32_t token = scr_hosted_due[i];
    if (token == 0 || token > scr_hjobs_len || !scr_hjobs[token - 1].due) continue;
    uint8_t kind = scr_hjobs[token - 1].kind;
    if (kind == SCR_HJ_IMMEDIATE) scr_hjobs[token - 1].due = false;
    scr_loop_hosted_run(kind, token);
    scr_loop_hosted->checkpoint(0);
  }
  free(scr_hosted_due);
  scr_hosted_due = NULL;
  scr_hosted_due_len = scr_hosted_due_cap = 0;
  /* process.exitCode is Node's property once Node is loaded: native code's
   * assignments went to it, so its value when the loop ends is the
   * program's code (0: unset, or set to 0). */
  int code = scr_loop_hosted->run_loop(scr_hosted_continue_turn ? 1 : 0);
  scr_exit_code_note(code);
}
#endif /* SCR_NODE_ISLANDS */

/* The process.nextTick queue to exhaustion, ticks queued meanwhile
 * included. false: a tick threw (uncaught, pending). */
static bool scr_loop_run_ticks(void) {
  while (scr_nt_head != NULL) {
    ScrNtick *t = scr_nt_head;
    scr_nt_head = t->next;
    if (scr_nt_head == NULL) scr_nt_tail = NULL;
    scr_ntick_run(t);
    if (scr_exc_pending()) return false;
  }
  return true;
}

/* The checkpoint after a macrotask callback (processTicksAndRejections):
 * ticks to exhaustion, then promise jobs to exhaustion, and back while
 * either has work. false: a tick threw (uncaught, pending). */
static bool scr_loop_run_checkpoint(void) {
  while (scr_nt_head != NULL || scr_ready_len > 0) {
    if (!scr_loop_run_ticks()) return false;
    while (scr_ready_len > 0) {
      ScrFiber *f = scr_ready[scr_ready_head++];
      scr_ready_len--;
      SCR_RESUME_JOB(f);
    }
  }
  return true;
}

/* A checkpoint for a dispatch station that batches several event callbacks
 * in one C call (scr_children_poll's reap sweep). Node drains the
 * nextTick/microtask queue after every callback it invokes from C++, so a
 * tick one callback queued — the late send a child's 'disconnect' handler
 * arms — runs before the station's next callback, that child's 'exit'.
 * Hosted (Node owns the queues), no drain happens here: Node's own
 * checkpoint already does it. */
bool scr_loop_drain_checkpoint(void) {
#ifdef SCR_NODE_ISLANDS
  if (scr_loop_hosted != NULL) return true;
#endif
  if (!scr_loop_started) return true;
  return scr_loop_run_checkpoint();
}

/* Defined beside the death rule at the end of the pass (the 'beforeExit'
 * branch re-tests it after listeners ran). */
static bool scr_loop_has_reffed_work(void);

/* Resolve the Atomics.waitAsync waiters a callback notified since the turn
 * began, and report whether the settlement queued reaction work (a promise
 * job or a nextTick) that must drain before the turn goes on. Node resolves
 * the waiter's promise as a promise job at the checkpoint that notified it;
 * the loop's own settle runs only at a turn's top, which a notify from the
 * last microtask of an exhausted turn never reaches — without this the
 * promise would stay pending even though notify answered 1. */
static bool scr_loop_settle_wait_async(void) {
  scr_atomics_waitasync_settle();
  return scr_ready_len > 0 || scr_nt_head != NULL;
}

static bool scr_loop_run_pass(ScrPromise *top_level, bool first_checkpoint) {
  /* The FIRST checkpoint after the synchronous main body runs promise
   * jobs BEFORE the first tick drain: Node's main-module evaluation is
   * itself awaited (the runMain continuation is a microtask queued after
   * the body's own), so microtasks scheduled during the body beat ticks
   * scheduled during the body exactly once, at startup — differentially
   * pinned. Every later checkpoint drains ticks first. */
  bool rejection_failed = false;
  /* Timers armed during a turn belong to the NEXT turn's timers phase, not
   * this one, with one boundary: the turn's STARTUP CHECKPOINT. Node's loop
   * fixes the timers phase's set when it enters it, and the ticks/microtasks
   * that run before that phase count as already queued — a due timer a
   * process.nextTick callback arms during startup runs before this turn's
   * immediates. Timers armed later, by the turn's I/O callbacks (or by a
   * callback those restart the checkpoint through), belong to the next turn:
   * a setTimeout(fn, 0) an I/O callback arms cannot overtake the setImmediate
   * that callback arms after it. Without that cutoff the clock decided the
   * order — when the turn crossed a millisecond boundary the zero-delay timer
   * was already due and ran first (observed with
   * 5615-next-tick-callback-phases.ts under ASan).
   *
   * The snapshot is therefore taken once per turn, after its startup
   * checkpoint drains and BEFORE the I/O dispatch stations. `taken` keeps a
   * same-turn restart (a callback queued ticks) from recapturing after those
   * callbacks already armed timers; the flag resets when the turn completes.
   * One scr_loop_run_pass call runs many turns, so it cannot be captured once
   * per call — that would strand every timer armed in an earlier turn. */
  unsigned long long timer_seq_at_turn_start = scr_timer_seq;
  bool timer_snapshot_taken = false;
  for (;;) {
    if (SCR_PASS_HANDED_OVER()) return rejection_failed;
    if (top_level != NULL && top_level->state == SCR_PROM_REJECTED) break;
    /* A notify or timeout settled an Atomics.waitAsync waiter: its reaction
     * jobs must run in this turn's checkpoint, before timers. */
    scr_atomics_waitasync_settle();
    /* process.nextTick callbacks BEFORE promise jobs (Node's checkpoint
     * order): the tick queue to exhaustion, then the microtask queue to
     * exhaustion, and back while either has work — a microtask's
     * nextTick runs before the turn proceeds, but never preempts the
     * microtask queue mid-drain (V8 drains it fully). A tick's uncaught
     * throw ends the loop like any listener's (main reports it). */
    if (!first_checkpoint && !scr_loop_run_ticks()) return false;
    /* Microtasks to exhaustion (Node: promise jobs before timers). */
    while (scr_ready_len > 0) {
      ScrFiber *f = scr_ready[scr_ready_head++];
      scr_ready_len--;
      SCR_RESUME_JOB(f);
    }
    first_checkpoint = false;
    if (SCR_PASS_HANDED_OVER()) return rejection_failed; /* in a tick or a promise job */
    /* The ESM loader observes a rejected entry evaluation at a promise-job
     * checkpoint and terminates before later ref'd timers or I/O can run.
     * Wait until this checkpoint's ready queue is drained — the root's
     * rejection handler is itself promise-job ordered — then leave through
     * the normal teardown below. A fulfilled root deliberately does not
     * stop the loop. */
    if (top_level != NULL && top_level->state == SCR_PROM_REJECTED) break;
    if (scr_nt_head != NULL) continue;
    /* Node decides unhandled rejections at the END of each complete
     * nextTick/microtask checkpoint, before advancing to timers or I/O.
     * A rejected executable module root wins over OTHER rejections from
     * this same checkpoint (the root check above); rejections from an
     * earlier checkpoint have already delivered here. Handled listeners
     * may enqueue more jobs or ref'd work, so return to the checkpoint
     * head instead of declaring the loop exhausted underneath them. */
    /* A handler attached since the previous checkpoint raises its
     * 'rejectionHandled' now, after this turn's ticks and jobs (Node's
     * moment for it) and with the listeners registered now. */
    if (!scr_drain_rejection_handled()) return false;
    if (SCR_PASS_HANDED_OVER()) return rejection_failed; /* in a rejection listener */
    if (scr_report_unhandled_rejections()) {
      rejection_failed = true;
      break;
    }
    if (SCR_PASS_HANDED_OVER()) return rejection_failed; /* in a rejection listener */
    /* This checkpoint's last microtask may have notified a waitAsync waiter:
     * resolve it here so its reaction is a promise job of this checkpoint
     * (Node's order), before the turn advances to timers and I/O. */
    scr_atomics_waitasync_settle();
    if (scr_ready_len > 0 || scr_nt_head != NULL || scr_nunhandled > 0 || scr_rjh_pending())
      continue;
    /* This turn's startup checkpoint is drained: its ticks and microtasks
     * are queued work, so a due timer they armed belongs to this turn's
     * timers phase. Everything after this point (the I/O stations below
     * included) belongs to the next turn. */
    if (!timer_snapshot_taken) {
      timer_seq_at_turn_start = scr_timer_seq;
      timer_snapshot_taken = true;
    }
    /* Quiescent between turns (microtasks drained, nothing running):
     * collect any cycles the turn left behind. One SCHEDULED pass — almost
     * always a nursery one, sized to the turn's own garbage. A full sweep
     * here would walk the whole live heap every turn, which is precisely
     * what the generations exist to avoid. No-op on an empty buffer. */
    scr_cyc_collect_scheduled();
    /* Completed callback-style worker jobs are delivered on the main
     * runtime thread. A worker may have finished while synchronous user code
     * occupied that thread. Deliver exactly one completion per checkpoint:
     * Node drains nextTicks and microtasks after each native callback before
     * invoking the next ready callback. */
    SCR_PASS_PHASE(SCR_PASS_IO);
    if (scr_fs_renames_pending()) {
      bool dispatched = scr_fs_renames_dispatch();
      if (scr_exc_pending()) return false;
      if (dispatched) continue;
    }
    if (scr_crypto_bytes_pending()) {
      bool dispatched = scr_crypto_bytes_dispatch();
      if (scr_exc_pending()) return false;
      if (dispatched) continue;
    }
    if (scr_loop_deferred_pending()) {
      bool dispatched = scr_loop_deferred_dispatch();
      if (scr_exc_pending()) return false;
      if (dispatched) continue;
    }
    /* Foreign native callbacks are macrotasks. Deliver one, then restart at
     * the microtask checkpoint before considering the next queued post. */
    if (scr_ffi_dispatch_fn != NULL && scr_ffi_dispatch_fn()) {
      if (scr_exc_pending()) return false;
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL || scr_nunhandled > 0 || scr_rjh_pending())
        continue;
    }
    if (scr_napi_dispatch_fn != NULL && scr_napi_dispatch_fn()) {
      if (scr_exc_pending()) return false;
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL || scr_nunhandled > 0 || scr_rjh_pending())
        continue;
    }
    /* Stream tick dispatch (scr_stream.c, when linked): the deferred
     * next-tick emissions ('data' flow kicks, 'readable'/'end'/'finish'/
     * 'drain'/'error'/'close') fire now, FIRST — the nextTick station.
     * Listeners may enqueue microtasks or more ticks — restart the turn
     * so those drain first. */
    if (scr_stream_dispatch_fn != NULL) {
      scr_stream_dispatch_fn();
      if (scr_exc_pending()) return false; /* uncaught throw in a listener */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
      if (scr_stream_pending_fn != NULL && scr_stream_pending_fn()) continue;
    }
#ifdef SCR_NODE_ISLANDS
    /* Island operations posted by other threads run here; each caller is
     * blocked until its answer exists. Restart the turn so the jobs the
     * served operation queued drain first. */
    if (scr_ni_remote_pending()) {
      scr_ni_remote_dispatch();
      if (scr_exc_pending()) return false;
      /* A worker's operation may be the program's first island use: Node
       * started inside the dispatch, and the pass ends there like after any
       * callback that loaded Node. */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      continue;
    }
#endif
    scr_workers_dispatch();
    if (scr_exc_pending()) return false;
    if (SCR_PASS_HANDED_OVER()) return rejection_failed;
    if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
#ifdef SCR_WORKERS
    if (scr_workers_more_fn != NULL && scr_workers_more_fn()) continue;
#endif
    /* Event dispatch (scr_events.c, when linked): watched signals
     * delivered since the last turn fire their listeners now (macrotasks,
     * like timers), then stdin — while a consumer exists, probe fd 0 and
     * deliver one arrived chunk / the EOF events. Both may enqueue
     * microtasks — restart the turn so those drain first. */
    if (scr_events_dispatch_fn != NULL) {
      scr_events_dispatch_fn();
      if (scr_exc_pending()) return false; /* uncaught throw in a listener */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
    }
    /* Net dispatch (scr_net.c, when linked): accepts, arrived data,
     * connect completions, and the deferred listening/error/close emits
     * fire now (macrotasks, like the events hook). Callbacks may enqueue
     * microtasks — restart the turn so those drain first. */
    if (scr_net_dispatch_fn != NULL) {
      scr_net_dispatch_fn();
      if (scr_exc_pending()) return false; /* uncaught throw in a listener */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
    }
    /* Dgram dispatch (scr_dgram.c, when linked): arrived datagrams and
     * the deferred listening/connect/error/close emits (plus pending
     * dns.lookup callbacks) fire now — the net hook's exact station. */
    if (scr_dgram_dispatch_fn != NULL) {
      scr_dgram_dispatch_fn();
      if (scr_exc_pending()) return false; /* uncaught throw in a listener */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
    }
    /* Watch dispatch (scr_watch.c, when linked): file events queued on
     * the unit's event backend fire their FSWatcher listeners now — the
     * net hook's exact station. */
    if (scr_watch_dispatch_fn != NULL) {
      scr_watch_dispatch_fn();
      if (scr_exc_pending()) return false; /* uncaught throw in a listener */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
    }
    /* Reap spawned children and fire their listeners (before timers,
     * like Node's nextTick-ish spawn-failure "error"). A callback may
     * enqueue microtasks or spawn again — restart the turn if so.
     * EXCEPT when ONLY unref'd children remain: Node's liveness check
     * precedes any further poll/reap, so once nothing reffed holds the
     * loop their pending exits are DROPPED at loop exit — never
     * delivered. Without this gate the kill-then-exit shape (a timer's
     * last act kills an unref'd child) would race machine timing: a
     * death landing before this sweep fired its 'exit' where Node
     * deterministically never does. The teardown below releases the
     * undelivered listeners, so the RC audit stays clean. */
    if (scr_loop_children != NULL && scr_loop_children->pending()) {
      bool held =
          scr_reffed_timers > 0 || scr_reffed_immediates > 0 ||
          scr_loop_children->reffed_pending() ||
          /* a pending exec/execFile timeout keeps the loop turning */
          scr_loop_children->next_deadline() >= 0 ||
          /* spawn failures settle regardless: their 'error' is a
           * next-tick event, delivered even on an unref'd child */
          scr_loop_children->failed_pending() ||
          (scr_events_pending_fn != NULL && scr_events_pending_fn()) ||
          (scr_net_pending_fn != NULL && scr_net_pending_fn()) ||
          (scr_dgram_pending_fn != NULL && scr_dgram_pending_fn()) ||
          (scr_watch_pending_fn != NULL && scr_watch_pending_fn()) ||
          (scr_ffi_pending_fn != NULL && scr_ffi_pending_fn()) ||
          (scr_napi_pending_fn != NULL && scr_napi_pending_fn()) ||
          scr_fs_renames_pending() || scr_crypto_bytes_pending() || scr_loop_deferred_pending() ||
          scr_workers_pending()
          ;
      if (held) {
        scr_loop_children->poll();
        if (scr_exc_pending()) return false; /* uncaught throw in a listener */
        if (SCR_PASS_HANDED_OVER()) return rejection_failed;
        if (scr_ready_len > 0 || scr_nt_head != NULL) continue;
      }
    }
    /* Deferred stream ticks are always-ready work: never sleep or exit
     * while any exist (the dispatch above drains them, so reaching here
     * with ticks pending means a dispatch station enqueued more). User
     * nextTicks enqueued by a station listener are the same story. */
    if (scr_stream_pending_fn != NULL && scr_stream_pending_fn()) continue;
    if (scr_nt_head != NULL) continue;
    if (SCR_PASS_HANDED_OVER()) return rejection_failed; /* never wait once Node's loop does */
    /* A station callback in this turn may have notified a waitAsync waiter
     * with no ref'd work left behind: resolve it and drain its reaction
     * rather than ending the loop with the promise pending. */
    if (scr_loop_settle_wait_async()) continue;
    bool kids = scr_loop_children != NULL && scr_loop_children->pending();
    bool kids_reffed = scr_loop_children != NULL && scr_loop_children->reffed_pending();
    /* exec/execFile's timeout: the deadline keeps the loop alive and wakes
     * it, like Node's setTimeout timer. */
    double kids_deadline =
        scr_loop_children != NULL ? scr_loop_children->next_deadline() : -1;
    bool events = scr_events_pending_fn != NULL && scr_events_pending_fn();
    bool net = scr_net_pending_fn != NULL && scr_net_pending_fn();
    /* `net` keeps the process alive; `net_io` (unref'd handles too) decides
     * whether the sleep polls the net unit's fd */
    bool net_io = net || (scr_net_io_fn != NULL && scr_net_io_fn());
    bool dgram = scr_dgram_pending_fn != NULL && scr_dgram_pending_fn();
    /* `watch` keeps the process alive; `watch_io` (unref'd watchers too)
     * decides whether the sleep polls the watch unit's fd */
    bool watch = scr_watch_pending_fn != NULL && scr_watch_pending_fn();
    bool watch_io = watch || (scr_watch_io_fn != NULL && scr_watch_io_fn());
    bool ffi = scr_ffi_pending_fn != NULL && scr_ffi_pending_fn();
    bool napi = scr_napi_pending_fn != NULL && scr_napi_pending_fn();
    bool renames = scr_fs_renames_pending();
    bool crypto = scr_crypto_bytes_pending() || scr_loop_deferred_pending();
    bool workers = scr_workers_pending();
#ifdef SCR_NODE_ISLANDS
    /* Island operations another thread posted to this one (the island's
     * thread). Their callers are blocked until they run. */
    bool islands = scr_ni_remote_pending();
#endif
    /* Timer liveness counts only REF'd timers: an unref'd timer stays in
     * the heap (and fires if the loop runs on for other reasons) but does
     * not by itself keep the process alive — Node's unref semantics.
     * Children follow the same rule: an unref'd child is still REAPED
     * while the loop runs (kids drives the sweeps and sleeps above) but
     * only reffed ones keep the process alive. */
#ifdef SCR_NODE_ISLANDS
    if (scr_reffed_timers == 0 && scr_reffed_immediates == 0 && scr_check_raw_len == 0 && !kids_reffed && kids_deadline < 0 && !events && !net && !dgram && !watch && !ffi && !napi && !renames && !crypto && !workers && !islands) {
#else
    if (scr_reffed_timers == 0 && scr_reffed_immediates == 0 && scr_check_raw_len == 0 && !kids_reffed && kids_deadline < 0 && !events && !net && !dgram && !watch && !ffi && !napi && !renames && !crypto && !workers) {
#endif
      /* Out of ref'd work: Node emits 'beforeExit' here — the per-thread
       * loop's exhaustion, so a worker's own loop emits it too — with
       * process.exitCode as the argument, and re-enters the loop when the
       * listeners scheduled more of it. The emit's own tick/microtask
       * checkpoint runs first, so a listener's nextTick or microtask does
       * run — but alone never causes another emission, exactly Node's
       * liveness test. A throwing listener leaves its exception pending:
       * the caller settles it as any macrotask throw (an
       * uncaughtException listener can therefore keep re-emitting). */
      if (scr_process_before_exit_hook == NULL) break;
      if (!scr_process_before_exit_hook((double)scr_exit_code_hint_get())) break;
      if (!scr_loop_run_checkpoint()) return false;
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      /* A beforeExit listener (or its microtasks) may have notified a
       * waitAsync waiter: give the reaction its turn before re-testing. */
      if (scr_loop_settle_wait_async()) continue;
      if (!scr_loop_has_reffed_work()) break;
      continue;
    }
    /* One loop turn begins here: the turn's remaining phases (timers, poll,
     * check) and their callbacks read the counter as libuv's loop_count
     * reports it, and a pass restarted before this point (ticks, a woken
     * fiber) stays part of the turn that queued them. scr_perf_loop_mark
     * installs the counter in the programs that read the metrics. */
    if (scr_loop_metrics_turn_fn != NULL) scr_loop_metrics_turn_fn();
    /* Sleep to the earliest deadline, then run every due timer (each may
     * enqueue microtasks, which the next iteration drains first). Who
     * sleeps depends on what is pending:
     * - external io: the io POLL takes the sleep — it waits on real fds
     *   up to the deadline (socket readiness wakes it early) and makes
     *   progress (engine jobs, arrived response data) before timers run.
     *   A child's exit can't wake curl's fds, so children re-impose the
     *   reap-granularity cap on this path.
     * - signals watched or stdin consumed: poll(2) takes the sleep — the
     *   wake pipe, fd 0, and the child watch's fd together, so any of
     *   them ends it immediately (details at the branch).
     * - children only: the sleep waits on the child watch — the exit
     *   wakeup and the timer deadline together via the wait timeout — so a
     *   child's exit ends the sleep immediately and the next turn's reap
     *   pass fires its listeners. scr_children_wait declines when it
     *   can't wake for every pending child; the ~1ms polling cap is the
     *   fallback.
     * - timers only: plain nanosleep to the deadline. */
    double now = scr_now_ms();
    double due = scr_ntimers > 0 ? scr_timers[0].deadline_ms : now + SCR_IO_POLL_MS;
    /* A pending Atomics.waitAsync waiter's deadline is a wake time of its
     * own; a waiter already due keeps the loop from sleeping. */
    if (scr_atomics_waitasync_pending()) {
      double wait_deadline = scr_atomics_waitasync_deadline();
      if (wait_deadline <= now) due = now;
      else if (wait_deadline < due) due = wait_deadline;
    }
    /* The earliest exec/execFile timeout wakes the loop exactly there. */
    if (kids_deadline >= 0 && kids_deadline < due) due = kids_deadline;
    /* The worker pool's wake ends the sleep when a job completes: its pipe
     * joins the poll(2) set on POSIX, and the Windows sleeps wait on its
     * event. Without one (a failed pipe or event, or a child wait that
     * cannot include it) the idle wait is bounded like the portable child
     * fallback so completion is noticed promptly. */
    int renames_fd = renames ? scr_fs_renames_pollfd() : -1;
    bool renames_wait = renames && renames_fd < 0 && scr_fs_renames_can_wait();
    if (renames && renames_fd < 0 && (!renames_wait || kids) && due > now + SCR_CHILD_POLL_MS) {
      due = now + SCR_CHILD_POLL_MS;
    }
    /* Pending immediates are always-ready work: no sleep — run due timers
     * (Node's timers phase precedes check), then the check phase below. */
    if (scr_pending_immediates > 0 || scr_check_raw_len > 0) due = now;
    /* Queued native callbacks are ready work: no sleep. The next turn
     * delivers the ones queued so far. */
    if (scr_loop_deferred_pending()) {
      due = now;
      scr_loop_deferred_ready = scr_loop_deferred_count;
    }
#ifdef SCR_NODE_ISLANDS
    /* Posted island operations are ready work: no sleep. */
    if (islands) due = now;
#endif
    /* Jobs this thread completed during the turn (scr_work_submit_done)
     * join the done queue: the next turn delivers them, no sleep. */
    if (scr_fs_renames_promote()) due = now;
    /* Child polling can drain a pipe into the IPC queue after its dispatch
     * station has run. Completed sends and disconnects can also become ready
     * during that turn. No fd will wake us for this userspace work: return to
     * dispatch without sleeping, still allowing due timers and immediates. */
    if (scr_loop_children != NULL && scr_loop_children->ready()) due = now;
#ifdef SCR_WORKERS
    if (scr_workers_ready_fn && scr_workers_ready_fn()) due = now;
#endif
    /* An idle moment: a full pass the death rule deferred runs now. */
    if (due > now && scr_cyc_collect_idle()) now = scr_now_ms();
#if !defined(_WIN32) && !defined(__wasi__)
    if (due > now) scr_fiber_stacks_trim(now, due - now);
#endif
#ifdef SCR_WORKERS
    if (due > now) scr_sa_loop_waiting(true);
#endif
#if defined(SCR_MUSL) && !defined(SCR_LIB)
    if (due > now) scr_musl_malloc_idle();
#endif
    /* The loop is about to wait, whichever arm below takes the wait: a
     * build that buffers stdout (--stdout-buffering) publishes what the
     * program has written so a reader waiting on it — an interactive
     * consumer, a test harness — is not left looking at an empty pipe until
     * the next wakeup. Every wait arm is covered, including the worker
     * pool's, the child watch's, and the plain timer sleep of a loop with
     * nothing else pending. */
    scr_stdout_settle();
    bool evw = scr_events_watching_fn != NULL && scr_events_watching_fn();
    /* The Atomics.waitAsync wake pipe: a waiter's notify from a worker
     * thread ends the sleep immediately. */
    int wait_async_fd = scr_atomics_waitasync_pollfd();
#ifdef SCR_WORKERS
#ifdef SCR_NODE_ISLANDS
    /* The worker mailbox wait watches only the mailbox: an island
     * operation another thread posts would have to wait for its timeout.
     * With island units linked the loop's own poll takes the sleep
     * instead, and it watches the island wake fd too. */
    bool island_wake = scr_ni_remote_pollfd() >= 0;
    if (workers && scr_workers_wait_fn && !napi && !islands && !island_wake && !kids && !evw && !net_io && !dgram && !watch_io && !ffi && !renames && !crypto && wait_async_fd < 0) {
#else
    if (workers && scr_workers_wait_fn && !napi && !kids && !evw && !net_io && !dgram && !watch_io && !ffi && !renames && !crypto && wait_async_fd < 0) {
#endif
      scr_workers_wait_fn(due > now ? due - now : 0);
      now = scr_now_ms();
    } else
#endif
#ifdef SCR_NODE_ISLANDS
    if (evw || net_io || dgram || watch_io || ffi || workers || napi || islands || renames_fd >= 0 ||
        wait_async_fd >= 0) {
#else
    /* A Node-API program's async work and threadsafe functions post from
     * other threads, and the wake pipe below is the only thing that ends the
     * sleep for them: without it in this test the loop takes the timer sleep
     * and a completion waits out SCR_IO_POLL_MS. */
    if (evw || net_io || dgram || watch_io || ffi || workers || napi || renames_fd >= 0 ||
        wait_async_fd >= 0) {
#endif
#if defined(_WIN32) || defined(__wasi__)
      /* The win32 arm, and WASI hosts whose poll_oneoff adapters do not
       * reliably wake for a closed inherited stdin pipe: the sleep is a capped nanosleep and
       * the next turn's dispatch does the work — signal flags (set by the
       * CRT handler on msvcrt's console-ctrl thread) and the stdin probe
       * at SCR_SIGNAL_POLL_MS granularity (scr_events.c), socket/dgram
       * readiness at the child-reap cap (scr_loop_wsapoll.c's zero-timeout
       * WSAPoll drains at dispatch; ~1ms keeps loopback exchanges inside
       * the granularity Node's IOCP-woken loop delivers, where 50ms could
       * reorder a socket emit past a short timer). When the caps ever
       * show up in a profile, the upgrade is a real waitable arm —
       * WaitForMultipleObjects over WSAEVENTs, or IOCP. */
      if (evw && due > now + SCR_SIGNAL_POLL_MS) due = now + SCR_SIGNAL_POLL_MS;
      if ((net_io || dgram || watch_io) && due > now + SCR_CHILD_POLL_MS)
        due = now + SCR_CHILD_POLL_MS;
      if ((ffi || workers) && due > now + SCR_CHILD_POLL_MS) due = now + SCR_CHILD_POLL_MS;
      // A Node-API notification has no waitable arm here, so the capped sleep
      // is what notices it: keep it at the child-reap granularity.
      if (napi && due > now + SCR_CHILD_POLL_MS) due = now + SCR_CHILD_POLL_MS;
      if (scr_atomics_waitasync_pending() && due > now + SCR_CHILD_POLL_MS)
        due = now + SCR_CHILD_POLL_MS;
      if (kids && due > now + SCR_CHILD_POLL_MS) due = now + SCR_CHILD_POLL_MS;
      if (due > now) {
        double wait = due - now;
#ifdef _WIN32
        if (renames_wait) {
          scr_fs_renames_wait(wait);
        } else
#endif
        {
          struct timespec ts = {(time_t)(wait / 1000.0), (long)((wait - (double)((time_t)(wait / 1000.0)) * 1000.0) * 1e6)};
          nanosleep(&ts, NULL);
        }
      }
      now = scr_now_ms();
#else
      /* poll(2) takes the sleep: the events unit's fds — the signal wake
       * pipe (a signal delivered BEFORE the poll entered still has its
       * byte in the pipe — no lost-wakeup race) and fd 0 while stdin has
       * a consumer — plus the child watch's fd when it can represent
       * every pending child (kqueue and epoll fds poll readable when
       * events are pending); unrepresentable children keep the ~1ms reap cap
       * instead. Dispatch happens at the next turn's top — the poll only
       * decides how long to sleep. */
#ifdef SCR_NODE_ISLANDS
      struct pollfd fds[13];
#else
      struct pollfd fds[12];
#endif
      int nfds = 0;
      int evfds[2];
      int nev = evw && scr_events_pollfds_fn != NULL ? scr_events_pollfds_fn(evfds) : 0;
      for (int i = 0; i < nev; i++) {
        fds[nfds].fd = evfds[i];
        fds[nfds].events = POLLIN;
        fds[nfds++].revents = 0;
      }
      if (wait_async_fd >= 0) {
        /* The Atomics.waitAsync wake pipe: a notify from a worker thread
         * writes a byte; settle drains it at the next turn's top. */
        fds[nfds].fd = wait_async_fd;
        fds[nfds].events = POLLIN;
        fds[nfds++].revents = 0;
      }
      if (net_io) {
        /* The net unit's poller fd: readable while socket events are
         * pending, so arrived data/accepts end the sleep immediately.
         * Dispatch (which also DRAINS the poller) happens at the next
         * turn's top — the poll only decides how long to sleep. */
        int nfd = scr_net_pollfd_fn != NULL ? scr_net_pollfd_fn() : -1;
        if (nfd >= 0) {
          fds[nfds].fd = nfd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_SIGNAL_POLL_MS) {
          due = now + SCR_SIGNAL_POLL_MS;
        }
      }
      if (dgram) {
        /* The dgram unit's poller fd — the net slot's exact story. */
        int dfd = scr_dgram_pollfd_fn != NULL ? scr_dgram_pollfd_fn() : -1;
        if (dfd >= 0) {
          fds[nfds].fd = dfd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_SIGNAL_POLL_MS) {
          due = now + SCR_SIGNAL_POLL_MS;
        }
      }
      if (watch_io) {
        /* The watch unit's event fd — the net slot's exact story. */
        int wfd = scr_watch_pollfd_fn != NULL ? scr_watch_pollfd_fn() : -1;
        if (wfd >= 0) {
          fds[nfds].fd = wfd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_SIGNAL_POLL_MS) {
          due = now + SCR_SIGNAL_POLL_MS;
        }
      }
      if (ffi) {
        int ffd = scr_ffi_pollfd_fn != NULL ? scr_ffi_pollfd_fn() : -1;
        if (ffd >= 0) {
          fds[nfds].fd = ffd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_CHILD_POLL_MS) {
          due = now + SCR_CHILD_POLL_MS;
        }
      }
      if (napi) {
        int nfd = scr_napi_pollfd_fn != NULL ? scr_napi_pollfd_fn() : -1;
        if (nfd >= 0) {
          fds[nfds].fd = nfd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_CHILD_POLL_MS) {
          due = now + SCR_CHILD_POLL_MS;
        }
      }
      if (kids) {
        int cfd = scr_loop_children->wake_fd();
        if (cfd >= 0) {
          fds[nfds].fd = cfd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_CHILD_POLL_MS) {
          due = now + SCR_CHILD_POLL_MS;
        }
      }
      if (renames_fd >= 0) {
        fds[nfds].fd = renames_fd;
        fds[nfds].events = POLLIN;
        fds[nfds++].revents = 0;
      }
      if (workers) {
        int worker_fd = scr_workers_pollfd();
        if (worker_fd >= 0) {
          fds[nfds].fd = worker_fd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (due > now + SCR_CHILD_POLL_MS) {
          due = now + SCR_CHILD_POLL_MS;
        }
      }
#ifdef SCR_NODE_ISLANDS
      {
        /* Watched even with nothing queued: an operation posted between
         * the pending check above and this poll must still wake it. */
        int island_fd = scr_ni_remote_pollfd();
        if (island_fd >= 0) {
          fds[nfds].fd = island_fd;
          fds[nfds].events = POLLIN;
          fds[nfds++].revents = 0;
        } else if (islands && due > now + SCR_CHILD_POLL_MS) {
          due = now + SCR_CHILD_POLL_MS;
        }
      }
#endif
      double wait = due > now ? due - now : 0;
      if (wait > 1e9) wait = 1e9; /* poll takes int ms */
      (void)poll(fds, (nfds_t)nfds, (int)(wait + 0.999));
      /* Consume queued child-exit events NOW (zero-timeout drain) — an
       * unconsumed event keeps the kqueue fd readable and would turn the
       * next poll into a busy spin while other children still run. The
       * WNOHANG sweep at the next turn's top stays the reaper. */
      if (kids) (void)scr_loop_children->wait(0);
      now = scr_now_ms();
#endif /* !_WIN32 && !__wasi__ */
    } else if (kids && scr_loop_children->wait(due > now ? due - now : 0)) {
      now = scr_now_ms(); /* woke early on an exit, or hit the deadline */
    } else {
      if (kids && due > now + SCR_CHILD_POLL_MS) due = now + SCR_CHILD_POLL_MS;
#ifdef _WIN32
      if (renames_wait && due > now) {
        scr_fs_renames_wait(due - now); /* a completion ends the sleep early */
        now = scr_now_ms();
      } else
#endif
      if (due > now) {
        scr_loop_sleep(due - now);
        now = due;
      }
    }
#ifdef SCR_WORKERS
    scr_sa_loop_waiting(false);
#endif
    if (scr_ntimers > 0 && scr_timers[0].deadline_ms <= now &&
        scr_timers[0].seq < timer_seq_at_turn_start)
      SCR_PASS_PHASE(SCR_PASS_TIMERS);
    while (scr_ntimers > 0 && scr_timers[0].deadline_ms <= now &&
           scr_timers[0].seq < timer_seq_at_turn_start) {
      ScrTimer t = scr_timer_pop();
      /* Timer callbacks are plain sync closures, run on the main stack.
       * An interval entry is OUT of the heap while its callback runs;
       * clearInterval(its own id) from inside sets the firing flag and
       * the re-arm below drops it instead. A throw kills the interval
       * with the program (Node: the uncaught exception ends the process
       * before any rescheduled tick could run). */
      if (t.id != 0) {
        scr_firing_id = t.id;
        scr_firing_cleared = false;
        scr_firing_reffed = t.reffed; /* unref/ref during the callback lands here */
        scr_firing_refresh = false;
      }
      double started = t.id != 0 && t.repeat_ms > 0 ? scr_now_ms() : 0;
      ScrAsyncExecState async_prev = scr_async_fire_begin(t.async_ids);
      ((void (*)(ScrClosure *))t.cb->fn)(t.cb);
      /* The after hook runs before the destruction decision: it can refresh
       * the still-firing timer, and the entry then keeps the ids it re-arms
       * with instead of having them freed underneath it. */
      scr_async_fire_after(t.async_ids, async_prev);
      bool keep_ids =
          t.id != 0 && !scr_firing_cleared && (t.repeat_ms > 0 || scr_firing_refresh);
      if (t.id != 0 && t.repeat_ms > 0 && !scr_firing_cleared) {
        /* Re-arm relative to the time the callback started, as Node's
         * listOnTimeout does (getLibuvNow() before _onTimeout): a slow
         * callback does not push the next tick back by its own duration.
         * One slower than the interval makes the next tick due on the next
         * turn, without catch-up bursts. The ref state carries across
         * ticks (a self-unref'd interval stays unref'd). */
        ScrTimer again = {started + t.repeat_ms, scr_timer_seq++, t.cb, t.repeat_ms, t.id,
                          scr_firing_reffed, t.delay_ms, t.async_ids};
        scr_timer_push(again);
      } else if (t.id != 0 && scr_firing_refresh && !scr_firing_cleared) {
        /* refresh() from inside the one-shot's own callback: re-arm to
         * now + the original delay, ref state carried (Node's
         * Timeout.refresh — the timer fires again). */
        ScrTimer again = {scr_now_ms() + t.delay_ms, scr_timer_seq++, t.cb, 0, t.id,
                          scr_firing_reffed, t.delay_ms, t.async_ids};
        scr_timer_push(again);
      } else {
        scr_closure_release(t.cb);
      }
      if (!keep_ids) {
        /* Nothing re-armed: the resource is done. Clear the firing id before
         * the destroy hook so a refresh there cannot target a timer that no
         * longer exists (its ids are freed next). */
        scr_firing_id = 0;
        scr_async_fire_destroy(t.async_ids);
      }
      scr_firing_id = 0;
      if (scr_exc_pending()) return false; /* uncaught throw in a callback: main handles it */
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      /* Drain ticks and microtasks, and report the rejections the callback
       * left, before more timers (Node's runNextTicks between timers). */
      if (scr_ready_len > 0 || scr_nt_head != NULL || scr_nunhandled > 0 || scr_rjh_pending())
        break;
    }
    /* The check phase: immediates queued BEFORE this phase started run
     * now, FIFO; ones a callback queues wait for the next turn (the end
     * snapshot — Node's once-per-turn rule, so a setImmediate chain can't
     * starve the loop). Cleared slots (cb NULL) skip. Ticks, then
     * microtasks, drain after each callback, like Node's checkpoint after
     * every macrotask; pending ticks or a woken fiber restart the turn
     * first (the timer loop's break above), so the phase only runs on a
     * drained checkpoint. */
    if (scr_ready_len == 0 && scr_nt_head == NULL && scr_nunhandled == 0 && !scr_rjh_pending() &&
        scr_check_raw_len > 0) {
      scr_check_raw_flush();
      if (scr_exc_pending()) return false;
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
      if (!scr_loop_run_checkpoint()) return false;
      if (SCR_PASS_HANDED_OVER()) return rejection_failed;
    }
    bool check_ran = false;
    if (scr_ready_len == 0 && scr_nt_head == NULL && scr_nunhandled == 0 && !scr_rjh_pending() &&
        scr_pending_immediates > 0) {
      /* The slots of the immediates that ran are reused first. An earlier
       * phase left one pending whenever a callback queued the next, as a
       * chain of immediates does at every turn; once the fired part is at
       * least as long as the pending tail, the tail moves to the front, in
       * its order (a slot moves at most once per slot fired), and the slots
       * it leaves are cleared. Here and not at the phase's end, which a
       * callback that throws never reaches: a chain whose callbacks all
       * throw would grow the array by a slot for each of them. */
      if (scr_immediates_head >= scr_nimmediates - scr_immediates_head) {
        size_t pending = scr_nimmediates - scr_immediates_head;
        memmove(scr_immediates, scr_immediates + scr_immediates_head, pending * sizeof *scr_immediates);
        memset(scr_immediates + pending, 0, scr_immediates_head * sizeof *scr_immediates);
        scr_nimmediates = pending;
        scr_immediates_head = 0;
      }
      size_t end = scr_nimmediates;
#ifdef SCR_NODE_ISLANDS
      scr_check_end = end; /* a switch inside this phase finishes it first */
      SCR_PASS_PHASE(SCR_PASS_CHECK);
#endif
      while (scr_immediates_head < end) {
        size_t i = scr_immediates_head++;
        ScrClosure *cb = scr_immediates[i].cb;
        if (cb == NULL) continue; /* cleared */
        scr_immediates[i].cb = NULL; /* fired: clear/ref/unref on this id no-op now */
        if (scr_pending_immediates > 0) scr_pending_immediates--;
        if (scr_immediates[i].reffed) {
          scr_immediates[i].reffed = false;
          if (scr_reffed_immediates > 0) scr_reffed_immediates--;
        }
        scr_immediate_firing = scr_immediates[i].id;
        ScrAsyncIds *async_ids = scr_immediates[i].async_ids; /* one-shot */
        scr_immediates[i].async_ids = NULL;
        ScrAsyncExecState async_prev = scr_async_fire_begin(async_ids);
        ((void (*)(ScrClosure *))cb->fn)(cb);
        scr_async_fire_end(async_ids, async_prev, true);
        scr_immediate_firing = 0;
        scr_closure_release(cb);
        if (scr_exc_pending()) return false; /* uncaught throw: main handles it */
        if (SCR_PASS_HANDED_OVER()) return rejection_failed;
        if (!scr_loop_run_checkpoint()) return false;
        if (SCR_PASS_HANDED_OVER()) return rejection_failed;
        /* Node's runNextTicks between immediates also reports the
         * rejections the callback left before the next one runs; a
         * listener's jobs drain before the next report. */
        while ((scr_nunhandled > 0 || scr_rjh_pending()) &&
               (top_level == NULL || top_level->state != SCR_PROM_REJECTED)) {
          if (!scr_drain_rejection_handled()) return false;
          if (SCR_PASS_HANDED_OVER()) return rejection_failed;
          if (scr_report_unhandled_rejections()) return true;
          if (SCR_PASS_HANDED_OVER()) return rejection_failed;
          if (!scr_loop_run_checkpoint()) return false;
          if (SCR_PASS_HANDED_OVER()) return rejection_failed;
        }
        if (top_level != NULL && top_level->state == SCR_PROM_REJECTED) break;
      }
#ifdef SCR_NODE_ISLANDS
      scr_check_end = 0;
#endif
      check_ran = true;
    }
    /* No immediate is pending: every slot is fired or cleared, and the
     * queue starts over at its first slot. In every turn and not only after
     * a phase, which runs only while an immediate is pending: a turn that
     * queues immediates and clears them all (a debounce that a timer or a
     * socket drives) has none, and would grow the array by a slot for every
     * immediate the program ever queues. */
    if (scr_pending_immediates == 0) {
      scr_immediates_head = 0;
      scr_nimmediates = 0;
#ifdef SCR_NODE_ISLANDS
      scr_check_end = 0; /* nothing is left of a phase that a throw ended either */
#endif
    }
    /* The next poll phase opens once this iteration's check phase ran (or
     * had nothing to run). A check phase deferred for pending microtasks
     * keeps it closed, so the next iteration reaches the check phase
     * before polling again. */
    if (check_ran || scr_pending_immediates == 0) {
      scr_loop_io_open = true;
      scr_loop_io_batches = 0;
    }
    /* This turn is complete. Everything armed during it (I/O callbacks,
     * timer callbacks, the check phase) is eligible for the next one; the
     * next turn recaptures after its own startup checkpoint. */
    timer_snapshot_taken = false;
  }
  return rejection_failed;
}

/* Whether any ref'd work would keep the loop alive: the death rule's test
 * below, recomputed after a 'beforeExit' emission (whose listeners may
 * have scheduled a timer, an immediate or I/O) — ticks and microtasks are
 * drained by the emission's own checkpoint instead and never keep Node's
 * loop alive by themselves. */
static bool scr_loop_has_reffed_work(void) {
  bool kids_reffed = scr_loop_children != NULL && scr_loop_children->reffed_pending();
  bool events = scr_events_pending_fn != NULL && scr_events_pending_fn();
  bool net = scr_net_pending_fn != NULL && scr_net_pending_fn();
  bool dgram = scr_dgram_pending_fn != NULL && scr_dgram_pending_fn();
  bool watch = scr_watch_pending_fn != NULL && scr_watch_pending_fn();
  bool ffi = scr_ffi_pending_fn != NULL && scr_ffi_pending_fn();
  bool napi = scr_napi_pending_fn != NULL && scr_napi_pending_fn();
  bool renames = scr_fs_renames_pending();
  bool crypto = scr_crypto_bytes_pending() || scr_loop_deferred_pending();
  bool workers = scr_workers_pending();
#ifdef SCR_NODE_ISLANDS
  bool islands = scr_ni_remote_pending();
#endif
  return !(scr_reffed_timers == 0 && scr_reffed_immediates == 0 && !kids_reffed && !events && !net &&
           !dgram && !watch && !ffi && !napi && !renames && !crypto && !workers
#ifdef SCR_NODE_ISLANDS
           && !islands
#endif
  );
}

/* A CommonJS main module runs synchronously (Module._load), so the first
 * checkpoint after it drains process.nextTick callbacks before promise
 * jobs like every later one; only an ES-module main's awaited evaluation
 * lets its body's promise jobs run first. Set by the emitted main before
 * the loop starts. */
static SCR_TL bool scr_loop_cjs_entry = false;
void scr_loop_commonjs_entry(void) { scr_loop_cjs_entry = true; }

bool scr_loop_run(ScrPromise *top_level) {
  /* The main module's body has returned: an enterWith it made ends here. */
  scr_loop_started = true;
  scr_cyc_note_event_loop();
  if (scr_als_main_slot != NULL) scr_als_main_clear();
  bool first_checkpoint = !scr_loop_cjs_entry;
  bool rejection_failed;
#ifdef SCR_NODE_ISLANDS
  scr_loop_root = top_level;
#endif
  for (;;) {
#ifdef SCR_NODE_ISLANDS
    /* Node is loaded (in the main body or a callback of an earlier pass):
     * its loop runs everything from here, the runtime's queues included,
     * and ends the process itself on an uncaught exception or an
     * unhandled rejection. */
    if (scr_loop_hosted != NULL) {
      scr_loop_run_hosted(first_checkpoint);
      rejection_failed = false;
      break;
    }
#endif
    rejection_failed = scr_loop_run_pass(top_level && !top_level->top_level_handled ? top_level : NULL, first_checkpoint);
    first_checkpoint = false;
#ifdef SCR_NODE_ISLANDS
    /* Node loaded inside a callback of this pass. What that callback threw
     * is settled as a throw from a job of the hosted loop is: unhandled,
     * it ends the process here, and nothing queued on Node runs. The same
     * for a rejection listener that loaded Node and then threw, which the
     * pass has reported. */
    if (scr_loop_hosted != NULL) {
      if (rejection_failed) {
        scr_discard_unhandled_rejections();
        scr_process_exit((double)scr_exit_code_hint_get());
      }
      scr_exc_settle_hosted();
      continue;
    }
#endif
    if (scr_exc_pending()) {
      if (scr_exc_handle_uncaught(false)) continue;
      break; /* main reports the original or handler-thrown exception */
    }
    if (rejection_failed) break;
    if (top_level && top_level->state == SCR_PROM_REJECTED && !top_level->top_level_handled) {
      scr_promise_rethrow(top_level);
      if (scr_exc_handle_uncaught(true)) {
        top_level->top_level_handled = true;
        scr_prom_observe(top_level);
        continue;
      }
      scr_discard_unhandled_rejections();
      break;
    }
    break;
  }
#ifdef SCR_NODE_ISLANDS
  scr_loop_root = NULL; /* the caller owns it; checkpoints after the loop do not read it */
#endif
  /* The loop has stopped: performance.nodeTiming's loopExit is now fixed, so
   * exit listeners (inline here, or atexit) still see the final value. */
  if (scr_loop_metrics_exit_fn != NULL) scr_loop_metrics_exit_fn();
  /* Exit can now leave UNREF'd timers armed in the heap (ordinary
   * exhaustion, a fatal module root, or an unhandled rejection). They
   * never fire, so release their closures here or the RC audit counts
   * them as leaks. Uncaught callback throws still return above for main
   * to report through the existing exceptional teardown path. */
  scr_timers_teardown();
  /* Queued 'rejectionHandled' events the loop never reached (a fatal throw,
   * a handler attached as the last turn ended): released here with the
   * timers, or the RC audit counts the promises as leaks. */
  scr_rjh_clear();
  /* No reffed foreign registration or queued invocation remains at ordinary
   * exhaustion. Disarm posting before exit listeners/global teardown so a
   * post from a straggling native thread is dropped safely. */
  if (scr_ffi_stop_fn != NULL) scr_ffi_stop_fn();
  if (scr_napi_stop_fn != NULL) scr_napi_stop_fn();
  /* Retained native FFI registrations are deliberately NOT torn down
   * here: process 'exit' listeners run after the loop returns (inline in
   * main, before any atexit handler) and may legitimately release a
   * registration or pump a native library one last time — exactly like
   * the process.exit() path, where the ledger is also still intact. On
   * returns that reach atexit, the sweep scr_ffi_retain registered (LIFO
   * before the RC audit) then drops the ledger's references. It does NOT
   * run on process.exit(): scr_process_exit ends in _Exit, skipping every
   * atexit handler — the sweep and the RC audit alike — and leaves the
   * ledger to the OS. */
  /* Unref'd children the loop never reaped: release the
   * registry's references (their listeners never fire — the process is
   * exiting, Node's behavior; the OS reparents the children). */
  if (scr_loop_children != NULL) scr_loop_children->teardown();
  scr_fibers_abandoned = scr_fibers_live;
#ifdef SCR_RC_AUDIT
  scr_fibers_abandoned += scr_dyn_reactions_pending;
#endif
  scr_note_abandoned_fibers(scr_fibers_abandoned);
  return rejection_failed;
}

/* ── process.on('unhandledRejection') ─────────────────────────────────
 * Dyn listeners are called per never-observed rejection at the completed
 * nextTick/microtask checkpoint. A registered listener suppresses the
 * default report and exit 1, exactly Node's handled-event contract. */

/* The unhandled-rejection LISTENER hook (scr_async_dyn.c installs it at
 * registration — the loop-hook pattern, so listener-free binaries keep
 * their size class): called per never-observed rejection; false = a
 * listener threw (the uncaught crash path). */
SCR_TL bool (*scr_urj_deliver_fn)(ScrPromise *p) = NULL;

#ifdef SCR_PROMISE_REJECT_DYN
/* The reason as Node's default report renders it: the same side-effect-free
 * rendering the unhandledRejection listener's error carries. Copied here
 * because the report lives in the promise unit, which the dyn-async unit is
 * not linked with. */
static bool scr_rejection_custom_to_string(const ScrDyn *value) {
  if (value->kind == SCR_DYN_TYPED_REF) {
    ScrStr *key = scr_str_new("toString", 8);
    bool found = scr_dyn_typed_ref_class_has(value, key);
    scr_str_release(key);
    return found;
  }
  for (const ScrDyn *p = value; p; p = p->prototype)
    if (p->kind == SCR_DYN_OBJ && scr_dyn_obj_get(p, "toString", 8)) return true;
  return false;
}

static ScrStr *scr_rejection_reason_text(const ScrDyn *reason, const ScrDyn *view) {
  switch (view->kind) {
  case SCR_DYN_UNDEF: return scr_str_new("undefined", 9);
  case SCR_DYN_NULL: return scr_str_new("null", 4);
  case SCR_DYN_SYMBOL: return reason->v.symbol.render(reason->v.symbol.value);
  case SCR_DYN_ARR: return scr_str_new("[object Array]", 14);
  case SCR_DYN_PROMISE: return scr_str_new("#<Promise>", 10);
  case SCR_DYN_BYTES: {
    const ScrBytes *bytes = reason->v.bytes;
    const char *tag = bytes->is_data_view ? "DataView"
                      : bytes->is_buffer   ? "Uint8Array"
                                           : scr_bytes_elem_name(bytes->elem);
    ScrStr *parts[3] = {
      scr_str_new("[object ", 8),
      scr_str_new(tag, strlen(tag)),
      scr_str_new("]", 1),
    };
    ScrStr *text = scr_str_concat_parts(parts, 3);
    for (size_t i = 0; i < 3; i++) scr_str_release(parts[i]);
    return text;
  }
  case SCR_DYN_HANDLE: {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of((const ScrDyn *)reason);
    const char *cls = ops != NULL ? ops->cls : NULL;
    if (cls == NULL) break;
    bool tagged = strcmp(cls, "Date") == 0 || strcmp(cls, "RegExp") == 0;
    ScrStr *parts[3] = {
      scr_str_new(tagged ? "[object " : "#<", tagged ? 8 : 2),
      scr_str_new(cls, strlen(cls)),
      scr_str_new(tagged ? "]" : ">", 1),
    };
    ScrStr *text = scr_str_concat_parts(parts, 3);
    for (size_t i = 0; i < 3; i++) scr_str_release(parts[i]);
    return text;
  }
  case SCR_DYN_OBJ: {
    if (scr_rejection_custom_to_string(reason) || scr_rejection_custom_to_string(view))
      return scr_str_new("[object Object]", 15);
    /* An object created with a NULL prototype has no constructor to name:
     * Node prints the Object.prototype.toString form. An ordinary object's
     * implicit prototype is also a NULL pointer here, which still names
     * Object, so the explicit flag is the answer. */
    if (reason->kind == SCR_DYN_OBJ && reason->null_proto)
      return scr_str_new("[object Object]", 15);
    const char *name = reason->kind == SCR_DYN_OBJ ? scr_dyn_class_name(reason) : NULL;
    const ScrStr *typed = reason->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_class_name(reason) : NULL;
    ScrStr *parts[3] = {
      scr_str_new("#<", 2),
      typed ? scr_str_new(typed->data, typed->len) : scr_str_new(name ? name : "Object", name ? strlen(name) : 6),
      scr_str_new(">", 1),
    };
    ScrStr *text = scr_str_concat_parts(parts, 3);
    for (size_t i = 0; i < 3; i++) scr_str_release(parts[i]);
    return text;
  }
  default: return scr_dyn_to_string(view, NULL);
  }
}

static ScrStr *scr_urj_reason_text(const ScrDyn *reason) {
  ScrDyn *view = reason->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(reason)
                                                   : scr_dyn_retain(reason);
  if (view == NULL) return NULL;
  ScrStr *text = scr_rejection_reason_text(reason, view);
  scr_dyn_release(view);
  return text;
}

#endif

#ifndef SCR_PROMISE_REJECT_DYN
/* A scalar cause as Node's inspect renders it, for the default build (the
 * checked-dynamic build renders every kind through scr_urj_reason_text).
 * +1, or NULL for a kind this does not render. */
static ScrStr *scr_urj_scalar_cause_text(const ScrDyn *cause) {
  switch (cause->kind) {
  case SCR_DYN_NULL: return scr_str_new("null", 4);
  case SCR_DYN_BOOL: return scr_str_new(cause->v.b ? "true" : "false", cause->v.b ? 4 : 5);
  case SCR_DYN_NUM: return scr_f64_to_scrstr(cause->v.num);
  default: return NULL;
  }
}
#endif

/* The cause Node prints under an Error rejection, when the Error carries
 * one: "[cause]: <reason>", the reason rendered like any other. */
static void scr_urj_put_cause(ScrError *error, const char *indent) {
  ScrDyn *cause = scr_error_cause(error);
  if (cause == NULL || scr_exc_pending()) {
    scr_dyn_release(cause);
    return;
  }
  if (cause->kind != SCR_DYN_UNDEF) {
    fputc('\n', stderr);
    fputs(indent, stderr);
    fputs("[cause]: ", stderr);
    ScrError *inner = scr_errdyn_err_of(cause);
    if (inner != NULL) {
      ScrStr *s = scr_error_to_string(inner);
      fwrite(s->data, 1, s->len, stderr);
      scr_str_release(s);
      scr_error_report_frames(inner);
      scr_error_release(inner);
    } else {
#ifdef SCR_PROMISE_REJECT_DYN
      ScrStr *text = scr_urj_reason_text(cause);
      if (text != NULL) {
        fwrite(text->data, 1, text->len, stderr);
        scr_str_release(text);
      } else {
        fputs("#<Object>", stderr);
      }
#else
      /* The default build has no dyn promise unit, but an Error can still
       * carry a scalar cause: render it as Node's inspect does. */
      ScrStr *text = scr_urj_scalar_cause_text(cause);
      if (text != NULL) {
        fwrite(text->data, 1, text->len, stderr);
        scr_str_release(text);
      } else {
        fputs("#<Object>", stderr);
      }
#endif
    }
  }
  scr_dyn_release(cause);
}

/* An Error rejection prints its own block, as Node does: "name: message",
 * the frames it captured, and its cause. False when the reason is not an
 * Error (the report wraps it in UnhandledPromiseRejection instead). */
static bool scr_urj_puts_error_reason(const ScrPromise *p) {
  ScrError *error = NULL;
  bool dyn = false;
  if (p->payload_kind == SCR_EXC_OBJ && p->payload != NULL && scr_error_is(p->payload))
    error = p->payload;
#ifdef SCR_PROMISE_REJECT_DYN
  else if (scr_promise_payload_is_dyn(p)) {
    ScrDyn *value = (ScrDyn *)scr_promise_payload_ref(p);
    if (value != NULL) {
      error = scr_errdyn_err_of(value);
      scr_dyn_release(value);
      dyn = error != NULL;
    }
  }
#endif
  if (error == NULL) return false;
  ScrStr *s = scr_error_to_string(error);
  fwrite(s->data, 1, s->len, stderr);
  scr_str_release(s);
  scr_error_report_frames(error);
  scr_urj_put_cause(error, "  ");
  if (dyn) scr_error_release(error);
  fputc('\n', stderr);
  return true;
}

/* The reason text of a rejection that is not an Error. Node renders it
 * without running user code; a checked-dynamic reason goes through the
 * same helper the unhandledRejection listener's error uses. */
static void scr_urj_put_reason(const ScrPromise *p) {
  switch (p->payload_kind) {
  case SCR_EXC_F64: {
    char buf[32];
    size_t len = scr_f64_to_str(p->f64, buf);
    fwrite(buf, 1, len, stderr);
    return;
  }
  case SCR_EXC_BOOL: fputs(p->b ? "true" : "false", stderr); return;
  case SCR_EXC_STR:
    fwrite(((ScrStr *)p->payload)->data, 1, ((ScrStr *)p->payload)->len, stderr);
    return;
  default: break;
  }
#ifdef SCR_PROMISE_REJECT_DYN
  if (scr_promise_payload_is_dyn(p)) {
    ScrDyn *value = (ScrDyn *)scr_promise_payload_ref(p);
    if (value != NULL) {
      ScrStr *text = scr_urj_reason_text(value);
      if (text != NULL) {
        fwrite(text->data, 1, text->len, stderr);
        scr_str_release(text);
      } else {
        fputs("#<Object>", stderr);
      }
      scr_dyn_release(value);
      return;
    }
  }
#endif
  if (p->payload_kind == SCR_EXC_OBJ && p->payload == NULL) {
    /* A rejection with no payload at all (`Promise.reject()`). */
    fputs("undefined", stderr);
    return;
  }
  fputs("#<Object>", stderr);
}

/* Unhandled rejections at a completed nextTick/microtask checkpoint:
 * Node prints an error and exits 1 when no listener handles the event.
 * Snapshot the ledger: a listener can reject another promise, but that
 * new rejection belongs to the NEXT checkpoint rather than this report. */
bool scr_report_unhandled_rejections(void) {
  bool any = false;
  bool crashed = false;
  size_t report_count = scr_nunhandled;
  for (size_t i = 0; i < report_count; i++) {
    ScrPromise *p = scr_maybe_unhandled[i];
    if (p->state == SCR_PROM_REJECTED && !scr_prom_observed(p) && !crashed) {
      if (scr_urj_deliver_fn != NULL) {
        /* Listener dispatch (scr_async_dyn.c installed the hook at
         * registration): the event handles it, like Node — per entry,
         * no report, exit 0. A listener throw is the uncaught crash.
         * reported_unhandled arms the 'rejectionHandled' window: a
         * handler the listener itself attaches fires the sibling event
         * (scr_prom_observe). */
        scr_prom_reported(p);
        if (!scr_urj_deliver_fn(p) && !scr_exc_handle_uncaught(false)) crashed = true;
      } else if (scr_uncaught_exception_hook != NULL) {
        scr_promise_rethrow(p);
        if (scr_exc_handle_uncaught(true)) {
          scr_prom_reported(p);
        } else {
          crashed = true;
        }
      } else if (!any) {
        any = true;
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)
        /* A library host owns the process: an unhandled rejection is a
         * script fault, not a stderr line. Rethrow it into the pending
         * exception cell and let the library funnel deliver the structured
         * "Uncaught ..." trap through the panic sink (SC4013), poisoning
         * the instance. Never returns. */
        scr_promise_rethrow(p);
        scr_library_check_exc();
        continue;
#endif
#ifdef SCR_WORKERS
        if (scr_context_report_error) {
          scr_promise_rethrow(p);
          scr_context_report_rejection = true;
          scr_exc_print_uncaught();
          scr_context_report_rejection = false;
          scr_promise_release(p);
          continue;
        }
#endif
        scr_stdout_settle();
        fflush(stdout);
        /* Node's observable format for a rejection nobody handled: an
         * Error reason prints its own block (name, message, frames,
         * cause); any other reason is wrapped in the
         * UnhandledPromiseRejection error whose message names it, with the
         * reason rendered without running user code. The frames are
         * scriptc's own. */
        if (!scr_urj_puts_error_reason(p)) {
          fputs("UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"", stderr);
          scr_urj_put_reason(p);
          fputs("\".\n  code: 'ERR_UNHANDLED_REJECTION'\n", stderr);
        }
      }
    }
    scr_promise_release(p);
  }
  size_t remaining = scr_nunhandled - report_count;
  if (remaining > 0) {
    memmove(scr_maybe_unhandled, scr_maybe_unhandled + report_count,
            remaining * sizeof *scr_maybe_unhandled);
  }
  scr_nunhandled = remaining;
  if (crashed) {
    scr_exc_print_uncaught();
    return true;
  }
  /* main returns 1 on a reported rejection — the 'exit' listeners (atexit)
   * must see that code, like Node's. */
  if (any) scr_exit_code_note(1);
  return any;
}

/* A fatal executable-module rejection suppresses unrelated rejections
 * created in the SAME checkpoint. Drop their retained ledger references
 * without delivering process events or a competing default report. */
void scr_discard_unhandled_rejections(void) {
  for (size_t i = 0; i < scr_nunhandled; i++) {
    scr_promise_release(scr_maybe_unhandled[i]);
  }
  scr_nunhandled = 0;
}

/* ── new Promise(executor) ────────────────────────────────────────────── */

/* Hands the value a losing second settle passed to the 'multipleResolves'
 * machinery (scr_async_dyn.c) as a dyn value (+1), or drops it when nobody
 * listens — the settle paths below only build the dyn value while a
 * listener is registered, so listener-free programs pay one NULL test.
 * `retain` is the REF payload's retain function, which is how a
 * checked-dynamic payload is told from a typed one; a value the dyn world
 * cannot represent (a typed record, class instance or array) crosses as an
 * empty object, the dyn-vs-typed boundary's usual stand-in. */
static void scr_multiple_resolves_note(ScrPromise *p, int type, ScrExcKind kind,
                                       double f64, bool b, void *payload,
                                       void *(*retain)(void *)) {
  if (scr_multiple_resolves_fn == NULL) return;
  ScrDyn *value;
  switch (kind) {
  case SCR_EXC_F64: value = scr_dyn_new_num(f64); break;
  case SCR_EXC_BOOL: value = scr_dyn_new_bool(b); break;
  case SCR_EXC_STR:
    value = payload != NULL ? scr_dyn_new_str((ScrStr *)payload) : scr_dyn_undefined();
    break;
  case SCR_EXC_OBJ:
    value = payload != NULL && scr_error_is(payload)
                ? scr_dyn_from_error((const ScrError *)payload)
                : scr_dyn_new_obj();
    break;
  case SCR_EXC_REF:
  case SCR_EXC_PRIMITIVE_REF:
    value = payload == NULL            ? scr_dyn_undefined()
            : retain == scr_dyn_retain_v ? scr_dyn_retain((ScrDyn *)payload)
                                         : scr_dyn_new_obj();
    break;
  default: value = scr_dyn_undefined(); break;
  }
  scr_multiple_resolves_fn(p, type, value);
}

/* The same for a value carried by an exception cell (an executor that threw
 * after settling its promise — V8's reject-after-resolve); scr_async_dyn.c's
 * checked-dynamic executor path shares it. */
void scr_promise_multiple_resolves_note(ScrPromise *p, int type, const ScrExcCell *cell) {
  scr_multiple_resolves_note(p, type, cell->kind, cell->f64, cell->b, cell->payload, cell->retain_fn);
}

/* resolve closures: caps[0] is a box whose slot holds the promise (+1). */
static ScrPromise *scr_resolve_target(ScrClosure *self) {
  return (ScrPromise *)scr_box_get_ref(self->caps[0]);
}
static void scr_resolve_thunk_f64(ScrClosure *self, double v) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 0, SCR_EXC_F64, v, false, NULL, NULL);
  } else {
    scr_promise_fulfill_f64(p, v);
  }
  scr_promise_release(p);
}
static void scr_resolve_thunk_bool(ScrClosure *self, bool v) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 0, SCR_EXC_BOOL, 0, v, NULL, NULL);
  } else {
    scr_promise_fulfill_bool(p, v);
  }
  scr_promise_release(p);
}
static void scr_resolve_thunk_str(ScrClosure *self, ScrStr *v) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 0, SCR_EXC_STR, 0, false, v, NULL);
    scr_str_release(v);
  } else {
    scr_promise_fulfill_str(p, v); /* callee owns its params: moves in */
  }
  scr_promise_release(p);
}
static void scr_resolve_thunk_void(ScrClosure *self) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 0, SCR_EXC_NONE, 0, false, NULL, NULL);
  } else {
    scr_promise_fulfill_void(p);
  }
  scr_promise_release(p);
}
/* Ref payloads: emitted code passes the concrete retain/release via a
 * second box slot? Keep simple: ref resolve thunks are monomorphized by the
 * EMITTER (it knows the arm type) — it emits a tiny static thunk calling
 * scr_promise_fulfill_ref with the concrete helpers, wrapped over caps[0].
 * The runtime provides only the scalar/str/void thunks. */

ScrClosure *scr_make_resolve(ScrPromise *p, int kind /*0 f64,1 bool,2 str,3 void*/) {
  void *fns[4] = {(void *)&scr_resolve_thunk_f64, (void *)&scr_resolve_thunk_bool,
                  (void *)&scr_resolve_thunk_str, (void *)&scr_resolve_thunk_void};
  ScrClosure *c = scr_closure_new(fns[kind], 1);
  ScrBox *b = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v,
                               scr_promise_trace_v);
  scr_box_set_ref(b, scr_promise_retain(p));
  c->caps[0] = b;
  return c;
}

/* Emitted ref-kind resolve thunks call this. */
void scr_resolve_ref_impl(ScrClosure *self, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace) {
  ScrPromise *p = scr_resolve_target(self);
#ifdef SCR_NODE_ISLANDS
  /* An executor's resolve(v) with an island object: it may be a thenable,
   * which the resolution adopts (scr_async_dyn.c reads its `then` in V8). */
  if (p->island_resolved) {
    /* Resolved with a thenable already: the first resolution stands, and the
     * losing value reaches 'multipleResolves' listeners. */
    scr_multiple_resolves_note(p, 0, v != NULL ? SCR_EXC_REF : SCR_EXC_NONE, 0, false, v, retain);
    if (v != NULL) release(v);
    scr_promise_release(p);
    return;
  }
  if (retain == scr_dyn_retain_v && v != NULL && scr_ni_dyn_handle((const ScrDyn *)v) &&
      p->state == SCR_PROM_PENDING) {
    scr_dyn_promise_resolve_with(p, (ScrDyn *)v);
    /* Still pending: `v` is a thenable whose job settles the promise. */
    if (p->state == SCR_PROM_PENDING) p->island_resolved = true;
    scr_dyn_release((ScrDyn *)v);
    scr_promise_release(p);
    return;
  }
#endif
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 0, v != NULL ? SCR_EXC_REF : SCR_EXC_NONE, 0, false, v, retain);
    if (v != NULL && release != NULL) release(v);
  } else {
    scr_promise_fulfill_ref(p, v, retain, release, trace);
  }
  scr_promise_release(p);
}

/* ── emitter support ──────────────────────────────────────────────────── */

ScrPromise *scr_fiber_promise(ScrFiber *f) { return f->promise; }

/* Generalized resolve construction: `fn` is an emitted thunk with closure
 * calling convention (self, value) that forwards to scr_resolve_ref_impl
 * with the concrete RC helpers. */
ScrClosure *scr_make_resolve_fn(ScrPromise *p, void *fn) {
  ScrClosure *c = scr_closure_new(fn, 1);
  ScrBox *b = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v,
                               scr_promise_trace_v);
  scr_box_set_ref(b, scr_promise_retain(p));
  c->caps[0] = b;
  return c;
}

/* ── reject closures (new Promise((resolve, reject) => ...)) ──────────
 * Mirror of the resolve closures: caps[0] is a box whose slot holds the
 * promise (+1). The reason is always an Error-hierarchy instance (the
 * frontend pins the reject parameter to `(reason: Error) => void`), and it
 * stores as SCR_EXC_OBJ — exactly the thrown-Error representation — so an
 * await rethrows it, catch-side instanceof answers, and the uncaught
 * printer prints "name: message". First settle wins, exactly JS: reject
 * after any settle (resolve-then-reject, double reject) releases the
 * reason and does nothing. The closure calling convention makes the thunk
 * own its param, like every compiled callee. */
static void scr_reject_thunk(ScrClosure *self, ScrError *reason) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    scr_multiple_resolves_note(p, 1, SCR_EXC_OBJ, 0, false, reason, NULL);
    scr_error_release(reason);
  } else {
    SCR_PROMISE_LAZY_DROP(p);
    p->state = SCR_PROM_REJECTED;
    p->payload_kind = SCR_EXC_OBJ;
    p->payload = reason; /* ownership moves in */
    p->retain_fn = scr_error_retain_v;
    p->release_fn = scr_error_release_v;
    p->trace_fn = scr_error_trace_arg();
    scr_promise_settle_wake(p);
  }
  scr_promise_release(p);
}

ScrClosure *scr_make_reject(ScrPromise *p) {
  ScrClosure *c = scr_closure_new((void *)&scr_reject_thunk, 1);
  ScrBox *b = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v,
                               scr_promise_trace_v);
  scr_box_set_ref(b, scr_promise_retain(p));
  c->caps[0] = b;
  return c;
}

#ifdef SCR_PROMISE_REJECT_DYN
/* The checked-dynamic promise's reject closure: a promise whose settled
 * value is unknown has no typed payload to protect, so its reason is the
 * dyn value the program rejected with (undefined for a bare reject(), a
 * number, a string, an object — JS-exact). It stores as the dyn payload
 * kind, the representation scr_promise_reason_dyn hands back identity-
 * preserving, so a catch handler receives the very value that was
 * rejected. First settle wins, like scr_reject_thunk.
 *
 * Only a program with such a promise (the promiseRejectDyn feature) links
 * this build of the unit; every other program keeps the default object,
 * byte for byte. */
static void scr_reject_dyn_thunk(ScrClosure *self, ScrDyn *reason) {
  ScrPromise *p = scr_resolve_target(self);
  if (!SCR_PROMISE_UNRESOLVED(p)) {
    if (scr_multiple_resolves_fn != NULL)
      scr_multiple_resolves_fn(p, 1, scr_dyn_retain(reason));
    scr_dyn_release(reason);
  } else {
    SCR_PROMISE_LAZY_DROP(p);
    p->state = SCR_PROM_REJECTED;
    p->payload_kind = SCR_EXC_REF;
    p->payload = reason; /* ownership moves in */
    p->retain_fn = scr_dyn_retain_v;
    p->release_fn = scr_dyn_release_v;
    p->trace_fn = scr_dyn_trace_v;
    scr_promise_settle_wake(p);
  }
  scr_promise_release(p);
}

ScrClosure *scr_make_reject_dyn(ScrPromise *p) {
  ScrClosure *c = scr_closure_new((void *)&scr_reject_dyn_thunk, 1);
  ScrBox *b = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v,
                               scr_promise_trace_v);
  scr_box_set_ref(b, scr_promise_retain(p));
  c->caps[0] = b;
  return c;
}
#endif /* SCR_PROMISE_REJECT_DYN */

/* Shared executor epilogue: an escaping throw rejects a still-pending
 * promise (payload moved out of the active exception cell); a throw after
 * the promise settled is swallowed, like resolve-then-throw in JS. */
static void scr_executor_check_throw(ScrPromise *p) {
  if (!scr_exc_pending()) return;
  if (SCR_PROMISE_UNRESOLVED(p)) {
    scr_promise_reject_from_cell(p, scr_exc_current_cell());
    scr_promise_settle_wake(p);
  } else {
    /* A throw after the executor settled: V8's reject-after-resolve. */
    scr_promise_multiple_resolves_note(p, 1, scr_exc_current_cell());
    scr_exc_clear();
  }
}

/* Runs a `new Promise(executor)` executor synchronously; an escaping throw
 * rejects the promise (JS-exact). Borrows `p` and `exec`; `resolve`
 * ownership moves INTO the executor call (compiled callees own and finally
 * release their params). */
void scr_promise_run_executor(ScrPromise *p, ScrClosure *exec, ScrClosure *resolve) {
  ((void (*)(ScrClosure *, ScrClosure *))exec->fn)(exec, resolve);
  scr_executor_check_throw(p);
}

/* Zero-param executor (`new Promise(() => {})`): nothing can ever resolve —
 * a deliberately-forever-pending promise. Borrows both. */
void scr_promise_run_executor0(ScrPromise *p, ScrClosure *exec) {
  ((void (*)(ScrClosure *))exec->fn)(exec);
  scr_executor_check_throw(p);
}

/* Two-param executor (`new Promise((resolve, reject) => ...)`): same as
 * scr_promise_run_executor with the reject closure's +1 also moving into
 * the call. */
void scr_promise_run_executor2(ScrPromise *p, ScrClosure *exec, ScrClosure *resolve,
                                ScrClosure *reject) {
  ((void (*)(ScrClosure *, ScrClosure *, ScrClosure *))exec->fn)(exec, resolve, reject);
  scr_executor_check_throw(p);
}

/* ── sync generators (function*) ──────────────────────────────────────
 * Contract in scr_runtime.h. The fiber machinery above is the engine:
 * scr_switch is a synchronous coroutine hop, so generators need no event
 * loop — .next() from the main stack (or any fiber) blocks until the
 * yield. */

#include "scr_generator_private.h"

static void scr_gen_slot_reset(ScrGenSlot *s) {
  if (s->kind == SCR_EXC_REF && s->payload != NULL) s->release_fn(s->payload);
  s->kind = SCR_EXC_NONE;
  s->payload = NULL;
  s->release_fn = NULL;
}

static void scr_gen_exc_reset(ScrExcCell *cell) {
  if (cell->kind == SCR_EXC_STR) {
    scr_str_release((ScrStr *)cell->payload);
  } else if (cell->kind == SCR_EXC_REF || cell->kind == SCR_EXC_OBJ ||
             cell->kind == SCR_EXC_PRIMITIVE_REF) {
    cell->release_fn(cell->payload);
  }
  ScrStackFrame *stack = cell->stack;
  memset(cell, 0, sizeof *cell);
  cell->stack = stack;
}

static void scr_gen_exc_move(ScrExcCell *dst, ScrExcCell *src) {
  scr_gen_exc_reset(dst);
  ScrStackFrame *dst_stack = dst->stack;
  ScrStackFrame *src_stack = src->stack;
  *dst = *src;
  dst->stack = dst_stack;
  memset(src, 0, sizeof *src);
  src->stack = src_stack;
  scr_exc_cell_changed();
}

/* The LLVM emitter stores number and boolean yields into OUT and takes
 * them back out inline, through %ScrGenHead { rc, receiver, fiber, state,
 * out } and %ScrGenSlot { kind, f64, b, payload, release_fn }. */
struct ScrGenHeadMirror {
  size_t rc;
  ScrDyn *receiver;
  ScrFiber *fiber;
  int state;
  ScrGenSlot out;
};
_Static_assert(offsetof(ScrGen, fiber) == offsetof(struct ScrGenHeadMirror, fiber) &&
                   offsetof(ScrGen, state) == offsetof(struct ScrGenHeadMirror, state) &&
                   offsetof(ScrGen, out) == offsetof(struct ScrGenHeadMirror, out),
               "the LLVM emitter's %ScrGenHead");
_Static_assert(offsetof(ScrGenSlot, kind) == 0 && sizeof(ScrExcKind) == 4 &&
                   offsetof(ScrGenSlot, f64) == 8 && offsetof(ScrGenSlot, b) == 16 &&
                   sizeof(bool) == 1 && SCR_EXC_NONE == 0 && SCR_EXC_F64 == 1 &&
                   SCR_EXC_BOOL == 2,
               "the LLVM emitter's %ScrGenSlot and its number/boolean tags");

static ScrGen *scr_gen_new_common(void (*entry)(ScrFiber *, void *), void *argpack,
                                  void (*drop_args)(void *),
                                  void (*settle_async)(ScrGen *, ScrPromise *),
                                  bool stackless) {
  ScrGen *g = scr_mem_calloc(sizeof *g);
  if (!g) scr_oom();
  /* Install the tag reader with each generator rather than in a constructor:
   * a constructor is a link root, so it would keep scr_gen_tag and this
   * unit's string literals in every executable, generators or not. Threads
   * store the same value, relaxed. */
  __atomic_store_n(&scr_gen_tag_reader, scr_gen_tag, __ATOMIC_RELAXED);
  g->rc = 1;
  g->state = SCR_GEN_UNSTARTED;
  g->drop_args = drop_args;
  g->is_async = settle_async != NULL;
  g->settle_async = settle_async;
  scr_obj_alloc_note();

  ScrFiber *f = scr_mem_calloc(sizeof *f);
  if (!f) scr_oom();
  f->gen = g;
  scr_fiber_track(f);
  f->entry = entry;
  f->argpack = argpack; /* owned by the fiber start; drop_args if never started */
  /* AsyncLocalStorage: generator bodies run in their CREATOR's context
   * (the spawn-inheritance stance; resumes swap it active like any
   * fiber switch). */
  f->als = scr_als_ctx_retain(*SCR_ALS_SLOT());
  scr_fibers_live++;
  f->stackless = stackless;
  f->stack_size = SCR_FIBER_STACK;
#ifdef _WIN32
  if (!stackless) {
    f->ctx = CreateFiberEx(4096, 0, 0, scr_trampoline, NULL);
    if (f->ctx == NULL) scr_oom();
  }
#elif defined(__wasi__)
  f->ctx = 0;
#else
  if (!stackless) scr_fiber_context_init(f);
#endif
  g->fiber = f;
  return g;
}

ScrGen *scr_gen_new(void (*entry)(ScrFiber *, void *), void *argpack,
                    void (*drop_args)(void *)) {
  return scr_gen_new_common(entry, argpack, drop_args, NULL, false);
}

ScrGen *scr_gen_new_stackless(void (*entry)(ScrFiber *, void *), void *argpack,
                              void (*drop_args)(void *)) {
  return scr_gen_new_common(entry, argpack, drop_args, NULL, true);
}

ScrGen *scr_async_gen_new(void (*entry)(ScrFiber *, void *), void *argpack,
                          void (*drop_args)(void *),
                          void (*settle)(ScrGen *, ScrPromise *)) {
  return scr_gen_new_common(entry, argpack, drop_args, settle, false);
}

#ifndef __wasi__
ScrGen *scr_async_gen_new_stackless(void (*entry)(ScrFiber *, void *), void *argpack,
                                    void (*drop_args)(void *),
                                    void (*settle)(ScrGen *, ScrPromise *)) {
  return scr_gen_new_common(entry, argpack, drop_args, settle, true);
}
#endif

ScrGen *scr_gen_retain(ScrGen *g) {
  if (g) g->rc++;
  return g;
}

void scr_gen_release(ScrGen *g) {
  if (!g || --g->rc != 0) return;
#ifdef SCR_CONTEXT_STOPS
  if (g->fiber && g->state != SCR_GEN_UNSTARTED && g->state != SCR_GEN_DONE) {
    /* A dropped suspended generator cannot run user finalizers. Keep its
     * native frame valid until context shutdown can unwind owned locals
     * through the noncatchable stop path. */
    g->rc = 1;
    g->context_abandoned = true;
    return;
  }
#endif
  scr_dyn_release(g->receiver);
  scr_dyn_release(g->delegate_result);
  scr_gen_slot_reset(&g->out);
  scr_gen_slot_reset(&g->in);
  scr_gen_slot_reset(&g->ret);
  scr_gen_exc_reset(&g->async_error);
  scr_als_ctx_release(g->return_ctx);
  if (g->fiber != NULL) {
    if (g->state == SCR_GEN_UNSTARTED) {
      /* Never ran: nothing on the stack owns anything — clean teardown.
       * The packed arguments (+1 each) drop through the emitted helper. */
      if (g->drop_args != NULL) g->drop_args(g->fiber->argpack);
      else free(g->fiber->argpack);
      scr_fiber_destroy(g->fiber);
      scr_fibers_live--;
    } else {
      /* Suspended: the stack holds live locals — unwinding would run user
       * finally blocks Node's GC never runs, so the fiber is deliberately
       * ABANDONED (it stays in the live count; a program that drops a
       * suspended generator gets the abandoned-fiber audit note, the
       * loop-exhaustion story). The fiber's back-pointer clears so a
       * dangling resume can never reach the freed ScrGen. */
      g->fiber->gen = NULL;
#ifdef SCR_ASAN_FIBERS
      scr_fiber_keep_abandoned(g->fiber);
      /* The frame keeps its dynamic values: name them for the leak scan,
       * which cannot follow a layout slot's cell word. */
      scr_lsan_keep_fiber_values(g->fiber);
#endif
    }
  }
  scr_obj_free_note();
  scr_mem_free(g);
}

void *scr_gen_retain_v(void *g) { return scr_gen_retain((ScrGen *)g); }
void scr_gen_release_v(void *g) { scr_gen_release((ScrGen *)g); }

bool scr_gen_done(ScrGen *g) { return g->state == SCR_GEN_DONE; }
ScrGen *scr_gen_of_fiber(ScrFiber *f) { return f->gen; }
ScrDyn *scr_gen_receiver(void) {
  ScrDyn *receiver = scr_current && scr_current->gen ? scr_current->gen->receiver : NULL;
  return scr_dyn_retain(receiver != NULL ? receiver : scr_dyn_undefined());
}

/* The generator whose body is running on this stack, or NULL outside one. */
static ScrGen *scr_gen_running(void) { return scr_current != NULL ? scr_current->gen : NULL; }

/* A `yield*` body parks the delegate's own IteratorResult object just before
 * the suspension that answers with it: the consumer's next(v), return(v) or
 * throw(e) answers with THAT object (15.5.5), so its identity and any extra
 * properties survive as they do in Node. The body keeps its own reference to
 * the step, hence the retain in. */
void scr_gen_park_delegate_result(ScrDyn *v) {
  ScrGen *g = scr_gen_running();
  if (g == NULL || v == NULL) return;
  scr_dyn_release(g->delegate_result);
  g->delegate_result = scr_dyn_retain(v);
}

ScrDyn *scr_gen_take_delegate_result(ScrGen *g) {
  ScrDyn *v = g->delegate_result;
  g->delegate_result = NULL;
  return v;
}

ScrDyn *scr_gen_delegate_result_or(ScrDyn *parked, ScrDyn *fallback) {
  if (parked != NULL) {
    scr_dyn_release(fallback);
    return parked;
  }
  return fallback;
}

/* A new step starts: the object the previous suspension parked answered the
 * resume it belonged to (a typed consumer never reads one, so it may still
 * be parked here). Keeping it would let a later ordinary yield answer with a
 * stale delegate step. */
static void scr_gen_clear_delegate_result(ScrGen *g) {
  ScrDyn *v = g->delegate_result;
  if (v == NULL) return;
  g->delegate_result = NULL;
  scr_dyn_release(v);
}

/* Slot setters (release the previous occupant; payloads MOVE in). */
static void scr_gen_slot_f64(ScrGenSlot *s, double v) {
  scr_gen_slot_reset(s);
  s->kind = SCR_EXC_F64;
  s->f64 = v;
}
static void scr_gen_slot_bool(ScrGenSlot *s, bool v) {
  scr_gen_slot_reset(s);
  s->kind = SCR_EXC_BOOL;
  s->b = v;
}
static void scr_gen_slot_ref(ScrGenSlot *s, void *v, void (*release)(void *)) {
  scr_gen_slot_reset(s);
  s->kind = SCR_EXC_REF;
  s->payload = v;
  s->release_fn = release;
}

void scr_gen_in_f64(ScrGen *g, double v) { scr_gen_slot_f64(&g->in, v); }
void scr_gen_in_bool(ScrGen *g, bool v) { scr_gen_slot_bool(&g->in, v); }
void scr_gen_in_ref(ScrGen *g, void *v, void (*release)(void *)) {
  scr_gen_slot_ref(&g->in, v, release);
}
void scr_gen_in_none(ScrGen *g) { scr_gen_slot_reset(&g->in); }

void scr_gen_ret_f64(ScrGen *g, double v) { scr_gen_slot_f64(&g->ret, v); }
void scr_gen_ret_bool(ScrGen *g, bool v) { scr_gen_slot_bool(&g->ret, v); }
void scr_gen_ret_ref(ScrGen *g, void *v, void (*release)(void *)) {
  scr_gen_slot_ref(&g->ret, v, release);
}
void scr_gen_ret_none(ScrGen *g) { scr_gen_slot_reset(&g->ret); }

void scr_gen_out_f64(ScrGen *g, double v) { scr_gen_slot_f64(&g->out, v); }
void scr_gen_out_bool(ScrGen *g, bool v) { scr_gen_slot_bool(&g->out, v); }
void scr_gen_out_ref(ScrGen *g, void *v, void (*release)(void *)) {
  scr_gen_slot_ref(&g->out, v, release);
}

/* Takes MOVE the slot's value out (the slot resets — a done generator's
 * later resumes answer NONE, JS's undefined). */
static double scr_gen_slot_take_f64(ScrGenSlot *s) {
  double v = s->kind == SCR_EXC_F64 ? s->f64 : 0;
  s->kind = SCR_EXC_NONE;
  return v;
}
static bool scr_gen_slot_take_bool(ScrGenSlot *s) {
  bool v = s->kind == SCR_EXC_BOOL ? s->b : false;
  s->kind = SCR_EXC_NONE;
  return v;
}
static void *scr_gen_slot_take_ref(ScrGenSlot *s) {
  void *v = s->kind == SCR_EXC_REF ? s->payload : NULL;
  s->kind = SCR_EXC_NONE;
  s->payload = NULL;
  s->release_fn = NULL;
  return v;
}

bool scr_gen_out_has(ScrGen *g) { return g->out.kind != SCR_EXC_NONE; }
double scr_gen_take_out_f64(ScrGen *g) { return scr_gen_slot_take_f64(&g->out); }
bool scr_gen_take_out_bool(ScrGen *g) { return scr_gen_slot_take_bool(&g->out); }
void *scr_gen_take_out_ref(ScrGen *g) { return scr_gen_slot_take_ref(&g->out); }

/* The running fiber's generator — the body-side helpers' anchor. */
static ScrGen *scr_gen_self(void) {
  ScrGen *g = scr_current != NULL ? scr_current->gen : NULL;
  if (g == NULL) {
    fputs("scriptc: internal error: yield outside a generator\n", stderr);
    abort();
  }
  return g;
}

double scr_gen_take_in_f64(void) { return scr_gen_slot_take_f64(&scr_gen_self()->in); }
bool scr_gen_take_in_bool(void) { return scr_gen_slot_take_bool(&scr_gen_self()->in); }
void *scr_gen_take_in_ref(void) { return scr_gen_slot_take_ref(&scr_gen_self()->in); }
ScrDyn *scr_gen_take_in_dyn(void) {
  ScrGenSlot *in = &scr_gen_self()->in;
  if (in->kind == SCR_EXC_NONE) return scr_dyn_retain(scr_dyn_undefined());
  return scr_gen_slot_take_ref(in);
}

ScrDyn *scr_gen_delegate_resume(ScrDyn *(*next_ref)(void *),
                                ScrDyn *(*return_ref)(void *),
                                ScrDyn *(*caught_ref)(const ScrCaught *)) {
  ScrGen *g = scr_gen_self();
  ScrExcCell *cell = scr_exc_current_cell();
  int mode = cell->kind == SCR_EXC_GENRET ? 1 : cell->kind != SCR_EXC_NONE ? 2 : 0;
  ScrDyn *value;
  if (mode == 2) {
    ScrCaught *caught = scr_exc_take();
    value = caught_ref(caught);
    scr_caught_release(caught);
  } else {
    if (mode == 1) scr_exc_clear();
    ScrGenSlot *slot = mode == 1 ? &g->ret : &g->in;
    ScrDyn *(*convert)(void *) = mode == 1 ? return_ref : next_ref;
    switch (slot->kind) {
    case SCR_EXC_F64: value = scr_dyn_new_num(slot->f64); break;
    case SCR_EXC_BOOL: value = scr_dyn_new_bool(slot->b); break;
    case SCR_EXC_REF: value = convert(slot->payload); break;
    default: value = scr_dyn_retain(scr_dyn_undefined()); break;
    }
    scr_gen_slot_reset(slot);
  }
  if (scr_exc_pending()) {
    scr_dyn_release(value);
    return NULL;
  }
  ScrDyn *result = scr_dyn_new_obj();
  ScrDyn *kind = scr_dyn_new_num(mode);
  scr_dyn_obj_set(result, "kind", 4, kind);
  scr_dyn_obj_set(result, "value", 5, value);
  /* Object insertion takes ownership of both completion fields. */
  return result;
}

/* yield* into a sync generator delegate. A channel transfer moves one
 * slot into another: MOVE as is (same channel type), DYN boxed into a dyn
 * channel, STRICT only when empty (any value would change type: the
 * SC1071 fence), DROP onto an undefined channel. A return(v) whose value
 * the delegate's return channel cannot hold keeps v parked in the
 * delegating body (STRICT in the return position): the delegate returns
 * without a value and v becomes the body's completion unless the
 * delegate's finally returns its own. */
enum { SCR_GEN_XFER_MOVE, SCR_GEN_XFER_DYN, SCR_GEN_XFER_STRICT, SCR_GEN_XFER_DROP };

static bool scr_gen_delegate_fence(const char *message, size_t len) {
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, len, "SC1071");
  return false;
}

static bool scr_gen_slot_transfer(ScrGenSlot *dst, ScrGenSlot *src, unsigned mode,
                                  ScrDyn *(*to_dyn)(void *)) {
  scr_gen_slot_reset(dst);
  if (mode == SCR_GEN_XFER_DROP || src->kind == SCR_EXC_NONE) {
    scr_gen_slot_reset(src);
    return true;
  }
  if (mode == SCR_GEN_XFER_STRICT) {
    static const char sc_m[] =
        "yield* completing with a value outside the delegating generator's return type is not "
        "supported";
    return scr_gen_delegate_fence(sc_m, sizeof sc_m - 1);
  }
  if (mode == SCR_GEN_XFER_DYN) {
    ScrDyn *v;
    switch (src->kind) {
    case SCR_EXC_F64: v = scr_dyn_new_num(src->f64); break;
    case SCR_EXC_BOOL: v = scr_dyn_new_bool(src->b); break;
    default: v = to_dyn(src->payload); break;
    }
    scr_gen_slot_reset(src);
    scr_gen_slot_ref(dst, v, scr_dyn_release_v);
    return true;
  }
  *dst = *src;
  src->kind = SCR_EXC_NONE;
  src->payload = NULL;
  src->release_fn = NULL;
  return true;
}

/* Whether the delegate is done. `typed_ret`: the delegating body reads the
 * completion as a return type that cannot hold undefined, which an empty
 * completion (a finished delegate, or a valueless return) would be. */
static bool scr_gen_delegate_done(ScrGen *d, bool typed_ret) {
  if (d->state != SCR_GEN_DONE) return false;
  if (typed_ret && d->out.kind == SCR_EXC_NONE && !scr_exc_pending()) {
    static const char sc_m[] =
        "yield* of a generator that completes with undefined through a return type that cannot "
        "hold it is not supported";
    scr_gen_delegate_fence(sc_m, sizeof sc_m - 1);
  }
  return true;
}

bool scr_gen_delegate_start(ScrGen *d, unsigned flags) {
  if ((flags & 1) && d->state == SCR_GEN_SUSPENDED) {
    static const char sc_m[] =
        "yield* into a started generator with a typed next channel is not supported (it would "
        "deliver undefined into a typed yield)";
    return scr_gen_delegate_fence(sc_m, sizeof sc_m - 1);
  }
  scr_gen_slot_reset(&d->in);
  scr_gen_resume(d);
  return scr_gen_delegate_done(d, flags & 2);
}

bool scr_gen_delegate_next(ScrGen *d, unsigned flags, ScrDyn *(*to_dyn)(void *)) {
  scr_gen_slot_transfer(&d->in, &scr_gen_self()->in, flags & 3, to_dyn);
  scr_gen_resume(d);
  return scr_gen_delegate_done(d, flags & 4);
}

bool scr_gen_delegate_forward(ScrGen *d, unsigned modes, ScrDyn *(*next_dyn)(void *),
                              ScrDyn *(*ret_dyn)(void *), ScrDyn *(*done_dyn)(void *)) {
  ScrGen *g = scr_gen_self();
  ScrExcCell *cell = scr_exc_current_cell();
  if (cell->kind == SCR_EXC_NONE) {
    scr_gen_slot_transfer(&d->in, &g->in, modes & 3, next_dyn);
    scr_gen_resume(d);
    return scr_gen_delegate_done(d, modes & 64);
  }
  if (cell->kind != SCR_EXC_GENRET) {
    /* throw(e): the pending payload moves into the delegate. */
    scr_gen_resume_throw(d);
    return scr_gen_delegate_done(d, modes & 64);
  }
  /* return(v): the delegate's return runs first; only its completion
   * returns from this body. */
  unsigned ret_mode = (modes >> 2) & 3;
  scr_exc_clear();
  if (ret_mode == SCR_GEN_XFER_STRICT) scr_gen_slot_reset(&d->ret);
  else scr_gen_slot_transfer(&d->ret, &g->ret, ret_mode, ret_dyn);
  scr_gen_resume_return(d);
  if (scr_exc_pending()) return false;
  if (d->state == SCR_GEN_DONE) {
    if (d->out.kind == SCR_EXC_NONE ||
        scr_gen_slot_transfer(&g->ret, &d->out, (modes >> 4) & 3, done_dyn)) {
      scr_exc_current_cell()->kind = SCR_EXC_GENRET;
      scr_exc_cell_changed();
    }
    return true;
  }
  if (g->ret.kind != SCR_EXC_NONE) {
    /* The delegate's finally yielded; its later completion could not
     * carry the parked value. */
    static const char sc_m[] =
        "yield* forwarding return(value) to a generator with a different return type whose "
        "finally block yields is not supported";
    scr_gen_delegate_fence(sc_m, sizeof sc_m - 1);
  }
  return false;
}

/* yield: park the value in OUT and hop back to the resumer. Control
 * returns here at the next resume — possibly with an injected .throw
 * payload or the GENRET sentinel pending (the emitted check handles it). */
static void scr_gen_yield_switch(void) {
  ScrFiber *self = scr_current;
  scr_switch(&self->ctx, self->return_to, NULL);
}
void scr_gen_yield_f64(double v) {
  scr_gen_slot_f64(&scr_gen_self()->out, v);
  scr_gen_yield_switch();
}
void scr_gen_yield_bool(bool v) {
  scr_gen_slot_bool(&scr_gen_self()->out, v);
  scr_gen_yield_switch();
}
void scr_gen_yield_ref(void *v, void (*release)(void *)) {
  scr_gen_slot_ref(&scr_gen_self()->out, v, release);
  scr_gen_yield_switch();
}

/* Coroutine-body yields: park the value in the body's own generator; the
 * emitted suspension follows. */
void scr_coro_yield_f64(ScrFiber *self, double v) { scr_gen_slot_f64(&self->gen->out, v); }
void scr_coro_yield_bool(ScrFiber *self, bool v) { scr_gen_slot_bool(&self->gen->out, v); }
void scr_coro_yield_ref(ScrFiber *self, void *v, void (*release)(void *)) {
  scr_gen_slot_ref(&self->gen->out, v, release);
}

void scr_async_gen_return_awaits(void) { scr_gen_self()->return_awaited = false; }

void scr_async_gen_hop_done(void) {
  ScrGen *g = scr_gen_self();
  if (!g->is_async) {
    fputs("scriptc: internal error: async-generator hop on sync generator\n", stderr);
    abort();
  }
  g->success_hop_done = true;
}

bool scr_exc_genret_pending(void) {
  return scr_exc_current_cell()->kind == SCR_EXC_GENRET;
}

void scr_gen_ret_to_out(ScrGen *g) {
  scr_gen_slot_reset(&g->out);
  g->out = g->ret;
  g->ret.kind = SCR_EXC_NONE;
  g->ret.payload = NULL;
  g->ret.release_fn = NULL;
}

/* Back from the body (a yield, a finish, or an async generator's await):
 * settle the generator's state, moving a finished body's exception to the
 * resumer and tearing the finished fiber down. `release` drops the hop's
 * own reference (see scr_gen_switch_in); `sync` marks a body known to be a
 * synchronous generator. */
__attribute__((always_inline)) static inline void scr_gen_switched_back(ScrGen *g, ScrFiber *f,
                                                                  bool release, bool sync) {
  if (__builtin_expect(f->done, 0)) {
    g->state = SCR_GEN_DONE;
    if (f->exc.kind != SCR_EXC_NONE) {
      if (!sync && g->is_async) {
        /* Async-generator failures reject the active request; they never
         * throw synchronously from next/return/throw. */
        scr_gen_exc_move(&g->async_error, &f->exc);
      } else {
        /* The sync body's exception escapes at the resume site. */
        ScrExcCell *mine = scr_exc_current_cell();
        scr_gen_exc_move(mine, &f->exc);
      }
    }
    scr_fiber_destroy(f);
    g->fiber = NULL;
    scr_fibers_live--;
  } else {
    /* An async generator can return to its resumer because it yielded OR
     * because await parked it. OUT distinguishes the two. */
    g->state = !sync && g->is_async && !scr_gen_out_has(g)
        ? SCR_GEN_AWAITING
        : SCR_GEN_SUSPENDED;
  }
  if (release) scr_gen_release(g);
}

/* Out of line, so the hop that synchronous generators share stays as it
 * was: an async generator's step begins from its resumer's context and
 * hands the prefix's context back at its first suspension. */
static __attribute__((noinline)) void scr_async_gen_step_begin(ScrFiber *f) { scr_als_step_begin(f); }
static __attribute__((noinline)) void scr_async_gen_step_end(ScrFiber *f) { scr_als_prefix_end(f); }

#ifndef __wasi__
/* The stackless form of the hop: the coroutine frame runs on this stack
 * until its next yield, an async generator's await, or its final
 * suspension returns here. `retain` holds the generator across the hop; a
 * resumer whose own reference provably outlives the hop passes false.
 * `sync` marks a body known to be a synchronous generator. */
__attribute__((always_inline)) static inline void scr_gen_coro_hop(ScrGen *g, bool retain,
                                                                  bool sync) {
  ScrFiber *f = g->fiber;
  scr_gen_clear_delegate_result(g);
  if (retain) scr_gen_retain(g);
  /* A synchronous generator has no AsyncLocalStorage context of its own:
   * its step runs in the resumer's slot, as Node runs it in the execution
   * that called next(). An async generator's step runs in its own slot,
   * which a new step (not the continuation after an await) starts from the
   * resumer's context (scr_als_step_begin). */
  if (g->is_async && g->state != SCR_GEN_AWAITING) scr_async_gen_step_begin(f);
  g->state = SCR_GEN_RUNNING;
  f->resumer = scr_current;
  ScrAlsCtx **resumer_slot = scr_als_active;
  scr_current_set(f);
  scr_exc_swap_cell(&f->exc);
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP) && defined(SCR_CONTEXT_STOPS)
  /* Same as the fiber hop: a shutdown resume must leave the termination
   * sentinel in the generator's own cell so the post-yield pending check
   * unwinds the body instead of yielding again. */
  if (scr_context_stopping() && f->exc.kind == SCR_EXC_NONE)
    f->exc.kind = SCR_EXC_TERMINATE;
#endif
  if (g->is_async) scr_als_active = &f->als;
  if (f->coro == NULL) f->entry(f, f->argpack);
  else scr_coro_resume(f->coro);
  /* A running generator cannot be resumed again, so neither its fiber nor
   * the parked resumer changed while the body ran. */
  f = g->fiber;
  ScrFiber *me = f->resumer;
  scr_current_set(me);
  scr_exc_swap_cell(me != NULL ? &me->exc : NULL);
  scr_als_active = resumer_slot;
  if (g->is_async) scr_async_gen_step_end(f);
  scr_gen_switched_back(g, f, retain, sync);
}

/* An async generator's step can resume the next one down a chain of them
 * before it suspends, all on one stack, through runtime frames that check
 * no guard: a step that would start below the stack guard throws the
 * RangeError compiled code throws there, which rejects its request. */
static __attribute__((noinline)) void scr_async_gen_coro_in(ScrGen *g) {
  uintptr_t guard = scr_stack_guard;
  if (guard != 0 && (uintptr_t)__builtin_frame_address(0) < guard) {
    /* scr_stack_overflow's error, thrown here: this unit links without
     * scr_context.c in the runtime's own tests. */
    static const char text[] = "Maximum call stack size exceeded";
    scr_throw_error_msg(SCR_ERR_RANGE, text, sizeof text - 1);
    return;
  }
  scr_gen_coro_hop(g, true, false);
}

static void scr_gen_coro_in(ScrGen *g) {
  if (g->is_async) scr_async_gen_coro_in(g);
  else scr_gen_coro_hop(g, true, true);
}
#endif

/* The consumer→fiber hop shared by every resume mode: switches in, and on
 * the way back moves a pending body exception into the RESUMER's cell
 * (synchronous propagation — the await-rethrow analog) and tears down a
 * finished fiber. The gen is retained across the hop so a body that
 * releases the consumer's last reference cannot free it mid-run. */
static void scr_gen_switch_in(ScrGen *g) {
  ScrFiber *f = g->fiber;
  scr_gen_clear_delegate_result(g);
#ifndef __wasi__
  if (f->stackless) {
    scr_gen_coro_in(g);
    return;
  }
#endif
  scr_gen_retain(g);
  /* Each step starts from the resumer's context; an async generator's
   * continuation after an await keeps its own. */
  if (!g->is_async || g->state != SCR_GEN_AWAITING) scr_als_step_begin(f);
  g->state = SCR_GEN_RUNNING;
#ifdef _WIN32
  ScrCtx here = scr_win_self();
#elif defined(__wasi__)
  ScrCtx here = 0;
#else
  ScrCtx here;
#endif
  f->return_to = &here;
  ScrFiber *me = scr_current;
  ScrAlsCtx **resumer_slot = scr_als_active;
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP) && defined(SCR_CONTEXT_STOPS)
  /* Shutdown resumes a suspended generator through this hop to unwind it.
   * The stop sentinel lives in the resumer's cell, but scr_switch swaps in
   * the generator's own cell, so install it there before the hop: the
   * emitted pending check right after the suspended yield then unwinds the
   * body instead of continuing to the next yield. */
  if (scr_context_stopping() && f->exc.kind == SCR_EXC_NONE) {
    f->exc.kind = SCR_EXC_TERMINATE;
  }
#endif
#ifdef __wasi__
  scr_current_set(f);
  scr_exc_swap_cell(&f->exc);
  scr_als_active = &f->als;
  if (f->coro == NULL) f->entry(f, f->argpack);
  else scr_wasi_coro_resume(f->coro);
  scr_current_set(me);
  scr_exc_swap_cell(me != NULL ? &me->exc : NULL);
  scr_als_active = resumer_slot;
#else
  scr_switch(&here, &f->ctx, f);
  /* Back on the consumer: restore identity, the consumer's cell and its
   * AsyncLocalStorage slot (the yield/finish switch targeted NULL — main's
   * cell and slot). */
  scr_current_set(me);
  scr_exc_swap_cell(me != NULL ? &me->exc : NULL);
  scr_als_active = resumer_slot;
#endif
  scr_als_prefix_end(f);
  scr_gen_switched_back(g, f, true, false);
}

void scr_gen_resume(ScrGen *g) {
  switch (g->state) {
  case SCR_GEN_RUNNING: {
    static const char sc_m[] = "Generator is already running";
    scr_throw_error_msg(SCR_ERR_TYPE, sc_m, sizeof sc_m - 1);
    return;
  }
  case SCR_GEN_DONE:
    /* next() on a done generator: { value: undefined, done: true } —
     * OUT is NONE (the completing resume took it). */
    return;
  default:
    scr_gen_switch_in(g);
  }
}

void scr_gen_set_unstarted_return(ScrGen *g, void (*hook)(void *)) { g->unstarted_return = hook; }

void scr_gen_set_tag(ScrGen *g, const char *tag) { g->tag = tag; }

void scr_gen_copy_tag(ScrGen *g, const ScrGen *from) { g->tag = from->tag; }

const char *scr_gen_tag(const ScrGen *g) {
  return g->tag ? g->tag : g->is_async ? "AsyncGenerator" : "Generator";
}

void scr_gen_close(ScrGen *g) {
  scr_gen_slot_reset(&g->ret);
  scr_gen_resume_return(g);
  scr_gen_slot_reset(&g->out);
}

/* The compiler's own drives (for-of, spread, destructuring, valueless
 * yield* steps). Every emitted caller passes a generator it owns or lends
 * from a binding nothing can rebind during the step, so the body cannot
 * drop the last reference and a stackless hop needs no retain of its own. */
bool scr_gen_step(ScrGen *g) {
  if (g->in.kind != SCR_EXC_NONE) scr_gen_slot_reset(&g->in);
#ifndef __wasi__
  if ((g->state == SCR_GEN_SUSPENDED || g->state == SCR_GEN_UNSTARTED) && g->fiber->stackless &&
      !g->is_async) {
    scr_gen_coro_hop(g, false, true);
    return g->state == SCR_GEN_DONE;
  }
#endif
  scr_gen_resume(g);
  return g->state == SCR_GEN_DONE;
}

void scr_gen_resume_return(ScrGen *g) {
  switch (g->state) {
  case SCR_GEN_RUNNING: {
    static const char sc_m[] = "Generator is already running";
    scr_throw_error_msg(SCR_ERR_TYPE, sc_m, sizeof sc_m - 1);
    return;
  }
  case SCR_GEN_DONE:
    scr_gen_ret_to_out(g);
    return;
  case SCR_GEN_UNSTARTED:
    /* The body never runs: tear the fiber down cleanly (drop the packed
     * arguments) and complete with the parked value. The generator is
     * done before the hook runs, so a resume from inside it answers done;
     * an exception the hook raises stays pending for the caller. */
    g->state = SCR_GEN_DONE;
    if (g->unstarted_return != NULL) g->unstarted_return(g->fiber->argpack);
    if (g->drop_args != NULL) g->drop_args(g->fiber->argpack);
    else free(g->fiber->argpack);
    scr_fiber_destroy(g->fiber);
    g->fiber = NULL;
    scr_fibers_live--;
    scr_gen_ret_to_out(g);
    return;
  default:
    /* Suspended at a yield: inject the sentinel (an earlier .return whose
     * unwind a finally-yield parked leaves it already set) and resume. */
    if (g->fiber->exc.kind == SCR_EXC_NONE) g->fiber->exc.kind = SCR_EXC_GENRET;
    scr_gen_switch_in(g);
  }
}

void scr_gen_resume_throw(ScrGen *g) {
  switch (g->state) {
  case SCR_GEN_RUNNING: {
    /* Replace the parked payload with Node's reentrancy TypeError. */
    static const char sc_m[] = "Generator is already running";
    scr_throw_error_msg(SCR_ERR_TYPE, sc_m, sizeof sc_m - 1);
    return;
  }
  case SCR_GEN_DONE:
    /* .throw on a done generator: it stays done; the payload stays
     * pending in the caller — the call site's check rethrows it. */
    return;
  case SCR_GEN_UNSTARTED:
    /* The body never runs; the generator becomes done and the payload
     * stays pending in the caller (probed Node behavior). */
    if (g->drop_args != NULL) g->drop_args(g->fiber->argpack);
    else free(g->fiber->argpack);
    scr_fiber_destroy(g->fiber);
    g->fiber = NULL;
    scr_fibers_live--;
    g->state = SCR_GEN_DONE;
    return;
  default: {
    /* Move the caller's pending payload into the fiber's cell (an
     * earlier sentinel parked by a finally-yield is replaced — the
     * injected throw wins, like a throw inside that finally). */
    ScrExcCell *mine = scr_exc_current_cell();
    ScrExcCell *dst = &g->fiber->exc;
    dst->kind = mine->kind;
    dst->f64 = mine->f64;
    dst->b = mine->b;
    dst->payload = mine->payload;
    dst->retain_fn = mine->retain_fn;
    dst->release_fn = mine->release_fn;
    dst->trace_fn = mine->trace_fn;
    mine->kind = SCR_EXC_NONE;
    mine->payload = NULL;
    mine->trace_fn = NULL;
    scr_exc_cell_changed();
    scr_gen_switch_in(g);
  }
  }
}

/* ── async generators ────────────────────────────────────────────────
 * The body is the same suspended generator fiber, now allowed to await.
 * Each resume request owns a promise and a retained generator. The first
 * idle request starts synchronously; successful yield/return settlement
 * takes AsyncGeneratorYield's Await hop (the emitter marks a yielded
 * promise whose await already supplied it), while thrown completions reject
 * immediately. Requests queued behind an active one begin in that
 * settlement continuation, preserving Node's ordering. */

static void scr_async_gen_start_queued(ScrGen *g);

/* Runs fn(g) with `ctx` (borrowed) as the active AsyncLocalStorage
 * context. A settlement job runs from the loop: a request queued behind
 * another starts in the context of the step before it (Node drains the
 * queue in the generator's own execution), and a deferred return() in its
 * call's. */
static __attribute__((noinline)) void scr_async_gen_in_context(ScrGen *g, ScrAlsCtx *ctx,
                                                               void (*fn)(ScrGen *)) {
  ScrAlsCtx **slot = SCR_ALS_SLOT();
  ScrAlsCtx *prev = *slot;
  *slot = scr_als_ctx_retain(ctx);
  fn(g);
  scr_als_restore(prev);
}

/* Starts the queued requests in the context of the step before them. */
static __attribute__((noinline)) void scr_async_gen_start_queued_in_own(ScrGen *g) {
  scr_async_gen_in_context(g, g->fiber != NULL ? g->fiber->als : NULL, scr_async_gen_start_queued);
}

static void scr_async_gen_schedule_settle(ScrGen *g) {
  if (g->settle_queued) return;
  ScrFiber *job = scr_mem_calloc(sizeof *job);
  if (!job) scr_oom();
  job->gen_job = scr_gen_retain(g);
  g->settle_queued = true;
  scr_ready_push(job);
}

static void scr_async_gen_finish_active(ScrGen *g, bool rejected) {
  ScrPromise *p = g->active_request;
  if (p == NULL) {
    fputs("scriptc: internal error: async generator settled without a request\n", stderr);
    abort();
  }
  g->active_request = NULL;
  if (rejected) {
    scr_promise_reject_from_cell(p, &g->async_error);
    scr_promise_settle_wake(p);
  } else {
    g->settle_async(g, p);
  }
  scr_promise_release(p);
  /* Every queued request retains its generator until settlement. */
  scr_gen_release(g);
}

static void scr_async_gen_capture_caller_error(ScrGen *g) {
  ScrExcCell *cell = scr_exc_current_cell();
  if (cell->kind != SCR_EXC_NONE) scr_gen_exc_move(&g->async_error, cell);
}

/* Whether the body's latest stop settles its request without a further
 * turn: a yield whose await already supplied the value, or a completion
 * after a return() request's await. */
static bool scr_async_gen_settles_now(ScrGen *g) {
  if (g->success_hop_done) {
    g->success_hop_done = false;
    return true;
  }
  if (g->return_awaited && g->state == SCR_GEN_DONE) {
    g->return_awaited = false;
    return true;
  }
  return false;
}

static __attribute__((noinline)) void scr_async_gen_capture_return_ctx(ScrGen *g) {
  scr_als_ctx_release(g->return_ctx);
  g->return_ctx = scr_als_ctx_retain(*SCR_ALS_SLOT());
}

/* ── awaiting a return() request's argument ──────────────────────────
 * AsyncGeneratorYield awaits the value of a return completion before the
 * body resumes, so `.return(p)` answers with what p fulfils with, never
 * with p itself, and p's rejection rejects the request. A return request
 * carries its argument as a type-erased slot, so the two arms that can hold
 * a promise are recognised by the release entry point the emitted call site
 * supplied for the argument's static type. */

/* Installed by the gated async-dyn unit (scr_async_dyn.c) at startup. */
const ScrAsyncGenDynAwait *scr_async_gen_dyn_await = NULL;

enum { SCR_AG_AWAIT_NONE = 0, SCR_AG_AWAIT_PROMISE, SCR_AG_AWAIT_DYN };

static int scr_async_gen_await_arm(const ScrGenSlot *slot) {
  if (slot->kind != SCR_EXC_REF || slot->payload == NULL || slot->release_fn == NULL)
    return SCR_AG_AWAIT_NONE;
  if (slot->release_fn == scr_promise_release_v) return SCR_AG_AWAIT_PROMISE;
  if (slot->release_fn == scr_dyn_release_v) return SCR_AG_AWAIT_DYN;
  return SCR_AG_AWAIT_NONE;
}

/* The awaited value replaces the parked argument (MOVE into the slot). The
 * promise arm keeps the fulfilment's own representation, which is the
 * argument's channel; the dynamic arm answers the dynamic value its box or
 * thenable stood for, the channel the argument arrived on. */
static void scr_async_gen_replace_return_value(ScrGen *g, int arm, ScrPromise *settled) {
  if (arm == SCR_AG_AWAIT_DYN) {
    ScrDyn *value = scr_async_gen_dyn_await->value(settled); /* +1 */
    scr_gen_slot_ref(&g->ret, value, scr_dyn_release_v);
    return;
  }
  scr_gen_slot_reset(&g->ret);
  switch (settled->payload_kind) {
  case SCR_EXC_F64: scr_gen_slot_f64(&g->ret, settled->f64); break;
  case SCR_EXC_BOOL: scr_gen_slot_bool(&g->ret, settled->b); break;
  case SCR_EXC_STR:
    scr_gen_slot_ref(&g->ret, settled->payload ? scr_str_retain((ScrStr *)settled->payload) : NULL,
                     scr_str_release_v);
    break;
  case SCR_EXC_REF:
  case SCR_EXC_OBJ:
  case SCR_EXC_PRIMITIVE_REF:
    if (settled->payload != NULL && settled->retain_fn != NULL)
      scr_gen_slot_ref(&g->ret, settled->retain_fn(settled->payload), settled->release_fn);
    break;
  default: break; /* NONE: an empty slot reads as undefined */
  }
}

static void scr_async_gen_start_queued_in_own(ScrGen *g);
static __attribute__((noinline)) void scr_async_gen_resume_returning_in_context(ScrGen *g);

/* AsyncGeneratorResumeNext completes the generator when the return value's
 * await rejects: the body never resumes, so no finally runs. A started
 * body's stack holds live locals, so it is abandoned exactly as a dropped
 * suspended generator's is (the loop-exhaustion story); a never-started one
 * tears down cleanly. */
static void scr_async_gen_complete_without_body(ScrGen *g) {
  const bool unstarted = g->state == SCR_GEN_UNSTARTED;
  ScrFiber *f = g->fiber;
  g->fiber = NULL;
  g->state = SCR_GEN_DONE;
  g->return_queued = false;
  g->return_awaited = false;
  scr_gen_slot_reset(&g->out);
  scr_gen_slot_reset(&g->in);
  scr_gen_slot_reset(&g->ret);
  scr_als_ctx_release(g->return_ctx);
  g->return_ctx = NULL;
  if (f == NULL) return;
  f->gen = NULL;
  if (unstarted) {
    if (g->drop_args != NULL) g->drop_args(f->argpack);
    else free(f->argpack);
    scr_fiber_destroy(f);
    scr_fibers_live--;
    return;
  }
#ifdef SCR_ASAN_FIBERS
  scr_fiber_keep_abandoned(f);
  scr_lsan_keep_fiber_values(f);
#endif
}

/* The awaited argument settled: its reaction job is the await turn the body's
 * suspension would otherwise have taken, so the request resumes or settles
 * from here without another. */
static void scr_async_gen_awaited_return(void *ctx, ScrPromise *settled) {
  ScrGen *g = ctx;
  ScrPromise *p = g->active_request;
  const int arm = scr_async_gen_await_arm(&g->ret);
  if (p == NULL || arm == SCR_AG_AWAIT_NONE) {
    fputs("scriptc: internal error: async generator awaited return without a request\n", stderr);
    abort();
  }
  if (settled->state == SCR_PROM_REJECTED) {
    /* The rejection rejects the request (the reason is RETAINED: the awaited
     * promise may settle other destinations) and the generator completes
     * without resuming the body. */
    scr_async_gen_complete_without_body(g);
    g->active_request = NULL;
    scr_promise_settle_from(p, settled);
    scr_promise_release(p);
    scr_gen_release(g); /* the request's generator reference */
    scr_async_gen_start_queued_in_own(g);
    return;
  }
  scr_async_gen_replace_return_value(g, arm, settled);
  if (g->state == SCR_GEN_SUSPENDED) {
    /* At a yield the body unwinds in the return() call's context, as Node
     * resumes it from the awaited value. */
    scr_async_gen_resume_returning_in_context(g);
    return;
  }
  /* An unstarted or completed generator never runs the body: the request
   * settles from the awaited value. */
  scr_gen_resume_return(g);
  scr_async_gen_capture_caller_error(g);
  if (g->async_error.kind != SCR_EXC_NONE) {
    scr_async_gen_finish_active(g, true);
  } else if (g->state != SCR_GEN_AWAITING) {
    scr_async_gen_finish_active(g, false);
  }
  scr_async_gen_start_queued_in_own(g);
}

static void scr_async_gen_awaited_return_drop(void *ctx) { scr_gen_release(ctx); }

static const ScrPromiseReaction scr_async_gen_await_reaction = {
    scr_async_gen_awaited_return, scr_async_gen_awaited_return_drop};

/* Awaits a return() request's parked argument when it is a promise or a
 * thenable, in place of the one turn the plain path spends on it: true means
 * the argument's reaction owns the request now. */
static bool scr_async_gen_await_return(ScrGen *g) {
  const int arm = scr_async_gen_await_arm(&g->ret);
  if (arm == SCR_AG_AWAIT_NONE) return false;
  ScrPromise *awaitable;
  if (arm == SCR_AG_AWAIT_PROMISE) {
    awaitable = scr_promise_retain((ScrPromise *)g->ret.payload);
  } else {
    if (scr_async_gen_dyn_await == NULL) return false;
    awaitable = scr_async_gen_dyn_await->promise((ScrDyn *)g->ret.payload);
    if (awaitable == NULL) return false; /* a plain dynamic value */
  }
  if (g->state == SCR_GEN_SUSPENDED) scr_async_gen_capture_return_ctx(g);
  scr_gen_retain(g); /* the reaction's reference; the request owns its own */
  scr_promise_react(awaitable, &scr_async_gen_await_reaction, g);
  scr_promise_release(awaitable);
  return true;
}

static void scr_async_gen_run_active(ScrGen *g, ScrAsyncGenRequest *req) {
  const bool was_done = g->state == SCR_GEN_DONE;
  if (req->mode == SCR_AG_NEXT) {
    scr_gen_slot_reset(&g->in);
    g->in = req->arg;
    memset(&req->arg, 0, sizeof req->arg);
    scr_gen_resume(g);
  } else if (req->mode == SCR_AG_RETURN) {
    scr_gen_slot_reset(&g->ret);
    g->ret = req->arg;
    memset(&req->arg, 0, sizeof req->arg);
    /* A promise or thenable return value is awaited before anything else
     * runs on this request. */
    if (scr_async_gen_await_return(g)) return;
    if (g->state == SCR_GEN_SUSPENDED) {
      /* At a yield, AsyncGeneratorYield awaits the return value before
       * the body resumes, so finally blocks run one turn later. */
      g->return_queued = true;
      scr_async_gen_capture_return_ctx(g);
      scr_async_gen_schedule_settle(g);
      return;
    }
    scr_gen_resume_return(g);
  } else {
    scr_gen_exc_move(scr_exc_current_cell(), &req->thrown);
    scr_gen_resume_throw(g);
  }
  scr_async_gen_capture_caller_error(g);

  if (g->async_error.kind != SCR_EXC_NONE) {
    scr_async_gen_finish_active(g, true);
    return;
  }
  if (g->state == SCR_GEN_AWAITING) return;

  /* next() on an already-completed generator produces its undefined done
   * result immediately. A yield and return(value) on an unstarted or
   * completed generator pass through an Await step; a body that falls off
   * its end, or whose `return x` already awaited x, marks its completion
   * as settled. */
  if (was_done && req->mode == SCR_AG_NEXT) {
    scr_async_gen_finish_active(g, false);
  } else if (scr_async_gen_settles_now(g)) {
    scr_async_gen_finish_active(g, false);
  } else {
    scr_async_gen_schedule_settle(g);
  }
}

static void scr_async_gen_resume_returning(ScrGen *g);

/* The deferred return() resumes in its call's context. */
static __attribute__((noinline)) void scr_async_gen_resume_returning_in_context(ScrGen *g) {
  ScrAlsCtx *ctx = g->return_ctx;
  g->return_ctx = NULL;
  scr_async_gen_in_context(g, ctx, scr_async_gen_resume_returning);
  scr_als_ctx_release(ctx);
}

/* The return() request's await has taken its turn: resume the body with
 * the return completion. */
static void scr_async_gen_resume_returning(ScrGen *g) {
  g->return_queued = false;
  g->return_awaited = true;
  scr_gen_resume_return(g);
  scr_async_gen_capture_caller_error(g);
  if (g->async_error.kind != SCR_EXC_NONE) {
    scr_async_gen_finish_active(g, true);
  } else if (g->state == SCR_GEN_AWAITING) {
    return;
  } else if (scr_async_gen_settles_now(g)) {
    scr_async_gen_finish_active(g, false);
  } else {
    scr_async_gen_schedule_settle(g);
    return;
  }
  scr_async_gen_start_queued(g);
}

static void scr_async_gen_start_queued(ScrGen *g) {
  /* Keep the object alive while an immediately-settled request releases
   * its own retain and the loop inspects the next queue node. */
  scr_gen_retain(g);
  while (g->active_request == NULL && g->requests_head != NULL) {
    ScrAsyncGenRequest *req = g->requests_head;
    g->requests_head = req->next;
    if (g->requests_head == NULL) g->requests_tail = NULL;
    g->active_request = req->promise; /* request ownership transfers */
    scr_async_gen_run_active(g, req);
    scr_gen_slot_reset(&req->arg);
    scr_gen_exc_reset(&req->thrown);
    free(req);
    /* Awaiting or deferred successful settlement keeps this request
     * active. Immediate done/error settlement cleared it and can consume
     * the next queued request in this same turn. */
    if (g->active_request != NULL) break;
  }
  scr_gen_release(g);
}

static ScrPromise *scr_async_gen_enqueue(ScrGen *g, int mode,
                                         ScrGenSlot *arg,
                                         ScrExcCell *thrown) {
  if (!g->is_async || g->settle_async == NULL) {
    fputs("scriptc: internal error: async resume of a sync generator\n", stderr);
    abort();
  }
  ScrAsyncGenRequest *req = calloc(1, sizeof *req);
  if (!req) scr_oom();
  req->mode = mode;
  if (arg != NULL) {
    req->arg = *arg;
    memset(arg, 0, sizeof *arg);
  }
  if (thrown != NULL) scr_gen_exc_move(&req->thrown, thrown);
  req->promise = scr_promise_new();
  /* The request owns the original promise reference and one generator
   * reference; the caller receives a second promise reference. */
  ScrPromise *result = scr_promise_retain(req->promise);
  scr_gen_retain(g);
  if (g->requests_tail != NULL) g->requests_tail->next = req;
  else g->requests_head = req;
  g->requests_tail = req;
  if (g->active_request == NULL && !g->settle_queued) {
    scr_async_gen_start_queued(g);
  }
  return result;
}

ScrPromise *scr_async_gen_next_none(ScrGen *g) {
  ScrGenSlot arg = {0};
  return scr_async_gen_enqueue(g, SCR_AG_NEXT, &arg, NULL);
}

ScrPromise *scr_async_gen_next_f64(ScrGen *g, double value) {
  ScrGenSlot arg = {0};
  scr_gen_slot_f64(&arg, value);
  return scr_async_gen_enqueue(g, SCR_AG_NEXT, &arg, NULL);
}

ScrPromise *scr_async_gen_next_bool(ScrGen *g, bool value) {
  ScrGenSlot arg = {0};
  scr_gen_slot_bool(&arg, value);
  return scr_async_gen_enqueue(g, SCR_AG_NEXT, &arg, NULL);
}

ScrPromise *scr_async_gen_next_ref(ScrGen *g, void *value,
                                   void (*release)(void *)) {
  ScrGenSlot arg = {0};
  scr_gen_slot_ref(&arg, value, release);
  return scr_async_gen_enqueue(g, SCR_AG_NEXT, &arg, NULL);
}

ScrPromise *scr_async_gen_return_none(ScrGen *g) {
  ScrGenSlot arg = {0};
  return scr_async_gen_enqueue(g, SCR_AG_RETURN, &arg, NULL);
}

ScrPromise *scr_async_gen_return_f64(ScrGen *g, double value) {
  ScrGenSlot arg = {0};
  scr_gen_slot_f64(&arg, value);
  return scr_async_gen_enqueue(g, SCR_AG_RETURN, &arg, NULL);
}

ScrPromise *scr_async_gen_return_bool(ScrGen *g, bool value) {
  ScrGenSlot arg = {0};
  scr_gen_slot_bool(&arg, value);
  return scr_async_gen_enqueue(g, SCR_AG_RETURN, &arg, NULL);
}

ScrPromise *scr_async_gen_return_ref(ScrGen *g, void *value,
                                     void (*release)(void *)) {
  ScrGenSlot arg = {0};
  scr_gen_slot_ref(&arg, value, release);
  return scr_async_gen_enqueue(g, SCR_AG_RETURN, &arg, NULL);
}

ScrPromise *scr_async_gen_throw(ScrGen *g) {
  ScrExcCell thrown = {0};
  scr_gen_exc_move(&thrown, scr_exc_current_cell());
  return scr_async_gen_enqueue(g, SCR_AG_THROW, NULL, &thrown);
}

static void scr_async_gen_job(ScrGen *g) {
  g->settle_queued = false;
  if (g->active_request == NULL || g->async_error.kind != SCR_EXC_NONE) {
    fputs("scriptc: internal error: invalid async generator settlement job\n", stderr);
    abort();
  }
  if (g->return_queued) {
    scr_gen_retain(g);
    scr_async_gen_resume_returning_in_context(g);
    scr_gen_release(g);
    return;
  }
  scr_async_gen_finish_active(g, false);
  scr_async_gen_start_queued_in_own(g);
}

static void scr_async_gen_resume_ready(ScrGen *g) {
  if (!g->is_async || g->active_request == NULL) {
    fputs("scriptc: internal error: async generator resumed without a request\n", stderr);
    abort();
  }
  /* The active request normally owns the generator. Keep an independent
   * reference across settlement, which releases that request ownership. */
  scr_gen_retain(g);
  scr_gen_switch_in(g);
  if (g->async_error.kind != SCR_EXC_NONE) {
    scr_async_gen_finish_active(g, true);
    scr_async_gen_start_queued_in_own(g);
  } else if (g->state != SCR_GEN_AWAITING) {
    if (scr_async_gen_settles_now(g)) {
      scr_async_gen_finish_active(g, false);
      scr_async_gen_start_queued_in_own(g);
    } else {
      scr_async_gen_schedule_settle(g);
    }
  }
  scr_gen_release(g);
}

#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_HOST_LOOP))
static void scr_context_ready_discard(void) {
  while (scr_ready_len) {
    ScrFiber *fiber = scr_ready[scr_ready_head++];
    scr_ready_len--;
    if (fiber->micro_cb) {
      scr_closure_release(fiber->micro_cb);
      scr_mem_free(fiber);
    } else if (fiber->gen_job) {
      ScrGen *generator = fiber->gen_job;
      generator->settle_queued = false;
      scr_gen_release(generator);
      scr_mem_free(fiber);
    } else if (fiber->cb_job) {
      if (SCR_PROMISE_IS_REACTION(&fiber->cb)) scr_promise_reaction_drop(&fiber->cb);
      scr_promise_release(fiber->cb.dst);
      if (fiber->cb.all) scr_promise_all_state_release(fiber->cb.all);
      scr_promise_release(fiber->cb_src);
      scr_mem_free(fiber);
    }
    /* Real fibers belong to the context registry, including queued ones. */
  }
  scr_ready_head = 0;
}

/* Thread exit reclaims suspended native stacks by resuming only their
 * compiler-owned unwind paths. No JavaScript catch/finally or queued user
 * callback runs after the stop flag is installed. */
void scr_loop_context_shutdown(void) {
  if (scr_current) scr_trap("scriptc: context shutdown on an active fiber\n");
  scr_context_stop(scr_exit_code_hint_get());
  scr_timers_teardown();
  scr_context_ready_discard();
  while (scr_context_fibers) {
    ScrFiber *fiber = scr_context_fibers;
    if (fiber->gen) {
      ScrGen *generator = scr_gen_retain(fiber->gen);
      if (generator->state == SCR_GEN_UNSTARTED) {
        if (generator->drop_args) generator->drop_args(fiber->argpack);
        else free(fiber->argpack);
        scr_fiber_destroy(fiber);
        generator->fiber = NULL;
        generator->state = SCR_GEN_DONE;
        scr_fibers_live--;
      } else {
        scr_gen_switch_in(generator);
        if (generator->fiber) scr_trap("scriptc: generator did not unwind during shutdown\n");
      }
      while (generator->requests_head) {
        ScrAsyncGenRequest *request = generator->requests_head;
        generator->requests_head = request->next;
        scr_gen_slot_reset(&request->arg);
        scr_gen_exc_reset(&request->thrown);
        scr_promise_release(request->promise);
        free(request);
        scr_gen_release(generator);
      }
      generator->requests_tail = NULL;
      if (generator->active_request) {
        scr_promise_release(generator->active_request);
        generator->active_request = NULL;
        scr_gen_release(generator);
      }
#ifdef SCR_CONTEXT_STOPS
      if (generator->context_abandoned) {
        generator->context_abandoned = false;
        scr_gen_release(generator);
      }
#endif
      scr_gen_release(generator);
    } else {
      scr_resume_fiber(fiber);
      if (scr_context_fibers == fiber) scr_trap("scriptc: async function did not unwind during shutdown\n");
    }
    scr_context_ready_discard();
  }
  scr_discard_unhandled_rejections();
  scr_rjh_clear();
  free(scr_ready); scr_ready = NULL; scr_ready_cap = 0;
  free(scr_timers); scr_timers = NULL; scr_timers_cap = 0;
  free(scr_immediates); scr_immediates = NULL; scr_immediates_cap = 0;
  free(scr_maybe_unhandled); scr_maybe_unhandled = NULL; scr_unhandled_cap = 0;
  free(scr_rjh_queue); scr_rjh_queue = NULL; scr_rjh_cap = 0;
  scr_als_ctx_release(scr_als_main_slot); scr_als_main_slot = NULL;
  scr_fibers_abandoned = 0;
  scr_note_abandoned_fibers(0);
}
#endif

/* ── host-driven pump (profile_format 3, -DSCR_HOST_LOOP) ─────────────────
 * The embedder owns the thread: loop_step runs complete loop turns and
 * never sleeps or polls, and the host waits on its own fds/handles using
 * next_deadline/poll_fds/wait_handles. The phase bodies below mirror
 * scr_loop_run_pass's Node ordering (checkpoint, I/O batch, timers,
 * check) but stop at turn boundaries; they compile only into host-loop
 * library flavors, so executable and async_free library builds are
 * untouched. */
#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)

#include <math.h>

extern bool scr_host_loop_ops_ready(void);
extern bool scr_host_loop_ops_pending(void);
extern void scr_host_loop_ops_drain(void);
extern int scr_host_loop_ops_pollfd(void);
extern void *scr_host_loop_ops_wait_handle(void);
extern void scr_host_loop_ops_shutdown_owner(void);

/* Host-operation pump hooks (scr_host_loop.c). */

/* A pending JS exception (a tick, microtask, timer, or completion callback
 * threw) is a script fault in library mode: route it through the panic
 * sink, which poisons the instance. Never returns. */
static void scr_loop_host_check_exc(void) {
  if (scr_exc_pending()) scr_library_check_exc();
}

/* Node's checkpoint: processTicksAndRejections to exhaustion. */
void scr_loop_host_checkpoint(void) {
  /* Host-operation settlements published by any thread become ready fibers
   * here, before the tick/microtask drain. */
  scr_host_loop_ops_drain();
  for (;;) {
    if (!scr_loop_run_checkpoint()) {
      scr_loop_host_check_exc();
      return;
    }
    /* A microtask (queueMicrotask or a promise reaction) that threw leaves
     * a pending exception without making scr_loop_run_checkpoint() return
     * false (it drains queues, not JS throws): deliver it through the sink
     * now instead of returning IDLE with a poisoned heap pending. */
    scr_loop_host_check_exc();
    if (!scr_drain_rejection_handled()) {
      scr_loop_host_check_exc();
      return;
    }
    if (scr_report_unhandled_rejections()) {
      /* Under SCR_HOST_LOOP the report traps through the sink; reaching
       * here with a non-zero answer means the report path returned. */
      scr_loop_host_check_exc();
      return;
    }
    if (scr_ready_len > 0 || scr_nt_head != NULL || scr_nunhandled > 0 || scr_rjh_pending())
      continue;
    return;
  }
}

/* Worker work has two facts the pump must not conflate: a job still running
 * keeps the instance alive and owns a wake descriptor, but it is NOT work
 * the host can run. Only completed jobs (or same-thread completions queued
 * for the next turn) are runnable; testing the in-flight count instead
 * would make loop_step(-1) spin turns until the job finished. */
bool scr_work_has_in_flight(void) {
#if (!defined(SCR_LIB) || defined(SCR_HOST_LOOP)) && !defined(__wasi__)
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false; /* this thread submitted no work */
#endif
  /* pending_count and the completion queues are guarded by the pool lock:
   * workers publish under it, so an unlocked read is a data race. */
  scr_fs_rename_lock_enter();
  bool pending = scr_fs_rename_pending_count != 0;
  scr_fs_rename_lock_leave();
  return pending;
#elif defined(__wasi__) && defined(SCR_HOST_LOOP)
  return scr_fs_rename_pending_count != 0;
#else
  return false;
#endif
}

bool scr_work_has_ready(void) {
#if (!defined(SCR_LIB) || defined(SCR_HOST_LOOP)) && !defined(__wasi__)
#ifdef SCR_ISOLATED_TLS
  if (!scr_fs_rename_owner) return false;
#endif
  scr_fs_rename_lock_enter();
  bool ready = scr_fs_rename_done != NULL || scr_fs_rename_next_turn != NULL;
  scr_fs_rename_lock_leave();
  return ready;
#elif defined(__wasi__) && defined(SCR_HOST_LOOP)
  return scr_fs_rename_done != NULL;
#else
  return false;
#endif
}

/* A ref'd resource keeps the instance alive (Node's liveness test). Ticks
 * and microtasks are drained by the checkpoint and never keep the loop
 * alive by themselves; a running worker job does keep it alive (its
 * completion is coming) but is not itself runnable. */
static bool scr_loop_host_ref_alive(void) {
  return scr_reffed_timers > 0 || scr_reffed_immediates > 0 || scr_work_has_in_flight() ||
         scr_host_loop_ops_pending() || scr_crypto_bytes_pending() || scr_loop_deferred_pending();
}

bool scr_loop_host_has_runnable(void) {
  if (scr_nt_head != NULL || scr_ready_len > 0) return true;
  if (scr_nunhandled > 0 || scr_rjh_pending()) return true;
  if (scr_work_has_ready() || scr_host_loop_ops_ready() || scr_crypto_bytes_pending() ||
      scr_loop_deferred_pending())
    return true;
  bool alive = scr_loop_host_ref_alive();
  if (!alive) return false;
  if (scr_pending_immediates > 0) return true;
  if (scr_ntimers > 0 && scr_timers[0].deadline_ms <= scr_now_ms()) return true;
  return false;
}

/* The earliest armed timer the host may sleep to: −1 when none is armed
 * (or only unref'd timers remain while nothing ref'd keeps the instance
 * alive). A ref'd timer, worker completion, or host operation keeps the
 * instance ref-alive, and then the heap minimum governs the sleep — an
 * earlier unref'd timer may fire in that wait, like Node. */
bool scr_loop_host_next_deadline(double *out_ms) {
  /* A filesystem worker's completion is observable only through its wake
   * descriptor: `pipe()`/`CreateEvent` can fail, and then a host that sleeps
   * until the next timer never learns the job finished. While such work is
   * pending without a usable wake, the sleep is capped at the child-reap
   * cap, so the embedder polls the queue instead of sleeping through it. */
  if (scr_fs_renames_pending() && scr_fs_renames_pollfd() < 0 && !scr_fs_renames_can_wait()) {
    *out_ms = 1;
    return true;
  }
  if (scr_ntimers == 0 || !scr_loop_host_ref_alive()) return false;
  double delta = scr_timers[0].deadline_ms - scr_now_ms();
  if (delta < 0) delta = 0;
  *out_ms = ceil(delta);
  return true;
}

/* The startup checkpoint after the module body: an ESM main's first
 * checkpoint drains promise jobs before nextTicks exactly once, as the
 * executable loop's first_checkpoint does. */
void scr_loop_host_startup_checkpoint(void) {
  if (!scr_loop_started) {
    scr_loop_started = true;
    scr_cyc_note_event_loop();
    if (scr_als_main_slot != NULL) scr_als_main_clear();
  }
  if (!scr_loop_cjs_entry) {
    while (scr_ready_len > 0) {
      ScrFiber *f = scr_ready[scr_ready_head++];
      scr_ready_len--;
      SCR_RESUME_JOB(f);
    }
    scr_loop_host_check_exc();
  }
  scr_loop_host_checkpoint();
}

/* One complete loop turn. Never sleeps, never polls. */
void scr_loop_host_turn(void) {
  if (!scr_loop_started) scr_loop_host_startup_checkpoint();
  /* 1. The turn's startup checkpoint. */
  scr_loop_host_checkpoint();
  /* Nothing runnable and nothing ref'd keeps the instance alive (Node's
   * liveness test): unref'd timers/immediates are dropped rather than
   * fired, so an idle host never sees them. */
  if (!scr_loop_host_has_runnable()) return;
  /* 2. Timers armed before this point are eligible for this turn's timers
   * phase; timers armed by the I/O/timers/check callbacks below belong to
   * the next turn. */
  unsigned long long timer_seq_at_turn_start = scr_timer_seq;
  /* 3. Ready I/O completions, one batch, each followed by a checkpoint. */
  scr_fs_renames_promote();
  while (scr_work_has_ready() || scr_crypto_bytes_pending() || scr_loop_deferred_pending()) {
    bool dispatched = false;
    if (scr_fs_renames_pending()) dispatched = scr_fs_renames_dispatch();
    if (!dispatched && scr_crypto_bytes_pending()) dispatched = scr_crypto_bytes_dispatch();
    if (!dispatched && scr_loop_deferred_pending()) {
      scr_loop_deferred_ready = scr_loop_deferred_count;
      dispatched = scr_loop_deferred_dispatch();
    }
    if (!dispatched) break;
    scr_loop_host_check_exc();
    scr_loop_host_checkpoint();
    if (scr_nt_head != NULL || scr_ready_len > 0) break;
  }
  /* 4. Due timers in (deadline, seq) order; microtasks/tick queues drain
   * after EACH callback, and remaining due timers still run this turn. */
  for (;;) {
    double now = scr_now_ms();
    if (scr_ntimers == 0 || scr_timers[0].deadline_ms > now ||
        scr_timers[0].seq >= timer_seq_at_turn_start)
      break;
    ScrTimer t = scr_timer_pop();
    if (t.id != 0) {
      scr_firing_id = t.id;
      scr_firing_cleared = false;
      scr_firing_reffed = t.reffed;
      scr_firing_refresh = false;
    }
    double started = t.id != 0 && t.repeat_ms > 0 ? scr_now_ms() : 0;
    ScrAsyncExecState async_prev = scr_async_fire_begin(t.async_ids);
    ((void (*)(ScrClosure *))t.cb->fn)(t.cb);
    scr_async_fire_after(t.async_ids, async_prev);
    bool keep_ids = t.id != 0 && !scr_firing_cleared && (t.repeat_ms > 0 || scr_firing_refresh);
    if (t.id != 0 && t.repeat_ms > 0 && !scr_firing_cleared) {
      ScrTimer again = {started + t.repeat_ms, scr_timer_seq++, t.cb, t.repeat_ms, t.id,
                        scr_firing_reffed, t.delay_ms, t.async_ids};
      scr_timer_push(again);
    } else if (t.id != 0 && scr_firing_refresh && !scr_firing_cleared) {
      ScrTimer again = {scr_now_ms() + t.delay_ms, scr_timer_seq++, t.cb, 0, t.id,
                        scr_firing_reffed, t.delay_ms, t.async_ids};
      scr_timer_push(again);
    } else {
      scr_closure_release(t.cb);
    }
    if (!keep_ids) {
      scr_firing_id = 0;
      scr_async_fire_destroy(t.async_ids);
    }
    scr_firing_id = 0;
    scr_loop_host_check_exc();
    scr_loop_host_checkpoint();
  }
  /* 5. Check phase: immediates queued before the phase started, FIFO; ones
   * a callback queues wait for the next turn (the end snapshot). */
  if (scr_ready_len == 0 && scr_nt_head == NULL && scr_nunhandled == 0 && !scr_rjh_pending() &&
      scr_pending_immediates > 0) {
    if (scr_immediates_head >= scr_nimmediates - scr_immediates_head) {
      size_t pending = scr_nimmediates - scr_immediates_head;
      memmove(scr_immediates, scr_immediates + scr_immediates_head, pending * sizeof *scr_immediates);
      memset(scr_immediates + pending, 0, scr_immediates_head * sizeof *scr_immediates);
      scr_nimmediates = pending;
      scr_immediates_head = 0;
    }
    size_t end = scr_nimmediates;
    while (scr_immediates_head < end) {
      size_t i = scr_immediates_head++;
      ScrClosure *cb = scr_immediates[i].cb;
      if (cb == NULL) continue;
      scr_immediates[i].cb = NULL;
      if (scr_pending_immediates > 0) scr_pending_immediates--;
      if (scr_immediates[i].reffed) {
        scr_immediates[i].reffed = false;
        if (scr_reffed_immediates > 0) scr_reffed_immediates--;
      }
      scr_immediate_firing = scr_immediates[i].id;
      ScrAsyncIds *async_ids = scr_immediates[i].async_ids;
      scr_immediates[i].async_ids = NULL;
      ScrAsyncExecState async_prev = scr_async_fire_begin(async_ids);
      ((void (*)(ScrClosure *))cb->fn)(cb);
      scr_async_fire_end(async_ids, async_prev, true);
      scr_immediate_firing = 0;
      scr_closure_release(cb);
      scr_loop_host_check_exc();
      scr_loop_host_checkpoint();
    }
  }
  if (scr_pending_immediates == 0) {
    scr_immediates_head = 0;
    scr_nimmediates = 0;
  }
  /* 6. Idle collector moment. */
  scr_cyc_collect_scheduled();
}

/* The worker pool's readiness descriptor/handle while jobs are IN FLIGHT
 * (not merely completed): the host's own wait wakes when a worker
 * publishes, then loop_step dispatches the completion. */
int scr_loop_host_pollfd(void) {
#if !defined(__wasi__) && !defined(_WIN32)
  return scr_work_has_in_flight() ? scr_fs_renames_pollfd() : -1;
#else
  return -1;
#endif
}

void *scr_loop_host_wait_handle(void) {
#if defined(_WIN32) && !defined(__wasi__)
#ifdef SCR_ISOLATED_TLS
  /* Thread-instanced host loops own their wake event. */
  return (scr_work_has_in_flight() && scr_fs_rename_owner != NULL)
           ? (void *)scr_fs_rename_owner->wake.event
           : NULL;
#else
  return scr_work_has_in_flight() ? (void *)scr_fs_rename_wake_global.event : NULL;
#endif
#else
  return NULL;
#endif
}

/* Export-return checkpoint: the host's call stack is about to unwind, so
 * the module's pending microtasks run first, exactly when Node's would. */
void scr_loop_host_export_checkpoint(void) { scr_loop_host_checkpoint(); }

/* Teardown: unwind every suspended fiber through the compiler-owned
 * terminate path (no JS catch/finally), drop the scheduler queues/timers,
 * and leave the instance ready for a fresh loop_init. */
extern void scr_context_reset_stop(void); /* scr_context.c */
void scr_loop_host_runtime_shutdown(void) {
  /* Settle nothing for this owner: invalidate handles and drop queued
   * completions before the instance tears down. The operation registry is
   * host-driven on every target, wasm included, so this runs before the
   * native-only pool teardown below. */
  scr_host_loop_ops_shutdown_owner();
#if !defined(__wasi__)
  /* Join and reset the worker pool before unwinding fibers: a completion
   * landing now would otherwise be dropped into a torn-down loop. A
   * thread-instanced instance drains only its own work and joins the shared
   * pool only when it is the last live instance. */
#ifdef SCR_ISOLATED_TLS
  if (scr_fs_rename_owner) scr_fs_rename_context_cleanup();
#else
  scr_fs_renames_shutdown();
#endif
#else
  /* WASI runs callback-style operations on the loop thread and queues them
   * in the same work queue the pool drains on other targets. Nothing joins a
   * pool there, so the queue is still full: release it here, before the
   * loop's completions and the fibers are reset. The operations drop without
   * running their syscalls or callbacks, and the paths, closures and generic
   * payloads they hold are released with them. A queue left over runs in the
   * next session against state it never queued. */
#ifndef SCR_ISOLATED_TLS
  scr_fs_rename_drop_queues();
#endif
#endif
  /* scr_loop_context_shutdown drops the completions the session queued. */
  scr_loop_context_shutdown();
  /* Reopen a fresh instance on the same thread: the termination sentinel a
   * shutdown installs would otherwise make the next session's first await
   * unwind immediately. */
  scr_context_reset_stop();
  scr_loop_started = false;
}

#endif /* SCR_LIB && SCR_HOST_LOOP */
