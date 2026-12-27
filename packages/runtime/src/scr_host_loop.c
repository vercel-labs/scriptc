/* Host-driven tasks in library mode: the pump's lifecycle/ownership state
 * machine over the runtime scheduler (scr_async.c). Linked ONLY into
 * host-loop library flavors (-DSCR_LIB -DSCR_HOST_LOOP), so every default
 * library and executable stays byte-identical.
 *
 * The generated profile-named symbols are thin wrappers over these entries;
 * this unit owns the state word, the owner-thread token, the entry-depth
 * counter, and (in P3) the host-operation table. The scheduler phase bodies
 * live in scr_async.c behind scr_loop_host_* because they read its statics.
 *
 * A script fault (an uncaught throw in a tick/microtask/timer callback, an
 * unhandled rejection, OOM, a runtime trap) routes through the library panic
 * sink (scr_library_check_exc -> scr_trap), which poisons the instance
 * before delivery. A conforming sink may longjmp to a host frame, so every
 * later entry consults scr_library_poisoned_check() before its own state
 * word. Host misuse returns a negative SCRIPTC_LOOP_E_* code without
 * poisoning or allocating. */
#include "scr_runtime.h"

#include <math.h>
#include <stdlib.h>
#if !defined(_WIN32) && !defined(__wasi__)
#include <fcntl.h>
#include <unistd.h>
#endif

#if defined(_WIN32)
#include <windows.h>
#elif !defined(__wasi__)
#include <pthread.h>
#endif

#include "scr_host_loop.h"

#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)

typedef enum {
  SCR_HL_UNINITIALIZED = 0,
  SCR_HL_IDLE = 1,
  SCR_HL_STEPPING = 2,
  SCR_HL_SHUTDOWN = 3,
  SCR_HL_POISONED = 4, /* terminal; recorded only for diagnostics */
} ScrHostLoopState;

static SCR_TL _Atomic uint32_t scr_host_loop_state = SCR_HL_UNINITIALIZED;
static SCR_TL _Atomic uint64_t scr_host_loop_owner = 0;
static SCR_TL uint32_t scr_host_loop_entry_depth = 0;

/* The scheduler entries (scr_async.c, same flavor). */
extern bool scr_loop_host_has_runnable(void);
extern bool scr_loop_host_next_deadline(double *out_ms);
extern void scr_loop_host_turn(void);
extern void scr_loop_host_startup_checkpoint(void);
extern void scr_loop_host_export_checkpoint(void);
extern void scr_loop_host_runtime_shutdown(void);
extern int scr_loop_host_pollfd(void);
extern void *scr_loop_host_wait_handle(void);
bool scr_host_loop_ops_ready(void);
bool scr_host_loop_ops_pending(void);
void scr_host_loop_ops_drain(void);
int scr_host_loop_ops_pollfd(void);
void *scr_host_loop_ops_wait_handle(void);
void scr_host_loop_ops_shutdown_owner(void);

static uint64_t scr_host_loop_thread_token(void) {
#if defined(_WIN32)
  return (uint64_t)GetCurrentThreadId();
#elif defined(__wasi__)
  return 1;
#else
  return (uint64_t)(uintptr_t)pthread_self();
#endif
}

static uint32_t scr_host_loop_load_state(void) {
  return atomic_load_explicit(&scr_host_loop_state, memory_order_acquire);
}

static void scr_host_loop_store_state(ScrHostLoopState state) {
  atomic_store_explicit(&scr_host_loop_state, (uint32_t)state, memory_order_release);
}

/* The shared lifecycle/owner/reentrancy/poison check. 0 = usable. */
static int32_t scr_host_loop_lifecycle(void) {
  if (scr_library_poisoned_check()) return SCRIPTC_LOOP_E_POISONED;
  uint32_t state = scr_host_loop_load_state();
  if (state == SCR_HL_UNINITIALIZED) return SCRIPTC_LOOP_E_NOT_INITIALIZED;
  if (state == SCR_HL_SHUTDOWN) return SCRIPTC_LOOP_E_SHUTDOWN;
  if (state == SCR_HL_POISONED) return SCRIPTC_LOOP_E_POISONED;
  if (state == SCR_HL_STEPPING || scr_host_loop_entry_depth != 0 ||
      scr_library_host_state.cb_depth != 0)
    return SCRIPTC_LOOP_E_REENTRANT;
  uint64_t owner = atomic_load_explicit(&scr_host_loop_owner, memory_order_acquire);
  if (owner != scr_host_loop_thread_token()) return SCRIPTC_LOOP_E_WRONG_THREAD;
  return 0;
}

static void scr_host_loop_init_misuse(int32_t status) {
  scr_trap_fmt("scriptc: host-loop init misuse (status %d)\n", (int)status);
}

/* Pump entry: the host calls this once per session on the thread that will
 * own the instance. It records that thread as the sole caller for every
 * later entry, tears down any previous session (including a shutdown), runs
 * the module's reset/init body, and answers SCRIPTC_LOOP_WORK when the pump
 * already has runnable work (timers, ticks, or microtasks) or
 * SCRIPTC_LOOP_IDLE when the host may sleep until its next deadline/wakeup.
 * Negative SCRIPTC_LOOP_E_* answers are misuse and leave the instance
 * untouched. */
int32_t scr_host_loop_init(void (*init)(void), const char *symbol) {
  if (scr_library_poisoned_check()) return SCRIPTC_LOOP_E_POISONED;
  uint32_t state = scr_host_loop_load_state();
  if (state == SCR_HL_STEPPING || scr_host_loop_entry_depth != 0 ||
      scr_library_host_state.cb_depth != 0)
    return SCRIPTC_LOOP_E_REENTRANT;
  uint64_t me = scr_host_loop_thread_token();
  uint64_t owner = atomic_load_explicit(&scr_host_loop_owner, memory_order_acquire);
  if (state != SCR_HL_UNINITIALIZED && owner != 0 && owner != me)
    return SCRIPTC_LOOP_E_WRONG_THREAD;
  /* Re-init (IDLE) or reopen (SHUTDOWN): tear the previous session down
   * first — suspended fibers unwind through the compiler-owned terminate
   * path without running JS catch/finally, timers and queues drop, and the
   * scheduler arrays are released. The module body below resets the
   * program's own globals and the library state. */
  if (state == SCR_HL_IDLE || state == SCR_HL_SHUTDOWN) scr_loop_host_runtime_shutdown();
  scr_host_loop_store_state(SCR_HL_STEPPING);
  atomic_store_explicit(&scr_host_loop_owner, me, memory_order_release);
  init(); /* module reset + evaluation; a trap poisons via the sink */
  /* Startup-checkpoint traps belong to the pump entry, not the module body
   * (scr_library_entry recorded the abi init symbol above). */
  scr_library_set_entry_symbol(symbol);
  scr_loop_host_startup_checkpoint();
  scr_host_loop_store_state(SCR_HL_IDLE);
  return scr_loop_host_has_runnable() ? SCRIPTC_LOOP_WORK : SCRIPTC_LOOP_IDLE;
}

void scr_host_loop_init_abi(void (*init)(void), const char *symbol) {
  int32_t status = scr_host_loop_init(init, symbol);
  if (status < 0) scr_host_loop_init_misuse(status);
}

/* Pump turn: the owner thread calls this whenever it is awake. A zero budget
 * runs at most one complete turn (timers due now, ticks, microtasks, then
 * immediates); a negative budget drains until nothing is runnable without
 * waiting; a positive budget keeps completing turns until the deadline. The
 * call never sleeps or polls descriptors itself. It answers WORK when more
 * is runnable, IDLE when the host may sleep until next_deadline/poll_fds,
 * and a negative SCRIPTC_LOOP_E_* code for misuse or a foreign caller. */
int32_t scr_host_loop_step(const char *symbol, double budget_ms) {
  if (isnan(budget_ms) || isinf(budget_ms)) return SCRIPTC_LOOP_E_INVALID;
  int32_t status = scr_host_loop_lifecycle();
  if (status != 0) return status;
  scr_library_set_entry_symbol(symbol);
  scr_host_loop_store_state(SCR_HL_STEPPING);
  if (budget_ms == 0.0) {
    /* At most one complete turn. */
    scr_loop_host_turn();
  } else if (budget_ms < 0.0) {
    /* Drain until nothing is runnable without waiting. */
    do {
      scr_loop_host_turn();
    } while (scr_loop_host_has_runnable());
  } else {
    double start = scr_now_ms();
    do {
      scr_loop_host_turn();
    } while (scr_loop_host_has_runnable() && (scr_now_ms() - start) < budget_ms);
  }
  scr_host_loop_store_state(SCR_HL_IDLE);
  return scr_loop_host_has_runnable() ? SCRIPTC_LOOP_WORK : SCRIPTC_LOOP_IDLE;
}

/* Sleep hint for a host that has just seen IDLE from step: answers WORK
 * with out_ms=0 when something is already runnable, otherwise IDLE with
 * the earliest timer deadline in milliseconds (>= 0), or -1 when no timer
 * exists and the host should block on poll_fds/wait_handles until woken. */
int32_t scr_host_loop_next_deadline(const char *symbol, double *out_ms) {
  if (out_ms == NULL) return SCRIPTC_LOOP_E_INVALID;
  int32_t status = scr_host_loop_lifecycle();
  if (status != 0) return status;
  scr_library_set_entry_symbol(symbol);
  if (scr_loop_host_has_runnable()) {
    *out_ms = 0.0;
    return SCRIPTC_LOOP_WORK;
  }
  double deadline;
  if (scr_loop_host_next_deadline(&deadline)) {
    *out_ms = deadline; /* >= 0 */
  } else {
    *out_ms = -1.0; /* no timer deadline: wait for host events */
  }
  return SCRIPTC_LOOP_IDLE;
}

int32_t scr_host_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count) {
  if (out_count == NULL) return SCRIPTC_LOOP_E_INVALID;
  if (cap > 0 && fds == NULL) return SCRIPTC_LOOP_E_INVALID;
  int32_t status = scr_host_loop_lifecycle();
  if (status != 0) return status;
  /* The worker pool's wake fd while jobs are in flight; the host's poll
   * wakes when a completion is published, then loop_step dispatches it. */
  size_t total = 0;
  int fd = scr_loop_host_pollfd();
  if (fd >= 0 && total < cap) fds[total] = (int32_t)fd;
  if (fd >= 0) total++;
  int opfd = scr_host_loop_ops_pollfd();
  if (opfd >= 0 && opfd != fd) {
    if (total < cap) fds[total] = (int32_t)opfd;
    total++;
  }
  *out_count = total;
  return SCRIPTC_LOOP_IDLE;
}

int32_t scr_host_loop_wait_handles(void **handles, size_t cap, size_t *out_count) {
  if (out_count == NULL) return SCRIPTC_LOOP_E_INVALID;
  if (cap > 0 && handles == NULL) return SCRIPTC_LOOP_E_INVALID;
  int32_t status = scr_host_loop_lifecycle();
  if (status != 0) return status;
  size_t total = 0;
  void *handle = scr_loop_host_wait_handle();
  if (handle != NULL && total < cap) handles[total] = handle;
  if (handle != NULL) total++;
  void *op_handle = scr_host_loop_ops_wait_handle();
  if (op_handle != NULL && op_handle != handle) {
    if (total < cap) handles[total] = op_handle;
    total++;
  }
  *out_count = total;
  return SCRIPTC_LOOP_IDLE;
}

/* Stops the current session from its owner thread. The state is published
 * SHUTDOWN before teardown so a concurrent cross-thread settlement is
 * dropped instead of enqueued; the pump then unwinds suspended fibers,
 * drops timers/queues, and clears the owner so a later loop_init opens a
 * fresh instance. Shutdown is idempotent and returns IDLE; uninitialized
 * loops, reentrant calls, and foreign threads get the usual negative
 * SCRIPTC_LOOP_E_* answers. */
int32_t scr_host_loop_shutdown(const char *symbol) {
  if (scr_library_poisoned_check()) return 0;
  uint32_t state = scr_host_loop_load_state();
  if (state == SCR_HL_SHUTDOWN) return 0; /* idempotent */
  if (state == SCR_HL_UNINITIALIZED) return SCRIPTC_LOOP_E_NOT_INITIALIZED;
  if (state == SCR_HL_STEPPING || scr_host_loop_entry_depth != 0 ||
      scr_library_host_state.cb_depth != 0)
    return SCRIPTC_LOOP_E_REENTRANT;
  if (atomic_load_explicit(&scr_host_loop_owner, memory_order_acquire) !=
      scr_host_loop_thread_token())
    return SCRIPTC_LOOP_E_WRONG_THREAD;
  /* Publish SHUTDOWN first: a concurrent cross-thread settlement (P3) sees
   * it and drops without enqueueing. */
  scr_library_set_entry_symbol(symbol);
  scr_host_loop_store_state(SCR_HL_SHUTDOWN);
  scr_loop_host_runtime_shutdown();
  atomic_store_explicit(&scr_host_loop_owner, 0, memory_order_release);
  return SCRIPTC_LOOP_IDLE;
}

void scr_host_loop_entry_begin(void) { scr_host_loop_entry_depth++; }

void scr_host_loop_entry_end(void) {
  if (scr_host_loop_entry_depth != 0) scr_host_loop_entry_depth--;
}

void scr_host_loop_export_checkpoint(void) {
  if (scr_library_poisoned_check()) return;
  uint32_t state = scr_host_loop_load_state();
  if (state == SCR_HL_UNINITIALIZED || state == SCR_HL_SHUTDOWN) return;
  /* The host's call stack is about to unwind: drain the checkpoint with the
   * pump marked busy so a reentrant pump call from a microtask refuses.
   * (entry_depth is expectedly nonzero here — this runs inside the export's
   * own bracket — so the lifecycle check does not apply.) */
  scr_host_loop_store_state(SCR_HL_STEPPING);
  scr_loop_host_export_checkpoint();
  scr_host_loop_store_state(SCR_HL_IDLE);
}


/* ── host operations (P3) ─────────────────────────────────────────────
 * A compiled hostOperation(slot, payload) starts a job with the embedder:
 * the runtime allocates a generation-tagged handle, calls the registered
 * dispatch function on the owner thread with the payload borrowed, and
 * returns a pending promise. The host may settle the handle from any
 * thread (or synchronously inside the dispatch call): the settlement is
 * copied into a completion queue and signalled through the owner's wake
 * pipe/event; the owner drains it at the next checkpoint and settles the
 * promise there. Settling builds ScrBytes/ScrError/DOMException on the
 * owner thread only — workers and foreign threads never touch RC state. */
#define SCR_HL_MAX_OPS 64
/* One tenant cannot occupy the whole process-wide settlement registry; the
 * remaining slots stay available to other thread instances. */
#define SCR_HL_MAX_OPS_PER_OWNER 16
enum { SCR_HL_OP_FREE = 0, SCR_HL_OP_PENDING = 1, SCR_HL_OP_SETTLING = 2 };

typedef struct {
  _Atomic uint32_t state;
  uint32_t generation;
  uint64_t handle;
  uintptr_t owner;
  ScrPromise *promise; /* owner thread only */
} ScrHlOp;

typedef struct ScrHlCompletion {
  struct ScrHlCompletion *next;
  uint64_t handle;
  uint8_t kind; /* 0 resolve, 1 reject, 2 cancel */
  uint8_t *data;
  size_t len;
} ScrHlCompletion;

typedef struct ScrHlOwner {
  struct ScrHlOwner *next;
  uintptr_t token;
#ifdef _WIN32
  HANDLE event; /* manual-reset, created lazily */
#else
  int fds[2];
#endif
} ScrHlOwner;

static _Atomic uint32_t scr_hl_next_generation = 1;
static ScrHlOp scr_hl_ops[SCR_HL_MAX_OPS];
static ScrHlCompletion *scr_hl_completions;
static ScrHlCompletion **scr_hl_completions_tail = &scr_hl_completions;
static ScrHlOwner *scr_hl_owners;
/* Dispatch registrations belong to the calling instance: thread-instanced
 * libraries get one table per thread, single-instance libraries one global
 * table. Only the settlement registry below is process-wide. */
static SCR_TL void (*scr_hl_op_fn[SCR_HL_MAX_OPS])(void);
static SCR_TL void *scr_hl_op_ctx[SCR_HL_MAX_OPS];

#if defined(__wasi__)
/* Single-threaded WASI: no pthread and no concurrent settler. */
static void scr_hl_lock_enter(void) {}
static void scr_hl_lock_leave(void) {}
#elif defined(_WIN32)
static SRWLOCK scr_hl_lock = SRWLOCK_INIT;
static void scr_hl_lock_enter(void) { AcquireSRWLockExclusive(&scr_hl_lock); }
static void scr_hl_lock_leave(void) { ReleaseSRWLockExclusive(&scr_hl_lock); }
#else
static pthread_mutex_t scr_hl_lock = PTHREAD_MUTEX_INITIALIZER;
static void scr_hl_lock_enter(void) { (void)pthread_mutex_lock(&scr_hl_lock); }
static void scr_hl_lock_leave(void) { (void)pthread_mutex_unlock(&scr_hl_lock); }
#endif

#ifdef SCR_RC_AUDIT
/* Runtime-test hook: make the next owner wake primitive setup fail on the
 * calling thread so tests can verify hostOperation rejects without dispatching
 * or inserting a wake-less owner entry. */
static SCR_TL _Atomic int scr_test_host_wake_fail = 0;

void scr_test_fail_next_host_wake_init(void) {
  atomic_store_explicit(&scr_test_host_wake_fail, 1, memory_order_release);
}
#endif

/* The caller holds the lock. */
static ScrHlOwner *scr_hl_owner_locked(uintptr_t token, bool create) {
  for (ScrHlOwner *o = scr_hl_owners; o != NULL; o = o->next)
    if (o->token == token) return o;
  if (!create) return NULL;
#ifdef SCR_RC_AUDIT
  if (atomic_exchange_explicit(&scr_test_host_wake_fail, 0, memory_order_acq_rel)) return NULL;
#endif
  ScrHlOwner *o = calloc(1, sizeof *o);
  if (o == NULL) return NULL;
  o->token = token;
#ifdef _WIN32
  o->event = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (o->event == NULL) {
    free(o);
    return NULL;
  }
#elif !defined(__wasi__)
  o->fds[0] = -1;
  o->fds[1] = -1;
  if (pipe(o->fds) != 0) {
    free(o);
    return NULL;
  }
  for (int i = 0; i < 2; i++) {
    (void)fcntl(o->fds[i], F_SETFD, FD_CLOEXEC);
    (void)fcntl(o->fds[i], F_SETFL, fcntl(o->fds[i], F_GETFL) | O_NONBLOCK);
  }
#endif
  o->next = scr_hl_owners;
  scr_hl_owners = o;
  return o;
}

/* The caller holds the lock. */
static void scr_hl_wake_post(ScrHlOwner *o) {
  if (o == NULL) return;
#ifdef _WIN32
  if (o->event != NULL) (void)SetEvent(o->event);
#elif !defined(__wasi__)
  if (o->fds[1] >= 0) {
    char byte = 1;
    (void)write(o->fds[1], &byte, 1);
  }
#endif
}

static void scr_hl_wake_drain(ScrHlOwner *o) {
  if (o == NULL) return;
#ifdef _WIN32
  if (o->event != NULL) (void)ResetEvent(o->event);
#elif !defined(__wasi__)
  if (o->fds[0] >= 0) {
    char buf[64];
    while (read(o->fds[0], buf, sizeof buf) == (ssize_t)sizeof buf) {
    }
  }
#endif
}

int32_t scr_host_loop_register_op(int32_t slot, void (*fn)(void), void *ctx) {
  if (slot < 0 || slot >= SCR_HL_MAX_OPS || fn == NULL) return -1;
  scr_hl_lock_enter();
  scr_hl_op_fn[slot] = fn;
  scr_hl_op_ctx[slot] = ctx;
  scr_hl_lock_leave();
  return 0;
}

/* Called from compiled code inside an export, a timer callback, or a
 * microtask: the pump may be STEPPING and entry_depth is intentionally
 * nonzero, so the pump-entry reentrancy check does not apply. Only a
 * dead/uninitialized/foreign instance refuses here. */
static void scr_host_operation_state_check(void) {
  if (scr_library_poisoned_check()) scr_trap("scriptc: hostOperation on a poisoned library\n");
  uint32_t state = scr_host_loop_load_state();
  if (state == SCR_HL_UNINITIALIZED || state == SCR_HL_SHUTDOWN || state == SCR_HL_POISONED)
    scr_trap("scriptc: hostOperation outside an initialized host loop\n");
  if (atomic_load_explicit(&scr_host_loop_owner, memory_order_acquire) !=
      scr_host_loop_thread_token())
    scr_trap("scriptc: hostOperation from a non-owner thread\n");
}

/* Allocates the handle and pending promise without dispatching. The Wasm
 * host starts the operation from its own import, so it calls this directly;
 * the native path follows it with the registered dispatch. The promise is
 * allocated before the registry lock: an OOM reaches the panic sink with no
 * lock held. Answers a rejected promise (+1) when the budget is full. */
ScrPromise *scr_host_operation_begin(int32_t slot, uint64_t *out_handle) {
  scr_host_operation_state_check();
  if (slot < 0 || slot >= SCR_HL_MAX_OPS) scr_trap("scriptc: host operation slot out of range\n");
  if (out_handle != NULL) *out_handle = 0;
  ScrPromise *candidate = scr_promise_new();
  uintptr_t me = scr_host_loop_thread_token();
  uint64_t handle = 0;
  ScrPromise *promise = NULL;
  bool wake_failed = false;
  scr_hl_lock_enter();
  int mine = 0;
  for (int i = 0; i < SCR_HL_MAX_OPS; i++)
    if (scr_hl_ops[i].owner == me &&
        atomic_load_explicit(&scr_hl_ops[i].state, memory_order_acquire) != SCR_HL_OP_FREE)
      mine++;
  if (mine < SCR_HL_MAX_OPS_PER_OWNER) {
    if (scr_hl_owner_locked(me, true) == NULL) {
      wake_failed = true;
    } else {
      for (int i = 0; i < SCR_HL_MAX_OPS; i++) {
        if (atomic_load_explicit(&scr_hl_ops[i].state, memory_order_acquire) != SCR_HL_OP_FREE)
          continue;
        ScrHlOp *op = &scr_hl_ops[i];
        uint32_t gen = atomic_fetch_add_explicit(&scr_hl_next_generation, 1, memory_order_acq_rel);
        if (gen == 0)
          gen = atomic_fetch_add_explicit(&scr_hl_next_generation, 1, memory_order_acq_rel);
        op->generation = gen;
        op->handle = ((uint64_t)gen << 32) | (uint64_t)i;
        op->owner = me;
        op->promise = candidate;
        atomic_store_explicit(&op->state, SCR_HL_OP_PENDING, memory_order_release);
        handle = op->handle;
        promise = op->promise;
        break;
      }
    }
  }
  scr_hl_lock_leave();
  if (promise == NULL) {
    scr_promise_release(candidate);
    static const char table_text[] = "host operation table exhausted";
    static const char wake_text[] = "host operation wake setup failed";
    const char *text = wake_failed ? wake_text : table_text;
    size_t len = wake_failed ? sizeof wake_text - 1 : sizeof table_text - 1;
    ScrPromise *failed = scr_promise_new();
    scr_throw_error_msg(SCR_ERR_ERROR, text, len);
    scr_promise_reject_pending(failed);
    return failed;
  }
  if (out_handle != NULL) *out_handle = handle;
  return scr_promise_retain(promise);
}

/* Starts one host operation from compiled code: slot is the profile's
 * declaration index, name the profile-declared operation name used for the
 * missing-dispatch diagnostic, and payload a borrowed Uint8Array (NULL for
 * none). The runtime allocates a generation-tagged handle and a pending
 * promise, calls the registered dispatch on the owner thread, and returns
 * the promise with its +1 reference. The host may settle synchronously from
 * inside the dispatch or later from any thread; settlement is copied into
 * the owner's completion queue and applied at the next checkpoint, so a
 * foreign thread never touches reference-counted runtime state. */
ScrPromise *scr_host_operation(int32_t slot, const char *name, ScrBytes *payload) {
  scr_host_operation_state_check();
  if (slot < 0 || slot >= SCR_HL_MAX_OPS) scr_trap("scriptc: host operation slot out of range\n");
  void (*fn)(void) = scr_hl_op_fn[slot];
  void *ctx = scr_hl_op_ctx[slot];
  if (fn == NULL) {
    scr_trap_fmt("scriptc: host operation '%s' has no registered dispatch\n",
                 name != NULL ? name : "<unnamed>");
  }
  uint64_t handle = 0;
  ScrPromise *promise = scr_host_operation_begin(slot, &handle);
  if (handle == 0) return promise; /* budget exhausted: catchable rejection */
  scr_library_callback_begin();
  ((void (*)(void *, uint64_t, const uint8_t *, size_t))fn)(
      ctx, handle, payload != NULL ? payload->data : NULL,
      payload != NULL ? (size_t)payload->len : 0);
  scr_library_callback_end();
  return promise;
}

const uint8_t *scr_host_loop_payload_data(ScrBytes *payload) {
  return payload != NULL ? payload->data : NULL;
}

size_t scr_host_loop_payload_len(ScrBytes *payload) {
  return payload != NULL ? (size_t)payload->len : 0;
}

/* Finds and claims a pending handle. The caller holds the lock and passes
 * the completion kind; returns the record or NULL for an unknown/stale/
 * settled handle. */
/* Full generation-tagged handle lookup under the lock: stale handles from a
 * previous owner or session never match. */
static ScrHlOp *scr_hl_op_locked(uint64_t handle) {
  uint32_t slot = (uint32_t)(handle & 0xffffffffu);
  uint32_t gen = (uint32_t)(handle >> 32);
  if (slot >= SCR_HL_MAX_OPS || handle == 0) return NULL;
  ScrHlOp *op = &scr_hl_ops[slot];
  if (op->generation != gen || op->handle != handle) return NULL;
  uint32_t state = atomic_load_explicit(&op->state, memory_order_acquire);
  if (state == SCR_HL_OP_FREE) return NULL;
  return op;
}

/* Finds and claims a pending handle. The caller holds the lock and passes
 * the completion kind; returns the record or NULL for an unknown/stale/
 * settled handle. */
static ScrHlOp *scr_hl_claim_locked(uint64_t handle) {
  ScrHlOp *op = scr_hl_op_locked(handle);
  if (op == NULL) return NULL;
  uint32_t expected = SCR_HL_OP_PENDING;
  if (!atomic_compare_exchange_strong_explicit(&op->state, &expected, SCR_HL_OP_SETTLING,
                                               memory_order_acq_rel, memory_order_acquire))
    return NULL;
  return op;
}

static int32_t scr_hl_complete(uint64_t handle, uint8_t kind, const uint8_t *data, size_t len) {
  if (kind != 2 && data == NULL && len > 0) return SCRIPTC_LOOP_E_INVALID;
  scr_hl_lock_enter();
  ScrHlOp *op = scr_hl_claim_locked(handle);
  if (op == NULL) {
    scr_hl_lock_leave();
    return SCRIPTC_LOOP_E_NOT_FOUND;
  }
  ScrHlCompletion *c = calloc(1, sizeof *c);
  if (c == NULL) {
    atomic_store_explicit(&op->state, SCR_HL_OP_PENDING, memory_order_release);
    scr_hl_lock_leave();
    return SCRIPTC_LOOP_E_NO_MEM;
  }
  c->handle = handle;
  c->kind = kind;
  if (data != NULL && len > 0) {
    c->data = malloc(len);
    if (c->data == NULL) {
      free(c);
      atomic_store_explicit(&op->state, SCR_HL_OP_PENDING, memory_order_release);
      scr_hl_lock_leave();
      return SCRIPTC_LOOP_E_NO_MEM;
    }
    memcpy(c->data, data, len);
    c->len = len;
  }
  *scr_hl_completions_tail = c;
  scr_hl_completions_tail = &c->next;
  scr_hl_wake_post(scr_hl_owner_locked(op->owner, false));
  scr_hl_lock_leave();
  return SCRIPTC_LOOP_IDLE;
}

int32_t scr_host_loop_op_resolve(uint64_t handle, const uint8_t *data, size_t len) {
  return scr_hl_complete(handle, 0, data, len);
}

int32_t scr_host_loop_op_reject(uint64_t handle, const uint8_t *message, size_t len) {
  return scr_hl_complete(handle, 1, message, len);
}

int32_t scr_host_loop_op_cancel(uint64_t handle) { return scr_hl_complete(handle, 2, NULL, 0); }

static void scr_hl_settle(ScrHlOp *op, ScrHlCompletion *c) {
  if (c->kind == 0) {
    ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)c->len);
    if (c->len > 0) memcpy(bytes->data, c->data, c->len);
    scr_promise_fulfill_ref(op->promise, bytes, scr_bytes_retain_v, scr_bytes_release_v, NULL);
  } else if (c->kind == 1) {
    if (c->len > 0) {
      scr_throw_error_msg(SCR_ERR_ERROR, (const char *)c->data, c->len);
    } else {
      scr_throw_error_msg(SCR_ERR_ERROR, "Host operation failed", 21);
    }
    scr_promise_reject_pending(op->promise);
  } else {
    scr_throw_domex("AbortError", "The operation was aborted");
    scr_promise_reject_pending(op->promise);
  }
}

void scr_host_loop_ops_drain(void) {
  if (scr_library_poisoned_check()) return;
  uintptr_t me = scr_host_loop_thread_token();
  /* Only this owner's completions are detached, under the lock; other
   * owners' entries stay visible to their concurrent shutdown/drain.
   * Settling their promises runs outside the lock, but the slot remains
   * SETTLING (never FREE) until the promise has been released and the
   * record reset, so no other instance can reuse it mid-cleanup. */
  typedef struct ScrHlDrain {
    struct ScrHlDrain *next;
    uint64_t handle;
    ScrPromise *promise;
    uint8_t kind;
    uint8_t *data;
    size_t len;
  } ScrHlDrain;
  ScrHlDrain *ready = NULL;
  ScrHlDrain **ready_tail = &ready;
  bool left_ours = false;
  scr_hl_lock_enter();
  ScrHlCompletion **link = &scr_hl_completions;
  while (*link != NULL) {
    ScrHlCompletion *c = *link;
    ScrHlOp *op = scr_hl_op_locked(c->handle);
    if (op == NULL) {
      /* A stale handle no owner can ever settle: free it instead of
       * requeueing forever. */
      *link = c->next;
      free(c->data);
      free(c);
      continue;
    }
    if (op->owner != me) {
      link = &c->next; /* another live owner's completion */
      continue;
    }
    ScrHlDrain *d = malloc(sizeof *d);
    if (d == NULL) {
      left_ours = true;
      link = &c->next;
      continue;
    }
    *link = c->next;
    d->next = NULL;
    d->handle = c->handle;
    d->promise = op->promise;
    op->promise = NULL; /* ownership moves to the drain record */
    d->kind = c->kind;
    d->data = c->data;
    d->len = c->len;
    /* Preserve completion order: Promise.race and await continuations
     * observe settlements in the order they finished. */
    *ready_tail = d;
    ready_tail = &d->next;
    free(c);
  }
  scr_hl_completions_tail = link;
  if (!left_ours) scr_hl_wake_drain(scr_hl_owner_locked(me, false));
  scr_hl_lock_leave();
  while (ready != NULL) {
    ScrHlDrain *d = ready;
    ready = d->next;
    ScrHlOp op;
    memset(&op, 0, sizeof op);
    op.promise = d->promise;
    ScrHlCompletion done;
    memset(&done, 0, sizeof done);
    done.kind = d->kind;
    done.data = d->data;
    done.len = d->len;
    scr_hl_settle(&op, &done);
    scr_promise_release(d->promise);
    free(d->data);
    /* Retire only after the promise is released; the record stayed
     * SETTLING, so no allocation could see a half-cleared slot. */
    scr_hl_lock_enter();
    ScrHlOp *slot = scr_hl_op_locked(d->handle);
    if (slot != NULL && slot->owner == me) {
      slot->generation++;
      slot->handle = 0;
      slot->owner = 0;
      atomic_store_explicit(&slot->state, SCR_HL_OP_FREE, memory_order_release);
    }
    scr_hl_lock_leave();
    free(d);
  }
}

bool scr_host_loop_ops_ready(void) {
  uintptr_t me = scr_host_loop_thread_token();
  bool ready = false;
  scr_hl_lock_enter();
  ScrHlCompletion **link = &scr_hl_completions;
  while (*link != NULL) {
    ScrHlCompletion *c = *link;
    ScrHlOp *op = scr_hl_op_locked(c->handle);
    if (op == NULL) {
      /* Never let a stale handle keep a pump awake forever. */
      *link = c->next;
      free(c->data);
      free(c);
      continue;
    }
    if (op->owner == me) ready = true;
    link = &c->next;
  }
  scr_hl_completions_tail = link;
  scr_hl_lock_leave();
  return ready;
}

bool scr_host_loop_ops_pending(void) {
  uintptr_t me = scr_host_loop_thread_token();
  bool pending = false;
  scr_hl_lock_enter();
  for (int i = 0; i < SCR_HL_MAX_OPS; i++) {
    if (scr_hl_ops[i].owner == me &&
        atomic_load_explicit(&scr_hl_ops[i].state, memory_order_acquire) != SCR_HL_OP_FREE) {
      pending = true;
      break;
    }
  }
  scr_hl_lock_leave();
  return pending;
}

int scr_host_loop_ops_pollfd(void) {
#if !defined(_WIN32) && !defined(__wasi__)
  scr_hl_lock_enter();
  ScrHlOwner *o = scr_hl_owner_locked(scr_host_loop_thread_token(), false);
  int fd = o != NULL ? o->fds[0] : -1;
  scr_hl_lock_leave();
  return fd;
#else
  return -1;
#endif
}

void *scr_host_loop_ops_wait_handle(void) {
#if defined(_WIN32) && !defined(__wasi__)
  scr_hl_lock_enter();
  ScrHlOwner *o = scr_hl_owner_locked(scr_host_loop_thread_token(), false);
  void *handle = o != NULL ? (void *)o->event : NULL;
  scr_hl_lock_leave();
  return handle;
#else
  return NULL;
#endif
}

void scr_host_loop_ops_shutdown_owner(void) {
  uintptr_t me = scr_host_loop_thread_token();
  ScrPromise *release[SCR_HL_MAX_OPS];
  size_t release_n = 0;
  scr_hl_lock_enter();
  /* Detach only this owner's completions; another instance's shutdown must
   * still see its own entries. Invalid (stale-generation) completions can
   * never be consumed, so free them here rather than leaving a pump to
   * spin on them. */
  ScrHlCompletion **link = &scr_hl_completions;
  while (*link != NULL) {
    ScrHlCompletion *c = *link;
    ScrHlOp *op = scr_hl_op_locked(c->handle);
    if (op == NULL || op->owner == me) {
      *link = c->next;
      free(c->data);
      free(c);
      continue;
    }
    link = &c->next;
  }
  scr_hl_completions_tail = link;
  /* Retire this owner's records with the lock held; the promises are
   * released after the unlock, on the owner thread that called shutdown. */
  for (int i = 0; i < SCR_HL_MAX_OPS; i++) {
    ScrHlOp *op = &scr_hl_ops[i];
    if (op->owner != me) continue;
    if (op->promise != NULL && release_n < SCR_HL_MAX_OPS)
      release[release_n++] = op->promise;
    op->promise = NULL;
    atomic_store_explicit(&op->state, SCR_HL_OP_FREE, memory_order_release);
    op->generation++;
    op->handle = 0;
    op->owner = 0;
  }
  ScrHlOwner **owner_link = &scr_hl_owners;
  while (*owner_link != NULL) {
    ScrHlOwner *o = *owner_link;
    if (o->token != me) {
      owner_link = &o->next;
      continue;
    }
    *owner_link = o->next;
#ifdef _WIN32
    if (o->event != NULL) CloseHandle(o->event);
#elif !defined(__wasi__)
    for (int i = 0; i < 2; i++) if (o->fds[i] >= 0) close(o->fds[i]);
#endif
    free(o);
  }
  scr_hl_lock_leave();
  for (size_t i = 0; i < release_n; i++) scr_promise_release(release[i]);
}

#endif /* SCR_LIB && SCR_HOST_LOOP */
