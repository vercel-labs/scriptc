/* scriptc runtime — typed arrays and Buffer (scr_bytes.c). Included by
 * scr_runtime.h, which says where new declarations go. */
#ifndef SCR_BYTES_H
#define SCR_BYTES_H

#include "scr_events.h"

/* ── typed arrays / Buffer (scr_bytes.c) ──────────────────────────────
 * ONE runtime representation for the supported numeric typed arrays,
 * Node's Buffer (a Uint8Array subclass), and DataView: a refcounted,
 * MUTABLE, fixed-length element buffer. An ScrBytes either OWNS its
 * storage (backing == NULL, byteOffset 0) or is a VIEW: its `data` points
 * INTO an owner's storage and its `backing` retains that owner (chain
 * depth is always exactly 1 — views over views resolve to the owner at
 * construction), so reads/writes through the view alias the source
 * JS-exactly. Views come from DataView (scr_dataview_new) and from
 * subarray()/Buffer-slice() (scr_bytes_subarray — Buffer's slice is
 * subarray's deprecated alias in Node); only the plain typed arrays'
 * slice() copies (scr_bytes_slice, matching JS).
 * Elements are scalars only and the backing edge is acyclic by
 * construction (owners point at nothing): never part of a cycle, no
 * trace. Element reads widen to double; writes coerce JS-exactly (ToUint8
 * / ToUint32 modular truncation, double→float rounding for f32, one
 * double→binary16 rounding for f16).
 * Out-of-bounds typed ELEMENT reads trap like arrays; invalid writes are
 * ignored as in JavaScript. The Node-shaped operations
 * (construction lengths, set(), the read/write numeric families, the
 * DataView constructor and getters) THROW catchable RangeErrors exactly
 * where Node throws. */

typedef enum ScrBytesElem {
  SCR_BYTES_U8,  /* Uint8Array / Buffer */
  SCR_BYTES_U32, /* Uint32Array */
  SCR_BYTES_F32, /* Float32Array */
  SCR_BYTES_I32, /* Int32Array (reads sign-extend; writes ToInt32-wrap) */
  SCR_BYTES_F64, /* Float64Array */
  SCR_BYTES_I8,  /* Int8Array */
  SCR_BYTES_U16, /* Uint16Array */
  SCR_BYTES_I16, /* Int16Array */
  SCR_BYTES_U8C, /* Uint8ClampedArray */
  SCR_BYTES_F16, /* Float16Array (IEEE 754 binary16 storage) */
#ifdef SCR_JS_OBJECT_MODEL
  /* The 64-bit BigInt kinds (BigInt64Array, BigUint64Array). An element is
   * never representable as a double, so its element accesses go through
   * scr_bytes_get_bigint / scr_bytes_set_bigint and the double-based
   * accessors (compiled code never reaches these kinds) trap. Appended so
   * every existing kind keeps its number. */
  SCR_BYTES_I64, /* BigInt64Array (reads sign-extend; writes ToBigInt64) */
  SCR_BYTES_U64, /* BigUint64Array (reads zero-extend; writes ToBigUint64) */
#endif
} ScrBytesElem;
#ifdef SCR_JS_OBJECT_MODEL
#define SCR_BYTES_ELEM_COUNT 12
#else
#define SCR_BYTES_ELEM_COUNT 10
#endif

/* Float16Array's element conversions: one round-to-nearest-even step from
 * the double (Float16Array stores, Math.f16round and DataView.setFloat16
 * all round this way), and the exact widening back. NaN keeps its sign and
 * top payload bits with the quiet bit set. */
uint16_t scr_f16_from_f64(double value);
double scr_f16_to_f64(uint16_t bits);

typedef struct ScrSharedBytes ScrSharedBytes;

typedef struct ScrBytes {
  size_t rc;
  size_t len; /* ELEMENT count, fixed at construction */
  ScrBytesElem elem;
#if SIZE_MAX > UINT32_MAX
  /* Bits 0-31 of the storage an owner counts (scr_bytes_held), in the
   * padding after elem, so the offsets compiled code uses hold. */
  uint32_t held_lo;
#endif
  uint8_t *data; /* len * elem_size bytes; owned unless backing is set */
  /* NULL for owners. A view (DataView, subarray, Buffer-slice) sets this
   * to the retained OWNER it aliases (chain depth is always exactly 1:
   * views over views resolve to the owner at construction) and its `data`
   * points into backing->data — released, never freed. */
  struct ScrBytes *backing;
  bool is_buffer; /* Buffer brand belongs to the view, not its backing. */
  bool is_data_view; /* DataView is distinct from a numeric typed array. */
  bool external; /* Root aliases foreign memory; releasing it never frees data. */
  bool untransferable; /* A Buffer pool slab: its ArrayBuffer cannot be transferred. */
  /* The cycle collector's last trace of `properties` from the one checked
   * value that held this view (see scr_dyn_trace_v). In padding, so the
   * offsets compiled code uses hold. */
  bool properties_traced;
#if SIZE_MAX > UINT32_MAX
  uint16_t held_hi; /* bits 32-47 of the counted storage, in padding */
#endif
  ScrSharedBytes *shared; /* Neutral backing, borrowed by views from their local owner. */
  /* Named properties a program adds to the view (`ta.foo = 1`,
   * Object.defineProperty): a checked object, NULL until the first one.
   * Runtime-only and last, so compiled code's field indices hold. */
  struct ScrDyn *properties;
#if SIZE_MAX <= UINT32_MAX
  uint32_t held_lo; /* the counted storage, runtime-only */
#endif
} ScrBytes;
#if SIZE_MAX > UINT32_MAX
_Static_assert(offsetof(ScrBytes, data) == 24 && offsetof(ScrBytes, shared) == 48 && sizeof(ScrBytes) == 64,
               "the counted storage sits in padding: compiled code reads data at 24 and shared at 48");
#endif

/* The bytes of storage an owner counts in process.memoryUsage()'s
 * arrayBuffers and external (scr_array_buffers_held): 0 for views, foreign
 * memory and owners whose storage became shared. On 64-bit targets its 48
 * bits hold any size the address space can allocate. */
static inline size_t scr_bytes_held(const ScrBytes *b) {
#if SIZE_MAX > UINT32_MAX
  return (size_t)b->held_lo | (size_t)b->held_hi << 32;
#else
  return b->held_lo;
#endif
}

static inline void scr_bytes_set_held(ScrBytes *b, size_t n) {
  b->held_lo = (uint32_t)n;
#if SIZE_MAX > UINT32_MAX
  b->held_hi = (uint16_t)(n >> 32);
#endif
}

/* Copies out of and into shared storage, made of relaxed atomic accesses
 * (aligned 8-byte words, single bytes at unaligned edges). Lock-free
 * Atomics operations and element accesses on the same bytes stay free of
 * data races; a copy that overlaps a concurrent write may observe either
 * value of each word or byte, which ECMA-262 permits for non-atomic
 * accesses. */
void scr_shared_load(void *dst, const void *src, size_t n);
void scr_shared_store(void *dst, const void *src, size_t n);
ScrSharedBytes *scr_shared_retain(ScrSharedBytes *);
void scr_shared_release(ScrSharedBytes *);
void scr_bytes_make_shared(ScrBytes *);
ScrBytes *scr_bytes_new_shared(size_t bytes, size_t capacity);
ScrBytes *scr_bytes_new_external_shared(void *data, size_t length);
ScrBytes *scr_shared_wrap(ScrSharedBytes *);
void scr_bytes_read(const ScrBytes *, size_t, void *, size_t);
void scr_bytes_write(ScrBytes *, size_t, const void *, size_t);
ScrStr *scr_bytes_string(const ScrBytes *, size_t, size_t);
ScrBytes *scr_bytes_snapshot(const ScrBytes *);
void scr_bytes_snapshot_release(ScrBytes **);
ScrBytes *scr_bytes_local_copy(ScrBytes *); /* +1; shared inputs are copied */
void scr_bytes_require_unshared(const ScrBytes *);
/* Snapshot before reading shared bytes in bulk or passing byte pointers to
 * I/O or callback-capable consumers. The copy is local and read with
 * scr_shared_load, so no shared raw memory escapes. */
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_THREAD_INSTANCES))
#define SCR_BYTES_SNAPSHOT(name) \
  ScrBytes *scr_snapshot_##name __attribute__((cleanup(scr_bytes_snapshot_release))) = scr_bytes_snapshot(name); \
  if (scr_snapshot_##name) name = scr_snapshot_##name
#else
#define SCR_BYTES_SNAPSHOT(name) ((void)0)
#endif
ScrDyn *scr_shared_array_buffer_new(ScrDyn *);
ScrDyn *scr_worker_data(void);
ScrDyn *scr_worker_parent_port(void);
/* new MessageChannel() ({ port1, port2 }) and receiveMessageOnPort(port)
 * (scr_worker_events.c). */
ScrDyn *scr_worker_message_channel(void);
ScrDyn *scr_worker_receive_message_on_port(ScrDyn *port);
/* new BroadcastChannel(...args) (scr_worker_events.c): args is the argument
 * vector as one array (borrowed); may throw. */
ScrDyn *scr_worker_broadcast_channel(ScrDyn *args);
/* new MessagePort(...args) (scr_worker_events.c): Node's constructor always
 * throws ERR_CONSTRUCT_CALL_INVALID; args is the argument vector as one
 * array (borrowed). */
ScrDyn *scr_worker_port_construct(ScrDyn *args);
/* setEnvironmentData(key, value) and getEnvironmentData(key) (+1); both
 * borrow their arguments. */
void scr_worker_set_environment_data(ScrDyn *key, ScrDyn *value);
ScrDyn *scr_worker_get_environment_data(ScrDyn *key);
ScrDyn *scr_worker_resource_limits(void);
ScrDyn *scr_worker_thread_name_current(void);
/* worker.performance over a Worker handle: its { eventLoopUtilization }
 * object (scr_worker_events.c; the value borrowed, the result +1). */
ScrDyn *scr_worker_performance(ScrDyn *value);
/* worker_threads.SHARE_ENV (+1): the symbol the Worker env option
 * compares against (scr_worker_events.c). */
ScrSym *scr_worker_share_env(void);
/* markAsUntransferable(value) and isMarkedAsUntransferable(value)
 * (scr_worker_events.c); both borrow the value. */
void scr_worker_mark_untransferable(ScrDyn *value);
bool scr_worker_is_marked_untransferable(ScrDyn *value);
/* worker.stdout, worker.stderr and worker.stdin streams: main installs the
 * stream unit's operations and the Readable and Writable boxes (the
 * Writable one may be NULL) when the program reads them. */
struct ScrChildStreamOps;
void scr_worker_stdio_install(const struct ScrChildStreamOps *ops, ScrDyn *(*readable_box)(void *),
                              ScrDyn *(*writable_box)(void *));
void scr_worker_stdio_default(const struct ScrChildStreamOps *ops, ScrDyn *(*view)(void *));
ScrDyn *scr_worker_new(double root, ScrStr *filename, ScrDyn *options);
/* worker.getHeapStatistics(): the worker thread's heap figures in V8's
 * field names, a promise that rejects with ERR_WORKER_NOT_RUNNING before
 * the worker's 'online' event and after it exits (scr_worker_events.c). */
ScrPromise *scr_worker_heap_statistics(ScrDyn *worker);
bool scr_shared_array_buffer_is(const ScrDyn *);
bool scr_buffer_storage_is(const ScrDyn *);
ScrBytes *scr_bytes_from_external(void *data, size_t length);
ScrDyn *scr_ffi_memory_module(ScrDyn *catalog);
ScrDyn *scr_ffi_argument(ScrDyn *value, ScrStr *type);

size_t scr_bytes_elem_size(ScrBytesElem elem); /* 1, 2, 4, or 8 */
const char *scr_bytes_elem_name(ScrBytesElem elem);
double scr_bytes_to_u8_clamp(double value);

#ifdef SCR_JS_OBJECT_MODEL
/* The BigInt element kinds: every element access of a view whose elem is one
 * of them goes through these, because a double cannot hold the element (see
 * ScrBytesElem). Only the SCR_JS_OBJECT_MODEL build carries them (t262-da
 * §J); a program selects that build by naming BigInt64Array or
 * BigUint64Array, which ORs into its jsObjectModel fact. */
bool scr_bytes_elem_is_bigint(ScrBytesElem elem);
ScrDyn *scr_bytes_get_bigint(const ScrBytes *b, double i); /* +1; index checked like scr_bytes_get */
bool scr_bytes_set_bigint(ScrBytes *b, double i, const ScrDyn *value); /* ToBigInt; false = exception pending */
/* fill() over a BigInt view: the already-coerced ToBigInt(value) (borrowed),
 * then the range store — the spec converts the fill value before it reads
 * start and end. */
ScrBytes *scr_bytes_fill_bigint(ScrBytes *b, ScrBigInt *value, double start, double end); /* +1 */
#endif

/* node:string_decoder's StringDecoder (scr_bytes.c, beside the decoders
 * it shares): the decoder value is a record holding the CANONICAL
 * encoding name and an f64 packing the pending partial sequence (count +
 * up to 3 raw bytes — every encoding buffers at most 3); the compiler's
 * interned %strdec helpers thread both through these pure functions.
 * write answers the decoded complete prefix of pending+chunk, next the
 * packed new pending, end the buffered partial's flush (utf8 replacement
 * chars, base64's padded remainder, utf16le's held bytes; the stateless
 * latin1/ascii/hex flush nothing). Node-exact per encoding — utf8's
 * incomplete-tail walk, base64's mod-3 groups, utf16le's odd-byte and
 * trailing-lead-surrogate holds. None throws. */
ScrStr *scr_strdec_write(const ScrStr *enc, double pending, const ScrBytes *chunk);
/* The checked-dynamic chunk forms: a string passes through unchanged (and
 * leaves the buffered state alone); an ArrayBufferView decodes; anything
 * else throws Node's ERR_INVALID_ARG_TYPE. */
ScrStr *scr_strdec_write_dyn(const ScrStr *enc, double pending, const ScrDyn *chunk);
double scr_strdec_next_dyn(const ScrStr *enc, double pending, const ScrDyn *chunk);
double scr_strdec_next(const ScrStr *enc, double pending, const ScrBytes *chunk);
/* write and next in one walk of pending+chunk: the decoded prefix (+1), with
 * *pending left holding the state that follows it. */
ScrStr *scr_strdec_stream_write(const ScrStr *enc, const ScrBytes *chunk, double *pending);
ScrStr *scr_strdec_end(const ScrStr *enc, double pending);
ScrStr *scr_strdec_encoding(const ScrDyn *enc); /* +1, or NULL with ERR_UNKNOWN_ENCODING pending */
/* A Buffer encoding name known only at run time, Node's getEncodingOps: the
 * canonical name of an encoding in any ASCII case (+1), or NULL with
 * ERR_UNKNOWN_ENCODING ("Unknown encoding: <raw>") pending. Borrows raw. */
ScrStr *scr_bytes_normalize_encoding(const ScrStr *raw);
/* Node's normalizeEncoding (fill, write and Buffer.from): an empty name
 * reads as utf8, any other name normalizes as above. */
ScrStr *scr_bytes_normalize_encoding_empty_utf8(const ScrStr *raw);
/* Buffer.byteLength's encoding read: an unknown name counts as utf8. Never
 * throws. */
ScrStr *scr_bytes_normalize_encoding_or_utf8(const ScrStr *raw);

/* `new Uint8Array(n)` / Buffer.alloc(n): zero-filled. n goes through
 * ToIndex like JS (NaN → 0, truncate toward zero; negative or > 2^53-1
 * THROWS Node's "Invalid typed array length" RangeError catchably and
 * returns NULL with the exception pending). */
ScrBytes *scr_bytes_new(ScrBytesElem elem, double n); /* +1 */
/* Shared u8 view over exactly the source view's raw bytes. Borrows; +1. */
ScrBytes *scr_bytes_raw_view(ScrBytes *bytes);
ScrBytes *scr_bytes_as_buffer(ScrBytes *bytes); /* borrows; +1, Buffer factory only */
/* Buffer.isBuffer over a typed view: the view's Buffer brand. Borrows. */
bool scr_bytes_is_buffer(const ScrBytes *bytes);
/* A fresh Uint8Array result of a Buffer's map or filter takes the Buffer
 * brand (Node's species). Borrows both. */
void scr_bytes_copy_brand(ScrBytes *dst, const ScrBytes *src);
/* Views retain the root allocation; offsets are relative to its complete
 * byte storage, including when src is itself a subarray. */
ScrBytes *scr_bytes_buffer_view(ScrBytes *src, ScrBytesElem elem,
                               double offset, bool has_len, double length);
ScrDyn *scr_array_buffer_constructor(void);
ScrDyn *scr_array_buffer_new(ScrDyn *length);
ScrDyn *scr_array_buffer_from_bytes(ScrBytes *view);
bool scr_array_buffer_is(const ScrDyn *value);
bool scr_array_buffer_is_view(const ScrDyn *value);
double scr_array_buffer_byte_length_getter(void);
ScrDyn *scr_array_buffer_byte_length_descriptor(ScrDyn *getter);
ScrBytes *scr_array_buffer_view(ScrBytesElem elem, const ScrDyn *buffer,
                               const ScrDyn *offset, const ScrDyn *length);
ScrBytes *scr_array_buffer_view_u8c(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_i8(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_u16(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_i16(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_u8(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_u32(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_i32(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_f16(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_f32(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_f64(ScrDyn *, ScrDyn *, ScrDyn *);
ScrBytes *scr_array_buffer_view_dv(ScrDyn *, ScrDyn *, ScrDyn *);
/* Native callback boundary: exact owned u8 copy. NULL with len == 0 is an
 * empty span. */
ScrBytes *scr_bytes_from_data(const uint8_t *data, size_t len); /* +1 */
ScrBytes *scr_bytes_take_data(uint8_t *data, size_t len); /* +1, consumes malloc storage */
/* Bytes of storage the runtime holds: the typed array, Buffer and DataView
 * owners of the calling instance (shared false), and the SharedArrayBuffer
 * storage of the process (shared true). process.memoryUsage()'s
 * arrayBuffers is their sum and external counts the first, as Node's do.
 * scr_array_buffers_sub uncounts released storage; scr_array_buffers_share
 * moves an owner's bytes to shared storage. */
double scr_array_buffers_held(bool shared);
void scr_array_buffers_sub(bool shared, size_t n);
void scr_array_buffers_share(size_t n);

/* Same-element-kind copy, preserving the raw representation. Cross-kind
 * construction uses scr_bytes_convert. Borrows src. Never throws. */
ScrBytes *scr_bytes_copy(const ScrBytes *src); /* +1 */

/* `new Uint8Array([1, 2, 3])` / Buffer.from(number[]): each f64 element
 * coerces per the element kind (ToUint8/ToUint32/float). Borrows arr
 * (SCR_ELEM_F64). Never throws. */
ScrBytes *scr_bytes_from_arr(ScrBytesElem elem, const ScrArr *arr); /* +1 */

static inline ScrBytes *scr_bytes_retain(ScrBytes *b) {
  if (b->rc != SIZE_MAX) b->rc++;
  return b;
}
void scr_bytes_release(ScrBytes *b);
extern SCR_TL void (*scr_napi_bytes_dispose_hook)(ScrBytes *b); /* NULL-tolerant */
/* Runs when the last reference to a shared store is released, before the
 * store is freed. A process-wide hook: the last reference can be dropped on
 * a thread that never registered a finalizer for the store. */
extern void (*scr_napi_shared_dispose_hook)(ScrSharedBytes *storage);
void *scr_bytes_retain_v(void *b);
void scr_bytes_release_v(void *b);
#ifdef SCR_RC_AUDIT
long scr_bytes_live_count(void);
#endif

double scr_bytes_len(const ScrBytes *b);      /* element count */
double scr_bytes_byte_len(const ScrBytes *b); /* len * elem size */

/* `.byteOffset`: 0 for owners (scriptc typed arrays always own their
 * whole storage — SEMANTICS.md notes the divergence from Node's Buffer
 * pooling), the view's offset into its owner's storage for a DataView. */
double scr_bytes_byte_offset(const ScrBytes *b);

/* Whether the program can move, shrink or detach an owner's storage (a
 * resizable or detached ArrayBuffer of a JavaScript program with mutable
 * buffers, below): memory nothing outside the runtime may alias. Always
 * false in a build without the JavaScript object model. A function, so a
 * unit that is built once (the Node island handle unit) asks the build of
 * this unit the program links. */
bool scr_bytes_storage_movable(const ScrBytes *owner);

/* Whether Node's code may use `b` as it stands: false for a view whose owner
 * was detached, or that a resize left out of bounds. Always true in a build
 * without the JavaScript object model. A function, so a unit that is built
 * once (the descriptor I/O unit) asks the build of this unit the program
 * links. */
bool scr_bytes_view_usable(const ScrBytes *b);

/* `view.byteLength` at the points Node reads it: a DataView whose owner is
 * detached or out of bounds throws its byteLength getter's TypeError, which
 * leaves the exception pending and answers false; a typed array answers 0
 * without one. The caller subtracts the offset. Always the plain byte length
 * in a build without the JavaScript object model. */
bool scr_bytes_view_byte_length(const ScrBytes *b, double *length);

/* ── mutable buffers (t262-dc) ────────────────────────────────────────
 * A JavaScript program with the `mutableBuffers` fact may resize, grow or
 * detach an ArrayBuffer, so a view's header (its length and data pointer)
 * stops being fixed at construction. The registry that records each view's
 * declared byte offset and length, and recomputes it on such an operation,
 * lives in the optional unit scr_js_buffers.c — selected only when the fact
 * is present (runtime-pack-matrix OPTIONAL_RUNTIME_SOURCES). The base units
 * reach it through this one per-thread table, so a program without the fact
 * links no part of the registry: the pointer stays NULL and each hook below
 * costs one branch. scr_js_buffers_arm, lowered into the top of %main, sets
 * the table. The table and its pointer are declared in every build because
 * a unit built once (scr_wasm.c, for a program whose memory may grow) asks
 * the build of this unit the program links; only an object-model build
 * defines the pointer. */
typedef struct ScrJsBufferOps {
  /* Record (or update) a view over its owner (`view->backing`) with the
   * view's declared byte offset and either its fixed element count or, for
   * a length-tracking view, none. */
  void (*view_register)(ScrBytes *view, bool tracking);
  /* The dispose observer: forget a freed view, and a freed owner's state. */
  void (*disposed)(void *object);
  /* Whether a view is unusable: its owner is detached, or the view is out
   * of bounds (a fixed view past a shrink, a length-tracking view whose
   * declared offset is past the end). Node throws for the DataView
   * byteLength/byteOffset getters and for every typed-array method on
   * both, and answers 0 for a typed array's length and byteOffset. */
  bool (*view_invalid)(const ScrBytes *view);
  /* Whether the view was constructed without a length over a buffer that
   * can change size, so it follows the buffer (subarray of such a view with
   * an omitted end makes another length-tracking view). */
  bool (*view_tracks)(const ScrBytes *view);
  bool (*owner_detached)(const ScrBytes *owner);
  bool (*owner_resizable)(const ScrBytes *owner);
  bool (*owner_growable)(const ScrBytes *owner);
  /* maxByteLength: the reserved capacity of a resizable owner, the byte
   * length of every other owner, 0 while detached. */
  double (*owner_capacity)(const ScrBytes *owner, double fallback);
  /* ArrayBuffer.prototype.transfer / transferToFixedLength (+1); NULL with
   * the exception pending. */
  ScrDyn *(*transfer)(ScrBytes *owner, bool has_length, double length, bool fixed);
  /* ArrayBuffer.prototype.resize and SharedArrayBuffer.prototype.grow;
   * false with the exception pending on a bad receiver or argument. */
  bool (*resize)(ScrBytes *owner, double length);
  bool (*grow)(ScrBytes *owner, double length);
  /* The clone of a SharedArrayBuffer: a fresh owner over the same store at
   * the source's current byte length, and a growable source's capacity and
   * growable flag (+1). NULL for a source that has no shared store. */
  ScrBytes *(*shared_clone)(const ScrBytes *source);
  /* Detaches `owner` (and the views over it) in place: Node's WebAssembly
   * memory growth does this to every ArrayBuffer it handed out. The
   * caller's storage stays where it is; only the views stop being usable. */
  void (*detach)(ScrBytes *owner);
} ScrJsBufferOps;

extern SCR_TL const ScrJsBufferOps *scr_js_buffer_ops;

#ifdef SCR_JS_OBJECT_MODEL
/* `new ArrayBuffer(len, options)` / `new SharedArrayBuffer(len, options)`
 * (the options object's maxByteLength; undefined or a non-object is a
 * fixed buffer). +1. */
ScrDyn *scr_js_buffer_new_resizable(ScrDyn *length, ScrDyn *options);
ScrDyn *scr_js_buffer_new_growable(ScrDyn *length, ScrDyn *options);
/* arrayBuffer.armMutable: installs the table above and the dispose hook. */
void scr_js_buffers_arm(void);

/* The guard around code that Node refuses on such a view. `label` names the
 * operation exactly as Node's message does ("%TypedArray%.prototype.fill",
 * "DataView.prototype.getUint8", "get DataView.prototype.byteLength", ...):
 * the message is "Cannot perform <label> on a detached ArrayBuffer".
 * Answers true when the view is usable. */
bool scr_js_bytes_live(const ScrBytes *b);
void scr_js_bytes_throw_detached(const char *label);
/* The typed-array callback methods' entry guard (t262-dc2): Node's
 * ValidateTypedArray runs once before a forEach/map/... visit, so a
 * detached or out-of-bounds receiver throws even when the visit would run
 * no iterations. `method` names the method in the message. */
void scr_js_bytes_require_live(const ScrBytes *b, const ScrStr *method);
/* The element at `i` as a JavaScript value (+1) for a visit whose bound was
 * captured before the buffer could shrink: undefined past the live length
 * (Node's IntegerIndexedElementGet). */
ScrDyn *scr_bytes_item_dyn(const ScrBytes *b, double i);
/** The %TypedArray%.prototype method name Node prints in a detached-receiver
 * TypeError (findLastIndex reports V8's own "findIndexLast" label). */
const char *scr_js_typed_detached_method(const char *method);
/* Whether `b` is a length-tracking view. */
bool scr_js_bytes_tracking(const ScrBytes *b);
/* `.byteLength` / `.byteOffset` for a view whose owner may move: a DataView
 * throws when it is detached or out of bounds, a typed array answers 0. */
double scr_js_bytes_byte_length(const ScrBytes *b);
double scr_js_bytes_byte_offset(const ScrBytes *b);
/* The dispose hook's installation point (scr_json.c): the registry must see
 * frees even in a program with no weak collection. */
void scr_js_dispose_hook_install(void);
#endif

/* `new DataView(src.buffer, byteOffset?, byteLength?)` — src is the bytes
 * value whose `.buffer` the program named (any elem kind; a DataView src
 * resolves to ITS owner, so offsets stay relative to the one buffer,
 * exactly like JS). Both indices go through ToIndex (NaN → 0, truncate
 * toward zero); a bad offset THROWS Node's "Start offset %s is outside
 * the bounds of the buffer" and a bad/overflowing length "Invalid
 * DataView length %s" (catchable RangeErrors, NULL result with the
 * exception pending). has_len distinguishes an omitted byteLength (view
 * to the end of the buffer) from an explicit one. Borrows src; the
 * result retains the owner. */
ScrBytes *scr_dataview_new(ScrBytes *src, double byte_off, bool has_len, double byte_len); /* +1 */

/* DataView getters. LE flag false = big-endian (the JS default). The
 * BIGU64/BIGI64 kinds answer the composed Number(view.getBigUint64/
 * getBigInt64(...)) lowering: the 8-byte integer converted to double
 * (round-to-nearest-even — exactly Number(bigint)). Offsets go through
 * ToIndex; any invalid or out-of-range offset THROWS Node's "Offset is
 * outside the bounds of the DataView" RangeError catchably (0 result
 * with the exception pending). */
typedef enum ScrDataViewGet {
  SCR_DV_U8, SCR_DV_I8, SCR_DV_U16, SCR_DV_I16, SCR_DV_U32, SCR_DV_I32,
  SCR_DV_F32, SCR_DV_F64, SCR_DV_BIGU64, SCR_DV_BIGI64, SCR_DV_F16,
} ScrDataViewGet;
double scr_dataview_get(const ScrBytes *b, double byte_off, ScrDataViewGet kind, bool le);

/* DataView setters (the integer/float kinds only — the BIG kinds never
 * lower: bigint arguments have no representation). Values coerce
 * JS-exactly: the integer kinds by modular truncation (ToUint32's residue
 * — the narrower widths store its low bytes, the same 2^width residue),
 * F32 by double→float round-to-nearest-even. Offsets go through ToIndex
 * with the getters' one RangeError. */
void scr_dataview_set(ScrBytes *b, double byte_off, double value, ScrDataViewGet kind, bool le);

/* Element read/write. Invalid typed reads trap; invalid writes are ignored.
 * Checked reads preserve JavaScript's undefined result. Valid writes coerce
 * JS-exactly: u8/u32 by modular truncation (NaN/±Infinity → 0, truncate
 * toward zero, wrap mod 2^8/2^32), f32 by double→float rounding. */
double scr_bytes_get(const ScrBytes *b, double i);
double scr_bytes_get_or_nan(const ScrBytes *b, double i); /* NaN when the index is invalid */
void scr_bytes_set(ScrBytes *b, double i, double v);
/* Shared-view element access at an index the caller has checked against
 * the length (0 <= i < len). Each accesses the element as one relaxed
 * atomic access of its width. Integer elements read as their value in 32 bits, sign- or
 * zero-extended, with Uint32 elements as their bit pattern; float elements
 * read as a double. Writes coerce like scr_bytes_set. Compiled code calls
 * these only from a view's shared branch. */
int32_t scr_bytes_shared_get_int(const ScrBytes *b, size_t i);
double scr_bytes_shared_get_f64(const ScrBytes *b, size_t i);
void scr_bytes_shared_set(ScrBytes *b, size_t i, double v);
/* Replace a live typed-array capsule's fixed-size payload from its dyn
 * snapshot. Source and target have the same compiler-checked bytes type. */
void scr_bytes_copy_contents(ScrBytes *dst, const ScrBytes *src);

/* TypedArray.prototype.slice(start, end): relative indices clamp like
 * string/array slice (ToIntegerOrInfinity, negatives from the end); the
 * result is a fresh same-kind copy. Never throws. */
ScrBytes *scr_bytes_slice(const ScrBytes *b, double start, double end); /* +1 */
/* Independent element-coerced copy; same-kind copies preserve raw bits. */
ScrBytes *scr_bytes_convert(ScrBytesElem elem, const ScrBytes *src); /* +1 */
/* Checked native constructor/from input; no JavaScript engine required.
 * `from` selects iterable/array-like semantics, otherwise primitives are
 * converted to lengths. Borrows source, returns +1 or NULL+pending. */
ScrBytes *scr_bytes_from_dyn(ScrBytesElem elem, const ScrDyn *value, bool from);

/* In-place, overlapping copy with relative/clamped element indices;
 * returns the retained receiver, including for a shared subarray view. */
ScrBytes *scr_bytes_copy_within(ScrBytes *b, double target, double start, double end); /* +1 */

/* ES2023 typed-array copying methods. Both preserve the receiver's element
 * kind and return a fresh +1 owner. with() raises Node's catchable
 * "Invalid typed array index" RangeError for an invalid relative index. */
ScrBytes *scr_bytes_to_reversed(const ScrBytes *b); /* +1 */
/* In-place numeric sort of a typed array: order 0 is the default
 * TypedArray order (NaN last, -0 before +0); 1 or -1 is a recognized
 * numeric comparator's, refused (false, nothing written) when a float
 * element is NaN or -0. Runs no script code. */
bool scr_bytes_sort_numeric(ScrBytes *b, int32_t order);
/* Comparator sort of a typed array with the comparison schedule Node
 * uses; `f` is a borrowed closure of `arity` (0..2) number parameters.
 * A comparator exception stays pending and nothing is written back. */
void scr_bytes_sort_compare(ScrBytes *b, struct ScrClosure *f, uint32_t arity);
ScrBytes *scr_bytes_with(const ScrBytes *b, double index, double value); /* +1 */

/* Numeric typed-array iteration drained into number[], and Uint8Array.join.
 * Inputs borrowed; results fresh +1. */
ScrArr *scr_bytes_to_arr(const ScrBytes *b); /* +1 */
ScrStr *scr_bytes_join(const ScrBytes *b, const ScrStr *separator); /* +1 */

/* TypedArray.prototype.fill on non-u8 receivers: per-element fill with
 * the element write's coercion, slice-clamped relative indices; answers
 * the receiver +1 (chaining). Never throws. */
ScrBytes *scr_bytes_fill_elem(ScrBytes *b, double v, double start, double end); /* +1 */

/* TypedArray.prototype.subarray(start, end) — and Buffer's slice(), its
 * deprecated alias: a same-elem VIEW aliasing the receiver's storage
 * (mutations visible both ways, JS-exactly). The view retains the OWNER
 * (chain depth exactly 1, the DataView rule) and its byteOffset composes.
 * Same index clamping as slice; never throws. */
ScrBytes *scr_bytes_subarray(ScrBytes *b, double start, double end); /* +1 */

/* dst.set(src, offset): overlapping-safe, element-coerced copy.
 * offset goes through ToIntegerOrInfinity; a negative offset or
 * src.len + offset > dst.len THROWS Node's "offset is out of bounds"
 * RangeError catchably. */
void scr_bytes_set_from(ScrBytes *dst, const ScrBytes *src, double offset);
/* Array-like source with sequential element coercion and catchable errors.
 * Earlier writes remain visible when a later coercion throws. */
void scr_bytes_set_from_dyn(ScrBytes *dst, const ScrDyn *src, double offset);

/* buf.toString(enc) on u8 bytes: "utf8" decodes with WHATWG per-maximal-
 * subpart U+FFFD replacement (Node-exact for invalid sequences), "hex" is
 * lowercase pairs, "base64"/"base64url" the standard/url alphabets (url
 * unpadded), "latin1" maps bytes to U+00XX, "ascii" masks to & 0x7f, and
 * "utf16le" decodes LE code units (surrogate pairs combine; a LONE
 * surrogate stays lone; an odd tail byte drops). Aliases arrive NORMALIZED (the compiler folds "binary",
 * "ucs2", "utf-8", ...); NULL selects the default UTF-8 encoding for
 * implicit native coercions. Borrows both; +1 result. Never throws (the
 * compiler fences other encodings). */
ScrStr *scr_bytes_to_str(const ScrBytes *b, const ScrStr *enc);
ScrStr *scr_bytes_to_str_range(const ScrBytes *b, const ScrStr *enc, double start, double end);
/* Runtime-valued Buffer.toString encoding: aliases/case canonicalize;
 * unknown names throw ERR_UNKNOWN_ENCODING. +1, or NULL when throwing. */
ScrStr *scr_bytes_to_str_checked(const ScrBytes *b, const ScrStr *enc);
ScrStr *scr_bytes_to_str_checked_range(const ScrBytes *b, const ScrStr *enc, double start, double end);

/* WHATWG TextDecoder.decode over u8 bytes (utf-8, default options): the
 * same replacement decode as toString("utf8") with the leading BOM
 * stripped. Borrows; +1; never throws. */
ScrStr *scr_text_decode(const ScrBytes *b);
double scr_text_decoder_encoding(const ScrDyn *label);
ScrStr *scr_text_decoder_name(double encoding);
ScrDyn *scr_text_encode_into(const ScrDyn *source, const ScrDyn *destination);
/* TextEncoder.encodeInto over a statically typed string and Uint8Array: the
 * same walk, with the two counted values written straight into the caller's
 * slots instead of a fresh dynamic object. */
void scr_text_encode_into_str(const ScrStr *text, ScrBytes *dest, double *read, double *written);
/* TextEncoder and TextDecoder records as checked-dynamic handles
 * (scr_text_codec_dyn.c, linked by the textCodecDyn runtime feature). The
 * boxes borrow the record and retain it through `retain`; a decoder also
 * names the byte offsets of its encoding (f64), fatal and ignoreBOM (i8)
 * and state (dyn) fields. from_dyn answers the retained record or throws
 * the path-annotated TypeError and answers NULL. */
ScrDyn *scr_text_encoder_to_dyn(void *rec, void *(*retain)(void *), void (*release)(void *));
ScrDyn *scr_text_decoder_to_dyn(void *rec, void *(*retain)(void *), void (*release)(void *),
                                size_t encoding, size_t fatal, size_t ignore_bom, size_t state);
void *scr_text_codec_from_dyn(const ScrDyn *d, bool decoder, const struct ScrDynPath *path,
                              const char *want);
bool scr_text_codec_is(const ScrDyn *d, bool decoder);
/* StringDecoder records as checked-dynamic handles (the same unit): the
 * byte offsets of the encoding (string) and pending (f64) fields. */
ScrDyn *scr_string_decoder_to_dyn(void *rec, void *(*retain)(void *), void (*release)(void *),
                                  size_t encoding, size_t pending);
void *scr_string_decoder_from_dyn(const ScrDyn *d, const struct ScrDynPath *path,
                                  const char *want);
bool scr_buffer_is_ascii(const ScrDyn *input);
bool scr_buffer_is_utf8(const ScrDyn *input);
ScrBytes *scr_buffer_transcode(const ScrDyn *source, const ScrDyn *from, const ScrDyn *to);
ScrBytes *scr_bytes_buffer_source(const ScrDyn *value);
ScrBytes *scr_text_decoder_input(const ScrDyn *value, double encoding, const ScrDyn *state, bool stream);
bool scr_text_decoder_flag(const ScrDyn *options, const ScrStr *name);
ScrStr *scr_text_encode_input(const ScrDyn *value); /* encode() input: "" for undefined, else ToString */
bool scr_text_decode_stream_option(const ScrDyn *options);
double scr_text_decoder_encoding_options(const ScrDyn *label, const ScrDyn *options);
ScrStr *scr_text_decode_buffer_source(const ScrDyn *value);
ScrStr *scr_text_decode_options(const ScrBytes *b, bool fatal, bool ignore_bom);
ScrStr *scr_text_decode_stream(ScrDyn *state, const ScrBytes *b, double encoding, bool fatal, bool ignore_bom, bool stream);
ScrStr *scr_text_decode_legacy_options(const ScrBytes *b, double encoding, bool fatal, bool ignore_bom);

/* TextDecoder with a compile-time WHATWG legacy-encoding id. The frontend
 * owns label canonicalization and emits only the ids understood by
 * scr_bytes.c; keeping this separate from scr_text_decode means default
 * UTF-8 users do not retain the legacy mapping tables. Borrows; +1. */
ScrStr *scr_text_decode_legacy(const ScrBytes *b, double encoding);

/* Buffer.from(string, enc): "utf8" copies the bytes; "hex" parses pairs
 * and stops at the first invalid/odd tail (Node-lenient); "base64" and
 * "base64url" decode the standard AND url-safe alphabets, skipping
 * invalid bytes (Node-lenient); "latin1"/"ascii" write each UTF-16
 * unit's low byte (astral code points contribute their two surrogates');
 * "utf16le" writes LE code units, surrogate pairs included. Borrows
 * both; +1 u8 result. Never throws. */
ScrBytes *scr_bytes_from_str(const ScrStr *s, const ScrStr *enc);
/* The Buffer pool (Node's lib/buffer.js allocate/fromStringFast/
 * fromArrayLike): Buffer.allocUnsafe, Buffer.from of strings, arrays and
 * array-likes, and Buffer.concat return views into a per-thread slab of
 * Buffer.poolSize bytes when the size is below poolSize >>> 1. Views start
 * at 8-byte aligned offsets; a request that does not fit starts a new
 * slab. A slab lives while any of its views does. All return +1 Buffers. */
double scr_buffer_pool_size(void);
void scr_buffer_set_pool_size(double size);
/* The setting without publishing it (scr_buffer_pool_refresh_hook). */
void scr_buffer_pool_apply(double size);
/* Set while a Buffer function value exists (scr_builtin_values.c): its
 * poolSize property is the setting, which the refresh hook reads before
 * each pool decision and the publish hook receives from static writes. */
extern SCR_TL void (*scr_buffer_pool_refresh_hook)(void);
extern SCR_TL void (*scr_buffer_pool_publish_hook)(double size);
ScrBytes *scr_buffer_alloc(double size);             /* zeroed, never pooled */
ScrBytes *scr_buffer_alloc_unsafe(double size);      /* pooled */
ScrBytes *scr_buffer_alloc_unsafe_slow(double size); /* never pooled */
/* SlowBuffer(size) (scr_async_dyn.c): DEP0030 once, then allocUnsafeSlow's
 * checks. +1, or NULL with the exception pending. */
ScrBytes *scr_buffer_slow(const struct ScrDyn *size);
ScrBytes *scr_buffer_from_str(const ScrStr *s, const ScrStr *enc);
ScrBytes *scr_buffer_from_str_checked(const ScrStr *s, const ScrStr *enc);
ScrBytes *scr_buffer_from_bytes(const ScrBytes *src); /* a copy of any typed array's values */
ScrBytes *scr_buffer_from_arr(const ScrArr *arr);     /* number[] */
ScrBytes *scr_buffer_from_dyn_pooled(const ScrDyn *value, const ScrStr *encoding);
ScrBytes *scr_buffer_from_dyn_ref_pooled(const ScrDyn *value, const ScrStr *encoding);
ScrBytes *scr_buffer_from_dyn_offset_pooled(const ScrDyn *value, const ScrDyn *second);
/* Buffer.from(value, byteOffset, length): an ArrayBuffer's view with
 * Node's fromArrayBuffer checks; other values as the two-argument form. */
ScrBytes *scr_buffer_from_dyn_range_pooled(const ScrDyn *value, const ScrDyn *second,
                                           const ScrDyn *third);
/* The deprecated Buffer constructor's DEP0005 state (scr_bytes_io.c): a
 * call from node_modules counts toward Node's 10000-call check. */
extern SCR_TL bool scr_buffer_ctor_warned;
extern SCR_TL uint64_t scr_buffer_ctor_checks;
void scr_buffer_deprecation_count(void);
ScrBytes *scr_buffer_concat(const ScrArr *list);
ScrBytes *scr_buffer_concat_len(const ScrArr *list, double total);
/* The untyped-list forms: Node's ERR_INVALID_ARG_TYPE checks on the list
 * and each element, then the typed concat. NULL with the exception pending. */
ScrBytes *scr_buffer_concat_dyn(const struct ScrDyn *list);
ScrBytes *scr_buffer_alloc_value(const struct ScrDyn *size, const struct ScrDyn *fill,
                                 const struct ScrDyn *encoding);
struct ScrDyn *scr_fs_realpath_value(const struct ScrDyn *path, const struct ScrDyn *options, bool native);
/* The Buffer function as a value (scr_builtin_values.c), one per thread. +1. */
struct ScrDyn *scr_buffer_constructor_value(void);
/* Installs that function as a Buffer's `.constructor` (the program's
 * %main calls it when it reads the value): scr_bytes_buffer_constructor_fn. */
void scr_buffer_install_value(void);
extern struct ScrDyn *(*scr_bytes_buffer_constructor_fn)(void);
/* A static of that value by name (`Buffer.alloc` read as a value). +1. */
struct ScrDyn *scr_buffer_static_value(const ScrStr *name);
/* `Buffer.prototype[key]` (scr_bytes_dyn.c). +1, or NULL with the
 * exception pending. */
struct ScrDyn *scr_buffer_prototype_member(const struct ScrDyn *key);
/* `Buffer.prototype` as a value (scr_bytes_dyn.c), one per thread. +1. */
struct ScrDyn *scr_buffer_prototype_object(void);
/* A Buffer instance's own Buffer.prototype method by a key computed at run
 * time (`buf[name]`): the function `Buffer.prototype[name]` answers. +1, or
 * NULL when the key names no own Buffer.prototype method. NULL until
 * scr_bytes_buffer_members_install runs. */
extern struct ScrDyn *(*scr_bytes_buffer_member_fn)(const struct ScrDyn *value, const ScrStr *key);
/* Installs scr_bytes_buffer_member_fn (scr_bytes_dyn.c). The program calls it
 * before its entry when its checked-dynamic reads can answer
 * Buffer.prototype methods by name (RuntimeFeatures dynBufferMembers). */
void scr_bytes_buffer_members_install(void);
ScrBytes *scr_buffer_concat_len_dyn(const struct ScrDyn *list, double total);
/* Buffer.concat(list, totalLength?) with a total that may be undefined:
 * undefined is the sum of the parts — Node's default. */
ScrBytes *scr_buffer_concat_len_dyn_opt(const struct ScrDyn *list, const struct ScrDyn *total);
/* Drops the pool's slab reference and restores Buffer.poolSize (process
 * exit audits and library session resets). */
void scr_buffer_pool_reset(void);
/* A pooled copy of an unpooled u8 Buffer below the pool threshold; others
 * are returned as they are. Consumes `b`. */
ScrBytes *scr_buffer_pool_adopt(ScrBytes *b);
/* Buffer.copyBytesFrom(view[, offset[, length]]): a pooled copy of the
 * view's underlying bytes over the element window [offset, offset+length).
 * `mask` bit 0 marks a supplied offset and bit 1 a supplied length; a
 * supplied position takes Node's validateInteger, and an empty view answers
 * an empty Buffer. NULL with the exception pending. */
ScrBytes *scr_buffer_copy_bytes_from(const ScrBytes *view, double offset, double length,
                                     double mask);
ScrBytes *scr_bytes_from_str_checked(const ScrStr *s, const ScrStr *enc);

/* Buffer.byteLength(string, enc) — enc NORMALIZED like from_str — and
 * Buffer.isEncoding(name) (case-insensitive over Node's alias set).
 * Borrow; never throw. */
double scr_bytes_byte_length_str(ScrStr *s, const ScrStr *enc);
double scr_buffer_byte_length_dyn(ScrDyn *value, ScrStr *enc);
double scr_buffer_byte_length_value(ScrDyn *value, ScrDyn *encoding);
bool scr_bytes_is_encoding(const ScrStr *s);

/* equals / compare / indexOf-lastIndexOf / fill / copy / swap / write on
 * u8 bytes, Node-exact (corpus 1663). compare and copy take nargs — the
 * count of PRESENT index args (defaults skip validation like Node);
 * their ladders and fill/write's mirror validateOffset ('an integer',
 * then '>= 0 && <= max' — Node spells '&&' here) and copy's C++ ladder
 * (fractionals truncate without an error; targetStart/sourceEnd check only
 * >= 0). indexOf coerces byteOffset (NaN = search everything) and steps
 * by `align` (2 for utf16le needles — matches land on even offsets).
 * fill repeats the pattern over [offset, end) and answers the RECEIVER
 * (+1, chaining); the string form zero-fills on an empty pattern where
 * the bytes form throws Node's TypeError. swap reverses w-byte groups in
 * place (+1 receiver; ERR_INVALID_BUFFER_SIZE off the width). write
 * encodes and truncates at unit boundaries (whole UTF-8 code points,
 * even utf16le lengths), returning the bytes written. concat_len
 * truncates/zero-pads the concatenation to the validated total. */
bool scr_bytes_equals(const ScrBytes *a, const ScrBytes *b);
double scr_bytes_compare(const ScrBytes *src, const ScrBytes *target, double nargs,
                         double ts, double te, double ss, double se);
/* Node's validateOffset ladder (buffer.js): non-integers (±Infinity and
 * NaN included) throw the 'an integer' ERR_OUT_OF_RANGE RangeError, the
 * rest the '>= 0 && <= max' render; max < 0 drops the upper bound.
 * Returns false after arming the pending throw. */
bool scr_bytes_validate_off(const char *name, double value, double max);
/* The checked-dynamic compare/equals validators (scr_bytes_io.c): Node's
 * argument ladder over dyn-boxed arguments — a non-bytes value throws
 * ERR_INVALID_ARG_TYPE with the API's own argument name ("buf1"/"buf2",
 * "otherBuffer", "target"), non-number offsets ERR_INVALID_ARG_TYPE
 * "of type number", out-of-range numbers the validateOffset RangeError;
 * an undefined offset takes its Node default. All arguments BORROWED. */
double scr_buffer_compare_chk(const ScrDyn *a, const ScrDyn *b);
ScrBytes *scr_buffer_from_dyn(const ScrDyn *value, const ScrStr *encoding); /* +1 or NULL+pending; borrowed args */
bool scr_bytes_equals_chk(const ScrBytes *recv, const ScrDyn *other);
double scr_bytes_compare_chk(const ScrBytes *src, const ScrDyn *target,
                             const ScrDyn *ts, const ScrDyn *te,
                             const ScrDyn *ss, const ScrDyn *se);
/* new Buffer(number, encoding)'s string-arm type error (always throws;
 * borrowed). */
ScrBytes *scr_buffer_new_string_fail(const ScrDyn *got);
/* fs._toUnixTimestamp over a dyn time value: numeric strings and finite
 * numbers coerce (negatives answer now/1000), the rest throw Node's
 * ERR_INVALID_ARG_TYPE. Borrowed. */
double scr_fs_to_unix_timestamp(const ScrDyn *t);
double scr_fs_timestamp_value(const ScrDyn *t, const char *name);
void scr_fs_utimes_checked(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime);
void scr_fs_lutimes_checked(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime);
void scr_fs_futimes_checked(const ScrDyn *fd, const ScrDyn *atime, const ScrDyn *mtime);
/* The fs argument-validation ladders (the fs.*Chk libCalls): Node-order
 * validation over dyn values with Node's exact typed errors; a pass
 * meets the real operation where one exists (mkdtempSync, macOS
 * lchmodSync) or the compiler-rendered fence. All borrowed; the Chk
 * forms without results always leave an exception pending. */
ScrDyn *scr_fs_exists_async(const ScrDyn *path, const ScrDyn *cb);
void scr_fs_mkdtemp_chk(const ScrDyn *prefix, const ScrDyn *cb, const ScrStr *fence);
ScrStr *scr_fs_mkdtemp_sync_chk(const ScrDyn *prefix, const ScrDyn *opts, const ScrStr *fence);
void scr_fs_read_file_chk(const ScrDyn *path, const ScrDyn *opts, const ScrDyn *cb, const ScrStr *fence);
void scr_fs_opendir_chk(const ScrDyn *path, const ScrDyn *opts, const ScrStr *fence);
void scr_fs_watch_file_chk(const ScrDyn *path, const ScrDyn *listener, const ScrStr *fence);
void scr_fs_lchmod_chk(const ScrDyn *path, const ScrDyn *mode, const ScrDyn *cb, const ScrStr *fence);
ScrDyn *scr_fs_lchmod_sync_chk(const ScrDyn *path, const ScrDyn *mode);
ScrPromise *scr_fsp_lchmod_chk(const ScrDyn *path, const ScrDyn *mode);
/* The sync fs entry points whose mode or options argument the compiler
 * could not pin to a static shape: Node's own validation ladder over the
 * dynamic value, then the same runtime operation. */
void scr_fs_chmod_dyn(ScrStr *path, const ScrDyn *mode);
void scr_fs_fchmod_dyn(const ScrDyn *fd, const ScrDyn *mode);
ScrStr *scr_fs_mkdir_dyn(ScrStr *path, const ScrDyn *options);
void scr_fs_mkdir_dyn_void(ScrStr *path, const ScrDyn *options);
double scr_fs_open_dyn(ScrStr *path, const ScrDyn *flags, const ScrDyn *mode);
double scr_fs_open_mode_dyn(ScrStr *path, ScrStr *flags, const ScrDyn *mode);
double scr_fs_open_numeric_str(ScrStr *path, double flags, ScrStr *mode);
double scr_fs_open_numeric_dyn(ScrStr *path, double flags, const ScrDyn *mode);
double scr_fs_open_native_str(ScrStr *path, double flags, ScrStr *mode);
double scr_fs_open_native_dyn(ScrStr *path, double flags, const ScrDyn *mode);
void scr_fs_read_chk(const ScrDyn *fd, const ScrDyn *buffer, const ScrDyn *offset,
                     const ScrDyn *length, const ScrDyn *position, const ScrStr *fence);
/* The fd primitives whose arguments the compiler could not pin down: Node's
 * own checks over the dynamic values in Node's own order, then the same
 * typed operation. `argc` is the call's argument count (the readSync options
 * form's discriminator). */
double scr_fs_read_sync_args(const ScrDyn *fd, const ScrDyn *buffer, const ScrDyn *offset,
                             const ScrDyn *length, const ScrDyn *position, double argc);
double scr_fs_write_sync_args(const ScrDyn *fd, const ScrDyn *buffer, const ScrDyn *offset,
                              const ScrDyn *length, const ScrDyn *position);
double scr_fs_readv_sync_dyn(const ScrDyn *fd, const ScrDyn *buffers, const ScrDyn *position);
double scr_fs_writev_sync_dyn(const ScrDyn *fd, const ScrDyn *buffers, const ScrDyn *position);
void scr_fs_close_sync_dyn(const ScrDyn *fd);
void scr_fs_fsync_sync_dyn(const ScrDyn *fd);
void scr_fs_fdatasync_sync_dyn(const ScrDyn *fd);
void scr_fs_ftruncate_sync_dyn(const ScrDyn *fd, const ScrDyn *len);
void scr_fs_fchown_sync_dyn(const ScrDyn *fd, const ScrDyn *uid, const ScrDyn *gid);
void scr_fs_stream_opts_chk(const ScrDyn *path, const ScrDyn *opts, const ScrStr *fence);
/* The fs streams' option pieces (scr_fs_stream.c): the getOptions,
 * options.fd and path checks above without the fence; the checked path
 * (+1, URLs converted); string flags as native open(2) bits (-1 with the
 * exception pending); parseFileMode with the 0o666 default. */
bool scr_fs_stream_opts_valid(const ScrDyn *path, const ScrDyn *opts);
ScrStr *scr_fs_stream_path(const ScrDyn *value);
int scr_fs_stream_flags(const ScrDyn *flag, const char *fallback);
/* `x instanceof fs.ReadStream` (readable != 0) or `fs.WriteStream` over the
 * native stream, and over a checked-dynamic value. */
bool scr_fs_stream_is(ScrStream *s, double readable);
bool scr_fs_stream_is_dyn(const ScrDyn *v, double readable);
bool scr_fs_stream_mode(const ScrDyn *value, double *mode);
/* The checked-dynamic max-listeners ladders (scr_events_emitter.c). */
ScrEmitter *scr_emitter_set_max_chk(ScrEmitter *em, const ScrDyn *n);
void scr_emitter_set_default_max_chk(const ScrDyn *n, const ScrStr *name);
double scr_bytes_index_of(const ScrBytes *b, const ScrBytes *needle, double off, double align, bool fwd);
double scr_bytes_index_of_num(const ScrBytes *b, double v, double off, bool fwd);
/* TypedArray indexOf (last false) and lastIndexOf (last true) over any
 * element kind, with strict equality: NaN is never found and -0 matches 0.
 * `from` is the fromIndex argument (ToIntegerOrInfinity applies); the
 * caller passes 0, or +Infinity for lastIndexOf, when it is omitted. A
 * Buffer (a Uint8Array receiver can be one) searches as Buffer's
 * indexOf and lastIndexOf do. */
double scr_bytes_index_of_elem(const ScrBytes *b, double x, double from, bool last);
/* TypedArray includes: indexOf's search from `from` with SameValueZero,
 * so NaN is found. A Buffer searches as Buffer's includes does. */
bool scr_bytes_includes_elem(const ScrBytes *b, double x, double from);
ScrBytes *scr_bytes_fill(ScrBytes *b, const ScrBytes *pattern, double nargs, double offset, double end);
ScrBytes *scr_bytes_fill_num(ScrBytes *b, double v, double nargs, double offset, double end);
ScrBytes *scr_bytes_fill_str(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                             double nargs, double offset, double end);
double scr_bytes_copy_into(const ScrBytes *src, ScrBytes *dst, double nargs,
                           double ts, double ss, double se);
ScrBytes *scr_bytes_swap(ScrBytes *b, double width);
double scr_bytes_write_str(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                           double offset, double len, bool has_len);
/* As scr_bytes_write_str, with `enc` a name only known at run time: the
 * range checks run before the name is read, and an empty name is utf8. */
double scr_bytes_write_str_dyn(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                               double offset);
double scr_bytes_write_str_dyn_len(ScrBytes *b, const ScrStr *s,
                                   const ScrStr *enc, double offset,
                                   double len);
ScrBytes *scr_bytes_concat_len(const ScrArr *list, double total);

/* Buffer.concat(list): list is a SCR_ELEM_BYTES array of u8 bytes values;
 * the result is one fresh copy of their concatenation. Borrows the list.
 * Never throws. */
ScrBytes *scr_bytes_concat(const ScrArr *list); /* +1 */

#endif /* SCR_BYTES_H */
