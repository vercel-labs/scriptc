/* scriptc runtime — promises, fibers, the event loop, AsyncLocalStorage,
 * promise combinators and timers (scr_async.c, scr_async_dyn.c). Included by
 * scr_runtime.h, which says where new declarations go. */
#ifndef SCR_ASYNC_H
#define SCR_ASYNC_H

#include "scr_dyn.h"

#include <stdatomic.h>

/* Mirrors scr_core.h for includers that pull this header directly. */
#ifndef SCR_ISOLATED_TLS
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_THREAD_INSTANCES))
#define SCR_ISOLATED_TLS 1
#endif
#endif

/* ── node:timers/promises (scr_async.c) ──────────────────────────────
 * The promisified pair: a PENDING void promise a one-shot heap timer /
 * the immediate queue fulfills (the armed entry keeps the loop alive
 * until it fires, like Node). Results +1; neither throws. */
ScrPromise *scr_tp_set_timeout(double ms);
ScrPromise *scr_tp_set_timeout_value(double ms, ScrPromise *value, bool ref);
ScrPromise *scr_tp_set_immediate_value(ScrPromise *value, bool ref);
ScrPromise *scr_tp_set_immediate(void);

/* ── async: promises, fibers, event loop ────────────────────────────
 * Async function bodies run on stackful fibers; `await` parks the fiber on
 * a promise; a dependency-free loop (microtasks before timers, FIFO
 * tiebreaks) drives everything after %main returns. See scr_async.c.
 */
ScrPromise *scr_promise_new(void);
/* The promise a pending Atomics.waitAsync registered (scr_shared.c);
 * +1 moved into the result record's value field. */
ScrPromise *scr_atomics_wait_async_promise(void);

typedef struct ScrWaitAsyncHooks {
  ScrPromise *(*create)(void);
  ScrPromise *(*retain)(ScrPromise *);
  void (*release)(ScrPromise *);
  void (*fulfill)(ScrPromise *, bool notified);
  double (*now_ms)(void);
} ScrWaitAsyncHooks;
extern const ScrWaitAsyncHooks *scr_wait_async_hooks;

/* The rejectionHandled owed-queue hooks (scr_async.c): main(), and the
 * library initializer, call scr_rjh_owed_install() only in a program that
 * can register a rejection listener (process.onRejectionHandled /
 * process.onUnhandledRejection, any process-event registration, or a Node
 * island); the queue's code is otherwise unreachable and dropped. */
typedef struct ScrRjhOwedOps ScrRjhOwedOps;
/* Written by every thread's entry and read by any thread, so an atomic. */
extern _Atomic(const ScrRjhOwedOps *) scr_rjh_owed_ops;
void scr_rjh_owed_install(void);
/* The identity cell of a promise: what a promise adopted across inner types
 * shares with its source (scr_promise_share_identity) and what a Set or a
 * Map keys a promise by (scr_promise_map_identity). Each promise that points
 * at a cell holds one count of it; a promise has none until its first share
 * or its first key.
 *
 * A WeakMap or a WeakSet keys a promise by the same cell. Their unit, the
 * checked-dynamic core, is linked by programs that have no promise and calls
 * nothing of this unit, so it reads and creates the cell through the head
 * below: the first two words of every promise.
 *
 * The promises of one cell are one promise to the program, so they have one
 * answer to "was its rejection handled": `observed` is set when a reaction
 * attaches to any of them (scr_prom_observe) or when one of them has been
 * reported, and none of them is reported as unhandled after that.
 * `transferred` is set when a view first copies its source's rejection and
 * takes the tracking over (scr_promise_settle_from): from then on the
 * source's own mark means "a view tracks it", not "a reaction handled it". */
typedef struct ScrPromiseIdentity {
  size_t rc;
  bool observed;
  bool transferred;
} ScrPromiseIdentity;
typedef struct ScrPromiseHead {
  size_t rc;
  ScrPromiseIdentity *identity;
} ScrPromiseHead;
void scr_promise_share_identity(ScrPromise *dst, ScrPromise *src);
bool scr_promise_identity_equal(ScrPromise *a, ScrPromise *b);
void *scr_promise_map_identity(void *promise);
/* A key every promise sharing `p`'s identity answers (each adapter box of
 * a typed promise), creating the shared cell when `p` has none. */
const void *scr_promise_identity_key(ScrPromise *p);
/* A reference on a key from scr_promise_identity_key, for a table that
 * keeps the key after the promises that share it are gone. */
void scr_promise_identity_hold(const void *key);
void scr_promise_identity_drop(const void *key);
ScrPromise *scr_promise_retain(ScrPromise *p);
void scr_promise_release(ScrPromise *p);
void *scr_promise_retain_v(void *p);
void scr_promise_release_v(void *p);

typedef struct ScrFiber ScrFiber;
/* Bytes of each async fiber's native stack above its mapping's guard page
 * (scr_async.c): the mapping is this size plus one PROT_NONE page, and the
 * stack starts one page above the mapping's base. Compiled code checks
 * scr_stack_guard before it reaches the stack's low end, which sits
 * scr_stack_guard_for's reserve above that start; the page catches a
 * recursion the check does not cover before it can reach the stack the pool
 * hands out next. Deep enough for ordinary recursion inside async bodies and
 * generators once that reserve is taken off; idle and shallow fibers only
 * touch the pages they use, so the mapping costs address space, not memory.
 * AddressSanitizer's larger frames get more. */
#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#define SCR_FIBER_STACK (8 * 1024 * 1024)
#endif
#endif
#ifndef SCR_FIBER_STACK
#define SCR_FIBER_STACK (512 * 1024)
#endif
/* Bytes of the stack for a module evaluation body that stays a fiber: a
 * program with node:test subtests, a debug build, Windows and library
 * builds cannot lower the body to a stackless coroutine. Its synchronous
 * prefix evaluates the whole synchronous import graph, whose depth Node
 * gives the process's main stack, so this fiber gets that budget instead of
 * an ordinary fiber's. WASI and 32-bit targets keep the smaller stack,
 * where address space is scarce (WASI evaluates module bodies as
 * coroutines on the caller's stack). */
#if defined(__wasi__) || (defined(__SIZEOF_POINTER__) && __SIZEOF_POINTER__ < 8)
#define SCR_MODULE_STACK (512 * 1024)
#else
#define SCR_MODULE_STACK (8 * 1024 * 1024)
#endif
/* The native stack the running fiber owns: its mapping's base and size.
 * False on a thread's own stack, inside a stackless body, and where a fiber
 * owns no mapping the runtime can name (Windows fibers). The wasm trap guard
 * uses it to protect the real lowest page. */
bool scr_fiber_native_stack(uintptr_t *low, size_t *size);
/* Called with a fiber stack's mapping base whenever that mapping is
 * unmapped (a spare-pool trim, the pool's clear, a free that does not
 * pool). The wasm trap guard records which mappings already carry a guard
 * page; a later mmap can hand back the same address for a fresh, writable
 * stack, so that record must forget the mapping when it goes away. NULL
 * until the wasm unit installs its handler. */
extern void (*scr_wasm_stack_unmapped)(uintptr_t low);
/* The WebAssembly unit's per-stack execution state (scr_wasm.c). The
 * SCR_WASM_FIBER_STATE build of this unit binds the running stack's record
 * whenever the current fiber changes: `slot` is the fiber's field for its
 * record, NULL for the thread's main stack. The record is created on the
 * fiber's first entry into Wasm and released with the fiber. */
void scr_wasm_fiber_enter(void **slot);
void scr_wasm_fiber_state_free(void *state);
/* Spawn + run eagerly to the first suspension; returns the promise, +1. */
ScrPromise *scr_async_spawn(void (*entry)(ScrFiber *, void *), void *argpack);
/* The same for a module evaluation body, with SCR_MODULE_STACK instead of an
 * ordinary fiber's stack (scr_async.c). */
ScrPromise *scr_async_spawn_module(void (*entry)(ScrFiber *, void *), void *argpack);
/* `await f(...)` of a fiber-backed async f: spawn and await in one call,
 * returning the awaited value (a rejection re-throws into the caller). */
void scr_async_spawn_await_void(void (*entry)(ScrFiber *, void *), void *argpack);
double scr_async_spawn_await_f64(void (*entry)(ScrFiber *, void *), void *argpack);
bool scr_async_spawn_await_bool(void (*entry)(ScrFiber *, void *), void *argpack);
ScrStr *scr_async_spawn_await_str(void (*entry)(ScrFiber *, void *), void *argpack);
void *scr_async_spawn_await_ref(void (*entry)(ScrFiber *, void *), void *argpack);
/* Runtime-authored C waiters cannot themselves become LLVM switched
 * coroutines on wasm32. Spawn after `dependency` settles so their first
 * (and only) await is extraction from an already-settled promise, while
 * retaining the ordinary promise-job hop on every target. +1. */
ScrPromise *scr_async_spawn_after(ScrPromise *dependency,
                                  void (*entry)(ScrFiber *, void *),
                                  void *argpack);
/* Fiberless async call (native targets): the compiler proves an async body
 * can never park its execution context and runs it directly on the
 * caller's stack between enter and leave. The frame saves what a fresh
 * fiber would isolate, the Error.stack frame chain, and leave restores it,
 * returning a fresh pending promise (+1) the caller settles from the body's
 * outcome. The body runs in the caller's AsyncLocalStorage context, as
 * Node runs an async body's synchronous prefix. The second word is unused;
 * emitted frames keep its size. */
typedef struct ScrAsyncInline {
  void *stack;
  void *reserved;
} ScrAsyncInline;
void scr_async_inline_enter(ScrAsyncInline *frame);
ScrPromise *scr_async_inline_leave(ScrAsyncInline *frame);
/* Leaves the frame without creating the call's promise: `await f()` of a
 * fiberless f consumes the result directly (the emitted await-call entry
 * still takes the await's microtask turn). */
void scr_async_inline_exit(ScrAsyncInline *frame);

/* wasm32-wasi lowers async functions and generators through LLVM switched
 * coroutines instead of the native stack-switching implementations. The
 * first two adapters are emitted into the program module; the remaining
 * helpers let scr_async.c register, queue, and finish those coroutine
 * frames through the same ScrFiber scheduler. These declarations are part
 * of the LLVM/runtime ABI even though native targets never call them. */
void scr_wasi_coro_resume(void *handle);
void scr_wasi_coro_destroy(void *handle);
void scr_wasi_coro_started(void *handle);
void scr_wasi_await_prepare(ScrFiber *self, ScrPromise *p);
void scr_wasi_await_hop_prepare(ScrFiber *self);
bool scr_wasi_module_await_prepare(ScrFiber *self, ScrPromise *p);
void scr_wasi_async_finish(ScrFiber *self);
void scr_wasi_gen_finish(ScrFiber *self);

/* Native stackless async functions: an async body the compiler lowered to
 * an LLVM switched coroutine because it suspends only at its own awaits.
 * It runs on whichever stack resumes it (the spawner's for the eager
 * prefix, the loop's afterwards) with a heap frame holding the values live
 * across its awaits, instead of a dedicated fiber stack. Each await first
 * prepares the continuation (true: the coroutine must suspend; false: it
 * continues in place, exactly where a fiber's hop would continue without
 * switching), then extracts the settled result after resuming without any
 * further hop or park (a rejection re-throws). */
ScrPromise *scr_async_spawn_stackless(void (*entry)(ScrFiber *, void *), void *argpack);
bool scr_coro_await_prepare(ScrFiber *self, ScrPromise *p);
bool scr_coro_hop_prepare(ScrFiber *self);
void scr_coro_async_finish(ScrFiber *self);
void scr_coro_await_void(ScrPromise *p);
double scr_coro_await_f64(ScrPromise *p);
bool scr_coro_await_bool(ScrPromise *p);
ScrStr *scr_coro_await_str(ScrPromise *p); /* +1 */
void *scr_coro_await_ref(ScrPromise *p);   /* +1 via the stored retain */
/* The same extraction without marking the promise handled: the compiler's
 * module-namespace mapper awaits the import promise it maps, and that
 * internal wait must not count as the program's reaction (a rejection
 * nobody awaits still reaches unhandledRejection). */
void scr_coro_await_void_unobserved(ScrPromise *p);
double scr_coro_await_f64_unobserved(ScrPromise *p);
bool scr_coro_await_bool_unobserved(ScrPromise *p);
ScrStr *scr_coro_await_str_unobserved(ScrPromise *p); /* +1 */
void *scr_coro_await_ref_unobserved(ScrPromise *p);   /* +1 via the stored retain */
/* A direct await of a stackless body: its promise stays inside the fiber
 * record the spawn returns, and the awaiter takes the result from it. */
ScrFiber *scr_async_spawn_direct(void (*entry)(ScrFiber *, void *), void *argpack);
bool scr_coro_direct_prepare(ScrFiber *self, ScrFiber *callee);
void scr_coro_direct_void(ScrFiber *f);
double scr_coro_direct_f64(ScrFiber *f);
bool scr_coro_direct_bool(ScrFiber *f);
ScrStr *scr_coro_direct_str(ScrFiber *f); /* +1 */
void *scr_coro_direct_ref(ScrFiber *f);   /* +1 */

double scr_await_f64(ScrPromise *p); /* rejected promises re-throw */
bool scr_await_bool(ScrPromise *p);
ScrStr *scr_await_str(ScrPromise *p); /* +1 */
void *scr_await_ref(ScrPromise *p);   /* +1 via the stored retain */
void scr_await_void(ScrPromise *p);
/* Internal ESM dependency wait: parks while pending but, unlike a
 * JavaScript await expression, does not hop when already settled. */
void scr_module_await(ScrPromise *p);
/* The same wait in a stackless coroutine body, which has no stack to park:
 * a pending dependency records the continuation and suspends the coroutine
 * (true), and a settled one continues in place (false). */
bool scr_coro_module_await_prepare(ScrFiber *self, ScrPromise *p);
/* After the coroutine resumes (or the dependency had already completed):
 * observe the settled dependency and re-throw its rejection, no hop. */
void scr_module_await_settled(ScrPromise *p);
/* The worker-shutdown unwind of a stackless body's await: true when the
 * context is stopping, after detaching the body from the promise's waiter
 * list (the shutdown resumed it without settling the dependency). The body
 * then takes the termination sentinel from its pending check. */
bool scr_coro_await_abort(ScrPromise *p);
/* After the root-aware event loop returns, inspect the executable's async
 * module-root promise without another microtask hop: 0 = fulfilled,
 * 1 = rejected, 13 = still pending with no ref'd work capable of settling
 * it (Node's unsettled top-level-await exit status). A rejected root is
 * marked observed here but re-thrown separately; earlier-checkpoint
 * rejections were already decided by the loop and same-checkpoint
 * competitors are suppressed by the executable-module verdict. */
int scr_promise_finish_top_level(ScrPromise *p);
void scr_promise_rethrow_top_level(ScrPromise *p);
/* The checked-dynamic tree-crossing await (SCR_DYN_PROMISE's boundary contract): the
 * payload as a dyn value (+1; void fulfillments answer the undefined
 * value), or NULL with the rejection re-thrown into the awaiter. */
ScrDyn *scr_await_dyn(ScrPromise *p);
ScrDyn *scr_await_dyn_value_settled(ScrDyn *value);
/* The native coroutine form's extraction: the body has already suspended
 * until the value's promise settled, or taken the non-promise hop. */
ScrDyn *scr_coro_await_dyn_value(ScrDyn *value);
void scr_promise_resolve_dyn(ScrPromise *destination, ScrDyn *value);
/* A dynamic Promise.race entry: a promise (+1), or NULL with the named
 * thenable refusal pending. */
ScrPromise *scr_promise_race_dyn_entry(ScrDyn *value);
/* `new Promise(executor)` of a checked-dynamic value whose resolve function
 * adopts a promise it is given (scr_async_dyn.c). */
ScrClosure *scr_make_resolve_dyn(ScrPromise *p, ScrClosure *reject);
void scr_promise_run_executor_dyn(ScrPromise *p, ScrClosure *exec, ScrClosure *resolve,
                                  ScrClosure *reject);
/* The same for a typed promise: its resolve closure given a promise where
 * the static type of the value has a promise arm, and the reject closure
 * that ends with it (scr_async_dyn.c). */
void scr_resolve_join(ScrClosure *resolve, ScrClosure *reject);
void scr_resolve_adopt(ScrClosure *resolve, ScrPromise *source);
/* `await v` over a checked-dynamic VALUE: dyn promises adopt, everything
 * else takes JS's one-hop non-thenable await and answers itself (+1). */
ScrDyn *scr_await_dyn_value(ScrDyn *v);
/* .then/.catch/.finally over a dyn promise (scr_dyn_invoke's promise arm
 * and the compiled dyn-receiver path): one native reaction per
 * registration (scr_promise_react) — its job runs the checked-dynamic tree
 * handler once src settles (non-callable handlers pass the settlement
 * through; a returned dyn promise is adopted), and settles a fresh result
 * promise, answered BOXED (+1). */
ScrDyn *scr_dyn_promise_then(ScrPromise *src, ScrDyn *onf, ScrDyn *onr, ScrDyn *onfin);
/* When set, that reaction's job calls it in place of its steps. The test
 * unit sets it to scr_dyn_then_spawn (scr_test.c), which runs the steps on
 * a fiber of their own: a handler may then wait on the current fiber from
 * synchronous code, as a node:test subtest started inside it does. Only
 * that unit references scr_dyn_then_spawn, so a program without tests
 * links neither it nor the fiber machinery. */
extern SCR_TL void (*scr_dyn_reaction_spawn)(void *ctx, ScrPromise *src);
#ifndef __wasi__
void scr_dyn_then_spawn(void *ctx, ScrPromise *src);
#endif
/* A native reaction to a promise's settlement, as PerformPromiseThen with
 * native steps: react(ctx, settled) runs as a reaction job once the promise
 * settles (from the next microtask checkpoint when it already has), in
 * subscription order among the promise's other reactions, and borrows the
 * settled promise. drop(ctx), when non-NULL, runs after react, or when the
 * promise goes away unsettled. The collector does not trace the context:
 * the reaction's references count as outside references while it waits. */
typedef struct ScrPromiseReaction {
  void (*react)(void *ctx, ScrPromise *settled);
  void (*drop)(void *ctx);
  bool traced;
} ScrPromiseReaction;
/* Subscribes a native reaction to `p` (the descriptor outlives it) and
 * marks `p` handled, as a `then` does. */
void scr_promise_react(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx);
void scr_promise_react_dyn(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx,
                           ScrDyn *traced);
/* The same without the mark: `p` counts as handled once the reaction's own
 * steps observe it (scr_promise_settled_now), as it did when a fiber that
 * awaited it resumed. A rejection already reported as unhandled therefore
 * raises 'rejectionHandled' in the reaction's turn, never inside the call
 * that registers it. */
void scr_promise_react_unmarked(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx);
/* Queues the reaction's job now, whatever the state of `p`: react(ctx, p)
 * runs in the next microtask turn, and `p` stays alive until then. It is
 * the turn of the job that resolves a promise with another one
 * (NewPromiseResolveThenableJob): its steps subscribe to `p`
 * (scr_promise_react_unmarked), which may still be pending. The loop needs
 * nothing for it beyond the reaction job it already runs. */
void scr_promise_react_next(ScrPromise *p, const ScrPromiseReaction *reaction, void *ctx);
#ifdef SCR_RC_AUDIT
/* The dynamic promise unit's pending reactions (scr_async.c). */
extern SCR_TL long scr_dyn_reactions_pending;
#endif
/* ── AsyncLocalStorage (node:async_hooks — scr_async.c) ───────────────
 * Stores are process-lived f64 handles; the CONTEXT is an immutable
 * refcounted snapshot of (store → dyn value) entries riding the fiber
 * machinery: one active-slot pointer (the exc-cell pattern) swapped at
 * every fiber switch, inherited by spawned fibers (Node's init-time
 * capture). enter answers the PREVIOUS snapshot (owned) for restore —
 * strict nesting is the callers' contract (run/runStores wrap calls). */
/* The snapshot layout (full declaration — the ScrExcCell stance: the
 * fiber machinery in scr_async.c owns the active slot and the RC pair;
 * the gated API TU (scr_async_dyn.c) builds and reads snapshots). */
typedef struct {
  double id;
  ScrDyn *value; /* owned */
} ScrAlsEntry;
typedef struct ScrAlsCtx {
  size_t rc;
  size_t len;
  ScrAlsEntry entries[]; /* flexible */
} ScrAlsCtx;
/* Runtime-internal (the fiber machinery's always-linked core). */
extern SCR_TL ScrAlsCtx **scr_als_active;
#ifdef SCR_ISOLATED_TLS
ScrAlsCtx **scr_als_slot(void);
#define SCR_ALS_SLOT() scr_als_slot()
#else
#define SCR_ALS_SLOT() scr_als_active
#endif
ScrAlsCtx *scr_als_ctx_retain(ScrAlsCtx *c);
void scr_als_ctx_release(ScrAlsCtx *c);
/* Live snapshots on this thread (the runtime tests assert a store <-> resource
 * loop returns to its baseline). */
long scr_als_live_contexts(void);
#ifdef SCR_RC_AUDIT
/* Runtime-test hook: called once while a snapshot's entries are being released
 * (after the first one), so a test can force a collection pass at the exact
 * point a snapshot is half-disposed. */
extern void (*scr_als_ctx_release_probe)(void);
#endif
/* After an enterWith: on the main stack, queues the tick that ends it. */
void scr_als_entered_with(void);
ScrAlsCtx *scr_als_ctx_alloc(size_t len);
ScrDyn *scr_als_peek(double id); /* borrowed; NULL when unset */
double scr_als_new(void);
ScrDyn *scr_als_get(double id); /* +1; the undefined value when unset */
ScrAlsCtx *scr_als_enter(double id, ScrDyn *value); /* borrows value; prev out (owned) */
ScrAlsCtx *scr_als_enter_absent(double id);         /* exit()'s cleared arm */
void scr_als_restore(ScrAlsCtx *prev);              /* moves prev back in */
/* A runtime dispatch (an I/O event the loop delivers, a deferred emit)
 * runs its listeners in the AsyncLocalStorage context of the object or
 * request Node would run them in: enter installs `ctx` (borrowed, NULL
 * for no store) and answers the previous context, which leave puts back.
 * A store a listener enters (enterWith) ends with the dispatch. */
ScrAlsCtx *scr_als_dispatch_enter(ScrAlsCtx *ctx);
void scr_als_dispatch_leave(ScrAlsCtx *prev);
/* The active context, +1 (NULL outside a store): what a handle keeps. */
ScrAlsCtx *scr_als_capture(void);
void scr_als_enter_with(double id, ScrDyn *value);  /* no restore point (enterWith) */
void scr_als_disable(double id);
/* run/exit: enter (or clear), call the dyn function with the forwarded
 * argument vector, restore (the finally). Result +1 or NULL pending. */
ScrDyn *scr_als_run(double id, ScrDyn *value, ScrDyn *fn, ScrDyn *args);
ScrDyn *scr_als_exit_run(double id, ScrDyn *fn, ScrDyn *args);
/* new AsyncLocalStorage(options) (options borrowed; NaN with the exception
 * pending for a non-object) and the name it carries (+1). */
double scr_als_new_options(const ScrDyn *options);
ScrDyn *scr_als_name(double id);
/* ── node:trace_events (trace_events.Tracing — scr_async_dyn.c) ───────
 * A compiled binary carries no trace-event agent, which is what Node's
 * tracing objects drive; without the agent (Node run without
 * --trace-event-* flags) what a program observes is the object's own
 * bookkeeping: its categories string and its enabled flag, plus the
 * process-wide enabled-categories list. The objects are native handles
 * (typeof "object", no own keys, `Tracing { enabled: false, categories:
 * 'v8,node' }`), so member reads and calls ride the checked-dynamic tree.
 * scr_te_create applies createTracing's checks (options object, the
 * categories array, its string members, at least one category) and answers
 * the handle (+1) or NULL with the exception pending;
 * scr_te_get_enabled_categories answers the sorted, de-duplicated list
 * (+1) or the undefined value when no tracing object is enabled. */
ScrDyn *scr_te_create(ScrDyn *options);
ScrDyn *scr_te_get_enabled_categories(void);

/* AsyncLocalStorage.bind over a dyn function and the dyn completion
 * callbacks (fn borrowed; +1), and AsyncLocalStorage.snapshot() (+1). */
ScrDyn *scr_als_bind_dyn(ScrDyn *fn, bool always);
ScrDyn *scr_als_snapshot(void);
/* asyncLocalStorage.withScope(store): the store installed now (Node's
 * enterWith), with the value getStore() answered before it kept for the
 * scope's dispose. The result is a native RunScope handle whose dispose()
 * and [Symbol.dispose] install that previous value again (a second dispose
 * is a no-op). */
ScrDyn *scr_als_with_scope(double id, ScrDyn *store);

/* ── AsyncResource (node:async_hooks — scr_async_dyn.c) ───────────────
 * Resources are process-lived 1-based f64 handles (the Channel story).
 * A resource keeps the AsyncLocalStorage snapshot active at construction,
 * the async id it was given, and the id that triggered it.
 * runInAsyncScope installs that context and id for the call's synchronous
 * extent; bind/bindStatic answer functions doing the same with their own
 * arguments. Ids come from one counter whose root is the program's
 * top-level execution (id 1, trigger 0); a resource built inside another
 * one's scope answers that resource's id as its trigger. scr_ar_new validates
 * Node's `type` string and the triggerAsyncId/requireManualDestroy
 * options (NaN with the exception pending); runInScope/bind/bindStatic
 * MAY THROW (their calls and Node's argument checks). */
ScrDyn *scr_ar_new(ScrDyn *type, ScrDyn *options);
ScrDyn *scr_ar_run_in_scope(ScrDyn *handle, ScrDyn *fn, ScrDyn *this_arg, ScrDyn *args);
ScrDyn *scr_ar_bind(ScrDyn *handle, ScrDyn *fn, ScrDyn *this_arg);
/* AsyncResource.bind(fn[, type[, thisArg]]): `type` falsy takes fn's name,
 * and a name that is still falsy takes 'bound-anonymous-fn' (Node's). */
ScrDyn *scr_ar_bind_static(ScrDyn *fn, ScrDyn *type, ScrDyn *this_arg);
ScrDyn *scr_ar_emit_destroy(ScrDyn *handle); /* answers the handle */
/* The number of AsyncResource payloads alive: a dropped handle's payload is
 * freed, so this returns to its old value (the runtime test pins it). */
size_t scr_ar_live_resources(void);
double scr_ar_async_id(ScrDyn *handle);
double scr_ar_trigger_id(ScrDyn *handle);
/* The execution context's ids: executionAsyncId()/triggerAsyncId(). */
double scr_ar_execution_id(void);
double scr_ar_execution_trigger(void);
/* executionAsyncResource(): the AsyncResource whose runInAsyncScope or
 * bound call is executing (+1), and a shared plain object elsewhere (+1). */
ScrDyn *scr_ar_execution_resource(void);
ScrDyn *scr_eaer_new(ScrDyn *options, ScrStr *default_name);

/* ── node:async_hooks execution ids and hooks ─────────────────────────
 * The always-linked core keeps one execution-id pair and ONE NULL hook
 * table; nothing allocates or counts ids while the table is NULL, so a
 * program that never uses async_hooks pays a single predictable test at
 * each instrumented site (the timer, immediate, tick and promise paths).
 * The gated dyn-async unit installs the table at startup when the IR uses
 * async_hooks' libCalls, which is also what turns id allocation on. The
 * rest of the bookkeeping (the id counter, the execution pair's enter and
 * leave, the per-resource capture) is private to scr_async.c.
 *
 * Ids start at 1 for the program's top-level execution (trigger id 0);
 * each tracked resource takes the next id and remembers the execution it
 * was created in as its trigger. Types are the Node resource names the
 * runtime models ("Timeout", "Immediate", "TickObject", "PROMISE"). The
 * ids are scriptc's own sequence: Node's counter also numbers its module
 * loading internals, so only a resource's relations (equality with the id
 * seen inside its own callback, ids greater than the root) are observable
 * across implementations. */
typedef struct ScrAsyncHookOps {
  /* A tracked resource was created: `id`, its type, the execution id that
   * created it, and the resource object the hooks receive (a fresh dyn
   * object for the runtime's own kinds). */
  void (*init)(double id, const char *type, size_t type_len, double trigger, ScrDyn *resource);
  void (*before)(double id); /* about to run this resource's callback */
  void (*after)(double id);  /* the callback returned or threw */
  /* The resource's lifetime ended. A promise reports it at a later runtime
   * checkpoint, never inside the release or collector pass that ended it. */
  void (*destroy)(double id);
  void (*promise_resolve)(double id); /* a tracked promise settled */
  ScrDyn *(*box_promise)(ScrPromise *p);
} ScrAsyncHookOps;
extern SCR_TL const ScrAsyncHookOps *scr_async_hook_ops; /* NULL: not tracking */
double scr_async_execution_id(void);
double scr_async_execution_trigger(void);
/* The execution-id pair's enter/leave around a resource's callback, and the
 * counter every resource id comes from. AsyncResource shares the counter and
 * the pair with the core's tracked kinds, so its scopes answer Node's
 * executionAsyncId()/triggerAsyncId() and its ids interleave as Node's do. */
typedef struct {
  double id;
  double trigger;
  ScrDyn *resource;
  ScrPromise *promise;
} ScrAsyncExecState;
/* The resource of the execution that is running (borrowed; NULL when none):
 * a tracked timer, immediate or tick answers its own object (scr_async.c),
 * and a promise's reactions and await continuations answer that promise. */
ScrDyn *scr_async_execution_resource(void);
ScrPromise *scr_async_execution_promise(void);
ScrAsyncExecState scr_async_exec_enter(double id, double trigger);
void scr_async_exec_leave(ScrAsyncExecState prev);
double scr_async_next_id(void);

/* createHook and the table's installation (scr_async_dyn.c). createHook
 * validates its five callbacks with Node's ERR_ASYNC_CALLBACK and answers
 * the hook as a checked-dynamic handle (+1, or NULL with the exception
 * pending); enable/disable register or unregister the enabled hook and
 * answer the hook value itself, as Node's methods answer `this`; the
 * install entry is emitted before the entry of a program whose IR uses
 * async_hooks. An enabled hook keeps a registry reference; a disabled one
 * the program drops is freed with its callbacks, and the exit walk releases
 * the callbacks of hooks the program still holds. */
void scr_async_hooks_install(void);
ScrDyn *scr_ah_create(ScrDyn *options);
ScrDyn *scr_ah_parts(ScrDyn *init, ScrDyn *before, ScrDyn *after, ScrDyn *destroy,
                     ScrDyn *promise_resolve);
ScrDyn *scr_ah_enable(ScrDyn *handle);
ScrDyn *scr_ah_disable(ScrDyn *handle);
/* Live hooks (the runtime's white-box tests): a created hook the program
 * drops leaves it, whether or not it was enabled. */
size_t scr_ah_live_hooks(void);
/* asyncWrapProviders: Node 24's published provider-name → id table as a
 * null-prototype checked-dynamic object (+1). */
ScrDyn *scr_ah_providers(void);

/* process.on/once('unhandledRejection', fn): dyn listeners dispatched
 * per never-observed rejection at the end of its nextTick/microtask
 * checkpoint — (reason, promise), suppressing the default report and the
 * exit-1. `once` auto-removes after one delivery; off removes by closure
 * identity (the warning registry's story). Throws Node's
 * ERR_INVALID_ARG_TYPE on a non-function. */
void scr_process_on_unhandled_rejection(ScrDyn *fn, bool once);
void scr_process_off_unhandled_rejection(ScrDyn *fn);
/* process.on/once/off('rejectionHandled', fn): the sibling registry. A
 * promise handled after its unhandledRejection delivery fires once, with
 * the promise as Node's payload. */
void scr_process_on_rejection_handled(ScrDyn *fn, bool once);
void scr_process_off_rejection_handled(ScrDyn *fn);
/* process.setUncaughtExceptionCaptureCallback/…hasUncaughtExceptionCapture-
 * Callback: the capture callback replaces the 'uncaughtException'
 * listeners for every uncaught exception (monitors still run first), and
 * has… reports whether one is set. The setter validates like Node
 * (ERR_INVALID_ARG_TYPE for a non-function, …ALREADY_SET when one is
 * active, null clears). */
bool scr_process_has_uncaught_capture(void);
void scr_process_set_uncaught_capture(ScrDyn *fn);
/* process.on/once/off('multipleResolves', fn): the third rejection-event
 * registry (scr_async_dyn.c). A resolution or rejection that arrives at a
 * promise which already resolved is reported as ('resolve' | 'reject',
 * promise, value) — delivered on a nextTick queued at that settle, exactly
 * Node's resolveErrorResolve/resolveErrorReject — and the first delivery
 * that reaches a listener emits DEP0160 once per process. Throws Node's
 * ERR_INVALID_ARG_TYPE for a non-function listener. */
void scr_process_on_multiple_resolves(ScrDyn *fn, bool once);
void scr_process_off_multiple_resolves(ScrDyn *fn);
void scr_process_on_worker_message(ScrDyn *fn, bool once);
void scr_process_off_worker_message(ScrDyn *fn);
int scr_process_worker_message_deliver(ScrDyn *value, double source);
/* The settle-time hook the registration above installs (NULL while no
 * listener is registered): `type` 0 = resolve / 1 = reject names the settle
 * that lost, `value` is what it passed, +1 and owned by the hook.
 * Runtime-internal. */
extern SCR_TL void (*scr_multiple_resolves_fn)(ScrPromise *p, int type, ScrDyn *value);
/* Reports the value an exception cell carries as a losing settle (the
 * executor-throw-after-settle path). Runtime-internal. */
void scr_promise_multiple_resolves_note(ScrPromise *p, int type, const ScrExcCell *cell);
/* The checkpoint delivery hook the registration above installs
 * (scr_async_dyn.c → scr_report_unhandled_rejections; NULL = default
 * report). Runtime-internal. */
extern SCR_TL bool (*scr_urj_deliver_fn)(ScrPromise *p);
/* The late-handled hook (scr_async_dyn.c installs it when a
 * 'rejectionHandled' listener registers): scr_async.c calls it when a
 * promise the report already delivered as unhandled gains a handler.
 * Runtime-internal. */
extern SCR_TL void (*scr_rjh_notify_fn)(ScrPromise *p);
/* The attach-time handled mark (a dyn then/catch carrying a rejection
 * handler, or the module loader taking ownership of an evaluation
 * promise): marks pending and rejected sources observed at Node's attach
 * moment, firing the late-handled hook when the report already delivered
 * it. Runtime-internal. */
void scr_promise_mark_handled(ScrPromise *p);
/* A rejected promise's reason as a dyn value (identity-preserving for
 * dyn payloads and %Error instances). +1. */
ScrDyn *scr_promise_reason_dyn(const ScrPromise *p);
/* Reads a boxed promise for the inspect renderer: whether it is pending,
 * whether it is rejected, and a settled promise's outcome as a dyn value
 * (+1: the rejection reason, the fulfillment value otherwise). The box
 * itself comes from scr_async_dyn.c, which installs this with the box hooks
 * — the only way an inspector meets a SCR_DYN_PROMISE — so a program
 * without that unit keeps the pointer NULL. The hook lives in scr_lib.c
 * (always linked, including the library flavors that omit scr_async.c), so
 * the inspect unit never references the async unit directly.
 * Runtime-internal. */
extern SCR_TL void (*scr_promise_inspect_dyn_fn)(const ScrPromise *p, bool *pending,
                                                 bool *rejected, ScrDyn **value);
/* process warnings (scr_lib.c — always linked so any unit can emit a
 * deprecation): dyn listeners plus Node's default stderr report
 * ("(node:pid) [CODE] Name: message" and a detail second line).
 * scr_process_emit_warning takes the ARGUMENT VECTOR as one dyn array,
 * applies Node's full grammar/TypeErrors at the call and emits on the
 * next tick, as Node does; scr_emit_warning is the C-side entry and
 * reports synchronously. */
void scr_process_on_warning(ScrDyn *fn);
void scr_process_off_warning(ScrDyn *fn);
void scr_process_emit_warning(ScrDyn *args);
/* process.emit(event, ...args): dispatch to the listeners of the process
 * events this unit registers as checked-dynamic callbacks — the exception
 * families and 'worker' — answering whether any listener existed (Node's
 * EventEmitter return). A name none of them matches answers false. */
bool scr_process_emit_named(ScrDyn *event, ScrDyn *args);
/* process.on/once/off('worker', fn) and the emit scr_worker_events.c queues
 * for each created Worker: the listener receives that Worker handle. */
void scr_process_on_worker(ScrDyn *fn, bool once);
void scr_process_off_worker(ScrDyn *fn);
void scr_process_emit_worker(ScrDyn *worker);
/* process.listenerCount(event), process.listeners(event),
 * process.removeAllListeners(event?) and the no-argument form's sweep over
 * every event this unit registers (scr_async_dyn.c): the same registries the
 * on/off entry points above fill, read and cleared through the event name
 * as Node spells it ("uncaughtException", "unhandledRejection", "warning",
 * "multipleResolves", "rejectionHandled", "worker", and the emit-only
 * families). listeners answers a new array of the registered functions;
 * removeAllListeners without a name clears all of them, as Node's does. */
double scr_process_listener_count(ScrStr *name);
ScrDyn *scr_process_listeners(ScrStr *name);
void scr_process_remove_all_listeners(ScrStr *name);
void scr_process_remove_all_listener_events(void);
/* process.emit('error', ...): no 'error' listener can be registered, so
 * Node's EventEmitter contract throws — an Error payload throws itself, any
 * other payload throws ERR_UNHANDLED_ERROR. */
void scr_process_emit_error(ScrDyn *args);
void scr_emit_warning(const char *name, const char *code, ScrStr *message);
/* process.emitWarning = fn (borrowed; the runtime keeps its own
 * reference). Later process.emitWarning(...) calls apply the replacement
 * to their arguments, and runtime-built warnings (Node's own modules call
 * process.emitWarning) reach it as (message, type[, code]) instead of the
 * report and the 'warning' listeners. */
void scr_process_set_emit_warning(ScrDyn *fn);
/* node:punycode's first load (scr_async_dyn.c): later calls are module
 * cache hits. The first reports DEP0040 when `report` (false for a require
 * made from node_modules) — at once for a static ES import, which Node
 * links before any module evaluates, otherwise on the next tick. */
void scr_punycode_warn(bool immediate, bool report);
/* The require() form alone: the same first-load latch and report, queued on
 * the next tick (a program whose only work is synchronous keeps the loop
 * live for it). */
void scr_punycode_warn_deferred(bool report);
/* The deprecated Buffer() and new Buffer() called outside node_modules
 * (scr_async_dyn.c): DEP0005 on the next tick, once, within Node's
 * 10000-call check (scr_buffer_deprecation_count). */
void scr_buffer_deprecation(void);
/* assert.fail's deprecated multi-argument form reports DEP0094 once, at
 * the point Node's deprecate() wrapper reports it. */
void scr_assert_fail_deprecation(void);
/* scr_emit_warning once a 'warning' listener exists (scr_lib.c; set by the
 * listener registration): units that cannot link the dyn-async unit route
 * their warnings through it, and print the default report otherwise. */
extern SCR_TL void (*scr_warning_emit_hook)(const char *name, const char *code, ScrStr *message);
/* The EventEmitter leak warning with its `emitter`, `count` and `type` own
 * properties (scr_lib.c; set by the 'warning'-listener registration beside
 * scr_warning_emit_hook). A raising unit owns the values it passes: `type`
 * is the event name value, `emitter` an identity-bearing value of the
 * emitter, `message` the report's text; all are borrowed. Units that
 * cannot link the dyn-async unit test this hook first and fall back to
 * scr_warning_emit_hook, then to the default report. */
extern SCR_TL void (*scr_warning_leak_hook)(ScrDyn *type, double count, ScrDyn *emitter, ScrStr *message);
/* Node's traceWarningHelperShown: the "(Use `node --trace-warnings ...`"
 * hint follows only the first warning report of the process, whichever
 * unit prints it (scr_lib.c). */
extern SCR_TL bool scr_warning_trace_hint_shown;
/* True while a queued warning is delivered (scr_async.c's string tick;
 * scr_lib.c). Node queues a warning's 'warning' event before it runs, so a
 * process.emitWarning replacement installed after the queue does not see
 * that warning. */
extern SCR_TL bool scr_warning_queued_delivery;
/* process.noDeprecation (0), process.throwDeprecation (1),
 * process.traceDeprecation (2) and process.traceProcessWarnings (3): the
 * stored value (+1; undefined until assigned), the assignment (borrowed),
 * and the truthiness the warning paths test. */
ScrDyn *scr_process_deprecation_flag(double which);
void scr_process_set_deprecation_flag(double which, ScrDyn *value);
bool scr_process_deprecation_flag_on(int which);
/* Node's emitWarning tail on the next tick (util.deprecate): a
 * DeprecationWarning is dropped under noDeprecation and thrown from its
 * own tick under throwDeprecation; otherwise the report and the 'warning'
 * listeners run. scr_warning_new builds the string form's warning value
 * (borrows; +1). */
void scr_warning_emit_deferred(ScrDyn *warning);
void scr_process_execve(const ScrDyn *file, const ScrDyn *args, const ScrDyn *env);
/* The same tail for the deprecations Node emits through
 * getDeprecationWarningEmitter, whose fourth argument (the deprecation
 * constructor) is undefined (DEP0203). */
void scr_warning_emit_deferred_undefined_ctor(ScrDyn *warning);
ScrDyn *scr_warning_new(ScrStr *message, const char *type, const ScrStr *code);
/* The same report for a unit linked without scr_async_dyn.c: queues
 * process.emitWarning(message, { type }) on the next tick; `message` moves
 * in. The 'warning' listeners run when the process-warning unit is linked,
 * otherwise the default report prints it. */
void scr_warning_emit_string_next_tick(const char *type, ScrStr *message);
/* Non-NULL while a process.emitWarning replacement is installed: given a
 * runtime warning's type and message (+1), it calls the program's function
 * synchronously and answers true (the message is consumed), or answers false
 * to leave the default next-tick emission. */
extern bool (*scr_warning_emit_sync_hook)(const char *type, ScrStr *message);
/* The promise-or-absent await's unit arm: one microtask hop, like JS's
 * await of any non-thenable (and like awaiting a settled promise). */
void scr_await_hop(void);

void scr_promise_fulfill_f64(ScrPromise *p, double v);
void scr_promise_fulfill_bool(ScrPromise *p, bool v);
void scr_promise_fulfill_str(ScrPromise *p, ScrStr *v); /* moves in */
/* trace: non-NULL iff the payload type carries a cycle header (a promise
 * fulfilled with a cycle-capable value is itself a cycle member candidate:
 * its trace visits the payload). */
void scr_promise_fulfill_ref(ScrPromise *p, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
/* Fulfills p with src's fulfillment value (src fulfilled; its payload is
 * retained), so a promise of the same inner type settles without a
 * conversion. */
void scr_promise_fulfill_like(ScrPromise *p, const ScrPromise *src);
void scr_promise_fulfill_void(ScrPromise *p);

void scr_promise_reject_pending(ScrPromise *p);

/* Mint an ALREADY-SETTLED promise from a just-run synchronous operation:
 * a pending exception in the active cell moves in as the REJECTION (the
 * cell resets — callers' pending checks see it clean) and the payload is
 * dropped; otherwise the payload fulfills. The fs/promises bridge. */
ScrPromise *scr_promise_settled_str(ScrStr *v); /* moves v in */
ScrPromise *scr_promise_settled_void(void);
ScrPromise *scr_promise_settled_ref(void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);

/* ── Promise.race (compiler-emitted combinator plumbing) ──────────────
 * race_join: subscribe the result to an entry with a reaction job that
 * runs one microtask turn after the entry settles (or after the join, for
 * an entry already settled) — fulfillments run `adapt` (an emitted
 * per-type adapter building the result's inner type from the entry's
 * payload; scr_promise_adapt_copy is the same-type one), rejections copy
 * raw; the entry counts as HANDLED from the join. race_add is the same
 * callback run inside the entry's own settlement (or now, if settled),
 * for destinations that view the entry at another inner type. The
 * payload accessors return retained/by-value fulfillment payloads for
 * the emitted adapters (losing entries keep their settlements). */
void scr_promise_race_join(ScrPromise *race, ScrPromise *in,
                            void (*adapt)(ScrPromise *dst, ScrPromise *src));
void scr_promise_race_add(ScrPromise *race, ScrPromise *in,
                           void (*adapt)(ScrPromise *dst, ScrPromise *src));

/* ── Promise.all (compiler-emitted combinator plumbing) ───────────────
 * BORROWS the Promise<T>[] entries array and the pre-capacity (empty,
 * cap >= ps->len) values array — NULL values/store for Promise<void>
 * entries, whose result fulfills void — retains what it keeps, and
 * returns the result promise +1. Node-exact: each entry settles the
 * result through a reaction job one microtask turn after it settles,
 * values land at their INPUT index regardless of settlement order, the
 * first rejection's job wins (every entry counts as handled), and the
 * empty array fulfills immediately. The store helpers are the
 * per-element-kind payload writers the compiler picks from. */
ScrPromise *scr_promise_all(ScrArr *ps, ScrArr *values,
                             void (*store)(ScrArr *a, double i, ScrPromise *src));

/* ── Promise.allSettled / Promise.any ─────────────────────────────────
 * The same countdown and per-entry reaction jobs as Promise.all, with
 * the mode deciding what an entry's job does. allSettled stores EVERY
 * settlement through `store` (the emitted or dyn settled-record builder)
 * and fulfills with the array once every entry has settled. any settles
 * the result from the first fulfillment (same inner type — a copy),
 * stores each rejection reason into `errors` at its input index, and
 * once every entry has rejected calls `fail(result, errors)`, which
 * rejects the result (the AggregateError). The empty array fulfills /
 * fails immediately. Both BORROW their arrays and return +1.
 *
 * The builder underneath (ScrCombine) takes entries one at a time, so a
 * caller that runs other work between entries — the dyn path's
 * thenable jobs — keeps Node's queue order: settled entries batch into
 * one job until scr_promise_combine_flush closes the batch. */
typedef void (*ScrAllStore)(ScrArr *a, double i, ScrPromise *src);
typedef void (*ScrAnyFail)(ScrPromise *result, ScrArr *errors);
enum { SCR_COMBINE_ALL = 0, SCR_COMBINE_ALL_SETTLED = 1, SCR_COMBINE_ANY = 2 };
typedef struct ScrCombine {
  struct ScrAllState *st;
  ScrPromise *result;
  size_t next;          /* input index of the next entry */
  size_t batched;       /* settled entries counted in the open batch */
  ScrPromise *decided;  /* the open batch's first deciding entry (+1) */
  bool open;            /* the open batch holds at least one entry */
} ScrCombine;
void scr_promise_combine_begin(ScrCombine *c, int mode, size_t n, ScrArr *values,
                               ScrAllStore store, ScrAnyFail fail);
void scr_promise_combine_add(ScrCombine *c, ScrPromise *in); /* borrowed */
void scr_promise_combine_flush(ScrCombine *c);
ScrPromise *scr_promise_combine_end(ScrCombine *c); /* +1 */
ScrPromise *scr_promise_all_settled(ScrArr *ps, ScrArr *values, ScrAllStore store);
ScrPromise *scr_promise_any(ScrArr *ps, ScrArr *errors, ScrAllStore store, ScrAnyFail fail);
/* The typed Promise.any entry (scr_async_dyn.c): reasons collect as dyn
 * values and exhaustion rejects with an AggregateError. */
ScrPromise *scr_promise_any_typed(ScrArr *ps);
void scr_promise_all_store_f64(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_bool(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_str(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_ref(ScrArr *a, double i, ScrPromise *src);
/* Stores the fulfilled entry promise itself (+1), for Promise.all's tuple form. */
void scr_promise_all_store_promise(ScrArr *a, double i, ScrPromise *src);
void scr_promise_adapt_copy(ScrPromise *dst, ScrPromise *src);
double scr_promise_payload_f64(ScrPromise *p);
bool scr_promise_payload_bool(ScrPromise *p);
ScrStr *scr_promise_payload_str(ScrPromise *p); /* +1 */
void *scr_promise_payload_ref(ScrPromise *p);   /* +1 via the stored retain */
/* Thin payload views for the gated dyn-async TU (scr_async_dyn.c). */
int scr_promise_payload_kind(const ScrPromise *p);   /* ScrExcKind */
bool scr_promise_is_rejected(const ScrPromise *p);
bool scr_promise_is_pending(const ScrPromise *p);
bool scr_promise_payload_is_dyn(const ScrPromise *p);

double scr_promise_payload_num(const ScrPromise *p);
bool scr_promise_payload_flag(const ScrPromise *p);
bool scr_promise_await_settled(ScrPromise *p); /* park/hop; false = rethrown */
/* An already-settled promise's outcome without awaiting (no job hop, no
 * parking): false while p is pending; otherwise true, with the rejection
 * rethrown when p rejected. payload_truthy is the fulfillment value's
 * JavaScript truthiness. */
bool scr_promise_settled_now(ScrPromise *p);
bool scr_promise_payload_truthy(const ScrPromise *p);
void scr_promise_payload_release(const ScrPromise *p, void *v);

void scr_set_timeout(ScrClosure *cb, double ms); /* cb ownership moves in */
/* A native callback delivered on a later loop turn: FIFO, one per
 * checkpoint (the fs error-first callbacks). cb moves in and is called as
 * a zero-argument closure. */
void scr_loop_defer(ScrClosure *cb);
void scr_loop_set_napi(bool (*pending)(void), bool (*dispatch)(void),
                       int (*pollfd)(void), void (*stop)(void));
/* setInterval/clearInterval: the handle is the number the fallback
 * declarations promise (ids start at 1, so `if (handle)` narrows like
 * Node's Timeout truthiness). A live interval keeps the loop alive;
 * clearInterval removes it eagerly (clearing from inside its own callback
 * works). An unknown handle is a no-op, like Node. */
double scr_set_interval(ScrClosure *cb, double ms); /* cb ownership moves in */
/* `new Promise(setImmediate)`: a fresh promise an armed immediate
 * fulfills with the undefined dyn value (+1). */
ScrPromise *scr_immediate_promise(void);
void scr_clear_interval(double handle);

double scr_set_timeout_handle(ScrClosure *cb, double ms); /* cb ownership moves in */
/* A setTimeout/setInterval delay as given (after ToNumber): emits the
 * warning Node's Timeout constructor emits when it sets the delay to 1
 * (TimeoutOverflowWarning; TimeoutNegativeWarning and TimeoutNaNWarning
 * once per process) on the next tick, and returns the delay unchanged.
 * `kind` is 0 for the global setTimeout, 1 for the global setInterval,
 * which emit nothing while mock.timers mocks them, and 2 for a node:timers
 * import, which mock.timers leaves alone; bit 4 marks a delay read from an
 * array element, whose NaN may be the undefined of a read past the end,
 * which warns nothing. */
double scr_timer_user_delay(double after, double kind);
/* The handle of the timer or immediate whose callback is running: the id
 * setTimeout's handle form, setInterval or setImmediate returned, or 0
 * outside one and for a setTimeout called as a statement, which has no
 * handle. */
double scr_timer_running_handle(void);
/* A timer callback that runs with `this` bound to its handle, as Node
 * calls a timer callback with the Timeout or Immediate (scr_async_dyn.c):
 * the ambient receiver a plain JavaScript function reads at entry, and
 * that test/common's mustCall forwards. cb borrowed; +1. */
ScrClosure *scr_timer_this_callback(ScrClosure *cb);
/* The mocked global timer functions (scr_test.c): bit 0 setTimeout, bit 1
 * setInterval. */
extern SCR_TL int scr_timer_mocked_apis;
/* Queues `cb` (moved) on the MockTimers that mocks AbortSignal.timeout
 * (scr_test.c), NULL while it is not mocked. AbortSignal.timeout then
 * aborts its signal from that queue instead of arming a loop timer. */
extern SCR_TL void (*scr_mt_abort_timeout_arm)(ScrClosure *cb, double ms);
/* scheduler.wait's mock.timers state (scr_test.c): 0 real, 1 mocked, 2 the
 * real one restored after a reset, which throws ERR_INVALID_THIS in Node.
 * scr_tp_scheduler_wait_signal reads it. */
extern SCR_TL int scr_mt_wait_state;
void scr_timers_teardown(void);
/* Timeout.unref()/ref()/hasRef(): loop-liveness bookkeeping over the timer
 * handle (setTimeout/setInterval's id). unref drops the timer from the
 * liveness count — it still fires if the loop runs on, but never keeps the
 * process alive by itself (Node's semantics); ref restores it; hasRef
 * answers the current state. Absent/NaN handles are tolerated no-ops. */
void scr_timer_unref(double handle);
void scr_timer_ref(double handle);
bool scr_timer_has_ref(double handle);
/* Timeout.refresh(): re-arm to now + the original delay. Works on armed
 * heap entries and from inside the firing timer's own callback (the loop
 * re-arms after the callback returns); a one-shot that already fired on
 * an earlier turn is gone and no-ops (documented divergence). */
void scr_timer_refresh(double handle);
/* setImmediate/clearImmediate — Node's check phase: FIFO once per loop
 * turn after due timers, immediates queued mid-phase wait for the next
 * turn. The handle is an f64 id from the timer sequence, so its number
 * names no timeout (clearTimeout of an Immediate is a no-op, like Node);
 * the Immediate ref trio mirrors the
 * Timeout one (unref'd pending immediates don't keep the loop alive and
 * never fire once nothing reffed remains). scr_timers_teardown sweeps
 * the immediate queue too. */
double scr_set_immediate(ScrClosure *cb); /* cb ownership moves in */
/* queueMicrotask: the callback enters the SAME FIFO promise continuations
 * ride (one microtask order, like V8's queue); a throw is an UNCAUGHT
 * exception, never a rejection. cb ownership moves in. The _dyn form
 * (checked-dynamic arguments) throws Node's ERR_INVALID_ARG_TYPE
 * synchronously on a non-function; borrowed. */
void scr_queue_microtask(ScrClosure *cb);
void scr_queue_microtask_dyn(const ScrDyn *cb);
void scr_queue_microtask_dyn_als(const ScrDyn *cb);
/* Node's timer callback gate, raised where the callback is not statically
 * a function: a non-function throws ERR_INVALID_ARG_TYPE synchronously,
 * with the "Received ..." rendering, before anything schedules and before
 * the delay converts. Borrowed. */
void scr_timers_check_callback(const ScrDyn *cb);
/* setImmediate AS A dyn VALUE (the traceCallback shape): a minted dyn
 * callable that schedules args[0](args[1..]) on the immediate queue and
 * answers undefined; a non-function first argument throws Node's
 * ERR_INVALID_ARG_TYPE. Result +1. */
struct ScrDyn *scr_set_immediate_dyn_value(void);
void scr_clear_immediate(double handle);
void scr_immediate_unref(double handle);
void scr_immediate_ref(double handle);
bool scr_immediate_has_ref(double handle);
/* process.nextTick: enqueue a zero-param callback on the user tick
 * queue — drained BEFORE promise jobs at every loop checkpoint, to
 * joint exhaustion with them (Node's tick-then-microtask order).
 * Pending ticks keep the loop alive; ticks left queued at termination
 * ('exit' listeners, the uncaught paths) never run and release in
 * scr_timers_teardown — and in scr_nticks_teardown, which the
 * exit-listener runner calls for ticks enqueued AFTER the loop's own
 * teardown (they must never run yet must not leak). cb ownership moves
 * in. */
void scr_next_tick(ScrClosure *cb);
/* The scheduling entry points of programs that enter AsyncLocalStorage
 * stores: each callback runs with the stores active when it was scheduled
 * (scr_async.c). */
void scr_set_timeout_als(ScrClosure *cb, double ms);
double scr_set_interval_als(ScrClosure *cb, double ms);
double scr_set_timeout_handle_als(ScrClosure *cb, double ms);
double scr_set_immediate_als(ScrClosure *cb);
void scr_next_tick_als(ScrClosure *cb);
void scr_queue_microtask_als(ScrClosure *cb);
/* A typed callback bound to the active context (scr_async.c): `thunk` is
 * the compiler's per-signature entry, which brackets the call with
 * scr_als_bound_target/enter/leave. cb moves in; the result is +1. */
ScrClosure *scr_als_bind_closure(ScrClosure *cb, void *thunk, bool always);
ScrClosure *scr_als_bound_target(ScrClosure *self);
ScrAlsCtx *scr_als_bound_enter(ScrClosure *self);
void scr_als_bound_leave(ScrAlsCtx *prev, ScrClosure *target);
/* A successful process.stdout/stderr.write completion on that same queue.
 * The callback and its program-shaped Error | null adapter both MOVE into
 * the entry; the adapter is invoked with NULL (Node's success argument). */
void scr_process_write_callback(ScrClosure *cb, ScrFsRenameFn fn);
/* A raw C-hook entry on the SAME queue: the stream unit enqueues one
 * marker per deferred stream emission, so stream ticks and user
 * nextTicks run in true FIFO order (in Node they are the same queue).
 * Teardown drops markers without running them. */
void scr_next_tick_raw(void (*fn)(void));

void scr_set_check_raw(void (*fn)(void));

/* The same marker with an owner: `cancel` releases what the marker holds when
 * teardown drops it before it runs (NULL: nothing). A unit whose marker
 * drains a queue of its own passes the drain as `cancel`, so the queue is
 * freed whether the marker runs or the loop takes it away. */
void scr_next_tick_raw_owned(void (*fn)(void), void (*cancel)(void));
/* The owner of raw-tick state that the markers themselves hold (a queue the
 * marker drains) releases it here: teardown drops queued markers without
 * running them, so their owner's state would leak otherwise. Called on the
 * thread whose tick queue is torn down, after the queue is cleared. The
 * registration is thread-local, one owner per script thread, so a thread's
 * teardown only ever releases that thread's own queues. */
extern SCR_TL void (*scr_raw_tick_teardown_hook)(void);
/* A nextTick/microtask checkpoint from inside a station that batches
 * several event callbacks (child reaping): Node drains the queue after
 * every macrotask, so what one callback queued must run before the
 * station's next callback (an IPC 'disconnect' handler's tick before the
 * child's 'exit'). false: a tick threw (uncaught, pending). */
bool scr_loop_drain_checkpoint(void);
void scr_nticks_teardown(void);

/* process.listeners/listenerCount/removeAllListeners over the IPC channel's
 * 'message'/'disconnect' registries (scr_child.c). The introspection entry
 * points live in the dyn-async unit, which a program may link without
 * child_process; the child unit publishes these hooks when it creates the
 * process channel, and NULL means the program has no channel, so there are no
 * IPC listeners. */
typedef struct {
  double (*listener_count)(ScrStr *name);
  ScrDyn *(*listeners)(ScrStr *name);
  void (*remove_all)(ScrStr *name);
  void (*remove_everything)(void);
} ScrProcessIpcListenerHooks;
extern ScrProcessIpcListenerHooks *scr_process_ipc_listener_hooks;

#endif /* SCR_ASYNC_H */
