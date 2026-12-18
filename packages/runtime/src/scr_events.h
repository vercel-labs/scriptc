/* scriptc runtime — the events unit: signals, exit listeners and stdin
 * (scr_events.c). Included by scr_runtime.h, which says where new
 * declarations go. */
#ifndef SCR_EVENTS_H
#define SCR_EVENTS_H

#include "scr_child.h"
#include "scr_async.h"

/* ── the events unit (scr_events.c — OPTIONAL, link-gated) ────────────
 * Process signal/exit events and the piped-stdin surface. The unit links
 * ONLY into binaries whose IR uses these surfaces (moduleUsesProcessEvents
 * — the scr_regex/scr_fetch/scr_zlib precedent); the emitted main calls
 * scr_events_install(), which fills the loop's nullable event hooks and
 * the two scr_lib.c hooks below. Event-free builds pay zero bytes.
 *
 * Signal events (process.on/once/off of "SIGINT"/"SIGTERM"): sigaction +
 * self-pipe, dispatched at loop turns as macrotasks. Watching replaces the
 * default disposition; removing the last listener restores it. Signal
 * listeners do NOT keep the loop alive (Node). `on` MOVES the callback in;
 * `off` borrows and removes the first pointer-identical entry.
 *
 * The process 'exit' event: listeners run synchronously at normal
 * termination (the unit's atexit) and inside process.exit() (through
 * scr_process_exit_hook); the adapter receives the exit code (runtime
 * thunks below for the 0-param and (code) shapes).
 *
 * process.stdin events (piped-stdin slice) and the for-await chunk
 * source. Listener callbacks MOVE in; data adapters get the chunk
 * BORROWED (the bytes thunk retains for the callee). next_chunk returns a
 * +1 promise of the next chunk — the EMPTY bytes value is the done
 * sentinel (a POSIX read never delivers an empty data chunk). While a
 * consumer exists (data listener or parked chunk promise) stdin keeps the
 * loop alive, like Node's flowing stdin. */
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
void scr_events_install(void);
/* process.listeners/listenerCount/removeAllListeners for the signal, 'exit'
 * and 'beforeExit' registries. scr_async_dyn.c's dispatcher composes these
 * with the rejection, exception and warning families; every introspection
 * program links both units. The no-argument removal form clears every
 * family. */
ScrDyn *scr_process_events_listeners(ScrStr *name);
double scr_process_events_listener_count(ScrStr *name);
void scr_process_events_remove_all(ScrStr *name);
void scr_process_events_remove_everything(void);
void scr_signal_on(ScrStr *name, ScrDyn *cb, bool once);
void scr_signal_prepend(ScrStr *name, ScrDyn *cb);
void scr_signal_off(ScrStr *name, ScrDyn *cb);
/* process.emit('<signal>'): dispatch the signal's listeners synchronously
 * (once listeners leave first) and answer whether any existed. The OS
 * default disposition does not run. */
bool scr_process_emit_signal(ScrStr *name);
void scr_process_on_exit(ScrClosure *cb, void (*fn)(ScrClosure *, double), bool once);
void scr_process_prepend_exit(ScrClosure *cb, void (*fn)(ScrClosure *, double));
double scr_process_stdin_is_raw(void);
void scr_process_off_exit(ScrClosure *cb);
void scr_run_exit_listeners(double code);
/* The 'beforeExit' event: listeners run every time the loop runs out of
 * ref'd work (Node re-emits while a listener scheduled more), receive the
 * current exit code, and a `once` entry leaves the registry when it fires.
 * scr_process_before_exit_hook is scr_async.c's storage (a NULL hook keeps
 * event-free binaries free of this unit); scr_events_install points it at
 * scr_run_before_exit_listeners. The hook answers false when no listener
 * is registered. */
void scr_process_on_before_exit(ScrClosure *cb, void (*fn)(ScrClosure *, double), bool once);
void scr_process_prepend_before_exit(ScrClosure *cb, void (*fn)(ScrClosure *, double));
void scr_process_off_before_exit(ScrClosure *cb);
bool scr_run_before_exit_listeners(double code);
extern SCR_TL bool (*scr_process_before_exit_hook)(double code);
void scr_exit_thunk0(ScrClosure *cb, double code);
void scr_exit_thunk_code(ScrClosure *cb, double code);
/* process.finalization: the stable register/registerBeforeExit/unregister
 * object (+1). Its callbacks run from process listeners this unit installs
 * on the first registration for each event. */
ScrDyn *scr_process_finalization(void);
/* Registers a resize (SIGWINCH) listener for process stdio fd 1 or 2; the
 * emitter's static onResize call (lib-process.ts), which moves the closure. */
void scr_stdio_on_resize_static(double fd, ScrClosure *cb, bool once);
void scr_stdin_on_data(ScrClosure *cb, void (*fn)(ScrClosure *, ScrBytes *), bool once);
/* A string 'data' listener (moves cb): receives each chunk decoded by the
 * stdin's setEncoding decoder; with no encoding set, a delivery throws
 * the setEncoding-state TypeError instead (Node would pass a Buffer). */
void scr_stdin_on_data_str(ScrClosure *cb, void (*fn)(ScrClosure *, ScrStr *), bool once);
/* A 'data' listener whose chunk is a checked-dynamic value (moves cb):
 * bytes arrive through fn and, once setEncoding ran, decoded strings
 * through str_fn; each adapter boxes what it receives. */
void scr_stdin_on_data_dyn(ScrClosure *cb, void (*fn)(ScrClosure *, ScrBytes *),
                           void (*str_fn)(ScrClosure *, ScrStr *), bool once);
/* process.stdin.setEncoding: the canonical encoding (borrowed). */
void scr_stdin_set_encoding(ScrStr *enc);
void scr_stdin_data_thunk_str(ScrClosure *cb, ScrStr *text);
void scr_stdin_on_end(ScrClosure *cb, bool once);
void scr_stdin_on_error(ScrClosure *cb, ScrChildErrFn fn, bool once);
/* A 'readable' listener (moves cb): paused mode, as in Node — input stays
 * buffered for read(), and the event fires on the next tick when input
 * arrives while a read wanted more, and once at EOF. */
void scr_stdin_on_readable(ScrClosure *cb, bool once);
void scr_stdin_pause(void);
void scr_stdin_resume(void);
/* process.stdin.ref()/unref(): Node's handle refcount. unref() lets the
 * process exit with a consumer still registered; data still arrives while
 * other work keeps the loop alive. ref() restores the default. */
void scr_stdin_ref(void);
void scr_stdin_unref(void);
bool scr_stdin_is_paused(void);
double scr_stdin_readable_length(void);
/* read([size]): the held input up to `size` bytes (+1), or NULL; Node's
 * size coercion and ERR_OUT_OF_RANGE (see the definition). */
ScrBytes *scr_stdin_read_bytes(bool all, double size);
ScrPromise *scr_stdin_next_chunk(void); /* +1 */
void scr_stdin_destroy(void);
bool scr_stdin_pending(void);
/* node:readline's hooks into the stdin unit: removal by closure identity
 * (close() detaches the shared consumer) and the ended probe (EOF seen or
 * destroyed — a later createInterface is born dead). */
void scr_stdin_remove_data(ScrClosure *cb);
bool scr_stdin_ended(void);

/* Process events island code listens to (the bridge's SCR_NODE_EVENT_* ABI).
 * Their listeners sit in this unit's registries at their registration
 * position, and a delivery calls them through the emit hook: this unit
 * cannot name scr_node_island_emit itself, because every program that uses
 * process events links it and only an island program links that one. */
enum { SCR_EVENTS_ISLAND_SIGNAL = 1, SCR_EVENTS_ISLAND_EXIT = 2, SCR_EVENTS_ISLAND_SIGNAL_EMIT = 4 };
void scr_events_set_island_emit(void (*fn)(uint32_t event, uint32_t listener, ScrStr *name, int arg));

#endif /* SCR_EVENTS_H */
