/* WHATWG streams for checked-dynamic code: ReadableStream, WritableStream
 * and TransformStream with their default readers, writers and controllers,
 * and the queuing strategies, as untyped JavaScript reads them (globals and
 * node:stream/web). The algorithms follow Node 24's
 * lib/internal/webstreams step by step, including where Node departs from
 * the specification's promise usage (its read fast path, the lazily
 * materialized closed promises), so promise jobs run in Node's order.
 *
 * Every interface is a dyn handle class (scr_dyn_handle_class.c): its
 * constructor value, prototype members and brand checks come from the
 * handle tables at the end of this file. Algorithm state is refcounted C
 * structs the cycle collector traces (WsObj); user callbacks and values are
 * dyn values.
 *
 * Promise steps: "upon settlement" is scr_promise_react, which runs as a
 * reaction job in subscription order, as PromisePrototypeThen does. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct WsReadable WsReadable;
typedef struct WsReader WsReader;
typedef struct WsRController WsRController;
typedef struct WsReadRequest WsReadRequest;
typedef struct WsPullInto WsPullInto;
typedef struct WsByob WsByob;
typedef struct WsTee WsTee;

static void ws_oom(void) { scr_trap("scriptc: out of memory\n"); }

static void *ws_alloc(size_t size) {
  void *p = calloc(1, size);
  if (!p) ws_oom();
  return p;
}

/* ── collected state ───────────────────────────────────────────────── */

/* Every algorithm state starts with WsObj and carries a cycle header: a
 * stream, its controller and its reader point at one another, as Node's
 * objects do, and user callbacks close over their handles, so the cycle
 * collector reclaims them. A type's trace visits every reference the state
 * holds to another state, a promise or a dyn value (every heap dyn value
 * carries a header); drop releases those references, or in a collection
 * (gc) none of them, since the collector settles what trace visits, and
 * frees the state's own buffers. */
typedef struct WsObjType {
  void (*trace)(void *obj, ScrTraceVisit visit, void *ctx);
  void (*drop)(void *obj, bool gc);
  /* For the states a class's handles show: the class name and its
   * getters. */
  const char *cls;
  const ScrDynHandleAccessor *accessors;
} WsObjType;

/* `own` holds the properties a program set on the state's object: handles
 * compare by their state, so every handle shows them. */
typedef struct WsObj {
  size_t rc;
  const WsObjType *type;
  ScrDyn *own; /* +1, or NULL */
} WsObj;

static void ws_obj_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsObj *o = obj;
  if (o->own) visit(o->own, ctx);
  o->type->trace(obj, visit, ctx);
}

static void ws_obj_gcfree(void *obj) {
  ((WsObj *)obj)->type->drop(obj, true);
  scr_obj_free_note();
  scr_cyc_free(obj);
}

static void ws_obj_destroy(void *obj) {
  WsObj *o = obj;
  if (o->own) scr_dyn_release(o->own);
  o->type->drop(obj, false);
  scr_obj_free_note();
  scr_cyc_free(obj);
}

static ScrCycType ws_cyc_type = {ws_obj_trace, ws_obj_gcfree, SCR_CYC_KIND_NONE, 0};

static void *ws_obj_new(size_t size, const WsObjType *type) {
  WsObj *o = scr_cyc_alloc(size, &ws_cyc_type);
  o->rc = 1;
  o->type = type;
  scr_obj_alloc_note();
  return o;
}

static void *ws_retain(void *obj) {
  ((WsObj *)obj)->rc++;
  return obj;
}

static void ws_release(void *obj) {
  WsObj *o = obj;
  if (!o) return;
  if (--o->rc == 0) {
    scr_cyc_dead(o);
    scr_rc_destroy(o, ws_obj_destroy);
  } else {
    scr_cyc_released(o);
  }
}

/* The classes' getters (scr_dyn_handle_class.c), which own properties do
 * not shadow. */
static const ScrDynHandleAccessor ws_readable_accessors[] = {{"locked", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_reader_accessors[] = {{"closed", true}, {NULL, false}};
static const ScrDynHandleAccessor ws_rcontroller_accessors[] = {{"desiredSize", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_byob_controller_accessors[] = {
    {"byobRequest", false}, {"desiredSize", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_byob_request_accessors[] = {{"view", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_writable_accessors[] = {{"locked", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_writer_accessors[] = {
    {"closed", true}, {"desiredSize", false}, {"ready", true}, {NULL, false}};
static const ScrDynHandleAccessor ws_wcontroller_accessors[] = {{"signal", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_transform_accessors[] = {{"readable", false}, {"writable", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_tcontroller_accessors[] = {{"desiredSize", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_text_encoder_accessors[] = {
    {"encoding", false}, {"readable", false}, {"writable", false}, {NULL, false}};
static const ScrDynHandleAccessor ws_text_decoder_accessors[] = {
    {"encoding", false}, {"fatal", false}, {"ignoreBOM", false}, {"readable", false}, {"writable", false}, {NULL, false}};

static void ws_visit(const void *child, ScrTraceVisit visit, void *ctx) {
  if (child) visit((void *)child, ctx);
}

static void ws_drop_dyn(ScrDyn *d, bool gc) {
  if (d && !gc) scr_dyn_release(d);
}

static void ws_drop_promise(ScrPromise *p, bool gc) {
  if (p && !gc) scr_promise_release(p);
}

static void ws_drop_obj(void *o, bool gc) {
  if (o && !gc) ws_release(o);
}

/* ── values and errors ─────────────────────────────────────────────── */

static ScrDyn *ws_undef(void) { return scr_dyn_retain(scr_dyn_undefined()); }

static bool ws_is_object(const ScrDyn *v) {
  return v && v->kind != SCR_DYN_NULL && (v->kind == SCR_DYN_FUNC || scr_dyn_is_object(v));
}

/* The pending exception as a dyn value (+1); the cell is cleared. */
static ScrDyn *ws_take_pending(void) {
  ScrCaught *c = scr_exc_take();
  ScrDyn *d = scr_caught_to_dyn(c);
  scr_caught_release(c);
  return d;
}

/* ERR_INVALID_STATE as Node's ERR_INVALID_STATE.TypeError: pending. */
static void ws_state_error(const char *message) {
  char buf[256];
  int n = snprintf(buf, sizeof buf, "Invalid state: %s", message);
  scr_throw_error_msg_code(SCR_ERR_TYPE, buf, (size_t)n, "ERR_INVALID_STATE");
}

static ScrDyn *ws_state_error_value(const char *message) {
  ws_state_error(message);
  return ws_take_pending();
}

/* ERR_INVALID_ARG_VALUE.RangeError: "The property 'name' is invalid.
 * Received <value>". */
static void ws_range_arg_value(const char *name, const ScrDyn *got) {
  char inspected[64];
  const char *text = scr_dyn_inspect_lite(got, inspected, sizeof inspected);
  char buf[256];
  int n = snprintf(buf, sizeof buf, "The %s '%s' is invalid. Received %s",
                   strchr(name, '.') ? "property" : "argument", name, text);
  scr_throw_error_msg_code(SCR_ERR_RANGE, buf, (size_t)n, "ERR_INVALID_ARG_VALUE");
}

/* validateObject with Node's kValidateObjectAllowObjects (null refused) or
 * kValidateObjectAllowObjectsAndNull. */
static bool ws_validate_object(const ScrDyn *value, const char *name, bool allow_null) {
  if (value->kind == SCR_DYN_NULL ? allow_null : ws_is_object(value)) return true;
  scr_dyn_arg_type_fail(name, "of type object", value);
  return false;
}

/* value[name] through Get (getters run); +1, or NULL with the exception
 * pending. undefined and null answer undefined, as optional chaining does,
 * and so does a primitive, whose own members JavaScript reads as absent. */
static ScrDyn *ws_get(const ScrDyn *object, const char *name) {
  if (object->kind == SCR_DYN_UNDEF || object->kind == SCR_DYN_NULL) return ws_undef();
  if (object->kind == SCR_DYN_BOOL || object->kind == SCR_DYN_NUM || object->kind == SCR_DYN_STR ||
      object->kind == SCR_DYN_BIGINT || object->kind == SCR_DYN_SYMBOL)
    return ws_undef();
  if (object->kind == SCR_DYN_HANDLE || object->kind == SCR_DYN_BYTES) {
    ScrStr *key = scr_str_new(name, strlen(name));
    ScrDyn *value = object->kind == SCR_DYN_HANDLE ? scr_dyn_handle_key_get(object, key)
                                                   : scr_dyn_bytes_key_get(object, key);
    scr_str_release(key);
    return value;
  }
  ScrStr *key = scr_str_new(name, strlen(name));
  ScrDyn *k = scr_dyn_new_str(key);
  scr_str_release(key);
  ScrDyn *value = scr_dyn_reflect_get((ScrDyn *)object, k, (ScrDyn *)object);
  scr_dyn_release(k);
  if (!value && !scr_exc_pending()) value = ws_undef();
  return value;
}

/* fn.call(self, ...args): +1, or NULL with the exception pending. */
static ScrDyn *ws_call(const ScrDyn *fn, const ScrDyn *self, ScrDyn *const *args, size_t argc, const char *what) {
  scr_dyn_this_push_dyn((ScrDyn *)self);
  ScrDyn *result = scr_dyn_call(fn, args, argc, what);
  scr_dyn_this_pop();
  return result;
}

/* validateFunction(value, name): ERR_INVALID_ARG_TYPE for any value that
 * is not callable. */
static bool ws_validate_function(const ScrDyn *value, const char *name) {
  if (scr_dyn_is_callable(value)) return true;
  scr_dyn_arg_type_fail(name, "of type function", value);
  return false;
}

/* ── promises ──────────────────────────────────────────────────────── */

static SCR_TL ScrPromise *ws_resolved_promise; /* kResolvedPromise */

static ScrPromise *ws_resolved_singleton(void) {
  if (!ws_resolved_promise) {
    ws_resolved_promise = scr_promise_new();
    scr_promise_fulfill_ref(ws_resolved_promise, ws_undef(), scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  }
  return ws_resolved_promise;
}

static void ws_fulfill(ScrPromise *p, ScrDyn *value) {
  scr_promise_fulfill_ref(p, scr_dyn_retain(value), scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
}

static void ws_reject(ScrPromise *p, ScrDyn *reason) {
  scr_dyn_throw(scr_dyn_retain(reason));
  scr_promise_reject_pending(p);
}

/* PromiseResolve() and PromiseReject(e): fresh settled promises (+1). */
static ScrPromise *ws_promise_resolved(ScrDyn *value) {
  ScrPromise *p = scr_promise_new();
  ws_fulfill(p, value);
  return p;
}

static ScrPromise *ws_promise_rejected(ScrDyn *reason) {
  ScrPromise *p = scr_promise_new();
  ws_reject(p, reason);
  return p;
}

/* A rejected promise for the pending exception (+1). */
static ScrPromise *ws_promise_rejected_pending(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_reject_pending(p);
  return p;
}

/* setPromiseHandled. */
static void ws_set_handled(ScrPromise *p) { scr_promise_mark_handled(p); }

/* The settled value or reason of p as a dyn value (+1). */
static ScrDyn *ws_settled_value(ScrPromise *p) { return scr_promise_reason_dyn(p); }

/* The promise a `new Promise((r) => r(value))` makes, or an async
 * function's result promise when it returns value: a promise adopts through
 * its then job, a thenable through its resolve job, and any other value
 * fulfills. +1. */
static ScrPromise *ws_promise_resolving(ScrDyn *value) {
  if (value->kind == SCR_DYN_PROMISE) {
    ScrPromise *p = scr_promise_new();
    scr_promise_resolve_dyn(p, scr_dyn_retain(value));
    return p;
  }
  if (ws_is_object(value)) return scr_dyn_promise_resolve(value, NULL);
  return ws_promise_resolved(value);
}

/* PromiseResolve(value): a promise is itself. +1. */
static ScrPromise *ws_promise_resolve(ScrDyn *value) {
  if (value->kind == SCR_DYN_PROMISE) return scr_promise_retain(value->v.promise);
  return scr_dyn_promise_resolve(value, NULL);
}

/* Native promise reactions over collected contexts (WsObj, or NULL). ok and err borrow the
 * context and the value; a NULL step passes the settlement on (and marks
 * nothing). */
typedef void (*WsStep)(void *ctx, ScrDyn *value);

/* A step whose result promise the then() result adopts (+1, or NULL with
 * the exception pending). */
typedef ScrPromise *(*WsPStep)(void *ctx, ScrDyn *value);

typedef struct WsReaction {
  WsStep ok;
  WsStep err;
  WsPStep pok;
  WsPStep perr;
  void *ctx;           /* a WsObj (+1), or NULL */
  ScrPromise *derived; /* the then() result, settled by the steps' outcome */
} WsReaction;

static void ws_reaction_run(void *opaque, ScrPromise *settled) {
  WsReaction *r = opaque;
  bool rejected = scr_promise_is_rejected(settled);
  WsStep step = rejected ? r->err : r->ok;
  WsPStep pstep = rejected ? r->perr : r->pok;
  ScrDyn *value = ws_settled_value(settled);
  if (pstep) {
    ScrPromise *adopted = pstep(r->ctx, value);
    if (!adopted) {
      scr_promise_reject_pending(r->derived);
    } else {
      ScrDyn *box = scr_dyn_new_promise(adopted);
      scr_promise_release(adopted);
      scr_promise_resolve_dyn(r->derived, box);
    }
    scr_dyn_release(value);
    return;
  }
  if (step) step(r->ctx, value);
  if (r->derived) {
    if (scr_exc_pending()) scr_promise_reject_pending(r->derived);
    else if (rejected && !step) ws_reject(r->derived, value);
    else {
      ScrDyn *u = ws_undef();
      ws_fulfill(r->derived, u);
      scr_dyn_release(u);
    }
  } else if (scr_exc_pending()) {
    /* A step's own throw in a reaction nobody observes: Node's then
     * result rejects unhandled, which reports. */
    ScrPromise *lost = ws_promise_rejected_pending();
    scr_promise_release(lost);
  }
  scr_dyn_release(value);
}

static void ws_reaction_drop(void *opaque) {
  WsReaction *r = opaque;
  ws_release(r->ctx);
  if (r->derived) scr_promise_release(r->derived);
  free(r);
}

static const ScrPromiseReaction ws_reaction = {ws_reaction_run, ws_reaction_drop};

/* PromisePrototypeThen(p, ok, err) with native steps; the caller's +1 on
 * ctx moves in. Answers the derived promise (+1) when want_derived. */
static ScrPromise *ws_then(ScrPromise *p, WsStep ok, WsStep err, void *ctx, bool want_derived) {
  WsReaction *r = ws_alloc(sizeof *r);
  r->ok = ok;
  r->err = err;
  r->ctx = ctx;
  ScrPromise *derived = NULL;
  if (want_derived) {
    derived = scr_promise_new();
    r->derived = scr_promise_retain(derived);
  }
  scr_promise_react(p, &ws_reaction, r);
  return derived;
}

/* PromisePrototypeThen(p, pok, perr) where the handlers return promises
 * the result adopts: the derived promise (+1). */
static ScrPromise *ws_then_adopt(ScrPromise *p, WsPStep pok, WsPStep perr, void *ctx) {
  WsReaction *r = ws_alloc(sizeof *r);
  r->pok = pok;
  r->perr = perr;
  r->ctx = ctx;
  ScrPromise *derived = scr_promise_new();
  r->derived = scr_promise_retain(derived);
  scr_promise_react(p, &ws_reaction, r);
  return derived;
}

/* `then(p, () => {})`: a promise fulfilled with undefined after p fulfills,
 * rejected with p's reason (+1). */
static ScrPromise *ws_then_void(ScrPromise *p) { return ws_then(p, NULL, NULL, NULL, true); }

/* thenAlgorithmResult (util.js): a non-object result continues from the
 * shared resolved promise; any other result through PromiseResolve. ctx
 * is borrowed. */
static void ws_then_algorithm_result(ScrDyn *result, WsStep ok, WsStep err, void *ctx) {
  if (!ws_is_object(result)) {
    ws_then(ws_resolved_singleton(), ok, NULL, ws_retain(ctx), false);
    return;
  }
  ScrPromise *p = ws_promise_resolve(result);
  if (!p) {
    /* PromiseResolve's then read threw: the algorithm result rejects. */
    p = ws_promise_rejected_pending();
  }
  ws_then(p, ok, err, ws_retain(ctx), false);
  scr_promise_release(p);
}

/* queueMicrotask(fn) with a native step; the caller's +1 on ctx moves in. */
static void ws_queue_microtask(WsStep step, void *ctx) {
  ws_then(ws_resolved_singleton(), step, NULL, ctx, false);
}

/* process.nextTick(fn) with a native step; the caller's +1 on ctx moves
 * in. The tick queue holds it until the step runs. */
typedef struct WsTick {
  WsStep step;
  void *ctx;
} WsTick;

static void *ws_tick_retain(void *p) { return p; }
static void ws_tick_release(void *p) {
  WsTick *t = p;
  ws_release(t->ctx);
  free(t);
}

static void ws_tick_run(ScrClosure *self) {
  WsTick *t = scr_box_get_ref(self->caps[0]);
  t->step(t->ctx, NULL);
}

static void ws_next_tick(WsStep step, void *ctx) {
  WsTick *t = ws_alloc(sizeof *t);
  t->step = step;
  t->ctx = ctx;
  ScrClosure *cb = scr_closure_new((void *)ws_tick_run, 1);
  cb->caps[0] = scr_box_new_obj(ws_tick_retain, ws_tick_release, NULL);
  scr_box_set_ref(cb->caps[0], t);
  scr_next_tick(cb);
}

/* A promise with its resolvers, settled at most once. */
typedef struct WsDeferred {
  ScrPromise *promise;
  bool settled;
} WsDeferred;

static void ws_deferred_init(WsDeferred *d) {
  d->promise = scr_promise_new();
  d->settled = false;
}

static void ws_deferred_resolve(WsDeferred *d, ScrDyn *value) {
  if (d->settled) return;
  d->settled = true;
  ws_fulfill(d->promise, value);
}

static void ws_deferred_resolve_undefined(WsDeferred *d) {
  ScrDyn *u = ws_undef();
  ws_deferred_resolve(d, u);
  scr_dyn_release(u);
}

/* resolve(promiseValue): adopts a promise the way a resolver called with
 * one does. */
static void ws_deferred_resolve_promise(WsDeferred *d, ScrPromise *value) {
  if (d->settled) return;
  d->settled = true;
  ScrDyn *box = scr_dyn_new_promise(value);
  scr_promise_resolve_dyn(d->promise, box);
}

static void ws_deferred_reject(WsDeferred *d, ScrDyn *reason) {
  if (d->settled) return;
  d->settled = true;
  ws_reject(d->promise, reason);
}

/* ── the queue (Queue's pairs, util.js) ───────────────────────────── */

typedef struct WsQueue {
  ScrDyn **values;
  double *sizes;
  size_t head, length, capacity;
} WsQueue;

static void ws_queue_push(WsQueue *q, ScrDyn *value, double size) {
  if (q->length == q->capacity) {
    size_t capacity = q->capacity ? q->capacity * 2 : 8;
    ScrDyn **values = malloc(capacity * sizeof *values);
    double *sizes = malloc(capacity * sizeof *sizes);
    if (!values || !sizes) ws_oom();
    for (size_t i = 0; i < q->length; i++) {
      values[i] = q->values[(q->head + i) % q->capacity];
      sizes[i] = q->sizes[(q->head + i) % q->capacity];
    }
    free(q->values);
    free(q->sizes);
    q->values = values;
    q->sizes = sizes;
    q->head = 0;
    q->capacity = capacity;
  }
  size_t at = (q->head + q->length) % q->capacity;
  q->values[at] = scr_dyn_retain(value);
  q->sizes[at] = size;
  q->length++;
}

/* Puts a value back at the front: a chunk a read only partly consumed. */
static void ws_queue_unshift(WsQueue *q, ScrDyn *value, double size) {
  if (q->length == q->capacity) {
    size_t capacity = q->capacity ? q->capacity * 2 : 8;
    ScrDyn **values = malloc(capacity * sizeof *values);
    double *sizes = malloc(capacity * sizeof *sizes);
    if (!values || !sizes) ws_oom();
    for (size_t i = 0; i < q->length; i++) {
      values[i] = q->values[(q->head + i) % q->capacity];
      sizes[i] = q->sizes[(q->head + i) % q->capacity];
    }
    free(q->values);
    free(q->sizes);
    q->values = values;
    q->sizes = sizes;
    q->head = 0;
    q->capacity = capacity;
  }
  q->head = q->length ? (q->head + q->capacity - 1) % q->capacity : 0;
  q->values[q->head] = scr_dyn_retain(value);
  q->sizes[q->head] = size;
  q->length++;
}

/* The front value (+1 moves out) and its size. */
static ScrDyn *ws_queue_shift(WsQueue *q, double *size) {
  ScrDyn *value = q->values[q->head];
  *size = q->sizes[q->head];
  q->head = (q->head + 1) % q->capacity;
  q->length--;
  if (q->length == 0) q->head = 0;
  return value;
}

static void ws_queue_drop(WsQueue *q, bool gc) {
  if (!gc)
    for (size_t i = 0; i < q->length; i++) scr_dyn_release(q->values[(q->head + i) % q->capacity]);
  free(q->values);
  free(q->sizes);
  memset(q, 0, sizeof *q);
}

static void ws_queue_reset(WsQueue *q) { ws_queue_drop(q, false); }

static void ws_queue_trace(const WsQueue *q, ScrTraceVisit visit, void *ctx) {
  for (size_t i = 0; i < q->length; i++) visit(q->values[(q->head + i) % q->capacity], ctx);
}

/* ── read requests ─────────────────────────────────────────────────── */

typedef struct WsReadRequestOps {
  /* Each step consumes the request. Values are borrowed. */
  void (*chunk)(WsReadRequest *r, ScrDyn *chunk);
  void (*close)(WsReadRequest *r);
  void (*error)(WsReadRequest *r, ScrDyn *error);
} WsReadRequestOps;

struct WsReadRequest {
  const WsReadRequestOps *ops;
  WsReadRequest *next;
  ScrPromise *promise; /* +1, or NULL */
  void *ctx;           /* a WsObj (+1), or NULL */
};

static ScrDyn *ws_read_result(ScrDyn *value, bool done) {
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "value", 5, scr_dyn_retain(value));
  scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(done));
  return result;
}

/* DefaultReadRequest. */
static void ws_default_chunk(WsReadRequest *r, ScrDyn *chunk) {
  ScrDyn *result = ws_read_result(chunk, false);
  ws_fulfill(r->promise, result);
  scr_dyn_release(result);
  scr_promise_release(r->promise);
  free(r);
}

static void ws_default_close(WsReadRequest *r) {
  ScrDyn *u = ws_undef();
  ScrDyn *result = ws_read_result(u, true);
  scr_dyn_release(u);
  ws_fulfill(r->promise, result);
  scr_dyn_release(result);
  scr_promise_release(r->promise);
  free(r);
}

static void ws_default_error(WsReadRequest *r, ScrDyn *error) {
  ws_reject(r->promise, error);
  scr_promise_release(r->promise);
  free(r);
}

static const WsReadRequestOps ws_default_request_ops = {ws_default_chunk, ws_default_close, ws_default_error};

/* A read into a byte stream's destination buffer: a BYOB reader's view, or
 * the buffer a default reader's autoAllocateChunkSize read makes. The
 * controller holds the pending descriptors in order, and the first is the
 * one a pull sees through its BYOB request. */
struct WsPullInto {
  WsPullInto *next;
  ScrBytes *view;      /* +1: the destination */
  size_t filled;       /* bytes of view written so far */
  size_t min;          /* the read answers once this many bytes are written */
  bool byob;           /* the result keeps view's element type */
  bool transferred;    /* view is over the storage the read took */
  ScrPromise *promise; /* +1 */
};

/* ── ReadableStream state ──────────────────────────────────────────── */

typedef enum { WS_STATE_READABLE, WS_STATE_CLOSED, WS_STATE_ERRORED } WsState;

/* Native algorithms for streams the runtime makes (tee branches, from()):
 * pull answers the algorithm's result (+1 dyn, or NULL with the exception
 * pending, or the parked sentinel), cancel a promise (+1). The context is
 * a WsObj the controller holds until it clears its algorithms. */
typedef struct WsSourceOps {
  ScrDyn *(*pull)(void *ctx, WsRController *c);
  ScrPromise *(*cancel)(void *ctx, WsRController *c, ScrDyn *reason);
} WsSourceOps;

struct WsReadable {
  WsObj obj;
  WsState state;
  bool disturbed;
  ScrDyn *stored_error;
  WsReader *reader;          /* +1 while locked */
  WsRController *controller; /* +1 */
  WsDeferred closed;         /* kIsClosedPromise, materialized on use */
  bool closed_materialized;
};

struct WsRController {
  WsObj obj;
  WsReadable *stream; /* +1 */
  WsQueue queue;
  double queue_total_size;
  double high_water_mark;
  bool started, close_requested, pull_again, pulling, algorithms_cleared;
  bool cancelled; /* the stream is being cancelled: a pending byob read's
                   * empty answer is undefined, not an empty view */
  /* The underlying source's algorithms (user source), or native ones. */
  ScrDyn *source;
  ScrDyn *pull_fn;
  ScrDyn *cancel_fn;
  ScrDyn *size_fn; /* NULL = the default size algorithm */
  const WsSourceOps *native;
  void *native_ctx; /* +1 */
  int native_branch; /* a tee branch's number */
  /* A byte stream (source.type "bytes"): reads fill buffers instead of
   * taking chunks, and its requests wait here. */
  bool bytes;
  double auto_allocate; /* source.autoAllocateChunkSize, 0 = none */
  WsPullInto *into_head, *into_tail;
  WsByob *byob; /* +1: the request the current pull answers, or NULL */
};

/* A ReadableStreamBYOBRequest: a view of what the pending read still needs.
 * One handle per pending request, invalidated when it is answered. */
struct WsByob {
  WsObj obj;
  WsRController *controller; /* +1 while attached */
};

struct WsReader {
  WsObj obj;
  WsReadable *stream; /* +1 while attached */
  WsReadRequest *head, *tail;
  size_t requests;
  /* The closed promise record, materialized on first observation: the
   * promise, and whether its resolvers are still live (PromiseWithResolvers)
   * or it was made settled. */
  ScrPromise *closed;
  bool closed_live;
  /* The tee reading through this reader (+1), which reacts to the
   * stream's error as Node's reaction to the closed promise does. */
  WsTee *tee;
};

static SCR_TL ScrDyn *ws_released_error;  /* "Reader released" */
static SCR_TL ScrDyn *ws_releasing_error; /* "Releasing reader" */
static SCR_TL ScrDyn *ws_writer_released_error_value; /* "Writer has been released" */
static SCR_TL bool ws_teardown_registered;

static void ws_teardown(void) {
  if (ws_released_error) scr_dyn_release(ws_released_error);
  if (ws_releasing_error) scr_dyn_release(ws_releasing_error);
  if (ws_writer_released_error_value) scr_dyn_release(ws_writer_released_error_value);
  if (ws_resolved_promise) scr_promise_release(ws_resolved_promise);
  ws_released_error = ws_releasing_error = ws_writer_released_error_value = NULL;
  ws_resolved_promise = NULL;
}

static void ws_register_teardown(void) {
  if (ws_teardown_registered) return;
  ws_teardown_registered = true;
  scr_atexit(ws_teardown);
}

static ScrDyn *ws_reader_released_error(void) {
  if (!ws_released_error) {
    ws_register_teardown();
    ws_released_error = ws_state_error_value("Reader released");
  }
  return ws_released_error;
}

static ScrDyn *ws_reader_releasing_error(void) {
  if (!ws_releasing_error) {
    ws_register_teardown();
    ws_releasing_error = ws_state_error_value("Releasing reader");
  }
  return ws_releasing_error;
}

static WsReadable *ws_readable_retain(WsReadable *s) { return ws_retain(s); }
static WsRController *ws_rcontroller_retain(WsRController *c) { return ws_retain(c); }
static WsReader *ws_reader_retain(WsReader *r) { return ws_retain(r); }
static void ws_readable_release(WsReadable *s) { ws_release(s); }
static void ws_reader_release(WsReader *r) { ws_release(r); }

static void ws_readable_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsReadable *s = obj;
  ws_visit(s->stored_error, visit, ctx);
  ws_visit(s->reader, visit, ctx);
  ws_visit(s->controller, visit, ctx);
  if (s->closed_materialized) ws_visit(s->closed.promise, visit, ctx);
}

static void ws_readable_drop(void *obj, bool gc) {
  WsReadable *s = obj;
  ws_drop_dyn(s->stored_error, gc);
  ws_drop_obj(s->reader, gc);
  ws_drop_obj(s->controller, gc);
  if (s->closed_materialized) ws_drop_promise(s->closed.promise, gc);
}

static const WsObjType ws_readable_type = {ws_readable_trace, ws_readable_drop, "ReadableStream", ws_readable_accessors};

static void ws_rcontroller_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsRController *c = obj;
  ws_visit(c->stream, visit, ctx);
  ws_queue_trace(&c->queue, visit, ctx);
  ws_visit(c->source, visit, ctx);
  ws_visit(c->pull_fn, visit, ctx);
  ws_visit(c->cancel_fn, visit, ctx);
  ws_visit(c->size_fn, visit, ctx);
  ws_visit(c->native_ctx, visit, ctx);
  ws_visit(c->byob, visit, ctx);
  for (WsPullInto *d = c->into_head; d; d = d->next) ws_visit(d->promise, visit, ctx);
}

static void ws_rcontroller_drop(void *obj, bool gc) {
  WsRController *c = obj;
  ws_queue_drop(&c->queue, gc);
  ws_drop_dyn(c->source, gc);
  ws_drop_dyn(c->pull_fn, gc);
  ws_drop_dyn(c->cancel_fn, gc);
  ws_drop_dyn(c->size_fn, gc);
  ws_drop_obj(c->native_ctx, gc);
  ws_drop_obj(c->byob, gc);
  while (c->into_head) {
    WsPullInto *d = c->into_head;
    c->into_head = d->next;
    ws_drop_promise(d->promise, gc);
    if (d->view) scr_bytes_release(d->view);
    free(d);
  }
  ws_drop_obj(c->stream, gc);
}

static const WsObjType ws_rcontroller_type = {ws_rcontroller_trace, ws_rcontroller_drop, "ReadableStreamDefaultController", ws_rcontroller_accessors};

static void ws_byob_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsByob *b = obj;
  ws_visit(b->controller, visit, ctx);
}

static void ws_byob_drop(void *obj, bool gc) {
  WsByob *b = obj;
  ws_drop_obj(b->controller, gc);
}

static const WsObjType ws_byob_type = {ws_byob_trace, ws_byob_drop, "ReadableStreamBYOBRequest", ws_byob_request_accessors};
static const WsObjType ws_byob_controller_type = {ws_rcontroller_trace, ws_rcontroller_drop, "ReadableByteStreamController", ws_byob_controller_accessors};

static void ws_reader_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsReader *r = obj;
  ws_visit(r->stream, visit, ctx);
  ws_visit(r->closed, visit, ctx);
  ws_visit(r->tee, visit, ctx);
  for (WsReadRequest *q = r->head; q; q = q->next) {
    ws_visit(q->promise, visit, ctx);
    ws_visit(q->ctx, visit, ctx);
  }
}

static void ws_reader_drop(void *obj, bool gc) {
  WsReader *r = obj;
  while (r->head) {
    WsReadRequest *q = r->head;
    r->head = q->next;
    ws_drop_promise(q->promise, gc);
    ws_drop_obj(q->ctx, gc);
    free(q);
  }
  ws_drop_promise(r->closed, gc);
  ws_drop_obj(r->tee, gc);
  ws_drop_obj(r->stream, gc);
}

static const WsObjType ws_reader_type = {ws_reader_trace, ws_reader_drop, "ReadableStreamDefaultReader", ws_reader_accessors};
static const WsObjType ws_byob_reader_type = {ws_reader_trace, ws_reader_drop, "ReadableStreamBYOBReader", ws_reader_accessors};

/* ── handles ───────────────────────────────────────────────────────── */

/* A handle over a state (+1); the collector traces the handle's edge to
 * it. */
static ScrDyn *ws_box(void *state, ScrDynHandleTag tag) {
  ScrDyn *d = scr_dyn_new_handle(state, tag);
  d->v.handle.traced = true;
  return d;
}

static ScrDyn *ws_stream_box(WsReadable *s) { return ws_box(s, SCR_DYNH_WS_READABLE); }
static ScrDyn *ws_reader_box(WsReader *r) { return ws_box(r, SCR_DYNH_WS_READER); }
static ScrDyn *ws_byob_reader_box(WsReader *r) { return ws_box(r, SCR_DYNH_WS_BYOB_READER); }
static ScrDyn *ws_rcontroller_box(WsRController *c) {
  return ws_box(c, c->bytes ? SCR_DYNH_WS_BYOB_CONTROLLER : SCR_DYNH_WS_RCONTROLLER);
}
static ScrDyn *ws_byob_box(WsByob *b) { return ws_box(b, SCR_DYNH_WS_BYOB_REQUEST); }

static WsReadable *ws_stream_of(const ScrDyn *d) {
  return d && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_WS_READABLE ? d->v.handle.ptr : NULL;
}

static void ws_install(void);

/* Byte streams (below): their pending reads are buffers, so closing or
 * erroring the stream settles them here. */
static void ws_bytes_settle(WsRController *c, ScrDyn *error, bool done);
static void ws_bytes_before_pull(WsRController *c);
static ScrDyn *ws_bytes_read(WsReader *r);
static ScrDyn *ws_byob_read(WsReader *r, ScrDyn *view, ScrDyn *options);

/* ── ReadableStream abstract operations ───────────────────────────── */

static bool ws_readable_locked(WsReadable *s) { return s->reader != NULL; }

static void ws_rcontroller_clear_algorithms(WsRController *c) {
  if (c->algorithms_cleared) return;
  c->algorithms_cleared = true;
  ScrDyn *source = c->source, *pull = c->pull_fn, *cancel = c->cancel_fn, *size = c->size_fn;
  void *native_ctx = c->native_ctx;
  c->source = c->pull_fn = c->cancel_fn = c->size_fn = NULL;
  c->native_ctx = NULL;
  if (source) scr_dyn_release(source);
  if (pull) scr_dyn_release(pull);
  if (cancel) scr_dyn_release(cancel);
  if (size) scr_dyn_release(size);
  ws_release(native_ctx);
}

static void ws_readable_close(WsReadable *s) {
  s->state = WS_STATE_CLOSED;
  /* Hold the reader across the settlements below: a promise reaction runs
   * while they settle, and one that releases the lock can drop the reader's
   * last reference before the requests are answered. */
  WsReader *r = s->reader;
  if (r) ws_reader_retain(r);
  if (s->closed_materialized) ws_deferred_resolve_undefined(&s->closed);
  if (s->controller && s->controller->bytes) ws_bytes_settle(s->controller, NULL, true);
  if (!r) return;
  if (r->closed && r->closed_live) {
    r->closed_live = false;
    ScrDyn *u = ws_undef();
    ws_fulfill(r->closed, u);
    scr_dyn_release(u);
  }
  while (r->head) {
    WsReadRequest *q = r->head;
    r->head = q->next;
    if (!r->head) r->tail = NULL;
    r->requests--;
    q->ops->close(q);
  }
  ws_reader_release(r);
}

static void ws_tee_source_error(WsTee *t, ScrDyn *error);

static void ws_readable_error(WsReadable *s, ScrDyn *error) {
  s->state = WS_STATE_ERRORED;
  s->stored_error = scr_dyn_retain(error);
  /* Hold the reader across the settlements below, as ws_readable_close
   * does: a rejection reaction can release the lock and drop the reader's
   * last reference. */
  WsReader *r = s->reader;
  if (r) ws_reader_retain(r);
  if (s->controller && s->controller->bytes) ws_bytes_settle(s->controller, error, false);
  if (s->closed_materialized) {
    ws_set_handled(s->closed.promise);
    ws_deferred_reject(&s->closed, error);
  }
  if (!r) return;
  if (r->closed && r->closed_live) {
    r->closed_live = false;
    ws_set_handled(r->closed);
    ws_reject(r->closed, error);
  }
  if (r->tee) ws_tee_source_error(r->tee, error);
  while (r->head) {
    WsReadRequest *q = r->head;
    r->head = q->next;
    if (!r->head) r->tail = NULL;
    r->requests--;
    q->ops->error(q, error);
  }
  ws_reader_release(r);
}

static void ws_readable_add_read_request(WsReadable *s, WsReadRequest *q) {
  WsReader *r = s->reader;
  q->next = NULL;
  if (r->tail) r->tail->next = q;
  else r->head = q;
  r->tail = q;
  r->requests++;
}

static void ws_readable_fulfill_read_request(WsReadable *s, ScrDyn *chunk) {
  WsReader *r = s->reader;
  WsReadRequest *q = r->head;
  r->head = q->next;
  if (!r->head) r->tail = NULL;
  r->requests--;
  q->ops->chunk(q, chunk);
}

static ScrPromise *ws_rcontroller_cancel_steps(WsRController *c, ScrDyn *reason);

/* readableStreamCancel: +1 promise. */
static ScrPromise *ws_readable_cancel(WsReadable *s, ScrDyn *reason) {
  s->disturbed = true;
  if (s->state == WS_STATE_CLOSED) {
    ScrDyn *u = ws_undef();
    ScrPromise *p = ws_promise_resolved(u);
    scr_dyn_release(u);
    return p;
  }
  if (s->state == WS_STATE_ERRORED) return ws_promise_rejected(s->stored_error);
  if (s->controller) s->controller->cancelled = true;
  ws_readable_close(s);
  ScrPromise *source = ws_rcontroller_cancel_steps(s->controller, reason);
  ScrPromise *result = ws_then_void(source);
  scr_promise_release(source);
  return result;
}

/* readerClosedPromise: the reader's closed promise, materialized. Borrowed. */
static ScrPromise *ws_reader_closed_promise(WsReader *r) {
  if (r->closed) return r->closed;
  WsReadable *s = r->stream;
  if (!s) {
    r->closed = ws_promise_rejected(ws_reader_released_error());
    ws_set_handled(r->closed);
    r->closed_live = false;
  } else if (s->state == WS_STATE_READABLE) {
    r->closed = scr_promise_new();
    r->closed_live = true;
  } else if (s->state == WS_STATE_CLOSED) {
    ScrDyn *u = ws_undef();
    r->closed = ws_promise_resolved(u);
    scr_dyn_release(u);
    r->closed_live = false;
  } else {
    r->closed = ws_promise_rejected(s->stored_error);
    ws_set_handled(r->closed);
    r->closed_live = false;
  }
  return r->closed;
}

/* readableStreamReaderGenericRelease. */
static void ws_reader_generic_release(WsReader *r) {
  WsReadable *s = r->stream;
  if (s->state == WS_STATE_READABLE) {
    if (r->closed) {
      if (r->closed_live) {
        r->closed_live = false;
        ws_reject(r->closed, ws_reader_released_error());
      }
      ws_set_handled(r->closed);
    }
  } else if (r->closed) {
    scr_promise_release(r->closed);
    r->closed = NULL;
  }
  s->reader = NULL;
  r->stream = NULL;
  ws_reader_release(r); /* the stream's reference */
  ws_readable_release(s);
}

/* readableStreamDefaultReaderRelease. */
static void ws_reader_release_lock(WsReader *r) {
  WsReadable *s = r->stream;
  if (s && s->controller && s->controller->bytes)
    ws_bytes_settle(s->controller, ws_reader_releasing_error(), false);
  ws_reader_retain(r);
  ws_reader_generic_release(r);
  while (r->head) {
    WsReadRequest *q = r->head;
    r->head = q->next;
    if (!r->head) r->tail = NULL;
    r->requests--;
    q->ops->error(q, ws_reader_releasing_error());
  }
  ws_reader_release(r);
}

/* setupReadableStreamDefaultReader: false with the exception pending. */
/* setupReadableStreamDefaultReader: the new reader (+1), or NULL with the
 * exception pending. */
static WsReader *ws_reader_new(WsReadable *s, bool byob) {
  if (ws_readable_locked(s)) {
    ws_state_error("ReadableStream is locked");
    return NULL;
  }
  WsReader *r = ws_obj_new(sizeof *r, byob ? &ws_byob_reader_type : &ws_reader_type);
  r->stream = ws_readable_retain(s);
  s->reader = ws_reader_retain(r);
  return r;
}

/* ── the default controller ────────────────────────────────────────── */

static bool ws_rcontroller_can_close_or_enqueue(WsRController *c) {
  return !c->close_requested && c->stream->state == WS_STATE_READABLE;
}

/* The "already closed" TypeError a controller's close()/enqueue() raises:
 * a default controller always names itself, while a byte controller names
 * itself once its close was requested and names the stream once the stream
 * itself closed or errored (Node's ReadableByteStreamController order). */
static void ws_rcontroller_closed_error(WsRController *c) {
  ws_state_error(!c->bytes || c->close_requested ? "Controller is already closed"
                                                 : "ReadableStream is already closed");
}

static void ws_rcontroller_pull(WsRController *c);

static bool ws_rcontroller_should_call_pull(WsRController *c) {
  WsReadable *s = c->stream;
  if (c->close_requested || s->state != WS_STATE_READABLE || !c->started) return false;
  if (s->reader && (s->reader->requests || c->into_head)) return true;
  return c->high_water_mark - c->queue_total_size > 0;
}

static void ws_rcontroller_call_pull_if_needed(WsRController *c) {
  if (ws_rcontroller_should_call_pull(c)) ws_rcontroller_pull(c);
}

static void ws_rcontroller_error(WsRController *c, ScrDyn *error) {
  WsReadable *s = c->stream;
  if (s->state != WS_STATE_READABLE) return;
  ws_queue_reset(&c->queue);
  c->queue_total_size = 0;
  ws_rcontroller_clear_algorithms(c);
  ws_readable_error(s, error);
}

static void ws_rcontroller_close(WsRController *c) {
  if (!ws_rcontroller_can_close_or_enqueue(c)) return;
  c->close_requested = true;
  if (!c->queue.length) {
    ws_rcontroller_clear_algorithms(c);
    ws_readable_close(c->stream);
  }
}

/* ReadableByteStreamControllerClose: a read that already holds bytes answers
 * with them before the stream ends. A BYOB read cannot return half an element,
 * so a partially filled destination errors the stream and close() re-throws
 * that error, as Node's "Partial read" does. Byte queued data defers the close
 * (closeRequested names the controller afterwards); with the queue empty the
 * stream closes without that flag, so a later close() names the stream. A read
 * still waiting for its first byte is answered as an end here; Node leaves it
 * unsettled forever.
 *
 * Only the close() a program calls itself re-throws. The internal closers (a
 * teed branch's EOF, a source adapter's sink) run inside a reaction, where
 * Node's throw becomes that reaction's rejection while the stream stays
 * errored, so `surface = false` leaves the pending read the error and raises
 * nothing. Answers true when a partially filled BYOB read was errored. */
static bool ws_bytes_close(WsRController *c, bool surface) {
  if (!ws_rcontroller_can_close_or_enqueue(c)) return false;
  WsPullInto *d = c->into_head;
  if (d && d->filled) {
    size_t width = scr_bytes_elem_size(d->view->elem);
    if (d->byob && width && d->filled % width) {
      ScrDyn *error = ws_state_error_value("Partial read");
      ws_rcontroller_error(c, error);
      if (surface && !scr_exc_pending()) scr_dyn_throw(scr_dyn_retain(error));
      scr_dyn_release(error);
      return true;
    }
  }
  if (c->queue.length) {
    c->close_requested = true;
    return false;
  }
  ws_rcontroller_clear_algorithms(c);
  ws_readable_close(c->stream);
  return false;
}

/* readableStreamDefaultControllerEnqueue: false with the exception pending
 * (the size algorithm threw, or its size was invalid; the stream errors). */
static bool ws_rcontroller_enqueue(WsRController *c, ScrDyn *chunk) {
  WsReadable *s = c->stream;
  if (c->close_requested || s->state != WS_STATE_READABLE) return true;
  if (s->reader && s->reader->requests) {
    ws_readable_fulfill_read_request(s, chunk);
  } else if (!c->size_fn) {
    ws_queue_push(&c->queue, chunk, 1);
    c->queue_total_size++;
    if (c->started && c->high_water_mark - c->queue_total_size > 0) ws_rcontroller_pull(c);
    return true;
  } else {
    ScrDyn *size_fn = scr_dyn_retain(c->size_fn);
    ScrDyn *size = ws_call(size_fn, scr_dyn_undefined(), &chunk, 1, "strategy.size");
    scr_dyn_release(size_fn);
    double coerced = NAN;
    if (size) {
      coerced = scr_dyn_number_coerce(size);
      if (!scr_exc_pending() && (isnan(coerced) || coerced < 0 || isinf(coerced)))
        ws_range_arg_value("size", size);
      scr_dyn_release(size);
    }
    if (scr_exc_pending()) {
      ScrDyn *error = ws_take_pending();
      ws_rcontroller_error(c, error);
      scr_dyn_throw(error);
      return false;
    }
    ws_queue_push(&c->queue, chunk, coerced);
    c->queue_total_size += coerced;
  }
  ws_rcontroller_call_pull_if_needed(c);
  return true;
}

static ScrDyn *ws_rcontroller_desired_size(WsRController *c) {
  switch (c->stream->state) {
  case WS_STATE_ERRORED: return scr_dyn_new_null();
  case WS_STATE_CLOSED: return scr_dyn_new_num(0);
  default: return scr_dyn_new_num(c->high_water_mark - c->queue_total_size);
  }
}

/* A pull the source answered while another pull was in flight waits here:
 * a native source can answer inside the pull (the web adapters deliver a
 * buffered remainder synchronously), and pulling again in that same stack
 * would recurse once per queued read. The spec's pull loop spends a promise
 * settlement between pulls; this does the same. */
static void ws_pull_again_step(void *ctx, ScrDyn *value) {
  (void)value;
  WsRController *c = ctx;
  ws_rcontroller_call_pull_if_needed(c);
}

static void ws_pull_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  WsRController *c = ctx;
  c->pulling = false;
  if (c->pull_again) {
    c->pull_again = false;
    if (c->native) {
      /* A native source answers inside the pull; pulling again in this stack
       * would recurse once per queued read. */
      ws_queue_microtask(ws_pull_again_step, ws_rcontroller_retain(c));
    } else {
      /* A program's pull algorithm settles through its promise reaction, as
       * the specification's ordering has it. */
      ws_rcontroller_call_pull_if_needed(c);
    }
  }
}

static void ws_pull_rejected(void *ctx, ScrDyn *error) {
  ws_rcontroller_error(ctx, error);
}

/* The parked algorithm result (kParkedAlgorithmResult): the algorithm
 * settles the pull itself. */
static ScrDyn ws_parked_value;
#define WS_PARKED (&ws_parked_value)

static void ws_rcontroller_pull(WsRController *c) {
  if (c->pulling) {
    c->pull_again = true;
    return;
  }
  c->pulling = true;
  if (c->bytes) ws_bytes_before_pull(c);
  ScrDyn *result;
  if (c->native) {
    result = c->native->pull(c->native_ctx, c);
  } else if (c->pull_fn) {
    ScrDyn *controller = ws_rcontroller_box(c);
    ScrDyn *pull = scr_dyn_retain(c->pull_fn);
    ScrDyn *source = scr_dyn_retain(c->source);
    result = ws_call(pull, source, &controller, 1, "source.pull");
    scr_dyn_release(pull);
    scr_dyn_release(source);
    scr_dyn_release(controller);
  } else {
    result = ws_undef(); /* nonOpCallback */
  }
  if (result == WS_PARKED) return;
  if (!result) {
    ScrPromise *rejected = ws_promise_rejected_pending();
    ws_then(rejected, ws_pull_fulfilled, ws_pull_rejected, ws_rcontroller_retain(c), false);
    scr_promise_release(rejected);
    return;
  }
  ws_then_algorithm_result(result, ws_pull_fulfilled, ws_pull_rejected, c);
  scr_dyn_release(result);
}

/* readableStreamDefaultControllerCancelSteps: the cancel algorithm's
 * promise (+1). */
static ScrPromise *ws_rcontroller_cancel_steps(WsRController *c, ScrDyn *reason) {
  ws_queue_reset(&c->queue);
  c->queue_total_size = 0;
  ScrPromise *result;
  if (c->native) {
    result = c->native->cancel(c->native_ctx, c, reason);
  } else if (c->cancel_fn) {
    /* createPromiseCallback1Param: an async arrow around the call. */
    ScrDyn *cancel = scr_dyn_retain(c->cancel_fn);
    ScrDyn *source = scr_dyn_retain(c->source);
    ScrDyn *r = ws_call(cancel, source, &reason, 1, "source.cancel");
    scr_dyn_release(cancel);
    scr_dyn_release(source);
    if (!r) {
      result = ws_promise_rejected_pending();
    } else {
      result = ws_promise_resolving(r);
      scr_dyn_release(r);
    }
  } else {
    ScrDyn *u = ws_undef(); /* nonOpCancel */
    result = ws_promise_resolved(u);
    scr_dyn_release(u);
  }
  ws_rcontroller_clear_algorithms(c);
  return result;
}

/* readableStreamDefaultControllerPullSteps. */
static void ws_rcontroller_pull_steps(WsRController *c, WsReadRequest *q) {
  WsReadable *s = c->stream;
  if (c->queue.length) {
    double size;
    ScrDyn *chunk = ws_queue_shift(&c->queue, &size);
    c->queue_total_size = fmax(0, c->queue_total_size - size);
    if (c->close_requested && !c->queue.length) {
      ws_rcontroller_clear_algorithms(c);
      ws_readable_close(s);
    } else if (!c->close_requested && c->started && c->high_water_mark - c->queue_total_size > 0) {
      ws_rcontroller_pull(c);
    }
    q->ops->chunk(q, chunk);
    scr_dyn_release(chunk);
    return;
  }
  ws_readable_add_read_request(s, q);
  if (c->started) ws_rcontroller_pull(c);
}

/* ── byte streams ──────────────────────────────────────────────────── */

/* Defined below: the read path's boxes and the reader's own read request. */
static ScrDyn *ws_promise_box(ScrPromise *p);
static ScrDyn *ws_rejected_pending_box(void);
static ScrDyn *ws_reader_detached(void);
static void ws_reader_read_request(WsReader *r, WsReadRequest *q);

/* The public way to spell the error a byte stream's reads answer with. */

/* `count` bytes of `view`'s range, from `from`, as a Uint8Array (+1). The
 * BYOB request's view is always a Uint8Array, whatever the reader's own
 * view's element type is. */
static ScrBytes *ws_u8_window(const ScrBytes *view, size_t from, size_t count) {
  ScrBytes *owner = view->backing ? view->backing : (ScrBytes *)view;
  double offset = (double)(view->data - owner->data) + (double)from;
  return scr_bytes_buffer_view(owner, SCR_BYTES_U8, offset, true, (double)count);
}

/* The first `bytes` bytes of a read destination, in its own element type:
 * what a BYOB read answers with (a DataView stays a DataView). +1. */
static ScrBytes *ws_view_prefix(const ScrBytes *view, size_t bytes) {
  size_t width = scr_bytes_elem_size(view->elem);
  ScrBytes *prefix = scr_bytes_subarray((ScrBytes *)view, 0, (double)(width ? bytes / width : bytes));
  if (prefix && view->is_data_view) {
    prefix->is_data_view = true;
    prefix->elem = SCR_BYTES_U8;
    prefix->len = bytes;
  }
  return prefix;
}

static void ws_copy_bytes(ScrBytes *dst, size_t dst_off, const ScrBytes *src, size_t src_off, size_t n) {
  if (src->shared || dst->shared) {
    uint8_t block[512];
    while (n) {
      size_t take = n < sizeof block ? n : sizeof block;
      scr_bytes_read(src, src_off, block, take);
      scr_bytes_write(dst, dst_off, block, take);
      src_off += take;
      dst_off += take;
      n -= take;
    }
  } else if (n) {
    memcpy(dst->data + dst_off, src->data + src_off, n);
  }
}

static WsPullInto *ws_pull_into_new(ScrBytes *view, size_t min, bool byob, bool transferred,
                                    ScrPromise *promise) {
  WsPullInto *d = ws_alloc(sizeof *d);
  d->view = scr_bytes_retain(view);
  d->min = min;
  d->byob = byob;
  d->transferred = transferred;
  d->promise = scr_promise_retain(promise);
  return d;
}

static void ws_pull_into_enqueue(WsRController *c, WsPullInto *d) {
  d->next = NULL;
  if (c->into_tail) c->into_tail->next = d;
  else c->into_head = d;
  c->into_tail = d;
}

/* The bytes the pending read still needs. */
static size_t ws_pull_into_remaining(const WsPullInto *d) {
  size_t size = (size_t)scr_bytes_byte_len(d->view);
  return d->filled < size ? size - d->filled : 0;
}

/* Writes up to `n` bytes of `src` (from `offset`) into the pending read:
 * how many it took. */
static size_t ws_pull_into_write(WsPullInto *d, const ScrBytes *src, size_t offset, size_t n) {
  size_t take = ws_pull_into_remaining(d);
  if (take > n) take = n;
  if (take) {
    ws_copy_bytes(d->view, d->filled, src, offset, take);
    d->filled += take;
  }
  return take;
}

/* A BYOB read takes the caller's buffer as pull-into runs, before any byte
 * arrives: Node transfers the destination's buffer into the promise, so the
 * caller's buffer is detached (its bytes are gone; the storage now belongs
 * to the answer) and the read writes into a view over the transferred
 * storage at the destination's own offset, with its element type and brand.
 * A length-form typed array (new Uint8Array(8)) IS its own storage, so the
 * destination itself is the owner; any alias of the storage loses the bytes
 * with it. Answers the view (+1), or NULL with Node's TypeError pending when
 * the storage cannot be transferred (a pooled Buffer, a WebAssembly.Memory
 * view); NULL with nothing pending means the build cannot transfer (the read
 * then writes the destination and answers a copy). */
static ScrBytes *ws_byob_take_destination(ScrBytes *dest, bool *transferred) {
  ScrBytes *owner = dest->backing ? dest->backing : dest;
  /* the destination's range is read BEFORE the transfer: taking the owner
   * leaves it detached with length 0 */
  size_t offset = (size_t)(dest->data - owner->data);
  double capacity = dest->is_data_view ? scr_bytes_byte_len(dest) : (double)dest->len;
  ScrBytes *fresh = scr_bytes_take_owner(owner);
  *transferred = fresh != NULL;
  if (fresh == NULL) return NULL;
  ScrBytes *answer =
      scr_bytes_buffer_view(fresh, dest->elem, (double)offset, true, capacity);
  scr_bytes_release(fresh);
  if (answer == NULL) return NULL;
  if (dest->is_data_view) {
    answer->is_data_view = true;
    answer->elem = SCR_BYTES_U8;
    answer->len = (size_t)capacity;
  }
  if (dest->is_buffer) answer->is_buffer = true;
  return answer;
}

/* The read's result: a fresh view holding the bytes written (the caller's
 * buffer is detached right after, so the answer cannot alias it). */
static ScrBytes *ws_pull_into_copy(const ScrBytes *view, size_t bytes) {
  size_t width = scr_bytes_elem_size(view->elem);
  ScrBytes *copy = scr_bytes_new(view->elem, (double)(width ? bytes / width : bytes));
  if (copy == NULL) return NULL;
  ws_copy_bytes(copy, 0, view, 0, bytes);
  if (view->is_data_view) {
    copy->is_data_view = true;
    copy->elem = SCR_BYTES_U8;
    copy->len = bytes;
  }
  return copy;
}

static void ws_pull_into_fail(WsPullInto *d, ScrDyn *error);

/* Answers the read: the bytes written, or the stream's end (an empty view of
 * the destination's element type for a BYOB read, undefined for a default
 * read's own buffer). */
static void ws_pull_into_finish(WsPullInto *d, bool done, bool cancelled) {
  ScrDyn *result;
  if (d->byob) {
    /* the answer holds the WHOLE elements filled — floor of the filled bytes
     * over the element size, so a partly filled multi-byte element can never
     * run past the answer's view */
    size_t width = scr_bytes_elem_size(d->view->elem);
    size_t count = width ? d->filled / width : d->filled;
    ScrDyn *value;
    if (!d->transferred) {
      ScrBytes *copy = ws_pull_into_copy(d->view, count * width);
      if (copy == NULL) {
        ws_pull_into_fail(d, ws_released_error);
        return;
      }
      value = scr_dyn_new_bytes(copy);
      scr_bytes_release(copy); /* the value holds its own reference */
    } else if (count == 0) {
      /* a cancelled read answers undefined; a closed one answers an empty
       * view of the destination's element type, as Node does */
      if (cancelled) value = ws_undef();
      else {
        ScrBytes *empty = scr_bytes_subarray(d->view, 0, 0);
        if (empty == NULL) {
          ws_pull_into_fail(d, ws_released_error);
          return;
        }
        if (d->view->is_data_view) {
          empty->is_data_view = true;
          empty->elem = SCR_BYTES_U8;
          empty->len = 0;
        }
        value = scr_dyn_new_bytes(empty);
        scr_bytes_release(empty); /* the value holds its own reference */
      }
    } else {
      ScrBytes *answer = scr_bytes_subarray(d->view, 0, (double)count);
      if (answer == NULL) {
        ws_pull_into_fail(d, ws_released_error);
        return;
      }
      if (d->view->is_data_view) {
        answer->is_data_view = true;
        answer->elem = SCR_BYTES_U8;
        answer->len = count * width;
      }
      value = scr_dyn_new_bytes(answer);
      scr_bytes_release(answer); /* the value holds its own reference */
    }
    result = ws_read_result(value, done && count == 0);
    scr_dyn_release(value);
  } else if (done && !d->filled) {
    ScrDyn *value = ws_undef();
    result = ws_read_result(value, true);
    scr_dyn_release(value);
  } else {
    ScrBytes *bytes = ws_view_prefix(d->view, d->filled);
    if (!bytes) return;
    ScrDyn *value = scr_dyn_new_bytes(bytes);
    scr_bytes_release(bytes); /* the value holds its own reference */
    result = ws_read_result(value, false);
    scr_dyn_release(value);
  }
  ws_fulfill(d->promise, result);
  scr_dyn_release(result);
  scr_promise_release(d->promise);
  d->promise = NULL;
}

static void ws_pull_into_fail(WsPullInto *d, ScrDyn *error) {
  /* a destination the read took is already detached (the transfer ran when
   * the read was issued); nothing else is owned here */
  ws_reject(d->promise, error);
  scr_promise_release(d->promise);
  d->promise = NULL;
}

/* Takes the request out of the controller's hands: a handle the program kept
 * stops answering, as Node's invalidated request does. */
static void ws_byob_invalidate(WsRController *c) {
  WsByob *b = c->byob;
  if (!b) return;
  c->byob = NULL;
  if (b->controller) {
    ws_release(b->controller);
    b->controller = NULL;
  }
  ws_release(b);
}

static void ws_bytes_process_queue(WsRController *c);
static void ws_bytes_commit(WsRController *c);

/* ReadableByteStreamControllerHandleQueueDrain: a close that waited for the
 * queued bytes takes effect once they are handed out. A read still waiting
 * for more than they hold is its own answer (Node's pull-into errors the
 * stream with "ReadableStream closed" for it), so it keeps the stream as it
 * is. */
static void ws_bytes_handle_queue_drain(WsRController *c) {
  if (c->queue.length || !c->close_requested || c->into_head) return;
  if (c->stream->state != WS_STATE_READABLE) return;
  ws_rcontroller_clear_algorithms(c);
  ws_readable_close(c->stream);
}

/* Fills pending reads from the queued chunks, oldest first. A read takes
 * every queued byte its view can hold before it answers, as Node's fill from
 * the queue does, so the bytes a later chunk leaves for the next read stay
 * after the bytes this read already holds. */
static void ws_bytes_process_queue(WsRController *c) {
  while (c->into_head) {
    WsPullInto *d = c->into_head;
    while (c->queue.length && ws_pull_into_remaining(d) > 0) {
      double size;
      ScrDyn *value = ws_queue_shift(&c->queue, &size);
      c->queue_total_size = fmax(0, c->queue_total_size - size);
      ScrBytes *bytes = value->v.bytes;
      size_t total = (size_t)scr_bytes_byte_len(bytes);
      size_t used = ws_pull_into_write(d, bytes, 0, total);
      if (used < total) {
        ScrBytes *rest = scr_bytes_subarray(bytes, (double)used, (double)total);
        double rest_size = scr_bytes_byte_len(rest);
        ScrDyn *entry = scr_dyn_new_bytes(rest);
        scr_bytes_release(rest); /* the entry holds its own reference */
        ws_queue_unshift(&c->queue, entry, rest_size);
        scr_dyn_release(entry);
        c->queue_total_size += rest_size;
      }
      scr_dyn_release(value);
    }
    if (d->filled < d->min) break;
    ws_bytes_commit(c);
  }
  ws_bytes_handle_queue_drain(c);
}

/* Answers the head read with what it holds and starts the next one. */
static void ws_bytes_commit(WsRController *c) {
  WsPullInto *d = c->into_head;
  c->into_head = d->next;
  if (!c->into_head) c->into_tail = NULL;
  ws_byob_invalidate(c);
  /* A BYOB read answers whole elements only. The bytes past the last whole
   * element go back to the front of the queue as a copy, where the read that
   * follows takes them before any chunk queued after them. */
  if (d->byob && d->filled) {
    size_t width = scr_bytes_elem_size(d->view->elem);
    size_t remainder = width > 1 ? d->filled % width : 0;
    if (remainder) {
      ScrBytes *rest = scr_bytes_new(SCR_BYTES_U8, (double)remainder);
      if (!rest) return;
      ws_copy_bytes(rest, 0, d->view, d->filled - remainder, remainder);
      ScrDyn *entry = scr_dyn_new_bytes(rest);
      scr_bytes_release(rest); /* the entry holds its own reference */
      ws_queue_unshift(&c->queue, entry, (double)remainder);
      scr_dyn_release(entry);
      c->queue_total_size += (double)remainder;
      d->filled -= remainder;
    }
  }
  ws_pull_into_finish(d, false, false);
  scr_bytes_release(d->view);
  free(d);
  ws_bytes_process_queue(c);
}

/* Settles every pending read: with `error`, or as the stream's end. */
static void ws_bytes_settle(WsRController *c, ScrDyn *error, bool done) {
  WsPullInto *d = c->into_head;
  bool cancelled = c->cancelled;
  c->into_head = c->into_tail = NULL;
  ws_byob_invalidate(c);
  while (d) {
    WsPullInto *next = d->next;
    if (error) ws_pull_into_fail(d, error);
    else ws_pull_into_finish(d, done, cancelled);
    scr_bytes_release(d->view);
    free(d);
    d = next;
  }
}

/* ReadableByteStreamControllerEnqueue: false with the exception pending. The
 * chunk's own validation comes first, as in Node, so a closed controller
 * still names a bad chunk before it names its state. */
static bool ws_bytes_enqueue(WsRController *c, ScrDyn *chunk) {
  if (chunk->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail("buffer", "an instance of Buffer, TypedArray, or DataView", chunk);
    return false;
  }
  ScrBytes *source = scr_bytes_buffer_source(chunk);
  if (!source) return false;
  size_t total = (size_t)scr_bytes_byte_len(source);
  if (!total) {
    scr_bytes_release(source);
    ws_state_error("chunk ArrayBuffer is zero-length or detached");
    return false;
  }
  if (!ws_rcontroller_can_close_or_enqueue(c)) {
    scr_bytes_release(source);
    ws_rcontroller_closed_error(c);
    return false;
  }
  /* The controller's copy: a later write through the enqueued view is not
   * visible in the stream, and a read answers bytes of its own. */
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)total);
  if (!bytes) {
    scr_bytes_release(source);
    return false;
  }
  ws_copy_bytes(bytes, 0, source, 0, total);
  scr_bytes_release(source);
  WsReadable *s = c->stream;
  size_t used = 0;
  while (used < total && c->into_head) {
    used += ws_pull_into_write(c->into_head, bytes, used, total - used);
    if (c->into_head->filled >= c->into_head->min) ws_bytes_commit(c);
    else break;
  }
  if (used < total && s->reader && s->reader->requests) {
    /* A default reader waiting for data takes the whole rest as one chunk. */
    ScrBytes *rest = scr_bytes_subarray(bytes, (double)used, (double)total);
    ScrDyn *value = scr_dyn_new_bytes(rest);
    scr_bytes_release(rest); /* the value holds its own reference */
    ws_readable_fulfill_read_request(s, value);
    scr_dyn_release(value);
    used = total;
  }
  if (used < total) {
    ScrBytes *rest = scr_bytes_subarray(bytes, (double)used, (double)total);
    double size = scr_bytes_byte_len(rest);
    ScrDyn *value = scr_dyn_new_bytes(rest);
    scr_bytes_release(rest); /* the value holds its own reference */
    ws_queue_push(&c->queue, value, size);
    scr_dyn_release(value);
    c->queue_total_size += size;
  }
  scr_bytes_release(bytes);
  ws_rcontroller_call_pull_if_needed(c);
  return true;
}

/* The request a pull answers: the head read's view, as a Uint8Array over
 * what is left. */
static void ws_bytes_before_pull(WsRController *c) {
  WsPullInto *d = c->into_head;
  if (!d || c->byob) return;
  WsByob *b = ws_obj_new(sizeof *b, &ws_byob_type);
  b->controller = ws_rcontroller_retain(c);
  c->byob = b;
}

/* The default reader's read on a byte stream: the queued chunks are gone by
 * now (the caller's fast path), so the read waits for the source. */
static ScrDyn *ws_bytes_read(WsReader *r) {
  WsReadable *s = r->stream;
  WsRController *c = s->controller;
  s->disturbed = true;
  if (c->auto_allocate > 0 && s->state == WS_STATE_READABLE) {
    ScrBytes *view = scr_bytes_new(SCR_BYTES_U8, c->auto_allocate);
    if (!view) return NULL;
    ScrPromise *p = scr_promise_new();
    if (r->stream == NULL) {
      /* The init hook released the lock while the promise was built. The
       * auto-allocated destination is no longer handed to a request, so its
       * reference is released here. */
      ws_reject(p, ws_reader_releasing_error());
      ScrPromise *result = scr_promise_retain(p);
      scr_promise_release(p);
      scr_bytes_release(view);
      return ws_promise_box(result);
    }
    WsPullInto *d = ws_pull_into_new(view, 1, false, false, p);
    scr_bytes_release(view);
    ws_pull_into_enqueue(c, d);
    ScrPromise *result = scr_promise_retain(p);
    scr_promise_release(p);
    ws_bytes_process_queue(c);
    if (c->into_head) ws_rcontroller_call_pull_if_needed(c);
    return ws_promise_box(result);
  }
  WsReadRequest *q = ws_alloc(sizeof *q);
  q->ops = &ws_default_request_ops;
  q->promise = scr_promise_new();
  ScrPromise *result = scr_promise_retain(q->promise);
  ws_reader_read_request(r, q);
  return ws_promise_box(result);
}

/* Node's ERR_INVALID_ARG_VALUE.TypeError for a BYOB read whose view is
 * backed by a SharedArrayBuffer: the bytes cannot be transferred, so the
 * read rejects before the stream sees it — and before the zero-length
 * check, as Node orders the two. The view is named by its constructor and
 * length (Node appends util.inspect's contents to that line). */
static void ws_shared_view_error(const ScrBytes *view) {
  const char *name =
      view->is_data_view ? "DataView"
      : view->is_buffer   ? "Buffer"
                          : scr_bytes_elem_name(view->elem);
  char buf[160];
  int n = snprintf(buf, sizeof buf,
                   "The argument 'view' must not be backed by a SharedArrayBuffer. Received %s(%zu)",
                   name, view->len);
  scr_throw_error_msg_code(SCR_ERR_TYPE, buf, (size_t)n, "ERR_INVALID_ARG_VALUE");
}

/* ReadableStreamBYOBReaderRead: read(view, { min }). */
static ScrDyn *ws_byob_read(WsReader *r, ScrDyn *view_arg, ScrDyn *options) {
  WsReadable *s = r->stream;
  if (!s) return ws_reader_detached();
  if (view_arg->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail("view", "an instance of Buffer, TypedArray, or DataView", view_arg);
    return ws_rejected_pending_box();
  }
  ScrBytes *view = view_arg->v.bytes;
  if (view->shared != NULL || (view->backing != NULL && view->backing->shared != NULL)) {
    ws_shared_view_error(view);
    return ws_rejected_pending_box();
  }
  if (scr_bytes_byte_len(view) == 0) {
    ws_state_error("View or Viewed ArrayBuffer is zero-length or detached");
    return ws_rejected_pending_box();
  }
  double min = 1;
  ScrDyn *m = ws_get(options, "min");
  if (m) {
    if (m->kind != SCR_DYN_UNDEF) {
      min = scr_dyn_number_coerce(m);
      if (!scr_exc_pending() && (!(min >= 0) || min != trunc(min) || min > (double)view->len)) {
        char insp[64];
        const char *text = scr_dyn_inspect_lite(m, insp, sizeof insp);
        char buf[192];
        int n = snprintf(buf, sizeof buf,
                         "The value of \"options.min\" is out of range. It must be <= view.length. Received %s",
                         text);
        scr_throw_error_msg_code(SCR_ERR_RANGE, buf, (size_t)n, "ERR_OUT_OF_RANGE");
      }
      if (scr_exc_pending()) {
        scr_dyn_release(m);
        return ws_rejected_pending_box();
      }
    }
    scr_dyn_release(m);
  }
  WsRController *c = s->controller;
  if (s->state == WS_STATE_ERRORED) {
    /* an already-errored stream rejects before pull-into: the buffer is not
     * taken (Node leaves it attached) */
    ScrPromise *rejected = ws_promise_rejected(s->stored_error);
    ws_set_handled(rejected);
    return ws_promise_box(rejected);
  }
  /* pull-into takes the destination's buffer now, as Node's does */
  bool transferred = false;
  ScrBytes *taken = ws_byob_take_destination(view, &transferred);
  if (taken == NULL && scr_exc_pending()) return ws_rejected_pending_box();
  ScrBytes *dest = taken != NULL ? taken : view;
  if (s->state == WS_STATE_CLOSED) {
    ScrBytes *empty = scr_bytes_subarray(dest, 0, 0);
    if (empty == NULL) {
      if (taken != NULL) scr_bytes_release(dest);
      return ws_rejected_pending_box();
    }
    if (dest->is_data_view) {
      empty->is_data_view = true;
      empty->elem = SCR_BYTES_U8;
      empty->len = 0;
    }
    if (dest->is_buffer) empty->is_buffer = true;
    ScrDyn *value = scr_dyn_new_bytes(empty);
    scr_bytes_release(empty); /* the value holds its own reference */
    ScrDyn *result = ws_read_result(value, true);
    scr_dyn_release(value);
    ScrPromise *p0 = ws_promise_resolved(result);
    scr_dyn_release(result);
    /* Without a transferred destination `dest` is the caller's borrowed
     * view; the stream never took a reference to it. */
    if (taken != NULL) scr_bytes_release(dest);
    return ws_promise_box(p0);
  }
  ScrPromise *p = scr_promise_new();
  if (r->stream == NULL) {
    /* The init hook released the lock while the promise was built. */
    ws_reject(p, ws_reader_releasing_error());
    ScrPromise *result = scr_promise_retain(p);
    scr_promise_release(p);
    if (taken != NULL) scr_bytes_release(taken);
    return ws_promise_box(result);
  }
  /* `min` counts elements of the destination's type (bytes for a DataView),
   * as Node's read does: minimumFill = min * elementSize. */
  size_t min_elements = min > 0 ? (size_t)min : 1;
  size_t min_count = min_elements * scr_bytes_elem_size(dest->elem);
  WsPullInto *d = ws_pull_into_new(dest, min_count, true, transferred, p);
  if (taken != NULL) scr_bytes_release(taken); /* d->view retains it */
  ScrPromise *result = scr_promise_retain(p);
  scr_promise_release(p);
  ws_pull_into_enqueue(c, d);
  s->disturbed = true;
  ws_bytes_process_queue(c);
  if (c->into_head && c->close_requested) {
    /* The bytes still queued cannot fill this read and the stream already
     * asked to close: Node's pull-into errors the stream instead of
     * leaving the read waiting for a source that will never be asked. */
    ScrDyn *error = ws_state_error_value("ReadableStream closed");
    ws_rcontroller_error(c, error);
    scr_dyn_release(error);
  } else if (c->into_head) {
    ws_rcontroller_call_pull_if_needed(c);
  }
  return ws_promise_box(result);
}

/* readableStreamDefaultReaderRead. */
static void ws_reader_read_request(WsReader *r, WsReadRequest *q) {
  WsReadable *s = r->stream;
  if (!s) {
    /* The PROMISE init hook runs inside the promise a read just built and can
     * release the reader's lock; the request answers the releasing error
     * instead of following the cleared stream. */
    q->ops->error(q, ws_reader_releasing_error());
    return;
  }
  s->disturbed = true;
  switch (s->state) {
  case WS_STATE_CLOSED: q->ops->close(q); break;
  case WS_STATE_ERRORED: q->ops->error(q, s->stored_error); break;
  default: ws_rcontroller_pull_steps(s->controller, q); break;
  }
}

static void ws_start_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  WsRController *c = ctx;
  c->started = true;
  ws_rcontroller_call_pull_if_needed(c);
}

static void ws_start_rejected(void *ctx, ScrDyn *error) {
  ws_rcontroller_error(ctx, error);
}

/* setupReadableStreamDefaultController after the algorithms are in place:
 * runs the start algorithm's result. */
static void ws_rcontroller_started_with(WsRController *c, ScrDyn *start_result) {
  if (!ws_is_object(start_result)) {
    ws_queue_microtask(ws_start_fulfilled, ws_rcontroller_retain(c));
    return;
  }
  ScrPromise *p = ws_promise_resolving(start_result);
  if (!p) p = ws_promise_rejected_pending();
  ws_then(p, ws_start_fulfilled, ws_start_rejected, ws_rcontroller_retain(c), false);
  scr_promise_release(p);
}

static WsReadable *ws_readable_alloc(void) {
  WsReadable *s = ws_obj_new(sizeof *s, &ws_readable_type);
  s->state = WS_STATE_READABLE;
  return s;
}

static WsRController *ws_rcontroller_attach(WsReadable *s, double high_water_mark, bool bytes) {
  WsRController *c = ws_obj_new(sizeof *c, bytes ? &ws_byob_controller_type : &ws_rcontroller_type);
  c->stream = ws_readable_retain(s);
  c->high_water_mark = high_water_mark;
  c->bytes = bytes;
  s->controller = c; /* the stream's reference */
  return c;
}

/* createReadableStream with native algorithms and the nonOp start: the new
 * stream (+1). The native context's reference moves in. */
static WsReadable *ws_readable_create_native(const WsSourceOps *ops, void *ctx, int branch, double high_water_mark,
                                             bool bytes) {
  ws_install();
  WsReadable *s = ws_readable_alloc();
  WsRController *c = ws_rcontroller_attach(s, high_water_mark, bytes);
  c->native = ops;
  c->native_ctx = ctx;
  c->native_branch = branch;
  ScrDyn *u = ws_undef();
  ws_rcontroller_started_with(c, u);
  scr_dyn_release(u);
  return s;
}

/* extractHighWaterMark: false with the exception pending. */
static bool ws_extract_high_water_mark(ScrDyn *value, double fallback, double *out) {
  if (value->kind == SCR_DYN_UNDEF) {
    *out = fallback;
    return true;
  }
  double coerced = scr_dyn_number_coerce(value);
  if (scr_exc_pending()) return false;
  if (isnan(coerced) || coerced < 0) {
    ws_range_arg_value("strategy.highWaterMark", value);
    return false;
  }
  *out = coerced;
  return true;
}

/* new ReadableStream(source, strategy): +1 handle, or NULL with the
 * exception pending. */
static ScrDyn *ws_readable_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *source = argc > 0 && args[0]->kind != SCR_DYN_UNDEF ? args[0] : NULL;
  ScrDyn *strategy = argc > 1 && args[1]->kind != SCR_DYN_UNDEF ? args[1] : NULL;
  ScrDyn *empty = NULL;
  if (!source || !strategy) empty = scr_dyn_new_obj();
  if (!source) source = empty;
  if (!strategy) strategy = empty;
  ScrDyn *result = NULL;
  ScrDyn *size = NULL, *hwm = NULL, *type = NULL, *start = NULL, *pull = NULL, *cancel = NULL;
  if (!ws_validate_object(source, "source", false) || !ws_validate_object(strategy, "strategy", true)) goto done;
  if (!(type = ws_get(source, "type"))) goto done;
  bool bytes = false;
  if (type->kind != SCR_DYN_UNDEF) {
    ScrStr *text = scr_dyn_string_coerce_js(type);
    if (!text) goto done;
    bytes = text->len == 5 && memcmp(text->data, "bytes", 5) == 0;
    scr_str_release(text);
    if (!bytes) {
      scr_dyn_arg_value_fail("source.type", NULL, type);
      goto done;
    }
  }
  double auto_allocate = 0;
  if (bytes) {
    /* A byte stream sizes its queue in bytes: Node refuses a size algorithm
     * outright, and its high-water mark counts bytes. */
    size = ws_undef();
    ScrDyn *size_arg = ws_get(strategy, "size");
    if (!size_arg) goto done;
    if (size_arg->kind != SCR_DYN_UNDEF) {
      ws_range_arg_value("strategy.size", size_arg);
      scr_dyn_release(size_arg);
      goto done;
    }
    scr_dyn_release(size_arg);
    ScrDyn *alloc = ws_get(source, "autoAllocateChunkSize");
    if (!alloc) goto done;
    if (alloc->kind != SCR_DYN_UNDEF) {
      auto_allocate = scr_dyn_number_coerce(alloc);
      if (!scr_exc_pending() && (!(auto_allocate > 0) || auto_allocate != trunc(auto_allocate)))
        scr_dyn_arg_value_fail("source.autoAllocateChunkSize", NULL, alloc);
      if (scr_exc_pending()) {
        scr_dyn_release(alloc);
        goto done;
      }
    }
    scr_dyn_release(alloc);
  } else {
    if (!(size = ws_get(strategy, "size"))) goto done;
    if (size->kind != SCR_DYN_UNDEF && !ws_validate_function(size, "strategy.size")) goto done;
  }
  if (!(hwm = ws_get(strategy, "highWaterMark"))) goto done;
  double high_water_mark;
  if (!ws_extract_high_water_mark(hwm, bytes ? 0 : 1, &high_water_mark)) goto done;
  if (!(start = ws_get(source, "start"))) goto done;
  if (!(pull = ws_get(source, "pull"))) goto done;
  if (!(cancel = ws_get(source, "cancel"))) goto done;
  bool has_pull = scr_dyn_truthy(pull), has_cancel = scr_dyn_truthy(cancel);
  if (has_pull && !ws_validate_function(pull, "source.pull")) goto done;
  if (has_cancel && !ws_validate_function(cancel, "source.cancel")) goto done;
  ws_install();
  WsReadable *s = ws_readable_alloc();
  WsRController *c = ws_rcontroller_attach(s, high_water_mark, bytes);
  c->auto_allocate = auto_allocate;
  c->source = scr_dyn_retain(source);
  if (has_pull) c->pull_fn = scr_dyn_retain(pull);
  if (has_cancel) c->cancel_fn = scr_dyn_retain(cancel);
  if (size->kind != SCR_DYN_UNDEF) c->size_fn = scr_dyn_retain(size);
  ScrDyn *start_result;
  if (scr_dyn_truthy(start)) {
    ScrDyn *controller = ws_rcontroller_box(c);
    start_result = ws_call(start, source, &controller, 1, "source.start");
    scr_dyn_release(controller);
  } else {
    start_result = ws_undef();
  }
  if (!start_result) {
    ws_readable_release(s);
    goto done;
  }
  ws_rcontroller_started_with(c, start_result);
  scr_dyn_release(start_result);
  result = ws_stream_box(s);
  ws_readable_release(s);
done:
  if (empty) scr_dyn_release(empty);
  if (size) scr_dyn_release(size);
  if (hwm) scr_dyn_release(hwm);
  if (type) scr_dyn_release(type);
  if (start) scr_dyn_release(start);
  if (pull) scr_dyn_release(pull);
  if (cancel) scr_dyn_release(cancel);
  return result;
}

/* ── tee (readableStreamDefaultTee) ───────────────────────────────── */

struct WsTee {
  WsObj obj;
  WsReader *reader;
  bool reading, canceled1, canceled2;
  ScrDyn *reason1, *reason2;
  WsReadable *branch1, *branch2; /* +1 each */
  WsDeferred cancel_promise;
  ScrDyn *pending_chunk;
  ScrDyn *source_error; /* the error the source stream errored with */
  bool request_live;
  /* ReadableStreamTee(stream, true)'s cloneForBranch2: the second branch
   * receives a structuredClone of each chunk instead of the chunk itself. */
  bool clone2;
};

static void ws_tee_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsTee *t = obj;
  ws_visit(t->reader, visit, ctx);
  ws_visit(t->reason1, visit, ctx);
  ws_visit(t->reason2, visit, ctx);
  ws_visit(t->pending_chunk, visit, ctx);
  ws_visit(t->source_error, visit, ctx);
  ws_visit(t->branch1, visit, ctx);
  ws_visit(t->branch2, visit, ctx);
  ws_visit(t->cancel_promise.promise, visit, ctx);
}

static void ws_tee_drop(void *obj, bool gc) {
  WsTee *t = obj;
  ws_drop_obj(t->reader, gc);
  ws_drop_dyn(t->reason1, gc);
  ws_drop_dyn(t->reason2, gc);
  ws_drop_dyn(t->pending_chunk, gc);
  ws_drop_dyn(t->source_error, gc);
  ws_drop_obj(t->branch1, gc);
  ws_drop_obj(t->branch2, gc);
  ws_drop_promise(t->cancel_promise.promise, gc);
}

static const WsObjType ws_tee_type = {ws_tee_trace, ws_tee_drop};

static void ws_tee_release(WsTee *t) { ws_release(t); }

/* Hands a chunk to a branch: through its byte controller when the source is
 * a byte stream, so a branch reads as one. */
static void ws_rcontroller_deliver(WsRController *c, ScrDyn *chunk) {
  if (c->bytes) ws_bytes_enqueue(c, chunk);
  else ws_rcontroller_enqueue(c, chunk);
}

/* A teed branch's end: the internal close form (no exception surfaces). */
static bool ws_rcontroller_deliver_end(WsRController *c) {
  if (c->bytes) return ws_bytes_close(c, false);
  ws_rcontroller_close(c);
  return false;
}

static void ws_tee_forward_chunk(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsTee *t = ctx;
  t->reading = false;
  ScrDyn *value = t->pending_chunk;
  t->pending_chunk = NULL;
  /* cloneForBranch2 clones before either branch sees the chunk, so the two
   * branches never share the producer's object. A chunk structuredClone
   * refuses (one with a function member, a proxy) therefore errors both
   * branches with that error and cancels the source: Node's own tee throws
   * the DataCloneError out of its microtask instead, an uncaught exception
   * that ends the process (Node 24.22.1 and later). */
  ScrDyn *second = value;
  /* A canceled second branch needs no copy: the first branch reads the
   * chunk itself, as it does without cloneForBranch2. */
  if (t->clone2 && !t->canceled2) {
    second = scr_structured_clone(value, NULL);
    if (second == NULL) {
      ScrCaught *caught = scr_exc_take();
      ScrDyn *error = caught != NULL ? scr_caught_to_dyn(caught) : NULL;
      scr_caught_release(caught);
      if (error != NULL) {
        if (!t->canceled1) {
          ws_rcontroller_error(t->branch1->controller, error);
          if (scr_exc_pending()) scr_exc_clear();
        }
        ws_rcontroller_error(t->branch2->controller, error);
        if (scr_exc_pending()) scr_exc_clear();
        ScrPromise *cancel = ws_readable_cancel(t->reader->stream, error);
        /* Both branches are done here: a branch that asked to cancel
         * before this chunk settles with the source's cancellation, as the
         * tee's own cancel does — pending while its callback is, rejected
         * if it rejects — instead of staying pending. */
        ws_deferred_resolve_promise(&t->cancel_promise, cancel);
        scr_promise_release(cancel);
        scr_dyn_release(error);
      }
      if (scr_exc_pending()) scr_exc_clear();
      scr_dyn_release(value);
      return;
    }
  }
  if (!t->canceled1) ws_rcontroller_deliver(t->branch1->controller, value);
  if (scr_exc_pending()) scr_exc_clear();
  if (!t->canceled2) ws_rcontroller_deliver(t->branch2->controller, second);
  if (second != value) scr_dyn_release(second);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(value);
}

static void ws_tee_request_chunk(WsReadRequest *q, ScrDyn *chunk) {
  WsTee *t = q->ctx;
  if (t->pending_chunk) scr_dyn_release(t->pending_chunk);
  t->pending_chunk = scr_dyn_retain(chunk);
  ws_then(ws_resolved_singleton(), ws_tee_forward_chunk, NULL, t, false); /* the request's reference moves */
  free(q);
}

static void ws_tee_close_tick(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsTee *t = ctx;
  t->reading = false;
  /* Node's byte-tee close callback closes the branches in turn; a partial
   * BYOB read makes the first close throw, which drops the rest of the
   * callback (the second branch's close and the cancel promise). Mirror
   * that order without surfacing the throw. */
  bool stopped = false;
  if (!t->canceled1) stopped = ws_rcontroller_deliver_end(t->branch1->controller);
  if (!stopped && !t->canceled2) stopped = ws_rcontroller_deliver_end(t->branch2->controller);
  if (!stopped && (!t->canceled1 || !t->canceled2))
    ws_deferred_resolve_undefined(&t->cancel_promise);
}

static void ws_tee_request_close(WsReadRequest *q) {
  WsTee *t = q->ctx;
  ws_next_tick(ws_tee_close_tick, t); /* the request's reference moves */
  free(q);
}

static void ws_tee_request_error(WsReadRequest *q, ScrDyn *error) {
  (void)error;
  WsTee *t = q->ctx;
  t->reading = false;
  ws_tee_release(t);
  free(q);
}

static const WsReadRequestOps ws_tee_request_ops = {ws_tee_request_chunk, ws_tee_request_close, ws_tee_request_error};

static ScrDyn *ws_tee_pull(void *ctx, WsRController *c) {
  (void)c;
  WsTee *t = ctx;
  /* `async function pullAlgorithm`: a promise fulfilled with undefined. */
  if (!t->reading) {
    t->reading = true;
    WsReadRequest *q = ws_alloc(sizeof *q);
    q->ops = &ws_tee_request_ops;
    q->ctx = ws_retain(t);
    ws_reader_read_request(t->reader, q);
  }
  ScrDyn *u = ws_undef();
  ScrPromise *p = ws_promise_resolved(u);
  scr_dyn_release(u);
  ScrDyn *box = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return box;
}

static ScrPromise *ws_tee_cancel(void *ctx, WsRController *c, ScrDyn *reason) {
  WsTee *t = ctx;
  if (c->native_branch == 1) {
    t->canceled1 = true;
    t->reason1 = scr_dyn_retain(reason);
  } else {
    t->canceled2 = true;
    t->reason2 = scr_dyn_retain(reason);
  }
  if (t->canceled1 && t->canceled2) {
    ScrDyn *composite = scr_dyn_new_arr();
    scr_dyn_arr_push(composite, scr_dyn_retain(t->reason1));
    scr_dyn_arr_push(composite, scr_dyn_retain(t->reason2));
    ScrPromise *cancel = ws_readable_cancel(t->reader->stream, composite);
    scr_dyn_release(composite);
    ws_deferred_resolve_promise(&t->cancel_promise, cancel);
    scr_promise_release(cancel);
  }
  return scr_promise_retain(t->cancel_promise.promise);
}

static const WsSourceOps ws_tee_source_ops = {ws_tee_pull, ws_tee_cancel};

/* The reaction to the reader's closed promise rejecting (Node's tee). */
static void ws_tee_source_errored(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsTee *t = ctx;
  ScrDyn *error = t->source_error;
  ws_rcontroller_error(t->branch1->controller, error);
  ws_rcontroller_error(t->branch2->controller, error);
  if (!t->canceled1 || !t->canceled2) ws_deferred_resolve_undefined(&t->cancel_promise);
}

/* The source stream errored: the reaction job runs where the closed
 * promise's would. */
static void ws_tee_source_error(WsTee *t, ScrDyn *error) {
  if (t->source_error) return;
  t->source_error = scr_dyn_retain(error);
  ws_queue_microtask(ws_tee_source_errored, ws_retain(t));
}

/* readableStreamDefaultTee: false with the exception pending. `clone2` is
 * ReadableStreamTee's cloneForBranch2, which tee() itself never sets. */
static bool ws_readable_tee_ex(WsReadable *s, bool clone2, WsReadable **out1, WsReadable **out2) {
  WsReader *reader = ws_reader_new(s, false);
  if (!reader) return false;
  WsTee *t = ws_obj_new(sizeof *t, &ws_tee_type);
  t->reader = reader;
  t->clone2 = clone2;
  ws_deferred_init(&t->cancel_promise);
  /* Each branch's controller holds the tee as its source until it clears
   * its algorithms, and the tee holds the branches. */
  bool bytes = s->controller && s->controller->bytes;
  t->branch1 = ws_readable_create_native(&ws_tee_source_ops, ws_retain(t), 1, 1, bytes);
  t->branch2 = ws_readable_create_native(&ws_tee_source_ops, ws_retain(t), 2, 1, bytes);
  reader->tee = ws_retain(t);
  if (s->state == WS_STATE_ERRORED) ws_tee_source_error(t, s->stored_error);
  *out1 = ws_readable_retain(t->branch1);
  *out2 = ws_readable_retain(t->branch2);
  ws_tee_release(t);
  return true;
}

/* tee(): the branches of the default tee, which never clones. */
static bool ws_readable_tee(WsReadable *s, WsReadable **out1, WsReadable **out2) {
  return ws_readable_tee_ex(s, false, out1, out2);
}

/* node:stream/web's ReadableStreamTee(stream[, cloneForBranch2]) (the
 * webstream.tee libCall): the two branches tee() makes, with the second
 * branch reading a structuredClone of each chunk when cloneForBranch2 is
 * truthy (Node's fetch tees a body's stream this way). The argument check
 * raises Node's TypeError from the call itself; +1. */
ScrDyn *scr_ws_tee_call(ScrDyn *stream, ScrDyn *clone) {
  /* The class this tee and its receiver conversion belong to, and the
   * fetch body tag's alias to it, are installed here: a program can tee a
   * Response body before it ever used a web stream class, and the body is
   * a valid argument once the class exists. */
  ws_install();
  /* The stream this class's tee runs on: a web stream this unit made, or a
   * fetch body's handle through the web view the fetch unit makes for it.
   * A fetch body's pointer is that unit's stream, never a WsReadable, so
   * only a handle of this class reaches the tee below. */
  ScrDyn *receiver = NULL;
  if (stream == NULL || !scr_dyn_handle_class_receiver(SCR_DYNH_WS_READABLE, stream, &receiver) ||
      receiver == NULL) {
    if (scr_exc_pending()) return NULL; /* the view's own failure */
    scr_dyn_arg_type_fail("stream", "an instance of ReadableStream", stream);
    return NULL;
  }
  /* Only a handle of this class carries the stream the tee reads: a view
   * an alias answers with is checked like the argument itself. */
  if (receiver->kind != SCR_DYN_HANDLE || receiver->v.handle.tag != SCR_DYNH_WS_READABLE) {
    scr_dyn_release(receiver);
    scr_dyn_arg_type_fail("stream", "an instance of ReadableStream", stream);
    return NULL;
  }
  /* Node validates the flag before the tee locks the source: any value
   * but a boolean (an absent argument and undefined are the default false)
   * is ERR_INVALID_ARG_TYPE, never a truthiness coercion, so a rejected
   * call leaves the stream unlocked and unread. */
  bool clone2 = false;
  if (clone != NULL && clone->kind != SCR_DYN_UNDEF) {
    if (clone->kind != SCR_DYN_BOOL) {
      scr_dyn_release(receiver);
      scr_dyn_arg_type_fail("cloneForBranch2", "of type boolean", clone);
      return NULL;
    }
    clone2 = clone->v.b;
  }
  WsReadable *a, *b;
  bool ok = ws_readable_tee_ex(receiver->v.handle.ptr, clone2, &a, &b);
  scr_dyn_release(receiver); /* the tee's reader holds the stream */
  if (!ok) return NULL;
  ScrDyn *pair = scr_dyn_new_arr();
  scr_dyn_arr_push(pair, ws_stream_box(a));
  scr_dyn_arr_push(pair, ws_stream_box(b));
  ws_readable_release(a);
  ws_readable_release(b);
  return pair;
}

/* ── ReadableStream.from (readableStreamFromIterable) ─────────────── */

/* A compiled program that boxes generators registers the checked functions
 * that read a generator capsule's next and return members
 * (scr_dyn_set_generator_members); the ordinary read of a capsule has no
 * lowering, so the iterator protocol reads them through them. */
extern SCR_TL ScrDyn *(*scr_generator_member_hook)(const ScrDyn *, const char *, size_t);

/* A generator capsule: its next and return members are the program's
 * getters, and a synchronous one is not an object as far as the ordinary
 * view of a capsule goes. */
static bool ws_is_generator(const ScrDyn *v) {
  if (!v || v->kind != SCR_DYN_TYPED_REF) return false;
  const char *key = v->v.typed_ref.type_key;
  size_t len = v->v.typed_ref.type_key_len;
  return (len >= 10 && !memcmp(key, "generator<", 10)) ||
         (len >= 16 && !memcmp(key, "async-generator<", 16));
}

/* A generator capsule's type key is "generator<yield,return,next>"; the
 * middle segment is the return channel. A void one carries no value, so the
 * body has no way to observe a completion value and the generator's own
 * .return(value) is refused. */
static bool ws_generator_return_takes_value(const ScrDyn *v) {
  size_t i, start;
  int depth = 0, commas = 0;
  if (!ws_is_generator(v)) return false;
  const char *key = v->v.typed_ref.type_key;
  size_t len = v->v.typed_ref.type_key_len;
  i = key[0] == 'a' ? 16 : 10;
  start = i;
  for (; i < len; i++) {
    char c = key[i];
    if (c == '<' || c == '(') depth++;
    else if (c == '>') {
      /* A function type spells its arrow "=>". */
      if (i && key[i - 1] == '=') continue;
      if (!depth) break;
      depth--;
    } else if (c == ')') {
      if (!depth) break;
      depth--;
    } else if (c == ',' && !depth) {
      commas++;
      if (commas == 1) start = i + 1;
      else break;
    }
  }
  if (commas < 2) return false;
  return !(i - start == 4 && !memcmp(key + start, "void", 4));
}

/* The iterator's own next or return method: a generator capsule answers
 * through the program's getters, every other iterator through the ordinary
 * member read. */
static ScrDyn *ws_iterator_member(const ScrDyn *iterator, const char *name) {
  if (scr_generator_member_hook && ws_is_generator(iterator)) {
    ScrDyn *member = scr_generator_member_hook(iterator, name, strlen(name));
    if (member || scr_exc_pending()) return member;
  }
  return ws_get(iterator, name);
}

typedef struct WsFrom {
  WsObj obj;
  WsReadable *stream; /* +1 until the stream clears its algorithms */
  ScrDyn *iterator;
  ScrDyn *next_method;
  ScrDyn *pending_result;
} WsFrom;

static void ws_from_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsFrom *f = obj;
  ws_visit(f->stream, visit, ctx);
  ws_visit(f->iterator, visit, ctx);
  ws_visit(f->next_method, visit, ctx);
  ws_visit(f->pending_result, visit, ctx);
}

static void ws_from_drop(void *obj, bool gc) {
  WsFrom *f = obj;
  ws_drop_obj(f->stream, gc);
  ws_drop_dyn(f->iterator, gc);
  ws_drop_dyn(f->next_method, gc);
  ws_drop_dyn(f->pending_result, gc);
}

static const WsObjType ws_from_type = {ws_from_trace, ws_from_drop};

/* The stream's controller while it still holds this source; NULL once it
 * cleared its algorithms (closed, errored or canceled). */
static WsRController *ws_from_controller(WsFrom *f) {
  WsRController *c = f->stream->controller;
  return c->algorithms_cleared ? NULL : c;
}

static void ws_from_reject_pull(void *ctx, ScrDyn *error) {
  WsRController *c = ws_from_controller(ctx);
  if (c) ws_rcontroller_error(c, error);
}

static void ws_from_pull_fulfilled(WsFrom *f) {
  WsRController *c = ws_from_controller(f);
  if (c) ws_pull_fulfilled(c, NULL);
}

static void ws_from_enqueue_value(void *ctx, ScrDyn *value) {
  WsFrom *f = ctx;
  WsRController *c = ws_from_controller(f);
  if (!c) return;
  if (!ws_rcontroller_enqueue(c, value)) {
    ScrDyn *error = ws_take_pending();
    ws_from_reject_pull(f, error);
    scr_dyn_release(error);
    return;
  }
  ws_from_pull_fulfilled(f);
}

static void ws_from_process_result(void *ctx, ScrDyn *result) {
  WsFrom *f = ctx;
  WsRController *c = ws_from_controller(f);
  if (!c) return;
  if (!ws_is_object(result)) {
    ScrDyn *error = ws_state_error_value(
        "The promise returned by the iterator.next() method must fulfill with an object");
    ws_from_reject_pull(f, error);
    scr_dyn_release(error);
    return;
  }
  ScrDyn *done = ws_get(result, "done");
  if (!done) goto threw;
  bool finished = scr_dyn_truthy(done);
  scr_dyn_release(done);
  if (finished) {
    ws_rcontroller_close(c);
  } else {
    ScrDyn *value = ws_get(result, "value");
    if (!value) goto threw;
    if (ws_is_object(value)) {
      ScrPromise *p = ws_promise_resolve(value);
      scr_dyn_release(value);
      if (!p) goto threw;
      ws_then(p, ws_from_enqueue_value, ws_from_reject_pull, ws_retain(f), false);
      scr_promise_release(p);
      return;
    }
    bool ok = ws_rcontroller_enqueue(c, value);
    scr_dyn_release(value);
    if (!ok) goto threw;
  }
  ws_from_pull_fulfilled(f);
  return;
threw: {
  ScrDyn *error = ws_take_pending();
  ws_from_reject_pull(f, error);
  scr_dyn_release(error);
}
}

static void ws_from_process_pending(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsFrom *f = ctx;
  ScrDyn *result = f->pending_result;
  f->pending_result = NULL;
  ws_from_process_result(f, result);
  scr_dyn_release(result);
}

static ScrDyn *ws_from_pull(void *ctx, WsRController *c) {
  (void)c;
  WsFrom *f = ctx;
  /* The protocol calls next() with no arguments. */
  ScrDyn *next = scr_dyn_is_callable(f->next_method)
                     ? ws_call(f->next_method, f->iterator, NULL, 0, "iterator.next")
                     : scr_dyn_invoke(f->iterator, "next", NULL, 0, "iterator.next");
  if (!next) return NULL;
  if (ws_is_object(next)) {
    ScrPromise *p = ws_promise_resolve(next);
    scr_dyn_release(next);
    if (!p) return NULL;
    ws_then(p, ws_from_process_result, ws_from_reject_pull, ws_retain(f), false);
    scr_promise_release(p);
    return WS_PARKED;
  }
  if (f->pending_result) scr_dyn_release(f->pending_result);
  f->pending_result = next;
  ws_then(ws_resolved_singleton(), ws_from_process_pending, NULL, ws_retain(f), false);
  return WS_PARKED;
}

/* `async function cancelAlgorithm(reason)`: awaits iterator.return. */
typedef struct WsFromCancel {
  WsObj obj;
  WsDeferred result;
} WsFromCancel;

static void ws_from_cancel_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  ws_visit(((WsFromCancel *)obj)->result.promise, visit, ctx);
}

static void ws_from_cancel_drop(void *obj, bool gc) { ws_drop_promise(((WsFromCancel *)obj)->result.promise, gc); }

static const WsObjType ws_from_cancel_type = {ws_from_cancel_trace, ws_from_cancel_drop};

static void ws_from_cancel_returned(void *ctx, ScrDyn *iter_result) {
  WsDeferred *d = &((WsFromCancel *)ctx)->result;
  if (!ws_is_object(iter_result)) {
    ScrDyn *error = ws_state_error_value(
        "The promise returned by the iterator.return() method must fulfill with an object");
    ws_deferred_reject(d, error);
    scr_dyn_release(error);
    return;
  }
  ws_deferred_resolve_undefined(d);
}

static void ws_from_cancel_failed(void *ctx, ScrDyn *error) {
  ws_deferred_reject(&((WsFromCancel *)ctx)->result, error);
}

static ScrPromise *ws_from_cancel(void *ctx, WsRController *c, ScrDyn *reason) {
  (void)c;
  WsFrom *f = ctx;
  ScrDyn *method = ws_iterator_member(f->iterator, "return");
  if (!method) return ws_promise_rejected_pending();
  if (method->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(method);
    ScrDyn *u = ws_undef();
    ScrPromise *p = ws_promise_resolved(u);
    scr_dyn_release(u);
    return p;
  }
  /* A compiled generator whose return channel is void refuses a completion
   * value, and its body cannot observe one, so the call drops the reason the
   * way Node drops the result value it would have carried. */
  size_t argc =
      ws_is_generator(f->iterator) && !ws_generator_return_takes_value(f->iterator) ? 0 : 1;
  ScrDyn *returned = ws_call(method, f->iterator, argc ? &reason : NULL, argc, "iterator.return");
  scr_dyn_release(method);
  if (!returned) return ws_promise_rejected_pending();
  /* `await returned`, then the check. */
  ScrPromise *awaited = ws_promise_resolve(returned);
  scr_dyn_release(returned);
  if (!awaited) return ws_promise_rejected_pending();
  WsFromCancel *wait = ws_obj_new(sizeof *wait, &ws_from_cancel_type);
  ws_deferred_init(&wait->result);
  ScrPromise *result = scr_promise_retain(wait->result.promise);
  ws_then(awaited, ws_from_cancel_returned, ws_from_cancel_failed, wait, false);
  scr_promise_release(awaited);
  return result;
}

static const WsSourceOps ws_from_source_ops = {ws_from_pull, ws_from_cancel};

static ScrDyn *ws_readable_from(ScrDyn *iterable) {
  /* `iterable[SymbolAsyncIterator]` on undefined or null. */
  if (iterable->kind == SCR_DYN_UNDEF || iterable->kind == SCR_DYN_NULL) {
    char buf[96];
    int n = snprintf(buf, sizeof buf, "Cannot read properties of %s (reading 'Symbol(Symbol.asyncIterator)')",
                     iterable->kind == SCR_DYN_NULL ? "null" : "undefined");
    scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
    return NULL;
  }
  int kind = 0;
  ScrDyn *iterator = scr_dyn_open_iterator(iterable, &kind, true);
  if (kind < 0) return NULL;
  if (!iterator) {
    /* ERR_ARG_NOT_ITERABLE's '%s must be iterable', which renders a
     * function by its source text. */
    if (scr_dyn_is_callable(iterable)) {
      static const char message[] = "ReadableStream.from of a function that is not iterable is not supported yet";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      return NULL;
    }
    ScrStr *text = scr_insp_dyn_format_s(iterable, 0);
    if (!text) return NULL;
    size_t n = text->len + 17;
    char *buf = malloc(n);
    if (!buf) ws_oom();
    memcpy(buf, text->data, text->len);
    memcpy(buf + text->len, " must be iterable", 17);
    scr_str_release(text);
    scr_throw_error_msg_code(SCR_ERR_TYPE, buf, n, "ERR_ARG_NOT_ITERABLE");
    free(buf);
    return NULL;
  }
  /* A generator capsule is not an object to the checked-dynamic view (that
   * read would reflect on it), and the generator test answers without one. */
  if (!ws_is_generator(iterator) && !ws_is_object(iterator)) {
    scr_dyn_release(iterator);
    ws_state_error("The iterator method must return an object");
    return NULL;
  }
  ScrDyn *next = ws_iterator_member(iterator, "next");
  if (!next) {
    scr_dyn_release(iterator);
    return NULL;
  }
  WsFrom *f = ws_obj_new(sizeof *f, &ws_from_type);
  f->iterator = iterator;
  f->next_method = next;
  WsReadable *s = ws_readable_create_native(&ws_from_source_ops, f, 0, 0, false);
  f->stream = ws_readable_retain(s);
  ScrDyn *box = ws_stream_box(s);
  ws_readable_release(s);
  return box;
}

static ScrDyn *ws_readable_from_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  return ws_readable_from(argc > 0 ? args[0] : scr_dyn_undefined());
}

/* ── streams over another unit's reads (scr_webstream_readable_over) ─ */

typedef struct WsOver {
  WsObj obj;
  WsReadable *stream; /* +1 */
  const ScrWebStreamSource *source;
  void *ctx; /* released through source->release */
} WsOver;

static void ws_over_trace(void *obj, ScrTraceVisit visit, void *ctx) { ws_visit(((WsOver *)obj)->stream, visit, ctx); }

static void ws_over_drop(void *obj, bool gc) {
  WsOver *o = obj;
  ws_drop_obj(o->stream, gc);
  o->stream = NULL;
  /* The context is the other unit's, outside the collector. */
  void *ctx = o->ctx;
  o->ctx = NULL;
  if (ctx) o->source->release(ctx);
}

static const WsObjType ws_over_type = {ws_over_trace, ws_over_drop};

/* The stream's controller while it still holds this source. */
static WsRController *ws_over_controller(WsOver *o) {
  WsRController *c = o->stream ? o->stream->controller : NULL;
  return c && !c->algorithms_cleared ? c : NULL;
}

static void ws_over_chunk(void *ctx, ScrDyn *value) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) {
    if (ws_rcontroller_enqueue(c, value)) {
      ws_pull_fulfilled(c, NULL);
    } else {
      ScrDyn *error = ws_take_pending();
      ws_rcontroller_error(c, error);
      scr_dyn_release(error);
    }
  }
  ws_release(o);
}

static void ws_over_close(void *ctx) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) ws_rcontroller_close(c);
  ws_release(o);
}

static void ws_over_error(void *ctx, ScrDyn *reason) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) ws_rcontroller_error(c, reason ? reason : scr_dyn_undefined());
  ws_release(o);
}

static const ScrFetchReadSink ws_over_sink = {ws_over_chunk, ws_over_close, ws_over_error};

static ScrDyn *ws_over_pull(void *ctx, WsRController *c) {
  (void)c;
  WsOver *o = ctx;
  if (!o->source->read_into(o->ctx, &ws_over_sink, ws_retain(o))) {
    ws_release(o);
    return NULL;
  }
  return WS_PARKED;
}

static ScrPromise *ws_over_cancel(void *ctx, WsRController *c, ScrDyn *reason) {
  (void)c;
  WsOver *o = ctx;
  return o->source->cancel(o->ctx, reason);
}

static const WsSourceOps ws_over_source_ops = {ws_over_pull, ws_over_cancel};

ScrDyn *scr_webstream_readable_over(const ScrWebStreamSource *source, void *ctx) {
  ws_install();
  WsOver *o = ws_obj_new(sizeof *o, &ws_over_type);
  o->source = source;
  o->ctx = ctx;
  WsReadable *s = ws_readable_create_native(&ws_over_source_ops, o, 0, 0, false);
  o->stream = ws_readable_retain(s);
  ScrDyn *box = ws_stream_box(s);
  ws_readable_release(s);
  return box;
}

/* The over-source with an explicit queuing strategy, validated exactly as
 * `new ReadableStream(source, strategy)` validates one: the strategy's
 * highWaterMark and size drive the controller's pulls and desiredSize. NULL
 * (or undefined) keeps the zero high-water mark the over-source always had;
 * the error the check raises leaves the context's reference with the
 * caller. */
ScrDyn *scr_webstream_readable_over_opts(const ScrWebStreamSource *source, void *ctx,
                                         ScrDyn *strategy) {
  ws_install();
  double high_water_mark = 0;
  ScrDyn *size = NULL;
  ScrDyn *value = NULL;
  if (strategy != NULL && strategy->kind != SCR_DYN_UNDEF && strategy->kind != SCR_DYN_NULL) {
    if (!ws_validate_object(strategy, "strategy", true)) return NULL;
    ScrDyn *size_arg = ws_get(strategy, "size");
    /* NULL: reading the member threw (a getter), and the exception is
     * pending. */
    if (!size_arg) return NULL;
    if (size_arg->kind != SCR_DYN_UNDEF) {
      if (!ws_validate_function(size_arg, "strategy.size")) {
        scr_dyn_release(size_arg);
        return NULL;
      }
      size = size_arg; /* +1, moved to the controller below */
    } else {
      scr_dyn_release(size_arg);
    }
    value = ws_get(strategy, "highWaterMark");
    if (!value) {
      if (size) scr_dyn_release(size);
      return NULL;
    }
    if (!ws_extract_high_water_mark(value, 1, &high_water_mark)) {
      if (size) scr_dyn_release(size);
      scr_dyn_release(value);
      return NULL;
    }
  }
  if (value) scr_dyn_release(value);
  WsOver *o = ws_obj_new(sizeof *o, &ws_over_type);
  o->source = source;
  o->ctx = ctx;
  WsReadable *s = ws_readable_create_native(&ws_over_source_ops, o, 0, high_water_mark, false);
  if (size) s->controller->size_fn = size;
  o->stream = ws_readable_retain(s);
  ScrDyn *box = ws_stream_box(s);
  ws_readable_release(s);
  return box;
}

/* ── async iteration (ReadableStream.prototype.values) ────────────── */

typedef struct WsIter {
  WsObj obj;
  WsReader *reader;
  bool done, started, prevent_cancel;
  ScrPromise *current; /* state.current, +1 when set */
} WsIter;

static void ws_iter_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsIter *it = obj;
  ws_visit(it->reader, visit, ctx);
  ws_visit(it->current, visit, ctx);
}

static void ws_iter_drop(void *obj, bool gc) {
  WsIter *it = obj;
  ws_drop_obj(it->reader, gc);
  ws_drop_promise(it->current, gc);
}

static const WsObjType ws_iter_type = {ws_iter_trace, ws_iter_drop};

static void ws_iter_release(WsIter *it) { ws_release(it); }

static void ws_iter_set_current(WsIter *it, ScrPromise *p) {
  if (it->current) scr_promise_release(it->current);
  it->current = p;
}

static ScrDyn *ws_iter_result(bool done, ScrDyn *value) {
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(done));
  scr_dyn_obj_set(result, "value", 5, scr_dyn_retain(value));
  return result;
}

static void ws_iter_chunk(WsReadRequest *q, ScrDyn *chunk) {
  WsIter *it = q->ctx;
  ws_iter_set_current(it, NULL);
  ScrDyn *result = ws_read_result(chunk, false);
  ws_fulfill(q->promise, result);
  scr_dyn_release(result);
  scr_promise_release(q->promise);
  ws_iter_release(it);
  free(q);
}

static void ws_iter_close(WsReadRequest *q) {
  WsIter *it = q->ctx;
  ws_iter_set_current(it, NULL);
  it->done = true;
  if (it->reader->stream) ws_reader_generic_release(it->reader);
  ScrDyn *u = ws_undef();
  ScrDyn *result = ws_iter_result(true, u);
  scr_dyn_release(u);
  ws_fulfill(q->promise, result);
  scr_dyn_release(result);
  scr_promise_release(q->promise);
  ws_iter_release(it);
  free(q);
}

static void ws_iter_error(WsReadRequest *q, ScrDyn *error) {
  WsIter *it = q->ctx;
  ws_iter_set_current(it, NULL);
  it->done = true;
  if (it->reader->stream) ws_reader_generic_release(it->reader);
  ws_reject(q->promise, error);
  scr_promise_release(q->promise);
  ws_iter_release(it);
  free(q);
}

static const WsReadRequestOps ws_iter_request_ops = {ws_iter_chunk, ws_iter_close, ws_iter_error};

/* nextSteps: +1 promise. */
static ScrPromise *ws_iter_next_steps(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsIter *it = ctx;
  if (it->done) {
    ScrDyn *u = ws_undef();
    ScrDyn *result = ws_iter_result(true, u);
    scr_dyn_release(u);
    ScrPromise *p = ws_promise_resolved(result);
    scr_dyn_release(result);
    return p;
  }
  if (!it->reader->stream) {
    ScrDyn *error = ws_state_error_value("The reader is not bound to a ReadableStream");
    ScrPromise *p = ws_promise_rejected(error);
    scr_dyn_release(error);
    return p;
  }
  WsReadRequest *q = ws_alloc(sizeof *q);
  q->ops = &ws_iter_request_ops;
  q->promise = scr_promise_new();
  q->ctx = ws_retain(it);
  ScrPromise *result = scr_promise_retain(q->promise);
  ws_reader_read_request(it->reader, q);
  return result;
}

/* The read() and next() fast path: a queued chunk, dequeued now. */
static bool ws_dequeue_fast(WsReadable *s, ScrDyn **chunk_out) {
  if (!s || s->state != WS_STATE_READABLE) return false;
  WsRController *c = s->controller;
  if (!c->queue.length) return false;
  s->disturbed = true;
  double size;
  ScrDyn *chunk = ws_queue_shift(&c->queue, &size);
  c->queue_total_size = fmax(0, c->queue_total_size - size);
  if (c->close_requested && !c->queue.length) {
    ws_rcontroller_clear_algorithms(c);
    ws_readable_close(s);
  } else if (!c->close_requested && c->started && c->high_water_mark - c->queue_total_size > 0) {
    ws_rcontroller_pull(c);
  }
  *chunk_out = chunk;
  return true;
}

static WsIter *ws_iter_of(ScrClosure *closure) { return scr_box_get_ref(closure->caps[0]); }

static ScrDyn *ws_iter_next(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  WsIter *it = ws_iter_of(closure);
  ScrPromise *result;
  if (!it->started) {
    ScrDyn *u = ws_undef();
    ws_iter_set_current(it, ws_promise_resolved(u));
    scr_dyn_release(u);
    it->started = true;
  }
  ScrDyn *chunk;
  if (it->current) {
    ScrPromise *chained = ws_then_adopt(it->current, ws_iter_next_steps, ws_iter_next_steps, ws_retain(it));
    ws_iter_set_current(it, chained);
    result = scr_promise_retain(chained);
  } else if (!it->done && ws_dequeue_fast(it->reader->stream, &chunk)) {
    /* the buffered fast path's { done, value }, as in the reader's */
    ScrDyn *record = ws_iter_result(false, chunk);
    scr_dyn_release(chunk);
    result = ws_promise_resolved(record);
    scr_dyn_release(record);
  } else {
    result = ws_iter_next_steps(it, NULL);
    ws_iter_set_current(it, scr_promise_retain(result));
  }
  ws_iter_release(it);
  ScrDyn *box = scr_dyn_new_promise(result);
  scr_promise_release(result);
  return box;
}

/* returnSteps(value): `async function`, so the result is a promise. */
typedef struct WsIterReturn {
  WsObj obj;
  WsIter *it;
  ScrDyn *value;
} WsIterReturn;

static void ws_iter_return_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsIterReturn *r = obj;
  ws_visit(r->it, visit, ctx);
  ws_visit(r->value, visit, ctx);
}

static void ws_iter_return_drop(void *obj, bool gc) {
  WsIterReturn *r = obj;
  ws_drop_obj(r->it, gc);
  ws_drop_dyn(r->value, gc);
}

static const WsObjType ws_iter_return_type = {ws_iter_return_trace, ws_iter_return_drop};

/* `await result; return record` inside returnSteps. */
typedef struct WsAwaitReturn {
  WsObj obj;
  ScrPromise *out;
  ScrDyn *record;
} WsAwaitReturn;

static void ws_await_return_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsAwaitReturn *a = obj;
  ws_visit(a->out, visit, ctx);
  ws_visit(a->record, visit, ctx);
}

static void ws_await_return_drop(void *obj, bool gc) {
  WsAwaitReturn *a = obj;
  ws_drop_promise(a->out, gc);
  ws_drop_dyn(a->record, gc);
}

static const WsObjType ws_await_return_type = {ws_await_return_trace, ws_await_return_drop};

static void ws_await_return_ok(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsAwaitReturn *a = ctx;
  ws_fulfill(a->out, a->record);
}

static void ws_await_return_err(void *ctx, ScrDyn *reason) {
  WsAwaitReturn *a = ctx;
  ws_reject(a->out, reason);
}

static ScrPromise *ws_iter_return_steps(WsIter *it, ScrDyn *value) {
  ScrDyn *record = ws_iter_result(true, value);
  ScrPromise *out;
  if (it->done) {
    out = ws_promise_resolved(record);
    scr_dyn_release(record);
    return out;
  }
  it->done = true;
  if (!it->reader->stream) {
    scr_dyn_release(record);
    ScrDyn *error = ws_state_error_value("The reader is not bound to a ReadableStream");
    out = ws_promise_rejected(error);
    scr_dyn_release(error);
    return out;
  }
  if (!it->prevent_cancel) {
    ScrPromise *cancel = ws_readable_cancel(it->reader->stream, value);
    ws_reader_generic_release(it->reader);
    WsAwaitReturn *a = ws_obj_new(sizeof *a, &ws_await_return_type);
    out = scr_promise_new();
    a->out = scr_promise_retain(out);
    a->record = record;
    ws_then(cancel, ws_await_return_ok, ws_await_return_err, a, false);
    scr_promise_release(cancel);
    return out;
  }
  ws_reader_generic_release(it->reader);
  out = ws_promise_resolved(record);
  scr_dyn_release(record);
  return out;
}

static ScrPromise *ws_iter_return_pstep(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsIterReturn *r = ctx;
  return ws_iter_return_steps(r->it, r->value);
}

static ScrDyn *ws_iter_return(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  WsIter *it = ws_iter_of(closure);
  ScrDyn *value = argc > 0 ? args[0] : scr_dyn_undefined();
  it->started = true;
  ScrPromise *result;
  if (it->current) {
    WsIterReturn *r = ws_obj_new(sizeof *r, &ws_iter_return_type);
    r->it = ws_retain(it);
    r->value = scr_dyn_retain(value);
    result = ws_then_adopt(it->current, ws_iter_return_pstep, ws_iter_return_pstep, r);
  } else {
    result = ws_iter_return_steps(it, value);
  }
  ws_iter_set_current(it, scr_promise_retain(result));
  ws_iter_release(it);
  ScrDyn *box = scr_dyn_new_promise(result);
  scr_promise_release(result);
  return box;
}

static ScrDyn *ws_iter_method(WsIter *it, ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  /* A box with a trace visits its payload, which carries a header. */
  closure->caps[0] = scr_box_new_obj(ws_retain, ws_release, ws_obj_trace);
  scr_box_set_ref(closure->caps[0], ws_retain(it));
  return scr_dyn_new_func(closure, thunk, 0, "", name);
}

static ScrDyn *ws_self_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_this_get();
}

/* values(options): the async iterator object, +1. */
static ScrDyn *ws_readable_values(WsReadable *s, ScrDyn *options) {
  if (!ws_validate_object(options, "options", true)) return NULL;
  ScrDyn *prevent = ws_get(options, "preventCancel");
  if (!prevent) return NULL;
  bool prevent_cancel = scr_dyn_truthy(prevent);
  scr_dyn_release(prevent);
  WsReader *reader = ws_reader_new(s, false);
  if (!reader) return NULL;
  WsIter *it = ws_obj_new(sizeof *it, &ws_iter_type);
  it->reader = reader;
  it->prevent_cancel = prevent_cancel;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "next", 4, ws_iter_method(it, ws_iter_next, "next"));
  scr_dyn_obj_set(object, "return", 6, ws_iter_method(it, ws_iter_return, "return"));
  ScrDyn *self_fn = scr_dyn_new_func(scr_closure_new(NULL, 0), ws_self_thunk, 0, "", "[Symbol.asyncIterator]");
  ScrDyn *key = scr_dyn_async_iterator_symbol_value();
  if (key) {
    scr_dyn_symbol_key_set(object, key, self_fn);
    scr_dyn_release(key);
  }
  scr_dyn_release(self_fn);
  ws_iter_release(it);
  return object;
}

/* ── sink read requests (Readable.fromWeb) ─────────────────────────── */

typedef struct WsSinkRequest {
  WsReadRequest base;
  const ScrFetchReadSink *sink;
  void *sink_ctx;
} WsSinkRequest;

static void ws_sink_chunk(WsReadRequest *q, ScrDyn *chunk) {
  WsSinkRequest *r = (WsSinkRequest *)q;
  r->sink->chunk(r->sink_ctx, chunk);
  free(r);
}

static void ws_sink_close(WsReadRequest *q) {
  WsSinkRequest *r = (WsSinkRequest *)q;
  r->sink->close(r->sink_ctx);
  free(r);
}

static void ws_sink_error(WsReadRequest *q, ScrDyn *error) {
  WsSinkRequest *r = (WsSinkRequest *)q;
  r->sink->error(r->sink_ctx, error);
  free(r);
}

static const WsReadRequestOps ws_sink_request_ops = {ws_sink_chunk, ws_sink_close, ws_sink_error};

static bool ws_reader_read_into(ScrDyn *reader, const ScrFetchReadSink *sink, void *ctx) {
  WsReader *r = reader->v.handle.ptr;
  if (!r->stream) {
    ws_state_error("The reader is not attached to a stream");
    return false;
  }
  WsSinkRequest *q = ws_alloc(sizeof *q);
  q->base.ops = &ws_sink_request_ops;
  q->sink = sink;
  q->sink_ctx = ctx;
  ws_reader_read_request(r, &q->base);
  return true;
}

/* A stream that cannot be a Response or Request body. */
static bool ws_readable_unusable(const ScrDyn *stream) {
  WsReadable *s = ws_stream_of(stream);
  return !s || ws_readable_locked(s) || s->disturbed;
}

static bool ws_readable_disturbed(const ScrDyn *stream) {
  WsReadable *s = ws_stream_of(stream);
  return s && s->disturbed;
}

static const ScrWebStreamBridge ws_fetch_bridge = {ws_reader_read_into, ws_readable_unusable, ws_readable_disturbed};

/* ── WritableStream (lib/internal/webstreams/writablestream.js) ──── */

typedef enum { WS_W_WRITABLE, WS_W_ERRORING, WS_W_ERRORED, WS_W_CLOSED } WsWState;

typedef struct WsWritable WsWritable;
typedef struct WsWriter WsWriter;
typedef struct WsWController WsWController;

/* Native sink algorithms for streams the runtime makes (a TransformStream's
 * writable side): write and close answer the algorithm's result (+1 dyn,
 * or NULL with the exception pending), abort a promise (+1). The context
 * is a WsObj the controller holds until it clears its algorithms. */
typedef struct WsSinkOps {
  ScrDyn *(*write)(void *ctx, WsWController *c, ScrDyn *chunk);
  ScrPromise *(*close)(void *ctx, WsWController *c);
  ScrPromise *(*abort)(void *ctx, WsWController *c, ScrDyn *reason);
} WsSinkOps;

/* A promise record (PromiseWithResolvers, resolvedRecord or
 * rejectedHandledRecord): the promise (+1), and whether its resolvers are
 * live. NULL until materialized. A pipe parks on a writer's backpressure
 * by installing a record whose resolve is its hook (a forever-pending
 * promise with a no-op reject, as Node's pipeTo does). */
typedef struct WsRecord {
  ScrPromise *promise;
  bool live;
  void (*hook)(void *ctx);
  void *hook_ctx; /* weak: the pipe owns the writer */
} WsRecord;

typedef struct WsPipe WsPipe;

/* A write request: its promise (+1), or the shared tracker of the pipe
 * that wrote the chunk (+1; pipeTo). */
typedef struct WsWriteRequest {
  ScrPromise *promise;
  WsPipe *tracker;
} WsWriteRequest;

struct WsWritable {
  WsObj obj;
  WsWState state;
  ScrDyn *stored_error; /* +1, or NULL for undefined */
  WsWriter *writer;     /* +1 while locked */
  WsWController *controller;
  ScrPromise *close_request;  /* +1 while queued */
  WsWriteRequest inflight_write; /* both NULL when none is in flight */
  ScrPromise *inflight_close; /* +1 */
  bool close_queued_or_inflight;
  /* pendingAbortRequest */
  ScrPromise *abort_request; /* +1 */
  ScrDyn *abort_reason;      /* +1, or NULL for undefined */
  bool abort_was_already_erroring;
  bool backpressure;
  /* writeRequests, a ring. */
  WsWriteRequest *requests;
  size_t requests_head, requests_len, requests_cap;
};

struct WsWriter {
  WsObj obj;
  WsWritable *stream; /* +1 while attached */
  WsRecord closed;
  WsRecord ready;
};

struct WsWController {
  WsObj obj;
  WsWritable *stream; /* +1 */
  WsQueue queue;
  double queue_total_size;
  double high_water_mark;
  bool started, algorithms_cleared;
  ScrDyn *sink;
  ScrDyn *write_fn, *close_fn, *abort_fn;
  ScrDyn *size_fn; /* NULL = the default size algorithm */
  const WsSinkOps *native;
  void *native_ctx; /* +1 */
  /* The AbortController, made when the signal is first read; until then
   * an abort records its reason (no listener can observe it). */
  ScrDyn *abort_controller; /* +1 */
  bool aborted;
  ScrDyn *aborted_reason; /* +1 */
};

/* kCloseSentinel. */
static ScrDyn ws_close_sentinel = {.rc = SIZE_MAX, .kind = SCR_DYN_UNDEF};

static ScrDyn *ws_writer_released_error(void) {
  if (!ws_writer_released_error_value) {
    ws_register_teardown();
    ws_writer_released_error_value = ws_state_error_value("Writer has been released");
  }
  return ws_writer_released_error_value;
}

static void ws_writable_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsWritable *s = obj;
  ws_visit(s->stored_error, visit, ctx);
  ws_visit(s->writer, visit, ctx);
  ws_visit(s->controller, visit, ctx);
  ws_visit(s->close_request, visit, ctx);
  ws_visit(s->inflight_write.promise, visit, ctx);
  ws_visit(s->inflight_write.tracker, visit, ctx);
  ws_visit(s->inflight_close, visit, ctx);
  ws_visit(s->abort_request, visit, ctx);
  ws_visit(s->abort_reason, visit, ctx);
  for (size_t i = 0; i < s->requests_len; i++) {
    WsWriteRequest *q = &s->requests[(s->requests_head + i) % s->requests_cap];
    ws_visit(q->promise, visit, ctx);
    ws_visit(q->tracker, visit, ctx);
  }
}

static void ws_writable_drop(void *obj, bool gc) {
  WsWritable *s = obj;
  ws_drop_dyn(s->stored_error, gc);
  ws_drop_obj(s->writer, gc);
  ws_drop_obj(s->controller, gc);
  ws_drop_promise(s->close_request, gc);
  ws_drop_promise(s->inflight_write.promise, gc);
  ws_drop_obj(s->inflight_write.tracker, gc);
  ws_drop_promise(s->inflight_close, gc);
  ws_drop_promise(s->abort_request, gc);
  ws_drop_dyn(s->abort_reason, gc);
  for (size_t i = 0; i < s->requests_len; i++) {
    WsWriteRequest *q = &s->requests[(s->requests_head + i) % s->requests_cap];
    ws_drop_promise(q->promise, gc);
    ws_drop_obj(q->tracker, gc);
  }
  free(s->requests);
}

static const WsObjType ws_writable_type = {ws_writable_trace, ws_writable_drop, "WritableStream", ws_writable_accessors};

static void ws_writer_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsWriter *w = obj;
  ws_visit(w->stream, visit, ctx);
  ws_visit(w->closed.promise, visit, ctx);
  ws_visit(w->ready.promise, visit, ctx);
}

static void ws_writer_drop(void *obj, bool gc) {
  WsWriter *w = obj;
  ws_drop_obj(w->stream, gc);
  ws_drop_promise(w->closed.promise, gc);
  ws_drop_promise(w->ready.promise, gc);
}

static const WsObjType ws_writer_type = {ws_writer_trace, ws_writer_drop, "WritableStreamDefaultWriter", ws_writer_accessors};

static void ws_wcontroller_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsWController *c = obj;
  ws_visit(c->stream, visit, ctx);
  ws_queue_trace(&c->queue, visit, ctx);
  ws_visit(c->sink, visit, ctx);
  ws_visit(c->write_fn, visit, ctx);
  ws_visit(c->close_fn, visit, ctx);
  ws_visit(c->abort_fn, visit, ctx);
  ws_visit(c->size_fn, visit, ctx);
  ws_visit(c->native_ctx, visit, ctx);
  ws_visit(c->abort_controller, visit, ctx);
  ws_visit(c->aborted_reason, visit, ctx);
}

static void ws_wcontroller_drop(void *obj, bool gc) {
  WsWController *c = obj;
  ws_queue_drop(&c->queue, gc);
  ws_drop_dyn(c->sink, gc);
  ws_drop_dyn(c->write_fn, gc);
  ws_drop_dyn(c->close_fn, gc);
  ws_drop_dyn(c->abort_fn, gc);
  ws_drop_dyn(c->size_fn, gc);
  ws_drop_obj(c->native_ctx, gc);
  ws_drop_dyn(c->abort_controller, gc);
  ws_drop_dyn(c->aborted_reason, gc);
  ws_drop_obj(c->stream, gc);
}

static const WsObjType ws_wcontroller_type = {ws_wcontroller_trace, ws_wcontroller_drop, "WritableStreamDefaultController", ws_wcontroller_accessors};

static ScrDyn *ws_writable_box(WsWritable *s) { return ws_box(s, SCR_DYNH_WS_WRITABLE); }
static ScrDyn *ws_writer_box(WsWriter *w) { return ws_box(w, SCR_DYNH_WS_WRITER); }
static ScrDyn *ws_wcontroller_box(WsWController *c) { return ws_box(c, SCR_DYNH_WS_WCONTROLLER); }

static WsWritable *ws_writable_of(const ScrDyn *d) {
  return d && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_WS_WRITABLE ? d->v.handle.ptr : NULL;
}

/* undefined for a NULL stored value (+1). */
static ScrDyn *ws_or_undef(ScrDyn *d) { return d ? scr_dyn_retain(d) : ws_undef(); }

/* ── records ── */

static void ws_record_set(WsRecord *r, ScrPromise *p, bool live) {
  if (r->promise) scr_promise_release(r->promise);
  r->promise = p;
  r->live = live;
  r->hook = NULL;
  r->hook_ctx = NULL;
}

static void ws_record_clear(WsRecord *r) { ws_record_set(r, NULL, false); }

static bool ws_record_pending(const WsRecord *r) {
  return r->promise && scr_promise_is_pending(r->promise);
}

/* record.resolve?.() */
static void ws_record_resolve(WsRecord *r) {
  if (r->hook) {
    r->hook(r->hook_ctx);
    return;
  }
  if (!r->promise || !r->live || !scr_promise_is_pending(r->promise)) return;
  ScrDyn *u = ws_undef();
  ws_fulfill(r->promise, u);
  scr_dyn_release(u);
}

static void ws_record_reject(WsRecord *r, ScrDyn *reason) {
  if (r->hook || !r->promise || !r->live || !scr_promise_is_pending(r->promise)) return;
  ScrDyn *e = ws_or_undef(reason);
  ws_reject(r->promise, e);
  scr_dyn_release(e);
}

static void ws_record_resolved(WsRecord *r) {
  ScrDyn *u = ws_undef();
  ws_record_set(r, ws_promise_resolved(u), false);
  scr_dyn_release(u);
}

static void ws_record_rejected_handled(WsRecord *r, ScrDyn *reason) {
  ScrDyn *e = ws_or_undef(reason);
  ScrPromise *p = ws_promise_rejected(e);
  scr_dyn_release(e);
  ws_set_handled(p);
  ws_record_set(r, p, false);
}

static void ws_promise_fulfill_undefined(ScrPromise *p) {
  ScrDyn *u = ws_undef();
  ws_fulfill(p, u);
  scr_dyn_release(u);
}

static void ws_promise_reject_with(ScrPromise *p, ScrDyn *reason) {
  ScrDyn *e = ws_or_undef(reason);
  ws_reject(p, e);
  scr_dyn_release(e);
}

/* PromiseReject(e) / PromiseResolve() as boxed values. */
static ScrPromise *ws_promise_rejected_with(ScrDyn *reason) {
  ScrDyn *e = ws_or_undef(reason);
  ScrPromise *p = ws_promise_rejected(e);
  scr_dyn_release(e);
  return p;
}

static ScrPromise *ws_promise_resolved_undefined(void) {
  ScrDyn *u = ws_undef();
  ScrPromise *p = ws_promise_resolved(u);
  scr_dyn_release(u);
  return p;
}

static ScrPromise *ws_promise_state_rejected(const char *message) {
  ScrDyn *error = ws_state_error_value(message);
  ScrPromise *p = ws_promise_rejected(error);
  scr_dyn_release(error);
  return p;
}

/* ── the write request queue ── */

static void ws_requests_push(WsWritable *s, WsWriteRequest q) {
  if (s->requests_len == s->requests_cap) {
    size_t cap = s->requests_cap ? s->requests_cap * 2 : 4;
    WsWriteRequest *requests = malloc(cap * sizeof *requests);
    if (!requests) ws_oom();
    for (size_t i = 0; i < s->requests_len; i++)
      requests[i] = s->requests[(s->requests_head + i) % s->requests_cap];
    free(s->requests);
    s->requests = requests;
    s->requests_head = 0;
    s->requests_cap = cap;
  }
  s->requests[(s->requests_head + s->requests_len) % s->requests_cap] = q;
  s->requests_len++;
}

static WsWriteRequest ws_requests_shift(WsWritable *s) {
  WsWriteRequest p = s->requests[s->requests_head];
  s->requests_head = (s->requests_head + 1) % s->requests_cap;
  s->requests_len--;
  if (!s->requests_len) s->requests_head = 0;
  return p;
}

static void ws_pipe_tracker_resolve(WsPipe *p);
static void ws_pipe_tracker_reject(WsPipe *p, ScrDyn *error);

static bool ws_write_request_live(WsWriteRequest q) { return q.promise || q.tracker; }

/* request.resolve() and request.reject(error); the request's reference
 * goes. */
static void ws_write_request_resolve(WsWriteRequest q) {
  if (q.promise) {
    ws_promise_fulfill_undefined(q.promise);
    scr_promise_release(q.promise);
  } else if (q.tracker) {
    ws_pipe_tracker_resolve(q.tracker);
    ws_release(q.tracker);
  }
}

static void ws_write_request_reject(WsWriteRequest q, ScrDyn *error) {
  ScrDyn *e = ws_or_undef(error);
  if (q.promise) {
    ws_reject(q.promise, e);
    scr_promise_release(q.promise);
  } else if (q.tracker) {
    ws_pipe_tracker_reject(q.tracker, e);
    ws_release(q.tracker);
  }
  scr_dyn_release(e);
}

/* ── the stream's abstract operations ── */

static bool ws_writable_locked(WsWritable *s) { return s->writer != NULL; }

static void ws_wcontroller_advance_queue_if_needed(WsWController *c);
static void ws_wcontroller_clear_algorithms(WsWController *c);
static void ws_writable_finish_erroring(WsWritable *s);

/* writerClosedPromise / writerReadyPromise: the records, materialized. */
static ScrPromise *ws_writer_closed_promise(WsWriter *w) {
  if (!w->closed.promise) {
    WsWritable *s = w->stream;
    if (!s) ws_record_rejected_handled(&w->closed, ws_writer_released_error());
    else if (s->state == WS_W_WRITABLE || s->state == WS_W_ERRORING) ws_record_set(&w->closed, scr_promise_new(), true);
    else if (s->state == WS_W_CLOSED) ws_record_resolved(&w->closed);
    else ws_record_rejected_handled(&w->closed, s->stored_error);
  }
  return w->closed.promise;
}

static ScrPromise *ws_writer_ready_promise(WsWriter *w) {
  if (!w->ready.promise) {
    WsWritable *s = w->stream;
    if (!s) ws_record_rejected_handled(&w->ready, ws_writer_released_error());
    else if (s->state == WS_W_WRITABLE) {
      if (!s->close_queued_or_inflight && s->backpressure) ws_record_set(&w->ready, scr_promise_new(), true);
      else ws_record_resolved(&w->ready);
    } else if (s->state == WS_W_CLOSED) ws_record_resolved(&w->ready);
    else ws_record_rejected_handled(&w->ready, s->stored_error);
  }
  return w->ready.promise;
}

static void ws_writer_ensure_ready_rejected(WsWriter *w, ScrDyn *error) {
  if (ws_record_pending(&w->ready)) {
    ws_record_reject(&w->ready, error);
    ws_set_handled(w->ready.promise);
  } else {
    ws_record_clear(&w->ready);
  }
}

static void ws_writer_ensure_closed_rejected(WsWriter *w, ScrDyn *error) {
  if (ws_record_pending(&w->closed)) {
    ws_record_reject(&w->closed, error);
    ws_set_handled(w->closed.promise);
  } else {
    ws_record_clear(&w->closed);
  }
}

/* abortController.abort(reason) */
static void ws_wcontroller_signal_abort(WsWController *c, ScrDyn *reason) {
  if (c->aborted) return;
  c->aborted = true;
  c->aborted_reason = ws_or_undef(reason);
  if (!c->abort_controller) return;
  ScrDyn *arg = c->aborted_reason;
  ScrDyn *r = scr_dyn_invoke(c->abort_controller, "abort", &arg, 1, "abortController.abort");
  if (r) scr_dyn_release(r);
}

static void ws_writable_start_erroring(WsWritable *s, ScrDyn *reason) {
  WsWController *c = s->controller;
  s->state = WS_W_ERRORING;
  s->stored_error = ws_or_undef(reason);
  if (s->writer) ws_writer_ensure_ready_rejected(s->writer, s->stored_error);
  if (!ws_write_request_live(s->inflight_write) && !s->inflight_close && c->started) ws_writable_finish_erroring(s);
}

static void ws_writable_reject_close_and_closed_if_needed(WsWritable *s) {
  if (s->close_request) {
    ScrPromise *p = s->close_request;
    s->close_request = NULL;
    s->close_queued_or_inflight = false;
    ws_promise_reject_with(p, s->stored_error);
    scr_promise_release(p);
  }
  if (s->writer && ws_record_pending(&s->writer->closed)) {
    ws_set_handled(s->writer->closed.promise);
    ws_record_reject(&s->writer->closed, s->stored_error);
  }
}

/* The abort request's reaction to the sink's abort algorithm. */
typedef struct WsAbortWait {
  WsObj obj;
  WsWritable *stream;
  ScrPromise *abort_request;
} WsAbortWait;

static void ws_abort_wait_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsAbortWait *a = obj;
  ws_visit(a->stream, visit, ctx);
  ws_visit(a->abort_request, visit, ctx);
}

static void ws_abort_wait_drop(void *obj, bool gc) {
  WsAbortWait *a = obj;
  ws_drop_obj(a->stream, gc);
  ws_drop_promise(a->abort_request, gc);
}

static const WsObjType ws_abort_wait_type = {ws_abort_wait_trace, ws_abort_wait_drop};

static void ws_abort_sink_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  WsAbortWait *a = ctx;
  ws_promise_fulfill_undefined(a->abort_request);
  ws_writable_reject_close_and_closed_if_needed(a->stream);
}

static void ws_abort_sink_rejected(void *ctx, ScrDyn *error) {
  WsAbortWait *a = ctx;
  ws_reject(a->abort_request, error);
  ws_writable_reject_close_and_closed_if_needed(a->stream);
}

/* controller[kAbort](reason): the abort algorithm's promise (+1). */
static ScrPromise *ws_wcontroller_abort_steps(WsWController *c, ScrDyn *reason) {
  ScrPromise *result;
  if (c->algorithms_cleared) {
    result = ws_promise_resolved_undefined();
  } else if (c->native) {
    result = c->native->abort(c->native_ctx, c, reason);
  } else if (c->abort_fn) {
    /* createPromiseCallback1Param: an async arrow around the call. */
    ScrDyn *abort = scr_dyn_retain(c->abort_fn);
    ScrDyn *sink = scr_dyn_retain(c->sink);
    ScrDyn *arg = ws_or_undef(reason);
    ScrDyn *r = ws_call(abort, sink, &arg, 1, "sink.abort");
    scr_dyn_release(arg);
    scr_dyn_release(abort);
    scr_dyn_release(sink);
    if (!r) {
      result = ws_promise_rejected_pending();
    } else {
      result = ws_promise_resolving(r);
      scr_dyn_release(r);
    }
  } else {
    result = ws_promise_resolved_undefined(); /* nonOpCancel */
  }
  ws_wcontroller_clear_algorithms(c);
  return result;
}

static void ws_writable_finish_erroring(WsWritable *s) {
  s->state = WS_W_ERRORED;
  WsWController *c = s->controller;
  /* controller[kError](): resetQueue */
  ws_queue_reset(&c->queue);
  c->queue_total_size = 0;
  ScrDyn *stored = ws_or_undef(s->stored_error);
  while (s->requests_len) ws_write_request_reject(ws_requests_shift(s), stored);
  if (!s->abort_request) {
    ws_writable_reject_close_and_closed_if_needed(s);
    scr_dyn_release(stored);
    return;
  }
  ScrPromise *abort_request = s->abort_request;
  ScrDyn *abort_reason = s->abort_reason;
  bool was_already_erroring = s->abort_was_already_erroring;
  s->abort_request = NULL;
  s->abort_reason = NULL;
  s->abort_was_already_erroring = false;
  if (was_already_erroring) {
    ws_reject(abort_request, stored);
    ws_writable_reject_close_and_closed_if_needed(s);
    scr_promise_release(abort_request);
    if (abort_reason) scr_dyn_release(abort_reason);
    scr_dyn_release(stored);
    return;
  }
  /* The closed promises reject once the sink's abort settles: materialize
   * them now, so an observation in between sees them pending. */
  if (s->writer && !s->writer->closed.promise) ws_record_set(&s->writer->closed, scr_promise_new(), true);
  ScrPromise *sink = ws_wcontroller_abort_steps(c, abort_reason);
  WsAbortWait *a = ws_obj_new(sizeof *a, &ws_abort_wait_type);
  a->stream = ws_retain(s);
  a->abort_request = abort_request; /* the reference moves */
  ws_then(sink, ws_abort_sink_fulfilled, ws_abort_sink_rejected, a, false);
  scr_promise_release(sink);
  if (abort_reason) scr_dyn_release(abort_reason);
  scr_dyn_release(stored);
}

static void ws_writable_deal_with_rejection(WsWritable *s, ScrDyn *error) {
  if (s->state == WS_W_WRITABLE) {
    ws_writable_start_erroring(s, error);
    return;
  }
  ws_writable_finish_erroring(s);
}

/* writableStreamAbort: +1 promise. */
static ScrPromise *ws_writable_abort(WsWritable *s, ScrDyn *reason) {
  if (s->state == WS_W_CLOSED || s->state == WS_W_ERRORED) return ws_promise_resolved_undefined();
  ws_wcontroller_signal_abort(s->controller, reason);
  if (s->state == WS_W_CLOSED || s->state == WS_W_ERRORED) return ws_promise_resolved_undefined();
  if (s->abort_request) return scr_promise_retain(s->abort_request);
  bool was_already_erroring = false;
  if (s->state == WS_W_ERRORING) {
    was_already_erroring = true;
    reason = NULL;
  }
  s->abort_request = scr_promise_new();
  s->abort_reason = reason && reason->kind != SCR_DYN_UNDEF ? scr_dyn_retain(reason) : NULL;
  s->abort_was_already_erroring = was_already_erroring;
  ScrPromise *result = scr_promise_retain(s->abort_request);
  if (!was_already_erroring) ws_writable_start_erroring(s, reason);
  return result;
}

static void ws_wcontroller_close(WsWController *c);

/* writableStreamClose: +1 promise. */
static ScrPromise *ws_writable_close(WsWritable *s) {
  if (s->state == WS_W_CLOSED || s->state == WS_W_ERRORED)
    return ws_promise_state_rejected("WritableStream is closed");
  s->close_request = scr_promise_new();
  s->close_queued_or_inflight = true;
  ScrPromise *result = scr_promise_retain(s->close_request);
  if (s->writer && s->backpressure && s->state == WS_W_WRITABLE) ws_record_resolve(&s->writer->ready);
  ws_wcontroller_close(s->controller);
  return result;
}

static void ws_writable_update_backpressure(WsWController *c, WsWritable *s) {
  bool backpressure = c->high_water_mark - c->queue_total_size <= 0;
  bool changed = s->backpressure != backpressure;
  s->backpressure = backpressure;
  if (s->writer && changed) {
    if (backpressure) ws_record_clear(&s->writer->ready);
    else ws_record_resolve(&s->writer->ready);
  }
}

static void ws_writable_finish_inflight_write(WsWritable *s) {
  WsWriteRequest q = s->inflight_write;
  s->inflight_write = (WsWriteRequest){NULL, NULL};
  ws_write_request_resolve(q);
}

static void ws_writable_finish_inflight_write_with_error(WsWritable *s, ScrDyn *error) {
  WsWriteRequest q = s->inflight_write;
  s->inflight_write = (WsWriteRequest){NULL, NULL};
  ws_write_request_reject(q, error);
  ws_writable_deal_with_rejection(s, error);
}

static void ws_writable_finish_inflight_close(WsWritable *s) {
  ScrPromise *p = s->inflight_close;
  s->inflight_close = NULL;
  s->close_queued_or_inflight = false;
  ws_promise_fulfill_undefined(p);
  scr_promise_release(p);
  if (s->state == WS_W_ERRORING) {
    if (s->stored_error) scr_dyn_release(s->stored_error);
    s->stored_error = NULL;
    if (s->abort_request) {
      ScrPromise *a = s->abort_request;
      s->abort_request = NULL;
      if (s->abort_reason) scr_dyn_release(s->abort_reason);
      s->abort_reason = NULL;
      ws_promise_fulfill_undefined(a);
      scr_promise_release(a);
    }
  }
  s->state = WS_W_CLOSED;
  if (s->writer) ws_record_resolve(&s->writer->closed);
}

static void ws_writable_finish_inflight_close_with_error(WsWritable *s, ScrDyn *error) {
  ScrPromise *p = s->inflight_close;
  s->inflight_close = NULL;
  s->close_queued_or_inflight = false;
  ws_reject(p, error);
  scr_promise_release(p);
  if (s->abort_request) {
    ScrPromise *a = s->abort_request;
    s->abort_request = NULL;
    if (s->abort_reason) scr_dyn_release(s->abort_reason);
    s->abort_reason = NULL;
    ws_reject(a, error);
    scr_promise_release(a);
  }
  ws_writable_deal_with_rejection(s, error);
}

/* ── the writer ── */

static WsWriter *ws_writer_new(WsWritable *s) {
  if (ws_writable_locked(s)) {
    ws_state_error("WritableStream is locked");
    return NULL;
  }
  WsWriter *w = ws_obj_new(sizeof *w, &ws_writer_type);
  w->stream = ws_retain(s);
  s->writer = ws_retain(w);
  return w;
}

static void ws_writer_release_lock(WsWriter *w) {
  WsWritable *s = w->stream;
  ScrDyn *released = ws_writer_released_error();
  ws_writer_ensure_ready_rejected(w, released);
  ws_writer_ensure_closed_rejected(w, released);
  s->writer = NULL;
  w->stream = NULL;
  ws_release(w); /* the stream's reference */
  ws_release(s);
}

static ScrDyn *ws_writer_desired_size(WsWriter *w) {
  WsWritable *s = w->stream;
  switch (s->state) {
  case WS_W_ERRORED:
  case WS_W_ERRORING: return scr_dyn_new_null();
  case WS_W_CLOSED: return scr_dyn_new_num(0);
  default: return scr_dyn_new_num(s->controller->high_water_mark - s->controller->queue_total_size);
  }
}

/* writableStreamDefaultControllerGetChunkSize: the size algorithm's raw
 * result (+1), or NULL for 1. */
static ScrDyn *ws_wcontroller_chunk_size(WsWController *c, ScrDyn *chunk);
static void ws_wcontroller_write(WsWController *c, ScrDyn *chunk, ScrDyn *size);

/* writableStreamDefaultWriterWrite: +1 promise. */
static ScrPromise *ws_writer_write(WsWriter *w, ScrDyn *chunk) {
  WsWritable *s = w->stream;
  ws_retain(s);
  WsWController *c = s->controller;
  ScrDyn *size = ws_wcontroller_chunk_size(c, chunk);
  ScrPromise *result;
  if (s != w->stream) result = ws_promise_state_rejected("Mismatched WritableStreams");
  else if (s->state == WS_W_ERRORED) result = ws_promise_rejected_with(s->stored_error);
  else if (s->close_queued_or_inflight || s->state == WS_W_CLOSED)
    result = ws_promise_state_rejected("WritableStream is closed");
  else if (s->state == WS_W_ERRORING) result = ws_promise_rejected_with(s->stored_error);
  else {
    ScrPromise *request = scr_promise_new();
    ws_requests_push(s, (WsWriteRequest){request, NULL});
    result = scr_promise_retain(request);
    ws_wcontroller_write(c, chunk, size);
  }
  if (size) scr_dyn_release(size);
  ws_release(s);
  return result;
}

/* ── the default controller ── */

static void ws_wcontroller_clear_algorithms(WsWController *c) {
  if (c->algorithms_cleared) return;
  c->algorithms_cleared = true;
  ScrDyn *sink = c->sink, *write = c->write_fn, *close = c->close_fn, *abort = c->abort_fn, *size = c->size_fn;
  void *native_ctx = c->native_ctx;
  c->sink = c->write_fn = c->close_fn = c->abort_fn = c->size_fn = NULL;
  c->native_ctx = NULL;
  if (sink) scr_dyn_release(sink);
  if (write) scr_dyn_release(write);
  if (close) scr_dyn_release(close);
  if (abort) scr_dyn_release(abort);
  if (size) scr_dyn_release(size);
  ws_release(native_ctx);
}

static void ws_wcontroller_error(WsWController *c, ScrDyn *error) {
  ws_wcontroller_clear_algorithms(c);
  ws_writable_start_erroring(c->stream, error);
}

static void ws_wcontroller_error_if_needed(WsWController *c, ScrDyn *error) {
  if (c->stream->state == WS_W_WRITABLE) ws_wcontroller_error(c, error);
}

static ScrDyn *ws_wcontroller_chunk_size(WsWController *c, ScrDyn *chunk) {
  if (c->algorithms_cleared || !c->size_fn) return NULL;
  ScrDyn *size_fn = scr_dyn_retain(c->size_fn);
  ScrDyn *size = ws_call(size_fn, scr_dyn_undefined(), &chunk, 1, "strategy.size");
  scr_dyn_release(size_fn);
  if (!size) {
    ScrDyn *error = ws_take_pending();
    ws_wcontroller_error_if_needed(c, error);
    scr_dyn_release(error);
  }
  return size;
}

/* writableStreamDefaultControllerWrite: enqueueValueWithSize coerces the
 * size; a failure errors the stream. */
static void ws_wcontroller_write(WsWController *c, ScrDyn *chunk, ScrDyn *size_value) {
  double size = 1;
  if (size_value) {
    size = scr_dyn_number_coerce(size_value);
    if (!scr_exc_pending() && (isnan(size) || size < 0 || isinf(size))) ws_range_arg_value("size", size_value);
    if (scr_exc_pending()) {
      ScrDyn *error = ws_take_pending();
      ws_wcontroller_error_if_needed(c, error);
      scr_dyn_release(error);
      return;
    }
  }
  ws_queue_push(&c->queue, chunk, size);
  c->queue_total_size += size;
  WsWritable *s = c->stream;
  if (!s->close_queued_or_inflight && s->state == WS_W_WRITABLE) ws_writable_update_backpressure(c, s);
  ws_wcontroller_advance_queue_if_needed(c);
}

static void ws_wcontroller_close(WsWController *c) {
  ws_queue_push(&c->queue, &ws_close_sentinel, 0);
  ws_wcontroller_advance_queue_if_needed(c);
}

static void ws_write_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  WsWController *c = ctx;
  WsWritable *s = c->stream;
  ws_writable_finish_inflight_write(s);
  double size;
  ScrDyn *chunk = ws_queue_shift(&c->queue, &size);
  scr_dyn_release(chunk);
  c->queue_total_size = fmax(0, c->queue_total_size - size);
  if (!s->close_queued_or_inflight && s->state == WS_W_WRITABLE) ws_writable_update_backpressure(c, s);
  ws_wcontroller_advance_queue_if_needed(c);
}

static void ws_write_rejected(void *ctx, ScrDyn *error) {
  WsWController *c = ctx;
  if (c->stream->state == WS_W_WRITABLE) ws_wcontroller_clear_algorithms(c);
  ws_writable_finish_inflight_write_with_error(c->stream, error);
}

static void ws_wcontroller_process_write(WsWController *c, ScrDyn *chunk) {
  WsWritable *s = c->stream;
  s->inflight_write = ws_requests_shift(s);
  ScrDyn *result;
  if (c->native) {
    result = c->native->write(c->native_ctx, c, chunk);
  } else if (c->write_fn) {
    ScrDyn *controller = ws_wcontroller_box(c);
    ScrDyn *write = scr_dyn_retain(c->write_fn);
    ScrDyn *sink = scr_dyn_retain(c->sink);
    ScrDyn *args[2] = {chunk, controller};
    result = ws_call(write, sink, args, 2, "sink.write");
    scr_dyn_release(write);
    scr_dyn_release(sink);
    scr_dyn_release(controller);
  } else {
    result = ws_undef(); /* nonOpCallback */
  }
  if (result == WS_PARKED) return;
  if (!result) {
    ScrPromise *rejected = ws_promise_rejected_pending();
    ws_then(rejected, ws_write_fulfilled, ws_write_rejected, ws_retain(c), false);
    scr_promise_release(rejected);
    return;
  }
  ws_then_algorithm_result(result, ws_write_fulfilled, ws_write_rejected, c);
  scr_dyn_release(result);
}

static void ws_close_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  ws_writable_finish_inflight_close(((WsWController *)ctx)->stream);
}

static void ws_close_rejected(void *ctx, ScrDyn *error) {
  ws_writable_finish_inflight_close_with_error(((WsWController *)ctx)->stream, error);
}

static void ws_wcontroller_process_close(WsWController *c) {
  WsWritable *s = c->stream;
  s->inflight_close = s->close_request;
  s->close_request = NULL;
  double size;
  ScrDyn *sentinel = ws_queue_shift(&c->queue, &size);
  (void)sentinel;
  c->queue_total_size = fmax(0, c->queue_total_size - size);
  ScrPromise *sink_close;
  if (c->native) {
    sink_close = c->native->close(c->native_ctx, c);
  } else if (c->close_fn) {
    /* createPromiseCallbackNoParams: an async arrow around the call. */
    ScrDyn *close = scr_dyn_retain(c->close_fn);
    ScrDyn *sink = scr_dyn_retain(c->sink);
    ScrDyn *r = ws_call(close, sink, NULL, 0, "sink.close");
    scr_dyn_release(close);
    scr_dyn_release(sink);
    if (!r) {
      sink_close = ws_promise_rejected_pending();
    } else {
      sink_close = ws_promise_resolving(r);
      scr_dyn_release(r);
    }
  } else {
    sink_close = ws_promise_resolved_undefined(); /* nonOpCancel */
  }
  ws_wcontroller_clear_algorithms(c);
  ws_then(sink_close, ws_close_fulfilled, ws_close_rejected, ws_retain(c), false);
  scr_promise_release(sink_close);
}

static void ws_wcontroller_advance_queue_if_needed(WsWController *c) {
  WsWritable *s = c->stream;
  if (!c->started || ws_write_request_live(s->inflight_write)) return;
  if (s->state == WS_W_ERRORING) {
    ws_writable_finish_erroring(s);
    return;
  }
  if (!c->queue.length) return;
  ScrDyn *value = c->queue.values[c->queue.head];
  if (value == &ws_close_sentinel) ws_wcontroller_process_close(c);
  else ws_wcontroller_process_write(c, value);
}

static void ws_wstart_fulfilled(void *ctx, ScrDyn *value) {
  (void)value;
  WsWController *c = ctx;
  c->started = true;
  ws_wcontroller_advance_queue_if_needed(c);
}

static void ws_wstart_rejected(void *ctx, ScrDyn *error) {
  WsWController *c = ctx;
  c->started = true;
  ws_writable_deal_with_rejection(c->stream, error);
}

/* setupWritableStreamDefaultController after the algorithms are in place. */
static void ws_wcontroller_started_with(WsWController *c, ScrDyn *start_result) {
  if (!ws_is_object(start_result)) {
    ws_queue_microtask(ws_wstart_fulfilled, ws_retain(c));
    return;
  }
  ScrPromise *p = ws_promise_resolving(start_result);
  if (!p) p = ws_promise_rejected_pending();
  ws_then(p, ws_wstart_fulfilled, ws_wstart_rejected, ws_retain(c), false);
  scr_promise_release(p);
}

static WsWController *ws_writable_attach(WsWritable *s, double high_water_mark) {
  WsWController *c = ws_obj_new(sizeof *c, &ws_wcontroller_type);
  c->stream = ws_retain(s);
  c->high_water_mark = high_water_mark;
  s->controller = c; /* the stream's reference */
  ws_writable_update_backpressure(c, s);
  return c;
}

static WsWritable *ws_writable_alloc(void) {
  WsWritable *s = ws_obj_new(sizeof *s, &ws_writable_type);
  s->state = WS_W_WRITABLE;
  return s;
}

/* The signal getter: the AbortController's signal, made on first read. */
static ScrDyn *ws_wcontroller_signal(WsWController *c) {
  if (!c->abort_controller) {
    c->abort_controller = scr_fetch_abort_controller_new();
    if (c->aborted) {
      ScrDyn *arg = c->aborted_reason;
      ScrDyn *r = scr_dyn_invoke(c->abort_controller, "abort", &arg, 1, "abortController.abort");
      if (!r) return NULL;
      scr_dyn_release(r);
    }
  }
  ScrStr *key = scr_str_new("signal", 6);
  ScrDyn *signal = scr_dyn_handle_key_get(c->abort_controller, key);
  scr_str_release(key);
  return signal;
}

/* Bind must be called on a function: Function.prototype.bind on a start
 * member that is not callable. */
static void ws_bind_error(void) {
  static const char message[] = "Bind must be called on a function";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
}

/* new WritableStream(sink, strategy): +1 handle, or NULL with the
 * exception pending. */
static ScrDyn *ws_writable_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *sink = argc > 0 && args[0]->kind != SCR_DYN_UNDEF ? args[0] : NULL;
  ScrDyn *strategy = argc > 1 && args[1]->kind != SCR_DYN_UNDEF ? args[1] : NULL;
  ScrDyn *empty = NULL;
  if (!sink || !strategy) empty = scr_dyn_new_obj();
  if (!sink) sink = empty;
  if (!strategy) strategy = empty;
  ScrDyn *result = NULL;
  ScrDyn *type = NULL, *size = NULL, *hwm = NULL, *start = NULL, *write = NULL, *close = NULL, *abort = NULL;
  if (!ws_validate_object(sink, "sink", false) || !ws_validate_object(strategy, "strategy", true)) goto done;
  if (!(type = ws_get(sink, "type"))) goto done;
  if (type->kind != SCR_DYN_UNDEF) {
    ws_range_arg_value("type", type);
    goto done;
  }
  if (!(size = ws_get(strategy, "size"))) goto done;
  if (size->kind != SCR_DYN_UNDEF && !ws_validate_function(size, "strategy.size")) goto done;
  if (!(hwm = ws_get(strategy, "highWaterMark"))) goto done;
  double high_water_mark;
  if (!ws_extract_high_water_mark(hwm, 1, &high_water_mark)) goto done;
  if (!(start = ws_get(sink, "start"))) goto done;
  if (!(write = ws_get(sink, "write"))) goto done;
  if (!(close = ws_get(sink, "close"))) goto done;
  if (!(abort = ws_get(sink, "abort"))) goto done;
  bool has_start = scr_dyn_truthy(start), has_write = scr_dyn_truthy(write);
  bool has_close = scr_dyn_truthy(close), has_abort = scr_dyn_truthy(abort);
  if (has_start && !scr_dyn_is_callable(start)) {
    ws_bind_error();
    goto done;
  }
  if (has_write && !ws_validate_function(write, "sink.write")) goto done;
  if (has_close && !ws_validate_function(close, "sink.close")) goto done;
  if (has_abort && !ws_validate_function(abort, "sink.abort")) goto done;
  ws_install();
  WsWritable *s = ws_writable_alloc();
  WsWController *c = ws_writable_attach(s, high_water_mark);
  c->sink = scr_dyn_retain(sink);
  if (has_write) c->write_fn = scr_dyn_retain(write);
  if (has_close) c->close_fn = scr_dyn_retain(close);
  if (has_abort) c->abort_fn = scr_dyn_retain(abort);
  if (size->kind != SCR_DYN_UNDEF) c->size_fn = scr_dyn_retain(size);
  ScrDyn *start_result;
  if (has_start) {
    ScrDyn *controller = ws_wcontroller_box(c);
    start_result = ws_call(start, sink, &controller, 1, "sink.start");
    scr_dyn_release(controller);
  } else {
    start_result = ws_undef();
  }
  if (!start_result) {
    ws_release(s);
    goto done;
  }
  ws_wcontroller_started_with(c, start_result);
  scr_dyn_release(start_result);
  result = ws_writable_box(s);
  ws_release(s);
done:
  if (empty) scr_dyn_release(empty);
  if (type) scr_dyn_release(type);
  if (size) scr_dyn_release(size);
  if (hwm) scr_dyn_release(hwm);
  if (start) scr_dyn_release(start);
  if (write) scr_dyn_release(write);
  if (close) scr_dyn_release(close);
  if (abort) scr_dyn_release(abort);
  return result;
}

/* ── TransformStream (lib/internal/webstreams/transformstream.js) ── */

typedef struct WsTransform WsTransform;
typedef struct WsTController WsTController;

static ScrDyn *ws_promise_box(ScrPromise *p);

struct WsTransform {
  WsObj obj;
  WsReadable *readable; /* +1 */
  WsWritable *writable; /* +1 */
  WsTController *controller;
  bool backpressure;
  /* The continuation slots that stand for [[backpressureChangePromise]]. */
  bool pull_pending;
  bool pending_write_parked;
  ScrDyn *pending_write_chunk; /* +1 */
  /* The handle each side's getter answers. JavaScript reads the same object
   * every time, so the box is made once and kept. */
  ScrDyn *readable_box; /* +1 */
  ScrDyn *writable_box; /* +1 */
};

struct WsTController {
  WsObj obj;
  WsTransform *stream; /* +1 */
  bool algorithms_cleared;
  ScrDyn *transformer;
  ScrDyn *transform_fn; /* NULL = the default transform (enqueue) */
  ScrDyn *flush_fn;
  ScrDyn *cancel_fn;
  ScrPromise *finish_promise; /* +1 */
  /* A native transformer's resume hook (scr_webstream_native_transform):
   * the readable's pull calls it while the transformer has output it
   * produces only as the reader asks for it. `native_box` owns one
   * reference of the hook's state so the collector traces the edge. */
  bool (*native_resume)(void *);
  void *native_resume_state;
  ScrBox *native_box; /* +1, the state's reference for the collector */
  /* A native transformer's finish in flight keeps the cancel algorithm (the
   * controller's own fields are cleared at finish): a readable cancelled
   * while a flush waits for pulls runs it so the engine and the flush
   * release, instead of waiting for a pull the cancelled readable never
   * makes. */
  ScrDyn *native_finish_cancel; /* +1 */
  ScrDyn *native_finish_transformer; /* +1 */
};

static void ws_transform_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsTransform *t = obj;
  ws_visit(t->readable, visit, ctx);
  ws_visit(t->writable, visit, ctx);
  ws_visit(t->controller, visit, ctx);
  ws_visit(t->pending_write_chunk, visit, ctx);
  ws_visit(t->readable_box, visit, ctx);
  ws_visit(t->writable_box, visit, ctx);
}

static void ws_transform_drop(void *obj, bool gc) {
  WsTransform *t = obj;
  ws_drop_obj(t->readable, gc);
  ws_drop_obj(t->writable, gc);
  ws_drop_obj(t->controller, gc);
  ws_drop_dyn(t->pending_write_chunk, gc);
  ws_drop_dyn(t->readable_box, gc);
  ws_drop_dyn(t->writable_box, gc);
}

static const WsObjType ws_transform_type = {ws_transform_trace, ws_transform_drop, "TransformStream", ws_transform_accessors};

static void ws_tcontroller_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsTController *c = obj;
  ws_visit(c->stream, visit, ctx);
  ws_visit(c->transformer, visit, ctx);
  ws_visit(c->transform_fn, visit, ctx);
  ws_visit(c->flush_fn, visit, ctx);
  ws_visit(c->cancel_fn, visit, ctx);
  ws_visit(c->finish_promise, visit, ctx);
  ws_visit(c->native_box, visit, ctx);
  ws_visit(c->native_finish_cancel, visit, ctx);
  ws_visit(c->native_finish_transformer, visit, ctx);
}

static void ws_tcontroller_drop(void *obj, bool gc) {
  WsTController *c = obj;
  ws_drop_obj(c->stream, gc);
  ws_drop_dyn(c->transformer, gc);
  ws_drop_dyn(c->transform_fn, gc);
  ws_drop_dyn(c->flush_fn, gc);
  ws_drop_dyn(c->cancel_fn, gc);
  ws_drop_promise(c->finish_promise, gc);
  ws_drop_dyn(c->native_finish_cancel, gc);
  ws_drop_dyn(c->native_finish_transformer, gc);
  if (c->native_box && !gc) scr_box_release(c->native_box);
  c->native_box = NULL;
}

static const WsObjType ws_tcontroller_type = {ws_tcontroller_trace, ws_tcontroller_drop, "TransformStreamDefaultController", ws_tcontroller_accessors};

static ScrDyn *ws_transform_box(WsTransform *t) { return ws_box(t, SCR_DYNH_WS_TRANSFORM); }
static ScrDyn *ws_tcontroller_box(WsTController *c) { return ws_box(c, SCR_DYNH_WS_TCONTROLLER); }

static void ws_tcontroller_clear_algorithms(WsTController *c) {
  if (c->algorithms_cleared) return;
  c->algorithms_cleared = true;
  ScrDyn *transformer = c->transformer, *transform = c->transform_fn, *flush = c->flush_fn, *cancel = c->cancel_fn;
  c->transformer = c->transform_fn = c->flush_fn = c->cancel_fn = NULL;
  if (transformer) scr_dyn_release(transformer);
  if (transform) scr_dyn_release(transform);
  if (flush) scr_dyn_release(flush);
  if (cancel) scr_dyn_release(cancel);
}

/* The parked write's continuation when the writable side errored
 * meanwhile: the write reaction rejects with its stored error. */
typedef struct WsWriteReject {
  WsObj obj;
  WsWController *controller;
  ScrDyn *error;
} WsWriteReject;

static void ws_write_reject_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsWriteReject *r = obj;
  ws_visit(r->controller, visit, ctx);
  ws_visit(r->error, visit, ctx);
}

static void ws_write_reject_drop(void *obj, bool gc) {
  WsWriteReject *r = obj;
  ws_drop_obj(r->controller, gc);
  ws_drop_dyn(r->error, gc);
}

static const WsObjType ws_write_reject_type = {ws_write_reject_trace, ws_write_reject_drop};

static void ws_write_reject_step(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsWriteReject *r = ctx;
  ws_write_rejected(r->controller, r->error);
}

static ScrPromise *ws_tcontroller_perform_transform(WsTController *c, ScrDyn *chunk);

/* writeContinuation: completes the parked write. */
static void ws_transform_write_continuation(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsTransform *t = ctx;
  ScrDyn *chunk = t->pending_write_chunk;
  t->pending_write_parked = false;
  t->pending_write_chunk = NULL;
  WsWritable *w = t->writable;
  WsWController *wc = w->controller;
  if (w->state == WS_W_ERRORING) {
    WsWriteReject *r = ws_obj_new(sizeof *r, &ws_write_reject_type);
    r->controller = ws_retain(wc);
    r->error = ws_or_undef(w->stored_error);
    ws_queue_microtask(ws_write_reject_step, r);
    if (chunk) scr_dyn_release(chunk);
    return;
  }
  ScrDyn *value = chunk ? chunk : ws_undef();
  ScrPromise *result = ws_tcontroller_perform_transform(t->controller, value);
  scr_dyn_release(value);
  ws_then(result, ws_write_fulfilled, ws_write_rejected, ws_retain(wc), false);
  scr_promise_release(result);
}

/* transformStreamSetBackpressure. */
static void ws_transform_set_backpressure(WsTransform *t, bool backpressure) {
  t->backpressure = backpressure;
  if (backpressure) {
    if (t->pull_pending) {
      t->pull_pending = false;
      ws_queue_microtask(ws_pull_fulfilled, ws_retain(t->readable->controller));
    }
  } else if (t->pending_write_parked) {
    ws_queue_microtask(ws_transform_write_continuation, ws_retain(t));
  }
}

static void ws_transform_unblock_write(WsTransform *t) {
  if (t->backpressure) ws_transform_set_backpressure(t, false);
}

static void ws_transform_error_writable_and_unblock_write(WsTransform *t, ScrDyn *error) {
  ws_tcontroller_clear_algorithms(t->controller);
  ws_wcontroller_error_if_needed(t->writable->controller, error);
  ws_transform_unblock_write(t);
}

static void ws_transform_error(WsTransform *t, ScrDyn *error) {
  ws_rcontroller_error(t->readable->controller, error);
  ws_transform_error_writable_and_unblock_write(t, error);
}

/* transformStreamDefaultControllerEnqueue: false with the exception
 * pending. */
static bool ws_tcontroller_enqueue(WsTController *c, ScrDyn *chunk) {
  WsTransform *t = c->stream;
  WsRController *rc = t->readable->controller;
  if (!ws_rcontroller_can_close_or_enqueue(rc)) {
    ws_state_error("Unable to enqueue");
    return false;
  }
  if (!ws_rcontroller_enqueue(rc, chunk)) {
    ScrDyn *error = ws_take_pending();
    ws_transform_error_writable_and_unblock_write(t, error);
    scr_dyn_release(error);
    scr_dyn_throw(ws_or_undef(t->readable->stored_error));
    return false;
  }
  bool backpressure = !ws_rcontroller_should_call_pull(rc);
  if (backpressure != t->backpressure) ws_transform_set_backpressure(t, true);
  return true;
}

static void ws_tcontroller_terminate(WsTController *c) {
  WsTransform *t = c->stream;
  ws_retain(t);
  ws_rcontroller_close(t->readable->controller);
  ScrDyn *error = ws_state_error_value("TransformStream has been terminated");
  ws_transform_error_writable_and_unblock_write(t, error);
  scr_dyn_release(error);
  ws_release(t);
}

/* The perform-transform rejection step: errors the stream, then rethrows
 * so the derived promise rejects with the error. */
static void ws_perform_transform_rejected(void *ctx, ScrDyn *error) {
  WsTController *c = ctx;
  ws_transform_error(c->stream, error);
  scr_dyn_throw(scr_dyn_retain(error));
}

/* transformStreamDefaultControllerPerformTransform: +1 promise. */
static ScrPromise *ws_tcontroller_perform_transform(WsTController *c, ScrDyn *chunk) {
  if (c->algorithms_cleared) return scr_promise_retain(ws_resolved_singleton());
  ScrDyn *result;
  if (c->transform_fn) {
    ScrDyn *controller = ws_tcontroller_box(c);
    ScrDyn *transform = scr_dyn_retain(c->transform_fn);
    ScrDyn *transformer = scr_dyn_retain(c->transformer);
    ScrDyn *args[2] = {chunk, controller};
    result = ws_call(transform, transformer, args, 2, "transformer.transform");
    scr_dyn_release(transform);
    scr_dyn_release(transformer);
    scr_dyn_release(controller);
  } else {
    /* defaultTransformAlgorithm */
    result = ws_tcontroller_enqueue(c, chunk) ? ws_undef() : NULL;
  }
  ScrPromise *p;
  if (!result) {
    p = ws_promise_rejected_pending();
  } else if (!ws_is_object(result)) {
    p = scr_promise_retain(ws_resolved_singleton());
  } else {
    p = ws_promise_resolve(result);
    if (!p) p = ws_promise_rejected_pending();
  }
  if (result) scr_dyn_release(result);
  ScrPromise *derived = ws_then(p, NULL, ws_perform_transform_rejected, ws_retain(c), true);
  scr_promise_release(p);
  return derived;
}

/* The steps the sink close, sink abort and source cancel algorithms run on
 * their callback's promise. */
typedef enum { WS_FINISH_CLOSE, WS_FINISH_ABORT, WS_FINISH_CANCEL } WsFinishKind;

typedef struct WsFinish {
  WsObj obj;
  WsTransform *stream;
  ScrPromise *finish; /* +1 */
  ScrDyn *reason;     /* +1, the abort or cancel reason */
  WsFinishKind kind;
} WsFinish;

static void ws_finish_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsFinish *f = obj;
  ws_visit(f->stream, visit, ctx);
  ws_visit(f->finish, visit, ctx);
  ws_visit(f->reason, visit, ctx);
}

static void ws_finish_drop(void *obj, bool gc) {
  WsFinish *f = obj;
  ws_drop_obj(f->stream, gc);
  ws_drop_promise(f->finish, gc);
  ws_drop_dyn(f->reason, gc);
}

static const WsObjType ws_finish_type = {ws_finish_trace, ws_finish_drop};

static void ws_finish_fulfilled(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsFinish *f = ctx;
  WsTransform *t = f->stream;
  if (f->kind == WS_FINISH_CANCEL) {
    WsWritable *w = t->writable;
    if (w->state == WS_W_ERRORED) {
      ws_promise_reject_with(f->finish, w->stored_error);
      return;
    }
    ws_wcontroller_error_if_needed(w->controller, f->reason);
    ws_transform_unblock_write(t);
    ws_promise_fulfill_undefined(f->finish);
    return;
  }
  WsReadable *r = t->readable;
  if (r->state == WS_STATE_ERRORED) {
    ws_promise_reject_with(f->finish, r->stored_error);
    return;
  }
  if (f->kind == WS_FINISH_CLOSE) ws_rcontroller_close(r->controller);
  else ws_rcontroller_error(r->controller, f->reason);
  ws_promise_fulfill_undefined(f->finish);
}

static void ws_finish_rejected(void *ctx, ScrDyn *error) {
  WsFinish *f = ctx;
  WsTransform *t = f->stream;
  if (f->kind == WS_FINISH_CANCEL) {
    ws_wcontroller_error_if_needed(t->writable->controller, error);
    ws_transform_unblock_write(t);
  } else {
    ws_rcontroller_error(t->readable->controller, error);
  }
  ws_reject(f->finish, error);
}

/* A transformer callback wrapped by createPromiseCallback1Param, or the
 * nonOp default: +1 promise. */
static ScrPromise *ws_tcontroller_callback(WsTController *c, ScrDyn *fn, ScrDyn *arg, const char *what) {
  if (!fn) return ws_promise_resolved_undefined();
  ScrDyn *callee = scr_dyn_retain(fn);
  ScrDyn *transformer = scr_dyn_retain(c->transformer);
  ScrDyn *r = ws_call(callee, transformer, &arg, 1, what);
  scr_dyn_release(callee);
  scr_dyn_release(transformer);
  if (!r) return ws_promise_rejected_pending();
  ScrPromise *p = ws_promise_resolving(r);
  scr_dyn_release(r);
  return p;
}

/* The finish promise of the transform's close, abort or cancel: +1. */
static ScrPromise *ws_transform_finish(WsTransform *t, WsFinishKind kind, ScrDyn *reason) {
  WsTController *c = t->controller;
  if (c->finish_promise) return scr_promise_retain(c->finish_promise);
  c->finish_promise = scr_promise_new();
  ScrPromise *callback;
  if (kind == WS_FINISH_CLOSE) {
    ScrDyn *controller = ws_tcontroller_box(c);
    callback = ws_tcontroller_callback(c, c->flush_fn, controller, "transformer.flush");
    scr_dyn_release(controller);
  } else {
    ScrDyn *arg = ws_or_undef(reason);
    callback = ws_tcontroller_callback(c, c->cancel_fn, arg, "transformer.cancel");
    scr_dyn_release(arg);
  }
  if (kind != WS_FINISH_CANCEL && c->native_resume != NULL && c->cancel_fn != NULL &&
      c->native_finish_cancel == NULL) {
    c->native_finish_cancel = scr_dyn_retain(c->cancel_fn);
    c->native_finish_transformer = scr_dyn_retain(c->transformer);
  }
  ws_tcontroller_clear_algorithms(c);
  WsFinish *f = ws_obj_new(sizeof *f, &ws_finish_type);
  f->stream = ws_retain(t);
  f->finish = scr_promise_retain(c->finish_promise);
  f->reason = ws_or_undef(reason);
  f->kind = kind;
  ws_then(callback, ws_finish_fulfilled, ws_finish_rejected, f, false);
  scr_promise_release(callback);
  return scr_promise_retain(c->finish_promise);
}

/* The writable side's algorithms. */
static ScrDyn *ws_transform_sink_write(void *ctx, WsWController *wc, ScrDyn *chunk) {
  (void)wc;
  WsTransform *t = ctx;
  if (t->backpressure) {
    t->pending_write_parked = true;
    t->pending_write_chunk = scr_dyn_retain(chunk);
    return WS_PARKED;
  }
  return ws_promise_box(ws_tcontroller_perform_transform(t->controller, chunk));
}

static ScrPromise *ws_transform_sink_close(void *ctx, WsWController *wc) {
  (void)wc;
  return ws_transform_finish(ctx, WS_FINISH_CLOSE, NULL);
}

/* `async function transformStreamDefaultSinkAbortAlgorithm`: the result
 * adopts the finish promise. */
static ScrPromise *ws_transform_sink_abort(void *ctx, WsWController *wc, ScrDyn *reason) {
  (void)wc;
  ScrPromise *finish = ws_transform_finish(ctx, WS_FINISH_ABORT, reason);
  ScrDyn *box = ws_promise_box(finish);
  ScrPromise *result = ws_promise_resolving(box);
  scr_dyn_release(box);
  return result;
}

static const WsSinkOps ws_transform_sink_ops = {ws_transform_sink_write, ws_transform_sink_close,
                                                ws_transform_sink_abort};

/* The readable side's algorithms. */
static ScrDyn *ws_transform_source_pull(void *ctx, WsRController *rc) {
  (void)rc;
  WsTransform *t = ctx;
  ws_transform_set_backpressure(t, false);
  t->pull_pending = true;
  /* A native transformer produces its output as the reader asks for it:
   * the pull is the moment it may enqueue the next chunk. The hook says
   * whether the pull must stay parked: only a request it could not satisfy
   * waits, and the next write or pull settles that pull. */
  WsTController *c = t->controller;
  if (c && c->native_resume) {
    bool wait = c->native_resume(c->native_resume_state);
    if (!wait) {
      /* Answered: the machinery settles this pull the way it settles any
       * synchronously answered algorithm result. An enqueue during the
       * resume may already have settled it (backpressure crossed the
       * high-water mark); then stay parked. */
      if (!t->pull_pending) return WS_PARKED;
      t->pull_pending = false;
      return ws_undef();
    }
  }
  return WS_PARKED;
}

static ScrPromise *ws_transform_source_cancel(void *ctx, WsRController *rc, ScrDyn *reason) {
  (void)rc;
  WsTransform *t = ctx;
  WsTController *c = t->controller;
  /* A readable cancelled while a native flush waits for its pulls never
   * pulls again: run the transformer's cancel algorithm now so it releases
   * the engine and settles the pending flush (the close promise rejects
   * with this reason, as Node's does), and let the cancellation itself
   * resolve. A user transformer keeps the generic path (the spec reuses the
   * finish promise). */
  if (c->finish_promise != NULL && c->native_finish_cancel != NULL) {
    ScrDyn *arg = ws_or_undef(reason);
    ScrDyn *ignored = ws_call(c->native_finish_cancel, c->native_finish_transformer, &arg, 1,
                              "transformer.cancel");
    scr_dyn_release(arg);
    if (ignored) scr_dyn_release(ignored);
    return ws_promise_resolved_undefined();
  }
  return ws_transform_finish(ctx, WS_FINISH_CANCEL, reason);
}

static const WsSourceOps ws_transform_source_ops = {ws_transform_source_pull, ws_transform_source_cancel};

/* `start` called through FunctionPrototypeCall: a value that is not
 * callable throws its TypeError. */
static void ws_function_call_error(void) {
  static const char message[] = "FunctionPrototypeCall is not a function";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
}

/* new TransformStream(transformer, writableStrategy, readableStrategy):
 * +1 handle, or NULL with the exception pending. */
static ScrDyn *ws_transform_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *transformer = argc > 0 && args[0]->kind != SCR_DYN_UNDEF ? args[0] : NULL;
  ScrDyn *wstrategy = argc > 1 && args[1]->kind != SCR_DYN_UNDEF ? args[1] : NULL;
  ScrDyn *rstrategy = argc > 2 && args[2]->kind != SCR_DYN_UNDEF ? args[2] : NULL;
  ScrDyn *empty = NULL;
  if (!transformer || !wstrategy || !rstrategy) empty = scr_dyn_new_obj();
  if (!transformer) transformer = empty;
  if (!wstrategy) wstrategy = empty;
  if (!rstrategy) rstrategy = empty;
  ScrDyn *result = NULL;
  ScrDyn *rtype = NULL, *wtype = NULL, *start = NULL, *rhwm = NULL, *rsize = NULL, *whwm = NULL, *wsize = NULL;
  ScrDyn *transform = NULL, *flush = NULL, *cancel = NULL;
  if (!ws_validate_object(transformer, "transformer", false) ||
      !ws_validate_object(wstrategy, "writableStrategy", true) ||
      !ws_validate_object(rstrategy, "readableStrategy", true))
    goto done;
  if (!(rtype = ws_get(transformer, "readableType"))) goto done;
  if (!(wtype = ws_get(transformer, "writableType"))) goto done;
  if (!(start = ws_get(transformer, "start"))) goto done;
  if (rtype->kind != SCR_DYN_UNDEF) {
    ws_range_arg_value("transformer.readableType", rtype);
    goto done;
  }
  if (wtype->kind != SCR_DYN_UNDEF) {
    ws_range_arg_value("transformer.writableType", wtype);
    goto done;
  }
  if (!(rhwm = ws_get(rstrategy, "highWaterMark"))) goto done;
  if (!(rsize = ws_get(rstrategy, "size"))) goto done;
  if (!(whwm = ws_get(wstrategy, "highWaterMark"))) goto done;
  if (!(wsize = ws_get(wstrategy, "size"))) goto done;
  double readable_hwm, writable_hwm;
  if (!ws_extract_high_water_mark(rhwm, 0, &readable_hwm)) goto done;
  if (rsize->kind != SCR_DYN_UNDEF && !ws_validate_function(rsize, "strategy.size")) goto done;
  if (!ws_extract_high_water_mark(whwm, 1, &writable_hwm)) goto done;
  if (wsize->kind != SCR_DYN_UNDEF && !ws_validate_function(wsize, "strategy.size")) goto done;
  ws_install();
  WsTransform *t = ws_obj_new(sizeof *t, &ws_transform_type);
  ScrPromise *start_promise = scr_promise_new();
  ScrDyn *start_box = scr_dyn_new_promise(start_promise);
  /* initializeTransformStream: the writable side first. */
  t->writable = ws_writable_alloc();
  WsWController *wc = ws_writable_attach(t->writable, writable_hwm);
  wc->native = &ws_transform_sink_ops;
  wc->native_ctx = ws_retain(t);
  if (wsize->kind != SCR_DYN_UNDEF) wc->size_fn = scr_dyn_retain(wsize);
  ws_wcontroller_started_with(wc, start_box);
  t->readable = ws_readable_alloc();
  WsRController *rc = ws_rcontroller_attach(t->readable, readable_hwm, false);
  rc->native = &ws_transform_source_ops;
  rc->native_ctx = ws_retain(t);
  if (rsize->kind != SCR_DYN_UNDEF) rc->size_fn = scr_dyn_retain(rsize);
  ws_rcontroller_started_with(rc, start_box);
  scr_dyn_release(start_box);
  ws_transform_set_backpressure(t, true);
  /* setupTransformStreamDefaultControllerFromTransformer */
  WsTController *c = ws_obj_new(sizeof *c, &ws_tcontroller_type);
  c->stream = ws_retain(t);
  t->controller = c; /* the stream's reference */
  bool ok = (transform = ws_get(transformer, "transform")) && (flush = ws_get(transformer, "flush")) &&
            (cancel = ws_get(transformer, "cancel"));
  if (ok && scr_dyn_truthy(transform)) ok = ws_validate_function(transform, "transformer.transform");
  if (ok && scr_dyn_truthy(flush)) ok = ws_validate_function(flush, "transformer.flush");
  if (ok && scr_dyn_truthy(cancel)) ok = ws_validate_function(cancel, "transformer.cancel");
  if (!ok) {
    scr_promise_release(start_promise);
    ws_release(t);
    goto done;
  }
  c->transformer = scr_dyn_retain(transformer);
  if (scr_dyn_truthy(transform)) c->transform_fn = scr_dyn_retain(transform);
  if (scr_dyn_truthy(flush)) c->flush_fn = scr_dyn_retain(flush);
  if (scr_dyn_truthy(cancel)) c->cancel_fn = scr_dyn_retain(cancel);
  if (start->kind != SCR_DYN_UNDEF) {
    if (!scr_dyn_is_callable(start)) {
      ws_function_call_error();
      scr_promise_release(start_promise);
      ws_release(t);
      goto done;
    }
    ScrDyn *controller = ws_tcontroller_box(c);
    ScrDyn *value = ws_call(start, transformer, &controller, 1, "transformer.start");
    scr_dyn_release(controller);
    if (!value) {
      scr_promise_release(start_promise);
      ws_release(t);
      goto done;
    }
    /* startPromise.resolve(result): a thenable result adopts through its
     * resolve job, so both sides start when it settles. */
    scr_dyn_promise_resolve_with(start_promise, value);
    scr_dyn_release(value);
  } else {
    ws_promise_fulfill_undefined(start_promise);
  }
  scr_promise_release(start_promise);
  result = ws_transform_box(t);
  ws_release(t);
done:
  if (empty) scr_dyn_release(empty);
  ScrDyn *gets[] = {rtype, wtype, start, rhwm, rsize, whwm, wsize, transform, flush, cancel};
  for (size_t i = 0; i < sizeof gets / sizeof gets[0]; i++)
    if (gets[i]) scr_dyn_release(gets[i]);
  return result;
}

/* ── pipeTo (readableStreamPipeTo) ────────────────────────────────── */

/* writableStreamDefaultWriterWriteWithRequest: the pipe's write of one
 * chunk, tracked by its shared request; a write that cannot proceed
 * latches the failure on it. */
static void ws_writer_write_with_tracker(WsWriter *w, ScrDyn *chunk, WsPipe *tracker);

/* writableStreamDefaultWriterCloseWithErrorPropagation: +1 promise. */
static ScrPromise *ws_writer_close_with_error_propagation(WsWriter *w) {
  WsWritable *s = w->stream;
  if (s->close_queued_or_inflight || s->state == WS_W_CLOSED) return ws_promise_resolved_undefined();
  if (s->state == WS_W_ERRORED) return ws_promise_rejected_with(s->stored_error);
  return ws_writable_close(s);
}

typedef enum {
  WS_PIPE_ABORT_DEST,
  WS_PIPE_CANCEL_SOURCE,
  WS_PIPE_CLOSE_DEST,
  WS_PIPE_SIGNAL,
} WsPipeAction;

struct WsPipe {
  WsObj obj;
  WsReadable *source;
  WsWritable *dest;
  WsReader *reader;
  WsWriter *writer;
  bool prevent_close, prevent_abort, prevent_cancel;
  ScrDyn *signal;     /* +1, or NULL */
  ScrDyn *disposable; /* +1: the abort listener's dispose */
  bool shutting_down;
  ScrPromise *promise; /* the pipeTo result, +1 */
  /* The shared write request. */
  size_t pending;
  bool failed;
  ScrDyn *failure;   /* +1 */
  ScrPromise *stall; /* +1 while armed */
  ScrDyn *pending_chunk;
  ScrPromise *ready_promise; /* the ready hook's forever-pending promise */
  /* The shutdown in progress. */
  WsPipeAction action;
  bool rejected;
  ScrDyn *original_error; /* +1, or NULL for undefined */
  ScrDyn *action_error;   /* the action's argument (+1) */
};

static void ws_pipe_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsPipe *p = obj;
  ws_visit(p->source, visit, ctx);
  ws_visit(p->dest, visit, ctx);
  ws_visit(p->reader, visit, ctx);
  ws_visit(p->writer, visit, ctx);
  ws_visit(p->signal, visit, ctx);
  ws_visit(p->disposable, visit, ctx);
  ws_visit(p->promise, visit, ctx);
  ws_visit(p->failure, visit, ctx);
  ws_visit(p->stall, visit, ctx);
  ws_visit(p->pending_chunk, visit, ctx);
  ws_visit(p->ready_promise, visit, ctx);
  ws_visit(p->original_error, visit, ctx);
  ws_visit(p->action_error, visit, ctx);
}

static void ws_pipe_drop(void *obj, bool gc) {
  WsPipe *p = obj;
  ws_drop_obj(p->source, gc);
  ws_drop_obj(p->dest, gc);
  ws_drop_obj(p->reader, gc);
  ws_drop_obj(p->writer, gc);
  ws_drop_dyn(p->signal, gc);
  ws_drop_dyn(p->disposable, gc);
  ws_drop_promise(p->promise, gc);
  ws_drop_dyn(p->failure, gc);
  ws_drop_promise(p->stall, gc);
  ws_drop_dyn(p->pending_chunk, gc);
  ws_drop_promise(p->ready_promise, gc);
  ws_drop_dyn(p->original_error, gc);
  ws_drop_dyn(p->action_error, gc);
}

static const WsObjType ws_pipe_type = {ws_pipe_trace, ws_pipe_drop};

static void ws_pipe_tracker_resolve(WsPipe *p) {
  if (--p->pending == 0 && p->stall) {
    ScrPromise *stall = p->stall;
    p->stall = NULL;
    if (p->failed) ws_reject(stall, p->failure);
    else ws_promise_fulfill_undefined(stall);
    scr_promise_release(stall);
  }
}

static void ws_pipe_tracker_reject(WsPipe *p, ScrDyn *error) {
  p->pending--;
  p->failed = true;
  if (p->failure) scr_dyn_release(p->failure);
  p->failure = scr_dyn_retain(error);
  if (p->stall) {
    ScrPromise *stall = p->stall;
    p->stall = NULL;
    ws_reject(stall, error);
    scr_promise_release(stall);
  }
}

static void ws_writer_write_with_tracker(WsWriter *w, ScrDyn *chunk, WsPipe *tracker) {
  WsWritable *s = w->stream;
  ws_retain(s);
  WsWController *c = s->controller;
  ScrDyn *size = ws_wcontroller_chunk_size(c, chunk);
  ScrDyn *failure = NULL;
  if (s != w->stream) failure = ws_state_error_value("Mismatched WritableStreams");
  else if (s->state == WS_W_ERRORED) failure = ws_or_undef(s->stored_error);
  else if (s->close_queued_or_inflight || s->state == WS_W_CLOSED)
    failure = ws_state_error_value("WritableStream is closed");
  else if (s->state == WS_W_ERRORING) failure = ws_or_undef(s->stored_error);
  if (failure) {
    tracker->failed = true;
    if (tracker->failure) scr_dyn_release(tracker->failure);
    tracker->failure = failure;
  } else {
    ws_requests_push(s, (WsWriteRequest){NULL, ws_retain(tracker)});
    tracker->pending++;
    ws_wcontroller_write(c, chunk, size);
  }
  if (size) scr_dyn_release(size);
  ws_release(s);
}

static void ws_pipe_finalize(WsPipe *p, bool rejected, ScrDyn *error) {
  ws_retain(p);
  if (p->writer->stream) ws_writer_release_lock(p->writer);
  if (p->reader->stream) ws_reader_generic_release(p->reader);
  if (p->disposable) {
    ScrDyn *dispose = p->disposable;
    p->disposable = NULL;
    ScrDyn *r = scr_dyn_call(dispose, NULL, 0, "[Symbol.dispose]");
    if (r) scr_dyn_release(r);
    else if (scr_exc_pending()) scr_exc_clear();
    scr_dyn_release(dispose);
  }
  if (rejected) ws_promise_reject_with(p->promise, error);
  else ws_promise_fulfill_undefined(p->promise);
  ws_release(p);
}

static void ws_pipe_finalize_original(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsPipe *p = ctx;
  ws_pipe_finalize(p, p->rejected, p->original_error);
}

static void ws_pipe_finalize_error(void *ctx, ScrDyn *error) { ws_pipe_finalize(ctx, true, error); }

/* waitForPendingWrites: +1 promise. */
static ScrPromise *ws_pipe_wait_for_pending_writes(WsPipe *p) {
  if (p->pending == 0) return p->failed ? ws_promise_rejected_with(p->failure) : ws_promise_resolved_undefined();
  if (p->stall) scr_promise_release(p->stall);
  p->stall = scr_promise_new();
  return scr_promise_retain(p->stall);
}

/* Promise.all over the abort algorithm's actions, through the primordial
 * SafePromiseAll: each entry resolves a promise of its own, and the
 * combined result settles a promise the caller's then observes. */
typedef struct WsPipeAll {
  WsObj obj;
  ScrPromise *all; /* +1 */
  size_t remaining;
  bool settled;
} WsPipeAll;

static void ws_pipe_all_trace(void *obj, ScrTraceVisit visit, void *ctx) { ws_visit(((WsPipeAll *)obj)->all, visit, ctx); }

static void ws_pipe_all_drop(void *obj, bool gc) { ws_drop_promise(((WsPipeAll *)obj)->all, gc); }

static const WsObjType ws_pipe_all_type = {ws_pipe_all_trace, ws_pipe_all_drop};

static void ws_pipe_all_fulfilled(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsPipeAll *a = ctx;
  if (a->settled || --a->remaining != 0) return;
  a->settled = true;
  ws_promise_fulfill_undefined(a->all);
}

static void ws_pipe_all_rejected(void *ctx, ScrDyn *error) {
  WsPipeAll *a = ctx;
  if (a->settled) return;
  a->settled = true;
  ws_reject(a->all, error);
}

/* The shutdown action's promise: +1. */
static ScrPromise *ws_pipe_run_action(WsPipe *p) {
  ScrDyn *error = p->action_error;
  switch (p->action) {
  case WS_PIPE_ABORT_DEST: return ws_writable_abort(p->dest, error);
  case WS_PIPE_CANCEL_SOURCE: return ws_readable_cancel(p->source, error);
  case WS_PIPE_CLOSE_DEST: return ws_writer_close_with_error_propagation(p->writer);
  case WS_PIPE_SIGNAL: break;
  }
  ScrPromise *entries[2];
  size_t n = 0;
  if (!p->prevent_abort)
    entries[n++] = p->dest->state == WS_W_WRITABLE ? ws_writable_abort(p->dest, error) : ws_promise_resolved_undefined();
  if (!p->prevent_cancel)
    entries[n++] = p->source->state == WS_STATE_READABLE ? ws_readable_cancel(p->source, error)
                                                          : ws_promise_resolved_undefined();
  WsPipeAll *a = ws_obj_new(sizeof *a, &ws_pipe_all_type);
  a->all = scr_promise_new();
  a->remaining = n;
  if (n == 0) {
    a->settled = true;
    ws_promise_fulfill_undefined(a->all);
  }
  for (size_t i = 0; i < n; i++) {
    ScrDyn *box = ws_promise_box(entries[i]);
    ScrPromise *own = ws_promise_resolving(box);
    scr_dyn_release(box);
    ws_then(own, ws_pipe_all_fulfilled, ws_pipe_all_rejected, ws_retain(a), false);
    scr_promise_release(own);
  }
  ScrPromise *result = ws_then_void(a->all);
  ws_release(a);
  return result;
}

static void ws_pipe_complete(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsPipe *p = ctx;
  ScrPromise *action = ws_pipe_run_action(p);
  ws_then(action, ws_pipe_finalize_original, ws_pipe_finalize_error, ws_retain(p), false);
  scr_promise_release(action);
}

static void ws_pipe_shutdown_with_action(WsPipe *p, WsPipeAction action, bool rejected, ScrDyn *original_error,
                                         ScrDyn *action_error) {
  if (p->shutting_down) return;
  p->shutting_down = true;
  p->action = action;
  p->rejected = rejected;
  p->original_error = original_error ? scr_dyn_retain(original_error) : NULL;
  p->action_error = ws_or_undef(action_error);
  if (p->dest->state == WS_W_WRITABLE && !p->dest->close_queued_or_inflight) {
    ScrPromise *wait = ws_pipe_wait_for_pending_writes(p);
    ws_then(wait, ws_pipe_complete, ws_pipe_finalize_error, ws_retain(p), false);
    scr_promise_release(wait);
    return;
  }
  ws_pipe_complete(p, NULL);
}

static void ws_pipe_shutdown(WsPipe *p, bool rejected, ScrDyn *error) {
  if (p->shutting_down) return;
  p->shutting_down = true;
  p->rejected = rejected;
  p->original_error = error ? scr_dyn_retain(error) : NULL;
  if (p->dest->state == WS_W_WRITABLE && !p->dest->close_queued_or_inflight) {
    ScrPromise *wait = ws_pipe_wait_for_pending_writes(p);
    ws_then(wait, ws_pipe_finalize_original, ws_pipe_finalize_error, ws_retain(p), false);
    scr_promise_release(wait);
    return;
  }
  ws_pipe_finalize(p, rejected, error);
}

static void ws_pipe_abort_algorithm(WsPipe *p) {
  ScrDyn *error = ws_get(p->signal, "reason");
  if (!error) {
    error = ws_take_pending();
  }
  ws_pipe_shutdown_with_action(p, WS_PIPE_SIGNAL, true, error, error);
  scr_dyn_release(error);
}

static void ws_pipe_pump(WsPipe *p);

static void ws_pipe_pump_hook(void *ctx) { ws_pipe_pump(ctx); }

static void ws_pipe_pump_step(void *ctx, ScrDyn *unused) {
  (void)unused;
  ws_pipe_pump(ctx);
}

static void ws_pipe_park_on_ready(WsPipe *p) {
  if (!p->ready_promise) p->ready_promise = scr_promise_new();
  WsRecord *ready = &p->writer->ready;
  ws_record_set(ready, scr_promise_retain(p->ready_promise), true);
  ready->hook = ws_pipe_pump_hook;
  ready->hook_ctx = p;
}

static void ws_pipe_forward_chunk(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsPipe *p = ctx;
  ScrDyn *chunk = p->pending_chunk;
  p->pending_chunk = NULL;
  ws_writer_write_with_tracker(p->writer, chunk, p);
  scr_dyn_release(chunk);
  ws_pipe_pump(p);
}

static void ws_pipe_read_chunk(WsReadRequest *q, ScrDyn *chunk) {
  WsPipe *p = q->ctx;
  if (p->pending_chunk) scr_dyn_release(p->pending_chunk);
  p->pending_chunk = scr_dyn_retain(chunk);
  ws_queue_microtask(ws_pipe_forward_chunk, p); /* the request's reference moves */
  free(q);
}

static void ws_pipe_read_done(WsReadRequest *q) {
  ws_release(q->ctx);
  free(q);
}

static void ws_pipe_read_error(WsReadRequest *q, ScrDyn *error) {
  (void)error;
  ws_pipe_read_done(q);
}

static const WsReadRequestOps ws_pipe_read_ops = {ws_pipe_read_chunk, ws_pipe_read_done, ws_pipe_read_error};

static void ws_pipe_pump(WsPipe *p) {
  if (p->shutting_down) return;
  WsWritable *dest = p->dest;
  if (dest->backpressure) {
    ws_pipe_park_on_ready(p);
    return;
  }
  WsReadable *source = p->source;
  WsRController *c = source->controller;
  if (source->state == WS_STATE_READABLE && c->queue.length > 0) {
    ws_retain(p);
    while (c->queue.length > 0) {
      if (p->shutting_down) {
        ws_release(p);
        return;
      }
      double size;
      ScrDyn *chunk = ws_queue_shift(&c->queue, &size);
      c->queue_total_size = fmax(0, c->queue_total_size - size);
      if (c->close_requested && !c->queue.length) {
        ws_rcontroller_clear_algorithms(c);
        ws_readable_close(source);
      }
      ws_writer_write_with_tracker(p->writer, chunk, p);
      scr_dyn_release(chunk);
      if (dest->backpressure) break;
      if (dest->state != WS_W_WRITABLE || dest->close_queued_or_inflight) break;
    }
    ws_rcontroller_call_pull_if_needed(c);
    if (source->state == WS_STATE_CLOSED) {
      ws_release(p);
      return;
    }
    if (dest->backpressure) {
      ws_pipe_park_on_ready(p);
      ws_release(p);
      return;
    }
    ws_queue_microtask(ws_pipe_pump_step, p); /* the reference moves */
    return;
  }
  WsReadRequest *q = ws_alloc(sizeof *q);
  q->ops = &ws_pipe_read_ops;
  q->ctx = ws_retain(p);
  ws_reader_read_request(p->reader, q);
}

/* The watchers on the reader's and writer's closed promises. */
static void ws_pipe_source_errored(void *ctx, ScrDyn *error) {
  WsPipe *p = ctx;
  if (!p->prevent_abort) ws_pipe_shutdown_with_action(p, WS_PIPE_ABORT_DEST, true, error, error);
  else ws_pipe_shutdown(p, true, error);
}

static void ws_pipe_dest_errored(void *ctx, ScrDyn *error) {
  WsPipe *p = ctx;
  if (!p->prevent_cancel) ws_pipe_shutdown_with_action(p, WS_PIPE_CANCEL_SOURCE, true, error, error);
  else ws_pipe_shutdown(p, true, error);
}

static void ws_pipe_source_closed(void *ctx, ScrDyn *unused) {
  (void)unused;
  WsPipe *p = ctx;
  if (!p->prevent_close) ws_pipe_shutdown_with_action(p, WS_PIPE_CLOSE_DEST, false, NULL, NULL);
  else ws_pipe_shutdown(p, false, NULL);
}

static void ws_pipe_ignore(void *ctx, ScrDyn *unused) {
  (void)ctx;
  (void)unused;
}

static ScrDyn *ws_pipe_abort_listener(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  WsPipe *p = scr_box_get_ref(closure->caps[0]);
  ws_pipe_abort_algorithm(p);
  ws_release(p);
  return ws_undef();
}

/* readableStreamPipeTo: +1 promise. The streams are unlocked. */
static ScrPromise *ws_readable_pipe_to(WsReadable *source, WsWritable *dest, bool prevent_close, bool prevent_abort,
                                       bool prevent_cancel, ScrDyn *signal) {
  WsReader *reader = ws_reader_new(source, false);
  if (!reader) return ws_promise_rejected_pending();
  WsWriter *writer = ws_writer_new(dest);
  if (!writer) {
    ws_release(reader);
    return ws_promise_rejected_pending();
  }
  source->disturbed = true;
  WsPipe *p = ws_obj_new(sizeof *p, &ws_pipe_type);
  p->source = ws_retain(source);
  p->dest = ws_retain(dest);
  p->reader = reader;
  p->writer = writer;
  p->prevent_close = prevent_close;
  p->prevent_abort = prevent_abort;
  p->prevent_cancel = prevent_cancel;
  p->promise = scr_promise_new();
  ScrPromise *result = scr_promise_retain(p->promise);
  if (signal) {
    p->signal = scr_dyn_retain(signal);
    ScrDyn *aborted = ws_get(signal, "aborted");
    bool is_aborted = aborted && scr_dyn_truthy(aborted);
    if (aborted) scr_dyn_release(aborted);
    else if (scr_exc_pending()) scr_exc_clear();
    if (is_aborted) {
      ws_pipe_abort_algorithm(p);
      ws_release(p);
      return result;
    }
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new_obj(ws_retain, ws_release, ws_obj_trace);
    scr_box_set_ref(closure->caps[0], ws_retain(p));
    ScrDyn *listener = scr_dyn_new_func(closure, ws_pipe_abort_listener, 0, "", "abortAlgorithm");
    p->disposable = scr_events_add_abort_listener(signal, listener);
    scr_dyn_release(listener);
    if (!p->disposable && scr_exc_pending()) scr_exc_clear();
  }
  ws_pipe_pump(p);
  if (source->state == WS_STATE_ERRORED) ws_pipe_source_errored(p, source->stored_error);
  else ws_then(ws_reader_closed_promise(reader), NULL, ws_pipe_source_errored, ws_retain(p), false);
  if (dest->state == WS_W_ERRORED) ws_pipe_dest_errored(p, dest->stored_error);
  else ws_then(ws_writer_closed_promise(writer), NULL, ws_pipe_dest_errored, ws_retain(p), false);
  if (source->state == WS_STATE_CLOSED) ws_pipe_source_closed(p, NULL);
  else ws_then(ws_reader_closed_promise(reader), ws_pipe_source_closed, ws_pipe_ignore, ws_retain(p), false);
  if (dest->close_queued_or_inflight || dest->state == WS_W_CLOSED) {
    ScrDyn *error = ws_state_error_value("Destination WritableStream is closed");
    if (!prevent_cancel) ws_pipe_shutdown_with_action(p, WS_PIPE_CANCEL_SOURCE, true, error, error);
    else ws_pipe_shutdown(p, true, error);
    scr_dyn_release(error);
  }
  ws_release(p);
  return result;
}

/* pipeTo(destination, options) and pipeThrough(transform, options): the
 * options read in Node's order, and the checks before the pipe starts.
 * false with the exception pending. */
static bool ws_pipe_options(ScrDyn *options, bool *prevent_close, bool *prevent_abort, bool *prevent_cancel,
                            ScrDyn **signal_out) {
  *signal_out = NULL;
  if (!ws_validate_object(options, "options", true)) return false;
  ScrDyn *abort = ws_get(options, "preventAbort");
  if (!abort) return false;
  ScrDyn *cancel = ws_get(options, "preventCancel");
  if (!cancel) {
    scr_dyn_release(abort);
    return false;
  }
  ScrDyn *close = ws_get(options, "preventClose");
  if (!close) {
    scr_dyn_release(abort);
    scr_dyn_release(cancel);
    return false;
  }
  ScrDyn *signal = ws_get(options, "signal");
  *prevent_abort = scr_dyn_truthy(abort);
  *prevent_cancel = scr_dyn_truthy(cancel);
  *prevent_close = scr_dyn_truthy(close);
  scr_dyn_release(abort);
  scr_dyn_release(cancel);
  scr_dyn_release(close);
  if (!signal) return false;
  if (signal->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(signal);
    return true;
  }
  /* validateAbortSignal: an object with an `aborted` member. */
  bool valid = false;
  if (ws_is_object(signal)) {
    ScrStr *key = scr_str_new("aborted", 7);
    valid = scr_dyn_in(signal, key);
    scr_str_release(key);
    if (scr_exc_pending()) {
      scr_dyn_release(signal);
      return false;
    }
  }
  if (!valid) {
    scr_dyn_arg_type_fail("options.signal", "an instance of AbortSignal", signal);
    scr_dyn_release(signal);
    return false;
  }
  *signal_out = signal;
  return true;
}

/* ── own properties ── */

/* An own property a program set on the state's object (+1), or NULL. */
static ScrDyn *ws_own_get(void *obj, const char *key, size_t len) {
  /* scr_dyn_handle_class_method reads methods through a handle without a
   * state. */
  if (!obj) return NULL;
  ScrDyn *own = ((WsObj *)obj)->own;
  ScrDyn *value = own ? scr_dyn_obj_get(own, key, len) : NULL;
  return value ? scr_dyn_retain(value) : NULL;
}

/* A method call that an own property of the name overrides: true with
 * *result set (+1, or NULL with the exception pending). */
static bool ws_own_invoke(void *obj, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                          const char *what, ScrDyn **result) {
  ScrDyn *fn = ws_own_get(obj, method, strlen(method));
  if (!fn) return false;
  if (!scr_dyn_is_callable(fn)) {
    scr_dyn_release(fn);
    char buf[256];
    int n = snprintf(buf, sizeof buf, "%s is not a function", what && *what ? what : method);
    scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
    *result = NULL;
    return true;
  }
  *result = ws_call(fn, self, args, argc, what);
  scr_dyn_release(fn);
  return true;
}

/* A write of a property on the state's object: an own property, except a
 * getter-only member of the class, which strict code cannot write. */
static bool ws_own_set(void *h, const char *key, size_t len, const ScrDyn *value) {
  WsObj *o = h;
  for (const ScrDynHandleAccessor *a = o->type->accessors; a && a->name; a++) {
    if (strlen(a->name) != len || memcmp(a->name, key, len) != 0) continue;
    char buf[256];
    int n = snprintf(buf, sizeof buf, "Cannot set property %.*s of #<%s> which has only a getter", (int)len, key,
                     o->type->cls);
    scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
    return true;
  }
  if (!o->own) o->own = scr_dyn_new_obj();
  scr_dyn_obj_set(o->own, key, len, scr_dyn_retain((ScrDyn *)value));
  return true;
}

/* ── the handle surfaces ───────────────────────────────────────────── */

static bool ws_name(const char *key, size_t len, const char *want) {
  return strlen(want) == len && memcmp(key, want, len) == 0;
}

/* A member call of a name that is no method of the class: the member's
 * value (an accessor such as a strategy's size), called with the handle as
 * its receiver; "<what> is not a function" when it is not callable. */
static ScrDyn *ws_invoke_member(ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                const char *what) {
  ScrStr *key = scr_str_new(method, strlen(method));
  ScrDyn *member = scr_dyn_handle_key_get(self, key);
  scr_str_release(key);
  if (!member) return NULL;
  if (!scr_dyn_is_callable(member)) {
    scr_dyn_release(member);
    char buf[256];
    int n = snprintf(buf, sizeof buf, "%s is not a function", what && *what ? what : method);
    scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
    return NULL;
  }
  ScrDyn *result = ws_call(member, self, args, argc, what);
  scr_dyn_release(member);
  return result;
}

static ScrDyn *ws_arg(ScrDyn *const *args, size_t argc, size_t i) {
  return i < argc ? args[i] : scr_dyn_undefined();
}

/* A member call on a handle (ScrDynHandleOps.invoke): an own property of
 * the name first, then the class's method (<name>_method). The class's
 * method values call <name>_method directly (ScrDynHandleClass's
 * method_invoke), so a wrapper an own property installs reaches it. */
#define WS_MEMBER_INVOKE(NAME)                                                                                 \
  static ScrDyn *NAME##_invoke(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, \
                               const char *what) {                                                            \
    ScrDyn *own_result;                                                                                        \
    if (ws_own_invoke(ptr, self, method, args, argc, what, &own_result)) return own_result;                   \
    return NAME##_method(ptr, self, method, args, argc, what);                                                 \
  }

static ScrDyn *ws_promise_box(ScrPromise *p) {
  ScrDyn *box = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return box;
}

static ScrDyn *ws_rejected_pending_box(void) { return ws_promise_box(ws_promise_rejected_pending()); }

/* ReadableStream */

/* setupReadableStreamBYOBReader's refusal: Node names the stream it got. */
static void ws_byte_stream_required(const WsReadable *s) {
  const char *state = s->state == WS_STATE_READABLE ? "readable" : s->state == WS_STATE_CLOSED ? "closed" : "errored";
  char buf[192];
  int n = snprintf(buf, sizeof buf,
                   "The argument 'stream' must be a byte stream. Received ReadableStream { locked: %s, state: '%s', supportsBYOB: false }",
                   ws_readable_locked((WsReadable *)s) ? "true" : "false", state);
  scr_throw_error_msg_code(SCR_ERR_TYPE, buf, (size_t)n, "ERR_INVALID_ARG_VALUE");
}

static ScrDyn *ws_readable_get_reader(WsReadable *s, ScrDyn *options) {
  if (!ws_validate_object(options, "options", true)) return NULL;
  ScrDyn *mode = ws_get(options, "mode");
  if (!mode) return NULL;
  bool byob = false;
  if (mode->kind != SCR_DYN_UNDEF) {
    ScrStr *text = scr_dyn_string_coerce_js(mode);
    if (!text) {
      scr_dyn_release(mode);
      return NULL;
    }
    byob = text->len == 4 && memcmp(text->data, "byob", 4) == 0;
    scr_str_release(text);
    if (!byob) {
      scr_dyn_arg_value_fail("options.mode", NULL, mode);
      scr_dyn_release(mode);
      return NULL;
    }
  }
  scr_dyn_release(mode);
  if (byob) {
    if (ws_readable_locked(s)) {
      ws_state_error("ReadableStream is locked");
      return NULL;
    }
    if (!s->controller->bytes) {
      ws_byte_stream_required(s);
      return NULL;
    }
  }
  WsReader *r = ws_reader_new(s, byob);
  if (!r) return NULL;
  ScrDyn *box = byob ? ws_byob_reader_box(r) : ws_reader_box(r);
  ws_reader_release(r);
  return box;
}

static ScrDyn *ws_readable_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                  const char *what) {
  (void)self;
  (void)what;
  WsReadable *s = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "cancel")) {
    if (ws_readable_locked(s)) {
      ScrDyn *error = ws_state_error_value("ReadableStream is locked");
      ScrPromise *p = ws_promise_rejected(error);
      scr_dyn_release(error);
      return ws_promise_box(p);
    }
    return ws_promise_box(ws_readable_cancel(s, ws_arg(args, argc, 0)));
  }
  if (ws_name(method, len, "getReader")) {
    ScrDyn *options = ws_arg(args, argc, 0);
    ScrDyn *empty = options->kind == SCR_DYN_UNDEF ? scr_dyn_new_obj() : NULL;
    ScrDyn *reader = ws_readable_get_reader(s, empty ? empty : options);
    if (empty) scr_dyn_release(empty);
    return reader;
  }
  if (ws_name(method, len, "tee")) {
    WsReadable *a, *b;
    if (!ws_readable_tee(s, &a, &b)) return NULL;
    ScrDyn *pair = scr_dyn_new_arr();
    scr_dyn_arr_push(pair, ws_stream_box(a));
    scr_dyn_arr_push(pair, ws_stream_box(b));
    ws_readable_release(a);
    ws_readable_release(b);
    return pair;
  }
  if (ws_name(method, len, "values")) {
    ScrDyn *options = ws_arg(args, argc, 0);
    ScrDyn *empty = options->kind == SCR_DYN_UNDEF ? scr_dyn_new_obj() : NULL;
    ScrDyn *iterator = ws_readable_values(s, empty ? empty : options);
    if (empty) scr_dyn_release(empty);
    return iterator;
  }
  if (ws_name(method, len, "pipeTo")) {
    ScrDyn *destination = ws_arg(args, argc, 0);
    WsWritable *dest = ws_writable_of(destination);
    if (!dest) {
      scr_dyn_arg_type_fail("transform.writable", "an instance of WritableStream", destination);
      return ws_rejected_pending_box();
    }
    ScrDyn *options = ws_arg(args, argc, 1);
    ScrDyn *empty = options->kind == SCR_DYN_UNDEF ? scr_dyn_new_obj() : NULL;
    bool prevent_close = false, prevent_abort = false, prevent_cancel = false;
    ScrDyn *signal;
    bool ok = ws_pipe_options(empty ? empty : options, &prevent_close, &prevent_abort, &prevent_cancel, &signal);
    if (empty) scr_dyn_release(empty);
    if (!ok) return ws_rejected_pending_box();
    ScrPromise *result;
    if (ws_readable_locked(s)) result = ws_promise_state_rejected("The ReadableStream is locked");
    else if (ws_writable_locked(dest)) result = ws_promise_state_rejected("The WritableStream is locked");
    else result = ws_readable_pipe_to(s, dest, prevent_close, prevent_abort, prevent_cancel, signal);
    if (signal) scr_dyn_release(signal);
    return ws_promise_box(result);
  }
  if (ws_name(method, len, "pipeThrough")) {
    ScrDyn *transform = ws_arg(args, argc, 0);
    ScrDyn *readable = ws_get(transform, "readable");
    if (!readable) return NULL;
    if (!ws_stream_of(readable)) {
      scr_dyn_arg_type_fail("transform.readable", "an instance of ReadableStream", readable);
      scr_dyn_release(readable);
      return NULL;
    }
    ScrDyn *writable = ws_get(transform, "writable");
    if (!writable) {
      scr_dyn_release(readable);
      return NULL;
    }
    WsWritable *dest = ws_writable_of(writable);
    if (!dest) {
      scr_dyn_arg_type_fail("transform.writable", "an instance of WritableStream", writable);
      scr_dyn_release(readable);
      scr_dyn_release(writable);
      return NULL;
    }
    ScrDyn *options = ws_arg(args, argc, 1);
    ScrDyn *empty = options->kind == SCR_DYN_UNDEF ? scr_dyn_new_obj() : NULL;
    bool prevent_close = false, prevent_abort = false, prevent_cancel = false;
    ScrDyn *signal = NULL;
    bool ok = ws_pipe_options(empty ? empty : options, &prevent_close, &prevent_abort, &prevent_cancel, &signal);
    if (empty) scr_dyn_release(empty);
    if (ok && ws_readable_locked(s)) {
      ws_state_error("The ReadableStream is locked");
      ok = false;
    } else if (ok && ws_writable_locked(dest)) {
      ws_state_error("The WritableStream is locked");
      ok = false;
    }
    if (ok) {
      ScrPromise *piped = ws_readable_pipe_to(s, dest, prevent_close, prevent_abort, prevent_cancel, signal);
      ws_set_handled(piped);
      scr_promise_release(piped);
    }
    if (signal) scr_dyn_release(signal);
    scr_dyn_release(writable);
    if (!ok) {
      scr_dyn_release(readable);
      return NULL;
    }
    return readable;
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_readable)

static ScrDyn *ws_readable_get(void *ptr, const char *key, size_t len) {
  WsReadable *s = ptr;
  if (ws_name(key, len, "locked")) return scr_dyn_new_bool(ws_readable_locked(s));
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_READABLE, ptr, key, len);
}

/* Symbol.asyncIterator is values. */
static ScrDyn *ws_readable_symbol_get(void *ptr, const ScrDyn *key) {
  (void)ptr;
  if (!scr_dyn_is_async_iterator_symbol(key)) return NULL;
  return scr_dyn_handle_class_method(SCR_DYNH_WS_READABLE, "values");
}

static ScrDyn *ws_rejected_value(void) { return ws_rejected_pending_box(); }

static const ScrDynHandleMethod ws_readable_methods[] = {
    {"cancel", 0, true, NULL}, {"getReader", 0, false, NULL}, {"pipeThrough", 1, false, NULL},
    {"pipeTo", 1, true, NULL}, {"tee", 0, false, NULL},       {"values", 0, false, NULL},
    {NULL, 0, false, NULL},
};


static const ScrDynHandleStatic ws_readable_statics[] = {{"from", 1, ws_readable_from_thunk}, {NULL, 0, NULL}};

static const char *const ws_readable_order[] = {"locked", "cancel", "getReader", "pipeThrough", "pipeTo",
                                                "tee",    "values", NULL};

static const ScrDynHandleClass ws_readable_class = {
    "ReadableStream", 0, ws_readable_construct, ws_readable_accessors, ws_readable_statics, ws_readable_order, ws_readable_method,
    .no_own_properties = true,
};

/* ReadableStreamDefaultReader */

static ScrDyn *ws_reader_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *stream = ws_arg(args, argc, 0);
  WsReadable *s = ws_stream_of(stream);
  if (!s) {
    scr_dyn_arg_type_fail("stream", "an instance of ReadableStream", stream);
    return NULL;
  }
  WsReader *r = ws_reader_new(s, false);
  if (!r) return NULL;
  ScrDyn *box = ws_reader_box(r);
  ws_reader_release(r);
  return box;
}

static ScrDyn *ws_reader_detached(void) {
  ScrDyn *error = ws_state_error_value("The reader is not attached to a stream");
  ScrPromise *p = ws_promise_rejected(error);
  scr_dyn_release(error);
  return ws_promise_box(p);
}

static ScrDyn *ws_reader_read(WsReader *r) {
  if (!r->stream) return ws_reader_detached();
  ScrDyn *chunk;
  if (ws_dequeue_fast(r->stream, &chunk)) {
    /* Node's fast path builds { done, value }; a read request { value, done } */
    ScrDyn *record = ws_iter_result(false, chunk);
    scr_dyn_release(chunk);
    ScrPromise *p = ws_promise_resolved(record);
    scr_dyn_release(record);
    return ws_promise_box(p);
  }
  if (r->stream->controller && r->stream->controller->bytes) return ws_bytes_read(r);
  WsReadRequest *q = ws_alloc(sizeof *q);
  q->ops = &ws_default_request_ops;
  q->promise = scr_promise_new();
  ScrPromise *result = scr_promise_retain(q->promise);
  ws_reader_read_request(r, q);
  return ws_promise_box(result);
}

static ScrDyn *ws_reader_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                const char *what) {
  (void)self;
  (void)what;
  WsReader *r = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "read")) return ws_reader_read(r);
  if (ws_name(method, len, "releaseLock")) {
    if (r->stream) ws_reader_release_lock(r);
    return ws_undef();
  }
  if (ws_name(method, len, "cancel")) {
    if (!r->stream) return ws_reader_detached();
    return ws_promise_box(ws_readable_cancel(r->stream, ws_arg(args, argc, 0)));
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_reader)

static ScrDyn *ws_reader_get(void *ptr, const char *key, size_t len) {
  WsReader *r = ptr;
  if (ws_name(key, len, "closed")) return scr_dyn_new_promise(ws_reader_closed_promise(r));
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_READER, ptr, key, len);
}

static const ScrDynHandleMethod ws_reader_methods[] = {
    {"read", 0, true, NULL}, {"releaseLock", 0, false, NULL}, {"cancel", 0, true, NULL}, {NULL, 0, false, NULL},
};


static const char *const ws_reader_order[] = {"read", "releaseLock", "closed", "cancel", NULL};

static const ScrDynHandleClass ws_reader_class = {
    "ReadableStreamDefaultReader", 1, ws_reader_construct, ws_reader_accessors, NULL, ws_reader_order, ws_reader_method,
    .no_own_properties = true,
};

/* ReadableStreamBYOBReader */

static ScrDyn *ws_byob_reader_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *stream = ws_arg(args, argc, 0);
  WsReadable *s = ws_stream_of(stream);
  if (!s) {
    scr_dyn_arg_type_fail("stream", "an instance of ReadableStream", stream);
    return NULL;
  }
  if (ws_readable_locked(s)) {
    ws_state_error("ReadableStream is locked");
    return NULL;
  }
  if (!s->controller->bytes) {
    ws_byte_stream_required(s);
    return NULL;
  }
  WsReader *r = ws_reader_new(s, true);
  if (!r) return NULL;
  ScrDyn *box = ws_byob_reader_box(r);
  ws_reader_release(r);
  return box;
}

static ScrDyn *ws_byob_reader_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                     const char *what) {
  (void)self;
  (void)what;
  WsReader *r = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "read")) return ws_byob_read(r, ws_arg(args, argc, 0), ws_arg(args, argc, 1));
  if (ws_name(method, len, "releaseLock")) {
    if (r->stream) ws_reader_release_lock(r);
    return ws_undef();
  }
  if (ws_name(method, len, "cancel")) {
    if (!r->stream) return ws_reader_detached();
    return ws_promise_box(ws_readable_cancel(r->stream, ws_arg(args, argc, 0)));
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_byob_reader)

static ScrDyn *ws_byob_reader_get(void *ptr, const char *key, size_t len) {
  WsReader *r = ptr;
  if (ws_name(key, len, "closed")) return scr_dyn_new_promise(ws_reader_closed_promise(r));
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_BYOB_READER, ptr, key, len);
}

static const ScrDynHandleMethod ws_byob_reader_methods[] = {
    {"read", 0, true, NULL}, {"releaseLock", 0, false, NULL}, {"cancel", 0, true, NULL}, {NULL, 0, false, NULL},
};

static const char *const ws_byob_reader_order[] = {"read", "releaseLock", "closed", "cancel", NULL};

static const ScrDynHandleClass ws_byob_reader_class = {
    "ReadableStreamBYOBReader", 1, ws_byob_reader_construct, ws_reader_accessors, NULL, ws_byob_reader_order,
    ws_byob_reader_method,
    .no_own_properties = true,
};

/* ReadableStreamDefaultController */

static ScrDyn *ws_rcontroller_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args,
                                     size_t argc, const char *what) {
  (void)self;
  (void)what;
  WsRController *c = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "close")) {
    if (!ws_rcontroller_can_close_or_enqueue(c)) {
      ws_rcontroller_closed_error(c);
      return NULL;
    }
    if (c->bytes) ws_bytes_close(c, true);
    else ws_rcontroller_close(c);
    return ws_undef();
  }
  if (ws_name(method, len, "enqueue")) {
    if (c->bytes) {
      if (!ws_bytes_enqueue(c, ws_arg(args, argc, 0))) return NULL;
      return ws_undef();
    }
    if (!ws_rcontroller_can_close_or_enqueue(c)) {
      ws_rcontroller_closed_error(c);
      return NULL;
    }
    if (!ws_rcontroller_enqueue(c, ws_arg(args, argc, 0))) return NULL;
    return ws_undef();
  }
  if (ws_name(method, len, "error")) {
    ws_rcontroller_error(c, ws_arg(args, argc, 0));
    return ws_undef();
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_rcontroller)

static ScrDyn *ws_rcontroller_get(void *ptr, const char *key, size_t len) {
  WsRController *c = ptr;
  if (ws_name(key, len, "desiredSize")) return ws_rcontroller_desired_size(c);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_RCONTROLLER, ptr, key, len);
}

/* The byte controller answers a byobRequest getter (null when no read is
 * waiting) on top of the default controller's members. */
static ScrDyn *ws_byob_controller_get(void *ptr, const char *key, size_t len) {
  WsRController *c = ptr;
  if (ws_name(key, len, "desiredSize")) return ws_rcontroller_desired_size(c);
  if (ws_name(key, len, "byobRequest"))
    return c->byob ? ws_byob_box(c->byob) : scr_dyn_new_null();
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_BYOB_CONTROLLER, ptr, key, len);
}

static const ScrDynHandleMethod ws_rcontroller_methods[] = {
    {"close", 0, false, NULL}, {"enqueue", 0, false, NULL}, {"error", 0, false, NULL}, {NULL, 0, false, NULL},
};


static const char *const ws_rcontroller_order[] = {"desiredSize", "close", "enqueue", "error", NULL};

static const ScrDynHandleClass ws_rcontroller_class = {
    "ReadableStreamDefaultController", 0, NULL, ws_rcontroller_accessors, NULL, ws_rcontroller_order, ws_rcontroller_method,
    .no_own_properties = true,
};

/* ReadableByteStreamController */

static const ScrDynHandleMethod ws_byob_controller_methods[] = {
    {"close", 0, false, NULL}, {"enqueue", 0, false, NULL}, {"error", 0, false, NULL}, {NULL, 0, false, NULL},
};

static const char *const ws_byob_controller_order[] = {"byobRequest", "desiredSize", "close", "enqueue", "error", NULL};

static const ScrDynHandleClass ws_byob_controller_class = {
    "ReadableByteStreamController", 0, NULL, ws_byob_controller_accessors, NULL, ws_byob_controller_order,
    ws_rcontroller_method,
    .no_own_properties = true,
};

/* ReadableStreamBYOBRequest */

static ScrDyn *ws_byob_request_view(WsByob *b) {
  WsRController *c = b->controller;
  WsPullInto *d = c ? c->into_head : NULL;
  if (!d) return scr_dyn_new_null();
  ScrBytes *window = ws_u8_window(d->view, d->filled, ws_pull_into_remaining(d));
  if (!window) return NULL;
  ScrDyn *value = scr_dyn_new_bytes(window);
  scr_bytes_release(window); /* the value holds its own reference */
  return value;
}

static ScrDyn *ws_byob_respond(WsByob *b, ScrDyn *value) {
  WsRController *c = b->controller;
  WsPullInto *d = c ? c->into_head : NULL;
  if (!d) {
    ws_state_error("This BYOB request has been invalidated");
    return NULL;
  }
  double written = scr_dyn_number_coerce(value);
  if (scr_exc_pending()) return NULL;
  size_t remaining = ws_pull_into_remaining(d);
  if (!(written > 0)) {
    scr_dyn_arg_value_fail("bytesWritten", NULL, value);
    return NULL;
  }
  if (written > (double)remaining) {
    ws_range_arg_value("bytesWritten", value);
    return NULL;
  }
  d->filled += (size_t)written;
  if (d->filled >= d->min) ws_bytes_commit(c);
  ws_rcontroller_call_pull_if_needed(c);
  return ws_undef();
}

/* ReadableByteStreamControllerRespondWithNewView: the new view starts exactly
 * where the read's fill stopped, and its bytes are that many more written
 * into the destination the read already holds. The read keeps its own view,
 * so a partial response leaves the rest of the destination for the responses
 * that follow. Node detaches a read's buffer when the read starts, so the view
 * can only be made over the same buffer there after the fact; this runtime
 * does not detach, and accepts exactly the views the specification allows. */
static ScrDyn *ws_byob_respond_with_new_view(WsByob *b, ScrDyn *value) {
  WsRController *c = b->controller;
  WsPullInto *d = c ? c->into_head : NULL;
  if (!d) {
    ws_state_error("This BYOB request has been invalidated");
    return NULL;
  }
  if (value->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail("view", "an instance of Buffer, TypedArray, or DataView", value);
    return NULL;
  }
  ScrBytes *view = value->v.bytes;
  size_t written = (size_t)scr_bytes_byte_len(view);
  if (!written) {
    ws_state_error("View is zero-length");
    return NULL;
  }
  ScrBytes *want_owner = d->view->backing ? d->view->backing : d->view;
  ScrBytes *got_owner = view->backing ? view->backing : view;
  double begin = (double)(d->view->data - want_owner->data);
  double want = begin + (double)d->filled;
  double got = (double)(view->data - got_owner->data);
  double end = begin + (double)scr_bytes_byte_len(d->view);
  if (got_owner != want_owner || got != want || want + (double)written > end) {
    ws_range_arg_value("view", value);
    return NULL;
  }
  d->filled += written;
  if (d->filled >= d->min) ws_bytes_commit(c);
  ws_rcontroller_call_pull_if_needed(c);
  return ws_undef();
}

static ScrDyn *ws_byob_request_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                      const char *what) {
  WsByob *b = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "respond")) return ws_byob_respond(b, ws_arg(args, argc, 0));
  if (ws_name(method, len, "respondWithNewView")) return ws_byob_respond_with_new_view(b, ws_arg(args, argc, 0));
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_byob_request)

static ScrDyn *ws_byob_request_get(void *ptr, const char *key, size_t len) {
  WsByob *b = ptr;
  if (ws_name(key, len, "view")) return ws_byob_request_view(b);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_BYOB_REQUEST, ptr, key, len);
}

static const ScrDynHandleMethod ws_byob_request_methods[] = {
    {"respond", 0, false, NULL}, {"respondWithNewView", 0, false, NULL}, {NULL, 0, false, NULL},
};

static const char *const ws_byob_request_order[] = {"view", "respond", "respondWithNewView", NULL};

static const ScrDynHandleClass ws_byob_request_class = {
    "ReadableStreamBYOBRequest", 0, NULL, ws_byob_request_accessors, NULL, ws_byob_request_order,
    ws_byob_request_method,
    .no_own_properties = true,
};

/* WritableStream */
static ScrDyn *ws_writable_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                  const char *what) {
  WsWritable *s = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "abort")) {
    if (ws_writable_locked(s)) return ws_promise_box(ws_promise_state_rejected("WritableStream is locked"));
    return ws_promise_box(ws_writable_abort(s, ws_arg(args, argc, 0)));
  }
  if (ws_name(method, len, "close")) {
    if (ws_writable_locked(s)) return ws_promise_box(ws_promise_state_rejected("WritableStream is locked"));
    if (s->close_queued_or_inflight)
      return ws_promise_box(ws_promise_state_rejected("Failure closing WritableStream"));
    return ws_promise_box(ws_writable_close(s));
  }
  if (ws_name(method, len, "getWriter")) {
    WsWriter *w = ws_writer_new(s);
    if (!w) return NULL;
    ScrDyn *box = ws_writer_box(w);
    ws_release(w);
    return box;
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_writable)

static ScrDyn *ws_writable_get(void *ptr, const char *key, size_t len) {
  WsWritable *s = ptr;
  if (ws_name(key, len, "locked")) return scr_dyn_new_bool(ws_writable_locked(s));
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_WRITABLE, ptr, key, len);
}

static const ScrDynHandleMethod ws_writable_methods[] = {
    {"abort", 0, true, NULL}, {"close", 0, true, NULL}, {"getWriter", 0, false, NULL}, {NULL, 0, false, NULL},
};


static const char *const ws_writable_order[] = {"locked", "abort", "close", "getWriter", NULL};

static const ScrDynHandleClass ws_writable_class = {
    "WritableStream", 0, ws_writable_construct, ws_writable_accessors, NULL, ws_writable_order, ws_writable_method,
    .no_own_properties = true,
};

/* WritableStreamDefaultWriter */
static ScrDyn *ws_writer_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *stream = ws_arg(args, argc, 0);
  WsWritable *s = ws_writable_of(stream);
  if (!s) {
    scr_dyn_arg_type_fail("stream", "an instance of WritableStream", stream);
    return NULL;
  }
  WsWriter *w = ws_writer_new(s);
  if (!w) return NULL;
  ScrDyn *box = ws_writer_box(w);
  ws_release(w);
  return box;
}

static const char ws_writer_unbound[] = "Writer is not bound to a WritableStream";

static ScrDyn *ws_writer_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                const char *what) {
  WsWriter *w = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "abort")) {
    if (!w->stream) return ws_promise_box(ws_promise_state_rejected(ws_writer_unbound));
    return ws_promise_box(ws_writable_abort(w->stream, ws_arg(args, argc, 0)));
  }
  if (ws_name(method, len, "close")) {
    if (!w->stream) return ws_promise_box(ws_promise_state_rejected(ws_writer_unbound));
    if (w->stream->close_queued_or_inflight)
      return ws_promise_box(ws_promise_state_rejected("Failure to close WritableStream"));
    return ws_promise_box(ws_writable_close(w->stream));
  }
  if (ws_name(method, len, "releaseLock")) {
    if (w->stream) ws_writer_release_lock(w);
    return ws_undef();
  }
  if (ws_name(method, len, "write")) {
    if (!w->stream) return ws_promise_box(ws_promise_state_rejected(ws_writer_unbound));
    return ws_promise_box(ws_writer_write(w, ws_arg(args, argc, 0)));
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_writer)

static ScrDyn *ws_writer_get(void *ptr, const char *key, size_t len) {
  WsWriter *w = ptr;
  if (ws_name(key, len, "closed")) return scr_dyn_new_promise(ws_writer_closed_promise(w));
  if (ws_name(key, len, "ready")) return scr_dyn_new_promise(ws_writer_ready_promise(w));
  if (ws_name(key, len, "desiredSize")) {
    if (!w->stream) {
      ws_state_error(ws_writer_unbound);
      return NULL;
    }
    return ws_writer_desired_size(w);
  }
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_WRITER, ptr, key, len);
}

static const ScrDynHandleMethod ws_writer_methods[] = {
    {"abort", 0, true, NULL},       {"close", 0, true, NULL}, {"releaseLock", 0, false, NULL},
    {"write", 0, true, NULL},       {NULL, 0, false, NULL},
};


static const char *const ws_writer_order[] = {"closed", "desiredSize", "ready", "abort",
                                              "close",  "releaseLock", "write", NULL};

static const ScrDynHandleClass ws_writer_class = {
    "WritableStreamDefaultWriter", 1, ws_writer_construct, ws_writer_accessors, NULL, ws_writer_order, ws_writer_method,
    .no_own_properties = true,
};

/* WritableStreamDefaultController */
static ScrDyn *ws_wcontroller_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args,
                                     size_t argc, const char *what) {
  WsWController *c = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "error")) {
    if (c->stream->state == WS_W_WRITABLE) ws_wcontroller_error(c, ws_arg(args, argc, 0));
    return ws_undef();
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_wcontroller)

static ScrDyn *ws_wcontroller_get(void *ptr, const char *key, size_t len) {
  if (ws_name(key, len, "signal")) return ws_wcontroller_signal(ptr);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_WCONTROLLER, ptr, key, len);
}

static const ScrDynHandleMethod ws_wcontroller_methods[] = {{"error", 0, false, NULL}, {NULL, 0, false, NULL}};


static const char *const ws_wcontroller_order[] = {"signal", "error", NULL};

static const ScrDynHandleClass ws_wcontroller_class = {
    "WritableStreamDefaultController", 0, NULL, ws_wcontroller_accessors, NULL, ws_wcontroller_order, ws_wcontroller_method,
    .no_own_properties = true,
};

/* TransformStream */
/* A transform's two sides, made once: JavaScript reads the same object from a
 * getter every time, so the identity a program compares holds. */
static ScrDyn *ws_transform_readable_box(WsTransform *t) {
  if (!t->readable_box) t->readable_box = ws_stream_box(t->readable);
  return scr_dyn_retain(t->readable_box);
}

static ScrDyn *ws_transform_writable_box(WsTransform *t) {
  if (!t->writable_box) t->writable_box = ws_writable_box(t->writable);
  return scr_dyn_retain(t->writable_box);
}

static ScrDyn *ws_transform_get(void *ptr, const char *key, size_t len) {
  WsTransform *t = ptr;
  if (ws_name(key, len, "readable")) return ws_transform_readable_box(t);
  if (ws_name(key, len, "writable")) return ws_transform_writable_box(t);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_TRANSFORM, ptr, key, len);
}

static ScrDyn *ws_transform_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                   const char *what) {
  (void)ptr;
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_transform)


static const ScrDynHandleClass ws_transform_class = {
    "TransformStream", 0, ws_transform_construct, ws_transform_accessors, NULL, NULL, ws_transform_method,
    .no_own_properties = true,
};

/* TransformStreamDefaultController */
static ScrDyn *ws_tcontroller_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args,
                                     size_t argc, const char *what) {
  WsTController *c = ptr;
  size_t len = strlen(method);
  if (ws_name(method, len, "enqueue")) {
    if (!ws_tcontroller_enqueue(c, ws_arg(args, argc, 0))) return NULL;
    return ws_undef();
  }
  if (ws_name(method, len, "error")) {
    ws_transform_error(c->stream, ws_arg(args, argc, 0));
    return ws_undef();
  }
  if (ws_name(method, len, "terminate")) {
    ws_tcontroller_terminate(c);
    return ws_undef();
  }
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_tcontroller)

static ScrDyn *ws_tcontroller_get(void *ptr, const char *key, size_t len) {
  WsTController *c = ptr;
  if (ws_name(key, len, "desiredSize")) return ws_rcontroller_desired_size(c->stream->readable->controller);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(SCR_DYNH_WS_TCONTROLLER, ptr, key, len);
}

static const ScrDynHandleMethod ws_tcontroller_methods[] = {
    {"enqueue", 0, false, NULL}, {"error", 0, false, NULL}, {"terminate", 0, false, NULL}, {NULL, 0, false, NULL},
};


static const char *const ws_tcontroller_order[] = {"desiredSize", "enqueue", "error", "terminate", NULL};

static const ScrDynHandleClass ws_tcontroller_class = {
    "TransformStreamDefaultController", 0, NULL, ws_tcontroller_accessors, NULL, ws_tcontroller_order, ws_tcontroller_method,
    .no_own_properties = true,
};

/* ── TextEncoderStream and TextDecoderStream (webstreams/encoding.js) */

/* A TransformStream whose transformer callbacks are native functions, as
 * Node's arrow-function transformers are. */
typedef struct WsTextStream {
  WsObj obj;
  WsTransform *transform; /* +1 */
  bool decoder;
  /* TextEncoderStream: the trailing lone high surrogate of the last chunk
   * (its 3-byte WTF-8 storage), or NULL. */
  ScrStr *pending_high;
  /* TextDecoderStream: the decoder's encoding id (-1 = utf-8), flags and
   * streaming state. */
  double encoding;
  bool fatal, ignore_bom;
  ScrDyn *state; /* +1 */
} WsTextStream;

static void ws_text_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  WsTextStream *t = obj;
  ws_visit(t->transform, visit, ctx);
  ws_visit(t->state, visit, ctx);
}

static void ws_text_drop(void *obj, bool gc) {
  WsTextStream *t = obj;
  ws_drop_obj(t->transform, gc);
  if (t->pending_high) scr_str_release(t->pending_high);
  ws_drop_dyn(t->state, gc);
}

static const WsObjType ws_text_encoder_type = {ws_text_trace, ws_text_drop, "TextEncoderStream",
                                               ws_text_encoder_accessors};
static const WsObjType ws_text_decoder_type = {ws_text_trace, ws_text_drop, "TextDecoderStream",
                                               ws_text_decoder_accessors};

static WsTextStream *ws_text_of(ScrClosure *closure) { return scr_box_get_ref(closure->caps[0]); }

/* The controller argument of a transformer callback. */
static WsTController *ws_text_controller(ScrDyn *const *args, size_t argc) {
  ScrDyn *c = ws_arg(args, argc, 1);
  if (c->kind == SCR_DYN_HANDLE && c->v.handle.tag == SCR_DYNH_WS_TCONTROLLER) return c->v.handle.ptr;
  return NULL;
}

/* String(value): ToString, with a symbol's description. */
static ScrStr *ws_string_of(ScrDyn *value) {
  if (value->kind == SCR_DYN_SYMBOL) return scr_sym_to_string(value->v.symbol.value);
  return scr_dyn_string_coerce_js(value);
}

/* The bytes as a Uint8Array chunk enqueued on the transform: false with
 * the exception pending. */
static bool ws_text_enqueue_bytes(WsTController *c, ScrBytes *bytes) {
  bytes->is_buffer = false;
  ScrDyn *chunk = scr_dyn_new_bytes(bytes);
  bool ok = ws_tcontroller_enqueue(c, chunk);
  scr_dyn_release(chunk);
  return ok;
}

static ScrDyn *ws_text_encoder_transform(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  WsTextStream *t = ws_text_of(closure);
  WsTController *c = ws_text_controller(args, argc);
  ScrDyn *result = NULL;
  ScrStr *chunk = ws_string_of(ws_arg(args, argc, 0));
  if (!chunk) goto done;
  if (chunk->len == 0) {
    result = ws_undef();
    goto done;
  }
  if (t->pending_high) {
    ScrStr *joined = scr_str_concat(t->pending_high, chunk);
    scr_str_release(chunk);
    scr_str_release(t->pending_high);
    t->pending_high = NULL;
    chunk = joined;
  }
  /* A lone high surrogate D800..DBFF is ED A0..AF xx. */
  size_t len = chunk->len;
  if (len >= 3 && (unsigned char)chunk->data[len - 3] == 0xED &&
      ((unsigned char)chunk->data[len - 2] & 0xF0) == 0xA0) {
    t->pending_high = scr_str_new(chunk->data + len - 3, 3);
    ScrStr *rest = scr_str_new(chunk->data, len - 3);
    scr_str_release(chunk);
    chunk = rest;
    if (chunk->len == 0) {
      result = ws_undef();
      goto done;
    }
  }
  ScrStr *utf8 = scr_str_new("utf8", 4);
  ScrBytes *bytes = scr_bytes_from_str(chunk, utf8);
  scr_str_release(utf8);
  bool ok = c && ws_text_enqueue_bytes(c, bytes);
  scr_bytes_release(bytes);
  if (ok) result = ws_undef();
done:
  if (chunk) scr_str_release(chunk);
  ws_release(t);
  return result;
}

static ScrDyn *ws_text_encoder_flush(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  WsTextStream *t = ws_text_of(closure);
  /* flush receives the controller as its only argument. */
  ScrDyn *cv = ws_arg(args, argc, 0);
  WsTController *c = cv->kind == SCR_DYN_HANDLE && cv->v.handle.tag == SCR_DYNH_WS_TCONTROLLER ? cv->v.handle.ptr : NULL;
  ScrDyn *result = ws_undef();
  if (t->pending_high && c) {
    ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 3);
    bytes->data[0] = 0xEF;
    bytes->data[1] = 0xBF;
    bytes->data[2] = 0xBD;
    if (!ws_text_enqueue_bytes(c, bytes)) {
      scr_dyn_release(result);
      result = NULL;
    }
    scr_bytes_release(bytes);
  }
  ws_release(t);
  return result;
}

static ScrDyn *ws_text_decoder_transform(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  WsTextStream *t = ws_text_of(closure);
  WsTController *c = ws_text_controller(args, argc);
  ScrDyn *result = NULL;
  ScrDyn *chunk = ws_arg(args, argc, 0);
  if (chunk->kind == SCR_DYN_UNDEF) {
    scr_dyn_arg_type_fail("chunk", "of type string", chunk);
    ws_release(t);
    return NULL;
  }
  /* The decoder's own input conversion: a buffer source is the bytes, and
   * any other value throws the message TextDecoder.decode throws for it
   * (which names utf-8's streaming decode, a single-byte decoder, or the
   * other encodings differently). */
  ScrBytes *bytes = scr_text_decoder_input(chunk, t->encoding, t->state, true);
  if (!bytes) {
    ws_release(t);
    return NULL;
  }
  ScrStr *text = scr_text_decode_stream(t->state, bytes, t->encoding, t->fatal, t->ignore_bom, true);
  scr_bytes_release(bytes);
  if (text) {
    bool ok = true;
    if (text->len) {
      ScrDyn *value = scr_dyn_new_str(text);
      ok = c && ws_tcontroller_enqueue(c, value);
      scr_dyn_release(value);
    }
    scr_str_release(text);
    if (ok) result = ws_undef();
  }
  ws_release(t);
  return result;
}

static ScrDyn *ws_text_decoder_flush(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  WsTextStream *t = ws_text_of(closure);
  ScrDyn *cv = ws_arg(args, argc, 0);
  WsTController *c = cv->kind == SCR_DYN_HANDLE && cv->v.handle.tag == SCR_DYNH_WS_TCONTROLLER ? cv->v.handle.ptr : NULL;
  ScrDyn *result = NULL;
  ScrBytes *empty = scr_bytes_new(SCR_BYTES_U8, 0);
  ScrStr *text = scr_text_decode_stream(t->state, empty, t->encoding, t->fatal, t->ignore_bom, false);
  scr_bytes_release(empty);
  if (text) {
    bool ok = true;
    if (text->len) {
      ScrDyn *value = scr_dyn_new_str(text);
      ok = c && ws_tcontroller_enqueue(c, value);
      scr_dyn_release(value);
    }
    scr_str_release(text);
    if (ok && c) ws_tcontroller_terminate(c);
    if (ok) result = ws_undef();
  }
  ws_release(t);
  return result;
}

/* One native transformer callback: a closure whose capture box owns one
 * reference of `state` through the given entry points. */
static ScrDyn *ws_native_callback(ScrDynThunk thunk, uint32_t arity, const char *name, void *state,
                                  void *(*retain)(void *), void (*release)(void *),
                                  void (*trace)(void *, ScrTraceVisit, void *)) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  closure->caps[0] = scr_box_new_obj(retain, release, trace);
  scr_box_set_ref(closure->caps[0], retain(state));
  return scr_dyn_new_func(closure, thunk, arity, "", name);
}

static ScrDyn *ws_text_callback(WsTextStream *t, ScrDynThunk thunk, uint32_t arity, const char *name) {
  return ws_native_callback(thunk, arity, name, t, ws_retain, ws_release, ws_obj_trace);
}

/* ── native-transform entry points (scr_generator.h) ──────────────────
 * The web compression streams (scr_webstream_compress.c) build their
 * transforms here: its callbacks are C functions, so the zlib work stays in
 * that unit while the transform machinery stays in this one. */

ScrDyn *scr_webstream_native_transform(ScrDynThunk transform, ScrDynThunk flush, ScrDynThunk cancel,
                                       void *state, void *(*retain)(void *), void (*release)(void *),
                                       void (*trace)(void *, ScrTraceVisit, void *),
                                       bool (*resume)(void *)) {
  ws_install();
  ScrDyn *transformer = scr_dyn_new_obj();
  scr_dyn_obj_set(transformer, "transform", 9,
                  ws_native_callback(transform, 2, "transform", state, retain, release, trace));
  scr_dyn_obj_set(transformer, "flush", 5,
                  ws_native_callback(flush, 1, "flush", state, retain, release, trace));
  if (cancel)
    scr_dyn_obj_set(transformer, "cancel", 6,
                    ws_native_callback(cancel, 1, "cancel", state, retain, release, trace));
  /* A readable high-water mark of one: the transformer enqueues a chunk
   * only to satisfy a pending read and pauses while its queue is full, so
   * a write never depends on the readable side and the queue stays small
   * (a native transformer's output is produced on pull). */
  ScrDyn *rstrategy = scr_dyn_new_obj();
  ScrDyn *hwm = scr_dyn_new_num(1);
  scr_dyn_obj_set(rstrategy, "highWaterMark", 13, hwm);
  scr_dyn_release(hwm);
  ScrDyn *args[3] = {transformer, scr_dyn_undefined(), rstrategy};
  ScrDyn *box = ws_transform_construct(args, 3);
  scr_dyn_release(rstrategy);
  scr_dyn_release(transformer);
  if (box && resume) {
    WsTController *c = ((WsTransform *)box->v.handle.ptr)->controller;
    c->native_resume = resume;
    c->native_resume_state = state;
    c->native_box = scr_box_new_obj(retain, release, trace);
    scr_box_set_ref(c->native_box, retain(state));
  }
  return box;
}

ScrDyn *scr_webstream_transform_readable(ScrDyn *transform) {
  return ws_transform_readable_box(transform->v.handle.ptr);
}

ScrDyn *scr_webstream_transform_writable(ScrDyn *transform) {
  return ws_transform_writable_box(transform->v.handle.ptr);
}

void scr_webstream_controller_clear_write_backpressure(ScrDyn *controller) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return;
  WsTController *c = controller->v.handle.ptr;
  if (c->native_resume == NULL) return; /* user transformers keep the spec's backpressure */
  ws_transform_set_backpressure(c->stream, false);
}

bool scr_webstream_controller_enqueue(ScrDyn *controller, ScrDyn *chunk) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return false;
  return ws_tcontroller_enqueue(controller->v.handle.ptr, chunk);
}

/* A native transformer's chunk went straight to a waiting reader, so the
 * pull that asked for it is complete even though the readable queue never
 * crossed its high-water mark (which is what normally settles the parked
 * pull). Without this the first fulfilled pull stays parked and a second
 * read never reaches the transformer. */
void scr_webstream_controller_pull_done(ScrDyn *controller) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return;
  WsTController *c = controller->v.handle.ptr;
  WsTransform *t = c->stream;
  if (!t->pull_pending) return;
  t->pull_pending = false;
  ws_queue_microtask(ws_pull_fulfilled, ws_retain(t->readable->controller));
}

/* Whether the stream has an outstanding read request, which a native
 * transformer's next output chunk can satisfy. */
bool scr_webstream_controller_has_request(ScrDyn *controller) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return false;
  WsTController *c = controller->v.handle.ptr;
  WsReadable *s = c->stream->readable;
  WsRController *rc = s->controller;
  return (s->reader && s->reader->requests) || rc->into_head;
}

/* The readable queue's size in the strategy's units: the queued chunk
 * count for a strategy without a size function. */
double scr_webstream_controller_queue_size(ScrDyn *controller) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return 0;
  WsTController *c = controller->v.handle.ptr;
  return c->stream->readable->controller->queue_total_size;
}

/* A native transformer's asynchronous failure: errors the stream the way a
 * rejecting transform callback does (the readable rejects with `error` and
 * the writable errors). */
void scr_webstream_controller_fail(ScrDyn *controller, ScrDyn *error) {
  if (controller->kind != SCR_DYN_HANDLE || controller->v.handle.tag != SCR_DYNH_WS_TCONTROLLER)
    return;
  ws_transform_error(((WsTController *)controller->v.handle.ptr)->stream, error);
}

/* The transform with the stream's native transformer: false with the
 * exception pending. */
static bool ws_text_attach(WsTextStream *t, ScrDynThunk transform, ScrDynThunk flush) {
  ScrDyn *transformer = scr_dyn_new_obj();
  scr_dyn_obj_set(transformer, "transform", 9, ws_text_callback(t, transform, 2, "transform"));
  scr_dyn_obj_set(transformer, "flush", 5, ws_text_callback(t, flush, 1, "flush"));
  ScrDyn *box = ws_transform_construct(&transformer, 1);
  scr_dyn_release(transformer);
  if (!box) return false;
  t->transform = ws_retain(box->v.handle.ptr);
  scr_dyn_release(box);
  return true;
}

static ScrDyn *ws_text_encoder_construct(ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ws_install();
  WsTextStream *t = ws_obj_new(sizeof *t, &ws_text_encoder_type);
  ScrDyn *result = NULL;
  if (ws_text_attach(t, ws_text_encoder_transform, ws_text_encoder_flush))
    result = ws_box(t, SCR_DYNH_WS_TEXT_ENCODER);
  ws_release(t);
  return result;
}

/* new TextDecoder(encoding, options) as TextDecoderStream makes it. */
static ScrDyn *ws_text_decoder_construct(ScrDyn *const *args, size_t argc) {
  ScrDyn *label = argc > 0 && args[0]->kind != SCR_DYN_UNDEF ? args[0] : NULL;
  ScrDyn *options = argc > 1 && args[1]->kind != SCR_DYN_UNDEF ? args[1] : NULL;
  /* The arguments convert in order: the options dictionary before the label
   * reaches the decoder that validates it, so a bad label with bad options
   * reports the options. */
  bool fatal = false, ignore_bom = false;
  if (options) {
    if (!ws_validate_object(options, "options", true)) return NULL;
    ScrDyn *f = ws_get(options, "fatal");
    if (!f) return NULL;
    fatal = scr_dyn_truthy(f);
    scr_dyn_release(f);
    ScrDyn *b = ws_get(options, "ignoreBOM");
    if (!b) return NULL;
    ignore_bom = scr_dyn_truthy(b);
    scr_dyn_release(b);
  }
  double encoding = -1;
  if (label) {
    encoding = scr_text_decoder_encoding(label);
    if (scr_exc_pending()) return NULL;
  }
  ws_install();
  WsTextStream *t = ws_obj_new(sizeof *t, &ws_text_decoder_type);
  t->decoder = true;
  t->encoding = encoding;
  t->fatal = fatal;
  t->ignore_bom = ignore_bom;
  t->state = scr_dyn_new_obj();
  ScrDyn *result = NULL;
  if (ws_text_attach(t, ws_text_decoder_transform, ws_text_decoder_flush))
    result = ws_box(t, SCR_DYNH_WS_TEXT_DECODER);
  ws_release(t);
  return result;
}

static ScrDyn *ws_text_get(void *ptr, const char *key, size_t len) {
  WsTextStream *t = ptr;
  ScrDynHandleTag tag = t->decoder ? SCR_DYNH_WS_TEXT_DECODER : SCR_DYNH_WS_TEXT_ENCODER;
  if (ws_name(key, len, "encoding")) {
    ScrStr *name = scr_text_decoder_name(t->decoder ? t->encoding : -1);
    ScrDyn *value = scr_dyn_new_str(name);
    scr_str_release(name);
    return value;
  }
  if (ws_name(key, len, "readable")) return ws_transform_readable_box(t->transform);
  if (ws_name(key, len, "writable")) return ws_transform_writable_box(t->transform);
  if (t->decoder && ws_name(key, len, "fatal")) return scr_dyn_new_bool(t->fatal);
  if (t->decoder && ws_name(key, len, "ignoreBOM")) return scr_dyn_new_bool(t->ignore_bom);
  ScrDyn *own = ws_own_get(ptr, key, len);
  if (own) return own;
  return scr_dyn_handle_class_member(tag, ptr, key, len);
}

static ScrDyn *ws_text_method(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                              const char *what) {
  return ws_invoke_member(self, method, args, argc, what);
}
WS_MEMBER_INVOKE(ws_text)

static const ScrDynHandleClass ws_text_encoder_class = {
    "TextEncoderStream", 0, ws_text_encoder_construct, ws_text_encoder_accessors, NULL, NULL, ws_text_method,
    .no_own_properties = true,
};

static const ScrDynHandleClass ws_text_decoder_class = {
    "TextDecoderStream", 0, ws_text_decoder_construct, ws_text_decoder_accessors, NULL, NULL, ws_text_method,
    .no_own_properties = true,
};

/* ── queuing strategies ────────────────────────────────────────────── */

typedef struct WsStrategy {
  size_t rc;
  bool bytes;
  double high_water_mark;
} WsStrategy;

static void *ws_strategy_retain(void *p) {
  ((WsStrategy *)p)->rc++;
  return p;
}
static void ws_strategy_release(void *p) {
  WsStrategy *q = p;
  if (--q->rc == 0) free(q);
}

static ScrDyn *ws_count_size(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(1);
}

/* (chunk) => chunk.byteLength: a property read, which throws the way one on
 * undefined or null does. */
static ScrDyn *ws_byte_size(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  const ScrDyn *chunk = ws_arg(args, argc, 0);
  if (chunk->kind == SCR_DYN_UNDEF || chunk->kind == SCR_DYN_NULL) {
    char message[96];
    int n = snprintf(message, sizeof message, "Cannot read properties of %s (reading 'byteLength')",
                     chunk->kind == SCR_DYN_UNDEF ? "undefined" : "null");
    scr_throw_error_msg(SCR_ERR_TYPE, message, (size_t)n);
    return NULL;
  }
  return ws_get(chunk, "byteLength");
}

static SCR_TL ScrDyn *ws_size_functions[2];

static void ws_size_functions_teardown(void) {
  for (int i = 0; i < 2; i++) {
    if (ws_size_functions[i]) scr_dyn_release(ws_size_functions[i]);
    ws_size_functions[i] = NULL;
  }
}

static ScrDyn *ws_size_function(bool bytes) {
  int i = bytes ? 1 : 0;
  if (!ws_size_functions[i]) {
    if (!ws_size_functions[0] && !ws_size_functions[1]) scr_atexit(ws_size_functions_teardown);
    ws_size_functions[i] = scr_dyn_new_func(scr_closure_new(NULL, 0), bytes ? ws_byte_size : ws_count_size,
                                            bytes ? 1 : 0, "", "size");
  }
  return scr_dyn_retain(ws_size_functions[i]);
}

static ScrDyn *ws_strategy_construct(ScrDyn *const *args, size_t argc, bool bytes) {
  ScrDyn *init = ws_arg(args, argc, 0);
  /* validateObject without options: arrays and functions are refused too. */
  if (init->kind == SCR_DYN_ARR || init->kind == SCR_DYN_FUNC || !ws_validate_object(init, "init", false)) {
    if (!scr_exc_pending()) scr_dyn_arg_type_fail("init", "of type object", init);
    return NULL;
  }
  ScrDyn *hwm = ws_get(init, "highWaterMark");
  if (!hwm) return NULL;
  if (hwm->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(hwm);
    static const char message[] = "init.highWaterMark is required";
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_MISSING_OPTION");
    return NULL;
  }
  double value = scr_dyn_number_coerce(hwm);
  scr_dyn_release(hwm);
  if (scr_exc_pending()) return NULL;
  ws_install();
  WsStrategy *q = ws_alloc(sizeof *q);
  q->rc = 1;
  q->bytes = bytes;
  q->high_water_mark = value;
  ScrDyn *box = scr_dyn_new_handle(q, bytes ? SCR_DYNH_WS_BYTE_STRATEGY : SCR_DYNH_WS_COUNT_STRATEGY);
  ws_strategy_release(q);
  return box;
}

static ScrDyn *ws_count_strategy_construct(ScrDyn *const *args, size_t argc) {
  return ws_strategy_construct(args, argc, false);
}

static ScrDyn *ws_byte_strategy_construct(ScrDyn *const *args, size_t argc) {
  return ws_strategy_construct(args, argc, true);
}

static ScrDyn *ws_strategy_get(void *ptr, const char *key, size_t len) {
  WsStrategy *q = ptr;
  if (ws_name(key, len, "highWaterMark")) return scr_dyn_new_num(q->high_water_mark);
  if (ws_name(key, len, "size")) return ws_size_function(q->bytes);
  return scr_dyn_handle_class_member(q->bytes ? SCR_DYNH_WS_BYTE_STRATEGY : SCR_DYNH_WS_COUNT_STRATEGY, ptr, key, len);
}

static ScrDyn *ws_strategy_invoke(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                  const char *what) {
  (void)ptr;
  return ws_invoke_member(self, method, args, argc, what);
}

static const ScrDynHandleAccessor ws_strategy_accessors[] = {{"highWaterMark", false}, {"size", false}, {NULL, false}};

static const ScrDynHandleClass ws_count_strategy_class = {
    "CountQueuingStrategy", 1, ws_count_strategy_construct, ws_strategy_accessors, NULL, NULL,
    .no_own_properties = true,
};

static const ScrDynHandleClass ws_byte_strategy_class = {
    "ByteLengthQueuingStrategy", 1, ws_byte_strategy_construct, ws_strategy_accessors, NULL, NULL,
    .no_own_properties = true,
};

/* ── installation and the compiler's entry points ─────────────────── */

static bool ws_set_noop(void *h, const char *key, size_t len, const ScrDyn *value) {
  (void)h;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

/* stream.isDestroyed / isErrored / isDisturbed / isReadable / isWritable
 * over the web stream classes: Node's kIs* symbol getters. A
 * ReadableStream answers kIsDisturbed, kIsErrored and kIsReadable (its
 * state is "readable" until the close is processed or an error occurs), a
 * WritableStream kIsErrored and kIsWritable, and a TransformStream — or a
 * TextEncoderStream/TextDecoderStream, which are one — none of them: its
 * readable and writable sides are separate streams, so the pair answers as
 * an object that carries no booleans. Every web stream is a non-Node
 * stream, so isDestroyed answers null, and the side a class does not have
 * answers null too. The readers, controllers and strategies also answer
 * the pair's values, as Node's property reads do for them. */
static ScrDyn *ws_stream_predicate(void *h, ScrDynHandleTag tag, double which) {
  int w = (int)which;
  if (tag == SCR_DYNH_WS_READABLE) {
    WsReadable *s = h;
    switch (w) {
      case 0: return scr_dyn_new_null();
      case 1: return scr_dyn_new_bool(s->state == WS_STATE_ERRORED);
      case 2: return scr_dyn_new_bool(s->disturbed);
      case 3: return scr_dyn_new_bool(s->state == WS_STATE_READABLE);
      default: return scr_dyn_new_null();
    }
  }
  if (tag == SCR_DYNH_WS_WRITABLE) {
    WsWritable *s = h;
    switch (w) {
      case 0: return scr_dyn_new_null();
      case 1: return scr_dyn_new_bool(s->state == WS_W_ERRORED);
      case 2: return scr_dyn_new_bool(false);
      case 3: return scr_dyn_new_null();
      default: return scr_dyn_new_bool(s->state == WS_W_WRITABLE);
    }
  }
  switch (w) {
    case 0:
    case 3:
    case 4: return scr_dyn_new_null();
    default: return scr_dyn_new_bool(false);
  }
}


/* ── util.inspect of the class instances ─────────────────────────────
 * Node prints each instance as its class plus the fields its custom
 * inspector reports: the stream's state, a reader's parked requests and
 * closed promise, a writer's promises and desired size, the queuing
 * strategies' high-water mark, and the stream a transform or text stream
 * wraps on each side. A nested stream prints through its own view here. */

static ScrDyn *ws_inspect_text(const char *text) {
  /* scr_dyn_new_str retains the string it wraps, so the fresh string's own
   * reference goes back here (otherwise every inspection of a stream
   * leaks its state string). */
  ScrStr *value = scr_str_new(text, strlen(text));
  ScrDyn *boxed = scr_dyn_new_str(value);
  scr_str_release(value);
  return boxed;
}

static ScrDyn *ws_inspect_field(ScrDyn *view, const char *key, ScrDyn *value) {
  if (value != NULL) scr_dyn_obj_set(view, key, strlen(key), value);
  return view;
}

/* ReadableStream { locked, state, supportsBYOB } */
static ScrDyn *ws_readable_inspect_view(void *h) {
  WsReadable *s = h;
  ScrDyn *view = scr_dyn_new_obj();
  ws_inspect_field(view, "locked", scr_dyn_new_bool(ws_readable_locked(s)));
  const char *state =
      s->state == WS_STATE_CLOSED ? "closed" : s->state == WS_STATE_ERRORED ? "errored" : "readable";
  ws_inspect_field(view, "state", ws_inspect_text(state));
  ws_inspect_field(view, "supportsBYOB", scr_dyn_new_bool(s->controller != NULL && s->controller->bytes));
  return view;
}

/* WritableStream { locked, state } */
static ScrDyn *ws_writable_inspect_view(void *h) {
  WsWritable *s = h;
  ScrDyn *view = scr_dyn_new_obj();
  ws_inspect_field(view, "locked", scr_dyn_new_bool(s->writer != NULL));
  const char *state = s->state == WS_W_CLOSED     ? "closed"
                      : s->state == WS_W_ERRORED  ? "errored"
                      : s->state == WS_W_ERRORING ? "erroring"
                                                  : "writable";
  ws_inspect_field(view, "state", ws_inspect_text(state));
  return view;
}

/* TransformStream { readable, writable, backpressure } */
static ScrDyn *ws_transform_inspect_view(void *h) {
  WsTransform *t = h;
  ScrDyn *view = scr_dyn_new_obj();
  ws_inspect_field(view, "readable", ws_transform_readable_box(t));
  ws_inspect_field(view, "writable", ws_transform_writable_box(t));
  ws_inspect_field(view, "backpressure", scr_dyn_new_bool(t->backpressure));
  return view;
}

/* TextEncoderStream { encoding, readable, writable } and
 * TextDecoderStream { encoding, fatal, ignoreBOM, readable, writable }. */
static ScrDyn *ws_text_inspect_view(void *h) {
  WsTextStream *t = h;
  ScrDyn *view = scr_dyn_new_obj();
  ScrDyn *encoding = ws_text_get(h, "encoding", 8);
  if (encoding != NULL && scr_exc_pending()) {
    scr_dyn_release(encoding);
    encoding = NULL;
  }
  ws_inspect_field(view, "encoding", encoding);
  if (t->decoder) {
    ws_inspect_field(view, "fatal", scr_dyn_new_bool(t->fatal));
    ws_inspect_field(view, "ignoreBOM", scr_dyn_new_bool(t->ignore_bom));
  }
  ws_inspect_field(view, "readable", ws_transform_readable_box(t->transform));
  ws_inspect_field(view, "writable", ws_transform_writable_box(t->transform));
  return view;
}

/* CountQueuingStrategy / ByteLengthQueuingStrategy { highWaterMark } */
static ScrDyn *ws_strategy_inspect_view(void *h) {
  WsStrategy *s = h;
  ScrDyn *view = scr_dyn_new_obj();
  ws_inspect_field(view, "highWaterMark", scr_dyn_new_num(s->high_water_mark));
  return view;
}

/* ReadableStreamDefaultReader { stream, readRequests, close } */
static ScrDyn *ws_reader_inspect_view(void *h) {
  WsReader *r = h;
  ScrDyn *view = scr_dyn_new_obj();
  /* A released reader has no stream: Node prints `stream: undefined`. */
  if (r->stream != NULL)
    ws_inspect_field(view, "stream", ws_stream_box(r->stream));
  else
    ws_inspect_field(view, "stream", scr_dyn_retain(scr_dyn_undefined()));
  ws_inspect_field(view, "readRequests", scr_dyn_new_num((double)r->requests));
  ScrDyn *closed = ws_reader_get(h, "closed", 6);
  if (closed != NULL && scr_exc_pending()) {
    scr_dyn_release(closed);
    closed = NULL;
  }
  ws_inspect_field(view, "close", closed);
  return view;
}

/* WritableStreamDefaultWriter { stream, close, ready, desiredSize } */
static ScrDyn *ws_writer_inspect_view(void *h) {
  WsWriter *w = h;
  if (w->stream == NULL) {
    /* A released writer: its desiredSize getter throws, and Node's
     * inspector lets that error out of util.inspect instead of printing
     * the writer. */
    ws_state_error(ws_writer_unbound);
    return NULL;
  }
  ScrDyn *view = scr_dyn_new_obj();
  if (w->stream != NULL) ws_inspect_field(view, "stream", ws_writable_box(w->stream));
  ScrDyn *close = ws_writer_get(h, "closed", 6);
  if (close != NULL && scr_exc_pending()) {
    scr_dyn_release(close);
    close = NULL;
  }
  ws_inspect_field(view, "close", close);
  ScrDyn *ready = ws_writer_get(h, "ready", 5);
  if (ready != NULL && scr_exc_pending()) {
    scr_dyn_release(ready);
    ready = NULL;
  }
  ws_inspect_field(view, "ready", ready);
  ws_inspect_field(view, "desiredSize", ws_writer_desired_size(w));
  return view;
}

/* The expando properties a program set on the state's object: a handle's
 * own properties beside the class's prototype members. Borrowed. */
static ScrDyn *ws_own_props(void *h, ScrDynHandleTag tag) {
  /* The queuing strategies' states are not WsObj states and keep no
   * expando. */
  if (tag == SCR_DYNH_WS_COUNT_STRATEGY || tag == SCR_DYNH_WS_BYTE_STRATEGY) return NULL;
  return h ? ((WsObj *)h)->own : NULL;
}

/* The classes' accessor names for the generic member read: a Reflect.get
 * with an explicit receiver answers these from the receiver and brand-checks
 * it, whether or not the handle-class unit is linked. */
#define WS_ATTR(NAME) SCR_DYN_HANDLE_NAME(NAME)
static const ScrDynHandleName ws_readable_attrs[] = {WS_ATTR("locked"), {NULL, 0}};
static const ScrDynHandleName ws_reader_attrs[] = {WS_ATTR("closed"), {NULL, 0}};
static const ScrDynHandleName ws_rcontroller_attrs[] = {WS_ATTR("desiredSize"), {NULL, 0}};
static const ScrDynHandleName ws_byob_controller_attrs[] = {WS_ATTR("byobRequest"),
                                                            WS_ATTR("desiredSize"), {NULL, 0}};
static const ScrDynHandleName ws_byob_request_attrs[] = {WS_ATTR("view"), {NULL, 0}};
static const ScrDynHandleName ws_writable_attrs[] = {WS_ATTR("locked"), {NULL, 0}};
static const ScrDynHandleName ws_writer_attrs[] = {WS_ATTR("closed"), WS_ATTR("desiredSize"),
                                                   WS_ATTR("ready"), {NULL, 0}};
static const ScrDynHandleName ws_wcontroller_attrs[] = {WS_ATTR("signal"), {NULL, 0}};
static const ScrDynHandleName ws_transform_attrs[] = {WS_ATTR("readable"), WS_ATTR("writable"),
                                                      {NULL, 0}};
static const ScrDynHandleName ws_tcontroller_attrs[] = {WS_ATTR("desiredSize"), {NULL, 0}};
static const ScrDynHandleName ws_text_encoder_attrs[] = {
    WS_ATTR("encoding"), WS_ATTR("readable"), WS_ATTR("writable"), {NULL, 0}};
static const ScrDynHandleName ws_text_decoder_attrs[] = {
    WS_ATTR("encoding"), WS_ATTR("fatal"), WS_ATTR("ignoreBOM"), WS_ATTR("readable"),
    WS_ATTR("writable"), {NULL, 0}};
static const ScrDynHandleName ws_strategy_attrs[] = {WS_ATTR("highWaterMark"), WS_ATTR("size"),
                                                     {NULL, 0}};
/* Accessors that answer a rejected promise for an incompatible receiver. */
static const ScrDynHandleName ws_reader_rejects[] = {WS_ATTR("closed"), {NULL, 0}};
static const ScrDynHandleName ws_writer_rejects[] = {WS_ATTR("closed"), WS_ATTR("ready"), {NULL, 0}};

#define WS_OPS(NAME, CLS, RETAIN, RELEASE, INVOKE, GET, SET, METHODS, INVALID, ATTR, REJECTS, INSPECT) \
  static const ScrDynHandleOps NAME = {                                           \
      .cls = CLS,                                                                 \
      .retain = RETAIN,                                                           \
      .release = RELEASE,                                                         \
      .invoke = INVOKE,                                                           \
      .get = GET,                                                                 \
      .set = SET,                                                                 \
      .json_empty_object = true,                                                  \
      .to_string_tag = CLS,                                                       \
      .methods = METHODS,                                                         \
      .attributes = ATTR,                                                         \
      .rejecting_names = REJECTS,                                                 \
      .invalid_this = INVALID,                                                    \
      .inspect_view = INSPECT,                                                    \
      .rejected = ws_rejected_value,                                              \
      .stream_predicate = ws_stream_predicate,                                    \
      .own_props = ws_own_props,                                                  \
  }

static const ScrDynHandleOps ws_readable_ops = {
    .cls = "ReadableStream",
    .retain = ws_retain,
    .release = ws_release,
    .invoke = ws_readable_invoke,
    .get = ws_readable_get,
    .set = ws_own_set,
    .json_empty_object = true,
    .to_string_tag = "ReadableStream",
    .symbol_get = ws_readable_symbol_get,
    .methods = ws_readable_methods,
    .attributes = ws_readable_attrs,
    .inspect_view = ws_readable_inspect_view,
    .invalid_this = "Value of \"this\" must be of type ReadableStream",
    .rejected = ws_rejected_value,
    .stream_predicate = ws_stream_predicate,
    .own_props = ws_own_props,
};

WS_OPS(ws_reader_ops, "ReadableStreamDefaultReader", ws_retain, ws_release, ws_reader_invoke, ws_reader_get, ws_own_set, ws_reader_methods,
       "Value of \"this\" must be of type ReadableStreamDefaultReader", ws_reader_attrs, ws_reader_rejects, ws_reader_inspect_view);
WS_OPS(ws_rcontroller_ops, "ReadableStreamDefaultController", ws_retain, ws_release, ws_rcontroller_invoke, ws_rcontroller_get, ws_own_set, ws_rcontroller_methods,
       "Value of \"this\" must be of type ReadableStreamDefaultController", ws_rcontroller_attrs, NULL, NULL);
WS_OPS(ws_byob_controller_ops, "ReadableByteStreamController", ws_retain, ws_release, ws_rcontroller_invoke, ws_byob_controller_get, ws_own_set,
       ws_byob_controller_methods, "Value of \"this\" must be of type ReadableByteStreamController", ws_byob_controller_attrs, NULL, NULL);
WS_OPS(ws_byob_reader_ops, "ReadableStreamBYOBReader", ws_retain, ws_release, ws_byob_reader_invoke, ws_byob_reader_get, ws_own_set,
       ws_byob_reader_methods, "Value of \"this\" must be of type ReadableStreamBYOBReader", ws_reader_attrs, ws_reader_rejects, NULL);
WS_OPS(ws_byob_request_ops, "ReadableStreamBYOBRequest", ws_retain, ws_release, ws_byob_request_invoke, ws_byob_request_get, ws_own_set,
       ws_byob_request_methods, "Value of \"this\" must be of type ReadableStreamBYOBRequest", ws_byob_request_attrs, NULL, NULL);
WS_OPS(ws_writable_ops, "WritableStream", ws_retain, ws_release, ws_writable_invoke, ws_writable_get, ws_own_set,
       ws_writable_methods, "Value of \"this\" must be of type WritableStream", ws_writable_attrs, NULL, ws_writable_inspect_view);
WS_OPS(ws_writer_ops, "WritableStreamDefaultWriter", ws_retain, ws_release, ws_writer_invoke, ws_writer_get, ws_own_set,
       ws_writer_methods, "Value of \"this\" must be of type WritableStreamDefaultWriter", ws_writer_attrs, ws_writer_rejects, ws_writer_inspect_view);
WS_OPS(ws_wcontroller_ops, "WritableStreamDefaultController", ws_retain, ws_release, ws_wcontroller_invoke, ws_wcontroller_get, ws_own_set, ws_wcontroller_methods, "Value of \"this\" must be of type WritableStreamDefaultController", ws_wcontroller_attrs, NULL, NULL);
WS_OPS(ws_transform_ops, "TransformStream", ws_retain, ws_release, ws_transform_invoke, ws_transform_get, ws_own_set, NULL,
       "Value of \"this\" must be of type TransformStream", ws_transform_attrs, NULL, ws_transform_inspect_view);
WS_OPS(ws_tcontroller_ops, "TransformStreamDefaultController", ws_retain, ws_release, ws_tcontroller_invoke, ws_tcontroller_get, ws_own_set, ws_tcontroller_methods, "Value of \"this\" must be of type TransformStreamDefaultController", ws_tcontroller_attrs, NULL, NULL);/* TextEncoderStream and TextDecoderStream have no @@toStringTag. */
static const ScrDynHandleOps ws_text_encoder_ops = {
    .cls = "TextEncoderStream",
    .retain = ws_retain,
    .release = ws_release,
    .invoke = ws_text_invoke,
    .get = ws_text_get,
    .set = ws_own_set,
    .json_empty_object = true,
    .attributes = ws_text_encoder_attrs,
    .inspect_view = ws_text_inspect_view,
    .invalid_this = "Value of \"this\" must be of type TextEncoderStream",
    .rejected = ws_rejected_value,
    .stream_predicate = ws_stream_predicate,
    .own_props = ws_own_props,
};
static const ScrDynHandleOps ws_text_decoder_ops = {
    .cls = "TextDecoderStream",
    .retain = ws_retain,
    .release = ws_release,
    .invoke = ws_text_invoke,
    .get = ws_text_get,
    .set = ws_own_set,
    .json_empty_object = true,
    .attributes = ws_text_decoder_attrs,
    .inspect_view = ws_text_inspect_view,
    .invalid_this = "Value of \"this\" must be of type TextDecoderStream",
    .rejected = ws_rejected_value,
    .stream_predicate = ws_stream_predicate,
    .own_props = ws_own_props,
};
WS_OPS(ws_count_strategy_ops, "CountQueuingStrategy", ws_strategy_retain, ws_strategy_release, ws_strategy_invoke, ws_strategy_get, ws_set_noop, NULL, "Value of \"this\" must be of type CountQueuingStrategy", ws_strategy_attrs, NULL, ws_strategy_inspect_view);
WS_OPS(ws_byte_strategy_ops, "ByteLengthQueuingStrategy", ws_strategy_retain, ws_strategy_release, ws_strategy_invoke, ws_strategy_get, ws_set_noop, NULL,
       "Value of \"this\" must be of type ByteLengthQueuingStrategy", ws_strategy_attrs, NULL, ws_strategy_inspect_view);
static SCR_TL bool ws_installed;

/* Both are the stream unit's, and a program using web streams without it
 * (no node:stream) links this object alone. ELF reads the weak references as
 * 0 there; Mach-O refuses an undefined weak reference in an executable, so
 * the Apple branch gives them weak definitions instead, and the stream unit's
 * strong definitions replace them when it is linked. */
#if defined(__APPLE__)
__attribute__((weak)) ScrStream *(*scr_stream_web_pair_hook)(ScrDyn *value, double flags) = NULL;
__attribute__((weak)) ScrStream *scr_stream_duplex_from_web(ScrDyn *pair, double flags) {
  (void)pair;
  (void)flags;
  return NULL;
}
#else
extern ScrStream *(*scr_stream_web_pair_hook)(ScrDyn *value, double flags) __attribute__((weak));
extern ScrStream *scr_stream_duplex_from_web(ScrDyn *pair, double flags) __attribute__((weak));
#endif
/* duplexify.js reads a body's `writable` alone as a writable-only Duplex
 * (Duplex.from over a lone web WritableStream): the hook answers that writer's
 * adapter and the stream unit duplexifies it. Weak for the same reason, with
 * a weak definition on Mach-O for the same reason as the two above. */
#if defined(__APPLE__)
__attribute__((weak)) ScrStream *scr_stream_writable_from_web(ScrDyn *web, double flags) {
  (void)web;
  (void)flags;
  return NULL;
}
#else
extern ScrStream *scr_stream_writable_from_web(ScrDyn *web, double flags) __attribute__((weak));
#endif
/* The stream unit marks the adapter's chunks as web values. The hook only
 * runs when that unit is linked, and a web-streams-only program links this
 * object without it, so the reference is weak; Mach-O refuses an undefined
 * weak reference in an executable, so it gets a weak definition there. */
#if defined(__APPLE__)
__attribute__((weak)) void scr_stream_set_web_chunks(ScrStream *s, bool on) {
  (void)s;
  (void)on;
}
#else
extern void scr_stream_set_web_chunks(ScrStream *s, bool on) __attribute__((weak));
#endif

static ScrStream *ws_stream_web_pair(ScrDyn *value, double flags) {
  if (value == NULL) return NULL;
  ScrDyn *view = NULL;
  const ScrDyn *target = value;
  if (value->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize(value); /* +1 */
    if (!view) return NULL;
    target = view;
  }
  ScrDyn *readable = scr_dyn_obj_read(target, "readable", 8);
  ScrDyn *writable = scr_dyn_obj_read(target, "writable", 8);
  bool pair = readable != NULL && readable->kind == SCR_DYN_HANDLE &&
              (readable->v.handle.tag == SCR_DYNH_WS_READABLE ||
               readable->v.handle.tag == SCR_DYNH_WEB_STREAM) &&
              writable != NULL && writable->kind == SCR_DYN_HANDLE &&
              (writable->v.handle.tag == SCR_DYNH_WS_WRITABLE ||
               writable->v.handle.tag == SCR_DYNH_WEB_WRITABLE);
  /* A lone web WritableStream is the value itself: it has no `writable`
   * member the way a TransformStream's pair does. */
  bool self_writable = target->kind == SCR_DYN_HANDLE &&
                       (target->v.handle.tag == SCR_DYNH_WS_WRITABLE ||
                        target->v.handle.tag == SCR_DYNH_WEB_WRITABLE);
  bool has_readable = readable != NULL && readable->kind != SCR_DYN_UNDEF &&
                      readable->kind != SCR_DYN_NULL;
  if (readable) scr_dyn_release(readable);
  if (writable) scr_dyn_release(writable);
  /* Bit 16 is the compose tail: the stages before it hand a lone web
   * WritableStream its chunks untouched, as the pipeline's stages do, where
   * Duplex.from decodes them for its byte-mode writable. A pair keeps the
   * flags it came with (its readable side must stay byte mode). */
  int bits = (int)flags;
  ScrStream *out = NULL;
  if (!scr_exc_pending() && pair && scr_stream_duplex_from_web != NULL) {
    out = scr_stream_duplex_from_web((ScrDyn *)target, (double)(bits & ~16));
  } else if (!scr_exc_pending() && self_writable && !has_readable &&
             scr_stream_writable_from_web != NULL) {
    double wflags =
        bits == 0 ? 0 : (double)(((bits & 16) != 0 ? (bits & ~16) | 2 : bits) | 8);
    out = scr_stream_writable_from_web((ScrDyn *)target, wflags);
    /* That adapter's flags name its options (bit 2 object mode, bit 4
     * decodeStrings), so a pipeline or compose stage — any flagged body —
     * keeps its web chunks here: a null a stage enqueued is a value its write
     * carries, where Duplex.from's body (no flags) keeps node's null-write
     * error. */
    if (out != NULL && bits != 0 && scr_stream_set_web_chunks != NULL)
      scr_stream_set_web_chunks(out, true);
  }
  if (view) scr_dyn_release(view);
  return out;
}

static void ws_install(void) {
  if (ws_installed) return;
  ws_installed = true;
  if (&scr_stream_web_pair_hook != NULL) scr_stream_web_pair_hook = ws_stream_web_pair;
  /* Symbol.asyncIterator, which the streams answer async iteration by
   * (scr_dyn_iterable_kind, for await). */
  ScrStr *name = scr_str_new("asyncIterator", 13);
  scr_sym_release(scr_sym_well_known(name));
  scr_str_release(name);
  scr_web_stream_bridge = &ws_fetch_bridge;
  scr_dyn_handle_class_install(SCR_DYNH_WS_READABLE, &ws_readable_ops, &ws_readable_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_READER, &ws_reader_ops, &ws_reader_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_RCONTROLLER, &ws_rcontroller_ops, &ws_rcontroller_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_BYOB_CONTROLLER, &ws_byob_controller_ops, &ws_byob_controller_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_BYOB_READER, &ws_byob_reader_ops, &ws_byob_reader_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_BYOB_REQUEST, &ws_byob_request_ops, &ws_byob_request_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_COUNT_STRATEGY, &ws_count_strategy_ops, &ws_count_strategy_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_BYTE_STRATEGY, &ws_byte_strategy_ops, &ws_byte_strategy_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_WRITABLE, &ws_writable_ops, &ws_writable_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_WRITER, &ws_writer_ops, &ws_writer_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_WCONTROLLER, &ws_wcontroller_ops, &ws_wcontroller_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_TRANSFORM, &ws_transform_ops, &ws_transform_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_TCONTROLLER, &ws_tcontroller_ops, &ws_tcontroller_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_TEXT_ENCODER, &ws_text_encoder_ops, &ws_text_encoder_class);
  scr_dyn_handle_class_install(SCR_DYNH_WS_TEXT_DECODER, &ws_text_decoder_ops, &ws_text_decoder_class);
  /* The fetch unit's streams, readers, controllers, writers and identity
   * transforms (a Response body) are instances of the same classes. */
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_STREAM, SCR_DYNH_WS_READABLE);
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_READER, SCR_DYNH_WS_READER);
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_CONTROLLER, SCR_DYNH_WS_RCONTROLLER);
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_WRITABLE, SCR_DYNH_WS_WRITABLE);
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_WRITER, SCR_DYNH_WS_WRITER);
  scr_dyn_handle_class_alias(SCR_DYNH_WEB_TRANSFORM, SCR_DYNH_WS_TRANSFORM);
}

/* The classes in the frontend's WEB_STREAM_CLASSES order. */
static ScrDynHandleTag ws_class_tag(double kind) {
  static const ScrDynHandleTag tags[] = {
      SCR_DYNH_WS_READABLE,      SCR_DYNH_WS_READER, SCR_DYNH_WS_RCONTROLLER,
      SCR_DYNH_WS_COUNT_STRATEGY, SCR_DYNH_WS_BYTE_STRATEGY, SCR_DYNH_WS_WRITABLE,
      SCR_DYNH_WS_WRITER,        SCR_DYNH_WS_WCONTROLLER,  SCR_DYNH_WS_TRANSFORM,
      SCR_DYNH_WS_TCONTROLLER,   SCR_DYNH_WS_TEXT_ENCODER, SCR_DYNH_WS_TEXT_DECODER,
      SCR_DYNH_WS_BYOB_CONTROLLER, SCR_DYNH_WS_BYOB_READER, SCR_DYNH_WS_BYOB_REQUEST,
  };
  int index = (int)kind;
  if (index < 0 || index >= (int)(sizeof tags / sizeof tags[0])) scr_trap("scriptc: unknown web stream class\n");
  return tags[index];
}

void scr_webstream_install(void) { ws_install(); }

/* The web stream class `kind` names as a constructor value (+1): the
 * compiler's webstream.class. */
ScrDyn *scr_webstream_class(double kind) {
  ws_install();
  return scr_dyn_handle_class_value(ws_class_tag(kind));
}

/* `value instanceof <class>` (webstream.instanceOf): a handle of the class,
 * or an object with the class's prototype on its chain. */
bool scr_webstream_instanceof(ScrDyn *value, double kind) {
  ws_install();
  ScrDynHandleTag tag = ws_class_tag(kind);
  if (value->kind == SCR_DYN_HANDLE) {
    ScrDynHandleTag actual = scr_dyn_handle_class_tag_of(value);
    // fetch's body streams are native ReadableStreams under the fetch tier
    // (scr_fetch.c's WEB_STREAM), and Node answers true for them here.
    if (tag == SCR_DYNH_WS_READABLE && actual == SCR_DYNH_WEB_STREAM) return true;
    return actual == tag;
  }
  if (value->kind != SCR_DYN_OBJ && value->kind != SCR_DYN_ARR && value->kind != SCR_DYN_FUNC) return false;
  ScrDyn *prototype = scr_dyn_handle_class_prototype(tag);
  bool found = false;
  ScrDyn *current = scr_dyn_get_prototype(value);
  while (current && current->kind != SCR_DYN_NULL && current->kind == SCR_DYN_OBJ) {
    if (current == prototype) {
      found = true;
      break;
    }
    ScrDyn *next = scr_dyn_get_prototype(current);
    scr_dyn_release(current);
    current = next;
  }
  if (current) scr_dyn_release(current);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(prototype);
  return found;
}

/* `ReadableStream.from(iterable)` (webstream.from): the class's static for
 * a call site the compiler lowers directly, so the class value's member
 * lookup is not needed. The iterable is borrowed. */
ScrDyn *scr_webstream_from(ScrDyn *iterable) {
  ws_install();
  return ws_readable_from(iterable);
}

/* ── a native source as a type: "bytes" stream ──────────────────────
 * Node's file streams are byte streams: a reader may hand the stream a view
 * of its own (a BYOB reader), and the controller's auto-allocated reads park
 * a destination view too. The default-type adapter above enqueues whole
 * chunks; this one writes each chunk into the pending read's destination and
 * answers through the BYOB request, which is what a bytes controller's pull
 * waits for. EOF closes the stream once its queued bytes drain. */
static void ws_bytes_over_chunk(void *ctx, ScrDyn *value) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) {
    WsPullInto *d = c->into_head;
    ScrBytes *bytes = scr_dyn_bytes_is(value, SCR_BYTES_U8)
                          ? scr_dyn_bytes_unbox(value) /* +1 */
                          : NULL;
    if (bytes != NULL && d != NULL && c->byob != NULL) {
      /* The read's view is filled where its fill stopped and answered
       * through the BYOB request, whose respond advances the fill and
       * commits the read; the adapter must not advance it itself. The
       * source was asked for no more than the view holds, so the chunk
       * fits whole. */
      size_t take = ws_pull_into_remaining(d);
      if (take > (size_t)scr_bytes_byte_len(bytes)) take = (size_t)scr_bytes_byte_len(bytes);
      if (take > 0) {
        ws_copy_bytes(d->view, d->filled, bytes, 0, take);
        ScrDyn *count = scr_dyn_new_num((double)take);
        ScrDyn *answer = ws_byob_respond(c->byob, count);
        scr_dyn_release(count);
        if (answer) scr_dyn_release(answer);
      } else {
        /* A chunk that fits nowhere (an empty one, or a filled read): the
         * next pull takes it. */
        ws_pull_fulfilled(c, NULL);
      }
    } else if (bytes != NULL && d == NULL) {
      /* No parked destination: queue the bytes as a chunk, as the
       * default-type adapter does. */
      if (ws_rcontroller_enqueue(c, value)) ws_pull_fulfilled(c, NULL);
      else {
        ScrDyn *error = ws_take_pending();
        ws_rcontroller_error(c, error);
        scr_dyn_release(error);
      }
    }
    scr_bytes_release(bytes);
    /* The parked read is answered: let the controller start the next pull
     * (a read issued meanwhile waits in pull_again for exactly this). */
    ws_pull_fulfilled(c, NULL);
  }
  ws_release(o);
}

static void ws_bytes_over_close(void *ctx) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) {
    ws_bytes_close(c, false); /* a source's EOF inside a reaction */
    ws_pull_fulfilled(c, NULL);
  }
  ws_release(o);
}

static void ws_bytes_over_error(void *ctx, ScrDyn *reason) {
  WsOver *o = ctx;
  WsRController *c = ws_over_controller(o);
  if (c) ws_rcontroller_error(c, reason ? reason : scr_dyn_undefined());
  ws_release(o);
}

static const ScrFetchReadSink ws_bytes_over_sink = {ws_bytes_over_chunk, ws_bytes_over_close,
                                                    ws_bytes_over_error};

static ScrDyn *ws_bytes_over_pull(void *ctx, WsRController *c) {
  WsOver *o = ctx;
  /* Ask the source for no more than the pending read's view still needs,
   * so a view smaller than a whole chunk does not discard the rest. */
  if (o->source->set_read_limit) {
    WsPullInto *d = c->into_head;
    o->source->set_read_limit(o->ctx, d ? ws_pull_into_remaining(d) : 0);
  }
  if (!o->source->read_into(o->ctx, &ws_bytes_over_sink, ws_retain(o))) {
    ws_release(o);
    return NULL;
  }
  return WS_PARKED;
}

static ScrPromise *ws_bytes_over_cancel(void *ctx, WsRController *c, ScrDyn *reason) {
  (void)c;
  WsOver *o = ctx;
  return o->source->cancel(o->ctx, reason);
}

static const WsSourceOps ws_bytes_over_source_ops = {ws_bytes_over_pull, ws_bytes_over_cancel};

ScrDyn *scr_webstream_bytes_over(const ScrWebStreamSource *source, void *ctx) {
  ws_install();
  WsOver *o = ws_obj_new(sizeof *o, &ws_over_type);
  o->source = source;
  o->ctx = ctx;
  WsReadable *s = ws_readable_create_native(&ws_bytes_over_source_ops, o, 0, 0, true);
  /* Node's auto-allocated byte reads are 16 KiB (its file stream's chunk). */
  if (s->controller) s->controller->auto_allocate = 16384;
  o->stream = ws_readable_retain(s);
  ScrDyn *box = ws_stream_box(s);
  ws_readable_release(s);
  return box;
}
