/* scriptc runtime — EventTarget, Event and CustomEvent (scr_event_target.c).
 * Included by scr_runtime.h, which says where new declarations go. */
#ifndef SCR_EVENT_TARGET_H
#define SCR_EVENT_TARGET_H

#include "scr_dyn.h"

/* ── EventTarget / Event / CustomEvent (scr_event_target.c) ───────────
 * Node's internal/event_target over checked-dynamic values. A target's
 * listeners live in a ScrEventTargetCore: per event type, a linked list
 * in registration order whose nodes keep their `next` link after removal,
 * so a dispatch that cached a removed node continues where Node's does.
 * Plain `new EventTarget()` values are SCR_DYNH_EVENT_TARGET handles;
 * AbortSignal embeds a core of its own (MaxListeners 0, the `onabort`
 * event-handler attribute). Events are ScrEvent handles (SCR_DYNH_EVENT,
 * SCR_DYNH_CUSTOM_EVENT for CustomEvent). Listener exceptions, and
 * rejections of a listener's returned promise or of a handleEvent call,
 * are reported as uncaught exceptions from a nextTick, like Node. */
typedef struct ScrEtRoot ScrEtRoot;
typedef struct ScrEtHandler ScrEtHandler;
typedef struct ScrEtHook ScrEtHook;
typedef struct ScrEventTargetCore {
  ScrEtRoot *roots;        /* per event type, in first-add order */
  ScrEtHandler *handlers;  /* event-handler attributes (`onabort`) */
  ScrEtHook *hooks;        /* options.signal removal hooks aimed here (weak) */
  /* A compiled subclass instance's own capsule (+1), kept from its first
   * method call so every later `this` and event target is the same value.
   * The instance holds the core, so this is a cycle the collector reclaims
   * through the scr_event_target_state_* helpers. NULL otherwise. */
  ScrDyn *self;
  /* The owner's listener-change notification: the type of the listener
   * that left the core (a MessagePort recomputes its loop reference only for
   * its 'message' listeners, after any removal — a `{ once: true }` listener
   * firing or an AbortSignal removing its listener included). NULL = the
   * owner is not interested. */
  void (*changed)(void *ctx, const ScrStr *type);
  void *changed_ctx;
  double max_listeners;    /* 0 = no leak warning (AbortSignal) */
  bool warned;
  const char *cls;         /* the warning's target name ("EventTarget") */
  bool tracked;            /* in the exit teardown registry */
  struct ScrEventTargetCore *tracked_prev, *tracked_next;
} ScrEventTargetCore;

typedef struct ScrEvent {
  size_t rc;
  ScrStr *type;
  ScrDyn *target;  /* +1, NULL until dispatched */
  ScrDyn *detail;  /* CustomEvent's detail, MessageEvent's data (+1); NULL for Event */
  ScrStr *origin;       /* MessageEvent: owned */
  ScrStr *last_event_id; /* MessageEvent: owned */
  ScrDyn *ports;        /* MessageEvent: owned array, or NULL */
  ScrDyn *source;       /* MessageEvent: the init dictionary's MessagePort, owned */
  ScrStr *reason;       /* CloseEvent: owned */
  ScrStr *error_message; /* ErrorEvent: owned */
  ScrDyn *error;         /* ErrorEvent's error value: owned, or NULL */
  int64_t code;         /* CloseEvent */
  double time_stamp;
  bool custom, message, close, error_event, was_clean, bubbles, cancelable, composed, trusted;
  bool default_prevented, propagation_stopped, stop, dispatching, in_passive;
  bool tracked;
  struct ScrEvent *tracked_prev, *tracked_next;
} ScrEvent;

void scr_et_core_init(ScrEventTargetCore *core, double max_listeners, const char *cls);
/* Drops every listener and handler (teardown and target destruction). */
void scr_et_core_drop(ScrEventTargetCore *core);
/* The EventTarget methods over a core: `self` is the target's own dyn
 * value (borrowed — `this` for listeners and the events' target), args
 * borrowed. +1 result, or NULL with the exception pending. */
ScrDyn *scr_et_add_listener(ScrEventTargetCore *core, ScrDyn *const *args, size_t argc);
/* The same, answering the converted type's name (+1) when the listener was
 * registered, and NULL when nothing was (an aborted signal, a null listener,
 * a refused argument). */
ScrDyn *scr_et_add_listener_named(ScrEventTargetCore *core, ScrDyn *const *args, size_t argc,
                                  ScrStr **type);
ScrDyn *scr_et_remove_listener(ScrEventTargetCore *core, ScrDyn *const *args, size_t argc);
ScrDyn *scr_et_dispatch_event(ScrEventTargetCore *core, ScrDyn *self, ScrDyn *const *args, size_t argc);
/* EventTarget.prototype's method `key` (addEventListener,
 * removeEventListener, dispatchEvent) as a function value (+1), the one
 * every EventTarget answers, AbortSignal included: it runs on any target
 * its `this` is. NULL for another name. */
ScrDyn *scr_event_target_method_value(const char *key, size_t len);
/* Dispatches an event handle (borrowed) without the argument checks. */
void scr_et_dispatch(ScrEventTargetCore *core, ScrDyn *self, ScrDyn *event);
/* `on<type>` attributes (Node's defineEventHandler): get answers +1 (null
 * when unset); set registers the wrapper listener on first assignment. */
ScrDyn *scr_et_handler_get(ScrEventTargetCore *core, const char *type);
void scr_et_handler_set(ScrEventTargetCore *core, const char *type, const ScrDyn *value);
/* A trusted (isTrusted) Event handle of the given type, +1. */
ScrDyn *scr_event_new_trusted(const char *type);
/* An ErrorEvent handle (untrusted, as a WebSocket dispatch is) of type
 * "error", with `message` and `error` (borrowed; may be NULL for
 * undefined), +1. */
ScrDyn *scr_event_new_error(const char *message, size_t message_len, ScrDyn *error);
/* The trusted events a native emitter dispatches: a MessageEvent carrying
 * `data` (borrowed) and a CloseEvent with its code, reason (borrowed) and
 * wasClean flag. +1. */
ScrDyn *scr_message_event_with(ScrDyn *data, bool trusted);
ScrDyn *scr_close_event_with(int64_t code, ScrStr *reason, bool was_clean, bool trusted);
/* new EventTarget() / new Event(type, options) / new CustomEvent(type,
 * options): `args` is the argument vector as one dyn array (borrowed).
 * +1 handle, or NULL with the exception pending. */
ScrDyn *scr_event_target_new(void);
ScrDyn *scr_event_new(ScrDyn *args);
ScrDyn *scr_custom_event_new(ScrDyn *args);
ScrDyn *scr_message_event_new(ScrDyn *args);
ScrDyn *scr_close_event_new(ScrDyn *args);
/* `v instanceof Event` (kind 0), `CustomEvent` (1), `EventTarget` (2),
 * `MessageEvent` (3), `CloseEvent` (4). */
bool scr_event_is(const ScrDyn *v, double kind);
/* The node:events helpers over EventTarget receivers: Node's
 * getEventListeners(target, type) answers +1, an array of the type's
 * listeners in registration order. `type` is the string name, or the
 * checked-dynamic form (`_dyn`: a value that is not a string matches no
 * type, so the answer is empty). A receiver that is not an EventTarget
 * throws Node's ERR_INVALID_ARG_TYPE, and the answer is NULL with the
 * exception pending. */
ScrDyn *scr_event_target_listeners(const ScrDyn *self, const ScrStr *type);
ScrDyn *scr_event_target_listeners_dyn(const ScrDyn *self, const ScrDyn *type);
/* listenerCount(target, type): the type's listeners, 0 for a type it has
 * none of. A null or undefined receiver throws Node's plain TypeError for
 * the 'listenerCount' read. */
double scr_event_target_listener_count(const ScrDyn *self, const ScrStr *type);
double scr_event_target_listener_count_dyn(const ScrDyn *self, const ScrDyn *type);
/* getMaxListeners(target) and setMaxListeners(n, target): the target's
 * limit (10 for an EventTarget, 0 for an AbortSignal) and its assignment,
 * which also clears the leak-warning latch. Node reads getMaxListeners
 * through optional chaining, so a null or undefined receiver is a plain
 * ERR_INVALID_ARG_TYPE; setMaxListeners validates the limit first and then
 * reads the 'setMaxListeners' property, so null and undefined throw that
 * read's TypeError. */
double scr_event_target_get_max(const ScrDyn *self);
void scr_event_target_set_max(const ScrDyn *self, double n);
/* The AbortSignal unit's view of its handles for options.signal: the
 * signal's core and aborted flag, or NULL for a non-signal value.
 * Installed by the AbortSignal unit; NULL when no signal can exist. */
extern SCR_TL ScrEventTargetCore *(*scr_et_signal_core_fn)(const ScrDyn *d, bool *aborted);
/* The compiled `listener.handleEvent` read (dyn → dyn; the runtime keeps a
 * reference), installed by %main when a program class declares
 * handleEvent: dispatch reads a capsule listener's handleEvent through it,
 * which reaches the class's compiled methods. Without it a capsule's own
 * view answers. */
void scr_event_handle_event_reader(ScrDyn *reader);
/* BroadcastChannel's and MessagePort's EventTarget side, which the worker
 * events unit reaches through this table (that unit links without this
 * one): a core of its own, dispatching a 'message' MessageEvent with the
 * data or another event value, the EventTarget methods (false: not one of
 * them), and the on<type> attributes. scr_et_broadcast_install sets the
 * table (defined in scr_json.c, which every program links). */
typedef struct {
  ScrEventTargetCore *(*core_new)(const char *cls);
  void (*core_free)(ScrEventTargetCore *core);
  void (*dispatch_message)(ScrEventTargetCore *core, ScrDyn *self, ScrDyn *data);
  /* a plain (untrusted) Event of the given type, as Node's MessagePort
   * sends for 'close' */
  void (*dispatch_type)(ScrEventTargetCore *core, ScrDyn *self, const char *type);
  /* the type's listener count on the core (the on<type> attribute counts
   * as one, as Node's port bookkeeping expects) */
  double (*listener_count)(ScrEventTargetCore *core, const char *type);
  /* Install the owner's removals notification (see ScrEventTargetCore.changed). */
  void (*watch)(ScrEventTargetCore *core, void *ctx,
                void (*changed)(void *ctx, const ScrStr *type));
  bool (*method)(ScrEventTargetCore *core, ScrDyn *self, const char *method, ScrDyn *const *args,
                 size_t argc, ScrDyn **out);
  ScrDyn *(*method_value)(const char *name, size_t length);
  ScrDyn *(*handler_get)(ScrEventTargetCore *core, const char *type);
  void (*handler_set)(ScrEventTargetCore *core, const char *type, const ScrDyn *value);
  /* NodeEventTarget's listenerCount/removeAllListeners walk one map for the
   * EventTarget and EventEmitter spellings, so the owner removes through the
   * core too: every listener of `type` leaves, the on<type> attribute's
   * registration with them (its stored value stays, as Node's does); a null
   * `type` removes every listener of every type. The core's changed hook
   * runs for each type that lost its last listener. */
  void (*remove_all)(ScrEventTargetCore *core, const char *type);
  /* Whether the type still has a map entry. A root outlives its last
   * listener when that listener was consumed by firing (a `{ once: true }`
   * listener) or the on<type> attribute was cleared by assignment, so
   * eventNames() keeps reporting it until an explicit removal deletes the
   * type, as Node's map does. */
  bool (*has_type)(ScrEventTargetCore *core, const char *type);
  /* addEventListener's DOM steps with the registered type's name handed back
   * (+1 in *type) for the owner's listener order: the options are read first,
   * an aborted signal returns before the type is touched, and the conversion
   * happens once. */
  ScrDyn *(*add_listener)(ScrEventTargetCore *core, ScrDyn *const *args, size_t argc,
                          ScrStr **type);
} ScrEtBroadcastOps;
extern SCR_TL const ScrEtBroadcastOps *scr_et_broadcast_ops;
void scr_et_broadcast_install(void);
/* A BroadcastChannel handle's listener core, or NULL for any other value;
 * installed by the worker events unit (defined in scr_json.c). */
extern SCR_TL ScrEventTargetCore *(*scr_et_broadcast_core_fn)(const ScrDyn *d);

/* util.aborted(signal, resource): +1 dyn promise; argument errors reject it. */
ScrDyn *scr_util_aborted(ScrDyn *signal, ScrDyn *resource);
/* events.addAbortListener(signal, listener): +1 disposable, or NULL. */
ScrDyn *scr_events_add_abort_listener(ScrDyn *signal, ScrDyn *listener);
/* events.once(target, name) and events.once(target, name, options) over a
 * receiver resolved at runtime: an EventTarget, an EventEmitter (a
 * NodeEventTarget handle, through its own once()) or any other value.
 * Never throw; +1, and every failure rejects the promise. */
ScrPromise *scr_events_once_target(ScrDyn *target, ScrStr *name);
ScrPromise *scr_events_once_target_signal(ScrDyn *target, ScrStr *name, ScrDyn *options);
/* events.once's options argument: Node's validateObject(options, 'options')
 * and validateAbortSignal(options.signal, 'options.signal'), in that order,
 * with the signal property read between them. `options` NULL or undefined
 * is the default (no options). Answers the signal +1 (undefined for the
 * plain form), or NULL with the exception pending. */
ScrDyn *scr_events_once_options(ScrDyn *options);
/* events.on(emitter, name, options): the async iterator over a receiver's
 * events, resolved at runtime (`recv`: any value, with `options` undefined
 * when not passed) or from a receiver compiled as an emitter (`em`, its
 * registry, with `recv` for the protocol's other members and pause()/
 * resume()). Both validate Node's options ladder and throw on a bad
 * option, signal, watermark or receiver; +1.
 *
 * `pause_fn`/`resume_fn` are the receiver's own methods as callable values
 * (NULL when it has none): a compiled emitter's methods are not reachable
 * through `recv`'s checked-dynamic view, which holds fields only, so the
 * compiler hands them over and the watermark control calls them with the
 * receiver as `this`. Without them the runtime reads the members from
 * `recv` as Node does. */
ScrDyn *scr_events_on(ScrDyn *recv, ScrDyn *name, ScrDyn *options);
ScrDyn *scr_events_on_emitter(ScrEmitter *em, ScrDyn *recv, ScrDyn *pause_fn, ScrDyn *resume_fn,
                              ScrDyn *name, ScrDyn *options);
/* The same over a receiver compiled as an emitter whose typed emits invoke
 * adapter closures: `boxer`/`error_boxer` are the compiler's conversions of
 * the event's tuple and of 'error''s to a checked-dynamic argument array
 * (+1, consumed), `adapter`/`inv` and `error_adapter`/`error_inv` the
 * entries built from them (the closure's function pointer and its va_list
 * shim). The close and abort listeners ignore the event's arguments. */
ScrDyn *scr_events_on_typed(ScrEmitter *em, ScrDyn *recv, ScrDyn *pause_fn, ScrDyn *resume_fn,
                            ScrDyn *name, ScrClosure *boxer, ScrClosure *error_boxer,
                            void *adapter, ScrEeInvoke inv, void *error_adapter,
                            ScrEeInvoke error_inv, ScrDyn *options);
/* The fire entries the compiler's adapter declarations reach: the boxed
 * event arguments (moves in) become the iterator's next value, or reject
 * it for 'error'. */
void scr_events_on_fire(ScrClosure *cb, ScrArr *args);
void scr_events_on_error_fire(ScrClosure *cb, ScrArr *args);
/* timers/promises setTimeout(delay, value, options) and setImmediate(value,
 * options) with options.signal (an undefined signal takes the plain form):
 * `value` is the already-resolved promise of the resolve value, borrowed.
 * Never throw; +1. */
ScrPromise *scr_tp_set_timeout_signal(double ms, ScrPromise *value, bool ref, ScrDyn *signal);
/* scheduler.wait(delay, { signal }) in a program that uses mock.timers:
 * scr_tp_set_timeout_signal, except that it throws Node's ERR_INVALID_THIS
 * once a reset restored the real scheduler.wait, and SC2020 while
 * mock.timers mocks it. NULL after a throw. */
ScrPromise *scr_tp_scheduler_wait_signal(double ms, ScrPromise *value, bool ref, ScrDyn *signal);
ScrPromise *scr_tp_set_immediate_signal(ScrPromise *value, bool ref, ScrDyn *signal);

/* Compiled subclasses (`class Bus extends EventTarget`, `class Ping
 * extends Event`): an instance lays out like a compiler-emitted hierarchy
 * class (rc, vt, then this prefix, then the subclass fields — the
 * ScrEmitter arrangement). super() creates the engine state behind the
 * prefix pointer; `cls` is the concrete class's name, stamped by the
 * emitted allocation (the leak warning and util.inspect print it). The
 * instances' checked-dynamic capsules carry the RC adapters below, which
 * is how the engine recognizes them: a target's capsule is the `this` of
 * its listeners and the events' target, and an event's capsule is what
 * its listeners receive. */
typedef struct ScrEventTargetObj {
  size_t rc;
  const ScrVt *vt;
  ScrEventTargetCore *core; /* NULL until super() */
  const char *cls;
} ScrEventTargetObj;

typedef struct ScrEventObj {
  size_t rc;
  const ScrVt *vt;
  ScrEvent *ev; /* NULL until super() */
  const char *cls;
} ScrEventObj;

void *scr_event_target_obj_retain_v(void *o);
void scr_event_target_obj_release_v(void *o); /* dispatches through vt */
void *scr_event_obj_retain_v(void *o);
void scr_event_obj_release_v(void *o);
void *scr_event_target_obj_retain(void *o);
void scr_event_target_obj_release(void *o);
void *scr_event_obj_retain(void *o);
void scr_event_obj_release(void *o);
/* super() / super(type, options): `args` is the argument vector as one
 * dyn array (borrowed); a bad type or options value leaves Node's
 * exception pending. */
void scr_event_target_obj_init(void *obj);
void scr_event_obj_init(void *obj, ScrDyn *args);
void scr_event_obj_init_type(void *obj, ScrStr *type); /* super(type), type borrowed */
/* The emitted teardown's and collector's prefix helpers (NULL-tolerant):
 * trace visits the listener values, `on<type>` handlers and the cached
 * capsule of a target, and the target and detail of an event; gcfree
 * frees the state without releasing those traced edges. */
void scr_event_target_state_drop(ScrEventTargetCore *core);
void scr_event_target_state_trace(ScrEventTargetCore *core, ScrTraceVisit visit, void *ctx);
void scr_event_target_state_gcfree(ScrEventTargetCore *core);
void scr_event_state_drop(ScrEvent *ev);
void scr_event_state_trace(ScrEvent *ev, ScrTraceVisit visit, void *ctx);
void scr_event_state_gcfree(ScrEvent *ev);
/* The inherited members on typed receivers: `method`/`key` name an
 * EventTarget or Event member, `args` is the argument vector as one dyn
 * array, `self` the target's own capsule (borrowed). +1 results, or NULL
 * with the exception pending. */
ScrDyn *scr_event_target_obj_call(void *obj, ScrDyn *self, ScrStr *method, ScrDyn *args);
/* dispatchEvent(event): the bool result, false with the exception pending. */
bool scr_event_target_obj_dispatch(void *obj, ScrDyn *self, ScrDyn *event);
ScrDyn *scr_event_obj_call(void *obj, ScrStr *method, ScrDyn *args);
ScrDyn *scr_event_obj_get(void *obj, ScrStr *key);
void scr_event_obj_set(void *obj, ScrStr *key, ScrDyn *value);

/* The same members through a capsule (property reads and writes, method
 * calls, util.inspect, string conversion), installed by the EventTarget
 * unit with its first value and NULL before. get answers +1 or NULL (not
 * an inherited member); set and invoke answer whether they handled the
 * member. */
typedef struct ScrEventRefHooks {
  ScrDyn *(*get)(const ScrDyn *d, const ScrStr *key);
  bool (*set)(ScrDyn *d, const ScrStr *key, const ScrDyn *value);
  bool (*invoke)(ScrDyn *d, const char *method, ScrDyn *const *args, size_t argc,
                 const char *what, ScrDyn **out);
  ScrDyn *(*inspect_view)(const ScrDyn *d, const char **cls);
  /* Object.prototype.toString's answer with the inherited @@toStringTag
   * ("[object EventTarget]", "[object Event]"), or NULL. */
  const char *(*string_tag)(const ScrDyn *d);
} ScrEventRefHooks;
extern SCR_TL const ScrEventRefHooks *scr_event_ref_hooks;

#endif /* SCR_EVENT_TARGET_H */
