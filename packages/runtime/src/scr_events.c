/* Process events and stdin streaming — the OPTIONAL half of the event
 * loop: signal handlers (named process.on/once/off signal handlers), the
 * process 'exit' event, and the piped-stdin surface ('data'/'end'/'error'
 * listeners plus the for-await chunk source). This translation unit links
 * ONLY into binaries whose IR uses those surfaces (moduleUsesProcessEvents
 * — the scr_regex/scr_fetch/scr_zlib gating precedent), and the emitted
 * main calls scr_events_install() before %main, which points the loop's
 * nullable event hooks (scr_async.c) and scr_lib.c's process.exit /
 * stdin.destroy hooks here. Programs that never touch these surfaces pay
 * zero bytes and keep their exact historical link line. */
#define _XOPEN_SOURCE 700
#include "scr_runtime.h"
#include "scr_stdin_console_input_private.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#ifdef _WIN32
/* The Windows arm: CRT signal() stands in for sigaction (msvcrt routes
 * Ctrl-C/Ctrl-Break through its own SetConsoleCtrlHandler onto a separate
 * thread and RESETS the disposition to SIG_DFL before each delivery — the
 * handler re-arms itself), the readability probe is PeekNamedPipe /
 * WaitForSingleObject instead of poll(2), and there is NO self-pipe: the
 * loop's win32 idle sleep is the capped nanosleep in scr_async.c, so the
 * handler's flag alone suffices and the cap bounds delivery latency.
 * read(2) on fd 0 is mingw's CRT read — fd 0 is already _O_BINARY
 * (scr_console.c's install). */
#include <io.h>
#include <unistd.h> /* mingw-w64 ships one: read */
#include <windows.h>
#elif defined(__wasi__)
#include <poll.h>
#include <unistd.h>
#else
#include <poll.h>
#include <unistd.h>
#endif

static void scr_events_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

#ifdef __wasi__
/* The native child unit normally owns these generic Error-listener adapters.
 * WASI cannot spawn children and therefore does not link that unit, while
 * stdin's error event intentionally shares the same adapter ABI. */
void scr_child_err_thunk0(ScrClosure *cb, ScrStr *msg) {
  (void)msg;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_child_err_thunk_error(ScrClosure *cb, ScrStr *msg) {
  ScrError *error = scr_event_error_payload != NULL ? scr_error_retain(scr_event_error_payload)
                                                    : scr_error_new(0 /* Error */, msg);
  ((void (*)(ScrClosure *, ScrError *))cb->fn)(cb, error);
}
#endif

/* ── process signal events (process.on(name, listener)) ─────────
 * Classic self-pipe integration: a watched signal's sigaction handler
 * (installed WITHOUT SA_RESTART) sets a per-signal flag and writes one
 * byte into the wake pipe. The loop drains flags at every turn and the
 * idle sleeps either get EINTR'd by the handler (nanosleep, kevent) or
 * poll on the wake pipe directly, so a byte written before the sleep
 * entered still wakes it — no lost-wakeup race. Listeners run on the main
 * stack like timer callbacks (macrotasks). Node semantics matched:
 * watching a signal replaces its default disposition (Ctrl-C no longer
 * kills), removing the LAST listener restores it, `once` listeners are
 * removed BEFORE they run, and signal listeners do NOT keep the loop
 * alive — the exhaustion test ignores them, exactly Node. Multiple
 * deliveries between two loop turns coalesce into one dispatch (the
 * kernel coalesces pending non-RT signals the same way). */

/* Island code's event delivery, installed by scr_node_island.c when a
 * program links it. This unit cannot name scr_node_island_emit: every
 * program that uses process events links it, and only an island program
 * links that one. */
static void (*scr_island_emit)(uint32_t event, uint32_t listener, ScrStr *name, int arg);

void scr_events_set_island_emit(void (*fn)(uint32_t, uint32_t, ScrStr *, int)) {
  scr_island_emit = fn;
}

/* A `once` registration's wrapper state, shared by the registration and
 * every dispatch snapshot that copied it, so it outlives a removal in the
 * middle of a dispatch. `fired` is Node's once-wrapper flag: a snapshot
 * still calls an entry another listener removed before its turn, and an
 * entry a nested emit already fired makes the outer snapshot's call a
 * no-op. */
typedef struct {
  size_t refs;
  bool fired;
} ScrSigOnce;

typedef struct {
  ScrDyn *cb; /* owned; checked callable */
  ScrStr *name; /* aliases of one signum remain distinct event names */
  bool once;
  uint64_t id;
  /* Nonzero: a listener island code added (its cb is undefined); the
   * delivery calls it through the bridge at this position. */
  uint32_t island;
  ScrSigOnce *onceState; /* NULL unless `once` */
} ScrSigListener;

static void scr_sig_once_release(ScrSigOnce *state) {
  if (state != NULL && --state->refs == 0) free(state);
}

typedef struct ScrSigReg {
  int sig;
#if defined(_WIN32) || defined(__wasi__)
  void (*prev)(int); /* restored when the last listener leaves */
#else
  struct sigaction prev; /* restored when the last listener leaves */
#endif
  ScrSigListener *ls;
  size_t n, cap;
  struct ScrSigReg *next;
} ScrSigReg;

/* Every named classic POSIX signal fits; NSIG is hidden by strict
 * _XOPEN_SOURCE. Unknown SIG-prefixed names use the unwatched slot zero. */
#define SCR_SIG_MAX 32

static ScrSigReg *scr_sig_regs = NULL;
static uint64_t scr_sig_id = 0;
static size_t scr_sig_watched = 0; /* watched signal COUNT (regs) */
static volatile sig_atomic_t scr_sig_flag[SCR_SIG_MAX];
static volatile sig_atomic_t scr_sig_any = 0;
static int scr_wake_pipe[2] = {-1, -1};

static void scr_sig_handler(int sig) {
  if (sig <= 0 || sig >= SCR_SIG_MAX) return;
  int saved_errno = errno;
#ifdef _WIN32
  /* msvcrt reset the disposition to SIG_DFL before this call (SysV
   * semantics); re-arm so the next delivery reaches us too. Only ever
   * runs while a registration exists — dropping the last listener
   * restores the previous disposition below. */
  signal(sig, scr_sig_handler);
#endif
  scr_sig_flag[sig] = 1;
  scr_sig_any = 1;
  if (scr_wake_pipe[1] >= 0) {
    ssize_t ignored = write(scr_wake_pipe[1], "s", 1);
    (void)ignored; /* a full pipe still wakes the poller */
  }
  errno = saved_errno;
}

static void scr_sig_reg_drop(ScrSigReg *reg);

/* Half of the exit-time cleanup (registered by scr_events_install;
 * atexit LIFO puts it BEFORE the RC audit): releases signal listeners a
 * program legitimately leaves registered at exit — handlers installed for
 * the process's whole life (the long-lived CLI shape), like Node — so the audit
 * never mistakes them for leaks. */
static void scr_sig_cleanup(void) {
  while (scr_sig_regs) {
    ScrSigReg *reg = scr_sig_regs;
    for (size_t i = 0; i < reg->n; i++) {
      scr_dyn_release(reg->ls[i].cb);
      scr_str_release(reg->ls[i].name);
      scr_sig_once_release(reg->ls[i].onceState);
    }
    reg->n = 0;
    scr_sig_reg_drop(reg);
  }
}

static void scr_wake_pipe_init(void) {
#if defined(_WIN32) || defined(__wasi__)
  /* No self-pipe: the win32 loop never polls fds (scr_async.c's capped
   * nanosleep takes the idle sleep), so the handler's flag is the whole
   * wake path and the fds stay -1 — every pipe use below is guarded. */
  return;
#else
  if (scr_wake_pipe[0] >= 0) return;
  if (pipe(scr_wake_pipe) != 0) {
    scr_wake_pipe[0] = scr_wake_pipe[1] = -1;
    return; /* sleeps still wake via EINTR; only the tiny race widens */
  }
  for (int i = 0; i < 2; i++) {
    fcntl(scr_wake_pipe[i], F_SETFL, O_NONBLOCK);
    fcntl(scr_wake_pipe[i], F_SETFD, FD_CLOEXEC);
  }
#endif
}

static void scr_wake_pipe_drain(void) {
  if (scr_wake_pipe[0] < 0) return;
  char buf[64];
  while (read(scr_wake_pipe[0], buf, sizeof buf) > 0) {}
}

/* A computed process-event name is accepted here only for the signal
 * family. Other process-event families retain their explicit lowerings. */
static bool scr_signal_check(ScrStr *name, ScrDyn *cb) {
  if (cb->kind != SCR_DYN_FUNC) {
    const char *msg = "The \"listener\" argument must be of type function";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, strlen(msg), "ERR_INVALID_ARG_TYPE");
    return false;
  }
  if (name->len < 3 || memcmp(name->data, "SIG", 3) != 0) {
    const char *msg = "scriptc: computed process event names currently support the SIG signal family";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, strlen(msg));
    return false;
  }
  return true;
}

void scr_signal_on(ScrStr *name, ScrDyn *cb, bool once) {
  if (!scr_signal_check(name, cb)) return;
  if (!scr_context_is_main()) return;
#ifdef __wasi__
  (void)once;
  scr_trap("scriptc: internal error: OS signal surface reached on WASI\n");
#else
  int sig = scr_signal_from_name(name);
  if (sig < 0) sig = 0; /* e.g. SIGBREAK on POSIX: ordinary inert event */
  ScrSigReg *reg = scr_sig_regs;
  while (reg && reg->sig != sig) reg = reg->next;
  if (!reg) {
    reg = calloc(1, sizeof *reg);
    if (!reg) scr_events_oom();
    reg->sig = sig;
    if (sig > 0) {
      bool failed = sig >= SCR_SIG_MAX;
#ifdef _WIN32
      /* The Windows CRT rejects non-CRT signal numbers via its fatal
       * invalid-parameter handler. Keep these forms explicitly fenced. */
      if (sig != SIGINT && sig != SIGILL && sig != SIGABRT && sig != SIGFPE &&
          sig != SIGSEGV && sig != SIGTERM && sig != SIGBREAK) failed = true;
      if (!failed) {
        reg->prev = signal(sig, scr_sig_handler);
        failed = reg->prev == SIG_ERR;
      }
#else
      struct sigaction sa;
      memset(&sa, 0, sizeof sa);
      sa.sa_handler = scr_sig_handler;
      sigemptyset(&sa.sa_mask);
      if (!failed) failed = sigaction(sig, &sa, &reg->prev) != 0;
#endif
      if (failed) {
        free(reg);
        const char *msg = "uv_signal_start EINVAL";
        scr_throw_error_msg_code(SCR_ERR_ERROR, msg, strlen(msg), "EINVAL");
        return;
      }
      scr_sig_watched++;
      scr_wake_pipe_init();
    }
    reg->next = scr_sig_regs;
    scr_sig_regs = reg;
  }
  if (reg->n == reg->cap) {
    reg->cap = reg->cap ? reg->cap * 2 : 2;
    reg->ls = realloc(reg->ls, reg->cap * sizeof *reg->ls);
    if (!reg->ls) scr_events_oom();
  }
  ScrSigOnce *onceState = NULL;
  if (once) {
    onceState = calloc(1, sizeof *onceState);
    if (!onceState) scr_events_oom();
    onceState->refs = 1;
  }
  reg->ls[reg->n++] =
      (ScrSigListener){scr_dyn_retain(cb), scr_str_retain(name), once, ++scr_sig_id, 0, onceState};
#endif
}

/* process.prependListener(<signal>, cb): the same listener in FRONT of the
 * signal's existing registrations (Node's EventEmitter order). The append
 * path above registers it and the new entry then moves to the front, so the
 * two share one registration; a refused or inert registration (a throw, a
 * non-main context) left the list alone and nothing moves. */
void scr_signal_prepend(ScrStr *name, ScrDyn *cb) {
#ifdef __wasi__
  scr_signal_on(name, cb, false); /* traps, exactly as the append form does */
#else
  int sig = scr_signal_from_name(name);
  if (sig < 0) sig = 0;
  ScrSigReg *reg = scr_sig_regs;
  while (reg && reg->sig != sig) reg = reg->next;
  size_t before = reg ? reg->n : 0;
  scr_signal_on(name, cb, false);
  if (!reg) {
    reg = scr_sig_regs;
    while (reg && reg->sig != sig) reg = reg->next;
  }
  if (!reg || reg->n != before + 1) return;
  ScrSigListener entry = reg->ls[reg->n - 1];
  memmove(reg->ls + 1, reg->ls, (reg->n - 1) * sizeof *reg->ls);
  reg->ls[0] = entry;
#endif
}

static void scr_sig_reg_drop(ScrSigReg *reg) {
  if (reg->sig > 0) {
#ifdef _WIN32
    signal(reg->sig, reg->prev);
#elif !defined(__wasi__)
    sigaction(reg->sig, &reg->prev, NULL);
#endif
    scr_sig_watched--;
    scr_sig_flag[reg->sig] = 0;
  }
  ScrSigReg **link = &scr_sig_regs;
  while (*link != reg) link = &(*link)->next;
  *link = reg->next;
  free(reg->ls);
  free(reg);
}

static void scr_sig_remove(ScrSigReg *reg, size_t i) {
  scr_dyn_release(reg->ls[i].cb);
  scr_str_release(reg->ls[i].name);
  scr_sig_once_release(reg->ls[i].onceState);
  memmove(reg->ls + i, reg->ls + i + 1, (reg->n - i - 1) * sizeof *reg->ls);
  if (--reg->n == 0) scr_sig_reg_drop(reg);
}

void scr_signal_off(ScrStr *name, ScrDyn *cb) {
  if (!scr_signal_check(name, cb)) return;
  if (!scr_context_is_main()) return;
  int sig = scr_signal_from_name(name);
  if (sig < 0) sig = 0;
  ScrSigReg *reg = scr_sig_regs;
  while (reg && reg->sig != sig) reg = reg->next;
  if (!reg) return;
  /* EventEmitter removes the most recently registered matching listener. */
  for (size_t i = reg->n; i > 0; i--) {
    ScrSigListener *l = &reg->ls[i - 1];
    if (scr_str_eq(l->name, name) && scr_dyn_strict_eq(l->cb, cb)) {
      scr_sig_remove(reg, i - 1);
      return;
    }
  }
}

/* process.emit('<signal>'): dispatch the signal's registered listeners
 * synchronously, in registration order, as EventEmitter's emit does. A
 * `once` listener leaves the registry before it runs. Answers whether any
 * listener existed; the default disposition never runs here (Node's emit
 * delivers the event, not the OS signal). */
bool scr_process_emit_signal(ScrStr *name) {
  if (name == NULL) return false;
  // Node's process listeners belong to the thread's own process object.
  // scriptc models the main thread's registry, so a worker's manual emit
  // answers false rather than reading (and racing) the main thread's list.
  if (!scr_context_is_main()) return false;
  int sig = scr_signal_from_name(name);
  if (sig < 0) sig = 0;
  ScrSigReg *reg = scr_sig_regs;
  while (reg && reg->sig != sig) reg = reg->next;
  if (!reg || reg->n == 0) return false;
  // Only the emitted NAME's listeners run: several names share one signal
  // number (SIGABRT and SIGIOT, and every unknown SIG* name in the
  // unwatched slot), and Node keys listeners by the event name, so an emit
  // leaves the other names' listeners untouched.
  size_t n = 0;
  ScrSigListener *snap = calloc(reg->n, sizeof *snap);
  if (!snap) scr_events_oom();
  for (size_t i = 0; i < reg->n; i++) {
    if (!scr_str_eq(reg->ls[i].name, name)) continue;
    snap[n] = reg->ls[i];
    scr_dyn_retain(snap[n].cb);
    scr_str_retain(snap[n].name);
    if (snap[n].onceState != NULL) snap[n].onceState->refs++;
    n++;
  }
  if (n == 0) {
    free(snap);
    return false;
  }
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      // Node's once wrapper carries a `fired` flag, not a presence test: a
      // snapshot still calls an entry another listener removed before its
      // turn, and an entry a nested emit already fired is a no-op.
      bool fired = snap[i].once && snap[i].onceState != NULL && snap[i].onceState->fired;
      if (snap[i].once && !fired) {
        // The wrapper drops its registration before it runs; a listener
        // that removed this one already took it out.
        bool found = false;
        for (ScrSigReg *r = scr_sig_regs; r; r = r->next) {
          for (size_t j = 0; j < r->n; j++) {
            if (r->ls[j].id == snap[i].id) {
              scr_sig_remove(r, j);
              found = true;
              break;
            }
          }
          if (found) break;
        }
        if (snap[i].onceState != NULL) snap[i].onceState->fired = true;
      }
      if (fired) {
        scr_dyn_release(snap[i].cb);
        scr_str_release(snap[i].name);
        scr_sig_once_release(snap[i].onceState);
        continue;
      }
      if (snap[i].island != 0 && scr_island_emit != NULL) {
        // Node calls a signal listener with no arguments, and an emit
        // passes none (a listener's declared parameters read undefined).
        scr_island_emit(SCR_EVENTS_ISLAND_SIGNAL_EMIT, snap[i].island, snap[i].name, 0);
      } else {
        ScrDyn *result = scr_dyn_call(snap[i].cb, NULL, 0, "listener");
        scr_dyn_release(result);
      }
    }
    scr_dyn_release(snap[i].cb);
    scr_str_release(snap[i].name);
    scr_sig_once_release(snap[i].onceState);
  }
  free(snap);
  return true;
}

/* Island code's signal listeners (scr_node_island.c forwards Node's
 * newListener/removeListener for signal events here): each takes its place
 * in the registry like a native listener, so scriptc owns every signal
 * disposition and libuv never installs one. Removing the last listener of
 * either side restores the previous disposition, as for native ones. */
void scr_signal_on_island(ScrStr *name, uint32_t island) {
#if defined(_WIN32) || defined(__wasi__)
  (void)name;
  (void)island;
#else
  if (!scr_context_is_main()) return;
  int sig = scr_signal_from_name(name);
  if (sig < 0) sig = 0;
  ScrSigReg *reg = scr_sig_regs;
  while (reg && reg->sig != sig) reg = reg->next;
  if (!reg) {
    reg = calloc(1, sizeof *reg);
    if (!reg) scr_events_oom();
    reg->sig = sig;
    if (sig > 0) {
      struct sigaction sa;
      memset(&sa, 0, sizeof sa);
      sa.sa_handler = scr_sig_handler;
      sigemptyset(&sa.sa_mask);
      if (sig >= SCR_SIG_MAX || sigaction(sig, &sa, &reg->prev) != 0) {
        free(reg);
        return;
      }
      scr_sig_watched++;
      scr_wake_pipe_init();
    }
    reg->next = scr_sig_regs;
    scr_sig_regs = reg;
  }
  if (reg->n == reg->cap) {
    reg->cap = reg->cap ? reg->cap * 2 : 2;
    reg->ls = realloc(reg->ls, reg->cap * sizeof *reg->ls);
    if (!reg->ls) scr_events_oom();
  }
  reg->ls[reg->n++] =
      (ScrSigListener){scr_dyn_retain(scr_dyn_undefined()), scr_str_retain(name), false, ++scr_sig_id,
                       island, NULL};
#endif
}

void scr_signal_off_island(uint32_t island) {
  for (ScrSigReg *reg = scr_sig_regs; reg; reg = reg->next) {
    for (size_t i = 0; i < reg->n; i++) {
      if (reg->ls[i].island == island) {
        scr_sig_remove(reg, i);
        return;
      }
    }
  }
}

/* Snapshot all pending deliveries before invoking user code. No live
 * registry pointer survives a callback: off() can remove this signal or
 * another pending signal and free either registry. */
static void scr_signals_drain(void) {
  if (!scr_sig_any) return;
  scr_sig_any = 0;
  ScrSigListener *snap = NULL;
  size_t n = 0;
  for (ScrSigReg *reg = scr_sig_regs; reg; reg = reg->next) {
    if (reg->sig <= 0 || !scr_sig_flag[reg->sig]) continue;
    scr_sig_flag[reg->sig] = 0;
    snap = realloc(snap, (n + reg->n) * sizeof *snap);
    if (!snap) scr_events_oom();
    for (size_t i = 0; i < reg->n; i++) {
      snap[n] = reg->ls[i];
      scr_dyn_retain(snap[n].cb);
      scr_str_retain(snap[n].name);
      if (snap[n].onceState != NULL) snap[n].onceState->refs++;
      n++;
    }
  }
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      // Node's once wrapper carries a `fired` flag, not a presence test: a
      // snapshot still calls an entry another listener removed before its
      // turn, and an entry a nested emit already fired is a no-op.
      bool fired = snap[i].once && snap[i].onceState != NULL && snap[i].onceState->fired;
      if (snap[i].once && !fired) {
        // The wrapper drops its registration before it runs; a listener
        // that removed this one already took it out.
        bool found = false;
        for (ScrSigReg *reg = scr_sig_regs; reg; reg = reg->next) {
          for (size_t j = 0; j < reg->n; j++) {
            if (reg->ls[j].id == snap[i].id) {
              scr_sig_remove(reg, j);
              found = true;
              break;
            }
          }
          if (found) break;
        }
        if (snap[i].onceState != NULL) snap[i].onceState->fired = true;
      }
      if (fired) {
        scr_dyn_release(snap[i].cb);
        scr_str_release(snap[i].name);
        scr_sig_once_release(snap[i].onceState);
        continue;
      }
      if (snap[i].island != 0 && scr_island_emit != NULL) {
        // A real delivery carries the signal's name and number, matching
        // the native adapter below.
        scr_island_emit(SCR_EVENTS_ISLAND_SIGNAL, snap[i].island, snap[i].name,
                        scr_signal_from_name(snap[i].name));
      } else {
        ScrDyn *args[2] = {scr_dyn_new_str(snap[i].name), scr_dyn_new_num(scr_signal_from_name(snap[i].name))};
        ScrDyn *result = scr_dyn_call(snap[i].cb, args, 2, "listener");
        scr_dyn_release(result);
        scr_dyn_release(args[0]);
        scr_dyn_release(args[1]);
      }
    }
    scr_dyn_release(snap[i].cb);
    scr_str_release(snap[i].name);
    scr_sig_once_release(snap[i].onceState);
  }
  free(snap);
}

/* ── process.stdin events and async iteration ─────────────────────────
 * The honest piped-stdin slice: 'data'/'end'/'error' listeners (on/once)
 * and the for-await chunk source. fd 0 is watched with poll(2) only
 * while a CONSUMER exists — a 'data' listener or a parked for-await
 * chunk promise — which is also the loop's keep-alive test: Node keeps
 * the process alive for a flowing stdin and lets it exit once nothing
 * consumes. One poll wake = one read(2) = one chunk (up to 64KB, like
 * libuv's pipe reads); EOF fires 'end' (once semantics respected),
 * settles a parked chunk promise with the EMPTY sentinel, and drops the
 * remaining listeners — after 'end' nothing fires again. destroy()
 * tears everything down the same way (Node's destroyed stream delivers
 * nothing more; a for-await running at destroy time ends instead of
 * throwing Node's premature-close error — documented divergence). A
 * read(2) failure fires 'error' listeners (the Error is built by the
 * child err adapters — same shape) and then ends the stream; with no
 * listener it is treated as EOF (piped fd 0 read errors are not
 * meaningfully reachable). */

/* What a 'data' listener receives: raw chunks (typed Buffer listeners and
 * the runtime's own consumers), the decoded string (typed string
 * listeners, which need setEncoding), or whichever Node delivers
 * (checked-dynamic listeners: the string once an encoding is set, else the
 * Buffer). */
enum { SCR_STDIN_DATA_BYTES, SCR_STDIN_DATA_STRING, SCR_STDIN_DATA_DYN };

typedef struct {
  ScrClosure *cb; /* owned */
  void (*fn)(ScrClosure *cb, ScrBytes *chunk); /* adapter: chunk borrowed */
  void (*str_fn)(ScrClosure *cb, ScrStr *text); /* STRING/DYN: text borrowed */
  unsigned char kind;
  bool once;
} ScrStdinDataL;

typedef struct {
  ScrClosure *cb; /* owned */
  bool once;
} ScrStdinEndL;

typedef struct {
  ScrClosure *cb; /* owned */
  ScrChildErrFn fn; /* the child error adapters fit exactly */
  bool once;
} ScrStdinErrL;

static SCR_TL ScrStdinDataL *scr_stdin_data = NULL;
static SCR_TL size_t scr_stdin_ndata = 0, scr_stdin_data_cap = 0;
static SCR_TL ScrStdinEndL *scr_stdin_end = NULL;
static SCR_TL size_t scr_stdin_nend = 0, scr_stdin_end_cap = 0;
static SCR_TL ScrStdinErrL *scr_stdin_err = NULL;
static SCR_TL size_t scr_stdin_nerr = 0, scr_stdin_err_cap = 0;
static SCR_TL ScrPromise *scr_stdin_waiter = NULL; /* parked for-await next() */
static SCR_TL bool scr_stdin_eof = false;
static SCR_TL bool scr_stdin_destroyed = false;
static SCR_TL bool scr_stdin_paused = false;
/* Node's handle refcount for stdin: unref() lets the process exit with a
 * consumer still registered; a consumer still polls while the loop is
 * awake for other work, exactly Node's unref'd socket. ref() restores the
 * default. */
static SCR_TL bool scr_stdin_refed = true;
/* Flowing mode: a 'data' listener or resume(2) starts it, and pause() stops
 * it. Removing the last 'data' listener does not stop it (Node), so the
 * remaining input is discarded rather than left in the pipe and 'end' still
 * fires. */
static SCR_TL bool scr_stdin_flowing = false;
static SCR_TL bool scr_stdin_read_eof = false;
/* Input held for read() and later consumers, as Node's BufferList: the
 * chunks in arrival order and their total length, so an arrival appends
 * without copying what is already held. */
static SCR_TL ScrBytes **scr_stdin_held = NULL;
static SCR_TL size_t scr_stdin_nheld = 0, scr_stdin_held_cap = 0;
static SCR_TL size_t scr_stdin_buffered = 0;
static SCR_TL size_t scr_stdin_read_demand;
/* 'readable' listeners (paused mode, as Node's once one is added): input
 * stays buffered for read(), and the event fires on the next tick when
 * input arrives while a read wanted more (`need`), and once at EOF. */
static SCR_TL ScrStdinEndL *scr_stdin_readable = NULL;
static SCR_TL size_t scr_stdin_nreadable = 0, scr_stdin_readable_cap = 0;
static SCR_TL bool scr_stdin_readable_need = false;
static SCR_TL bool scr_stdin_readable_queued = false;
/* A 'readable' listener outlived the input: Node keeps the stream in paused
 * mode after 'end' (the listener stays registered and isPaused() keeps
 * answering true), even though this runtime releases the listener tables. */
static SCR_TL bool scr_stdin_readable_mode = false;

/* Appends an arrived chunk (moves) to the held input. */
static void scr_stdin_hold(ScrBytes *chunk) {
  if (chunk->len == 0) {
    scr_bytes_release(chunk);
    return;
  }
  if (scr_stdin_nheld == scr_stdin_held_cap) {
    scr_stdin_held_cap = scr_stdin_held_cap ? scr_stdin_held_cap * 2 : 4;
    scr_stdin_held = realloc(scr_stdin_held, scr_stdin_held_cap * sizeof *scr_stdin_held);
    if (!scr_stdin_held) scr_events_oom();
  }
  scr_stdin_held[scr_stdin_nheld++] = chunk;
  scr_stdin_buffered += chunk->len;
}

/* The first n held bytes as one chunk (+1), 0 < n <= scr_stdin_buffered.
 * A whole first chunk moves out without a copy; otherwise the bytes are
 * joined once, and a partly taken chunk keeps its rest. */
static ScrBytes *scr_stdin_take(size_t n) {
  ScrBytes *first = scr_stdin_held[0];
  size_t used = 0;
  ScrBytes *out;
  if (n == first->len) {
    out = first;
    used = 1;
  } else if (n < first->len) {
    out = scr_bytes_slice(first, 0, (double)n);
    scr_stdin_held[0] = scr_bytes_slice(first, (double)n, (double)first->len);
    scr_bytes_release(first);
  } else {
    out = scr_bytes_new(SCR_BYTES_U8, (double)n);
    size_t at = 0;
    while (at < n) {
      ScrBytes *chunk = scr_stdin_held[used];
      size_t part = chunk->len <= n - at ? chunk->len : n - at;
      memcpy(out->data + at, chunk->data, part);
      at += part;
      if (part == chunk->len) {
        scr_bytes_release(chunk);
        used++;
      } else {
        scr_stdin_held[used] = scr_bytes_slice(chunk, (double)part, (double)chunk->len);
        scr_bytes_release(chunk);
      }
    }
  }
  /* Node's stdin yields Buffers: read() and a for-await iteration get the
   * same Buffer brand a 'data' chunk carries, which string conversion uses
   * to decode UTF-8 instead of joining the elements. */
  out->is_buffer = true;
  memmove(scr_stdin_held, scr_stdin_held + used, (scr_stdin_nheld - used) * sizeof *scr_stdin_held);
  scr_stdin_nheld -= used;
  scr_stdin_buffered -= n;
  return out;
}

static void scr_stdin_drop_held(void) {
  for (size_t i = 0; i < scr_stdin_nheld; i++) scr_bytes_release(scr_stdin_held[i]);
  free(scr_stdin_held);
  scr_stdin_held = NULL;
  scr_stdin_nheld = scr_stdin_held_cap = 0;
  scr_stdin_buffered = 0;
}

/* process.stdin.setEncoding(enc): the canonical encoding name (NULL until
 * set) and the StringDecoder's packed pending partial sequence, so a
 * multibyte character split across reads decodes whole, as Node's
 * decoder does. */
static SCR_TL ScrStr *scr_stdin_encoding = NULL;
static SCR_TL double scr_stdin_dec_pending = 0;

static void scr_stdin_add_data(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, ScrBytes *),
                               void (*str_fn)(ScrClosure *, ScrStr *), unsigned char kind,
                               bool once) {
  if (scr_stdin_eof || scr_stdin_destroyed) {
    scr_closure_release(cb); /* never fires again, like Node post-'end' */
    return;
  }
  if (scr_stdin_ndata == scr_stdin_data_cap) {
    scr_stdin_data_cap = scr_stdin_data_cap ? scr_stdin_data_cap * 2 : 2;
    scr_stdin_data = realloc(scr_stdin_data, scr_stdin_data_cap * sizeof *scr_stdin_data);
    if (!scr_stdin_data) scr_events_oom();
  }
  scr_stdin_data[scr_stdin_ndata].cb = cb;
  scr_stdin_data[scr_stdin_ndata].fn = fn;
  scr_stdin_data[scr_stdin_ndata].str_fn = str_fn;
  scr_stdin_data[scr_stdin_ndata].kind = kind;
  scr_stdin_data[scr_stdin_ndata].once = once;
  scr_stdin_ndata++;
  /* A data listener starts flowing; a later off() does not pause it. A
   * listener added to an already-paused stream stays paused, as in Node. */
  if (!scr_stdin_paused) scr_stdin_flowing = true;
}

void scr_stdin_on_data(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, ScrBytes *),
                        bool once) {
  scr_stdin_add_data(cb, fn, NULL, SCR_STDIN_DATA_BYTES, once);
}

void scr_stdin_on_data_str(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, ScrStr *),
                            bool once) {
  scr_stdin_add_data(cb, NULL, fn, SCR_STDIN_DATA_STRING, once);
}

void scr_stdin_on_data_dyn(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, ScrBytes *),
                           void (*str_fn)(ScrClosure *, ScrStr *), bool once) {
  scr_stdin_add_data(cb, fn, str_fn, SCR_STDIN_DATA_DYN, once);
}

static void scr_stdin_encoding_teardown(void) {
  scr_str_release(scr_stdin_encoding);
  scr_stdin_encoding = NULL;
}

void scr_stdin_set_encoding(ScrStr *enc) {
  if (scr_stdin_encoding == NULL) scr_atexit(scr_stdin_encoding_teardown);
  ScrStr *previous = scr_stdin_encoding;
  scr_stdin_encoding = scr_str_retain(enc);
  scr_str_release(previous);
  scr_stdin_dec_pending = 0;
}

void scr_stdin_on_end(ScrClosure *cb /*moves*/, bool once) {
  if (scr_stdin_eof || scr_stdin_destroyed) {
    scr_closure_release(cb);
    return;
  }
  if (scr_stdin_nend == scr_stdin_end_cap) {
    scr_stdin_end_cap = scr_stdin_end_cap ? scr_stdin_end_cap * 2 : 2;
    scr_stdin_end = realloc(scr_stdin_end, scr_stdin_end_cap * sizeof *scr_stdin_end);
    if (!scr_stdin_end) scr_events_oom();
  }
  scr_stdin_end[scr_stdin_nend].cb = cb;
  scr_stdin_end[scr_stdin_nend].once = once;
  scr_stdin_nend++;
}

static void scr_stdin_finish(bool fire_end);

static void scr_stdin_emit_readable(void) {
  scr_stdin_readable_queued = false;
  size_t length = scr_stdin_buffered;
  if (scr_stdin_eof || scr_stdin_destroyed || (!length && !scr_stdin_read_eof)) return;
  size_t n = scr_stdin_nreadable;
  ScrStdinEndL *snap = malloc((n ? n : 1) * sizeof *snap);
  if (!snap) scr_events_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = scr_stdin_readable[i];
    scr_closure_retain(snap[i].cb);
  }
  for (size_t i = 0; i < n; i++) {
    if (snap[i].once) {
      for (size_t j = 0; j < scr_stdin_nreadable; j++) {
        if (scr_stdin_readable[j].cb == snap[i].cb) {
          scr_closure_release(scr_stdin_readable[j].cb);
          memmove(scr_stdin_readable + j, scr_stdin_readable + j + 1,
                  (scr_stdin_nreadable - j - 1) * sizeof *scr_stdin_readable);
          scr_stdin_nreadable--;
          break;
        }
      }
    }
    if (!scr_exc_pending() && !scr_stdin_eof && !scr_stdin_destroyed)
      ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    scr_closure_release(snap[i].cb);
  }
  free(snap);
  length = scr_stdin_buffered;
  /* Another event is due once the buffer reaches the 64 KiB mark, or the
   * larger size a listener's read(size) asked for. */
  scr_stdin_readable_need =
      !scr_stdin_read_eof && (length <= 65536 || length < scr_stdin_read_demand);
}

static void scr_stdin_queue_readable(void) {
  if (scr_stdin_readable_queued || !scr_stdin_nreadable) return;
  scr_stdin_readable_queued = true;
  scr_next_tick_raw(scr_stdin_emit_readable);
}

/* Adding a 'readable' listener starts reading ahead to the 64 KiB mark; a
 * buffer that already holds input fires the event at once (next tick). */
void scr_stdin_on_readable(ScrClosure *cb /*moves*/, bool once) {
  if (scr_stdin_eof || scr_stdin_destroyed) {
    scr_closure_release(cb);
    return;
  }
  if (scr_stdin_nreadable == scr_stdin_readable_cap) {
    scr_stdin_readable_cap = scr_stdin_readable_cap ? scr_stdin_readable_cap * 2 : 2;
    scr_stdin_readable = realloc(scr_stdin_readable, scr_stdin_readable_cap * sizeof *scr_stdin_readable);
    if (!scr_stdin_readable) scr_events_oom();
  }
  scr_stdin_readable[scr_stdin_nreadable].cb = cb;
  scr_stdin_readable[scr_stdin_nreadable].once = once;
  scr_stdin_nreadable++;
  scr_stdin_readable_need = true;
  if (scr_stdin_read_demand < 65536) scr_stdin_read_demand = 65536;
  if (scr_stdin_buffered) scr_stdin_queue_readable();
}

/* The input ended: with 'readable' listeners the event fires once more and
 * 'end' waits for the read that finds nothing left; otherwise 'end' fires
 * once the buffer is drained. */
static void scr_stdin_reached_eof(void) {
  scr_stdin_read_eof = true;
  if (scr_stdin_nreadable) scr_stdin_queue_readable();
  else if (!scr_stdin_buffered) scr_stdin_finish(true);
}

void scr_stdin_on_error(ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (scr_stdin_eof || scr_stdin_destroyed) {
    scr_closure_release(cb);
    return;
  }
  if (scr_stdin_nerr == scr_stdin_err_cap) {
    scr_stdin_err_cap = scr_stdin_err_cap ? scr_stdin_err_cap * 2 : 2;
    scr_stdin_err = realloc(scr_stdin_err, scr_stdin_err_cap * sizeof *scr_stdin_err);
    if (!scr_stdin_err) scr_events_oom();
  }
  scr_stdin_err[scr_stdin_nerr].cb = cb;
  scr_stdin_err[scr_stdin_nerr].fn = fn;
  scr_stdin_err[scr_stdin_nerr].once = once;
  scr_stdin_nerr++;
}

/* Removal by closure identity — node:readline's close() detaches its
 * shared consumer so the loop stops waiting on fd 0 (Node's
 * pause-on-close). Safe mid-dispatch: the service pass runs over a
 * snapshot, exactly like the once-removal. No-op for unknown closures. */
void scr_stdin_remove_data(ScrClosure *cb) {
  for (size_t j = 0; j < scr_stdin_ndata; j++) {
    if (scr_stdin_data[j].cb == cb) {
      scr_closure_release(scr_stdin_data[j].cb);
      memmove(scr_stdin_data + j, scr_stdin_data + j + 1,
              (scr_stdin_ndata - j - 1) * sizeof *scr_stdin_data);
      scr_stdin_ndata--;
      return;
    }
  }
}

/* True once the stream can never deliver again (EOF seen, or destroyed) —
 * node:readline's created-after-the-end probe. */
bool scr_stdin_ended(void) { return scr_stdin_eof || scr_stdin_destroyed; }

/* The loop keep-alive/watch predicate: a consumer exists and the stream
 * can still deliver. 'end'/'error' listeners alone do not keep the loop
 * alive (a paused Node stdin with only those never flows — the process
 * exits with them registered). */
static bool scr_stdin_watching(void) {
  if (scr_stdin_eof || scr_stdin_destroyed) return false;
  /* 'readable' listeners keep the stream paused, as in Node, where
   * resume() and 'data' listeners do not make it flow: it reads ahead only
   * while a read wants more than is held (the 64 KiB mark, or a larger
   * read(size)), and stops until something drains it. */
  if (scr_stdin_nreadable) return !scr_stdin_read_eof && scr_stdin_read_demand > scr_stdin_buffered;
  return (!scr_stdin_paused && (scr_stdin_ndata > 0 || scr_stdin_flowing)) ||
         scr_stdin_waiter != NULL ||
         (!scr_stdin_read_eof && scr_stdin_read_demand > scr_stdin_buffered);
}

/* The loop's keep-alive test: a consumer keeps the process alive only
 * while the stream is ref'd (Node's handle refcount). The poll/watch test
 * stays scr_stdin_watching, so an unref'd stream still reads while other
 * work keeps the loop awake. */
bool scr_stdin_pending(void) { return scr_stdin_refed && scr_stdin_watching(); }

static void scr_stdin_drop_listeners(void) {
  for (size_t i = 0; i < scr_stdin_ndata; i++) scr_closure_release(scr_stdin_data[i].cb);
  for (size_t i = 0; i < scr_stdin_nend; i++) scr_closure_release(scr_stdin_end[i].cb);
  for (size_t i = 0; i < scr_stdin_nerr; i++) scr_closure_release(scr_stdin_err[i].cb);
  for (size_t i = 0; i < scr_stdin_nreadable; i++) scr_closure_release(scr_stdin_readable[i].cb);
  free(scr_stdin_readable);
  scr_stdin_readable = NULL;
  scr_stdin_nreadable = scr_stdin_readable_cap = 0;
  free(scr_stdin_data);
  free(scr_stdin_end);
  free(scr_stdin_err);
  scr_stdin_data = NULL;
  scr_stdin_end = NULL;
  scr_stdin_err = NULL;
  scr_stdin_ndata = scr_stdin_nend = scr_stdin_nerr = 0;
  scr_stdin_data_cap = scr_stdin_end_cap = scr_stdin_err_cap = 0;
}

/* Settles the parked for-await promise with the empty DONE sentinel (a
 * POSIX read never delivers an empty data chunk, so the sentinel cannot
 * collide with real data). */
static void scr_stdin_settle_done(void) {
  if (!scr_stdin_waiter) return;
  ScrPromise *p = scr_stdin_waiter;
  scr_stdin_waiter = NULL;
  ScrBytes *empty = scr_bytes_new(SCR_BYTES_U8, 0);
  scr_promise_fulfill_ref(p, empty, scr_bytes_retain_v, scr_bytes_release_v, NULL);
  scr_promise_release(p);
}

/* EOF/teardown shared tail: 'end' fires (snapshot; once semantics are
 * moot — everything drops right after), the parked promise settles done,
 * and every listener is released. */
static void scr_stdin_deliver_parts(ScrBytes *chunk, ScrStr *text);

static void scr_stdin_finish(bool fire_end) {
  if (fire_end && scr_stdin_encoding != NULL && scr_stdin_ndata > 0) {
    /* The decoder's end() flush reaches the string listeners before 'end'. */
    ScrStr *tail = scr_strdec_end(scr_stdin_encoding, scr_stdin_dec_pending);
    scr_stdin_dec_pending = 0;
    if (tail->len > 0) scr_stdin_deliver_parts(NULL, tail);
    scr_str_release(tail);
    if (scr_exc_pending()) fire_end = false;
  }
  scr_stdin_eof = true;
  if (fire_end) {
    size_t n = scr_stdin_nend;
    ScrStdinEndL *snap = malloc(n * sizeof *snap);
    if (!snap) scr_events_oom();
    for (size_t i = 0; i < n; i++) {
      snap[i] = scr_stdin_end[i];
      scr_closure_retain(snap[i].cb);
    }
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
      }
      scr_closure_release(snap[i].cb);
    }
    free(snap);
  }
  scr_stdin_settle_done();
  if (scr_stdin_nreadable) scr_stdin_readable_mode = true;
  scr_stdin_drop_listeners();
}

/* process.stdin.pause()/resume(): Node's flowing flag. While paused,
 * arrived input buffers for read() and the 'readable' event instead of
 * reaching 'data' listeners; resume() delivers buffered input to them
 * again (`flowing` also reads a stream with no listener and discards the
 * chunks, as Node does). */
void scr_stdin_pause(void) {
  scr_stdin_paused = true;
  scr_stdin_flowing = false;
}

void scr_stdin_resume(void) {
  scr_stdin_paused = false;
  scr_stdin_flowing = true;
}

/* process.stdin.ref()/unref(): Node's handle refcount. unref() means a
 * registered consumer no longer keeps the process alive (data still
 * arrives while other work holds the loop); ref() is the default. */
void scr_stdin_ref(void) { scr_stdin_refed = true; }
void scr_stdin_unref(void) { scr_stdin_refed = false; }

/* process.stdin.isPaused(): Node's Readable#isPaused answers true in
 * paused mode, which a 'readable' listener pins — resume() does not take
 * the stream out of it, and 'end' does not either — and false before
 * anything set flowing. */
bool scr_stdin_is_paused(void) {
  return scr_stdin_paused || scr_stdin_readable_mode || scr_stdin_nreadable > 0;
}

/* process.stdin.readableLength: the bytes waiting in the buffer. */
double scr_stdin_readable_length(void) { return (double)scr_stdin_buffered; }

/* process.stdin.destroy(): tear the stream down — nothing fires after,
 * the loop stops watching, and a parked for-await ends. */
void scr_stdin_destroy(void) {
  if (scr_stdin_destroyed) return;
  scr_stdin_destroyed = true;
  scr_stdin_drop_held();
  scr_stdin_read_demand = 0;
  scr_stdin_settle_done();
  scr_stdin_drop_listeners();
}

/* The for-await chunk source: a +1 promise of the NEXT chunk (fulfilled
 * from the poll wake), or of the empty done sentinel at EOF/teardown.
 * One parked promise at a time — concurrent iterations of process.stdin
 * would share deliveries (nothing real does this). */
ScrPromise *scr_stdin_next_chunk(void) {
  if (scr_stdin_eof || scr_stdin_destroyed) {
    ScrPromise *p = scr_promise_new();
    ScrBytes *empty = scr_bytes_new(SCR_BYTES_U8, 0);
    scr_promise_fulfill_ref(p, empty, scr_bytes_retain_v, scr_bytes_release_v, NULL);
    return p;
  }
  if (!scr_stdin_waiter) scr_stdin_waiter = scr_promise_new();
  return scr_promise_retain(scr_stdin_waiter);
}

/* One service pass, called at loop turns while watching: a zero-timeout
 * poll probes readability (the idle sleep already waited on fd 0), one
 * read(2) takes what arrived, and the chunk goes to the 'data' listeners
 * (snapshot; `once` entries leave the live list before running) — or,
 * with no listener, to the parked for-await promise. Node's stream would
 * buffer a chunk nobody consumes; this slice never reads without a
 * consumer, so the pipe itself is the buffer (backpressure, not loss). */
static void scr_stdin_deliver(ScrBytes *chunk);

/* A chunk that arrived (moves): delivered, or buffered while paused or
 * without a consumer. */
static void scr_stdin_arrived(ScrBytes *chunk) {
  if (scr_stdin_paused || scr_stdin_nreadable || (!scr_stdin_ndata && !scr_stdin_flowing && !scr_stdin_waiter)) {
    if (scr_stdin_nreadable && scr_stdin_readable_need) scr_stdin_queue_readable();
    scr_stdin_hold(chunk);
    return;
  }
  scr_stdin_deliver(chunk);
  scr_bytes_release(chunk);
}

#ifdef _WIN32
/* scr_stdin_console_input_private.h carries the virtual-key codes and
 * control-key bits so the translation can be checked on any host; the
 * SDK's names must agree. */
#define SCR_STDIN_VK_SAME(name) \
  _Static_assert(SCR_STDIN_VK_##name == VK_##name, "SCR_STDIN_VK_" #name " value")
SCR_STDIN_VK_SAME(CLEAR);
SCR_STDIN_VK_SAME(MENU);
SCR_STDIN_VK_SAME(PRIOR);
SCR_STDIN_VK_SAME(NEXT);
SCR_STDIN_VK_SAME(END);
SCR_STDIN_VK_SAME(HOME);
SCR_STDIN_VK_SAME(LEFT);
SCR_STDIN_VK_SAME(UP);
SCR_STDIN_VK_SAME(RIGHT);
SCR_STDIN_VK_SAME(DOWN);
SCR_STDIN_VK_SAME(INSERT);
SCR_STDIN_VK_SAME(DELETE);
SCR_STDIN_VK_SAME(NUMPAD0);
SCR_STDIN_VK_SAME(NUMPAD1);
SCR_STDIN_VK_SAME(NUMPAD2);
SCR_STDIN_VK_SAME(NUMPAD3);
SCR_STDIN_VK_SAME(NUMPAD4);
SCR_STDIN_VK_SAME(NUMPAD5);
SCR_STDIN_VK_SAME(NUMPAD6);
SCR_STDIN_VK_SAME(NUMPAD7);
SCR_STDIN_VK_SAME(NUMPAD8);
SCR_STDIN_VK_SAME(NUMPAD9);
SCR_STDIN_VK_SAME(DECIMAL);
SCR_STDIN_VK_SAME(F1);
SCR_STDIN_VK_SAME(F2);
SCR_STDIN_VK_SAME(F3);
SCR_STDIN_VK_SAME(F4);
SCR_STDIN_VK_SAME(F5);
SCR_STDIN_VK_SAME(F6);
SCR_STDIN_VK_SAME(F7);
SCR_STDIN_VK_SAME(F8);
SCR_STDIN_VK_SAME(F9);
SCR_STDIN_VK_SAME(F10);
SCR_STDIN_VK_SAME(F11);
SCR_STDIN_VK_SAME(F12);
#undef SCR_STDIN_VK_SAME
#define SCR_STDIN_STATE_SAME(name) \
  _Static_assert(SCR_STDIN_##name == name, "SCR_STDIN_" #name " value")
SCR_STDIN_STATE_SAME(RIGHT_ALT_PRESSED);
SCR_STDIN_STATE_SAME(LEFT_ALT_PRESSED);
SCR_STDIN_STATE_SAME(RIGHT_CTRL_PRESSED);
SCR_STDIN_STATE_SAME(LEFT_CTRL_PRESSED);
SCR_STDIN_STATE_SAME(SHIFT_PRESSED);
SCR_STDIN_STATE_SAME(ENHANCED_KEY);
#undef SCR_STDIN_STATE_SAME
#define SCR_STDIN_EVENT_SAME(name) \
  _Static_assert(SCR_STDIN_##name == name, "SCR_STDIN_" #name " value")
SCR_STDIN_EVENT_SAME(KEY_EVENT);
SCR_STDIN_EVENT_SAME(MOUSE_EVENT);
SCR_STDIN_EVENT_SAME(WINDOW_BUFFER_SIZE_EVENT);
SCR_STDIN_EVENT_SAME(MENU_EVENT);
SCR_STDIN_EVENT_SAME(FOCUS_EVENT);
#undef SCR_STDIN_EVENT_SAME

static ScrStdinConsoleInput scr_stdin_console_input;

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} ScrStdinConsoleBytes;

static void scr_stdin_console_emit(void *ctx, const char *bytes, size_t len) {
  ScrStdinConsoleBytes *out = ctx;
  if (len == 0) return;
  if (out->len + len > out->cap) {
    size_t cap = out->cap == 0 ? 256 : out->cap;
    while (cap < out->len + len) cap *= 2;
    char *grown = realloc(out->data, cap);
    if (grown == NULL) scr_events_oom();
    out->data = grown;
    out->cap = cap;
  }
  memcpy(out->data + out->len, bytes, len);
  out->len += len;
}

/* One capped pass over a console's pending INPUT_RECORDs: the records that
 * carry no character are dropped here, so the console's readiness signal
 * cannot lead a read(2) into blocking until the next keypress. Answers
 * false when the handle is not a console. */
static bool scr_stdin_console_service(HANDLE h) {
  DWORD avail = 0;
  if (!GetNumberOfConsoleInputEvents(h, &avail)) return false;
  if (avail == 0) return true;
  DWORD want = avail < 64 ? avail : 64;
  INPUT_RECORD records[64];
  DWORD got = 0;
  if (!ReadConsoleInputW(h, records, want, &got)) return false;
  if (got == 0) return true;
  ScrStdinConsoleBytes out = {NULL, 0, 0};
  for (DWORD i = 0; i < got; i++) {
    if (!scr_stdin_console_is_key_event(records[i].EventType)) continue;
    const KEY_EVENT_RECORD *key = &records[i].Event.KeyEvent;
    ScrStdinConsoleKey k = {key->bKeyDown != 0, key->wVirtualKeyCode, key->uChar.UnicodeChar,
                            key->dwControlKeyState, key->wRepeatCount};
    scr_stdin_console_key(&scr_stdin_console_input, &k, scr_stdin_console_emit, &out);
  }
  if (out.len > 0) {
    ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)out.len);
    memcpy(chunk->data, out.data, out.len);
    scr_stdin_arrived(chunk);
  }
  free(out.data);
  return true;
}
#endif

static void scr_stdin_service(void) {
  if (!scr_stdin_watching()) return;
  /* Buffered input goes to a consumer: 'data' listeners, a resumed
   * stream, or a parked for-await read. After the last 'readable' listener
   * it stays buffered until one arrives, as in Node. */
  if (!scr_stdin_paused && !scr_stdin_nreadable && scr_stdin_buffered &&
      (scr_stdin_ndata > 0 || scr_stdin_flowing || scr_stdin_waiter != NULL)) {
    ScrBytes *chunk = scr_stdin_take(scr_stdin_buffered);
    scr_stdin_deliver(chunk);
    scr_bytes_release(chunk);
    return;
  }
  if (scr_stdin_read_eof) {
    if (!scr_stdin_buffered && !scr_stdin_nreadable) scr_stdin_finish(true);
    return;
  }
  if (scr_stdin_fed) {
    /* the chunks the parent wrote to worker.stdin, one per pass like a
     * read(2) */
    bool ended = false;
    ScrBytes *chunk = scr_stdin_fed_take(&ended);
    if (chunk) scr_stdin_arrived(chunk);
    else if (ended) scr_stdin_reached_eof();
    return;
  }
#ifdef _WIN32
  /* The poll(2)-probe's win32 spelling, by handle type: a PIPE (the
   * harness/ssh shape) answers PeekNamedPipe — bytes available, or a
   * FALSE return once the writer closed (broken pipe), where read(2)
   * below delivers the EOF; a CONSOLE in raw mode is served from its
   * INPUT_RECORDs above; a cooked console answers a zero-timeout wait on
   * the input handle (a read there may still block until Enter, the
   * interactive line-buffering Node's cooked stdin shows too); disk
   * files are always readable. A missing handle falls through to read,
   * whose 0/-1 ends the stream. */
  HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
  if (h != NULL && h != INVALID_HANDLE_VALUE) {
    DWORD type = GetFileType(h);
    if (type == FILE_TYPE_PIPE) {
      DWORD avail = 0;
      if (PeekNamedPipe(h, NULL, 0, NULL, &avail, NULL) && avail == 0) return;
    } else if (type == FILE_TYPE_CHAR) {
      /* Raw console input arrives as INPUT_RECORDs: key-up, focus, mouse
       * and window-size records signal the handle without producing bytes,
       * so they are dropped there instead of waking a read(2) that then
       * blocks until the next keypress. Cooked console input keeps the
       * line-buffered read below. */
      if (scr_process_stdin_raw() && scr_stdin_console_service(h)) return;
      if (WaitForSingleObject(h, 0) != WAIT_OBJECT_0) return;
    }
  }
#elif defined(__wasi__)
  /* install() puts fd 0 in nonblocking mode, so a direct read is both the
   * readiness probe and the operation. This also observes a closed pipe on
   * WASI hosts whose poll_oneoff adapter does not report POLLHUP. */
#else
  struct pollfd pfd = {0 /* stdin */, POLLIN, 0};
  int rc = poll(&pfd, 1, 0);
  if (rc <= 0 || !(pfd.revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))) return;
  if (pfd.revents & POLLNVAL) {
    /* The descriptor is closed — a daemon or wrapper launched the program
     * with `<&-`. poll answers POLLNVAL immediately on every call, so the
     * stream must end here: Node's stdin emits 'end' and lets the loop
     * exit instead of spinning at 100% CPU. */
    scr_stdin_reached_eof();
    return;
  }
#endif
  char buf[65536];
  ssize_t n = read(0, buf, sizeof buf);
  if (n < 0) {
    if (errno == EINTR || errno == EAGAIN) return;
    /* Real read failure: 'error' listeners get Node's Error shape via the
     * child adapters; the stream then ends without an event (no 'end' after
     * 'error', like Node). No listener: treated as EOF. */
    if (scr_stdin_nerr > 0) {
      char msg[64];
      snprintf(msg, sizeof msg, "read E%d", errno);
      ScrStr *m = scr_str_new(msg, strlen(msg));
      size_t nl = scr_stdin_nerr;
      ScrStdinErrL *snap = malloc(nl * sizeof *snap);
      if (!snap) scr_events_oom();
      for (size_t i = 0; i < nl; i++) {
        snap[i] = scr_stdin_err[i];
        scr_closure_retain(snap[i].cb);
      }
      for (size_t i = 0; i < nl; i++) {
        if (!scr_exc_pending()) snap[i].fn(snap[i].cb, m);
        scr_closure_release(snap[i].cb);
      }
      free(snap);
      scr_str_release(m);
      scr_stdin_finish(false);
    } else {
      scr_stdin_finish(true);
    }
    return;
  }
  if (n == 0) {
    scr_stdin_reached_eof();
    return;
  }
  ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
  memcpy(chunk->data, buf, (size_t)n);
  scr_stdin_arrived(chunk);
}

static void scr_stdin_deliver(ScrBytes *chunk) {
  if (scr_stdin_ndata > 0 && scr_stdin_encoding != NULL) {
    /* Node's readable decodes once, in the stream: every listener sees
     * the same string, and a read holding only a partial sequence emits
     * nothing. */
    ScrStr *text = scr_strdec_stream_write(scr_stdin_encoding, chunk, &scr_stdin_dec_pending);
    if (text->len > 0) scr_stdin_deliver_parts(chunk, text);
    scr_str_release(text);
    return;
  }
  scr_stdin_deliver_parts(chunk, NULL);
}

static void scr_stdin_deliver_parts(ScrBytes *chunk, ScrStr *text) {
  /* Every chunk handed to a stdin consumer is a Buffer, as in Node. */
  if (chunk != NULL) chunk->is_buffer = true;
  if (scr_stdin_ndata > 0) {
    size_t nd = scr_stdin_ndata;
    ScrStdinDataL *snap = malloc(nd * sizeof *snap);
    if (!snap) scr_events_oom();
    for (size_t i = 0; i < nd; i++) {
      snap[i] = scr_stdin_data[i];
      scr_closure_retain(snap[i].cb);
    }
    for (size_t i = 0; i < nd; i++) {
      if (snap[i].once) {
        for (size_t j = 0; j < scr_stdin_ndata; j++) {
          if (scr_stdin_data[j].cb == snap[i].cb) {
            scr_closure_release(scr_stdin_data[j].cb);
            memmove(scr_stdin_data + j, scr_stdin_data + j + 1,
                    (scr_stdin_ndata - j - 1) * sizeof *scr_stdin_data);
            scr_stdin_ndata--;
            break;
          }
        }
      }
      if (!scr_exc_pending()) {
        if (snap[i].kind == SCR_STDIN_DATA_BYTES) {
          if (chunk != NULL) snap[i].fn(snap[i].cb, chunk);
        } else if (text != NULL) {
          snap[i].str_fn(snap[i].cb, text);
        } else if (snap[i].kind == SCR_STDIN_DATA_DYN) {
          if (chunk != NULL) snap[i].fn(snap[i].cb, chunk);
        } else {
          static const char msg[] =
              "stdin data listener type does not match setEncoding state";
          scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
        }
      }
      scr_closure_release(snap[i].cb);
    }
    free(snap);
  } else if (scr_stdin_waiter && chunk != NULL) {
    ScrPromise *p = scr_stdin_waiter;
    scr_stdin_waiter = NULL;
    scr_promise_fulfill_ref(p, scr_bytes_retain(chunk), scr_bytes_retain_v,
                             scr_bytes_release_v, NULL);
    scr_promise_release(p);
  }
}

/* First-class process streams share the same fd identities and input loop
 * as direct process calls. Their method values are native closures, so a
 * saved write method can be invoked with .call after write is replaced. */
typedef struct {
  int fd;
  /* process.stdin/stdout/stderr answer `.fd` (Node defines the property on
   * those objects); a WriteStream over another descriptor does not. */
  bool report_fd;
  ScrDyn *write;
  ScrDyn **errors;
  bool *error_once;
  size_t nerrors;
  ScrDyn *write_error;
  /* 'resize' listeners (stdout/stderr) and the size they last saw. */
  ScrDyn **resizes;
  bool *resize_once;
  size_t nresizes;
  double columns, rows;
  /* 'close' listeners: destroy() tears the stream down and fires them on a
   * later tick (Node's stream teardown order), once per stream. Writes that
   * follow still reach the descriptor, as in Node 24. */
  ScrDyn **closes;
  bool *close_once;
  size_t ncloses;
  bool destroyed;
} ScrStdio;

static SCR_TL ScrStdio scr_stdio_streams[3] = {{.fd = 0, .report_fd = true}, {.fd = 1, .report_fd = true}, {.fd = 2, .report_fd = true}};
/* tty.WriteStream(fd) hands a stream over ANY descriptor (terminal-size
 * opens /dev/tty, usually fd 3+): one ScrStdio per fd, created on first
 * use. Each stream is allocated on its own and the table holds pointers to
 * it, so growing the table never moves a stream a handle, listener or a
 * queued callback still points at. The streams live until process exit;
 * their listeners are released with the static streams'. */
static SCR_TL ScrStdio **scr_stdio_extras;
static SCR_TL size_t scr_stdio_extra_count;

/** The existing stream for `descriptor`, or NULL. Never allocates. */
static ScrStdio *scr_stdio_stream_find(double fd) {
  int descriptor = (int)fd;
  if (descriptor == 0) return &scr_stdio_streams[0];
  if (descriptor == 1) return &scr_stdio_streams[1];
  if (descriptor == 2) return &scr_stdio_streams[2];
  for (size_t i = 0; i < scr_stdio_extra_count; i++)
    if (scr_stdio_extras[i]->fd == descriptor) return scr_stdio_extras[i];
  return NULL;
}

static ScrStdio *scr_stdio_stream_for(double fd) {
  ScrStdio *known = scr_stdio_stream_find(fd);
  if (known) return known;
  ScrStdio **next = realloc(scr_stdio_extras, (scr_stdio_extra_count + 1) * sizeof *next);
  if (!next) scr_trap("scriptc: out of memory\n");
  scr_stdio_extras = next;
  ScrStdio *stream = calloc(1, sizeof *stream);
  if (!stream) scr_trap("scriptc: out of memory\n");
  stream->fd = (int)fd;
  scr_stdio_extras[scr_stdio_extra_count++] = stream;
  return stream;
}
enum { STDIO_WRITE, STDIO_ON, STDIO_ONCE, STDIO_OFF, STDIO_PAUSE, STDIO_RESUME,
       STDIO_IS_PAUSED, STDIO_READ, STDIO_RAW, STDIO_DESTROY, STDIO_WINDOW_SIZE,
       STDIO_SET_ENCODING, STDIO_REF, STDIO_UNREF, STDIO_METHOD_COUNT };
static const char *const scr_stdio_names[] = {
  "write", "on", "once", "removeListener", "pause", "resume", "isPaused", "read", "setRawMode", "destroy", "getWindowSize",
  "setEncoding", "ref", "unref"
};
static SCR_TL ScrDyn *scr_stdio_methods[STDIO_METHOD_COUNT];
static SCR_TL bool scr_stdio_initialized;
/* The static resize registration stores listeners in this registry without
 * boxing a stream through scr_process_stdio, which sets initialized. Keep a
 * second live flag so exit-time cleanup frees that registry in every thread. */
static SCR_TL bool scr_stdio_registry_live;

static ScrDyn *scr_stdio_refusal(const char *name) {
  char message[192];
  int length = snprintf(message, sizeof message, "Native process stream %s has no lowering [SC2020]", name);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, (size_t)length, "SC2020");
  return NULL;
}

static ScrDyn *scr_stdio_listener(ScrClosure *cb) { return scr_box_get_ref(cb->caps[0]); }

static void scr_stdio_fire(ScrClosure *cb, ScrDyn *arg, size_t argc) {
  ScrDyn *fn = scr_stdio_listener(cb);
  scr_dyn_this_push(&scr_stdio_streams[0], SCR_DYNH_STDIO);
  ScrDyn *result = scr_dyn_call(fn, &arg, argc, "stdin listener");
  scr_dyn_this_pop();
  scr_dyn_release(result);
  scr_dyn_release(fn);
}

static void scr_stdio_data(ScrClosure *cb, ScrBytes *bytes) {
  ScrDyn *chunk = scr_dyn_new_chunk(bytes);
  scr_stdio_fire(cb, chunk, 1);
  scr_dyn_release(chunk);
}
static void scr_stdio_data_text(ScrClosure *cb, ScrStr *text) {
  ScrDyn *chunk = scr_dyn_new_str(text);
  scr_stdio_fire(cb, chunk, 1);
  scr_dyn_release(chunk);
}
static void scr_stdio_end(ScrClosure *cb) { scr_stdio_fire(cb, NULL, 0); }
static void scr_stdio_readable(ScrClosure *cb) { scr_stdio_fire(cb, NULL, 0); }
static void scr_stdio_error(ScrClosure *cb, ScrStr *message) {
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  ScrDyn *arg = scr_dyn_from_error(error);
  scr_error_release(error);
  scr_stdio_fire(cb, arg, 1);
  scr_dyn_release(arg);
}

static ScrClosure *scr_stdio_callback(ScrDyn *fn, void *fire) {
  ScrClosure *cb = scr_closure_new(fire, 1);
  cb->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(cb->caps[0], scr_dyn_retain(fn));
  return cb;
}

/* A listener the dynamic on/once path registered is a wrapper closure whose
 * caps hold the function value; compare that value. A statically lowered
 * stdin registration (stdin.onData and its siblings) stores the program's
 * own closure and calls it through a typed adapter, so `cb->fn` is the
 * adapter rather than `fire`; a dynamic off()/removeListener() carries the
 * same function value boxed. Compare the closures' identities across the
 * adapter, as Node compares the function object. */
static bool scr_stdio_matches(ScrClosure *cb, void *fire, ScrDyn *fn) {
  if (cb->fn == fire) {
    ScrDyn *registered = scr_stdio_listener(cb);
    bool matches = scr_dyn_strict_eq(registered, fn);
    scr_dyn_release(registered);
    if (matches) return true;
  }
  return fn->kind == SCR_DYN_FUNC && scr_closure_identity_equal(cb, fn->v.fn.clo);
}

static void scr_stdio_write_done(ScrClosure *cb) {
  ScrDyn *fn = scr_stdio_listener(cb);
  ScrDyn *arg = scr_dyn_new_null();
  ScrDyn *result = scr_dyn_call(fn, &arg, 1, "write callback");
  scr_dyn_release(result);
  scr_dyn_release(fn);
  scr_dyn_release(arg);
}

/* 'error' on a process output stream after a failed write. Node destroys
 * the stream with the error once the write callback has run, and the
 * destroy emits 'error' from a tick of its own: a tick the program queued
 * after the failed write runs before the listeners do. With no listener
 * the error is thrown from that tick, uncaught. */
static void scr_stdio_error_emit(ScrClosure *cb) {
  ScrDyn *error = scr_box_get_ref(cb->caps[0]);
  /* The fd names a stream, wherever it lives (0-2, or a WriteStream's
   * descriptor): a failed write to fd 3+ must not index the static
   * three-entry table. A stream that is gone by the tick has no listeners
   * left to tell. */
  ScrStdio *stream = scr_stdio_stream_find(scr_box_get_f64(cb->caps[1]));
  if (stream == NULL) return;
  size_t count = stream->nerrors;
  ScrDyn **listeners = count ? malloc(count * sizeof *listeners) : NULL;
  if (count && !listeners) scr_events_oom();
  size_t kept = 0;
  for (size_t i = 0; i < count; i++) {
    listeners[i] = scr_dyn_retain(stream->errors[i]);
    if (stream->error_once[i]) scr_dyn_release(stream->errors[i]);
    else {
      stream->errors[kept] = stream->errors[i];
      stream->error_once[kept++] = false;
    }
  }
  stream->nerrors = kept;
  if (!count) scr_dyn_throw(scr_dyn_retain(error));
  for (size_t i = 0; i < count; i++) {
    if (!scr_exc_pending()) {
      scr_dyn_this_push(stream, SCR_DYNH_STDIO);
      ScrDyn *result = scr_dyn_call(listeners[i], &error, 1, "error listener");
      scr_dyn_this_pop();
      scr_dyn_release(result);
    }
    scr_dyn_release(listeners[i]);
  }
  free(listeners);
  scr_dyn_release(error);
}

static void scr_stdio_write_failed(ScrClosure *cb) {
  ScrDyn *callback = scr_box_get_ref(cb->caps[0]);
  ScrDyn *error = scr_box_get_ref(cb->caps[1]);
  if (callback->kind == SCR_DYN_FUNC) {
    ScrDyn *result = scr_dyn_call(callback, &error, 1, "write callback");
    scr_dyn_release(result);
  }
  if (!scr_exc_pending()) {
    ScrClosure *emit = scr_closure_new((void *)scr_stdio_error_emit, 2);
    emit->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(emit->caps[0], scr_dyn_retain(error));
    emit->caps[1] = scr_box_new(SCR_BOX_F64);
    scr_box_set_f64(emit->caps[1], scr_box_get_f64(cb->caps[2]));
    scr_next_tick(emit);
  }
  scr_dyn_release(callback);
  scr_dyn_release(error);
}

static void scr_stdio_queue_write_error(ScrStdio *stream, ScrDyn *callback, int code) {
  if (!stream->write_error) {
    const char *name = code == EPIPE ? "EPIPE" : code == EBADF ? "EBADF" : "EIO";
    char message[64];
    int length = snprintf(message, sizeof message, "write %s", name);
    ScrStr *text = scr_str_new(message, (size_t)length);
    ScrError *error = scr_error_new(SCR_ERR_ERROR, text);
    scr_str_release(text);
    scr_error_set_code(error, name);
    stream->write_error = scr_dyn_from_error(error);
    scr_error_release(error);
  }
  ScrClosure *cb = scr_closure_new((void *)scr_stdio_write_failed, 3);
  cb->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(cb->caps[0], scr_dyn_retain(callback));
  cb->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(cb->caps[1], scr_dyn_retain(stream->write_error));
  cb->caps[2] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(cb->caps[2], stream->fd);
  scr_next_tick(cb);
}

static void scr_stdio_finish_read(void) {
  if (scr_stdin_read_eof && !scr_stdin_buffered && !scr_stdin_eof && !scr_stdin_destroyed)
    scr_stdin_finish(true);
}

/* process.stdin.read([size]) over the held input — the shared body of the
 * typed and the checked-dynamic calls. `all` is the no-argument form. A
 * size argument follows Node's coercion: Readable#read parses it with
 * parseInt, so it truncates toward zero, and a magnitude of 1e21 or more
 * stringifies to exponent form, which parses as +-1; NaN (undefined,
 * Infinity, -Infinity) reads everything held, and a non-positive result
 * reads nothing. A parsed size above the 1 GiB high-water mark throws
 * Node's ERR_OUT_OF_RANGE. Answers the chunk (+1), or NULL when nothing
 * can be taken yet — the stream then reads ahead to what the read wanted
 * (or Node's 64 KiB default) and fires 'readable' when it arrives. */
ScrBytes *scr_stdin_read_bytes(bool all, double size) {
  size_t available = scr_stdin_buffered;
  size_t wanted = available;
  if (!all) {
    if (!isnan(size) && !isinf(size)) {
      double n = fabs(size) >= 1e21 ? copysign(1.0, size) : trunc(size);
      if (n > 1073741824.0) {
        char message[96];
        int length = snprintf(message, sizeof message,
                              "The value of \"size\" is out of range. It must be <= 1GiB. Received %.0f", n);
        scr_throw_error_msg_code(SCR_ERR_RANGE, message, (size_t)length, "ERR_OUT_OF_RANGE");
        return NULL;
      }
      wanted = n <= 0 ? 0 : (size_t)n;
    }
  }
  if (scr_stdin_read_eof && wanted > available) wanted = available;
  if (wanted == 0 || wanted > available) {
    if (!scr_stdin_eof && !scr_stdin_destroyed) {
      scr_stdin_readable_need = true;
      scr_stdin_read_demand = wanted > 65536 ? wanted : 65536;
      if (scr_stdin_read_eof) scr_next_tick_raw(scr_stdio_finish_read);
    }
    return NULL;
  }
  ScrBytes *chunk = scr_stdin_take(wanted);
  bool rest = scr_stdin_buffered > 0;
  scr_stdin_read_demand = 65536;
  if (!rest && !scr_stdin_read_eof) scr_stdin_readable_need = true;
  scr_stdin_deliver(chunk);
  if (scr_stdin_read_eof && !rest) scr_next_tick_raw(scr_stdio_finish_read);
  return chunk;
}

static ScrDyn *scr_stdio_read(ScrDyn *size) {
  bool all = size->kind == SCR_DYN_UNDEF;
  if (!all && size->kind != SCR_DYN_NUM) return scr_stdio_refusal("read size");
  ScrBytes *chunk = scr_stdin_read_bytes(all, all ? 0.0 : size->v.num);
  if (!chunk) return scr_exc_pending() ? NULL : scr_dyn_new_null();
  ScrDyn *result = scr_dyn_new_chunk(chunk);
  scr_bytes_release(chunk);
  return result;
}

/* 'resize' on a TTY stdout/stderr: Node's tty.WriteStream listens for
 * SIGWINCH and emits 'resize' when the window size changed. The signal
 * listener does not keep the loop alive, and a non-TTY stream never
 * emits. */
static SCR_TL ScrDyn *scr_stdio_winch = NULL;

static void scr_stdio_resize_emit(ScrStdio *stream) {
  size_t n = stream->nresizes;
  if (n == 0) return;
  ScrDyn **snap = malloc(n * sizeof *snap);
  bool *once = malloc(n * sizeof *once);
  if (!snap || !once) scr_events_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = scr_dyn_retain(stream->resizes[i]);
    once[i] = stream->resize_once[i];
  }
  for (size_t i = 0; i < n; i++) {
    if (once[i]) {
      for (size_t j = 0; j < stream->nresizes; j++) {
        if (stream->resizes[j] == snap[i]) {
          scr_dyn_release(stream->resizes[j]);
          memmove(stream->resizes + j, stream->resizes + j + 1, (stream->nresizes - j - 1) * sizeof *stream->resizes);
          memmove(stream->resize_once + j, stream->resize_once + j + 1, (stream->nresizes - j - 1) * sizeof *stream->resize_once);
          stream->nresizes--;
          break;
        }
      }
    }
    if (!scr_exc_pending()) {
      scr_dyn_this_push(stream, SCR_DYNH_STDIO);
      ScrDyn *r = scr_dyn_call(snap[i], NULL, 0, "listener");
      scr_dyn_this_pop();
      scr_dyn_release(r);
    }
    scr_dyn_release(snap[i]);
  }
  free(snap);
  free(once);
}

static ScrDyn *scr_stdio_winch_fire(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  (void)cb; (void)args; (void)argc;
  for (int fd = 1; fd <= 2 && !scr_exc_pending(); fd++) {
    ScrStdio *stream = &scr_stdio_streams[fd];
    if (stream->nresizes == 0 || !scr_process_is_tty(fd)) continue;
    double columns = scr_process_columns(fd), rows = scr_process_rows(fd);
    if (columns == stream->columns && rows == stream->rows) continue;
    stream->columns = columns;
    stream->rows = rows;
    scr_stdio_resize_emit(stream);
  }
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

static void scr_stdio_resize_listener(ScrStdio *stream, ScrDyn *listener, bool remove, bool once) {
  if (remove) {
    for (size_t i = stream->nresizes; i > 0; i--) {
      if (scr_dyn_strict_eq(stream->resizes[i - 1], listener)) {
        scr_dyn_release(stream->resizes[i - 1]);
        memmove(stream->resizes + i - 1, stream->resizes + i, (stream->nresizes - i) * sizeof *stream->resizes);
        memmove(stream->resize_once + i - 1, stream->resize_once + i, (stream->nresizes - i) * sizeof *stream->resize_once);
        stream->nresizes--;
        break;
      }
    }
    /* The SIGWINCH handler exists for these listeners alone, so the last
     * one leaving unregisters it and releases it: a closed readline
     * interface must hold nothing when the program exits. */
    if (scr_stdio_winch != NULL && scr_stdio_streams[1].nresizes == 0 &&
        scr_stdio_streams[2].nresizes == 0) {
      ScrStr *winch = scr_str_new("SIGWINCH", 8);
      scr_signal_off(winch, scr_stdio_winch);
      scr_str_release(winch);
      scr_dyn_release(scr_stdio_winch);
      scr_stdio_winch = NULL;
    }
    return;
  }
  if (stream->nresizes == 0) {
    stream->columns = scr_process_columns(stream->fd);
    stream->rows = scr_process_rows(stream->fd);
  }
  stream->resizes = realloc(stream->resizes, (stream->nresizes + 1) * sizeof *stream->resizes);
  stream->resize_once = realloc(stream->resize_once, (stream->nresizes + 1) * sizeof *stream->resize_once);
  if (!stream->resizes || !stream->resize_once) scr_events_oom();
  stream->resizes[stream->nresizes] = scr_dyn_retain(listener);
  stream->resize_once[stream->nresizes++] = once;
#if !defined(_WIN32) && !defined(__wasi__)
  if (scr_stdio_winch == NULL && scr_context_is_main()) {
    ScrClosure *cb = scr_closure_new(NULL, 0);
    scr_stdio_winch = scr_dyn_new_func(cb, scr_stdio_winch_fire, 0, "", "refreshSize");
    ScrStr *name = scr_str_new("SIGWINCH", 8);
    scr_signal_on(name, scr_stdio_winch, false);
    scr_str_release(name);
  }
#endif
}

/* The static 'resize' registration: a compiled listener (moved in) is
 * boxed as a zero-argument function value for the stream's resize list, so
 * a later dynamic removeListener("resize", fn) matches the program's own
 * function. The listener runs with the stream as `this`, as Node calls it. */
static ScrDyn *scr_stdio_static_resize_adapter(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ((void (*)(ScrClosure *))cb->fn)(cb);
  return scr_dyn_retain(scr_dyn_undefined());
}

void scr_stdio_on_resize_static(double fd, ScrClosure *cb /*moves*/, bool once) {
  scr_stdio_registry_live = true;
  ScrStdio *stream = &scr_stdio_streams[fd == 2 ? 2 : 1];
  ScrDyn *listener = scr_dyn_new_func(cb, scr_stdio_static_resize_adapter, 0, "", "");
  scr_stdio_resize_listener(stream, listener, false, once);
  scr_dyn_release(listener);
}

/* 'close' on a process stream: Node's destroy() tears the stream down and
 * emits 'close' on a later tick, after the synchronous code that called it.
 * The listeners run once per stream, in registration order; a nullish
 * stream (no listeners) still records the teardown. */
static void scr_stdio_close_emit(ScrStdio *stream) {
  size_t n = stream->ncloses;
  if (n == 0) return;
  ScrDyn **snap = malloc(n * sizeof *snap);
  bool *once = malloc(n * sizeof *once);
  if (!snap || !once) scr_events_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = scr_dyn_retain(stream->closes[i]);
    once[i] = stream->close_once[i];
  }
  for (size_t i = 0; i < n; i++) {
    if (once[i]) {
      /* A once-listener leaves after it runs; on-listeners stay, so a
       * second destroy() emits again exactly as Node does. */
      for (size_t j = 0; j < stream->ncloses; j++) {
        /* The once flag matters: the same function may also be registered
         * with on(), and that persistent registration must stay. */
        if (stream->closes[j] == snap[i] && stream->close_once[j]) {
          scr_dyn_release(stream->closes[j]);
          memmove(stream->closes + j, stream->closes + j + 1, (stream->ncloses - j - 1) * sizeof *stream->closes);
          memmove(stream->close_once + j, stream->close_once + j + 1, (stream->ncloses - j - 1) * sizeof *stream->close_once);
          stream->ncloses--;
          break;
        }
      }
    }
    if (!scr_exc_pending()) {
      scr_dyn_this_push(stream, SCR_DYNH_STDIO);
      ScrDyn *r = scr_dyn_call(snap[i], NULL, 0, "listener");
      scr_dyn_this_pop();
      scr_dyn_release(r);
    }
    scr_dyn_release(snap[i]);
  }
  free(snap);
  free(once);
}

static void scr_stdio_close_tick(ScrClosure *cb) {
  int fd = (int)scr_box_get_f64(cb->caps[0]);
  if (fd >= 0 && fd < 3) scr_stdio_close_emit(&scr_stdio_streams[fd]);
}

static void scr_stdio_schedule_close(ScrStdio *stream) {
  /* Every destroy() emits 'close' on a later tick, like Node: the listeners
   * are read when the tick runs, so a registration that happens after
   * destroy still sees the event, and a second destroy() emits again. */
  stream->destroyed = true;
  ScrClosure *cb = scr_closure_new((void *)scr_stdio_close_tick, 1);
  cb->caps[0] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(cb->caps[0], (double)stream->fd);
  scr_next_tick(cb);
}

static void scr_stdio_close_listener(ScrStdio *stream, ScrDyn *listener, bool remove, bool once) {
  if (remove) {
    for (size_t i = stream->ncloses; i > 0; i--) {
      if (scr_dyn_strict_eq(stream->closes[i - 1], listener)) {
        scr_dyn_release(stream->closes[i - 1]);
        memmove(stream->closes + i - 1, stream->closes + i, (stream->ncloses - i) * sizeof *stream->closes);
        memmove(stream->close_once + i - 1, stream->close_once + i, (stream->ncloses - i) * sizeof *stream->close_once);
        stream->ncloses--;
        break;
      }
    }
    return;
  }
  stream->closes = realloc(stream->closes, (stream->ncloses + 1) * sizeof *stream->closes);
  stream->close_once = realloc(stream->close_once, (stream->ncloses + 1) * sizeof *stream->close_once);
  if (!stream->closes || !stream->close_once) scr_events_oom();
  stream->closes[stream->ncloses] = scr_dyn_retain(listener);
  stream->close_once[stream->ncloses++] = once;
}

/* The listener a readline terminal interface keeps on a process output:
 * a function value of the runtime's own, in the same list the program's
 * listeners use, so a resize fires them all in registration order. */
void scr_stdio_resize_listen(double fd, ScrDyn *listener, bool remove) {
  if (fd != 1 && fd != 2) return;
  scr_stdio_resize_listener(&scr_stdio_streams[fd == 2 ? 2 : 1], listener, remove, false);
}

/* stream.write(chunk[, encoding][, callback]) on a process output stream:
 * Node's Writable.write validation, then a synchronous descriptor write.
 * Returns +1 (true/false) or NULL with an exception pending.
 * scr_stdio_method and the dynamic-chunk entry point below share it. */
static ScrDyn *scr_stdio_write_call(ScrStdio *stream, ScrDyn *const *args, size_t argc) {
  ScrDyn *arg = argc ? args[0] : scr_dyn_undefined();
  ScrDyn *result = NULL;
  ScrDyn *encoding = argc > 1 ? args[1] : scr_dyn_undefined();
  ScrDyn *callback = argc > 2 ? args[2] : scr_dyn_undefined();
  if (encoding->kind == SCR_DYN_FUNC) { callback = encoding; encoding = scr_dyn_undefined(); }
  if (callback->kind != SCR_DYN_UNDEF && callback->kind != SCR_DYN_NULL && callback->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("cb", "of type function", callback);
    return NULL;
  }
  /* Node resolves the encoding before it looks at the chunk: a name that is
   * no Buffer encoding (in any ASCII case) throws ERR_UNKNOWN_ENCODING, for a
   * byte chunk too; an empty name is the default. */
  ScrStr *enc = NULL;
  if (encoding->kind == SCR_DYN_STR) {
    if (encoding->v.str->len > 0) {
      enc = scr_bytes_normalize_encoding(encoding->v.str);
      if (!enc) return NULL;
    }
  } else if (encoding->kind != SCR_DYN_UNDEF && encoding->kind != SCR_DYN_NULL) {
    return scr_stdio_refusal("write encoding");
  }
  if (arg->kind == SCR_DYN_NULL) {
    const char *m = "May not write null values to stream";
    scr_throw_error_msg_code(SCR_ERR_TYPE, m, strlen(m), "ERR_STREAM_NULL_VALUES");
    if (enc) scr_str_release(enc);
    return NULL;
  }
  if (arg->kind == SCR_DYN_BYTES && arg->v.bytes->elem != SCR_BYTES_U8) {
    if (enc) scr_str_release(enc);
    return scr_stdio_refusal("write of a typed array other than Uint8Array");
  }
  ScrBytes *bytes = NULL;
  if (arg->kind == SCR_DYN_STR) {
    if (!enc) enc = scr_str_new("utf8", 4);
    bytes = scr_bytes_from_str(arg->v.str, enc);
    scr_str_release(enc);
  } else if (arg->kind == SCR_DYN_BYTES && arg->v.bytes->elem == SCR_BYTES_U8) {
    if (enc) scr_str_release(enc);
    bytes = arg->v.bytes->shared ? scr_bytes_copy(arg->v.bytes) : scr_bytes_retain(arg->v.bytes);
  } else {
    if (enc) scr_str_release(enc);
    scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer, TypedArray, or DataView", arg);
    return NULL;
  }
  if (!bytes) return NULL;
  int error = scr_stdio_write_raw(stream->fd, bytes->data, bytes->len);
  scr_bytes_release(bytes);
  if (error) {
    scr_stdio_queue_write_error(stream, callback, error);
    return scr_dyn_new_bool(false);
  }
  if (callback->kind == SCR_DYN_FUNC) scr_next_tick(scr_stdio_callback(callback, (void *)scr_stdio_write_done));
  return scr_dyn_new_bool(true);
}

/* process.stdout.write(text) / process.stderr.write(text) at an untyped
 * call site: the one-string-argument form of the write method above,
 * without the dynamic call's receiver value, method read and chunk boxing.
 * A replaced write still receives the call, with the string as its only
 * argument and the stream as `this`; an unreplaced one reaches the
 * descriptor through scr_stdio_write_raw, whose chunk is the string's
 * UTF-8 with each lone surrogate as U+FFFD, exactly what
 * scr_bytes_from_str produced here. */
ScrDyn *scr_stdio_write_str_dyn(double fd, const ScrStr *data) {
  ScrStdio *stream = &scr_stdio_streams[fd == 2 ? 2 : 1];
  if (stream->write && !scr_dyn_strict_eq(stream->write, scr_stdio_methods[STDIO_WRITE])) {
    /* The replacement may assign process.stdout.write during its own call —
     * restoring the built-in method, for one — which releases the slot's
     * reference to the function that is running and to its captured
     * bindings. The call keeps its own until it returns. */
    ScrDyn *write = scr_dyn_retain(stream->write);
    ScrDyn *chunk = scr_dyn_new_str((ScrStr *)data);
    ScrDyn *self = scr_dyn_new_handle(stream, SCR_DYNH_STDIO);
    scr_dyn_this_push_dyn(self);
    ScrDyn *result = scr_dyn_call(write, &chunk, 1,
                                  stream->fd == 2 ? "process.stderr.write" : "process.stdout.write");
    scr_dyn_this_pop();
    scr_dyn_release(self);
    scr_dyn_release(chunk);
    scr_dyn_release(write);
    return result;
  }
  int error;
  if (__builtin_expect(scr_wtf8_any(), 0) && !data->ascii) {
    char *owned;
    const char *bytes = scr_str_utf8(data, &owned);
    error = scr_stdio_write_raw(stream->fd, bytes, data->len);
    scr_str_utf8_end(owned);
  } else {
    error = scr_stdio_write_raw(stream->fd, data->data, data->len);
  }
  if (error) {
    scr_stdio_queue_write_error(stream, scr_dyn_undefined(), error);
    return scr_dyn_new_bool(false);
  }
  return scr_dyn_new_bool(true);
}

static ScrDyn *scr_stdio_method(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  int method = (int)scr_box_get_f64(cb->caps[0]);
  ScrDyn *self = scr_dyn_this_get();
  if (self->kind != SCR_DYN_HANDLE || self->v.handle.tag != SCR_DYNH_STDIO) {
    scr_dyn_release(self);
    return scr_stdio_refusal("method receiver");
  }
  ScrStdio *stream = self->v.handle.ptr;
  ScrDyn *arg = argc ? args[0] : scr_dyn_undefined();
  ScrDyn *result = NULL;
  if (method == STDIO_WINDOW_SIZE && stream->fd != 0) {
    result = scr_dyn_new_arr();
    ScrDyn *columns = scr_dyn_new_num(scr_process_columns(stream->fd));
    ScrDyn *rows = scr_dyn_new_num(scr_process_rows(stream->fd));
    scr_dyn_arr_push(result, columns);
    scr_dyn_arr_push(result, rows);
  } else if (method == STDIO_WRITE && stream->fd != 0) {
    result = scr_stdio_write_call(stream, args, argc);
  } else if (method == STDIO_ON || method == STDIO_ONCE || method == STDIO_OFF) {
    ScrDyn *listener = argc > 1 ? args[1] : scr_dyn_undefined();
    if (listener->kind != SCR_DYN_FUNC) {
      scr_dyn_arg_type_fail("listener", "of type function", listener);
      goto done;
    }
    const char *event = arg->kind == SCR_DYN_STR ? arg->v.str->data : "";
    bool data = arg->kind == SCR_DYN_STR && arg->v.str->len == 4 && memcmp(event, "data", 4) == 0;
    bool end = arg->kind == SCR_DYN_STR && arg->v.str->len == 3 && memcmp(event, "end", 3) == 0;
    bool error = arg->kind == SCR_DYN_STR && arg->v.str->len == 5 && memcmp(event, "error", 5) == 0;
    bool readable = stream->fd == 0 && arg->kind == SCR_DYN_STR && arg->v.str->len == 8 &&
                    memcmp(event, "readable", 8) == 0;
    bool resize = stream->fd != 0 && arg->kind == SCR_DYN_STR && arg->v.str->len == 6 &&
                  memcmp(event, "resize", 6) == 0;
    bool close = arg->kind == SCR_DYN_STR && arg->v.str->len == 5 && memcmp(event, "close", 5) == 0;
    if ((!data && !end && !error && !readable && !resize && !close) ||
        (stream->fd != 0 && !error && !resize && !close)) {
      result = scr_stdio_refusal("event");
      goto done;
    }
    bool remove = method == STDIO_OFF, once = method == STDIO_ONCE;
    if (close) {
      scr_stdio_close_listener(stream, listener, remove, once);
    } else if (resize) {
      scr_stdio_resize_listener(stream, listener, remove, once);
    } else if (stream->fd == 0) {
      if (!remove) {
        if (data)
          scr_stdin_add_data(scr_stdio_callback(listener, (void *)scr_stdio_data), scr_stdio_data,
                             scr_stdio_data_text, SCR_STDIN_DATA_DYN, once);
        if (end) scr_stdin_on_end(scr_stdio_callback(listener, (void *)scr_stdio_end), once);
        if (readable) scr_stdin_on_readable(scr_stdio_callback(listener, (void *)scr_stdio_readable), once);
        if (error) scr_stdin_on_error(scr_stdio_callback(listener, (void *)scr_stdio_error), scr_stdio_error, once);
      } else {
#define REMOVE_STDIO_LISTENER(list, count, fire) \
        for (size_t i = count; i > 0; i--) { \
          if (scr_stdio_matches(list[i - 1].cb, (void *)fire, listener)) { \
            scr_closure_release(list[i - 1].cb); \
            memmove(list + i - 1, list + i, (count - i) * sizeof *list); \
            count--; break; \
          } \
        }
        if (data) { REMOVE_STDIO_LISTENER(scr_stdin_data, scr_stdin_ndata, scr_stdio_data); }
        if (end) { REMOVE_STDIO_LISTENER(scr_stdin_end, scr_stdin_nend, scr_stdio_end); }
        if (readable) { REMOVE_STDIO_LISTENER(scr_stdin_readable, scr_stdin_nreadable, scr_stdio_readable); }
        if (error) { REMOVE_STDIO_LISTENER(scr_stdin_err, scr_stdin_nerr, scr_stdio_error); }
#undef REMOVE_STDIO_LISTENER
      }
    } else if (remove) {
      for (size_t i = stream->nerrors; i > 0; i--) {
        if (scr_dyn_strict_eq(stream->errors[i - 1], listener)) {
          scr_dyn_release(stream->errors[i - 1]);
          memmove(stream->errors + i - 1, stream->errors + i, (stream->nerrors - i) * sizeof *stream->errors);
          memmove(stream->error_once + i - 1, stream->error_once + i, (stream->nerrors - i) * sizeof *stream->error_once);
          stream->nerrors--; break;
        }
      }
    } else {
      stream->errors = realloc(stream->errors, (stream->nerrors + 1) * sizeof *stream->errors);
      stream->error_once = realloc(stream->error_once, (stream->nerrors + 1) * sizeof *stream->error_once);
      if (!stream->errors || !stream->error_once) scr_events_oom();
      stream->errors[stream->nerrors] = scr_dyn_retain(listener);
      stream->error_once[stream->nerrors++] = once;
    }
    result = scr_dyn_retain(self);
  } else if (stream->fd == 0 && (method == STDIO_PAUSE || method == STDIO_RESUME)) {
    if (method == STDIO_PAUSE) scr_stdin_pause();
    else scr_stdin_resume();
    result = scr_dyn_retain(self);
  } else if (stream->fd == 0 && (method == STDIO_REF || method == STDIO_UNREF)) {
    /* Node answers `this`; the dynamic call hands the receiver back. */
    if (method == STDIO_REF) scr_stdin_ref();
    else scr_stdin_unref();
    result = scr_dyn_retain(self);
  } else if (stream->fd == 0 && method == STDIO_IS_PAUSED) {
    result = scr_dyn_new_bool(scr_stdin_is_paused());
  } else if (stream->fd == 0 && method == STDIO_READ) {
    result = scr_stdio_read(arg);
  } else if (stream->fd == 0 && method == STDIO_RAW) {
    scr_process_stdin_set_raw_mode_value(arg);
    if (!scr_exc_pending()) result = scr_dyn_retain(self);
  } else if (stream->fd == 0 && method == STDIO_SET_ENCODING) {
    ScrStr *enc = scr_strdec_encoding(arg);
    if (enc) {
      scr_stdin_set_encoding(enc);
      scr_str_release(enc);
      result = scr_dyn_retain(self);
    }
  } else if (method == STDIO_DESTROY && argc == 0) {
    /* Node's destroy() on stdout/stderr tears the stream down and emits
     * 'close' later; writes that follow still reach the descriptor. */
    if (stream->fd == 0) scr_stdin_destroy();
    scr_stdio_schedule_close(stream);
    result = scr_dyn_retain(self);
  } else result = scr_stdio_refusal(scr_stdio_names[method]);
done:
  scr_dyn_release(self);
  return result;
}

static ScrDyn *scr_stdio_get(void *ptr, const char *key, size_t length) {
  ScrStdio *stream = ptr;
  if (length == 2 && memcmp(key, "fd", 2) == 0)
    return stream->report_fd ? scr_dyn_new_num(stream->fd) : scr_dyn_retain(scr_dyn_undefined());
  if (length == 5 && memcmp(key, "isTTY", 5) == 0)
    return scr_process_is_tty(stream->fd) ? scr_dyn_new_bool(true) : scr_dyn_retain(scr_dyn_undefined());
  if ((length == 7 && memcmp(key, "columns", 7) == 0) || (length == 4 && memcmp(key, "rows", 4) == 0)) {
    double dimension = stream->fd == 0 ? -1 : length == 7 ? scr_process_columns(stream->fd) : scr_process_rows(stream->fd);
    return dimension < 0 ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_num(dimension);
  }
  if (stream->fd == 0 && length == 14 && memcmp(key, "readableLength", 14) == 0)
    return scr_dyn_new_num(scr_stdin_readable_length());
  if (stream->fd == 0 && length == 5 && memcmp(key, "isRaw", 5) == 0)
    return scr_process_is_tty(0) ? scr_dyn_new_bool(scr_process_stdin_raw()) : scr_dyn_retain(scr_dyn_undefined());
  if (stream->fd == 0 && length == 7 && memcmp(key, "rawMode", 7) == 0) {
    double mode = scr_process_stdin_raw_mode();
    if (mode < 0) return scr_dyn_retain(scr_dyn_undefined());
    if (mode == SCR_STDIN_MODE_COOKED) return scr_dyn_new_bool(false);
    ScrStr *name = scr_process_stdin_raw_mode_name();
    ScrDyn *boxed = scr_dyn_new_str(name);
    scr_str_release(name);
    return boxed;
  }
  /* Node's special stdout/stderr streams answer destroyed=false even after
   * destroy() (the stdin socket flips its own flag). */
  if (length == 9 && memcmp(key, "destroyed", 9) == 0)
    return scr_dyn_new_bool(stream->fd == 0 && scr_stdin_destroyed);
  if (length == 3 && memcmp(key, "off", 3) == 0) return scr_dyn_retain(scr_stdio_methods[STDIO_OFF]);
  if (length == 11 && memcmp(key, "addListener", 11) == 0) return scr_dyn_retain(scr_stdio_methods[STDIO_ON]);
  for (int i = 0; i < STDIO_METHOD_COUNT; i++) {
    if (strlen(scr_stdio_names[i]) != length || memcmp(key, scr_stdio_names[i], length) != 0) continue;
    if (i == STDIO_WINDOW_SIZE) return stream->fd != 0 && scr_process_is_tty(stream->fd) ? scr_dyn_retain(scr_stdio_methods[i]) : NULL;
    if (i == STDIO_WRITE) return stream->fd == 0 ? NULL : scr_dyn_retain(stream->write ? stream->write : scr_stdio_methods[i]);
    if (i == STDIO_RAW && !scr_process_is_tty(stream->fd)) return NULL;
    /* stdout/stderr serve destroy() too: Node's destroy tears the stream
     * down and emits 'close' on a later tick (the write path is unchanged,
     * as in Node 24). */
    if (i >= STDIO_PAUSE && stream->fd != 0 && i != STDIO_DESTROY)
      return scr_stdio_refusal(scr_stdio_names[i]);
    return scr_dyn_retain(scr_stdio_methods[i]);
  }
#ifdef SCR_TTY_COLORS
  /* tty.WriteStream's getColorDepth and hasColors (scr_tty_colors.c), in the
   * build a program that names them selects: like getWindowSize, a stream
   * that is no terminal is a net.Socket or a file stream in Node and has
   * neither. */
  if (stream->fd != 0 && scr_process_is_tty(stream->fd)) return scr_tty_colors_method(key, length);
#endif
  return NULL;
}

static bool scr_stdio_set(void *ptr, const char *key, size_t length, const ScrDyn *value) {
  ScrStdio *stream = ptr;
  if (stream->fd == 0 || length != 5 || memcmp(key, "write", 5) != 0) return false;
  ScrDyn *old = stream->write;
  stream->write = scr_dyn_retain((ScrDyn *)value);
  scr_dyn_release(old);
  return true;
}

static ScrDyn *scr_stdio_invoke(void *ptr, ScrDyn *self, const char *name,
                               ScrDyn *const *args, size_t argc, const char *what) {
  ScrDyn *fn = scr_stdio_get(ptr, name, strlen(name));
  if (scr_exc_pending()) return NULL;
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(fn ? fn : scr_dyn_undefined(), args, argc, what);
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  return result;
}

/* Node's console error handler for a stream write (createWriteErrorHandler):
 * console swallows write errors, so it ignores its argument. */
static ScrDyn *scr_stdio_console_error_handler(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  (void)cb; (void)args; (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

static SCR_TL ScrDyn *scr_stdio_console_handler = NULL;

static bool scr_stdio_intercept(int fd, const void *data, size_t length, int flags) {
  ScrStdio *stream = &scr_stdio_streams[fd == 2 ? 2 : 1];
  if (!stream->write || scr_dyn_strict_eq(stream->write, scr_stdio_methods[STDIO_WRITE])) {
    bool wide = (flags & SCR_STDIO_HOOK_WIDE) != 0;
    char *owned = NULL;
    if (wide && scr_wtf8_find_surrogate(data, length)) {
      owned = malloc(length ? length : 1);
      if (!owned) scr_trap("scriptc: out of memory\n");
      memcpy(owned, data, length);
      scr_wtf8_to_utf8(owned, length);
      data = owned;
    }
    (void)scr_stdio_write_raw(fd, data, length);
    free(owned);
    return true;
  }
  ScrDyn *chunk;
  if (flags & SCR_STDIO_HOOK_BYTES) {
    /* Always a Buffer: a write from a 'data' listener of a stream with an
     * encoding set is still the bytes it was given. */
    ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)length);
    memcpy(b->data, data, length);
    b->is_buffer = true;
    chunk = scr_dyn_new_bytes(b);
    scr_bytes_release(b);
  } else {
    ScrStr *text = scr_str_new(data, length);
    chunk = scr_dyn_new_str(text);
    scr_str_release(text);
  }
  ScrDyn *argv[2] = {chunk, scr_stdio_console_handler};
  size_t argc = (flags & SCR_STDIO_HOOK_CONSOLE) ? 2 : 1;
  scr_dyn_this_push(stream, SCR_DYNH_STDIO);
  ScrDyn *fn = scr_dyn_retain(stream->write);
  ScrDyn *result = scr_dyn_call(fn, argv, argc, "write");
  scr_dyn_release(fn);
  scr_dyn_this_pop();
  bool accepted = result && scr_dyn_truthy(result);
  scr_dyn_release(result);
  scr_dyn_release(chunk);
  return accepted;
}

static void scr_stdio_cleanup(void) {
  scr_stdio_write_hook = NULL;
#ifdef SCR_TTY_COLORS
  scr_tty_colors_cleanup();
#endif
  for (int i = 0; i < 3 + (int)scr_stdio_extra_count; i++) {
    ScrStdio *stream = i < 3 ? &scr_stdio_streams[i] : scr_stdio_extras[i - 3];
    scr_weak_dispose_inline(stream);
    scr_dyn_release(stream->write);
    stream->write = NULL;
    scr_dyn_release(stream->write_error);
    stream->write_error = NULL;
    for (size_t j = 0; j < stream->nerrors; j++) scr_dyn_release(stream->errors[j]);
    free(stream->errors); free(stream->error_once);
    stream->errors = NULL; stream->error_once = NULL; stream->nerrors = 0;
    for (size_t j = 0; j < stream->nresizes; j++) scr_dyn_release(stream->resizes[j]);
    free(stream->resizes); free(stream->resize_once);
    stream->resizes = NULL; stream->resize_once = NULL; stream->nresizes = 0;
    for (size_t j = 0; j < stream->ncloses; j++) scr_dyn_release(stream->closes[j]);
    free(stream->closes); free(stream->close_once);
    stream->closes = NULL; stream->close_once = NULL; stream->ncloses = 0;
    stream->destroyed = false;
  }
  for (size_t i = 0; i < scr_stdio_extra_count; i++) free(scr_stdio_extras[i]);
  free(scr_stdio_extras);
  scr_stdio_extras = NULL;
  scr_stdio_extra_count = 0;
  scr_dyn_release(scr_stdio_winch);
  scr_stdio_winch = NULL;
  for (int i = 0; i < STDIO_METHOD_COUNT; i++) {
    scr_dyn_release(scr_stdio_methods[i]);
    scr_stdio_methods[i] = NULL;
  }
  scr_dyn_release(scr_stdio_console_handler);
  scr_stdio_console_handler = NULL;
  scr_stdio_initialized = false;
  scr_stdio_registry_live = false;
}

static void *scr_stdio_retain(void *ptr) { return ptr; }
static void scr_stdio_release(void *ptr) { (void)ptr; }

ScrDyn *scr_process_stdio(double fd) {
  if (!scr_stdio_initialized) {
    scr_stdio_initialized = true;
    static const ScrDynHandleOps ops = {
      .cls = "ProcessStream", .retain = scr_stdio_retain, .release = scr_stdio_release,
      .get = scr_stdio_get, .set = scr_stdio_set, .invoke = scr_stdio_invoke,
    };
    scr_dyn_handle_install(SCR_DYNH_STDIO, &ops);
    for (int i = 0; i < STDIO_METHOD_COUNT; i++) {
      ScrClosure *cb = scr_closure_new(NULL, 1);
      cb->caps[0] = scr_box_new(SCR_BOX_F64);
      scr_box_set_f64(cb->caps[0], i);
      // Node's process.stdout.write is an anonymous (bound) function:
      // .name is "" there, while the other stream methods carry their names.
      scr_stdio_methods[i] = scr_dyn_new_func(
          cb, scr_stdio_method,
          i == STDIO_WRITE ? 3 : (i == STDIO_REF || i == STDIO_UNREF) ? 0 : 1, "",
          i == STDIO_WRITE ? "" : scr_stdio_names[i]);
    }
    scr_stdio_console_handler = scr_dyn_new_func(scr_closure_new(NULL, 0), scr_stdio_console_error_handler, 1, "", "");
    scr_stdio_write_hook = scr_stdio_intercept;
  }
  return scr_dyn_new_handle(scr_stdio_stream_for(fd), SCR_DYNH_STDIO);
}

bool scr_dyn_process_stdio_is(const ScrDyn *value) {
  return value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_STDIO;
}

double scr_dyn_process_stdio_fd(const ScrDyn *value, const ScrDynPath *path) {
  ScrStdio *stream = scr_dyn_handle_unbox(value, SCR_DYNH_STDIO, path, "ProcessStream");
  return stream ? stream->fd : 0;
}

/* process.stdout/stderr.write(chunk) with a run-time chunk: the stream
 * method's own validation and write, without creating the stream value
 * or installing the write hook. A replaced write receives the call, with
 * the chunk as its only argument and the stream as `this`, as in
 * scr_stdio_write_str_dyn: the call site cannot know that nothing replaced
 * it (a replacement through an alias, or one a Node island installed).
 * False with an exception pending when the chunk is invalid or the
 * replacement threw. */
bool scr_process_stdio_write_dyn(double fd, ScrDyn *chunk) {
  ScrStdio *stream = &scr_stdio_streams[fd == 2 ? 2 : 1];
  ScrDyn *result;
  if (stream->write && !scr_dyn_strict_eq(stream->write, scr_stdio_methods[STDIO_WRITE])) {
    /* The call keeps the replacement alive: it may restore the stream. */
    ScrDyn *write = scr_dyn_retain(stream->write);
    ScrDyn *self = scr_dyn_new_handle(stream, SCR_DYNH_STDIO);
    scr_dyn_this_push_dyn(self);
    result = scr_dyn_call(write, &chunk, 1,
                          stream->fd == 2 ? "process.stderr.write" : "process.stdout.write");
    scr_dyn_this_pop();
    scr_dyn_release(self);
    scr_dyn_release(write);
  } else {
    result = scr_stdio_write_call(stream, &chunk, 1);
  }
  if (!result) return false;
  bool accepted = scr_dyn_truthy(result);
  scr_dyn_release(result);
  return accepted;
}

/* ── the process 'exit' event ─────────────────────────────────────────
 * Listeners run SYNCHRONOUSLY when the process exits: at the end of a
 * normal run (the unit's atexit, registered by scr_events_install after
 * scr_init's hooks, so it runs BEFORE the RC audit/flush by LIFO) and
 * inside process.exit() (scr_lib.c calls through scr_process_exit_hook
 * before its deliberate _Exit — Node runs 'exit' listeners on explicit
 * exits too). The code argument: process.exit's real code on that path;
 * on the atexit path the hint kept in scr_async.c — 0 unless the
 * uncaught-exception or unhandled-rejection reporters marked the run as
 * failing (they set 1 exactly when main returns 1). Signal deaths skip
 * Node's 'exit' event alike. `once` and `off` follow the signal
 * registry's rules; anything a listener schedules can never run (the
 * loop is gone), exactly Node's contract. */

typedef struct {
  ScrClosure *cb; /* owned */
  void (*fn)(ScrClosure *cb, double code); /* adapter: 0-param or (code) */
  bool once;
  uint32_t island; /* nonzero: island code's listener (cb and fn NULL) */
} ScrExitListener;

static SCR_TL ScrExitListener *scr_exit_ls = NULL;
static SCR_TL size_t scr_exit_n = 0, scr_exit_cap = 0;
static SCR_TL bool scr_exit_ran = false;

void scr_run_exit_listeners(double code) {
  if (scr_exit_ran) return; /* process.exit inside a listener: no recursion */
  scr_exit_ran = true;
  scr_process_in_exit = true; /* process._exiting — Node's flag */
  if (scr_island_emit != NULL && scr_context_is_main()) {
    /* Island code's process._exiting too, before any listener runs (a no-op
     * until Node is loaded; listener 0 names none). Node runs on the main
     * thread only: a worker thread's exit is not the process's. The hook is
     * set only in a program that links the island units. */
    ScrStr *exit_name = scr_str_new("exit", 4);
    scr_island_emit(SCR_EVENTS_ISLAND_EXIT, 0, exit_name, (int)code);
    scr_str_release(exit_name);
  }
  /* Node's emitter clones the listener list before emitting. A listener
   * that unregisters another — the finalizer registry's own 'exit'
   * listener does, when its last pending ref is unregistered from inside
   * the drain — must not shift the list under this walk: the removed
   * listener still runs this time, and the listeners after it are not
   * skipped. The snapshot holds its own closure references for the same
   * reason. */
  size_t n = scr_exit_n;
  ScrExitListener *snap = n > 0 ? malloc(n * sizeof *snap) : NULL;
  if (n > 0 && snap == NULL) scr_events_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = scr_exit_ls[i];
    if (snap[i].cb != NULL) snap[i].cb = scr_closure_retain(snap[i].cb);
  }
  for (size_t i = 0; i < n; i++) {
#ifdef SCR_WORKERS
    if (scr_context_stopping()) break;
#endif
    if (snap[i].island != 0 && scr_island_emit != NULL) {
      ScrStr *exit_name = scr_str_new("exit", 4);
      scr_island_emit(SCR_EVENTS_ISLAND_EXIT, snap[i].island, exit_name, (int)code);
      scr_str_release(exit_name);
    } else {
      snap[i].fn(snap[i].cb, code);
    }
#ifdef SCR_WORKERS
    /* The listener may have unwound for a stop request (checkpoint installs
     * the sentinel its cell may not show yet). */
    if (scr_context_checkpoint()) break;
#endif
    if (scr_exc_pending()) {
      /* Node: a throw in an 'exit' listener is reported and the process
       * leaves with the code it was already leaving with — process.exitCode
       * when the program set one (0 included), else 1 (unset reads as
       * undefined and an abnormal termination is 1). The remaining
       * listeners do not run. */
      int status = (int)code;
      if (status == 0 && !scr_process_has_exit_code()) status = 1;
      scr_exc_print_uncaught();
      scr_stdout_settle();
      fflush(stdout);
#ifdef SCR_WORKERS
      if (!scr_context_is_main()) { scr_context_stop(status); break; }
#endif
      _Exit(status);
    }
  }
  /* The snapshot's own references, then whatever the registry still
   * holds: a listener that unregistered itself (or another) during the
   * emission already released that entry. */
  for (size_t i = 0; i < n; i++) {
    if (snap[i].cb != NULL) scr_closure_release(snap[i].cb);
  }
  free(snap);
  for (size_t i = 0; i < scr_exit_n; i++) {
    if (scr_exit_ls[i].cb == NULL) continue;
    scr_closure_release(scr_exit_ls[i].cb);
  }
  free(scr_exit_ls);
  scr_exit_ls = NULL;
  scr_exit_n = scr_exit_cap = 0;
  /* Ticks the listeners enqueued never run (Node drops the queue at
   * exit) — release them here or the RC audit counts them as leaks (the
   * loop's own teardown already ran, before these listeners). */
  scr_nticks_teardown();
}

void scr_process_on_exit(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, double),
                          bool once) {
  if (scr_exit_ran) {
    scr_closure_release(cb);
    return;
  }
  if (scr_exit_n == scr_exit_cap) {
    scr_exit_cap = scr_exit_cap ? scr_exit_cap * 2 : 2;
    scr_exit_ls = realloc(scr_exit_ls, scr_exit_cap * sizeof *scr_exit_ls);
    if (!scr_exit_ls) scr_events_oom();
  }
  scr_exit_ls[scr_exit_n].cb = cb;
  scr_exit_ls[scr_exit_n].fn = fn;
  scr_exit_ls[scr_exit_n].once = once;
  scr_exit_ls[scr_exit_n].island = 0;
  scr_exit_n++;
}

/* process.stdin.isRaw: the raw-mode flag of a TTY stdin (1/0); a
 * pipe-backed stdin has no such flag and answers Node's undefined, which
 * the emitter's union construction spells -1. */
double scr_process_stdin_is_raw(void) {
  if (!scr_context_is_main()) return -1;
  if (!scr_process_is_tty(0)) return -1;
  return scr_process_stdin_raw() ? 1.0 : 0.0;
}

/* process.prependListener("exit", cb): the same listener in FRONT of the
 * registry's existing entries (Node's EventEmitter order). The append path
 * above registers it and the new entry then moves to the front, so the two
 * share one registration; a registry already swept at exit released the
 * closure and left the list empty, and nothing moves. */
void scr_process_prepend_exit(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, double)) {
  size_t before = scr_exit_n;
  scr_process_on_exit(cb, fn, false);
  if (scr_exit_n != before + 1) return;
  ScrExitListener entry = scr_exit_ls[scr_exit_n - 1];
  memmove(scr_exit_ls + 1, scr_exit_ls, (scr_exit_n - 1) * sizeof *scr_exit_ls);
  scr_exit_ls[0] = entry;
}

/* Island code's 'exit' listeners, at their registration position among
 * the program's own. */
void scr_process_on_exit_island(uint32_t island) {
  if (scr_exit_ran) return;
  if (scr_exit_n == scr_exit_cap) {
    scr_exit_cap = scr_exit_cap ? scr_exit_cap * 2 : 2;
    scr_exit_ls = realloc(scr_exit_ls, scr_exit_cap * sizeof *scr_exit_ls);
    if (!scr_exit_ls) scr_events_oom();
  }
  scr_exit_ls[scr_exit_n] = (ScrExitListener){NULL, NULL, false, island};
  scr_exit_n++;
}

void scr_process_off_exit_island(uint32_t island) {
  if (scr_exit_ran) return;
  for (size_t i = 0; i < scr_exit_n; i++) {
    if (scr_exit_ls[i].island == island) {
      memmove(scr_exit_ls + i, scr_exit_ls + i + 1, (scr_exit_n - i - 1) * sizeof *scr_exit_ls);
      scr_exit_n--;
      return;
    }
  }
}

void scr_process_off_exit(ScrClosure *cb /*borrowed*/) {
  for (size_t i = 0; i < scr_exit_n; i++) {
    if (scr_exit_ls[i].cb == NULL) continue;
    if (scr_closure_identity_equal(scr_exit_ls[i].cb, cb)) {
      scr_closure_release(scr_exit_ls[i].cb);
      memmove(scr_exit_ls + i, scr_exit_ls + i + 1, (scr_exit_n - i - 1) * sizeof *scr_exit_ls);
      scr_exit_n--;
      return;
    }
  }
}

/* The runtime-provided exit listener adapters (the code is a plain
 * double — no program types needed). */
void scr_exit_thunk0(ScrClosure *cb, double code) {
  (void)code;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}
void scr_exit_thunk_code(ScrClosure *cb, double code) {
  ((void (*)(ScrClosure *, double))cb->fn)(cb, code);
}

/* ── the process 'beforeExit' event ───────────────────────────────────
 * Emitted by the loop each time it runs out of ref'd work (scr_async.c
 * calls through scr_process_before_exit_hook), with process.exitCode as
 * the argument — 0 while unset, exactly Node's integer. Node re-enters
 * the loop when the listeners scheduled more work and emits again at the
 * next exhaustion; a listener that schedules only nextTicks or microtasks
 * does not cause another emission (they run in the emit's own checkpoint,
 * then the loop's liveness test still fails). `once` entries leave the
 * registry before their callback runs (Node's onceWrapper), and the
 * emission walks a snapshot of the list (EventEmitter clones a
 * multi-listener list), so one an earlier listener removed still runs
 * this time while one added now waits for the next exhaustion. A throwing
 * listener leaves its exception pending for the loop's ordinary uncaught
 * path, exactly a macrotask throw. Each thread's loop emits it, as in
 * Node: a worker that registers a listener sees one emission when its own
 * loop runs dry. */

typedef struct {
  ScrClosure *cb; /* owned */
  void (*fn)(ScrClosure *cb, double code); /* adapter: 0-param or (code) */
  bool once;
} ScrBeforeExitListener;

static SCR_TL ScrBeforeExitListener *scr_bx_ls = NULL;
static SCR_TL size_t scr_bx_n = 0, scr_bx_cap = 0;

/* Hands the closure reference of entry i to the caller (for an `off` or a
 * fired `once` entry). */
static ScrClosure *scr_bx_take(size_t i) {
  ScrClosure *cb = scr_bx_ls[i].cb;
  memmove(scr_bx_ls + i, scr_bx_ls + i + 1, (scr_bx_n - i - 1) * sizeof *scr_bx_ls);
  scr_bx_n--;
  return cb;
}

/* Listeners a program leaves registered at exit are Node-legitimate (the
 * event simply never fires again); release them with the rest of the
 * unit's exit-time cleanup or the RC audit counts them as leaks. */
static void scr_bx_drop(void) {
  for (size_t i = 0; i < scr_bx_n; i++) {
    if (scr_bx_ls[i].cb != NULL) scr_closure_release(scr_bx_ls[i].cb);
  }
  free(scr_bx_ls);
  scr_bx_ls = NULL;
  scr_bx_n = scr_bx_cap = 0;
}

bool scr_run_before_exit_listeners(double code) {
  if (scr_bx_n == 0) return false;
  size_t n = scr_bx_n;
  ScrBeforeExitListener *snap = malloc(n * sizeof *snap);
  if (!snap) scr_events_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = scr_bx_ls[i];
    snap[i].cb = scr_closure_retain(scr_bx_ls[i].cb);
  }
  for (size_t i = 0; i < n; i++) {
    if (snap[i].once) {
      /* The wrapper drops itself first, so a listener re-added by this
       * callback survives and an `off` from it finds the entry gone. The
       * snapshot still calls it (EventEmitter's cloned list), holding its
       * own reference. */
      for (size_t j = 0; j < scr_bx_n; j++) {
        if (scr_bx_ls[j].once && scr_bx_ls[j].cb != NULL &&
            scr_closure_identity_equal(scr_bx_ls[j].cb, snap[i].cb)) {
          scr_closure_release(scr_bx_take(j));
          break;
        }
      }
    }
    snap[i].fn(snap[i].cb, code);
    if (scr_exc_pending()) break; /* the loop reports it as a macrotask throw */
  }
  for (size_t i = 0; i < n; i++) scr_closure_release(snap[i].cb);
  free(snap);
  return true;
}

void scr_process_on_before_exit(ScrClosure *cb /*moves*/,
                                void (*fn)(ScrClosure *, double), bool once) {
  if (scr_bx_n == scr_bx_cap) {
    scr_bx_cap = scr_bx_cap ? scr_bx_cap * 2 : 2;
    ScrBeforeExitListener *grown = realloc(scr_bx_ls, scr_bx_cap * sizeof *scr_bx_ls);
    if (!grown) scr_events_oom();
    scr_bx_ls = grown;
  }
  scr_bx_ls[scr_bx_n++] = (ScrBeforeExitListener){cb, fn, once};
}

/* process.prependListener("beforeExit", cb): the same listener in FRONT
 * of the registry's existing entries, Node's EventEmitter order. */
void scr_process_prepend_before_exit(ScrClosure *cb /*moves*/,
                                     void (*fn)(ScrClosure *, double)) {
  size_t before = scr_bx_n;
  scr_process_on_before_exit(cb, fn, false);
  if (scr_bx_n != before + 1) return;
  ScrBeforeExitListener entry = scr_bx_ls[scr_bx_n - 1];
  memmove(scr_bx_ls + 1, scr_bx_ls, (scr_bx_n - 1) * sizeof *scr_bx_ls);
  scr_bx_ls[0] = entry;
}

void scr_process_off_before_exit(ScrClosure *cb /*borrowed*/) {
  for (size_t i = 0; i < scr_bx_n; i++) {
    if (scr_bx_ls[i].cb == NULL) continue;
    if (scr_closure_identity_equal(scr_bx_ls[i].cb, cb)) {
      scr_closure_release(scr_bx_take(i));
      return;
    }
  }
}

/* ── process.finalization ─────────────────────────────────────────────
 * register/registerBeforeExit/unregister: the program hands an object and a
 * callback to run when the process exits (or, for the second, at each
 * 'beforeExit' emission). Node keeps the pairs in two Sets of WeakRefs and
 * installs its own process listener the first time a set gains an entry, so
 * the callbacks run at their registration position among the program's own
 * listeners; a new registration made from inside a callback runs in the same
 * drain (both drains walk until empty), and unregister drops by object
 * identity. The node:internal/process/finalization source behind these
 * rules is short enough to reproduce faithfully:
 *
 *  - register/registerBeforeExit validate the object Node's validateObject
 *    does (any non-null non-array object, including functions) and do NOT
 *    validate the callback — Node calls it at exit time, so a non-function
 *    callback throws its "fn is not a function" there.
 *  - unregister warns even when it does nothing, answers early (undefined)
 *    while no registration exists, and otherwise renders V8's plain
 *    TypeError for a token that is not an object, function or symbol
 *    ("Invalid unregisterToken ('null')" and friends).
 *  - the three methods each report one ExperimentalWarning per feature.
 *
 * Divergence (SEMANTICS.md): the refs are strong. RC keeps the object alive
 * until the program drops it, where V8 would finalize it whenever it gets
 * around to it — at latest at exit either way, so every callback the event
 * lists still run every time. */

typedef struct {
  ScrDyn *ref; /* owned */
  ScrDyn *cb; /* owned; may be a non-function (validated at fire time) */
} ScrFinEntry;

static SCR_TL ScrFinEntry *scr_fin_exit_ls = NULL;
static SCR_TL size_t scr_fin_exit_n = 0, scr_fin_exit_cap = 0;
static SCR_TL ScrFinEntry *scr_fin_bx_ls = NULL;
static SCR_TL size_t scr_fin_bx_n = 0, scr_fin_bx_cap = 0;
/* The process listeners the first registration installed (Node's install). */
static SCR_TL ScrClosure *scr_fin_exit_cb = NULL;
static SCR_TL ScrClosure *scr_fin_bx_cb = NULL;
static SCR_TL ScrDyn *scr_fin_object = NULL;
static SCR_TL bool scr_fin_warned_register = false;
static SCR_TL bool scr_fin_warned_before_exit = false;
static SCR_TL bool scr_fin_warned_unregister = false;

static void scr_fin_warn(const char *feature, bool *shown) {
  if (*shown) return;
  *shown = true;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, feature);
  scr_jb_puts(&b, " is an experimental feature and might change at any time");
  /* Node queues the report on the next tick. The events unit links without
   * scr_async_dyn.c, so this goes through the base runtime's string form
   * rather than a dyn Warning object. */
  scr_warning_emit_string_next_tick("ExperimentalWarning", scr_jb_finish(&b));
}

/* Node's validateObject(obj, 'obj', kValidateObjectAllowFunction): any
 * non-null object, functions included, arrays excluded. `new Array(n)`
 * crosses the boundary as a typed reference capsule, so the array test is
 * the Array.isArray predicate rather than the box kind. */
static bool scr_fin_ref_ok(const ScrDyn *ref) {
  switch (ref->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BOOL:
  case SCR_DYN_BIGINT:
    return false;
  default:
    return !(ref->kind == SCR_DYN_ARR || scr_dyn_ref_is_array(ref));
  }
}

static void scr_fin_push(ScrFinEntry **ls, size_t *n, size_t *cap, ScrDyn *ref, ScrDyn *cb) {
  if (*n == *cap) {
    size_t grown_cap = *cap ? *cap * 2 : 4;
    ScrFinEntry *grown = realloc(*ls, grown_cap * sizeof **ls);
    if (!grown) scr_events_oom();
    *ls = grown;
    *cap = grown_cap;
  }
  (*ls)[(*n)++] = (ScrFinEntry){scr_dyn_retain(ref), scr_dyn_retain(cb)};
}

/* onExit/onBeforeExit: drain the event's list, releasing each pair as it
 * fires. A callback that registers another ref finds it appended to the same
 * list and this loop reaches it in the same drain (Node's Set iteration); one
 * that unregisters a later pair removes it before it is reached. A throw
 * leaves the exception pending and stops the drain, like Node's propagating
 * `fn(obj, event)`. */
static void scr_fin_drain(ScrFinEntry **ls, size_t *n, const char *event_name) {
  if (*n == 0) return;
  ScrStr *name = scr_str_new(event_name, strlen(event_name));
  ScrDyn *event = scr_dyn_new_str(name);
  scr_str_release(name);
  size_t i = 0;
  while (i < *n) {
    ScrFinEntry entry = (*ls)[i];
    memmove(*ls + i, *ls + i + 1, (*n - i - 1) * sizeof **ls);
    (*n)--;
    ScrDyn *argv[2] = {entry.ref, event};
    ScrDyn *result = scr_dyn_call(entry.cb, argv, 2, "fn");
    scr_dyn_release(result);
    scr_dyn_release(entry.ref);
    scr_dyn_release(entry.cb);
    if (scr_exc_pending()) break;
  }
  scr_dyn_release(event);
}

static void scr_fin_fire_exit(ScrClosure *cb) {
  (void)cb;
  scr_fin_drain(&scr_fin_exit_ls, &scr_fin_exit_n, "exit");
}

static void scr_fin_fire_before_exit(ScrClosure *cb) {
  (void)cb;
  scr_fin_drain(&scr_fin_bx_ls, &scr_fin_bx_n, "beforeExit");
}

/* install(event): the first registration for an event adds its process
 * listener at the current position in that event's list. The exit list can
 * already be swept (registering from inside an exit listener), in which case
 * nothing is installed and the entry simply never runs — Node's emitter
 * clones its list per emission the same way. */
static void scr_fin_install(bool before_exit) {
  if (before_exit) {
    if (scr_fin_bx_cb != NULL) return;
    ScrClosure *cb = scr_closure_new((void *)scr_fin_fire_before_exit, 0);
    scr_process_on_before_exit(cb, scr_exit_thunk0, false);
    scr_fin_bx_cb = cb;
  } else {
    if (scr_fin_exit_cb != NULL || scr_exit_ran) return;
    ScrClosure *cb = scr_closure_new((void *)scr_fin_fire_exit, 0);
    scr_process_on_exit(cb, scr_exit_thunk0, false);
    scr_fin_exit_cb = cb;
  }
}

/* uninstall(event): once both sets are empty, Node removes its process
 * listeners and drops the registry — so a later unregister answers early
 * instead of reaching V8's token check. */
static void scr_fin_uninstall(void) {
  if (scr_fin_exit_n > 0 || scr_fin_bx_n > 0) return;
  if (scr_fin_exit_cb != NULL) {
    scr_process_off_exit(scr_fin_exit_cb);
    scr_fin_exit_cb = NULL;
  }
  if (scr_fin_bx_cb != NULL) {
    scr_process_off_before_exit(scr_fin_bx_cb);
    scr_fin_bx_cb = NULL;
  }
}

/* The registry exists while any pair is registered (Node's `registry` is a
 * FinalizationRegistry created by the first _register and nulled when both
 * sets empty out). */
static bool scr_fin_registry_exists(void) { return scr_fin_exit_n > 0 || scr_fin_bx_n > 0; }

/* V8's FinalizationRegistry.prototype.unregister token check: objects,
 * functions and symbols are tokens; every other primitive is rejected with
 * the token rendered by ToString. */
static bool scr_fin_token_invalid(const ScrDyn *token) {
  switch (token->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BOOL:
  case SCR_DYN_BIGINT:
    return true;
  default:
    return false;
  }
}

static void scr_fin_invalid_token(const ScrDyn *token) {
  /* V8 builds its message with `${token}`: ToString, so a string token is
   * unquoted and a bigint loses its suffix. */
  ScrStr *text = scr_dyn_string_coerce_js(token);
  if (text == NULL) text = scr_str_new("undefined", 9); /* unreachable: primitives */
  ScrStr *prefix = scr_str_new("Invalid unregisterToken ('", 26);
  ScrStr *suffix = scr_str_new("')", 2);
  ScrStr *parts[3] = {prefix, text, suffix};
  ScrStr *message = scr_str_concat_parts(parts, 3);
  scr_str_release(prefix);
  scr_str_release(text);
  scr_str_release(suffix);
  scr_throw_error(SCR_ERR_TYPE, message);
}

static void scr_fin_remove(ScrFinEntry **ls, size_t *n, const ScrDyn *token) {
  for (size_t i = 0; i < *n;) {
    if (scr_dyn_same_value((*ls)[i].ref, token)) {
      scr_dyn_release((*ls)[i].ref);
      scr_dyn_release((*ls)[i].cb);
      memmove(*ls + i, *ls + i + 1, (*n - i - 1) * sizeof **ls);
      (*n)--;
    } else {
      i++;
    }
  }
}

static ScrDyn *scr_fin_register_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  scr_fin_warn("process.finalization.register", &scr_fin_warned_register);
  ScrDyn *ref = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
  if (!scr_fin_ref_ok(ref)) {
    scr_dyn_arg_type_fail("obj", "of type object", ref);
    return NULL;
  }
  scr_fin_install(false);
  scr_fin_push(&scr_fin_exit_ls, &scr_fin_exit_n, &scr_fin_exit_cap, ref, cb);
  return scr_dyn_undefined();
}

static ScrDyn *scr_fin_register_before_exit_call(ScrClosure *closure, ScrDyn *const *args,
                                                 size_t argc) {
  (void)closure;
  scr_fin_warn("process.finalization.registerBeforeExit", &scr_fin_warned_before_exit);
  ScrDyn *ref = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
  if (!scr_fin_ref_ok(ref)) {
    scr_dyn_arg_type_fail("obj", "of type object", ref);
    return NULL;
  }
  scr_fin_install(true);
  scr_fin_push(&scr_fin_bx_ls, &scr_fin_bx_n, &scr_fin_bx_cap, ref, cb);
  return scr_dyn_undefined();
}

static ScrDyn *scr_fin_unregister_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  scr_fin_warn("process.finalization.unregister", &scr_fin_warned_unregister);
  ScrDyn *token = argc > 0 ? args[0] : scr_dyn_undefined();
  if (!scr_fin_registry_exists()) return scr_dyn_undefined();
  if (scr_fin_token_invalid(token)) {
    scr_fin_invalid_token(token);
    return NULL;
  }
  scr_fin_remove(&scr_fin_exit_ls, &scr_fin_exit_n, token);
  scr_fin_remove(&scr_fin_bx_ls, &scr_fin_bx_n, token);
  scr_fin_uninstall();
  return scr_dyn_undefined();
}

/* The stable object every process.finalization read answers, like Node's. */
ScrDyn *scr_process_finalization(void) {
  if (scr_fin_object != NULL) return scr_dyn_retain(scr_fin_object);
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "register", 8,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_fin_register_call, 2,
                                   "(obj, fn)", "register"));
  scr_dyn_obj_set(object, "registerBeforeExit", 18,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_fin_register_before_exit_call, 2,
                                   "(obj, fn)", "registerBeforeExit"));
  scr_dyn_obj_set(object, "unregister", 10,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_fin_unregister_call, 1, "(obj)",
                                   "unregister"));
  scr_fin_object = object;
  return scr_dyn_retain(object);
}

/* Pairs a program leaves registered are Node-legitimate, not leaks (an
 * explicit process.exit() never emits beforeExit); the exit-event drain has
 * already emptied the exit list by the time this runs. */
static void scr_fin_cleanup(void) {
  for (size_t i = 0; i < scr_fin_exit_n; i++) {
    scr_dyn_release(scr_fin_exit_ls[i].ref);
    scr_dyn_release(scr_fin_exit_ls[i].cb);
  }
  free(scr_fin_exit_ls);
  scr_fin_exit_ls = NULL;
  scr_fin_exit_n = scr_fin_exit_cap = 0;
  for (size_t i = 0; i < scr_fin_bx_n; i++) {
    scr_dyn_release(scr_fin_bx_ls[i].ref);
    scr_dyn_release(scr_fin_bx_ls[i].cb);
  }
  free(scr_fin_bx_ls);
  scr_fin_bx_ls = NULL;
  scr_fin_bx_n = scr_fin_bx_cap = 0;
  if (scr_fin_object != NULL) {
    scr_dyn_release(scr_fin_object);
    scr_fin_object = NULL;
  }
}

/* The runtime-provided stdin data adapters. */
void scr_stdin_data_thunk0(ScrClosure *cb, ScrBytes *chunk) {
  (void)chunk;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}
void scr_stdin_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk) {
  /* The listener owns its +1 param per the universal convention. */
  ((void (*)(ScrClosure *, ScrBytes *))cb->fn)(cb, scr_bytes_retain(chunk));
}
void scr_stdin_data_thunk_str(ScrClosure *cb, ScrStr *text) {
  ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, scr_str_retain(text));
}


/* ── the loop hooks (see scr_async.c) ─────────────────────────────────── */

static bool scr_events_pending(void) { return scr_stdin_pending(); }

/* A worker's fed stdin has no descriptor to poll: its chunks arrive in
 * the worker's mailbox, which the worker unit waits on while
 * scr_stdin_fed_waiting answers true. */
static bool scr_events_watching(void) {
  /* scr_stdin_watching, not pending: an unref'd stream still wants the
   * poll sleep while other work keeps the loop alive. */
  return (scr_context_is_main() && scr_sig_watched > 0) ||
         (!scr_stdin_fed && scr_stdin_watching());
}

/* One dispatch pass at a loop turn: wake-pipe bytes are consumed (safe
 * any time), flagged signals fire, and stdin is probed/served. */
static void scr_events_dispatch(void) {
  if (scr_context_is_main()) {
    scr_wake_pipe_drain();
    scr_signals_drain();
  }
  if (scr_exc_pending()) return;
  scr_stdin_service();
}

/* Fds the loop's idle poll(2) should watch (POLLIN): the wake pipe while
 * any signal is watched, fd 0 while stdin has a consumer. */
static int scr_events_pollfds(int out[2]) {
  int n = 0;
  if (scr_context_is_main() && scr_sig_watched > 0 && scr_wake_pipe[0] >= 0) out[n++] = scr_wake_pipe[0];
  if (scr_context_is_main() && scr_stdin_watching()) out[n++] = 0;
  return n;
}

/* The atexit half of the 'exit' event: normal termination reports the
 * abnormal-exit hint (0 unless the uncaught/unhandled reporters noted 1 —
 * exactly when main returns 1). Node reads process.exitCode after the
 * listeners have run, so a listener that assigns it selects the status the
 * process leaves with; when that happens the run finishes through the normal
 * exit sequence, whose _Exit carries the listener's status. */
static void scr_exit_atexit(void) {
  double code = (double)scr_exit_code_hint_get();
  scr_run_exit_listeners(code);
  int final = scr_exit_code_hint_get();
  if (final != (int)code && scr_context_is_main()) scr_process_exit((double)final);
}

/* Exit-time registry cleanup: listeners a program leaves registered at
 * exit are Node-legitimate, not leaks — signal handlers for the process's
 * whole life, and stdin listeners for events that never came (the
 * data-wins-the-race shape leaves its once-'end'/'error' listeners
 * parked). Registered BEFORE the exit-event atexit, so by LIFO the 'exit'
 * listeners fire first, then everything releases, then the RC audit sees
 * a clean heap. */
static void scr_events_cleanup_atexit(void) {
  if (scr_context_is_main()) scr_sig_cleanup();
  scr_fin_cleanup();
  scr_bx_drop();
  scr_stdin_settle_done();
  scr_stdin_drop_listeners();
  scr_stdin_drop_held();
  if (scr_stdio_initialized || scr_stdio_registry_live) scr_stdio_cleanup();
}

void scr_events_install(void) {
  static SCR_TL bool installed = false;
  if (installed) return;
  installed = true;
  if (scr_stdin_fed) {
    scr_stdin_fed_waiting = scr_stdin_pending;
    if (scr_stdin_fed_attach) scr_stdin_fed_attach();
  } else if (!scr_context_is_main()) {
    scr_stdin_read_eof = true;
  }
#ifdef __wasi__
  int stdin_flags = fcntl(0, F_GETFL, 0);
  if (stdin_flags >= 0) (void)fcntl(0, F_SETFL, stdin_flags | O_NONBLOCK);
#endif
  scr_atexit(scr_events_cleanup_atexit);
  scr_atexit(scr_exit_atexit);
  scr_loop_set_events(&scr_events_pending, &scr_events_watching, &scr_events_dispatch,
                       &scr_events_pollfds);
  scr_process_exit_hook = &scr_run_exit_listeners;
  scr_process_before_exit_hook = &scr_run_before_exit_listeners;
  scr_stdin_destroy_hook = &scr_stdin_destroy;
}

/* ── process listener introspection: the signal, 'exit' and 'beforeExit'
 * registries ───────────────────────────────────────────────────────────
 * scr_async_dyn.c's dispatcher composes these with the rejection, exception
 * and warning families; a program that uses the introspection members links
 * both units (the compiler's feature sets), so these calls are strong. An
 * unknown event name answers [] / 0 and removes nothing. A once
 * registration answers its original listener, and removing a signal's last
 * listener restores the previous disposition (scr_sig_remove). Internal
 * finalization listeners are not exposed or removed. */

static bool scr_ev_name_is(const ScrStr *name, const char *literal) {
  size_t len = strlen(literal);
  return name->len == len && memcmp(name->data, literal, len) == 0;
}

static bool scr_ev_signal_name(const ScrStr *name) {
  return name->len >= 3 && memcmp(name->data, "SIG", 3) == 0;
}

static ScrSigReg *scr_ev_sig_reg(const ScrStr *name) {
  int sig = scr_signal_from_name((ScrStr *)name);
  if (sig < 0) sig = 0;
  for (ScrSigReg *reg = scr_sig_regs; reg; reg = reg->next)
    if (reg->sig == sig) return reg;
  return NULL;
}

static size_t scr_ev_sig_count(const ScrStr *name) {
  ScrSigReg *reg = scr_ev_sig_reg(name);
  if (reg == NULL) return 0;
  size_t count = 0;
  for (size_t i = 0; i < reg->n; i++)
    if (scr_str_eq(reg->ls[i].name, (ScrStr *)name)) count++;
  return count;
}

static ScrDyn *scr_ev_sig_listeners(const ScrStr *name) {
  ScrDyn *out = scr_dyn_new_arr();
  ScrSigReg *reg = scr_ev_sig_reg(name);
  if (reg == NULL) return out;
  for (size_t i = 0; i < reg->n; i++)
    if (scr_str_eq(reg->ls[i].name, (ScrStr *)name))
      scr_dyn_arr_push(out, scr_dyn_retain(reg->ls[i].cb));
  return out;
}

static void scr_ev_sig_remove_all(const ScrStr *name) {
  for (;;) {
    ScrSigReg *reg = scr_ev_sig_reg(name);
    if (reg == NULL) return;
    size_t at = SIZE_MAX;
    for (size_t i = 0; i < reg->n; i++)
      if (scr_str_eq(reg->ls[i].name, (ScrStr *)name)) at = i;
    if (at == SIZE_MAX) return;
    bool last = reg->n == 1;
    scr_sig_remove(reg, at);
    if (last) return; /* the register left with its last listener */
  }
}

/* A listener value for the closure-based registries: Node answers the
 * function the program passed, and a fresh box over the same closure is
 * that same function value (identity lives in the closure). Calling it
 * delivers the exit code through the registry's adapter. */
static ScrDyn *scr_ev_exit_value_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  double code = argc > 0 ? scr_dyn_number_coerce(args[0]) : 0;
  ((void (*)(ScrClosure *, double))clo->fn)(clo, code);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_ev_exit_value(ScrClosure *cb) {
  if (cb == NULL) return NULL;
  return scr_dyn_new_func(scr_closure_retain(cb), scr_ev_exit_value_call, 0, "()", NULL);
}

/* The finalization registry's own 'exit' listener, which the introspection
 * members hide. An island listener also has a NULL callback, and the
 * finalization callback is NULL until that registry registers; the island id
 * is the sentinel that tells them apart. */
static bool scr_ev_exit_internal(size_t i) {
  return scr_exit_ls[i].island == 0 && scr_exit_ls[i].cb == scr_fin_exit_cb;
}

static size_t scr_ev_exit_count(void) {
  size_t count = 0;
  for (size_t i = 0; i < scr_exit_n; i++)
    if (!scr_ev_exit_internal(i)) count++;
  return count;
}

static ScrDyn *scr_ev_exit_listeners(void) {
  ScrDyn *out = scr_dyn_new_arr();
  for (size_t i = 0; i < scr_exit_n; i++) {
    if (scr_ev_exit_internal(i)) continue;
    // An island listener keeps only its id here; the dispatcher fills this
    // placeholder from Node's own list (scr_process_fill_island_listeners).
    if (scr_exit_ls[i].cb == NULL) {
      scr_dyn_arr_push(out, scr_dyn_retain(scr_dyn_undefined()));
      continue;
    }
    ScrDyn *value = scr_ev_exit_value(scr_exit_ls[i].cb);
    if (value != NULL) scr_dyn_arr_push(out, value);
  }
  return out;
}

static size_t scr_ev_bx_count(void) {
  size_t count = 0;
  for (size_t i = 0; i < scr_bx_n; i++)
    if (scr_bx_ls[i].cb != NULL && scr_bx_ls[i].cb != scr_fin_bx_cb) count++;
  return count;
}

static ScrDyn *scr_ev_bx_listeners(void) {
  ScrDyn *out = scr_dyn_new_arr();
  for (size_t i = 0; i < scr_bx_n; i++) {
    if (scr_bx_ls[i].cb == NULL || scr_bx_ls[i].cb == scr_fin_bx_cb) continue;
    ScrDyn *value = scr_ev_exit_value(scr_bx_ls[i].cb);
    if (value != NULL) scr_dyn_arr_push(out, value);
  }
  return out;
}

/* Removes one registry's program listeners. Internal finalization entries
 * stay: their owning registry unregisters them itself, and freeing one
 * here would leave its owner holding a dangling pointer. */
static void scr_ev_exit_remove_all(void) {
  for (size_t i = scr_exit_n; i-- > 0;) {
    if (scr_ev_exit_internal(i)) continue;
    scr_closure_release(scr_exit_ls[i].cb); /* NULL-tolerant: an island entry */
    memmove(scr_exit_ls + i, scr_exit_ls + i + 1, (scr_exit_n - i - 1) * sizeof *scr_exit_ls);
    scr_exit_n--;
  }
}

static void scr_ev_bx_remove_all(void) {
  for (size_t i = scr_bx_n; i-- > 0;) {
    if (scr_bx_ls[i].cb == NULL || scr_bx_ls[i].cb == scr_fin_bx_cb) continue;
    scr_closure_release(scr_bx_ls[i].cb);
    memmove(scr_bx_ls + i, scr_bx_ls + i + 1, (scr_bx_n - i - 1) * sizeof *scr_bx_ls);
    scr_bx_n--;
  }
}

double scr_process_events_listener_count(ScrStr *name) {
  if (name == NULL) return 0;
  // The signal registry is process-global and main-thread owned: a worker
  // reads only its own thread-local registries, never the main thread's
  // storage (which a concurrent registration or dispatch could be walking).
  if (scr_ev_signal_name(name))
    return scr_context_is_main() ? (double)scr_ev_sig_count(name) : 0;
  if (scr_ev_name_is(name, "exit")) return (double)scr_ev_exit_count();
  if (scr_ev_name_is(name, "beforeExit")) return (double)scr_ev_bx_count();
  return 0;
}

ScrDyn *scr_process_events_listeners(ScrStr *name) {
  if (name == NULL) return scr_dyn_new_arr();
  if (scr_ev_signal_name(name))
    return scr_context_is_main() ? scr_ev_sig_listeners(name) : scr_dyn_new_arr();
  if (scr_ev_name_is(name, "exit")) return scr_ev_exit_listeners();
  if (scr_ev_name_is(name, "beforeExit")) return scr_ev_bx_listeners();
  return scr_dyn_new_arr();
}

void scr_process_events_remove_all(ScrStr *name) {
  if (name == NULL) return;
  if (scr_ev_signal_name(name)) {
    if (scr_context_is_main()) scr_ev_sig_remove_all(name);
    return;
  }
  if (scr_ev_name_is(name, "exit")) {
    scr_ev_exit_remove_all();
    return;
  }
  if (scr_ev_name_is(name, "beforeExit")) scr_ev_bx_remove_all();
}

void scr_process_events_remove_everything(void) {
  // A worker must not clear the main thread's process-global signal registry;
  // its own 'exit'/'beforeExit' registries are thread-local and safe.
  while (scr_context_is_main() && scr_sig_regs != NULL) {
    ScrSigReg *reg = scr_sig_regs;
    while (reg->n > 0) {
      size_t n = reg->n;
      scr_sig_remove(reg, n - 1);
      if (n == 1) break; /* the register left with its last listener */
    }
  }
  scr_ev_exit_remove_all();
  scr_ev_bx_remove_all();
}
