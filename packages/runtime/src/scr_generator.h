/* scriptc runtime — sync and async generators (scr_async.c). Included by
 * scr_runtime.h, which says where new declarations go. */
#ifndef SCR_GENERATOR_H
#define SCR_GENERATOR_H

#include "scr_events.h"

/* ── sync generators (function*) ──────────────────────────────────────
 * A generator is a refcounted handle (ScrGen) over a fiber created
 * SUSPENDED — nothing runs until the first resume — plus three
 * type-erased value slots (kind + payload + release fn, the exception
 * cell's technique): OUT (the yielded value, or the completion value once
 * done), IN (the `.next(v)` argument), and RET (a parked `.return(v)`
 * value, promoted to OUT by the trampoline when the GENRET unwind
 * completes). The emitted code is type-directed: setters/takes move
 * ownership (+1 in, +1 out); a NONE slot is JS's undefined.
 *
 * Resume protocol (consumer side, synchronous — no event loop):
 * - scr_gen_resume: `.next()`. Starts or resumes the fiber and returns
 *   when it yields or completes. A body exception (or an injected
 *   `.throw`) moves into the CALLER's cell — the emitted pending check
 *   after the resume propagates it. Resuming a RUNNING generator throws
 *   Node's TypeError; resuming a DONE one is a no-op (OUT stays NONE —
 *   `{ value: undefined, done: true }`).
 * - scr_gen_resume_return: `.return(v)` with v already parked in RET.
 *   UNSTARTED/DONE: the body never runs (the unstarted fiber tears down,
 *   its argpack dropped); RET promotes to OUT. SUSPENDED: the GENRET
 *   sentinel enters the fiber's cell and the fiber resumes — finallys
 *   run; a finally that YIELDS parks the sentinel (done stays false; a
 *   later resume continues the unwind); a finally that THROWS replaces it.
 * - scr_gen_resume_throw: `.throw(e)` with e pending in the CALLER's cell
 *   (the emitted scr_throw_* just ran). SUSPENDED: the payload moves into
 *   the fiber's cell and the fiber resumes — the body's own try/catch
 *   sees it. UNSTARTED/DONE: the generator becomes done and the payload
 *   stays pending in the caller (the `.throw` call itself throws).
 *
 * Abandonment: releasing a SUSPENDED generator leaks its fiber
 * deliberately (unwinding would run user finallys Node's GC never runs);
 * the fiber stays in the live count, so programs that abandon one get the
 * abandoned-fiber RC-audit note (the loop-exhaustion story). An UNSTARTED
 * generator tears down cleanly: drop_args releases the packed arguments.
 */
typedef struct ScrGen ScrGen;

ScrGen *scr_gen_new(void (*entry)(ScrFiber *, void *), void *argpack,
                    void (*drop_args)(void *));
/* A synchronous generator whose body the compiler emitted as an LLVM
 * switched coroutine: no fiber stack; resumes call into the coroutine frame
 * on the resumer's stack. The body registers its frame with
 * scr_coro_started and ends in scr_gen_coro_finish (the trampoline
 * epilogue of the fiber form). Native targets only. */
ScrGen *scr_gen_new_stackless(void (*entry)(ScrFiber *, void *), void *argpack,
                              void (*drop_args)(void *));
void scr_coro_started(void *handle);
/* The OUT stores of a coroutine body's yield (its suspension follows). */
void scr_coro_yield_f64(ScrFiber *self, double v);
void scr_coro_yield_bool(ScrFiber *self, bool v);
void scr_coro_yield_ref(ScrFiber *self, void *v, void (*release)(void *)); /* moves */
void scr_gen_coro_finish(ScrFiber *self);
ScrGen *scr_async_gen_new(void (*entry)(ScrFiber *, void *), void *argpack,
                          void (*drop_args)(void *),
                          void (*settle)(ScrGen *, ScrPromise *));
/* An async generator whose body is a switched coroutine, as
 * scr_gen_new_stackless's: its steps run on the resumer's stack (the loop's
 * after an await), its awaits suspend through scr_coro_await_prepare and
 * scr_coro_hop_prepare, and its yields store OUT through scr_coro_yield_*.
 * Native targets only. */
ScrGen *scr_async_gen_new_stackless(void (*entry)(ScrFiber *, void *), void *argpack,
                                    void (*drop_args)(void *),
                                    void (*settle)(ScrGen *, ScrPromise *));
/* Runs when return() reaches the generator before its first resume, with
 * the packed arguments still alive: an iterator helper closes its source. */
void scr_gen_set_unstarted_return(ScrGen *g, void (*hook)(void *));
/* The @@toStringTag that util.inspect and Object.prototype.toString print
 * for the generator object: "Generator" (or "AsyncGenerator") unless set,
 * as the compiler does for iterator helpers ("Iterator Helper") and for
 * the array and string iterators it builds as generators. A tag that
 * starts with '!' marks a generator standing in for an object of another
 * class, which these refuse to print. */
void scr_gen_set_tag(ScrGen *g, const char *tag);
/* An adapter generator prints with the tag of the generator it adapts. */
void scr_gen_copy_tag(ScrGen *g, const ScrGen *from);
/* Records the receiver of the call that made `g`, which scr_gen_receiver
 * answers on the generator's fiber. The spawn wrappers of a program that
 * reads a generator's `this` call it; no other generator holds one. It
 * lives in scr_gen_receiver.c, a unit only those programs link. */
void scr_gen_capture_receiver(ScrGen *g);
const char *scr_gen_tag(const ScrGen *g);
/* scr_gen_tag for units that also link without the generator runtime (a
 * library links none): the generator runtime sets it when it creates a
 * generator, so it is set whenever a generator capsule exists. Read it with
 * a relaxed atomic load. */
extern const char *(*scr_gen_tag_reader)(const ScrGen *g);
ScrGen *scr_gen_retain(ScrGen *g);
void scr_gen_release(ScrGen *g); /* NULL-tolerant */
void *scr_gen_retain_v(void *g);
void scr_gen_release_v(void *g);

void scr_gen_resume(ScrGen *g);
void scr_gen_resume_return(ScrGen *g);
/* A valueless next() that answers done (the compiler's own drives). */
bool scr_gen_step(ScrGen *g);
/* The bind barrier's eager step (fn.generator.bindAtCall): a spawn wrapper
 * runs a generator's parameter prologue inside the call, to the barrier at
 * its end — an invisible suspension, which a fiber body writes as the
 * valueless scr_gen_yield_ref and scr_gen_bind then clears from OUT, so the
 * parked generator holds no value in either body form. A synchronous
 * generator reports a bind
 * failure through the caller's exception cell; an async generator's
 * rejection is moved there too, from async_error, so the call throws
 * exactly as Node's does. scr_gen_bind lives in scr_gen_bind.c, a unit only
 * programs with a bind barrier link. */
void scr_gen_bind(ScrGen *g);
/* IteratorClose: a valueless return() whose result is dropped. */
void scr_gen_close(ScrGen *g);
void scr_gen_resume_throw(ScrGen *g);
bool scr_gen_done(ScrGen *g);
/* yield* hands the delegate's own IteratorResult object to the consumer that
 * resumes the delegating generator (15.5.5: the object the delegate's step
 * answered passes through unchanged). The body parks it just before the
 * suspension it answers with; the caller's reference to the step stays with
 * the caller, so parking retains in. A resume with nothing parked answers a
 * fresh record, which is what a suspension at an ordinary yield needs. */
void scr_gen_park_delegate_result(ScrDyn *v);
/* The object parked for the resume that just returned (+1, NULL when the
 * body suspended at an ordinary yield). Moves the slot out. */
ScrDyn *scr_gen_take_delegate_result(ScrGen *g);
/* A checked-value resume's answer: the parked object when the delegation
 * answered, else `fallback` (the record as a dyn). Takes ownership of both
 * and releases the one it does not answer. +1. */
ScrDyn *scr_gen_delegate_result_or(ScrDyn *parked, ScrDyn *fallback);

/* Async-generator resume methods. Reference arguments move into the
 * queued request; every function returns a +1 Promise<IteratorResult>. */
ScrPromise *scr_async_gen_next_none(ScrGen *g);
ScrPromise *scr_async_gen_next_f64(ScrGen *g, double value);
ScrPromise *scr_async_gen_next_bool(ScrGen *g, bool value);
ScrPromise *scr_async_gen_next_ref(ScrGen *g, void *value,
                                   void (*release)(void *));
ScrPromise *scr_async_gen_return_none(ScrGen *g);
ScrPromise *scr_async_gen_return_f64(ScrGen *g, double value);
ScrPromise *scr_async_gen_return_bool(ScrGen *g, bool value);
ScrPromise *scr_async_gen_return_ref(ScrGen *g, void *value,
                                     void (*release)(void *));
ScrPromise *scr_async_gen_throw(ScrGen *g);

/* AsyncGeneratorYield's return path awaits the `.return(v)` argument, so a
 * promise or thenable argument settles the request instead of becoming the
 * result's value. Native promises need nothing here; a checked-dynamic value
 * is answered by the gated async-dyn unit, which boxes promises and adopts
 * thenables and installs this table at startup (scr_async_dyn.c). A program
 * without that unit has no dynamic promise or thenable to await. */
typedef struct ScrAsyncGenDynAwait {
  /* +1: the promise whose fulfilment is the awaited argument, or NULL when
   * the value is neither a promise box nor a thenable. */
  ScrPromise *(*promise)(ScrDyn *value);
  /* +1: a settled promise's fulfilment as the dynamic value it stands for. */
  ScrDyn *(*value)(ScrPromise *settled);
} ScrAsyncGenDynAwait;
extern const ScrAsyncGenDynAwait *scr_async_gen_dyn_await;

/* IN slot (consumer stores before resume; body takes after the yield). */
void scr_gen_in_f64(ScrGen *g, double v);
void scr_gen_in_bool(ScrGen *g, bool v);
void scr_gen_in_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
void scr_gen_in_none(ScrGen *g);
double scr_gen_take_in_f64(void); /* body side: the running fiber's gen */
bool scr_gen_take_in_bool(void);
void *scr_gen_take_in_ref(void); /* +1 moved out; NONE → NULL */
ScrDyn *scr_gen_take_in_dyn(void); /* dyn channel: +1; NONE → undefined */
/* yield* captures next/return/throw before ordinary yield unwinding. Ref
 * converters borrow their typed payload and return an owned dyn value. */
ScrDyn *scr_gen_delegate_resume(ScrDyn *(*next_ref)(void *),
                                ScrDyn *(*return_ref)(void *),
                                ScrDyn *(*caught_ref)(const ScrCaught *));

/* yield* over a typed generator delegate. start runs the first valueless
 * next(); flag 1 marks a typed next channel, which a suspended delegate
 * cannot take undefined into (the SC1071 fence), and flag 2 a completion
 * read as a return type that cannot hold undefined. forward runs right
 * after the delegating body's yield resumes and passes the consumer's
 * next(v), return(v), or throw(e) to the delegate; next is its form for a
 * resume with nothing pending. `modes` packs the next, return, and
 * completion channel transfers (two bits each) and the typed-completion
 * flag (64; 4 for next); the converters box a borrowed ref payload into
 * an owned dyn. All answer whether the delegate is done. */
bool scr_gen_delegate_start(ScrGen *d, unsigned flags);
bool scr_gen_delegate_next(ScrGen *d, unsigned flags, ScrDyn *(*to_dyn)(void *));
bool scr_gen_delegate_forward(ScrGen *d, unsigned modes, ScrDyn *(*next_dyn)(void *),
                              ScrDyn *(*ret_dyn)(void *), ScrDyn *(*done_dyn)(void *));

/* RET slot (consumer parks the `.return(v)` value before resume_return). */
void scr_gen_ret_f64(ScrGen *g, double v);
void scr_gen_ret_bool(ScrGen *g, bool v);
void scr_gen_ret_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
void scr_gen_ret_none(ScrGen *g);

/* OUT slot (body yields / the emitted trampoline completes; consumer
 * takes after resume). The no-gen-argument yield forms run on the CURRENT
 * fiber's generator and switch back to the resumer; control returns when
 * the consumer resumes again (the emitted pending check right after sees
 * an injected .throw payload or the GENRET sentinel). */
void scr_gen_yield_f64(double v);
void scr_gen_yield_bool(bool v);
void scr_gen_yield_ref(void *v, void (*release)(void *)); /* moves */
void scr_async_gen_hop_done(void);
/* An async generator's `return x` whose completion turn awaits x. */
void scr_async_gen_return_awaits(void);
void scr_gen_out_f64(ScrGen *g, double v); /* trampoline completion stores */
void scr_gen_out_bool(ScrGen *g, bool v);
void scr_gen_out_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
bool scr_gen_out_has(ScrGen *g); /* false = undefined completion value */
double scr_gen_take_out_f64(ScrGen *g);
bool scr_gen_take_out_bool(ScrGen *g);
void *scr_gen_take_out_ref(ScrGen *g); /* +1 moved out; NONE → NULL */

/* The trampoline's GENRET epilogue: true iff the sentinel is pending in
 * the ACTIVE cell (also the emitted catch-prologue test in generator
 * bodies). ret_to_out promotes the parked return value to the completion
 * value. gen_of answers the generator a fiber belongs to (borrowed). */
bool scr_exc_genret_pending(void);
void scr_gen_ret_to_out(ScrGen *g);
ScrGen *scr_gen_of_fiber(ScrFiber *f);

#ifdef SCR_RC_AUDIT
long scr_promise_live_count(void);
#endif

void scr_fetch_install(void);
ScrPromise *scr_fetch_input(ScrDyn *input, ScrDyn *init);
ScrDyn *scr_fetch_function(void);
void scr_global_fetch_install(ScrDyn *(*get)(void));
ScrDyn *scr_fetch_request_new(ScrDyn *input, ScrDyn *init);
ScrDyn *scr_fetch_headers_new(ScrDyn *init);
ScrPromise *scr_fetch_static(ScrStr *url, ScrDyn *init); /* +1 promise<Response handle> */
ScrDyn *scr_fetch_response_new(ScrDyn *body, ScrDyn *init); /* borrowed args; +1 Response handle or NULL pending */
ScrDyn *scr_fetch_response_json_static(ScrDyn *data, ScrDyn *init); /* Response.json; borrowed args; +1 Response handle or NULL pending */
ScrDyn *scr_fetch_response_error(void); /* Response.error(); +1 Response handle */
ScrDyn *scr_fetch_response_redirect(ScrDyn *url, ScrDyn *status); /* Response.redirect(url, status?); borrowed args; +1 Response handle or NULL pending */
ScrArr *scr_fetch_response_light(ScrDyn *response); /* @hono/node-server shim: borrowed; +1 string[] */
/* The typed Response property reads (lowerStaticResponseRead): the value
 * sf_response_get models, unboxed; a receiver that is not a Response handle
 * throws Node's "Illegal invocation" TypeError (may throw). */
double scr_fetch_response_status(ScrDyn *response);
bool scr_fetch_response_ok(ScrDyn *response);
ScrStr *scr_fetch_response_status_text(ScrDyn *response); /* +1 */
ScrStr *scr_fetch_response_url(ScrDyn *response); /* +1 */
bool scr_fetch_response_redirected(ScrDyn *response);
ScrStr *scr_fetch_response_type(ScrDyn *response); /* +1 */
bool scr_fetch_response_body_used(ScrDyn *response);
/* A response member as the program's own property lookup reads it: an own
 * override or accessor first (a getter may throw), then the response's state.
 * +1, or NULL with the exception pending. */
ScrDyn *scr_fetch_response_member(ScrDyn *response, const char *key, size_t len);
/* Whether a reader holds the response's body, which streaming a Response
 * reads (a locked ReadableStream). */
bool scr_fetch_response_body_locked(ScrDyn *response);
ScrDyn *scr_fetch_response_headers(ScrDyn *response); /* +1 Headers handle */
ScrDyn *scr_fetch_response_body(ScrDyn *response); /* +1 web-stream handle or null */
ScrDyn *scr_fetch_response_clone(ScrDyn *response); /* +1 Response handle or NULL pending */
/* The typed Headers methods (lowerStaticHeadersCall): the handle's own
 * get/has/forEach, called at a fixed name; borrowed args, result +1. */
ScrDyn *scr_fetch_headers_get(ScrDyn *headers, ScrDyn *name); /* +1 string or null */
bool scr_fetch_headers_has(ScrDyn *headers, ScrDyn *name);
void scr_fetch_headers_for_each(ScrDyn *headers, ScrDyn *callback, ScrDyn *this_arg);
/* The same methods with the argument at its static string type: a typed
 * call does not box the name/value into a checked-dynamic value. */
ScrDyn *scr_fetch_headers_get_str(ScrDyn *headers, ScrStr *name); /* +1 string or null */
bool scr_fetch_headers_has_str(ScrDyn *headers, ScrStr *name);
void scr_fetch_headers_set_str(ScrDyn *headers, ScrStr *name, ScrStr *value);
void scr_fetch_headers_append_str(ScrDyn *headers, ScrStr *name, ScrStr *value);
void scr_fetch_headers_delete_str(ScrDyn *headers, ScrStr *name);
void scr_fetch_headers_for_each_typed(ScrDyn *headers, ScrDyn *callback, ScrDyn *this_arg);
/* The typed RequestInit literal (lowerStaticRequestInit): the fields a
 * static literal names at their static types; absent fields carry a false
 * flag. +1 dictionary for the existing constructor. */
ScrDyn *scr_fetch_request_init(
    bool has_method, ScrStr *method, bool has_headers, ScrDyn *headers,
    bool has_body, ScrDyn *body, bool has_signal, ScrDyn *signal,
    bool has_redirect, ScrStr *redirect, bool has_cache, ScrStr *cache,
    bool has_credentials, ScrStr *credentials, bool has_duplex, ScrStr *duplex);
/* The typed HeadersInit literal (lowerStaticHeadersInit): an empty mutable
 * Headers handle the compiler appends the literal's pairs to. */
ScrDyn *scr_fetch_headers_builder_new(void); /* +1 Headers handle */
void scr_fetch_headers_builder_add(ScrDyn *builder, ScrDyn *name, ScrDyn *value);
ScrPromise *scr_fetch_response_json(ScrDyn *response); /* +1 promise<dyn> */
ScrPromise *scr_fetch_response_text(ScrDyn *response); /* +1 promise<dyn> */
ScrPromise *scr_fetch_response_array_buffer(ScrDyn *response); /* +1 promise<dyn> */
ScrPromise *scr_fetch_response_bytes(ScrDyn *response); /* +1 promise<dyn> */
ScrPromise *scr_fetch_response_blob(ScrDyn *response); /* +1 promise<Blob> */
/* The streaming WebAssembly reader's body read: any BufferSource chunk, at
 * most `limit` bytes, with the reader released when it settles (+1). An
 * answer of null means the body passed `limit`, so no module the build
 * translated can match it. */
ScrPromise *scr_fetch_response_stream_bytes(ScrDyn *response, size_t limit);
ScrDyn *scr_fetch_abort_controller_new(void); /* +1 AbortController handle */
bool scr_dyn_abort_signal_is(const ScrDyn *value); /* `value instanceof AbortSignal` */
/* The typed AbortSignal/AbortController member entries the compiler lowers
 * a typed receiver to (scr_fetch.c, also in the signal-only scr_abort.c
 * build). `signal`/`controller` are borrowed handles; `reason`, `type`,
 * `listener` and `options` are borrowed dyn values. */
ScrDyn *scr_abort_controller_signal(ScrDyn *controller); /* +1 signal or NULL pending */
void scr_abort_controller_abort(ScrDyn *controller, ScrDyn *reason);
bool scr_abort_signal_aborted(ScrDyn *signal);
ScrDyn *scr_abort_signal_reason(ScrDyn *signal); /* +1 */
ScrDyn *scr_abort_signal_onabort(ScrDyn *signal); /* +1 */
void scr_abort_signal_set_onabort(ScrDyn *signal, const ScrDyn *value);
void scr_abort_signal_throw_if_aborted(ScrDyn *signal);
void scr_abort_signal_add_listener(ScrDyn *signal, ScrDyn *type,
                                   ScrDyn *listener, ScrDyn *options);
void scr_abort_signal_remove_listener(ScrDyn *signal, ScrDyn *type,
                                      ScrDyn *listener, ScrDyn *options);
bool scr_abort_signal_dispatch(ScrDyn *signal, ScrDyn *event);
ScrDyn *scr_abort_signal_any_array(ScrArr *signals); /* borrowed elements; +1 */
/* Borrowed number; +1 AbortSignal handle or NULL pending. */
ScrDyn *scr_fetch_abort_timeout(ScrDyn *delay);
ScrDyn *scr_fetch_abort_now(ScrDyn *reason); /* borrowed reason; +1 handle */
ScrDyn *scr_fetch_abort_any(ScrDyn *signals); /* borrowed array; +1 handle or NULL pending */
ScrDyn *scr_fetch_stream_new(ScrDyn *source); /* borrowed source; +1 handle or NULL pending */
ScrDyn *scr_fetch_transform_new(void); /* +1 identity TransformStream handle */
ScrDyn *scr_fetch_stream_from(ScrDyn *iterable); /* borrowed iterable; +1 handle or NULL pending */
ScrDyn *scr_fetch_stream_from_array(
    ScrArr *iterable,
    ScrDyn *(*item)(ScrArr *, double)); /* borrowed array/callback; +1 handle */
ScrDyn *scr_fetch_stream_from_bytes(
    ScrBytes *iterable); /* borrowed bytes; +1 handle */
ScrDyn *scr_fetch_stream_from_string(
    ScrStr *iterable); /* borrowed string; +1 handle */
ScrPromise *scr_fetch_reader_read(ScrDyn *reader); /* borrowed handle; +1 */
/* A read request served by callbacks instead of a promise (the streams
 * spec's readableStreamDefaultReaderRead with a read request; Node's
 * Readable.fromWeb adapter uses one). chunk and error borrow their value;
 * error's reason is NULL when the reader was released. */
typedef struct ScrFetchReadSink {
  void (*chunk)(void *ctx, ScrDyn *value);
  void (*close)(void *ctx);
  void (*error)(void *ctx, ScrDyn *reason);
} ScrFetchReadSink;
/* Queue a sink read request on a reader handle (borrowed). false with a
 * TypeError pending for a value that is not a reader or a released one. */
bool scr_fetch_reader_read_into(ScrDyn *reader, const ScrFetchReadSink *sink, void *ctx);
/* What the fetch unit reaches of checked-dynamic web streams
 * (scr_webstreams.c installs it); NULL in programs without them. */
typedef struct ScrWebStreamBridge {
  /* scr_fetch_reader_read_into for one of their readers. */
  bool (*reader_read_into)(ScrDyn *reader, const ScrFetchReadSink *sink, void *ctx);
  /* Whether a ReadableStream is locked or disturbed, which makes it
   * unusable as a body. */
  bool (*unusable)(const ScrDyn *stream);
  /* Whether a ReadableStream is disturbed: a read, a cancel or a pipe
   * has started on it. */
  bool (*disturbed)(const ScrDyn *stream);
  /* Whether a reader holds a ReadableStream. */
  bool (*locked)(const ScrDyn *stream);
} ScrWebStreamBridge;
extern SCR_TL const ScrWebStreamBridge *scr_web_stream_bridge;
/* The read side of a stream another unit implements, which
 * scr_webstream_readable_over reads: read_into queues one read request on
 * it (false with the exception pending), cancel cancels it (+1 promise),
 * and release drops the context. */
typedef struct ScrWebStreamSource {
  bool (*read_into)(void *ctx, const ScrFetchReadSink *sink, void *sink_ctx);
  ScrPromise *(*cancel)(void *ctx, ScrDyn *reason);
  void (*release)(void *ctx);
  /* Optional: the most bytes the next read_into may produce, so a
   * type: "bytes" stream can ask the source for no more than the pending
   * read's view holds instead of losing the rest of a larger chunk. */
  void (*set_read_limit)(void *ctx, size_t bytes);
} ScrWebStreamSource;
/* A checked-dynamic ReadableStream (+1 handle) with a zero high-water mark
 * that reads one chunk of `source` per pull (scr_webstreams.c). ctx's
 * reference moves in; the stream releases it when it goes away. */
ScrDyn *scr_webstream_readable_over(const ScrWebStreamSource *source, void *ctx);
/* The over-source over an explicit queuing strategy: the strategy's
 * highWaterMark and size (NULL = the default size algorithm) drive the
 * controller's pulls and desiredSize as new ReadableStream(source, strategy)
 * does them. A null or undefined strategy keeps the zero high-water mark.
 * A strategy the check refuses answers NULL with the exception pending and
 * leaves ctx's reference with the caller; otherwise ctx's reference moves
 * in. */
ScrDyn *scr_webstream_readable_over_opts(const ScrWebStreamSource *source, void *ctx,
                                         ScrDyn *strategy);
/* The same source as Node's type: "bytes" stream: a BYOB reader hands the
 * stream its own view and the source's chunks are written into it, with the
 * controller's auto-allocated reads asked for 16 KiB at a time. ctx's
 * reference moves in. */
ScrDyn *scr_webstream_bytes_over(const ScrWebStreamSource *source, void *ctx);
/* Installs the web stream classes (webstream.install): a program whose
 * JavaScript uses a ReadableStream member the fetch unit's streams lack
 * calls it at startup, which links the classes that fetch bodies then
 * stand for. */
void scr_webstream_install(void);
/* The web stream class constructors for checked-dynamic code, by kind
 * (scr_webstreams.c: ReadableStream, ReadableStreamDefaultReader,
 * ReadableStreamDefaultController, CountQueuingStrategy,
 * ByteLengthQueuingStrategy); +1. */
ScrDyn *scr_webstream_class(double kind);
/* `value instanceof <class>` for those classes (value borrowed). */
bool scr_webstream_instanceof(ScrDyn *value, double kind);
/* `ReadableStream.from(iterable)` (webstream.from): the class's static,
 * which steps a synchronous or asynchronous iterable, a compiled generator
 * among them; +1. The call also counts as a runtime iterator step, so a
 * program that passes a generator here registers its member getters. */
ScrDyn *scr_webstream_from(ScrDyn *iterable);
/* node:stream/web's ReadableStreamTee(stream[, cloneForBranch2])
 * (webstream.tee): the two branches of the default tee, the second reading
 * a structuredClone of each chunk when cloneForBranch2 is truthy; an array
 * of the two streams (+1), or NULL with Node's argument TypeError pending. */
ScrDyn *scr_ws_tee_call(ScrDyn *stream, ScrDyn *clone);
/* A TransformStream whose transformer callbacks are native: the web
 * compression streams' zlib transform, flush and cancel (scr_webstreams.c).
 * Each callback runs with `state` (a box made with retain/release/trace) as
 * its capture. `resume`, when given, runs on the readable side's pull: the
 * point a native transformer may enqueue its next output chunk. A NULL
 * cancel leaves Node's default; +1 box, or NULL with the exception pending. */
ScrDyn *scr_webstream_native_transform(ScrDynThunk transform, ScrDynThunk flush, ScrDynThunk cancel,
                                       void *state, void *(*retain)(void *), void (*release)(void *),
                                       void (*trace)(void *, ScrTraceVisit, void *),
                                       bool (*resume)(void *));
/* The transform box's readable and writable streams (+1). */
ScrDyn *scr_webstream_transform_readable(ScrDyn *transform);
ScrDyn *scr_webstream_transform_writable(ScrDyn *transform);
/* Enqueues `chunk` on the controller argument a transformer callback
 * received. False with the exception pending when it is not a
 * TransformStreamDefaultController. */
bool scr_webstream_controller_enqueue(ScrDyn *controller, ScrDyn *chunk);
/* Whether the transform's readable side has an outstanding read request,
 * which a native transformer's next chunk can satisfy. */
bool scr_webstream_controller_has_request(ScrDyn *controller);
/* Settles the pull a native transformer's enqueue satisfied directly (the
 * chunk went to a waiting reader instead of the readable queue). */
void scr_webstream_controller_pull_done(ScrDyn *controller);
/* The transform's readable queue size in the strategy's units (the queued
 * chunk count for a strategy without a size function). */
double scr_webstream_controller_queue_size(ScrDyn *controller);
/* A native transformer enqueued output with no pending read: the writable
 * side must not park the next write for a reader that may never come (Node's
 * compression streams keep their two sides independent). */
void scr_webstream_controller_clear_write_backpressure(ScrDyn *controller);
/* Errors both sides of the transform with `error`, the way a rejecting
 * transform callback does; for a native transformer's asynchronous
 * failure. */
void scr_webstream_controller_fail(ScrDyn *controller, ScrDyn *error);
/* CompressionStream and DecompressionStream (scr_webstream_compress.c):
 * the class constructor webstream.compressClass reads, and the brand test
 * webstream.compressInstanceOf runs. Their kinds are the last two in the
 * frontend's WEB_STREAM_CLASSES order. */
ScrDyn *scr_webstream_compress_class(double kind);
bool scr_webstream_compress_instanceof(ScrDyn *value, double kind);

#endif /* SCR_GENERATOR_H */
