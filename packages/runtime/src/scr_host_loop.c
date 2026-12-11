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

#if defined(SCR_LIB) && defined(SCR_HOST_LOOP)

#include <math.h>
#include <stdlib.h>

#if defined(_WIN32)
#include <windows.h>
#elif !defined(__wasi__)
#include <pthread.h>
#endif

#include "scr_host_loop.h"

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
  if (fd >= 0) {
    if (cap > 0) fds[0] = (int32_t)fd;
    total = 1;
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
  if (handle != NULL) {
    if (cap > 0) handles[0] = handle;
    total = 1;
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

#endif /* SCR_LIB && SCR_HOST_LOOP */
