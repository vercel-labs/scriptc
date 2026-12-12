/* readable.iterator: the async iterator over a readable's chunks. This unit
 * installs scr_stream_iterator_hook so the stream unit's checked-dynamic
 * dispatch never links it directly. */
#include "scr_runtime.h"
#include "scr_stream.h"

#include <stdlib.h>

/* Installs the dispatch hook (the stream unit stays independent of this one). */
__attribute__((constructor)) static void scr_stream_iterator_install(void) {
  scr_stream_iterator_hook = scr_stream_dyn_iterator;
}

typedef struct SdiCtx SdiCtx;
struct SdiCtx {
  size_t rc;
  ScrStream *s;  /* +1 */
  /* return() or throw() ran: every later next()/return() answers
   * { value: undefined, done: true }, as Node's iterator does. */
  bool finished;
  bool destroy_on_return;
  /* The most recent next() result still in flight (+1, or NULL): Node's
   * async generator queues return() behind an outstanding next(), so a
   * return() that arrives with a read pending destroys the source and
   * resolves after that read settles. */
  ScrPromise *pending;
  /* The value a return() was given while that read was pending (+1, or
   * NULL for undefined): the deferred result is the queued return()'s, so
   * the callback that answers it needs the value the call carried. */
  ScrDyn *return_value;
};

static SdiCtx *sdi_ref(SdiCtx *c) {
  c->rc++;
  return c;
}

static void sdi_unref(SdiCtx *c) {
  if (--c->rc > 0) return;
  if (c->pending) scr_promise_release(c->pending);
  if (c->return_value) scr_dyn_release(c->return_value);
  if (c->s) scr_stream_release(c->s);
  free(c);
}

static void *sdi_ref_v(void *p) { return sdi_ref(p); }
static void sdi_unref_v(void *p) { sdi_unref(p); }

static ScrClosure *sdi_closure(void *fn, SdiCtx *c) {
  ScrClosure *cl = scr_closure_new(fn, 1);
  cl->caps[0] = scr_box_new_obj(&sdi_ref_v, &sdi_unref_v, NULL);
  scr_box_set_ref(cl->caps[0], sdi_ref(c));
  return cl;
}

static SdiCtx *sdi_of(ScrClosure *cl) { return scr_box_get_ref(cl->caps[0]); /* +1 */ }

/* IteratorResult { value: `value` (undefined when NULL), done: true }, +1.
 * `value` is +1 and moves into the result. */
static ScrDyn *sdi_done_result(ScrDyn *value) {
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "value", 5,
                  value != NULL ? value : scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(true));
  return result;
}

/* The same result behind a settled promise (+1). `value` is +1. */
static ScrPromise *sdi_done_promise(ScrDyn *value) {
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_ref(p, sdi_done_result(value), scr_dyn_retain_v, scr_dyn_release_v, NULL);
  return p;
}

static ScrDyn *sdi_promise_dyn(ScrPromise *p /* +1 kept by the caller */) {
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

/* next(): one read of the readable, answered as an IteratorResult. */
static ScrDyn *sdi_next(ScrClosure *cl, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  SdiCtx *c = sdi_of(cl);
  ScrPromise *p = c->s && !c->finished ? scr_stream_next_result_dyn(c->s) : NULL;
  if (!p) p = sdi_done_promise(NULL);
  if (c->pending) scr_promise_release(c->pending);
  c->pending = scr_promise_retain(p);
  ScrDyn *out = sdi_promise_dyn(p);
  if (scr_exc_pending()) scr_exc_clear();
  sdi_unref(c);
  return out;
}

/* Whether the iteration's end must leave the source alive: the readable
 * side ENDED and the source is a half-open duplex whose writable side is
 * still open. Node's iterator finally re-decides this when return() runs
 * (preserveHalfOpenDuplex in readable.js's createAsyncIterator), so a read
 * still in flight when return() arrives is re-checked when it settles. */
static bool sdi_preserves_half_open(ScrStream *s) {
  return s != NULL && scr_stream_prop(s, "readableEnded") != 0 &&
         scr_stream_prop(s, "allowHalfOpen") != 0 && scr_stream_prop(s, "writable") != 0 &&
         scr_stream_prop(s, "writableEnded") == 0;
}

/* The deferred half of return(): the outstanding read has settled, so the
 * source is destroyed unless it ended half-open (a read that completed at
 * EOF keeps the writable side alive, as Node's finally does), and the
 * iteration answers { value: <the queued return()'s value>, done: true }. */
static ScrDyn *sdi_return_done(ScrClosure *cl, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  SdiCtx *c = scr_box_get_ref(cl->caps[0]); /* +1 */
  if (c->s && c->destroy_on_return && scr_stream_prop(c->s, "destroyed") == 0 &&
      !sdi_preserves_half_open(c->s)) {
    scr_stream_release(scr_stream_destroy(c->s, NULL));
    if (scr_exc_pending()) scr_exc_clear();
  }
  ScrDyn *value = c->return_value;
  c->return_value = NULL;
  sdi_unref(c);
  return sdi_done_result(value);
}

/* A dynamic function running sdi_return_done, holding the context alive
 * until the outstanding read it is chained on settles. */
static ScrDyn *sdi_return_callback(SdiCtx *c) {
  ScrClosure *cl = scr_closure_new((void *)sdi_return_done, 1);
  cl->caps[0] = scr_box_new_obj(&sdi_ref_v, &sdi_unref_v, NULL);
  scr_box_set_ref(cl->caps[0], sdi_ref(c));
  return scr_dyn_new_func(cl, sdi_return_done, 0, "()", "return");
}

/* return(): completes the iteration; the readable is destroyed unless
 * destroyOnReturn is false, or the readable side already ENDED and the
 * source is a half-open duplex whose writable side is still open. Node's
 * async iterator finally keeps that one alive only after EOF
 * (preserveHalfOpenDuplex requires a clean end in
 * internal/streams/readable.js), so destroying a Readable.from wrapper
 * after its source reached EOF leaves the duplex it reads alive, while an
 * early return() before EOF destroys the source it reads — a file or
 * socket stream is closed, and a Duplex.from pair's peer is released.
 * With a read still in flight the destroy waits for it, as the async
 * generator queues return() behind the outstanding next(), and the return
 * promise resolves then. */
static ScrDyn *sdi_return(ScrClosure *cl, ScrDyn *const *args, size_t argc) {
  SdiCtx *c = sdi_of(cl);
  /* Node's return(value) answers { value, done: true }: the value the call
   * carries, not undefined. */
  ScrDyn *value = argc > 0 ? scr_dyn_retain(args[0]) : NULL;
  bool first = !c->finished;
  c->finished = true;
  bool half_open_preserved = sdi_preserves_half_open(c->s);
  if (first && c->s && c->destroy_on_return && !half_open_preserved &&
      scr_stream_prop(c->s, "destroyed") == 0) {
    if (c->pending) {
      /* The queued return() answers with this call's value, so the context
       * holds it until the outstanding read settles. */
      if (c->return_value) scr_dyn_release(c->return_value);
      c->return_value = value;
      ScrDyn *cb = sdi_return_callback(c);
      ScrDyn *chained = scr_dyn_promise_then(c->pending, cb, cb, NULL);
      scr_dyn_release(cb);
      sdi_unref(c);
      return chained;
    }
    scr_stream_release(scr_stream_destroy(c->s, NULL));
    if (scr_exc_pending()) scr_exc_clear();
  }
  ScrDyn *out = sdi_promise_dyn(sdi_done_promise(value));
  sdi_unref(c);
  return out;
}

/* throw(err): destroys the readable with the value and rejects with it. */
static ScrDyn *sdi_throw(ScrClosure *cl, ScrDyn *const *args, size_t argc) {
  SdiCtx *c = sdi_of(cl);
  ScrDyn *reason = argc > 0 ? args[0] : scr_dyn_undefined();
  bool first = !c->finished;
  c->finished = true;
  if (first && c->s && scr_stream_prop(c->s, "destroyed") == 0) {
    ScrError *err = scr_error_from_dyn(reason);
    /* The iterator's own error listener consumes the destroy's 'error', as
     * Node's does: the rejection carries it instead. */
    scr_stream_next_error_consumed(c->s);
    scr_stream_release(scr_stream_destroy(c->s, err));
    if (err) scr_error_release(err);
  }
  ScrPromise *p = scr_promise_new();
  scr_dyn_throw(scr_dyn_retain(reason));
  scr_promise_reject_pending(p);
  if (scr_exc_pending()) scr_exc_clear();
  ScrDyn *out = sdi_promise_dyn(p);
  sdi_unref(c);
  return out;
}

/* [Symbol.asyncIterator](): the receiver, as %AsyncIteratorPrototype%'s
 * method answers `this`. The context holds no pointer back to the iterator
 * object: a method saved off the object outlives it, and the context (which
 * every member closure retains) only owns the readable. */
static ScrDyn *sdi_async_iter(ScrClosure *cl, ScrDyn *const *args, size_t argc) {
  (void)cl;
  (void)args;
  (void)argc;
  return scr_dyn_this_get();
}

static ScrDyn *sdi_member(void *fn, ScrDynThunk thunk, uint32_t arity, const char *sig,
                          const char *name, SdiCtx *c) {
  ScrClosure *cl = sdi_closure(fn, c);
  return scr_dyn_new_func(cl, thunk, arity, sig, name);
}

/* The iterator over a readable (+1). */
ScrDyn *scr_stream_iterator(ScrStream *s, bool destroy_on_return) {
  SdiCtx *c = calloc(1, sizeof *c);
  if (!c) abort();
  c->rc = 1;
  c->s = scr_stream_retain(s);
  c->destroy_on_return = destroy_on_return;
  ScrDyn *it = scr_dyn_new_obj();
  scr_dyn_obj_set(it, "next", 4, sdi_member((void *)&sdi_next, &sdi_next, 0, "()", "next", c));
  scr_dyn_obj_set(it, "return", 6,
                  sdi_member((void *)&sdi_return, &sdi_return, 0, "()", "return", c));
  scr_dyn_obj_set(it, "throw", 5,
                  sdi_member((void *)&sdi_throw, &sdi_throw, 1, "(err)", "throw", c));
  ScrStr *async_name = scr_str_new("asyncIterator", 13);
  ScrSym *async_sym = scr_sym_well_known(async_name);
  scr_str_release(async_name);
  if (async_sym != NULL) {
    ScrDyn *key = scr_dyn_new_symbol(async_sym);
    ScrDyn *method = sdi_member((void *)&sdi_async_iter, &sdi_async_iter, 0, "()",
                                "[Symbol.asyncIterator]", c);
    scr_dyn_key_set_computed(it, key, method);
    scr_dyn_release(method);
    scr_dyn_release(key);
    scr_sym_release(async_sym);
  }
  sdi_unref(c);
  return it;
}

/* iterator(options) over a checked-dynamic receiver: an options object whose
 * destroyOnReturn is read as Node reads it (default true), Node's object
 * validation for anything else. */
ScrDyn *scr_stream_dyn_iterator(ScrStream *s, ScrDyn *const *args, size_t argc) {
  bool destroy_on_return = true;
  ScrDyn *options = argc > 0 ? args[0] : scr_dyn_undefined();
  /* readable.js's iterator() validates `options !== undefined`, so an
   * explicit null is rejected like any other non-object while the omitted
   * argument is the default options. */
  if (options->kind != SCR_DYN_UNDEF) {
    if (options->kind != SCR_DYN_OBJ) {
      scr_dyn_arg_type_fail("options", "of type object", options);
      return NULL;
    }
    /* Node tests `options?.destroyOnReturn !== false` as an ordinary
     * property read: a getter runs with the options object as its receiver
     * and a member inherited from the prototype answers, so only the
     * boolean false turns the destroy off. option_read answers +1, or NULL
     * with a getter's exception pending. */
    ScrDyn *flag = scr_dyn_option_read(options, "destroyOnReturn",
                                       sizeof "destroyOnReturn" - 1);
    if (flag == NULL) return NULL;
    if (flag->kind == SCR_DYN_BOOL && flag->v.b == false) destroy_on_return = false;
    scr_dyn_release(flag);
  }
  if (scr_exc_pending()) return NULL;
  return scr_stream_iterator(s, destroy_on_return);
}
