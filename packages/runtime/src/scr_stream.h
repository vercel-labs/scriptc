/* scriptc runtime — node:stream (scr_stream.c). Included by scr_runtime.h,
 * which says where new declarations go. */
#ifndef SCR_STREAM_H
#define SCR_STREAM_H

#include "scr_events_emitter.h"

/* ── node:stream (scr_stream.c, link-gated by moduleUsesStream) ───────
 * The runtime-provided stream classes (Readable/Writable/Duplex/
 * Transform/PassThrough) behind the options-object constructor forms.
 * ONE layout for all five: the ScrEmitter prefix (so every emitter
 * mechanism — listener registry, emit dispatch, upcasts — applies
 * unchanged) plus a lazily-detailed state block. User `extends` of these
 * classes compiles (phase 2): the emitted subclass struct embeds this
 * full prefix (one extra slot over an emitter subclass — the state
 * pointer), allocation stamps the SUBCLASS vtable and display name and
 * leaves st NULL, and the constructor's super(options) call lands on a
 * scr_stream_init_* entry below. Stream identity for such instances is
 * preorder-interval membership under a runtime stream vtable (main()
 * stamps the intervals, the emitter-vt story).
 *
 * Event timing: Node defers most stream emissions by a process.nextTick.
 * Here those deferrals ride a dedicated TICK QUEUE drained at the top of
 * every loop turn (before the events/net/timer stations — the closest
 * station to nextTick; SEMANTICS.md documents the microtask-order
 * divergence), registered via scr_loop_set_stream at install. Emits run
 * user code synchronously on the dispatching stack and may leave an
 * exception pending, exactly like scr_emitter_emit — an unhandled
 * 'error' event throws its payload (Node's crash).
 *
 * Ownership: constructors take their option callbacks +1 (moves);
 * chunks are BORROWED at push/write (the buffer retains its copy);
 * chaining forms return the receiver +1; read()/errored answer +1 or
 * NULL. The *_done completion entries take err/data +1 (moves) — they
 * are called by compiler-emitted completion-callback closures. */
typedef struct ScrStreamState ScrStreamState;
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
/* events.addAbortListener (scr_events_add_abort_listener): passed to the
 * signal-taking stream and readline entry points by programs that link
 * the event-target unit. */
typedef ScrDyn *(*ScrAbortAddFn)(ScrDyn *signal, ScrDyn *listener);

typedef struct ScrStream {
  size_t rc;
  const ScrVt *vt;
  ScrEeReg *reg;   /* ScrEmitter prefix */
  const char *cls; /* ScrEmitter prefix (display name) */
  ScrStreamState *st;
} ScrStream;

/* The vtable of an object boxed as an "object:" typed ref, which may be any
 * program class instance: NULL for one with a class id in its rc word
 * (scr_rc.h), which has no vtable word and is no stream. */
static inline const ScrVt *scr_stream_vt_of(const ScrStream *s) {
  return scr_rc_class_id(s) == 0 ? s->vt : NULL;
}

extern SCR_TL ScrVt scr_readable_vt, scr_writable_vt, scr_duplex_vt,
    scr_transform_vt, scr_passthrough_vt; /* main() stamps pre/post */

/* Compiler-emitted option-callback invoke adapters (the leading-`this`
 * closures): the runtime calls the user's read/write/final/destroy/
 * transform/flush through these. */
typedef void (*ScrStreamReadInv)(ScrClosure *cb, ScrStream *s, double size);
typedef void (*ScrStreamChunkInv)(ScrClosure *cb, ScrStream *s, ScrBytes *chunk);
typedef void (*ScrStreamPlainInv)(ScrClosure *cb, ScrStream *s);
typedef void (*ScrStreamErrInv)(ScrClosure *cb, ScrStream *s, ScrError *err);
/* writev(chunks, callback): chunks is the batch's dyn array (borrowed). */
typedef void (*ScrStreamWritevInv)(ScrClosure *cb, ScrStream *s, struct ScrDyn *chunks);

/* Constructors (+1 result; option callbacks MOVE; NULL = absent). hwm < 0
 * means the byte default (65536 — Node 24's getDefaultHighWaterMark). */
ScrStream *scr_stream_new_readable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_writable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_duplex(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_transform(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_passthrough(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);

/* Subclass initialization (the emitted super(options) call over an
 * ALREADY-ALLOCATED subclass struct — same tails as the constructors;
 * receiver borrowed, callbacks move). Overridden underscore methods
 * (_read/_write/...) arrive as compiler-synthesized wrapper closures
 * that dispatch through the receiver's vtable. */
void scr_stream_init_readable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_writable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_duplex(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_transform(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_passthrough(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);

/* The dyn-options twins (a checked-dynamic options record at
 * construction — `super(options)` forwarding a JS-lane parameter, `new
 * Readable(dynVar)`): the option walk runs at runtime with Node's own
 * reading rules (unknown keys ignored; consumed-but-unlowered options
 * throw the "not supported yet" Error — MAY THROW, NULL result / no init
 * with the exception pending). opts is BORROWED; the fallback closures
 * (a subclass's overridden underscore-method wrappers, shadowed by
 * options callbacks per Node's instance-property rule) MOVE. */
ScrStream *scr_stream_new_readable_dyn(struct ScrDyn *opts);
/* Sets the readable-only stream/iter protocol method on `prototype`
 * (Readable.prototype, or a stream view's prototype). */
void scr_stream_install_to_async_streamable(struct ScrDyn *prototype);
/* Sets [Symbol.asyncDispose] on `prototype` the same way, running on the
 * stream the receiver holds. */
void scr_stream_install_async_dispose(struct ScrDyn *prototype);
/* Node's TypeError for a stream prototype method whose receiver holds no
 * stream: a nullish receiver names the member it could not read, and any
 * other value names the prototype the method belongs to. Both stream
 * dispatchers throw this one error, so a program sees the same answer whether
 * its streams come from the class registry or from the shared prototype. */
void scr_stream_incompatible_receiver(const struct ScrDyn *self, const char *method,
                                      const char *owner);
void scr_stream_worker_stdio(void);
ScrStream *scr_stream_new_writable_dyn(struct ScrDyn *opts);
/* The general stream representation's conversions (+1): a child's bridged
 * stdio stream by key (NULL when unpiped), and process.stdout/stderr as a
 * Writable (fd 1 or 2). */
ScrStream *scr_stream_child_stdio(void *child, const char *key, size_t key_len);
ScrStream *scr_stream_stdio_writable(double fd);
/* readable.pipe() under the general representation: a converted
 * process.stdout / process.stderr destination is never ended (dst +1). */
ScrStream *scr_stream_pipe_general(ScrStream *src, ScrStream *dst, bool end);
/* A boxed native stream out of a checked-dynamic pipeline stage (+1), or
 * NULL with `message` thrown as the not-supported Error. */
ScrStream *scr_stream_unbox_dyn(const struct ScrDyn *value, const ScrStr *message);
/* The readable a stream/consumers call reads (+1): a native stream, or a
 * web ReadableStream as Readable.from builds one (Node's consumers iterate
 * their argument); NULL with `message` thrown for every other value. */
ScrStream *scr_stream_consumer_source(const struct ScrDyn *value, const ScrStr *message);
/* Whether pipeline() keeps a checked-dynamic first stage as an iterable
 * to pump rather than as a stream (false with an exception pending when
 * reading the value's members throws). */
bool scr_stream_dyn_iterable_source(const struct ScrDyn *value);
/* Whether a checked-dynamic source's value reaches the next function
 * stage as itself: Node's makeAsyncIterable answers an iterable, and a
 * native readable stream answers its iterator; a JS stream-like object
 * goes as the generator over it. */
bool scr_stream_dyn_hands_value(const struct ScrDyn *value);
/* A checked-dynamic pipeline() stage the pipeline takes as a stream: a
 * native stream (+1), or Duplex.from of a value that is not stream-like
 * or a function, which the pipeline uses without piping into it; NULL
 * with an exception otherwise (`message` for the unsupported shapes). */
ScrStream *scr_stream_unbox_dyn_stage(const struct ScrDyn *value, const ScrStr *message);
/* The iterable pipeline() pumps for a checked-dynamic first stage: a
 * source function's result when `returned`, else a { readable, writable }
 * pair's readable side or the value (+1, or NULL with an exception). */
struct ScrDyn *scr_stream_dyn_source_value(const struct ScrDyn *value, bool returned);
/* An untyped function stage's result before the last pipeline stage: the
 * async iterable itself (+1), or NULL with ERR_INVALID_RETURN_VALUE. */
struct ScrDyn *scr_stream_dyn_transform_result(const struct ScrDyn *value, const ScrStr *label);
/* duplexify's function body: the value the function answered, when it is
 * a synchronous or asynchronous iterable or a native readable stream
 * (+1), else NULL with the "body" form of ERR_INVALID_RETURN_VALUE. */
struct ScrDyn *scr_stream_duplex_body_value(const struct ScrDyn *value);
/* Handles that are Transforms (ScrDynHandleOps.transform: Cipheriv and
 * Decipheriv). scr_stream_of_handle: the handle's Transform (+1), built on
 * first use, or NULL when the value is not such a handle.
 * stream.handleStream: the same, throwing the coded SC2020 error for any
 * other value. */
ScrStream *scr_stream_of_handle(const struct ScrDyn *value);
ScrStream *scr_stream_handle(const struct ScrDyn *value);
/* Checked-dynamic stream slots (scr_stream_dyn.c): the native stream a
 * value boxes with the requested side (1 readable, 2 writable; +1, or
 * NULL), and readable.pipe()/unpipe() for a destination that is not a
 * native stream. */
ScrStream *scr_stream_dyn_native(const struct ScrDyn *value, double side);
void scr_stream_pipe_dyn(ScrStream *src, struct ScrDyn *src_box, struct ScrDyn *dest, bool end);
void scr_stream_unpipe_dyn(ScrStream *src, struct ScrDyn *dest);
ScrStream *scr_stream_new_duplex_dyn(struct ScrDyn *opts);
ScrStream *scr_stream_new_transform_dyn(struct ScrDyn *opts);
ScrStream *scr_stream_new_passthrough_dyn(struct ScrDyn *opts);
void scr_stream_init_readable_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_writable_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_duplex_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_transform_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_passthrough_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);

/* Readable.toWeb(readable[, options]) (scr_stream_to_web.c): a web
 * ReadableStream over the readable's chunks. +1. flags bit 1 asks for a byte
 * stream. */
struct ScrDyn *scr_stream_to_web_readable(ScrStream *s, double flags);
/* Readable.toWeb with an options strategy: the strategy (borrowed; NULL for
 * none) supplies the stream's highWaterMark and size, as Node's adapter
 * passes options.strategy to the ReadableStream constructor. */
struct ScrDyn *scr_stream_to_web_readable_opts(ScrStream *s, double flags, struct ScrDyn *strategy);
/* The same over a checked-dynamic value (a boxed native stream unwraps; any
 * other value throws the not-supported Error). */
struct ScrDyn *scr_stream_to_web_readable_dyn(const struct ScrDyn *value, double flags);
struct ScrDyn *scr_stream_to_web_readable_dyn_opts(const struct ScrDyn *value, double flags,
                                                   struct ScrDyn *strategy);
/* Writable.toWeb(writable) (scr_stream_writable_to_web.c): a web
 * WritableStream over the writable, +1. */
struct ScrDyn *scr_stream_writable_to_web(ScrStream *w, double flags);
/* The same over a checked-dynamic value: any object with write() and on()
 * adapts, as Node's adapter accepts; a value without them throws
 * ERR_INVALID_ARG_TYPE. */
struct ScrDyn *scr_stream_writable_to_web_dyn(const struct ScrDyn *value, double flags);

/* Duplex.toWeb(duplex[, options]) (scr_stream_to_web_pair.c): the
 * { writable, readable } pair of web streams over the duplex, +1. flags bit
 * 1 asks for a byte readable side (options.readableType === 'bytes'). */
struct ScrDyn *scr_stream_to_web_duplex(ScrStream *d, double flags);
/* The same over a checked-dynamic value: a boxed native Duplex unwraps; any
 * other value throws ERR_INVALID_ARG_TYPE. */
struct ScrDyn *scr_stream_to_web_duplex_dyn(const struct ScrDyn *value, double flags);

/* stream.duplexPair([options]) (scr_stream_pair.c): two Duplexes connected to
 * each other, as a +1 array of the two streams. options is borrowed and
 * builds both sides; NULL means none. */
ScrArr *scr_stream_duplexpair(struct ScrDyn *options);

/* readable.wrap(stream) (scr_stream_wrap.c): reads the native readable into
 * this one (its chunks pushed here, this one ended and destroyed with it),
 * answering this readable +1. The dyn form throws the not-supported Error
 * for a value that is not a native readable stream. */
ScrStream *scr_stream_wrap(ScrStream *self, ScrStream *src);
ScrStream *scr_stream_wrap_dyn(ScrStream *self, const struct ScrDyn *value);

/* Writable.fromWeb(writableStream[, options]) (scr_stream_from_web_writable.c):
 * a Writable over the web stream's writer, +1, or NULL with
 * ERR_INVALID_ARG_TYPE pending for a value that is not a WritableStream. */
ScrStream *scr_stream_writable_from_web(struct ScrDyn *web, double flags);
/* The same with the options: flags bit 2 objectMode and bit 4
 * decodeStrings: false; hwm < 0 takes the default; signal may be NULL. */
ScrStream *scr_stream_writable_from_web_opts(struct ScrDyn *web, double flags, double hwm,
                                             struct ScrDyn *signal);
/* Duplex.fromWeb(pair[, options]) (scr_stream_duplex_from_web.c): a Duplex
 * over the pair's web readable and writable, +1, or NULL with
 * ERR_INVALID_ARG_TYPE pending. */
ScrStream *scr_stream_duplex_from_web(struct ScrDyn *pair, double flags);
/* The web stream unit's pair adaptation (set by its install): a value with
 * web ReadableStream and WritableStream members answers a Duplex over the
 * pair (+1) — a web { readable, writable } pair, or a TransformStream whose
 * members are the same — in the mode `flags` names (scr_stream_duplex_from_web's
 * flags), and any other value answers NULL with nothing pending. */
extern ScrStream *(*scr_stream_web_pair_hook)(struct ScrDyn *value, double flags);
/* The same with the options: flags bit 1 allowHalfOpen, bit 2 objectMode,
 * bit 4 decodeStrings: false. Bit 8 marks a pipeline stage's adaptation,
 * whose chunks are web values (null passes through, where Duplex.fromWeb
 * ends its readable on one and rejects a null write). hwm < 0 takes the
 * default; encoding is NULL when absent; signal may be NULL. */
ScrStream *scr_stream_duplex_from_web_opts(struct ScrDyn *pair, double flags, double hwm,
                                           struct ScrDyn *signal, struct ScrStr *encoding);

/* stream.setDefaultHighWaterMark(objectMode, value) and
 * stream.getDefaultHighWaterMark(objectMode): what a stream created without
 * a highWaterMark takes (64 KiB bytes on every platform except win32's
 * 16 KiB; 16 objects), and what a program can change them to. */
void scr_stream_set_default_hwm(bool object_mode, double value);
double scr_stream_get_default_hwm(bool object_mode);

/* stream.finished(s, cb) — the callback form: cb fires once at the
 * stream's terminal point (right after 'close'; asynchronously when
 * already closed) through the ErrInv ABI with the finish status (NULL /
 * the error / ERR_STREAM_PREMATURE_CLOSE). Returns the +1 CLEANUP
 * closure (a () => void unhooking the callback). cb MOVES. A registered
 * watcher marks lifecycle errors handled (no unhandled-'error' crash —
 * Node's eos registers listeners). */
ScrClosure *scr_stream_finished(ScrStream *s, ScrClosure *cb, ScrStreamErrInv inv);
/* finished() for a watcher that must report at the stream's close step even
 * when the stream does not emit 'close' (emitClose off), so an owner such as
 * an adapter can let go of the stream. */
ScrClosure *scr_stream_finished_always(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamErrInv inv);
/* The dyn-valued finished/pipeline callback inv (a mustCall wrapper in
 * the slot): success calls with NO arguments, errors box through the
 * boundary encoding. cb's cap boxes the dyn callable. */
void scr_stream_finished_dyn_inv(ScrClosure *cb, ScrStream *s, ScrError *err);
/* stream.pipeline(s1..sn, cb) — the callback form over stream arguments
 * (pipeline.js): pipes each pair, destroys the unfinished streams with
 * the first error, and calls cb on a nextTick once every stream's eos
 * watcher finished, with that error (or NULL). Streams borrowed; cb
 * MOVES; answers the destination +1 (pipeline's return value), or NULL
 * with ERR_STREAM_UNABLE_TO_PIPE / ERR_INVALID_ARG_TYPE pending. */
ScrStream *scr_stream_pipeline(double n, ScrStream **streams, ScrClosure *cb, ScrStreamErrInv inv);
/* The dyn-valued twins (the callback as a checked-dynamic value —
 * mustCall wrappers; borrowed). */
ScrClosure *scr_stream_finished_dyn(ScrStream *s, struct ScrDyn *cb);
ScrStream *scr_stream_pipeline_dyn(double n, ScrStream **streams, struct ScrDyn *cb);
/* pipeline(...[, cb]) with function stages (pipeline.js): positions bit j
 * marks the j-th of the n + count stages a function. A function at
 * position 0 is a source function, called with only its options. flags
 * bits 1-2: the last stage is a function destination (2: an async
 * function whose promise, boxed through box, carries the value to the
 * callback), and pipeline() answers a PassThrough. Other stages get the
 * previous stream itself or the previous stage's async generator. mask
 * bit i: function i takes { signal } (the pipeline's own AbortSignal,
 * aborted through abort when the pipeline finishes). The last generator
 * of each run that a stream follows is pumped (pumpToNode) through its
 * three helpers in `helpers`: next/ret answer the resume's promise, read
 * maps its IteratorResult to the value or scr_stream_from_done. Streams
 * and closures borrowed (helpers, box, signal and abort NULL when
 * unused); cb moves. */
ScrStream *scr_stream_pipeline_stages(double n, ScrStream **streams, double count,
                                      ScrClosure **stages, double positions, double flags,
                                      double mask, ScrClosure **helpers, ScrClosure *box,
                                      struct ScrDyn *signal, ScrClosure *abort, ScrClosure *cb,
                                      ScrStreamErrInv inv);
ScrStream *scr_stream_compose_stages(double n, ScrStream **streams, double count, ScrClosure **stages,
                                     double positions, double flags, double mask, ScrClosure **helpers,
                                     ScrClosure *box, ScrDyn *signal, ScrClosure *abort);
ScrStream *scr_stream_pipeline_stages_dyn(double n, ScrStream **streams, double count,
                                          ScrClosure **stages, double positions, double flags,
                                          double mask, ScrClosure **helpers, ScrClosure *box,
                                          struct ScrDyn *signal, ScrClosure *abort,
                                          struct ScrDyn *cb);
struct ScrPromise *scr_sp_pipeline_stages(double n, ScrStream **streams, double count,
                                          ScrClosure **stages, double positions, double flags,
                                          double mask, ScrClosure **helpers, ScrClosure *box,
                                          struct ScrDyn *signal, ScrClosure *abort);
/* stream.compose(s1..sn): a pipeline over the streams and a Duplex that
 * writes to the first and reads from the last (compose.js). One stream
 * answers itself (Duplex.from of a duplex). +1, or NULL with
 * ERR_MISSING_ARGS / ERR_INVALID_ARG_VALUE pending. Streams borrowed. */
ScrStream *scr_stream_compose(double n, ScrStream **streams);

/* Emitted subclass RC/trace delegates for the state block (NULL-safe —
 * an exception before super(options) leaves st unset). The registry
 * slot rides scr_emitter_reg_* like any emitter subclass. */
void scr_stream_st_release(ScrStreamState *st);
void scr_stream_st_gcfree(ScrStreamState *st);
void scr_stream_st_trace(ScrStreamState *st, ScrTraceVisit visit, void *ctx);

/* The dyn-flavored completion-callback glues (the JS lane's implicitly-
 * any option callbacks / underscore methods): the emitted invoke thunks
 * mint a callable dyn (scr_dyn_new_func) over a 1-cap closure boxing the
 * retained stream, with the kind's glue — arguments arrive as dyn
 * values (error: null/undefined, a {message} object, or a string;
 * transform/flush data: bytes, a string, or absent). */
typedef struct ScrDyn ScrDyn; /* full declaration below (C11 repeat) */
ScrDyn *scr_stream_done_dyn_w(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_f(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_d(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_t(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_l(ScrClosure *clo, ScrDyn *const *args, size_t argc);

/* The readable surface. push/unshift borrow their chunk (strings convert
 * utf8, Node's decodeStrings default); push answers the below-hwm bool. */
bool scr_stream_push(ScrStream *s, ScrBytes *chunk);
/* readable.push(chunk) from a program: a non-Buffer view becomes a Buffer
 * over the same bytes in byte mode. */
bool scr_stream_push_view(ScrStream *s, ScrBytes *chunk);
bool scr_stream_push_str(ScrStream *s, ScrStr *str);
/* push(chunk, enc): the per-call literal encoding (canonical); overrides
 * the stream's defaultEncoding. Borrows both. */
bool scr_stream_push_str_enc(ScrStream *s, ScrStr *str, ScrStr *enc);
/* The defaultEncoding option's push side: how push(string) decodes chunks
 * (Buffer.from(chunk, enc)). Canonical literal, never "utf8". Receiver
 * answers +1 (the setEncoding chaining shape). */
ScrStream *scr_stream_set_push_encoding(ScrStream *s, ScrStr *enc);
bool scr_stream_push_null(ScrStream *s);
bool scr_stream_unshift(ScrStream *s, ScrBytes *chunk);
bool scr_stream_unshift_str(ScrStream *s, ScrStr *str);
bool scr_stream_unshift_dyn(ScrStream *s, const ScrDyn *d);
ScrBytes *scr_stream_read(ScrStream *s, double size);
ScrStream *scr_stream_on_dyn(ScrStream *s, ScrStr *name, ScrDyn *cb, bool once, bool prepend);
ScrDyn *scr_stream_read_dyn(ScrStream *s, ScrDyn *size); /* +1, or NULL with the exception pending; a NaN size = all/first; throws once encoded (the static type is Buffer|null) */
/* setEncoding(enc): string-chunk mode — pushes decode through the
 * StringDecoder, 'data' delivers strings (the emit ABI carries both
 * payload slots; see scr_stream_emit_data), lengths count JS string
 * units. Borrows the canonical encoding name; receiver +1. */
ScrStream *scr_stream_set_encoding(ScrStream *s, ScrStr *enc);
/* Readable.from's `encoding` option value at run time: an explicitly falsy
 * value leaves the readable undecoded; a truthy one validates like the state
 * constructor (ERR_UNKNOWN_ENCODING thrown) and installs the decoder with
 * its spelling. Borrows v; answers the stream (+1). */
ScrStream *scr_stream_set_encoding_option(ScrStream *s, const struct ScrDyn *v);
/* readableEncoding: NULL (null) without a decoder, else the `encoding`
 * option as the program spelled it, or the decoder's canonical name after
 * setEncoding(). +1. scr_stream_set_encoding_name records an option's
 * spelling once its decoder is installed (name borrowed; answers the
 * receiver +1). */
ScrStr *scr_stream_readable_encoding(ScrStream *s);
ScrStream *scr_stream_set_encoding_name(ScrStream *s, ScrStr *name);
typedef struct ScrPromise ScrPromise; /* full declaration below (C11 repeat) */
/* for-await: a +1 promise of the next chunk — buffered content (one
 * whole entry in Readable.from mode, the whole buffer otherwise —
 * Node's iterator read()), the EOF sentinel (an empty Buffer / dyn
 * undefined), or a rejection with the stream's error. The _dyn twin
 * boxes by runtime tag (the JS lane; encoded chunks arrive as dyn
 * strings); the typed form throws on encoded streams (chunks are
 * Buffers in typed code). At most one parked waiter (the loop awaits
 * each chunk before asking again). */
bool scr_stream_push_dyn(ScrStream *s, const ScrDyn *d);       /* borrows d; tag dispatch */
bool scr_stream_write_dyn(ScrStream *s, const ScrDyn *d, ScrClosure *cb); /* cb moves */
/* write(chunk, encoding, cb): enc borrowed, NULL or undefined when absent */
bool scr_stream_write_enc(ScrStream *s, const ScrDyn *chunk, ScrDyn *enc, ScrClosure *cb);
ScrPromise *scr_stream_next_chunk(ScrStream *s);
ScrPromise *scr_stream_next_chunk_dyn(ScrStream *s);
/* One buffered chunk per read (Readable.toWeb's 'data' granularity). */
ScrPromise *scr_stream_next_chunk_dyn_single(ScrStream *s);
/* Whether the readable side buffers object entries (objectMode). */
bool scr_stream_readable_object_entries(ScrStream *s);
/* The same step resolving with an iterator result ({ value, done }). */
ScrPromise *scr_stream_next_result_dyn(ScrStream *s);
/* readable.iterator([options]) (scr_stream_iterator.c): the async iterator
 * over the readable's chunks, +1. destroyOnReturn is the frontend's literal
 * answer; a checked-dynamic options object is read when iteration completes. */
struct ScrDyn *scr_stream_iterator(ScrStream *s, bool destroy_on_return);
/* The same for a checked-dynamic receiver, validating the options. */
/* Installed by the iterator unit (scr_stream_iterator.c) so the stream unit's
 * checked-dynamic dispatch links it only when the unit is present. */
/* Marks the stream's next error as consumed by an internal listener (the
 * iterator's throw): it still reaches stream.errored and user listeners but is
 * not an unhandled 'error' event. */
void scr_stream_next_error_consumed(ScrStream *s);
extern struct ScrDyn *(*scr_stream_iterator_hook)(ScrStream *s, struct ScrDyn *const *args,
                                                 size_t argc);
extern struct ScrDyn *(*scr_stream_class_prototype_hook)(const char *cls);
extern void (*scr_stream_view_attach_hook)(struct ScrDyn *view, ScrStream *s);
extern struct ScrStream *(*scr_stream_view_stream_hook)(struct ScrDyn *view);
struct ScrDyn *scr_stream_dyn_iterator(ScrStream *s, struct ScrDyn *const *args, size_t argc);
/* The native readable stream behind a checked-dynamic value (+1), or NULL. */
ScrStream *scr_stream_native_readable_of_dyn(const struct ScrDyn *value);
/* The stream a view holds for a prototype method that runs on its receiver
 * (+1), or NULL. */
ScrStream *scr_stream_view_receiver_stream(const struct ScrDyn *view);
/* The native stream behind a checked-dynamic value (+1), either side, or
 * NULL for a value that holds none. */
ScrStream *scr_stream_native_of_dyn(const struct ScrDyn *value);
/* unshift(chunk[, encoding]) from a checked-dynamic call: object-mode
 * chunks, string encodings and Node's boolean answer. */
struct ScrDyn *scr_stream_dyn_unshift(struct ScrStream *stream, struct ScrDyn *const *args,
                                      size_t argc);
/* destroy(err, cb) from a checked-dynamic call: cb runs as the destroy step
 * completes, synchronously for the default destroy, with the error that step
 * reports (a _destroy hook's own, or null). */
void scr_stream_destroy_dyn(struct ScrStream *s, ScrError *err, struct ScrDyn *cb);
/* for await over a checked-dynamic value in a program with streams
 * (scr_stream_ops.c): a native readable stream iterates as a typed loop
 * does; any other value takes scr_dyn_async_iterator_open. */
struct ScrDyn *scr_stream_dyn_async_iterator_open(struct ScrDyn *value, ScrStr *spell);
/* node:stream/promises — the promise forms over the finished/pipeline
 * machinery above: a pending void promise the terminal watcher settles
 * (fulfilled on a clean finish, rejected with the finish status
 * otherwise — the stream's error or ERR_STREAM_PREMATURE_CLOSE).
 * Streams borrowed; +1 promises. */
ScrPromise *scr_sp_finished(ScrStream *s);
ScrPromise *scr_sp_pipeline(double n, ScrStream **streams);
/* node:stream/consumers — the promise consumers over the readable
 * machinery: accumulate every chunk (string chunks as their utf8 bytes)
 * and settle at the terminal point (right after 'close', the eos timing
 * Node's consumers share) — text answers the utf8 decode, json parses
 * the text (malformed input rejects with the parse's SyntaxError; the
 * result is a +1 dyn tree), buffer the concatenated bytes, arrayBuffer
 * a +1 ArrayBuffer dyn over them. Stream errors reject; an early close
 * rejects ERR_STREAM_PREMATURE_CLOSE; a stream with no readable side
 * rejects Node's async-iterable TypeError.
 * Streams borrowed; +1 promises. */
ScrPromise *scr_sc_text(ScrStream *s);
ScrPromise *scr_sc_json(ScrStream *s);
ScrPromise *scr_sc_buffer(ScrStream *s);
ScrPromise *scr_sc_array_buffer(ScrStream *s);
ScrPromise *scr_sc_bytes(ScrStream *s); /* sc_buffer's bytes as a plain Uint8Array */
ScrPromise *scr_sc_blob(ScrStream *s);  /* the chunks as a Blob (type "") */
/* Readable.from over a typed source: arr holds the string or Buffer
 * elements (one element under SCR_FROM_SINGLE, from.js's string/Buffer
 * case). Elements push lazily, one _read at a time, as whole entries
 * unless SCR_FROM_BYTE_MODE ({ objectMode: false }). hwm applies under
 * SCR_FROM_HAS_HWM. +1, or NULL with ERR_INVALID_ARG_VALUE pending.
 * Borrows arr. */
enum {
  SCR_FROM_STRINGS = 1,
  SCR_FROM_SINGLE = 2,
  SCR_FROM_BYTE_MODE = 4,
  SCR_FROM_HAS_HWM = 8,
  SCR_FROM_DEFAULT_HWM = 16, /* a nullish highWaterMark: the mode's default */
  SCR_FROM_DUPLEX = 32,      /* Duplex.from: a Duplexify with its writable side off */
};
ScrStream *scr_stream_from_arr(ScrArr *arr, double flags, double hwm);
/* Readable.from(iterable, options) over a checked-dynamic source: a
 * string or Buffer, an array (read by index), or any other iterable or
 * async iterable, whose iterator from.js takes before reading the
 * options; options objectMode and highWaterMark. +1, or NULL with the
 * error pending (ERR_INVALID_ARG_TYPE for a non-iterable). Borrows. */
ScrStream *scr_stream_from_dyn(ScrDyn *src, ScrDyn *opts);
/* The from.js stream over a checked-dynamic iterator (scr_stream_ops.c),
 * async_iter when it came from Symbol.asyncIterator. iter moves; +1, or
 * NULL with ERR_INVALID_ARG_VALUE pending for a bad highWaterMark. */
ScrStream *scr_stream_from_dyn_iter(ScrDyn *iter, bool async_iter, double flags, double hwm);
/* Readable.from over a class iterator: the compiler opens it and passes a
 * checked-dynamic { next } object over it (borrowed), with SCR_FROM_*
 * flags. +1, or NULL with ERR_INVALID_ARG_VALUE pending. */
ScrStream *scr_stream_from_iter(ScrDyn *iter, double flags, double hwm);
ScrStream *scr_stream_from_async_iter(ScrDyn *iter, double flags, double hwm);
/* One checked-dynamic value into a Readable.from stream: a whole entry in
 * object mode, a chunk in byte mode. null, values other than strings and
 * Buffers in object mode, and byte mode's chunk errors destroy the stream
 * and answer -1; otherwise push()'s answer. Borrows v. */
int scr_stream_from_push(ScrStream *s, const ScrDyn *v);
/* The from.js stream around native read/destroy callbacks (moved), with
 * SCR_FROM_* option flags: +1, or NULL with ERR_INVALID_ARG_VALUE
 * pending for a bad highWaterMark. */
ScrStream *scr_stream_new_from_readable(ScrClosure *read, ScrStreamReadInv read_inv,
                                        ScrClosure *destroy, ScrStreamErrInv destroy_inv,
                                        double flags, double hwm);
struct ScrGen;
/* Readable.from over a compiled generator (scr_stream_ops.c). The
 * compiler's helpers (borrowed) take the generator: next/ret answer the
 * next value or the done marker (scr_stream_from_done) and thr takes the
 * error as a checked-dynamic value; for an async generator they answer
 * the resume's promise and `read` turns its IteratorResult into the value
 * or the marker. g borrowed; +1, or NULL with the error pending. */
ScrStream *scr_stream_from_gen(struct ScrGen *g, ScrClosure *next, ScrClosure *ret, ScrClosure *thr,
                               double flags, double hwm);
ScrStream *scr_stream_from_async_gen(struct ScrGen *g, ScrClosure *next, ScrClosure *read,
                                     ScrClosure *ret, ScrClosure *thr, double flags,
                                     double hwm);
ScrDyn *scr_stream_from_done(void); /* +1, the process-lived marker (scr_stream.c) */
ScrStream *scr_stream_pause(ScrStream *s);            /* recv +1 */
/* Whether the stream's lifecycle emits 'close' (the emitClose option). */
bool scr_stream_emits_close(ScrStream *s);
/* Whether the stream's lifecycle emits 'close' (the emitClose option). */
bool scr_stream_emits_close(ScrStream *s);
ScrStream *scr_stream_resume(ScrStream *s);           /* recv +1 */
bool scr_stream_is_paused(ScrStream *s);
double scr_stream_flowing(ScrStream *s); /* -1 = null, 0 = false, 1 = true */
ScrStream *scr_stream_pipe(ScrStream *src, ScrStream *dst, bool end); /* dst +1 */
ScrStream *scr_stream_unpipe(ScrStream *src, ScrStream *dst /*NULL = all*/); /* recv +1 */
/* Node's pipe lifecycle: pipe() registers listeners on the destination
 * ('unpipe', 'error', 'close', 'finish') and on a source piped with end:
 * false ('end'), so the destination hears 'unpipe' when it finishes,
 * closes or errors; unpipe pauses the source, with 'pause', once it pipes
 * nowhere. scr_stream_pipe and scr_stream_unpipe call through
 * scr_stream_pipe_ops when it is set. scr_stream_pipe_events.c sets it to
 * scr_stream_pipe_events_ops (the implementation, in scr_stream.c beside
 * the state it reads) in a program that pipes; any other program keeps
 * the table NULL and links none of the implementation. */
typedef struct ScrStreamPipeOps {
  void (*listen)(ScrStream *src, ScrStream *dst, bool end);
  ScrStream *(*unpipe)(ScrStream *src, ScrStream *dst);
} ScrStreamPipeOps;
extern const ScrStreamPipeOps *scr_stream_pipe_ops;
extern const ScrStreamPipeOps scr_stream_pipe_events_ops;

/* The writable surface. write borrows its chunk; cb (when non-NULL)
 * MOVES and fires after the chunk's user write completes. */
bool scr_stream_write(ScrStream *s, ScrBytes *chunk, ScrClosure *cb /*moves*/);
bool scr_stream_write_str(ScrStream *s, ScrStr *str, ScrClosure *cb /*moves*/);
bool scr_stream_write_null(ScrStream *s); /* throws ERR_STREAM_NULL_VALUES */
ScrStream *scr_stream_end(ScrStream *s, ScrBytes *chunk_b, ScrStr *chunk_s,
                           ScrClosure *cb /*moves*/); /* recv +1 */
void scr_stream_cork(ScrStream *s);
void scr_stream_uncork(ScrStream *s);

#ifdef SCR_STREAM_WRITE_ERRORS
/* An error-first write callback: wraps the user's zero-argument closure
 * (which MOVES) so the compiler-built adapter (an ScrFsRenameFn,
 * fn(cb, err-or-NULL)) receives the error this write completion carries
 * (NULL is Node's null). */
ScrClosure *scr_stream_ecb_wrap(ScrClosure *cb /*moves*/, void (*fn)(ScrClosure *, ScrError *));
/* The error the current write callback is receiving (NULL for success): read
 * inside a write completion that forwards the error to another stream. */
ScrError *scr_stream_write_cb_error(void);
#endif

/* Shared lifecycle. destroy's err is BORROWED (may be NULL). */
ScrStream *scr_stream_destroy(ScrStream *s, ScrError *err); /* recv +1 */
/* Marks both halves ended and finished without running them, the state a
 * stream that already wrote and flushed its whole input reports
 * (writableEnded, writableFinished and readableEnded true). zlib's `info`
 * results hand their finished engine over this way. s is borrowed. */
void scr_stream_mark_ended(ScrStream *s);
/* Readable async-iterator return(): destroy with Node's AbortError payload;
 * the iterator's internal error consumer suppresses an unhandled crash when
 * no user error listener exists. Receiver +1. */
ScrStream *scr_stream_iterator_close(ScrStream *s);
/* stream.addAbortSignal(signal, s) and the constructors' signal option
 * (from_option: a falsy signal is ignored). Borrows; answers s +1, or
 * NULL with ERR_INVALID_ARG_TYPE pending. */
ScrStream *scr_stream_add_abort_signal(ScrStream *s, ScrDyn *signal, bool from_option,
                                       ScrAbortAddFn add);
/* Object-mode streams for the stream operators: Readable.from's stream
 * (highWaterMark 1) around native callbacks (+1; callbacks move), and its
 * push: whole string or Buffer entries, the first push fixing the kind.
 * Answers push()'s result, -1 for another kind of value, -2 for a kind
 * that differs from the first push's. */
ScrStream *scr_stream_new_object_readable(ScrClosure *read, ScrStreamReadInv read_inv,
                                          ScrClosure *destroy, ScrStreamErrInv destroy_inv);
int scr_stream_push_object(ScrStream *s, const ScrDyn *v);
/* The Readable operators (scr_stream_ops.c, the streamOps feature): the
 * callbacks, counts and options are checked-dynamic values (borrowed).
 * The stream-returning ones answer the +1 object-mode output stream, or
 * NULL with Node's validation error pending; the promise-returning ones
 * answer a +1 promise and reject instead of throwing. toArray settles a
 * dyn array, find and reduce a dyn value — reduce's `kind` picks the
 * payload instead: 0 dyn, 1 number, 2 boolean, 3 string — some and every
 * a boolean, forEach nothing. */
ScrStream *scr_stream_op_map(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrStream *scr_stream_op_filter(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrStream *scr_stream_op_flat_map(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
/* flatMap whose callback returns a compiled generator: the helpers over its
 * type (async: next, read, return, throw; sync: next, return, throw;
 * borrowed). */
ScrStream *scr_stream_op_flat_map_async_gen(ScrStream *s, ScrDyn *fn, ScrDyn *options,
                                            ScrDyn *cb_opts, ScrClosure *next, ScrClosure *read,
                                            ScrClosure *ret, ScrClosure *thr);
ScrStream *scr_stream_op_flat_map_sync_gen(ScrStream *s, ScrDyn *fn, ScrDyn *options,
                                           ScrDyn *cb_opts, ScrClosure *next, ScrClosure *ret,
                                           ScrClosure *thr);
ScrStream *scr_stream_op_drop(ScrStream *s, ScrDyn *number, ScrDyn *options);
ScrStream *scr_stream_op_take(ScrStream *s, ScrDyn *number, ScrDyn *options);
ScrPromise *scr_stream_op_to_array(ScrStream *s, ScrDyn *options);
ScrPromise *scr_stream_op_for_each(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrPromise *scr_stream_op_some(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrPromise *scr_stream_op_every(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrPromise *scr_stream_op_find(ScrStream *s, ScrDyn *fn, ScrDyn *options, ScrDyn *cb_opts);
ScrPromise *scr_stream_op_reduce(ScrStream *s, ScrDyn *fn, ScrDyn *init, bool has_init,
                                 ScrDyn *options, double kind);
/* reduce whose reducer reads its { signal } (cb_opts): abort is ac.abort()
 * (borrowed), run when the reduction ends. */
ScrPromise *scr_stream_op_reduce_signal(ScrStream *s, ScrDyn *fn, ScrDyn *init, bool has_init,
                                        ScrDyn *options, double kind, ScrClosure *abort,
                                        ScrDyn *cb_opts);
/* `options?.signal` (+1, undefined when absent) and `{ once: true }` (+1),
 * for the listener that makes options.signal abort reduce's controller. */
ScrDyn *scr_stream_op_signal_of(ScrDyn *options);
ScrDyn *scr_stream_op_once_options(void);
/* The operator callbacks' { signal } (the options argument): the signals
 * AbortSignal.any combines (`[options?.signal].filter(Boolean)`) and the
 * object around the combined signal. +1 each. */
ScrDyn *scr_stream_op_signal_list(ScrDyn *options);
ScrDyn *scr_stream_op_signal_opts(ScrDyn *signal);
/* finished(s, options[, cb]) — Node's eos with its listeners and state
 * predicates: readable/writable are -1 (the default), 0 or 1; on_error is
 * options.error !== false; signal is NULL or borrowed (ERR_INVALID_ARG_TYPE
 * pending and NULL answered for a non-signal). The callback forms answer
 * the +1 cleanup closure (cb moves; the typed form takes its invoke
 * adapter); the promise form rejects instead of throwing. */
ScrClosure *scr_stream_finished_opts(ScrStream *s, ScrClosure *cb, ScrStreamErrInv inv,
                                     double readable, double writable, bool on_error,
                                     ScrDyn *signal, ScrAbortAddFn add);
ScrClosure *scr_stream_finished_opts_dyn(ScrStream *s, ScrDyn *cb, double readable,
                                         double writable, bool on_error, ScrDyn *signal,
                                         ScrAbortAddFn add);
ScrPromise *scr_sp_finished_opts(ScrStream *s, double readable, double writable, bool on_error,
                                 bool cleanup, ScrDyn *signal, ScrAbortAddFn add);
/* stream/promises pipeline(...streams, { signal, end }): end false leaves
 * the destination open; a non-signal value rejects with
 * ERR_INVALID_ARG_TYPE. Streams borrowed. */
ScrPromise *scr_sp_pipeline_opts(double n, ScrStream **streams, bool end, ScrDyn *signal,
                                 ScrAbortAddFn add);
/* scr_sp_pipeline_stages with the options' end and signal (outer). */
ScrPromise *scr_sp_pipeline_stages_opts(double n, ScrStream **streams, double count,
                                        ScrClosure **stages, double positions, double flags,
                                        double mask, ScrClosure **helpers, ScrClosure *box,
                                        ScrDyn *signal, ScrClosure *abort, bool end,
                                        ScrDyn *outer, ScrAbortAddFn add);
double scr_stream_prop(ScrStream *s, const char *name);
ScrError *scr_stream_errored(ScrStream *s); /* +1 or NULL */
bool scr_stream_is_destroyed(const ScrStream *s);
/* stream.isDestroyed / isErrored / isDisturbed / isReadable / isWritable
 * (`which` 0 to 4, in that order): a boolean, or null where Node answers
 * null. scr_stream_util_is_dyn takes any checked-dynamic value: a native stream
 * answers as scr_stream_util_is, a primitive as Node's duck typing does, and
 * any other value throws SC2020. scr_stream_util_is_value is the same with
 * `native_of` (NULL or a function) finding more native streams first;
 * scr_dyn_builtin_stream_util_is (scr_dyn_builtin_stream.c) passes the
 * constructor-function streams. +1, or NULL with the error. */
struct ScrDyn *scr_stream_util_is(ScrStream *s, double which);
struct ScrDyn *scr_stream_util_is_dyn(const struct ScrDyn *value, double which);
struct ScrDyn *scr_stream_util_is_value(const struct ScrDyn *value, double which,
                                        ScrStream *(*native_of)(const struct ScrDyn *));
/* readableAborted, readableDidRead, readableEncoding, writableAborted
 * (`which` 0 to 3): the getter's value, or undefined on a stream class
 * whose prototype does not define it in Node. +1. */
struct ScrDyn *scr_stream_state_dyn(ScrStream *s, double which);
/* stream[Symbol.asyncDispose](): destroys an unfinished stream with an
 * AbortError and settles when the stream has finished. +1. */
ScrPromise *scr_stream_async_dispose(ScrStream *s);

/* The underscore-method assignment surface (`r._read = fn` after
 * construction — Node's own-property shadow of the prototype method):
 * the option-callback slot swaps its closure (+1 moves in, the old one
 * releases) and its compiler-emitted invoke thunk; the next dispatch
 * uses the new callback, Node's timing. */
void scr_stream_set_read(ScrStream *s, ScrClosure *cb, ScrStreamReadInv inv);
void scr_stream_set_write(ScrStream *s, ScrClosure *cb, ScrStreamChunkInv inv);
void scr_stream_set_final(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
void scr_stream_set_destroy(ScrStream *s, ScrClosure *cb, ScrStreamErrInv inv);
void scr_stream_set_transform(ScrStream *s, ScrClosure *cb, ScrStreamChunkInv inv);
void scr_stream_set_flush(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
/* Compiler-emitted reads and deletes of an instance hook Node keeps as an
 * own property (the five underscore names). hook_get answers the own value
 * the machinery would read (+1; a defined getter runs), or `fallback`
 * (ownership moves in and out) when the instance holds no own hook, so the
 * caller's class/prototype value answers. `has_own`, when given, receives
 * whether the instance holds an own hook; with a NULL `fallback` the call
 * only answers `*has_own` and never runs a getter. hook_delete removes the
 * own hook and answers whether `key` named one of the five. */
struct ScrDyn *scr_stream_hook_get(ScrStream *s, const char *key, size_t key_len,
                                   struct ScrDyn *fallback, bool *has_own);
bool scr_stream_hook_delete(ScrStream *s, const char *key, size_t key_len);
/* Whether the instance's own hook `key` is enumerable: the descriptor's
 * flag (a plain assignment and a define with enumerable: true), false when
 * the instance holds no own hook. */
bool scr_stream_hook_enumerable(ScrStream *s, const char *key, size_t key_len);
/* A statically lowered constructor option hook stored as the instance's own
 * callable property (the value is borrowed; the hook state retains it). */
void scr_stream_set_hook_value(struct ScrStream *s, const char *key, size_t key_len,
                               struct ScrDyn *value);
/* A method-shorthand constructor option hook: store the function value a
 * read answers as the instance's own callable property, marked so the
 * machinery keeps dispatching the typed callback the constructor took. */
void scr_stream_set_hook_shadow(struct ScrStream *s, const char *key, size_t key_len,
                                struct ScrDyn *value);
/* Runtime-built Transforms (scr_zlib_stream.c): the flush starts at
 * 'prefinish' and 'finish' does not wait for it (a _final that completes
 * at once). set_native moves one reference to the stream's own state,
 * released when the stream is freed; scr_stream_native answers it
 * (borrowed) when it was set with `release`, else NULL. */
void scr_stream_set_flush_on_prefinish(ScrStream *s);
/* `stream.destroyed = value` (scr_dyn_builtin_stream.c): Node's setter
 * stores the states' flag without destroying the stream. */
void scr_stream_set_destroyed(ScrStream *s, bool destroyed);
void scr_stream_set_native(ScrStream *s, void *state, void (*release)(void *));
void *scr_stream_native(ScrStream *s, void (*release)(void *));

/* Completion entries for the compiler-emitted done closures (err/data
 * MOVE; NULLs = absent). */
void scr_stream_write_done(ScrStream *s, ScrError *err);
void scr_stream_final_done(ScrStream *s, ScrError *err);
void scr_stream_destroy_done(ScrStream *s, ScrError *err);
void scr_stream_transform_done(ScrStream *s, ScrError *err, ScrBytes *data, ScrStr *data_str);
void scr_stream_flush_done(ScrStream *s, ScrError *err, ScrBytes *data, ScrStr *data_str);
/* The same completions with a checked-dynamic data value (borrowed; NULL,
 * null and undefined push nothing): an object-mode Transform's data, or an
 * untyped callback's. err moves. */
/* objectMode: scr_stream_set_object_mode applies the option's sides right
 * after construction; scr_stream_writes_values answers whether the write
 * and transform steps receive dyn values instead of Buffers. */
void scr_stream_set_object_mode(ScrStream *s, bool readable, bool writable);
ScrStream *scr_stream_object_mode(ScrStream *s, bool readable, bool writable);
bool scr_stream_writes_values(ScrStream *s);
/* A compiled write or transform callback's chunk by its declared type: a
 * Buffer (+1, or NULL with a TypeError for another object-mode value), a
 * dyn value (+1), and the encoding argument (+1). */
ScrBytes *scr_stream_chunk_bytes(ScrStream *s, ScrBytes *chunk);
struct ScrDyn *scr_stream_chunk_value(ScrStream *s, ScrBytes *chunk);
ScrStr *scr_stream_chunk_encoding(ScrStream *s);
ScrDyn *scr_stream_chunk_encoding_value(ScrStream *s);
/* True when the write in progress is an object-mode write that passed no
 * encoding argument (its encoding value is undefined). */
bool scr_stream_chunk_encoding_undefined(ScrStream *s);
/* emit('data', value) with a checked-dynamic chunk (borrowed). */
bool scr_stream_emit_value(ScrStream *s, ScrStr *name, struct ScrDyn *v);
/* Whether a dyn for-await step (readable.nextChunkDyn) answered the end. */
bool scr_stream_chunk_done(const struct ScrDyn *v);
void scr_stream_transform_done_value(ScrStream *s, ScrError *err, struct ScrDyn *v);
void scr_stream_flush_done_value(ScrStream *s, ScrError *err, struct ScrDyn *v);

/* Typed object-mode chunks. A compiled push, completion or write of a
 * record whose type has a descriptor (one internal constant per type,
 * emitted by the compiler) keeps the record itself in the stream's
 * buffers. A consumer that reads the chunk as a checked-dynamic value
 * gets the record's capsule from `box`, the conversion compiled code
 * uses for the record (same referent, so the same JS object). A side
 * that is not in object mode, or a buffer that holds other values, takes
 * the chunk boxed, as push(value) takes it. */
typedef struct ScrStreamTypedDesc {
  const char *key; /* the type key (the capsule's type key) */
  size_t key_len;
  void *(*retain)(void *);
  void (*release)(void *);
  struct ScrDyn *(*box)(void *rec); /* +1 capsule; borrows rec */
} ScrStreamTypedDesc;
/* The typed-record descriptor of the write in progress (NULL for an ordinary
 * or checked-dynamic write): what an implementer hook forwards with
 * scr_stream_push_typed when it moves the chunk to another stream. */
const ScrStreamTypedDesc *scr_stream_write_desc(const ScrStream *s);
/* push(rec): borrows rec. */
bool scr_stream_push_typed(ScrStream *s, void *rec, const ScrStreamTypedDesc *desc);
/* write(rec[, cb]): borrows rec; cb moves. */
bool scr_stream_write_typed(ScrStream *s, void *rec, const ScrStreamTypedDesc *desc,
                            ScrClosure *cb);
/* callback(err, rec) of a transform or flush: rec borrowed, NULL when the
 * callback passed no data; err moves. */
void scr_stream_transform_done_typed(ScrStream *s, ScrError *err, void *rec,
                                     const ScrStreamTypedDesc *desc);
void scr_stream_flush_done_typed(ScrStream *s, ScrError *err, void *rec,
                                 const ScrStreamTypedDesc *desc);
/* A compiled write or transform callback's chunk declared with desc's
 * type: the record (+1) when the write in progress carries one of that
 * type, else NULL (the caller converts scr_stream_chunk_value). */
void *scr_stream_chunk_typed(ScrStream *s, ScrBytes *chunk, const ScrStreamTypedDesc *desc);

/* Runtime-backed streams (the fs streams in scr_fs_stream.c).
 * - construct: Node's _construct. The hook runs on a tick after
 *   construction; until construct_done's tick, reads, buffered writes,
 *   the finish path and _destroy wait. cb moves; done's err moves.
 * - set_writev_concat: Node's _writev. More than one buffered chunk is
 *   written as one chunk holding their concatenation.
 * - native_ops: the extra operations of a stream's native state (set with
 *   scr_stream_set_native above). */
void scr_stream_construct(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
void scr_stream_construct_done(ScrStream *s, ScrError *err);
void scr_stream_set_writev_concat(ScrStream *s);
/* The user construct option / _construct method (scheduled now; cb
 * moves), and the writev option / _writev method (cb moves). */
void scr_stream_set_construct(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
/* `s._construct = fn` after construction: replaces a construct hook whose
 * tick has not run yet (Node's constructNT reads _construct then), and has
 * no effect otherwise (cb moves). */
void scr_stream_replace_construct(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
void scr_stream_set_writev(ScrStream *s, ScrClosure *cb, ScrStreamWritevInv inv);
void scr_stream_set_writev_default(ScrStream *s, ScrClosure *cb, ScrStreamWritevInv inv);
/* A compiled writev whose entries declare `encoding` a string: entries
 * without an encoding (object mode) get "" before the conversion. */
void scr_stream_writev_fill_encodings(struct ScrDyn *chunks);
/* Duplex.from (duplexify.js): over an async generator function (the
 * compiled stage takes the source generator that the compiled source
 * makes from next() and ack(); all borrowed, helpers too), and over a
 * checked-dynamic body (borrowed). +1 each. The typed iterable bodies take
 * the Readable.from builders with SCR_FROM_DUPLEX. */
ScrStream *scr_stream_duplex_from_gen(ScrClosure *stage, ScrClosure *source, ScrClosure *next,
                                      ScrClosure *read, ScrClosure *ret, ScrClosure *thr);
/* The same for a body without a source parameter: the stage is called
 * with no argument and the source generator is released. */
ScrStream *scr_stream_duplex_from_gen_nosource(ScrClosure *stage, ScrClosure *source,
                                              ScrClosure *next, ScrClosure *read, ScrClosure *ret,
                                              ScrClosure *thr);
ScrStream *scr_stream_duplex_from_dyn(struct ScrDyn *body);
/* Duplex.from over a checked-dynamic compose stage in a position before the
 * last: a web stream pair answers a Duplex whose chunks stay web values
 * (object mode), as the pipeline's stages do; any other body is Duplex.from's
 * (borrowed). +1. */
ScrStream *scr_stream_duplex_stage_dyn(struct ScrDyn *body);
/* Duplex.from over a checked-dynamic compose stage in the last position: a
 * web stream pair answers duplexify's byte-for-byte sides (the composed Duplex
 * reads them as Buffers), and a lone web WritableStream answers a writable
 * Duplex that keeps the chunks the stage before it writes (borrowed). +1. */
ScrStream *scr_stream_duplex_tail_dyn(struct ScrDyn *body);
/* Readable.fromWeb(readableStream, { objectMode, highWaterMark, encoding })
 * (scr_stream_from_web.c): hwm < 0 is the mode's default, encoding NULL or
 * a known name; web and encoding borrowed. +1, or NULL with the error. */
ScrStream *scr_stream_readable_from_web(struct ScrDyn *web, bool object_mode, double hwm, ScrStr *encoding);
/* Duplex.from over an async function (the compiled stage takes the source
 * generator and answers its promise; source and the promise's box helper
 * borrowed): a writable Duplexify whose final waits for the promise. +1. */
ScrStream *scr_stream_duplex_from_async_fn(ScrClosure *stage, ScrClosure *source, ScrClosure *box);
/* The same for a body without a source parameter: the stage is called
 * with no argument and the source generator is released. */
ScrStream *scr_stream_duplex_from_async_fn_nosource(ScrClosure *stage, ScrClosure *source,
                                                    ScrClosure *box);
/* The same for a body that declares the options argument: it takes
 * { signal } (signal borrowed), and destroy calls abort(err) (borrowed),
 * the AbortController's abort, before it settles (fromAsyncGen's
 * ac.abort(err)). */
ScrStream *scr_stream_duplex_from_gen_signal(ScrClosure *stage, ScrClosure *source, ScrClosure *next,
                                             ScrClosure *read, ScrClosure *ret, ScrClosure *thr,
                                             ScrClosure *abort, struct ScrDyn *signal);
ScrStream *scr_stream_duplex_from_async_fn_signal(ScrClosure *stage, ScrClosure *source,
                                                  ScrClosure *box, ScrClosure *abort,
                                                  struct ScrDyn *signal);
/* Duplex.from over a Readable, a Writable, or a { readable, writable }
 * pair (duplexify.js's _duplexify): a Duplexify that reads r and writes w
 * (either NULL in scr_stream_duplexify; streams borrowed). +1. */
ScrStream *scr_stream_duplexify(ScrStream *r, ScrStream *w);
ScrStream *scr_stream_duplexify_readable(ScrStream *r);
ScrStream *scr_stream_duplexify_writable(ScrStream *w);
ScrStream *scr_stream_duplexify_pair(ScrStream *r, ScrStream *w);
/* The same pair with an explicit allowHalfOpen (Duplex.fromWeb's default is
 * false where Duplex.from's is true). */
ScrStream *scr_stream_duplexify_pair_opt(ScrStream *r, ScrStream *w, bool allow_half_open);
/* Duplex.from(promise): a readable Duplexify of the promise's value. p and
 * box (the compiler's promise → dyn promise helper) borrowed. +1. */
ScrStream *scr_stream_duplex_from_promise(struct ScrPromise *p, ScrClosure *box);
/* decodeStrings (false keeps string writes as strings), the writable
 * defaultEncoding option (a known encoding, borrowed), and
 * setDefaultEncoding (validated; answers the stream +1). The chaining
 * forms answer the stream (+1). */
void scr_stream_set_decode_strings(ScrStream *s, bool decode);
/* The web pair adapter's chunks pass through as web values: in object mode
 * a null chunk is one entry or one write, not EOF and not the null-values
 * error. */
void scr_stream_set_web_chunks(ScrStream *s, bool on);
ScrStream *scr_stream_decode_strings(ScrStream *s, bool decode);
/* Runtime decodeStrings/defaultEncoding option values: checked before
 * construction (ERR_UNKNOWN_ENCODING thrown), then applied to the fresh
 * stream, answering it (+1). Values borrowed. */
void scr_stream_check_encoding_option(struct ScrDyn *v);
ScrStream *scr_stream_option_values(ScrStream *s, struct ScrDyn *decode_strings, struct ScrDyn *default_encoding);
void scr_stream_set_write_encoding(ScrStream *s, ScrStr *enc);
ScrStream *scr_stream_write_encoding(ScrStream *s, ScrStr *enc);
ScrStream *scr_stream_set_default_encoding(ScrStream *s, struct ScrDyn *enc);
ScrDyn *scr_stream_done_dyn_c(ScrClosure *clo, ScrDyn *const *args, size_t argc);
/* The native state's extra operations: view adds its members to the
 * stream's untyped view and close is the view's close() (both NULL when
 * absent); aggregate builds aggregateTwoErrors' +1 AggregateError from the
 * construct and destroy errors (NULL: the destroy error is used). */
typedef struct ScrStreamNativeOps {
  void (*view)(ScrStream *s, ScrDyn *view);
  void (*close)(ScrStream *s);
  ScrError *(*aggregate)(ScrError *inner, ScrError *outer);
} ScrStreamNativeOps;
void scr_stream_set_native_ops(ScrStream *s, const ScrStreamNativeOps *ops);
/* errorOrDestroy (err borrowed), and fs.WriteStream.close(cb) (cb moves,
 * NULL = absent). */
void scr_stream_fail(ScrStream *s, ScrError *err);
void scr_stream_close_writable(ScrStream *s, ScrClosure *cb);
/* fs.ReadStream / fs.WriteStream (scr_fs_stream.c, linked with this
 * unit). The constructors take the path and options values (borrowed)
 * and answer +1 or NULL with the exception pending. bytes is bytesRead or
 * bytesWritten; path_value is +1 (undefined for the fd form); close_cb
 * borrows its callback. */
ScrStream *scr_fs_read_stream_new(ScrDyn *path, ScrDyn *options);
ScrStream *scr_fs_write_stream_new(ScrDyn *path, ScrDyn *options);
double scr_fs_stream_bytes(ScrStream *s);
bool scr_fs_stream_pending(ScrStream *s);
ScrDyn *scr_fs_stream_path_value(ScrStream *s);
ScrDyn *scr_fs_stream_prop_dyn(ScrStream *s, ScrStr *name); /* untyped reads, +1 */
/* A stream over a descriptor its owner holds (FileHandle.createReadStream
 * / createWriteStream, scr_fs_stream_fh.c): detach answers the descriptor
 * to close when the stream closes (-1 while the owner keeps it); release
 * runs when the stream is freed. owner moves; options borrowed. */
typedef struct ScrFsStreamOwnerOps {
  int (*detach)(void *owner);
  void (*release)(void *owner);
} ScrFsStreamOwnerOps;
ScrStream *scr_fs_stream_new_owned(ScrDyn *options, bool readable, int fd, void *owner,
                                   const ScrFsStreamOwnerOps *ops);
void scr_fs_stream_close(ScrStream *s);
void scr_fs_stream_close_cb(ScrStream *s, ScrClosure *cb);

/* RC / trace / install (the emitter-unit shapes). */
ScrStream *scr_stream_retain(ScrStream *s);
void scr_stream_release(ScrStream *s);
void *scr_stream_retain_v(void *s);
void scr_stream_release_v(void *s);
void scr_stream_trace(void *obj, ScrTraceVisit visit, void *ctx);
/* The `callback` a write or writev option callback receives (+1): the
 * same closure for every call, as Node passes one onwrite function. */
ScrClosure *scr_stream_write_closure(ScrStream *s, void *fn);
/* The `callback` any other option callback receives (+1), reused while the
 * stream holds its only reference. */
ScrClosure *scr_stream_done_closure(ScrStream *s, void *fn);
void scr_stream_install(void);

/* The loop's stream hook (scr_async.c): `pending` keeps the loop alive
 * while deferred ticks exist; `dispatch` drains them at every turn top —
 * the FIRST station (nextTick-most). Stream-free builds keep both NULL
 * and the loop is byte-identical. */
void scr_loop_set_stream(bool (*pending)(void), void (*dispatch)(void));
void scr_union_trace_v(void *u, ScrTraceVisit visit, void *ctx);
void scr_promise_trace_v(void *p, ScrTraceVisit visit, void *ctx);

#endif /* SCR_STREAM_H */
