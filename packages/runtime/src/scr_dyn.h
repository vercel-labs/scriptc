/* scriptc runtime — dynamic values: the checked-dynamic tree, native handles,
 * dyn promises, the ambient receiver and listener adapters (scr_json.c,
 * scr_dyn_handle.c, scr_async_dyn.c), and the message readers of typed
 * 'message' listeners (scr_message.c). Included by scr_runtime.h, which says
 * where new declarations go. */
#ifndef SCR_DYN_H
#define SCR_DYN_H

#include "scr_regex.h"
#include "scr_url.h"
#include "scr_symbol.h"
#include "scr_bigint.h"

/* ── JSON + dynamic values (scr_json.c) ─────────────────────────────
 * A dyn value — the compiled form of `unknown` — is a refcounted JSON dyn
 * tree: the result of JSON.parse, inert until a CHECKED CAST validates it
 * against a static type. The compiler emits the validation walkers
 * (sc_dc_* builders / sc_dm_* match predicates) and the type-directed
 * stringify serializers (sc_jw_*) per program; this runtime slice provides
 * the checked-dynamic tree itself, the RFC 8259 parser, the shared failure path
 * (scr_dyn_check_fail), and the output buffer the serializers append to.
 *
 * Ownership: the checked-dynamic tree owns its children (strings, items, entry keys+values);
 * releasing the root releases the tree recursively. scr_json_parse borrows
 * the text and returns +1 — or THROWS a catchable string shaped like Node's
 * V8 messages ("Unexpected end of JSON input", "... in JSON at position
 * <n> (line <l> column <c>)") and returns NULL. scr_dyn_obj_get returns a BORROWED
 * member (the compiler's builders retain what they extract themselves).
 */

typedef enum {
  SCR_DYN_NULL,
  SCR_DYN_BOOL,
  SCR_DYN_NUM,
  SCR_DYN_STR,
  SCR_DYN_ARR,
  SCR_DYN_OBJ,
  /* The undefined VALUE. Never produced by the parser (JSON text has no
   * undefined) — it enters the checked-dynamic tree through index-signature overflow reads
   * (a missing key), optional-chain unit paths on dyn results, and the
   * compiler's static→dyn converters (an undefined-armed union's unit
   * arm). One immortal instance (scr_dyn_undefined); JSON serialization
   * drops object members holding it and prints null for array slots,
   * exactly Node. dynCheck matches it against exactly the undefined arm. */
  SCR_DYN_UNDEF,
  /* A numeric typed-array/Buffer value retained by reference. Boxing and
   * checked extraction preserve the view, exact element kind, and backing
   * allocation. typeof answers "object"; String() joins numeric elements
   * (Buffer keeps its encoding behavior); JSON writes an index-keyed object.
   * Exact-brand tests accept Buffer as Uint8Array. */
  SCR_DYN_BYTES,
  /* A FUNCTION value. Never produced by the parser — it enters the checked-dynamic tree
   * through the compiler's static→dyn converters (a typed closure flowing
   * into an `unknown` slot: `mustCall(fn)`-style untyped JS helpers). Owns
   * a ScrClosure plus a compiler-emitted CALL THUNK that validates dyn
   * arguments into the closure's declared parameter types (per-arg
   * dynCheck — JS arity semantics: extra args ignored, missing args are
   * the undefined dyn value) and converts the result back to a dyn value.
   * `sig` is the compiler's interned signature key: dynCheck against an
   * IDENTICAL function type unwraps the closure directly; any other
   * (adaptable) function target wraps the box in a per-target adapter
   * closure. typeof answers "function", truthiness is true, String()
   * renders the native-code form (source text is gone — SEMANTICS.md),
   * JSON serialization treats it like undefined (dropped from objects,
   * null in arrays), and util.inspect prints [Function: name]. */
  SCR_DYN_FUNC,
  /* A NATIVE HANDLE value (httpReq/httpRes/netSocket crossing the checked-
   * dynamic boundary — `server.on('request', mustCall((req, res) => ...))`
   * makes the listener dyn, so the event tuple must box). Never produced
   * by the parser — it enters the checked-dynamic tree through the compiler's static→dyn
   * converters and the per-target function adapters. Boxes by REFERENCE
   * (a retained pointer + a handle-type tag): handles are stateful I/O
   * objects, so identity is the HANDLE, not the box — strict equality
   * compares (tag, pointer), and dynCheck against the same handle type
   * unwraps the pointer (+1) instead of copying. Member CALLS and the
   * property reads/writes with static equivalents dispatch through a
   * per-tag ops table (scr_dyn_handle_install — scr_http.c/scr_net.c
   * register at main(), the vtable-stamp story) onto the SAME entry
   * points the static lowerings use; unknown members throw the
   * "not supported yet" Error instead of returning a wrong result. typeof
   * answers "object", truthiness is true, String() renders
   * "[object Object]" (Object.prototype.toString — Node's answer for
   * these classes), JSON serialization and util.inspect throw the
   * "not supported yet" Error. */
  SCR_DYN_HANDLE,
  /* A PROMISE value. Never produced by the parser — it enters the checked-dynamic tree
   * through the compiler's static→dyn converters (a promise flowing into
   * an `any`/`unknown` slot: the traced-function boundary of
   * dc.tracingChannel.tracePromise, a dyn-boxed async closure's return).
   * Boxes by REFERENCE (a retained ScrPromise + the boundary contract
   * that a dyn-crossing promise settles with a dyn payload: promise<dyn>
   * boxes its ScrPromise directly, other inner types box an ADAPTER
   * promise whose emitted settle callback converts the payload — see
   * scr_dyn_new_promise_adapting). Identity is the PROMISE, not the box
   * (strict equality compares the pointers; Promise.resolve identity
   * survives one crossing, a re-boxed typed promise mints a fresh
   * adapter — SEMANTICS.md). typeof answers "object", truthiness is
   * true, String() renders "[object Promise]" (Object.prototype.toString
   * — promises have no own toString), JSON serialization writes {} (no
   * own enumerable properties, exactly Node), and util.inspect throws
   * the "not supported yet" Error. The dyn→promise edge is NOT visible to
   * the cycle collector (the dyn→closure stance): a cycle THROUGH a
   * dyn-boxed promise is merely never collected. */
  SCR_DYN_PROMISE,
  /* A compiler-owned typed reference. Program class instances use this for
   * ordinary `unknown` storage; native Web streams also use it when their
   * contract must expose the exact input reference again. The capsule
   * retains the original value so an exact checked cast preserves identity;
   * `materialize` supplies the ordinary own-field/data view to generic dyn
   * consumers. LLVM hardcodes these kind numbers; append new kinds. */
  SCR_DYN_TYPED_REF = 12, /* tag 11 is retired; preserve the native ABI */
  /* Native Proxy over a checked plain object; keep new tags at the end. */
  SCR_DYN_PROXY,
  SCR_DYN_BIGINT, /* exact native integer, retained by the box */
  SCR_DYN_SYMBOL, /* native symbol identity, retained by the box */
} ScrDynKind;

/* Every per-tag table (scr_dynh_ops in scr_json.c, the message clone hooks
 * in scr_message.c) is sized by this fixed capacity, never by the number of
 * tags. Adding a tag for a link-gated unit therefore changes no
 * always-linked storage or code: a program that never boxes the new handle
 * links byte-identical objects. Raising the capacity is a program-wide
 * layout change; do it in a change of its own, measured as neutral, and
 * only when the tags outgrow it. 160: the tags added since the previous pin
 * (the URLPattern class's, the WebSocket client's and the compression
 * streams' among them) took the list past 128. The tables are thread-local
 * pointer rows, so the capacity changes no per-value representation. */
#define SCR_DYNH_CAPACITY 160

/* The handle-type tags the checked-dynamic tree can carry. The set is deliberately the
 * HANDLE kinds whose member surfaces already have complete static
 * lowerings (the http/net receiver surface); new kinds join by adding a
 * tag + an ops registration in their owning unit.
 *
 * Two lists declare the tags. SCR_DYNH_TAGS holds the PINNED tags: X(NAME,
 * value) declares SCR_DYNH_NAME with an explicit, permanent value, rows
 * sorted by name. SCR_DYNH_NEW_TAGS holds tags added since the last pin, by
 * NAME ONLY: Y(NAME), rows sorted by name. A new tag goes in its sorted place
 * in SCR_DYNH_NEW_TAGS, so a branch never picks a number and two branches
 * that add tags never collide; the enum numbers the new tags after the
 * largest pinned value, in list order. Values are an ABI only between the
 * compiler and the runtime pack of one build, so a new tag added before
 * another one in name order may renumber it; nothing outside the build
 * depends on it.
 *
 * Pin new tags (move each to SCR_DYNH_TAGS with the value it has now, in
 * name order, so no value changes and every object stays byte-identical) in
 * a change of its own, and only when the list needs it: the previous pin
 * moved the 33 tags added since the first one (values 104 to 136). A tag the
 * LLVM backend names by number is pinned first: DYN_HANDLE_TAG_NUM and
 * TEXT_CODEC_TAG_NUM in packages/compiler/src/backend/llvm/dyn.ts may only
 * name pinned tags.
 *
 * Checks: a pinned value at or above SCR_DYNH_CAPACITY fails its
 * _Static_assert, two tags with one value are a duplicate case label in
 * scr_dynh_tags_distinct below, and the header does not compile.
 * dyn-handle-tags.test.ts checks the same properties by name, that both lists
 * are sorted, that every value below the largest pinned one is a tag or
 * listed in SCR_DYNH_UNASSIGNED, and that the backend's numbers match. */
#define SCR_DYNH_TAGS(X) \
  X(ABORT_CONTROLLER, 15) /* native static-fetch AbortController */ \
  X(ABORT_SIGNAL, 8) /* native static-fetch AbortSignal */ \
  X(ARRAY_BUFFER, 18) /* fixed-length ArrayBuffer storage */ \
  X(ASYMMETRIC_CRYPTO_KEY, 69) /* WebCrypto ECDSA and RSA CryptoKey (scr_webcrypto_pki.c) */ \
  X(ASYNC_HOOK, 104) /* async_hooks AsyncHook (scr_async_dyn.c) */ \
  X(ASYNC_RESOURCE, 105) /* async_hooks AsyncResource (scr_async_dyn.c) */ \
  X(BLOB, 41) /* ScrBlob — new Blob() and Blob#slice() */ \
  X(BROADCAST_CHANNEL, 51) /* worker_threads BroadcastChannel (scr_worker_events.c) */ \
  X(BUILTIN_MODULE, 21) /* native builtin export object */ \
  X(CHILD, 16) /* child_process.ChildProcess */ \
  X(CHILD_CHANNEL, 106) /* subprocess.channel's Control object (scr_child.c) */ \
  X(CIPHER, 45) /* node:crypto Cipheriv (scr_cipher.c) */ \
  X(CLOSE_EVENT, 107) /* CloseEvent (scr_event_target.c) */ \
  X(CLUSTER_WORKER, 108) /* node:cluster worker handle (scr_cluster.c) */ \
  X(CONSOLE, 32) /* stored global console value */ \
  X(CONSOLE_INSTANCE, 38) /* node:console Console instance */ \
  X(CRYPTO_KEY, 56) /* WebCrypto CryptoKey (scr_webcrypto.c) */ \
  X(CUSTOM_EVENT, 40) /* ScrEvent with detail — new CustomEvent() */ \
  X(DATE, 30) /* JavaScript Date with stable native identity */ \
  X(DECIPHER, 46) /* node:crypto Decipheriv (scr_cipher.c) */ \
  X(DGRAM_SOCKET, 62) /* dgram.Socket (scr_dgram.c) */ \
  X(DIFFIE_HELLMAN, 70) /* node:crypto DiffieHellman (scr_dh.c) */ \
  X(DIFFIE_HELLMAN_GROUP, 71) /* node:crypto DiffieHellmanGroup (scr_dh.c) */ \
  X(DIR, 44) /* fs.Dir (scr_lib.c) */ \
  X(DISPOSABLE_STACK, 49) /* DisposableStack (scr_symbol.c) */ \
  X(DNS_RESOLVER, 109) /* node:dns Resolver (scr_dns_resolve.c) */ \
  X(DNS_RESOLVER_PROMISES, 110) /* node:dns/promises Resolver (scr_dns_resolve.c) */ \
  X(ECDH, 64) /* node:crypto ECDH (scr_ecdh.c) */ \
  X(ELD_HISTOGRAM, 111) /* monitorEventLoopDelay IntervalHistogram (scr_perf_loop.c) */ \
  X(EVENT, 14) /* ScrEvent — new Event() and AbortSignal's abort events */ \
  X(EVENT_TARGET, 39) /* ScrEventTarget — new EventTarget() */ \
  X(FETCH_HEADERS, 13) /* native static-fetch response Headers */ \
  X(FETCH_REQUEST, 34) \
  X(FETCH_RESPONSE, 12) /* native static-fetch Response */ \
  X(FILE, 42) /* ScrBlob with a name — new File() */ \
  X(FILE_HANDLE, 17) /* fs/promises.FileHandle */ \
  X(FINALIZATION_REGISTRY, 72) /* FinalizationRegistry (bookkeeping only) */ \
  X(GLOBAL, 22) /* native global object identity */ \
  X(H2_SESSION, 4) /* ScrH2Session — Http2Session (client & server) */ \
  X(H2_STREAM, 5) /* ScrH2Stream — Http2Stream (client & server) */ \
  X(HASH, 52) /* node:crypto Hash (scr_lib.c) */ \
  X(HISTOGRAM, 112) /* createHistogram RecordableHistogram (scr_perf_loop.c) */ \
  X(HMAC, 53) /* node:crypto Hmac (scr_lib.c) */ \
  X(HTTP_AGENT, 7) /* ScrHttpAgent — http.Agent / https.Agent */ \
  X(HTTP_CLIENT, 6) /* ScrHttpClientReq — http.ClientRequest */ \
  X(HTTP_REQ, 0) /* ScrHttpReq — IncomingMessage (server req & client res) */ \
  X(HTTP_RES, 1) /* ScrHttpRes — ServerResponse */ \
  X(INTL_DATE_TIME_FORMAT, 113) /* Intl.DateTimeFormat (scr_intl.c) */ \
  X(INTL_LIST_FORMAT, 114) /* Intl.ListFormat (scr_intl.c) */ \
  X(INTL_NUMBER_FORMAT, 115) /* Intl.NumberFormat (scr_intl.c) */ \
  X(ITERATOR, 31) /* live native array/string/byte iterator */ \
  X(ITERATOR_HELPER, 54) /* an iterator helper object over a checked iterator (scr_json.c) */ \
  X(KEY_OBJECT, 43) /* node:crypto secret KeyObject (scr_lib.c) */ \
  X(MAC, 116) /* crypto.createMac's Mac (scr_lib.c) */ \
  X(MAP, 29) /* native Map<unknown, unknown>, shared backing */ \
  X(MATCH_SOURCE, 55) /* a match result's pending metadata (scr_regex.c) */ \
  X(MESSAGE_EVENT, 50) /* ScrEvent with data — BroadcastChannel's 'message' */ \
  X(MESSAGE_PORT, 36) \
  X(MIME_PARAMS, 81) /* util.MIMEParams (scr_mime.c) */ \
  X(MIME_TYPE, 82) /* util.MIMEType (scr_mime.c) */ \
  X(MODULE_CLASS, 63) /* node:module's Module class object (scr_module_class.c) */ \
  X(MODULE_NAMESPACE, 79) /* module namespace object read through its exports (scr_module_namespace.c) */ \
  X(NAVIGATOR, 83) /* Node's navigator global (scr_node_builtin.c) */ \
  X(NET_BLOCK_LIST, 48) /* net.BlockList (scr_net.c) */ \
  X(NET_BOUND_SOCKET, 117) /* net.BoundSocket (scr_net.c) */ \
  X(NET_SERVER, 3) /* ScrNetServer — net.Server (http.Server rides the same handle) */ \
  X(NET_SOCKET, 2) /* ScrNetSocket — net.Socket */ \
  X(NET_SOCKET_ADDRESS, 47) /* net.SocketAddress (scr_net.c) */ \
  X(NODE_ISLAND, 84) /* a Node island value (scr_node_island_handle.c) */ \
  X(PERF_ENTRY_LIST, 118) /* PerformanceObserverEntryList (scr_perf.c) */ \
  X(PERF_OBSERVER, 119) /* PerformanceObserver (scr_perf.c) */ \
  X(PRIVATE_KEY, 65) /* node:crypto PrivateKeyObject (scr_pki.c) */ \
  X(PUBLIC_KEY, 66) /* node:crypto PublicKeyObject (scr_pki.c) */ \
  X(REGEXP, 26) /* native RegExp, shared compiled pattern */ \
  X(RUN_SCOPE, 120) /* async_hooks RunScope — AsyncLocalStorage.withScope (scr_async_dyn.c) */ \
  X(SEARCH_PARAMS, 33) /* live WHATWG URLSearchParams */ \
  X(SEGMENTER, 19) /* default Unicode grapheme segmentation */ \
  X(SEGMENTER_WORD, 97) /* ICU word-granularity Segmenter (scr_intl.c) */ \
  X(SEGMENTS, 20) /* iterable immutable segmentation result */ \
  X(SEGMENTS_WORD, 98) /* its word segmentation result (scr_intl.c) */ \
  X(SET, 25) /* native Set<unknown>, shared backing map */ \
  X(SHARED_ARRAY_BUFFER, 37) \
  X(SIGN, 67) /* node:crypto Sign (scr_pki.c) */ \
  X(SLIDING_HISTOGRAM, 121) /* perf_hooks SlidingWindowHistogram (scr_perf_loop.c) */ \
  X(SOURCE_MAP, 122) /* node:module SourceMap (scr_source_map.c) */ \
  X(SPAWN_RES, 99) /* child_process spawnSync result (scr_child.c) */ \
  X(SQLITE_DB, 123) /* node:sqlite DatabaseSync (scr_sqlite.c) */ \
  X(SQLITE_ITERATOR, 124) /* StatementSync.iterate()'s iterator (scr_sqlite.c) */ \
  X(SQLITE_LIMITS, 125) /* node:sqlite DatabaseSync#limits (scr_sqlite.c) */ \
  X(SQLITE_SESSION, 126) /* node:sqlite Session (scr_sqlite.c) */ \
  X(SQLITE_STATEMENT, 127) /* node:sqlite StatementSync (scr_sqlite.c) */ \
  X(SQLITE_TAG_STORE, 128) /* node:sqlite SQLTagStore (scr_sqlite.c) */ \
  X(STAT_WATCHER, 103) /* fs.watchFile's StatWatcher (scr_watch_file.c) */ \
  X(STDIO, 27) /* stable process stdin/stdout/stderr values */ \
  X(STRING_DECODER, 78) /* compiled StringDecoder record (scr_text_codec_dyn.c) */ \
  X(TEXT_DECODER, 76) /* compiled TextDecoder record (scr_text_codec_dyn.c) */ \
  X(TEXT_ENCODER, 77) /* compiled TextEncoder record (scr_text_codec_dyn.c) */ \
  X(TRACING, 129) /* trace_events.Tracing (scr_async_dyn.c) */ \
  X(URL, 28) /* native WHATWG URL */ \
  X(URL_PATTERN, 130) /* the global URLPattern class (scr_urlpattern.c) */ \
  X(UTF8_STREAM, 131) /* fs.Utf8Stream (scr_fs_utf8_stream.c) */ \
  X(VERIFY, 68) /* node:crypto Verify (scr_pki.c) */ \
  X(WASM_GLOBAL, 61) /* WebAssembly.Global */ \
  X(WASM_INSTANCE, 58) /* WebAssembly.Instance */ \
  X(WASM_MEMORY, 59) /* WebAssembly.Memory */ \
  X(WASM_MODULE, 57) /* WebAssembly.Module (scr_wasm.c) */ \
  X(WASM_TABLE, 60) /* WebAssembly.Table */ \
  X(WEAK_MAP, 23) /* native weak-key metadata */ \
  X(WEAK_REF, 132) /* WeakRef (scr_json.c) */ \
  X(WEAK_SET, 24) /* native weak membership */ \
  X(WEBSOCKET, 133) /* the global WebSocket client (scr_websocket.c) */ \
  X(WEB_CONTROLLER, 11) /* native ReadableStreamDefaultController */ \
  X(WEB_READER, 10) /* native ReadableStreamDefaultReader */ \
  X(WEB_STREAM, 9) /* native WHATWG ReadableStream */ \
  X(WEB_TRANSFORM, 73) /* native identity TransformStream (scr_fetch.c) */ \
  X(WEB_WRITABLE, 74) /* a TransformStream's WritableStream (scr_fetch.c) */ \
  X(WEB_WRITER, 75) /* WritableStreamDefaultWriter (scr_fetch.c) */ \
  X(WORKER, 35) \
  X(WS_BYOB_CONTROLLER, 100) /* ReadableByteStreamController (scr_webstreams.c) */ \
  X(WS_BYOB_READER, 101) /* ReadableStreamBYOBReader (scr_webstreams.c) */ \
  X(WS_BYOB_REQUEST, 102) /* ReadableStreamBYOBRequest (scr_webstreams.c) */ \
  X(WS_BYTE_STRATEGY, 85) /* ByteLengthQueuingStrategy (scr_webstreams.c) */ \
  X(WS_COMPRESSION, 134) /* CompressionStream (scr_webstream_compress.c) */ \
  X(WS_COUNT_STRATEGY, 86) /* CountQueuingStrategy (scr_webstreams.c) */ \
  X(WS_DECOMPRESSION, 135) /* DecompressionStream (scr_webstream_compress.c) */ \
  X(WS_RCONTROLLER, 87) /* ReadableStreamDefaultController (scr_webstreams.c) */ \
  X(WS_READABLE, 88) /* ReadableStream for checked-dynamic code (scr_webstreams.c) */ \
  X(WS_READER, 89) /* ReadableStreamDefaultReader (scr_webstreams.c) */ \
  X(WS_TCONTROLLER, 90) /* TransformStreamDefaultController (scr_webstreams.c) */ \
  X(WS_TEXT_DECODER, 91) /* TextDecoderStream (scr_webstreams.c) */ \
  X(WS_TEXT_ENCODER, 92) /* TextEncoderStream (scr_webstreams.c) */ \
  X(WS_TRANSFORM, 93) /* TransformStream for checked-dynamic code (scr_webstreams.c) */ \
  X(WS_WCONTROLLER, 94) /* WritableStreamDefaultController (scr_webstreams.c) */ \
  X(WS_WRITABLE, 95) /* WritableStream for checked-dynamic code (scr_webstreams.c) */ \
  X(WS_WRITER, 96) /* WritableStreamDefaultWriter (scr_webstreams.c) */ \
  X(X509_CERT, 136) /* node:crypto X509Certificate in dynamic slots (scr_x509.c) */

/* Tags added since the last pin, by name only (see above). The last pin
 * moved every tag added since the one before it into the pinned list at the
 * values it had, so this one starts at 137. */
#define SCR_DYNH_NEW_TAGS(Y) \
  Y(ASYNC_DISPOSABLE_STACK) \
  Y(WASM_EXCEPTION) \
  Y(WASM_SUSPENDING) /* new WebAssembly.Suspending(fn) (scr_wasm.c) */ \
  Y(WASM_TAG)

/* Values below the largest pinned one that no tag holds, each with the
 * reason. Never reuse one without removing it here. */
#define SCR_DYNH_UNASSIGNED(Z) \
  Z(80) /* the retired segmenter that carried a sentence refusal (scr_grapheme.c) */ \

/* One member per pinned tag, sized value + 1, so its size is the largest
 * pinned value + 1: the new tags are numbered from there. Never instantiated. */
union ScrDynhPinnedSpan {
#define SCR_DYNH_SPAN_ROW(name, value) char name[(value) + 1];
  SCR_DYNH_TAGS(SCR_DYNH_SPAN_ROW)
#undef SCR_DYNH_SPAN_ROW
};

typedef enum {
#define SCR_DYNH_ENUM_ROW(name, value) SCR_DYNH_##name = value,
  SCR_DYNH_TAGS(SCR_DYNH_ENUM_ROW)
#undef SCR_DYNH_ENUM_ROW
  SCR_DYNH__LAST_PINNED = (int)sizeof(union ScrDynhPinnedSpan) - 1,
#define SCR_DYNH_NEW_ROW(name) SCR_DYNH_##name,
  SCR_DYNH_NEW_TAGS(SCR_DYNH_NEW_ROW)
#undef SCR_DYNH_NEW_ROW
} ScrDynHandleTag;

#define SCR_DYNH_RANGE_ROW(name, value) \
  _Static_assert((value) < SCR_DYNH_CAPACITY, "SCR_DYNH_" #name " is not below SCR_DYNH_CAPACITY");
SCR_DYNH_TAGS(SCR_DYNH_RANGE_ROW)
#undef SCR_DYNH_RANGE_ROW
#define SCR_DYNH_NEW_RANGE_ROW(name) \
  _Static_assert(SCR_DYNH_##name < SCR_DYNH_CAPACITY, "SCR_DYNH_" #name " is not below SCR_DYNH_CAPACITY");
SCR_DYNH_NEW_TAGS(SCR_DYNH_NEW_RANGE_ROW)
#undef SCR_DYNH_NEW_RANGE_ROW

/* Never called: a case label per tag and per unassigned value, so two tags
 * with one value, or a tag on an unassigned value, are a duplicate case
 * value and the header does not compile. */
static inline void scr_dynh_tags_distinct(ScrDynHandleTag tag) {
  switch ((int)tag) {
#define SCR_DYNH_CASE_ROW(name, value) case SCR_DYNH_##name:
    SCR_DYNH_TAGS(SCR_DYNH_CASE_ROW)
#undef SCR_DYNH_CASE_ROW
#define SCR_DYNH_NEW_CASE_ROW(name) case SCR_DYNH_##name:
    SCR_DYNH_NEW_TAGS(SCR_DYNH_NEW_CASE_ROW)
#undef SCR_DYNH_NEW_CASE_ROW
#define SCR_DYNH_UNASSIGNED_CASE_ROW(value) case value:
    SCR_DYNH_UNASSIGNED(SCR_DYNH_UNASSIGNED_CASE_ROW)
#undef SCR_DYNH_UNASSIGNED_CASE_ROW
    break;
  }
}

typedef struct ScrDyn ScrDyn;
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
typedef struct ScrClosure ScrClosure; /* full definition below (C11 repeat) */
typedef struct ScrDynTypedCast {
  const char *type_key;
  size_t type_key_len;
  void *ptr;
  void *(*retain)(void *);
  void (*release)(void *);
  bool traced;
  /* A record view (scr_dyn_record_view): the view's own record-source
   * entry owns the capsule, so the list neither owns nor releases it. */
  bool borrowed;
  struct ScrDynTypedCast *next;
} ScrDynTypedCast;

/* The compiler-emitted call glue carried by a SCR_DYN_FUNC box: checks the
 * dyn arguments against the boxed closure's declared parameter types (a
 * mismatch throws the catchable path-annotated TypeError and returns NULL
 * with the exception pending), calls through the closure, and returns the
 * result as an owned (+1) dyn value. `args` entries are BORROWED. */
typedef ScrDyn *(*ScrDynThunk)(ScrClosure *clo, ScrDyn *const *args, size_t argc);

/* A compiled closure's jsval entry (scr_js.h words): calls the closure's
 * jsval body with `args` (BORROWED words; a missing argument is undefined)
 * and returns the result as an owned word. With an exception pending the
 * word is undefined; callers test the exception cell, not the word. */
typedef void *(*ScrDynJsEntry)(ScrClosure *clo, void *const *args, size_t argc);

/* A compiled 'message' listener's typed entry: builds the closure's
 * parameter from the message's nodes (the readers below) and calls
 * the closure. Answers false, without calling it, when the message does
 * not have the parameter's layout; the caller then decodes the message
 * and calls the thunk. */
struct ScrMessage;
typedef bool (*ScrDynMessageListener)(ScrClosure *clo, const struct ScrMessage *message);

/* The kinds of a message's nodes (scr_message.c). */
typedef enum {
  SCR_MESSAGE_UNDEFINED,
  SCR_MESSAGE_NULL,
  SCR_MESSAGE_BOOL,
  SCR_MESSAGE_NUMBER,
  SCR_MESSAGE_STRING,
  SCR_MESSAGE_BIGINT,
  SCR_MESSAGE_ARRAY,
  SCR_MESSAGE_OBJECT,
  SCR_MESSAGE_STORAGE,
  SCR_MESSAGE_BYTES,
  SCR_MESSAGE_ARRAY_BUFFER,
  SCR_MESSAGE_ERROR,
  /* A deeply frozen plain-data graph shared by pointer (see publication). */
  SCR_MESSAGE_PUBLISHED,
  /* A typed value published with @scriptc/threads (immortal), delivered as
   * a fresh typed-ref capsule over the same pointer. */
  SCR_MESSAGE_TYPED_REF,
  /* A transferred MessagePort: its channel end (+1) and side. */
  SCR_MESSAGE_PORT,
  /* A native handle cloned through its unit's ScrDynHandleTransfer. */
  SCR_MESSAGE_HANDLE,
  /* A Map: entries as decimal-keyed children, key then value per entry. */
  SCR_MESSAGE_MAP,
  /* A Set: one child per entry, in insertion order. */
  SCR_MESSAGE_SET,
  SCR_MESSAGE_WRAPPER,
} ScrMessageKind;

/* Readers for compiled 'message' listeners (ScrDynMessageListener), which
 * build their typed parameter from the nodes. Node 0 is the root, and a
 * node's values have higher numbers. scr_message_readable answers whether
 * the message can reach these listeners: no node is reached twice, and it
 * holds no ports or native handles, which the receiver adopts when it
 * decodes the message. kind answers a ScrMessageKind; number reads a
 * NUMBER or BOOL node, string a STRING node (+1). fields answers whether an
 * OBJECT node has exactly the given keys, in order, and writes their value
 * nodes. */
bool scr_message_readable(const struct ScrMessage *message);
int32_t scr_message_kind(const struct ScrMessage *message, size_t node);
double scr_message_number(const struct ScrMessage *message, size_t node);
ScrStr *scr_message_string(const struct ScrMessage *message, size_t node);
bool scr_message_fields(const struct ScrMessage *message, size_t node, const char *const *names,
                        const size_t *lengths, size_t count, size_t *values);

/* Object member. Keys own shared immutable UTF-8 bytes (NUL-terminated for
 * convenience; key_len excludes the NUL) — duplicate keys were already
 * collapsed at parse time (later wins, like JS JSON.parse). */
typedef struct {
  char *key;
  size_t key_len;
  ScrDyn *value; /* owned */
  ScrDyn *getter; /* owned when this is an accessor property */
  ScrDyn *setter; /* owned when this is an accessor property */
  bool accessor : 1;
  /* Snapshot written by trace before visiting children. Collected teardown
   * must not inspect the value: an earlier cycle member may already be freed.
   * Ordinary mutations need not maintain this collector-only decision. */
  bool value_traced : 1;
  /* A namespace object's function member (scr_dyn_namespace_define), which
   * static member calls bypass: a change to its value fences instead. */
  bool fenced : 1;
  /* An accessor a class instance's checked view installs for one of the
   * class's accessor-backed members (scr_dyn_class_view_accessors). The
   * view answers the member with the getter, but the member belongs to the
   * class: own-property queries (Object.getOwnPropertyNames, a descriptor,
   * hasOwnProperty) answer as they do on the instance, where the accessor
   * is a prototype member. */
  bool class_view : 1;
  /* An ACCESSOR descriptor a program defined through this object (a
   * defineProperty-style helper putting a configurable getter over a native
   * symbol field). A refresh of a typed view keeps this entry's descriptor
   * over the fresh native data entry; the view's own synthesised accessors
   * (class_view above) do not carry it. */
  bool program_accessor : 1;
  /* Ordinary object insertion sets all three attributes true. */
  bool writable;
  bool enumerable;
  bool configurable;
} ScrDynEntry;

_Static_assert(sizeof(ScrDynEntry) == (sizeof(void *) == 8 ? 48 : 24),
               "LLVM checked-object readers use the target entry stride");
_Static_assert(offsetof(ScrDynEntry, value) == 2 * sizeof(void *),
               "LLVM checked-object readers use the third pointer-sized field");

/* Element access for a live typed reference to a native ScrArr, emitted per
 * array type by the compiler. The runtime decides presence and length from
 * the native array itself; these hooks only convert one element.
 *   get: +1 dyn view of the element at a dense index whose state is
 *        SCR_ARR_VALUE, built exactly as the whole-array snapshot builds it.
 *   set: stores `value` at index (index <= length) when it fits the element
 *        type and returns true; returns false with no side effects when it
 *        does not, so the caller can take the snapshot path and report the
 *        mismatch with its usual diagnostic. */
typedef struct ScrDynTypedArrayOps {
  ScrDyn *(*get)(void *arr, double index);
  bool (*set)(void *arr, double index, const ScrDyn *value);
} ScrDynTypedArrayOps;

/* Field access for a live typed reference to a declared-field record,
 * emitted per record shape by the compiler. `names` lists the fields in
 * the order the record's snapshot defines them; the compiler emits these
 * hooks only for shapes whose names are all ordinary (no array-index
 * spellings, no `__proto__`), so that order is also JS own-key order.
 *   has: whether field `index` is an own property (an absent optional
 *        field is not);
 *   get: +1 dyn view of field `index`, built exactly as the snapshot
 *        builds it. Callers check `has` first. */
typedef struct ScrDynTypedRecordOps {
  size_t count;
  ScrStr *const *names; /* immortal field-name strings */
  bool (*has)(void *rec, size_t index);
  ScrDyn *(*get)(void *rec, size_t index);
  /* Every field is required: `has` always answers true and no key of the
   * record can be deleted. */
  bool fixed;
  /* The field names as an immortal string[], built on first use by
   * for-in over a record with every field present (atomic slot). */
  ScrArr *keys;
  /* A shape whose values enumerate their keys in more than one order
   * (IrRecordShape.orderVariants) binds a table with only this hook: it
   * answers the table of the record's current order, which a write of an
   * optional key can change after the record is boxed. NULL in every other
   * table. */
  const struct ScrDynTypedRecordOps *(*select)(void *rec);
  /* Stores `value` into present field `index` in place when it fits the
   * field's type and answers true (also when the conversion itself threw,
   * which has then raised the write's error); answers false with no side
   * effects otherwise, leaving the snapshot path to raise its diagnostic.
   * NULL when the program never writes through a dynamic view, and for a
   * field whose storage it cannot replace (an inline union). */
  bool (*set)(void *rec, size_t index, const ScrDyn *value);
  /* Object.setPrototypeOf's prototype the native record owns: `proto_get`
   * answers it (+1; a null-kind value for the null prototype) or NULL when
   * the record has none. `proto_set` stores it: it takes its own reference,
   * a NULL pointer stores no prototype, and a null-kind value the null
   * prototype. Emitted only for a shape the program can prototype; NULL in
   * every other table. */
  ScrDyn *(*proto_get)(void *rec);
  void (*proto_set)(void *rec, ScrDyn *prototype);
} ScrDynTypedRecordOps;
/* A record capsule's ops while it answers from the native record (no view
 * created yet), or NULL. */
const ScrDynTypedRecordOps *scr_dyn_typed_ref_live_record(const ScrDyn *d);
/* The declaration-typed boundary's adoption (scr_decl_adopt.c, linked by
 * programs with boundary casts): the nodes of `source` that something else
 * still references become live capsules of the native value `capsule`
 * holds. Both borrowed; a node that is not plain data throws the path
 * TypeError before anything changes. */
void scr_dyn_decl_adopt(ScrDyn *source, ScrDyn *capsule);
void scr_dyn_adopt_shared(ScrDyn *source, ScrDyn *capsule);
/* The same for a conversion without an assertion: all of `source` becomes
 * one object with the value built from it, or nothing changes. */
void scr_dyn_adopt_whole(ScrDyn *source, ScrDyn *capsule);
/* The collection key's adoption (dynCheck.keyIdentity): the same whole
 * walk, refusing (SC2020) a source it cannot make one object with the built
 * key instead of leaving the copy. */
void scr_dyn_adopt_key(ScrDyn *source, ScrDyn *capsule);
/* A key conversion of a source the adopting walk did not take: the built key
 * must be the source's own object (or a view of it), or the refusal. */
void scr_dyn_key_check(const ScrDyn *source, const void *key);
bool scr_dyn_adoptable(const ScrDyn *source);
/* A checked conversion into a type an npm package declares failed
 * (scr_type_origin.c, linked by programs with such checks): the pending
 * TypeError's message gains the declaration and the type patch that would
 * admit the value. `origin` is the compiler's origin string. */
void scr_type_origin_note(const char *origin);
/* A checked conversion failed in a dev build (scr_conversion_trace.c,
 * linked by executables built with debug sources): with
 * SCRIPTC_CONVERSION_TRACE set, the pending TypeError and `where`, the
 * conversion's position as a stack frame line, go to stderr. */
void scr_conversion_trace(const char *where);

/* Prototype members of a compiled class seen as `unknown`, emitted per
 * class by the compiler: the string names of methods, getters and setters
 * declared on the class and its bases, and `constructor`. The checked
 * view of an instance holds only its own fields; `in` answers inherited
 * members from this table.
 *   exact: the table of the instance's own class when it may be a
 *          subclass of the capsule's static class; NULL otherwise. */
typedef struct ScrDynTypedClassOps {
  const struct ScrDynTypedClassOps *(*exact)(void *instance);
  size_t count;
  ScrStr *const *names; /* immortal member-name strings */
  ScrStr *class_name;   /* immortal constructor name; NULL for an anonymous class */
  /* The string an inherited Symbol.toStringTag getter answers for the
   * instance (+1), or NULL with a pending exception from the getter;
   * NULL when the class has no such getter. */
  ScrStr *(*string_tag)(void *instance);
  /* The class's accessor-backed members, nearest declaration first: one
   * entry per name that a `get` accessor at or above the class answers.
   * The view installs each as a non-enumerable accessor of its own, so a
   * field copied behind a getter reads the value the getter answers
   * instead of undefined.
   *   accessor_get: +1 value member `index` answers for `instance`, or
   *                 NULL with a pending exception from the getter. */
  size_t accessor_count;
  ScrStr *const *accessor_names; /* immortal member-name strings */
  ScrDyn *(*accessor_get)(void *instance, size_t index);
  /* Extras fast path (all three zero/NULL disables it):
   * field_names: the string keys the view takes from native slots
   *   (classViewFields), immortal, sorted by (byte length, bytes);
   * bag_slot: address of the instance's %dynProperties slot (an owned
   *   ScrDyn*, NULL or the undefined value when no bag exists yet). */
  size_t field_count;
  ScrStr *const *field_names;
  ScrDyn **(*bag_slot)(void *instance);
} ScrDynTypedClassOps;
_Static_assert(offsetof(ScrDynTypedClassOps, field_count) == 8 * sizeof(void *), "class ops field_count");
_Static_assert(offsetof(ScrDynTypedClassOps, bag_slot) == 10 * sizeof(void *), "class ops bag_slot");
_Static_assert(sizeof(ScrDynTypedClassOps) == 11 * sizeof(void *), "class ops size matches the emitted literal");

/* A compiled JavaScript class whose instances record their own properties
 * in a property bag and whose views inherit from the class's prototype
 * data, emitted per class by the compiler. The view of such an instance is
 * a fresh object holding exactly the bag's string-keyed properties, where
 * each declared field among them takes its value from the native slot, and
 * whose prototype is the class's. A method call can therefore resolve
 * without building the view (scr_dyn_typed_ref_bag_method).
 *   bag: the instance's bag, borrowed; NULL or undefined when it has none;
 *   prototype: +1 prototype a fresh view of the instance takes;
 *   names: the declared fields whose values come from native slots;
 *   field: +1 view value of declared field `index`. */
typedef struct ScrDynTypedBagClassOps {
  ScrDyn *(*bag)(void *instance);
  ScrDyn *(*prototype)(void *instance);
  size_t count;
  ScrStr *const *names; /* immortal field-name strings */
  ScrDyn *(*field)(void *instance, size_t index);
} ScrDynTypedBagClassOps;

struct ScrDyn {
  size_t rc; /* SIZE_MAX = immortal (unused for dyn; kept per convention) */
  ScrDynKind kind;
  /* SCR_DYN_BYTES flavor: true when the value REPRESENTS a Node Buffer
   * (stream chunks, buffer-typed boundary crossings) — Buffer's string
   * coercion and toString() decode utf8, where a plain Uint8Array joins
   * its elements ("1,2,3"). Everything else ignores it. */
  bool buffer;
  /* SCR_DYN_OBJ flavor: true for Object.create(null)'s dictionary — an
   * object with NO prototype. Method dispatch needs nothing (the checked-dynamic tree's
   * OBJ dispatch is already own-member-only, which IS Node's null-proto
   * answer); util.inspect prefixes "[Object: null prototype]", and
   * deepStrictEqual separates it from plain objects (Node compares
   * prototypes — the bytes `buffer` gate's stance). Keyed reads/writes,
   * Object.keys/entries/assign, JSON, and typeof are flag-blind, and
   * fresh copies (structuredClone) DROP the flag — Node's serialization
   * answers a plain object too. */
  bool null_proto;
  /* A deep typed-to-dyn copy has no stable native reference identity.
   * Weak collections must refuse it instead of weakly tracking its box. */
  bool copied_from_native;
  bool non_extensible; /* native objects and arrays; fits the header padding */
  union {
    bool b;
    double num;
    ScrStr *str; /* owned */
    ScrBytes *bytes; /* owned (SCR_DYN_BYTES) */
    ScrBigInt *bigint; /* owned (SCR_DYN_BIGINT) */
    /* Callbacks keep the optional symbol unit out of symbol-free binaries.
     * `registered` marks a `Symbol.for` symbol, which lives in the global
     * registry and is therefore not a weak target. */
    struct { ScrSym *value; void (*release)(ScrSym *); ScrStr *(*render)(ScrSym *); ScrStr *(*description)(ScrSym *); bool registered; } symbol;
    /* `len` is the DENSE prefix: items[0…len-1] are the values a direct
     * items[i] read may touch, and every consumer of this payload is
     * written against it. `length` is the array's own length, which
     * exceeds len only when a write (or a length assignment) named an
     * index far past the end: those elements live in `properties` under
     * their index spelling, and reads reach them through the hole
     * fallback (scr_dyn_arr_at → scr_dyn_arr_named_get). The field is last
     * so no other payload offset moves, and only the SCR_JS_OBJECT_MODEL
     * build reads or writes it (scr_dyn_arr_length inlines to len
     * otherwise). */
    struct { size_t len; size_t cap; ScrDyn **items; struct ScrDyn *properties; bool sealed; bool frozen; unsigned char *presence; struct ScrDynRegion *region; size_t length; } arr; /* owned; NULL presence means dense; region: see ScrDynRegion */
    struct {
      size_t len; /* own string-keyed properties, in both modes */
      size_t cap; /* capacity of entries (dictionary mode) or slots (layout mode) */
      /* Layout mode (`layout` non-NULL): slots[i] holds the value of the
       * property layout->keys[i] names, a writable, enumerable,
       * configurable data property. Dictionary mode (`layout` NULL):
       * entries hold keys, values and attributes. See ScrLayout.
       *
       * A layout slot is one jsval word as scr_js.h defines it, not a
       * scr_dyn pointer: a number, boolean, null or undefined is its
       * immediate, and every other value is its cell tag over an owned
       * scr_dyn node (so a number property costs no box and the compiler's
       * inline caches read and write the 8-byte word directly). Dictionary
       * mode keeps plain scr_dyn pointers. Declared void ** because this
       * header is included from scr_js.h itself; the slot helpers below
       * convert to and from scr_dyn values at the boundary. */
      union {
        ScrDynEntry *entries;
        void **slots;
      };
      /* Optional identity of the typed record that produced this ordinary
       * snapshot. Empty records and callback interfaces can retain their
       * source across repeated static-to-dynamic crossings. */
      /* Owned through source_access(source_identity, false). Callback
       * interfaces may request a fresh snapshot with the true arm. */
      void *source_identity;
      ScrDyn *(*source_access)(void *, bool materialize);
      /* Dictionary mode: the optional wide-object lookup. Layout mode with
       * more than one word of slots: the traced-slot bitmap, a block whose
       * first word is its capacity in words (NULL when no slot holds a
       * traced value; the two modes never coexist). Owns no values. */
      struct ScrDynObjectIndex *index;
      /* On a runtime-built class prototype (e.g. url.Url.prototype) and
       * on a compiled class's prototype object: the constructor name
       * (static or immortal text) util.inspect prints for objects
       * inheriting from it (scr_dyn_class_name). NULL otherwise. Names
       * that are copies live on prototypes that live until their thread
       * exits, and those clear it before release; reuse of a freed object
       * resets it (scr_dyn_alloc). */
      const char *class_name;
      struct ScrDynRegion *region; /* see ScrDynRegion */
      /* The object's layout in layout mode, NULL in dictionary mode. The
       * dynamic tier's inline caches key on it. */
      const struct ScrLayout *layout;
      /* Layout mode: bit i is the collector's snapshot of whether slot i's
       * value is traced (ScrDynEntry.value_traced in dictionary mode). */
      size_t slots_traced;
    } obj; /* owned */
    /* SCR_DYN_FUNC: the boxed closure (owned) + its call descriptor. `sig`
     * and `name` are static compiler-emitted literals (never freed); name
     * may be NULL (anonymous — inspect prints [Function (anonymous)]).
     * The dyn→closure ownership edge is traced by the cycle collector. */
    struct { ScrClosure *clo; ScrDynThunk thunk; const char *sig; const char *name; uint32_t arity; ScrClassObj *class_obj; ScrDynMessageListener message; ScrDynJsEntry js; } fn;
    /* Native handles normally keep conservative ownership edges. Sets
     * backed by cycle-capable maps expose their edge to the collector.
     * Cache that allocation property: during collection the map may be
     * freed before its box, so disposal must not inspect the map again. */
    struct { void *ptr; ScrDynHandleTag tag; bool traced; } handle;
    /* SCR_DYN_TYPED_REF: original static value + its compiler-emitted
     * identity tag, RC adapters, and ordinary dyn snapshot adapter. */
    struct {
      void *ptr;
      void *(*retain)(void *);
      void (*release)(void *);
      const char *type_key;
      ScrDyn *(*materialize)(void *);
      void (*commit)(void *, const ScrDyn *);
      /* Live native arrays: per-element access that bypasses the whole-array
       * snapshot (scr_dyn_typed_ref_bind_array). Declared-field records
       * keep their ScrDynTypedRecordOps here instead, flagged by `record`
       * (scr_dyn_typed_ref_bind_record), and class instances their
       * ScrDynTypedClassOps, flagged by `klass`
       * (scr_dyn_typed_ref_bind_class), or their ScrDynTypedBagClassOps,
       * flagged by `bag_class` (scr_dyn_typed_ref_bind_bag_class). NULL for
       * other referents. */
      const ScrDynTypedArrayOps *array;
      /* Both caches belong to this capsule. ReadableStream canonicalizes
       * capsules for repeated source references, so the refreshed dyn view
       * and every structurally converted static view keep JS reference
       * identity while the source reference remains observable. */
      ScrDyn *materialized;
      ScrDynTypedCast *casts;
      /* One word keeps this, the largest payload, at its previous size.
       * Dynamic-tier inline caches read record, klass and bag_class as
       * the word's top three bits (backend/llvm/js-ic.ts nativeArray). */
      uint32_t type_key_len : 27;
      uint32_t traced : 1; /* native referent has a cycle header */
      uint32_t observed : 1; /* native release reports this identity's disposal */
      uint32_t record : 1; /* `array` holds ScrDynTypedRecordOps */
      uint32_t klass : 1; /* `array` holds ScrDynTypedClassOps */
      uint32_t bag_class : 1; /* `array` holds ScrDynTypedBagClassOps */
    } typed_ref;
    /* SCR_DYN_PROMISE: the retained promise. The boundary contract: it
     * settles with a dyn payload (SCR_EXC_REF ScrDyn fulfillment or a
     * void fulfillment awaiters read as the undefined value) — the
     * emitted converters guarantee it (direct box for promise<dyn>,
     * adapter promise otherwise). */
    ScrPromise *promise;

    struct {
      ScrDyn *target;  /* owned; NULL once revoked */
      ScrDyn *handler; /* owned; NULL once revoked */
      /* IsCallable/IsConstructor captured at ProxyCreate, so a revoked
       * function Proxy keeps typeof "function" (ECMA-262 §28.2.2.1). */
      unsigned char callable;
      unsigned char constructible;
    } proxy;
  } v;
  /* Keep the checked value payload at its established offset: generated
   * native converters read array and object fields directly. */
  struct ScrDyn *prototype;
  /* Symbol properties have their own descriptor table. Its private string
   * keys encode native identities; symbol_keys retains the actual keys in
   * insertion order, never exposing those encodings to JavaScript. */
  struct ScrDyn *symbol_properties;
  struct ScrDyn *symbol_keys;
};
/* Compiled class dispatch reads a capsule's instance and key in place. */
_Static_assert(offsetof(ScrDyn, v.typed_ref.ptr) == 16, "typed_ref.ptr offset");
_Static_assert(offsetof(ScrDyn, null_proto) == sizeof(size_t) + sizeof(ScrDynKind) + 1,
               "dyn-to-record conversions read null_proto at byte 13 (9 on wasm32)");
_Static_assert(offsetof(ScrDyn, v.typed_ref.type_key) == 16 + 3 * sizeof(void *),
               "typed_ref.type_key offset");
/* Emitted brand probes read type_key_len as the low 27 bits of the 32-bit
 * word after `casts` (native 88, wasm32 52). */
_Static_assert(offsetof(ScrDyn, v.typed_ref.casts) == 16 + 8 * sizeof(void *),
               "typed_ref.casts offset");
/* The region links ride in payload space the capsule variant already
 * reserves, so dyn nodes keep their size (and allocation size class). */
_Static_assert(sizeof(((ScrDyn *)0)->v.arr) <= sizeof(((ScrDyn *)0)->v.typed_ref) &&
               sizeof(((ScrDyn *)0)->v.obj) <= sizeof(((ScrDyn *)0)->v.typed_ref),
               "dyn region links must not grow the node");
/* Dynamic-tier inline caches read the layout word and slots in place (64-bit). */
_Static_assert(sizeof(void *) != 8 || offsetof(ScrDyn, v.obj.layout) == 80, "v.obj.layout offset");
_Static_assert(sizeof(void *) != 8 || offsetof(ScrDyn, v.obj.slots) == 32, "v.obj.slots offset");
_Static_assert(sizeof(void *) != 8 || offsetof(ScrDyn, v.obj.region) == 72, "v.obj.region offset");
/* The emitter loads the object model build's length at these offsets
 * (dyn.ts arrLengthOf), so both pointer widths are pinned. */
_Static_assert(sizeof(void *) != 8 || offsetof(ScrDyn, v.arr.length) == 72, "v.arr.length offset");
_Static_assert(sizeof(void *) != 4 || offsetof(ScrDyn, v.arr.length) == 44, "v.arr.length offset (wasm32)");

/* An array's own length. Equal to the dense prefix length `len` unless the
 * JavaScript object model build stored an element past it (see the arr
 * payload's comment). Without that build the field is never touched, and
 * the macro is the same read the call sites made before it existed. The
 * emitted keyed read's `length` answer loads the field directly at its
 * offset in that build, which the assert above pins. */
#ifdef SCR_JS_OBJECT_MODEL
#define scr_dyn_arr_length(d) ((d)->v.arr.length)
#else
#define scr_dyn_arr_length(d) ((d)->v.arr.len)
#endif

/* Moves the dense prefix, and with it the array's length. A dense mutation
 * only runs while the two agree (a length past the prefix sends the call to
 * the property table), so every dense path keeps them equal: a pop, shift or
 * splice that shrank only `len` would leave a length no element back.
 * Macros rather than functions: without that build they expand to the same
 * assignments the call sites made before the length existed, so the default
 * build's code is unchanged. */
#ifdef SCR_JS_OBJECT_MODEL
#define scr_dyn_arr_set_len(d, n) ((d)->v.arr.length = (n), (d)->v.arr.len = (n))
/* One shorter, as an expression: the value the prefix and length move to. */
#define scr_dyn_arr_dec_len(d) ((d)->v.arr.length = --(d)->v.arr.len)
#else
#define scr_dyn_arr_set_len(d, n) ((d)->v.arr.len = (n))
#define scr_dyn_arr_dec_len(d) (--(d)->v.arr.len)
#endif

/* ── layouts ───────────────────────────────────────────────────────────
 * An ordinary object (SCR_DYN_OBJ) is in one of two modes.
 *
 * Layout mode: v.obj.layout names the object's key sequence, a node of the
 * thread's interned transition tree, and v.obj.slots holds one jsval word
 * per key (8 bytes per property; scr_json.c's slot conversions). Every
 * property of a layout-mode object is a writable, enumerable, configurable
 * data property; objects of one key sequence share one layout, so a layout
 * pointer proves which key sits at each slot and which keys the object
 * lacks (the dynamic tier's inline caches key on it). New objects start in
 * layout mode at the thread's empty layout.
 *
 * Dictionary mode: v.obj.layout is NULL and v.obj.entries holds keys,
 * values and attributes (ScrDynEntry). An object moves there, once and for
 * good, when it gets an accessor, a non-default attribute, a delete, more
 * than SCR_LAYOUT_MAX_KEYS keys, when the thread's layout budgets are
 * spent, when it is published to other threads, and whenever code that
 * reads entries directly touches it (scr_dyn_obj_dict_entries): the conversion
 * is unobservable, so code that has not been taught layouts stays correct.
 *
 * Layouts belong to one thread and live until its runtime state is torn
 * down; they are never owned by a parse region. Each holds one reference
 * to its key's bytes (scr_json.c's shared key storage). */
/* One byte of ScrLayout.lookup stores slot + 1, so the last index (count - 1)
 * is 254 and the cap is 255. Wide JSON/CSV rows (128 columns and up) stay in
 * layout mode, where a property costs one slot word instead of a 48-byte
 * dictionary entry. */
#define SCR_LAYOUT_MAX_KEYS 255

typedef struct ScrLayoutKey {
  char *key; /* shared key bytes; one reference belongs to the layout that added it */
  uint32_t len;
  uint32_t hash; /* low bits of scr_key_hash */
} ScrLayoutKey;

typedef struct ScrLayout {
  const ScrLayoutKey *keys; /* keys[0..count); shared along a chain of layouts */
  uint32_t count;
  uint32_t lookup_mask; /* capacity - 1 of `lookup`; 0 while it has none */
  uint8_t *lookup;      /* lazily built hash index: slot + 1, 0 = empty */
  const struct ScrLayout *parent;
  struct ScrLayout *last_child; /* the most recent transition from here */
  struct ScrLayoutKeys *store;  /* the key array `keys` lives in */
  struct ScrLayout *all_next;
  /* The keys as strings in own-key order, for key walks (scr_json.c);
   * built by the first walk, NULL until then. */
  struct ScrLayoutKeyStrs *key_strs;
  /* keys[count - 1] as a string, shared by the key strings of this layout
   * and every layout below it; NULL until a walk needs it. */
  struct ScrStr *key_str;
  bool owns_store;
} ScrLayout;

/* The index of `key` in layout `layout`, or UINT32_MAX. */
uint32_t scr_layout_find(const ScrLayout *layout, const char *key, size_t key_len);
/* The layout that appends `key` (borrowed bytes) to `layout`, created on
 * first use; NULL past SCR_LAYOUT_MAX_KEYS or the thread's budgets. */
const ScrLayout *scr_layout_add(const ScrLayout *layout, const char *key, size_t key_len);
/* The thread's empty layout. */
const ScrLayout *scr_layout_root(void);
/* Moves a layout-mode object to dictionary mode (no-op otherwise). */
void scr_dyn_to_dictionary(ScrDyn *object);

/* v.obj.entries of an object in dictionary mode, converting a layout-mode
 * object first: code that reads or writes entries directly goes through
 * this. */
static inline __attribute__((always_inline)) ScrDynEntry *scr_dyn_obj_dict_entries(const ScrDyn *object) {
  if (__builtin_expect(object->v.obj.layout != NULL, 0)) scr_dyn_to_dictionary((ScrDyn *)object);
  return object->v.obj.entries;
}

/* scr_dyn_obj_key_at and scr_dyn_obj_value_at out of line, for emitted
 * code (borrowed results). */
const char *scr_dyn_member_key(const ScrDyn *object, size_t i);
size_t scr_dyn_member_key_len(const ScrDyn *object, size_t i);
ScrDyn *scr_dyn_member_value(const ScrDyn *object, size_t i);

/* ── own properties of ordinary objects ──────────────────────────────
 * The accessors are always inlined, so a binary that never sees an
 * ordinary object links no out-of-line copies. Code outside the object core (scr_json.c and scr_js_object.c) reads and
 * adjusts an SCR_DYN_OBJ's own string-keyed properties through these
 * accessors, never through v.obj.entries or v.obj.slots, so they work in
 * both modes. Index i runs over the properties in creation order,
 * 0 <= i < scr_dyn_obj_count. Keys and values are borrowed: they stay
 * valid until the object changes. */
typedef struct {
  const char *key;
  size_t key_len;
  ScrDyn *value;  /* data property; the undefined value for an accessor */
  ScrDyn *getter; /* accessor property; NULL when absent */
  ScrDyn *setter; /* accessor property; NULL when absent */
  bool accessor;
  bool writable;
  bool enumerable;
  bool configurable;
} ScrDynProp;

static inline __attribute__((always_inline)) size_t scr_dyn_obj_count(const ScrDyn *o) {
  return o->v.obj.len;
}

static inline __attribute__((always_inline)) const char *scr_dyn_obj_key_at(const ScrDyn *o, size_t i, size_t *key_len) {
  const ScrLayout *layout = o->v.obj.layout;
  if (layout) {
    *key_len = layout->keys[i].len;
    return layout->keys[i].key;
  }
  *key_len = o->v.obj.entries[i].key_len;
  return o->v.obj.entries[i].key;
}

/* Layout-slot conversion (scr_json.c). A layout slot is a jsval word (see
 * the obj payload's comment): these read one as a scr_dyn value and write
 * one from a scr_dyn value, so code that works on scr_dyn values is
 * blind to the narrower representation. */
/* The slot's value, owned (+1). */
ScrDyn *scr_dyn_slot_take(void *word);
/* `value` (moved, +1) as the word a slot holds. */
void *scr_dyn_slot_from_value(ScrDyn *value);
/* Releases a slot word the caller no longer stores. */
void scr_dyn_slot_release(void *word);
/* The slot's value, borrowed. An immediate is boxed into the object once,
 * so the borrowed value stays valid as long as the object lives. */
ScrDyn *scr_dyn_slot_borrow(ScrDyn *o, size_t i);
/* Stores `value` (moved, +1) in the slot and returns the previous value
 * (owned +1). */
ScrDyn *scr_dyn_slot_exchange(ScrDyn *o, size_t i, ScrDyn *value);

/* The value of data property i (borrowed); the undefined value for an
 * accessor property, whose functions scr_dyn_obj_prop_at answers. */
static inline __attribute__((always_inline)) ScrDyn *scr_dyn_obj_value_at(const ScrDyn *o, size_t i) {
  return o->v.obj.layout ? scr_dyn_slot_borrow((ScrDyn *)o, i) : o->v.obj.entries[i].value;
}

static inline __attribute__((always_inline)) ScrDynProp scr_dyn_obj_prop_at(const ScrDyn *o, size_t i) {
  const ScrLayout *layout = o->v.obj.layout;
  if (layout)
    return (ScrDynProp){layout->keys[i].key, layout->keys[i].len,
                        scr_dyn_slot_borrow((ScrDyn *)o, i), NULL, NULL,
                        false, true, true, true};
  const ScrDynEntry *e = &o->v.obj.entries[i];
  return (ScrDynProp){e->key, e->key_len, e->value, e->getter, e->setter,
                      e->accessor, e->writable, e->enumerable, e->configurable};
}

/* Stores `value` (moved) as the value of data property i and returns the
 * previous value (owned by the caller). Reads no keys and does not follow
 * the layout pointer, so exit-time teardown can use it after the layouts
 * are freed. */
static inline ScrDyn *scr_dyn_obj_exchange_value_at(ScrDyn *o, size_t i, ScrDyn *value) {
  if (o->v.obj.layout) return scr_dyn_slot_exchange(o, i, value);
  ScrDyn *previous = o->v.obj.entries[i].value;
  o->v.obj.entries[i].value = value;
  return previous;
}

/* The index of own property `key`, or SIZE_MAX. A linear scan in
 * dictionary mode: for code that looks up options and headers, not for hot
 * property reads. */
static inline size_t scr_dyn_obj_index_of(const ScrDyn *o, const char *key, size_t key_len) {
  if (o->v.obj.layout) {
    uint32_t i = scr_layout_find(o->v.obj.layout, key, key_len);
    return i == UINT32_MAX ? SIZE_MAX : i;
  }
  for (size_t i = 0; i < o->v.obj.len; i++) {
    const ScrDynEntry *e = &o->v.obj.entries[i];
    if (e->key_len == key_len && memcmp(e->key, key, key_len) == 0) return i;
  }
  return SIZE_MAX;
}

/* Sets the attributes of property i (`writable` is ignored for an
 * accessor property): builtin objects the runtime builds restrict their
 * members this way right after adding them. */
static inline void scr_dyn_obj_set_attrs_at(ScrDyn *o, size_t i, bool writable, bool enumerable,
                                            bool configurable) {
  if (o->v.obj.layout && writable && enumerable && configurable) return;
  ScrDynEntry *e = &scr_dyn_obj_dict_entries(o)[i];
  if (!e->accessor) e->writable = writable;
  e->enumerable = enumerable;
  e->configurable = configurable;
}

/* ── intact parse regions ─────────────────────────────────────────────
 * Every heap dyn node carries a cycle header, so an ordinary release that
 * leaves an array or object alive buffers it as a possible cycle root, and
 * reading a member of a parsed document (`parsed[i]`, JSON.stringify's
 * walk) turns every container it touches into a candidate the collector
 * must later trace. A JSON.parse result cannot lie on a cycle until the
 * program stores a reference into it, so the parser tags the containers it
 * builds with one shared region, and the region stays INTACT until the
 * first store into any of its containers that could close a cycle.
 * structuredClone and message decoding tag the documents they build the
 * same way; "the parser" below means whichever producer built the region.
 *
 * Invariant: while a region is intact, every outgoing edge of each of its
 * containers is an edge the parser created or a store of a primitive, and
 * each parser edge leads to a node the parser created later in the same
 * region (a container of the region, or a primitive). Containers have no
 * prototype, accessors, symbol or named-array tables, and every property
 * is enumerable. Following edges therefore strictly increases
 * creation order, so no node of an intact region lies on a cycle — whatever
 * points INTO the region from outside, including containers of other
 * regions. Releases of intact containers skip candidate buffering.
 *
 * Why the flag is per region and not per container: a cycle can run
 * through a container that was never written. After `child.parent = root`
 * the last outside reference to the cycle may be dropped from `root`, which
 * still has only parser edges; root's release must buffer it. Invalidating
 * the whole region on the first write makes it do so.
 *
 * Soundness of skipping: any cycle consists of non-intact nodes only, and a
 * garbage cycle becomes garbage when its last outside reference is dropped
 * — a release of one of its own (non-intact) members, which buffers as
 * before. Nodes released while their region was intact cannot have been on
 * a cycle then, and nothing intact can reach a cycle (intact containers
 * reach only their own region). A missed barrier would leak a cycle (the
 * RC audit lanes report it); it cannot free live data, because the walk and
 * teardown of every node are unchanged.
 *
 * Writers call scr_dyn_region_store(container, value) where they store a
 * reference into an existing array or object (items, entries, accessors,
 * prototype, named array properties, symbol tables). Removals, permutations
 * of a container's own items, and stores of JSON primitives or undefined
 * keep the region intact; accessor and property definitions never do.
 * Published graphs are immortal and frozen, so their releases never get
 * here and they are never written. Regions are per thread like the nodes
 * that point at them. */
typedef struct ScrDynRegion {
  size_t refs; /* containers tagged with it, plus the parser while it runs */
  bool intact;
} ScrDynRegion;

static inline ScrDynRegion *scr_dyn_region_of(const ScrDyn *d) {
  return d->kind == SCR_DYN_ARR ? d->v.arr.region : d->kind == SCR_DYN_OBJ ? d->v.obj.region : NULL;
}

/* A value that can be stored without closing a cycle or changing what the
 * region holds: the JSON primitive kinds and undefined. Everything an
 * intact container reaches is therefore a container of its region or one
 * of these, which JSON.stringify relies on (scr_json_plain_container).
 * Immortal containers (published graphs) are not inert: they may hold
 * functions, accessors or prototypes. */
static inline bool scr_dyn_region_inert(const ScrDyn *value) {
  return value && (value->kind <= SCR_DYN_STR || value->kind == SCR_DYN_UNDEF);
}

/* Write barrier: `value` (NULL when unknown) is about to be stored into
 * `container`. Immortal (published) containers are shared across threads
 * and never released, so their region is left alone. */
static inline void scr_dyn_region_store(const ScrDyn *container, const ScrDyn *value) {
  ScrDynRegion *region = scr_dyn_region_of(container);
  if (region && region->intact && container->rc != SIZE_MAX && !scr_dyn_region_inert(value))
    region->intact = false;
}

/* Other whole-document producers (structuredClone, message decoding) open
 * a region, tag each container once its members are stored, and close
 * their own reference. They must hold the same invariant as the parser:
 * fresh containers only, edges to containers created later, inert leaves
 * only (else they clear `intact`). Tagging a non-container is a no-op. */
ScrDynRegion *scr_dyn_region_open(void);
void scr_dyn_region_tag(ScrDyn *d, ScrDynRegion *region);
void scr_dyn_region_close(ScrDynRegion *region);

static inline ScrDyn *scr_dyn_retain(ScrDyn *d) {
  if (d->rc != SIZE_MAX) {
    d->rc++;
  }
  return d;
}

void scr_dyn_release(ScrDyn *d); /* releases the tree recursively; NULL-tolerant */

/* The runtime class an object inherits from (util.inspect's constructor
 * name, found on its prototype chain), or NULL. */
static inline const char *scr_dyn_class_name(const ScrDyn *d) {
  for (const ScrDyn *p = d->prototype; p; p = p->prototype)
    if (p->kind == SCR_DYN_OBJ && p->v.obj.class_name) return p->v.obj.class_name;
  return NULL;
}

/* The element hooks of a live array capsule, or NULL (including for record
 * and class capsules, which keep their hooks in the same slot). */
static inline const ScrDynTypedArrayOps *scr_dyn_typed_ref_array_ops(const ScrDyn *d) {
  return d->v.typed_ref.record || d->v.typed_ref.klass || d->v.typed_ref.bag_class
             ? NULL
             : d->v.typed_ref.array;
}

/* BORROWED own-member lookup on a SCR_DYN_OBJ; NULL when the key is absent.
 * Own DATA properties answer their value. An own ACCESSOR answers this
 * object model's placeholder for it (the undefined value): it is present,
 * but a reader that wants its value must take a semantic Get
 * (scr_dyn_option_read) so the getter runs with the right receiver, exactly
 * once per read. A member a class view synthesizes is not an own property of
 * the view and answers NULL. This is the lookup compiler-emitted presence
 * probes call, so it deliberately never runs code. */
ScrDyn *scr_dyn_obj_get(const ScrDyn *d, const char *key, size_t key_len);
/* A member read for the iterator protocols (next/return): a property Get
 * (accessors run once, as Node's does), a compiled generator's own method
 * table first. +1, or NULL with the exception pending. */
ScrDyn *scr_dyn_iterator_member(const ScrDyn *value, const char *key);
/* V8's GetIterator TypeError for a value with no Symbol.iterator. Throws. */
void scr_dyn_throw_not_iterable(const ScrDyn *value);
/* Own-enumerable check on a SCR_DYN_OBJ. */
bool scr_dyn_obj_enumerable(const ScrDyn *d, const char *key, size_t key_len);
/* Stores own property `entry` of `source` on `target` with its attributes:
 * plain data properties by an ordinary write; the others, and an own
 * `__proto__`, which an ordinary write would not store, by their descriptor. */
void scr_dyn_copy_entry(ScrDyn *target, const ScrDyn *source, const ScrDynEntry *entry);
/* Literal discriminator tests used before selecting a typed record layout.
 * Missing fields and different primitive kinds never match. Borrowed args. */
bool scr_dyn_field_eq_str(const ScrDyn *d, const ScrStr *key, const ScrStr *value);
bool scr_dyn_field_eq_num(const ScrDyn *d, const ScrStr *key, double value);
bool scr_dyn_field_eq_bool(const ScrDyn *d, const ScrStr *key, bool value);
/* The case a union's checked match takes from its string discriminant: the
 * index in `values` of the string `d`'s own data property `key` holds, or
 * -1 when every literal test above fails (`d` is not an object, or its own
 * data property `key` holds no string among `values`), or -2 when only the
 * tests themselves can tell (an accessor, a property `d` does not own, a
 * typed capsule that is not a record, or an island object, whose members
 * live in Node). Borrowed args. */
int32_t scr_dyn_discriminant_case(const ScrDyn *d, const ScrStr *key, ScrStr *const *values,
                                  size_t count);

/* Object.keys/values/entries over the checked-dynamic tree: JS own-key order (array-index
 * keys ascending first), dyn-array results (+1); values/entries RETAIN
 * member nodes. null/undefined receivers throw Node's catchable
 * TypeError. */
ScrDyn *scr_dyn_obj_keys(const ScrDyn *v);
/* A checked conversion's view of a value an island made (scr_json.c): the
 * array's elements read through the handle into a native array, holes left
 * absent; the object's own enumerable string keys read into a native object,
 * leaving out the record's declared fields (`names`, `lens`, `count`) because
 * the conversion reads those as ordinary property reads, so a getter runs
 * once. Both answer +1, or NULL with an exception pending from a getter or a
 * proxy trap. An array view of a value that is not an array answers NULL with
 * nothing pending. */
ScrDyn *scr_dyn_island_array(ScrDyn *value);
ScrDyn *scr_dyn_island_object(ScrDyn *value, const char *const *names, const size_t *lens,
                              size_t count);
ScrDyn *scr_dyn_for_in_keys(const ScrDyn *v);
/* for-in keys as a native string[] (+1); NULL with an exception pending. */
ScrArr *scr_dyn_for_in_key_strs(const ScrDyn *v);
bool scr_dyn_for_in_stable(const ScrDyn *v);
/* Object.keys as a native string[] (+1); NULL with an exception pending. */
ScrArr *scr_dyn_obj_key_strs(const ScrDyn *v);

/* The own string keys a property copy snapshots (Node's [[OwnPropertyKeys]],
 * strings only and without the enumerable filter). +1; NULL with the
 * exception pending. */
ScrArr *scr_dyn_own_key_strs_all(const ScrDyn *v);
/* Object.entries as owned (key, value) pairs: compiled code moves each
 * pair into a native [string, any] row, then frees the snapshot with
 * scr_dyn_entry_pairs_free. NULL with an exception pending. */
typedef struct {
  ScrStr *key;
  ScrDyn *value;
} ScrDynEntryPair;
typedef struct {
  size_t count;
  ScrDynEntryPair pairs[];
} ScrDynEntryPairs;
ScrDynEntryPairs *scr_dyn_obj_entry_pairs(const ScrDyn *v);
void scr_dyn_entry_pairs_free(ScrDynEntryPairs *pairs);
/* Object.values as a native array of owned checked values in own-key order
 * (+1), for results compiled code only iterates, indexes or reads. NULL with
 * an exception pending. */
ScrArr *scr_dyn_obj_value_list(const ScrDyn *v);
/* Snapshot all own string keys of a SCR_DYN_OBJ in JS order. Returns +1. */
ScrDyn *scr_dyn_obj_own_keys(const ScrDyn *v);
ScrDyn *scr_dyn_own_keys(const ScrDyn *value);
ScrDyn *scr_dyn_get_own_property_names(const ScrDyn *value);
ScrDyn *scr_dyn_get_own_property_symbols(const ScrDyn *value);
/* The object that holds `value`'s symbol-keyed properties (+1), or NULL when
 * the value keeps none: an object, array and handle hold them on themselves, a
 * function on its property object, and a byte view on its named-property
 * table. Never throws. */
ScrDyn *scr_dyn_symbol_table_of(const ScrDyn *value);
/* The own property stored under a symbol key on an object (borrowed), or
 * NULL when it has none. */
ScrDynEntry *scr_dyn_own_symbol_entry(const ScrDyn *object, const ScrDyn *key);
/* Whether `object` owns a callable Symbol.toPrimitive member (Node's
 * hasBuiltInToString consults it before the toString owner). */
bool scr_dyn_has_own_to_primitive(const ScrDyn *object);
/* The own symbol-keyed property `key` of `object` as a property view
 * (scr_dyn_obj_prop_at; `key` and `key_len` name its private storage
 * key); false when there is none. */
static inline bool scr_dyn_own_symbol_prop(const ScrDyn *object, const ScrDyn *key, ScrDynProp *out) {
  const ScrDynEntry *e = scr_dyn_own_symbol_entry(object, key);
  if (!e) return false;
  *out = (ScrDynProp){e->key, e->key_len, e->value, e->getter, e->setter,
                      e->accessor, e->writable, e->enumerable, e->configurable};
  return true;
}
/* Copies own property i of `source` to `target` (scr_dyn_copy_entry). */
static inline void scr_dyn_copy_prop_at(ScrDyn *target, const ScrDyn *source, size_t i) {
  if (source->v.obj.layout) {
    ScrDynProp prop = scr_dyn_obj_prop_at(source, i);
    ScrDynEntry entry = {.key = (char *)prop.key, .key_len = prop.key_len, .value = prop.value,
                         .writable = true, .enumerable = true, .configurable = true};
    scr_dyn_copy_entry(target, source, &entry);
    return;
  }
  scr_dyn_copy_entry(target, source, &source->v.obj.entries[i]);
}
/* The private storage name of a symbol key (+1). With it,
 * scr_dyn_symbol_init_own gives an object that has no symbol properties
 * yet its first one, a writable, enumerable, configurable data property
 * (value borrowed). */
ScrStr *scr_dyn_symbol_storage_name(const ScrDyn *key);
void scr_dyn_symbol_init_own(ScrDyn *object, ScrDyn *key, const ScrStr *storage, ScrDyn *value);
/* Object.hasOwn over a dyn receiver: OBJ member presence, ARR index
 * bounds ("length" included); nullish receivers throw Node's ToObject
 * TypeError; every other kind answers false. */
bool scr_dyn_has_own(const ScrDyn *v, const ScrStr *key);
/* The member-reachability guard of the direct own-key method calls. */
void scr_dyn_require_own_method(ScrDyn *receiver, const ScrStr *name, const ScrStr *text);
bool scr_dyn_property_is_enumerable(const ScrDyn *value, const ScrStr *key);
/* Object.assign over dyn values (+1 target back; ToObject TypeError on a
 * nullish target). Sources visit own keys in order and copy entries that
 * are enumerable when reached; ARR/STR/BYTES expose index keys. Nullish
 * and scalar/function/handle sources copy nothing. */
ScrDyn *scr_dyn_assign(ScrDyn *target, const ScrDyn *src);
ScrDyn *scr_dyn_copy_data_properties(ScrDyn *target, const ScrDyn *src);
/* Copies the own enumerable entries of `source` onto `target`, string keys then symbol keys. */
bool scr_dyn_copy_own_enumerable(ScrDyn *target, const ScrDyn *source);
ScrDyn *scr_dyn_object_rest(const ScrDyn *source, const ScrDyn *excluded);
ScrDyn *scr_dyn_copy_property_descriptors(ScrDyn *target, const ScrDyn *src);
/* scr_dyn_copy_property_descriptors, then a sloppy delete of each of the
 * `count` names from a fresh plain `target`, without copying the
 * configurable properties those deletes would remove. */
ScrDyn *scr_dyn_copy_property_descriptors_except(ScrDyn *target, const ScrDyn *src,
                                                 ScrStr *const *names, size_t count);
/* The same, with scr_dyn_obj_delete_field in place of the sloppy delete:
 * none of the `count` names is copied, configurable or not. Both need a
 * plain object `target` and a plain object or nullish `src`, and throw a
 * TypeError (NULL) for any other. */
ScrDyn *scr_dyn_copy_property_descriptors_except_fields(ScrDyn *target, const ScrDyn *src,
                                                        ScrStr *const *names, size_t count);
/* Variadic Object.assign (the spread-source form): the compiler packs
 * every source into one fresh dyn array — pack_push retains a plain
 * source in (BORROWED), pack_push_spread flattens a spread source through
 * the spread-call walk (V8's exact TypeError texts, `what` spelling the
 * spread expression; MAY THROW pending) — then assign_all copies each
 * pack element's own members onto the target left to right and answers
 * the target retained (+1; ToObject TypeError on a nullish target). */
void scr_dyn_pack_push(ScrDyn *pack, ScrDyn *v);
void scr_dyn_pack_push_spread(ScrDyn *pack, const ScrDyn *src, const ScrStr *what);
/* The iterated-path twin — a spread that is NOT the single last argument
 * takes V8's iterator-protocol failure texts, which describe the VALUE
 * ("object null", "number 5", ...) instead of spelling the expression. */
void scr_dyn_pack_push_spread_iter(ScrDyn *pack, const ScrDyn *src);
ScrDyn *scr_dyn_assign_all(ScrDyn *target, const ScrDyn *sources);
ScrDyn *scr_dyn_obj_values(const ScrDyn *v);
ScrDyn *scr_dyn_obj_entries(const ScrDyn *v);

/* dyn construction — the compiler-emitted static→dyn converters (sc_td_*)
 * and index-signature overflow machinery build dyn values directly.
 * Constructors return +1; _new_str RETAINS the string into the node.
 * arr_push and obj_set take OWNERSHIP of the value (+1 moves in); obj_set
 * COPIES the key bytes and replaces a duplicate key's value (later wins,
 * like JS). scr_dyn_undefined returns THE immortal undefined value
 * (rc == SIZE_MAX — retains/releases are no-ops). */
ScrDyn *scr_dyn_undefined(void);
ScrDyn *scr_dyn_new_null(void);
ScrDyn *scr_dyn_new_bool(bool b);
ScrDyn *scr_dyn_new_num(double n);
ScrDyn *scr_dyn_native_set_new(const ScrDyn *seed);
/* The bulk insert of a constructor seed into an existing native Set or Map
 * handle, for a collection the checked-dynamic constructor created before it
 * read the adder. False with the exception pending. */
bool scr_dyn_native_collection_insert_seed(ScrDyn *collection, const ScrDyn *seed);
ScrDyn *scr_dyn_native_set(ScrMap *value); /* borrowed backing, +1 box */
bool scr_dyn_native_set_is(const ScrDyn *value);
/* The ES2025 compositions over a set-like argument (scr_dyn_collections.c):
 * the receiver is brand-checked, `other` runs GetSetRecord and the keys
 * iterator. +1, or NULL with the exception pending. */
ScrDyn *scr_dyn_set_combine(ScrDyn *receiver, const ScrStr *name, ScrDyn *other);
/* Set(iterable) and Map(iterable) for a JavaScript source: the spec's
 * constructor, which reads the class's adder (`add`/`set`) off the new
 * collection (a program's own <Class>.prototype member runs per element)
 * and closes the iterable when that call throws. A program that never
 * materialized %<Class>.prototype%, or left the adder as the builtin, keeps
 * the native constructor's bulk path. +1, or NULL with the exception
 * pending. */
ScrDyn *scr_dyn_collection_construct(const ScrStr *klass, ScrDyn *seed);
/* The values of a Set handle as a checked-dynamic array in insertion order
 * (scr_dyn_collections.c): the typed `new Set(seed)` path adds what a
 * program's own `add` inserted to the native set it keeps. +1, or NULL with
 * the exception pending. */
ScrDyn *scr_dyn_set_values(ScrDyn *set);
/* <Class>.prototype.forEach with an unchecked callback: Node's
 * `<value> is not a function` for a non-callable one, and (value, key,
 * collection) visits for a Map. +1 undefined or NULL. */
ScrDyn *scr_dyn_collection_for_each(ScrDyn *receiver, const ScrStr *klass, ScrDyn *callback,
                                    ScrDyn *this_arg);
/* The interned method value of one <Class>.prototype member, and the interned
 * %<Class>.prototype% object itself (+1). */
ScrDyn *scr_dyn_collection_method(const ScrStr *klass, const ScrStr *name);
ScrDyn *scr_dyn_collection_prototype(const ScrStr *klass);
/* Object.getPrototypeOf: %<Class>.prototype% for a collection handle, else
 * the ordinary prototype read. +1, or NULL with the exception pending. */
ScrDyn *scr_dyn_collection_get_prototype(ScrDyn *value);
ScrDyn *scr_dyn_native_map(ScrMap *value); /* borrowed backing, +1 box */
/* `new Map(entries)` over a checked-dynamic seed: +1, or NULL with the
 * exception pending. */
ScrDyn *scr_dyn_native_map_new(const ScrDyn *seed);
bool scr_dyn_native_map_is(const ScrDyn *value);
void scr_regex_reset_last_index(ScrRegex *re, double index);
ScrRegex *scr_regex_new_checked(const ScrDyn *pattern, const ScrDyn *flags);
ScrRegex *scr_regex_call_checked(const ScrDyn *pattern, const ScrDyn *flags);
ScrDyn *scr_dyn_native_url(ScrUrl *value);
bool scr_dyn_native_url_is(const ScrDyn *value);
ScrDyn *scr_dyn_native_search_params(ScrSearchParams *value);
bool scr_dyn_native_search_params_is(const ScrDyn *value);
bool scr_dyn_native_date_is(const ScrDyn *value);
/* Instances of program classes declared `extends Date` (scr_lib.c). */
void scr_date_class_operation_install(ScrDyn *time, ScrDyn *methods);
/* Set by scr_date_class_operation_install; NULL in a program without such
 * a class, where every wrapper below answers false or NULL. */
typedef struct {
  bool (*time)(const ScrDyn *value, double *time);
  ScrDyn *(*to_json)(const ScrDyn *value, const ScrDyn *key);
  ScrDyn *(*to_string)(const ScrDyn *value);
  ScrDyn *(*value_of)(const ScrDyn *value);
  ScrStr *(*name)(const ScrDyn *value);
  ScrDyn *(*method)(const ScrDyn *value, const char *key, size_t key_len);
} ScrDateClassHooks;
extern const ScrDateClassHooks *scr_date_class_hooks;
static inline bool scr_dyn_date_class_time(const ScrDyn *value, double *time) {
  return scr_date_class_hooks && scr_date_class_hooks->time(value, time);
}
static inline ScrDyn *scr_dyn_date_class_to_json(const ScrDyn *value, const ScrDyn *key) {
  return scr_date_class_hooks->to_json(value, key);
}
static inline ScrDyn *scr_dyn_date_class_to_string(const ScrDyn *value) {
  return scr_date_class_hooks->to_string(value);
}
static inline ScrDyn *scr_dyn_date_class_value_of(const ScrDyn *value) {
  return scr_date_class_hooks->value_of(value);
}
static inline ScrStr *scr_dyn_date_class_name(const ScrDyn *value) {
  return scr_date_class_hooks ? scr_date_class_hooks->name(value) : NULL;
}
static inline ScrDyn *scr_dyn_date_class_method(const ScrDyn *value, const char *key, size_t key_len) {
  return scr_date_class_hooks ? scr_date_class_hooks->method(value, key, key_len) : NULL;
}
bool scr_dyn_date_instance_is(const ScrDyn *value);
ScrDyn *scr_dyn_date_class_member(const ScrDyn *d, const char *key, size_t key_len);
double scr_dyn_date_arguments_time(const ScrDyn *arguments);
ScrDyn *scr_dyn_native_date_new(const ScrDyn *arguments);
ScrDyn *scr_dyn_native_date_new_fields(const ScrDyn *arguments);
ScrDyn *scr_dyn_native_date_new_value(const ScrDyn *arguments);
ScrStr *scr_dyn_object_tag_of(const ScrDyn *d);
ScrDyn *scr_dyn_native_date_from_ms(double ms);
typedef struct ScrDate ScrDate;
ScrDyn *scr_dyn_native_date(ScrDate *date);
double scr_dyn_native_date_value(const ScrDyn *value);
ScrDyn *scr_dyn_native_regex(ScrRegex *value);
bool scr_dyn_native_regex_is(const ScrDyn *value);
ScrDyn *scr_dyn_freeze(ScrDyn *value);
/* scr_dyn_freeze of a value that is not a function (objects, arrays,
 * primitives), for runtime callers freezing data they built. It never
 * creates a function's property table, so it adds no dynamic-tier code to
 * the programs that link it. */
ScrDyn *scr_dyn_freeze_data(ScrDyn *value);
bool scr_dyn_is_frozen(const ScrDyn *value);
/* Whether a record checked from `value` is frozen: `value` is. It answers
 * for every value, where scr_dyn_is_frozen refuses values without a modeled
 * integrity level: those are not frozen, as Object.freeze refuses them. A
 * proxy is frozen exactly when its target is (the proxy invariants). */
bool scr_dyn_checked_record_frozen(const ScrDyn *value);
ScrDyn *scr_dyn_new_bigint(ScrBigInt *value); /* borrows and retains value */
ScrDyn *scr_dyn_new_symbol(ScrSym *value); /* borrows and retains value */
ScrSym *scr_sym_well_known(ScrStr *name);
/* Symbol.keyFor through a function value: the registry key, undefined, or
 * NULL with Node's TypeError for a value that is not a symbol (+1). */
ScrDyn *scr_dyn_symbol_key_for(const ScrDyn *value);
ScrDyn *scr_dyn_symbol_get(const ScrDyn *value, const ScrStr *key);
ScrDyn *scr_dyn_symbol_key_get(const ScrDyn *value, const ScrDyn *key, bool optional);
/* `using` and `await using` with a dyn value. scr_dyn_using_method runs the
 * declaration's checks: null and undefined answer undefined (nothing to
 * dispose); any other value that is not an object or function throws
 * Node's TypeError, as does a missing or non-callable [Symbol.dispose].
 * With `async`, [Symbol.asyncDispose] is read first and [Symbol.dispose]
 * is the fallback, and the answer records which one was found.
 * scr_dyn_using_dispose calls that answer with `value` as `this` at scope
 * exit and returns the call's result (+1; undefined for a sync fallback,
 * whose result `await using` does not await). Both borrow their operands
 * and return NULL with the exception pending. */
ScrDyn *scr_dyn_using_method(const ScrDyn *value, bool async);
ScrDyn *scr_dyn_using_dispose(const ScrDyn *method, const ScrDyn *value);
bool scr_dyn_using_sync_fallback(const ScrDyn *method);
/* DisposableStack (scr_symbol.c). scr_disposable_stack_new answers a new
 * stack (+1). The use, adopt and defer calls borrow their operands, throw
 * Node's ReferenceError on a disposed stack and Node's TypeError on an
 * invalid resource or callback, and return false with the exception
 * pending. scr_disposable_stack_use_callback registers `dispose(value)`
 * with the error texts of use(); the compiler passes it the disposal of a
 * class instance, whose dyn view has no methods. The stack's other members
 * are function values and getters of its dyn handle. */
ScrDyn *scr_disposable_stack_new(void);
bool scr_disposable_stack_is(const ScrDyn *value);
bool scr_disposable_stack_use(const ScrDyn *stack, const ScrDyn *value);
bool scr_disposable_callable(const ScrDyn *value);
bool scr_disposable_stack_use_callback(const ScrDyn *stack, const ScrDyn *value, const ScrDyn *dispose);
bool scr_disposable_stack_adopt(const ScrDyn *stack, const ScrDyn *value, const ScrDyn *on_dispose);
ScrDyn *scr_async_disposable_stack_new(void);
bool scr_async_disposable_stack_is(const ScrDyn *value);
bool scr_async_disposable_stack_use(const ScrDyn *stack, const ScrDyn *value);
bool scr_async_disposable_stack_use_callback(const ScrDyn *stack, const ScrDyn *value,
                                             const ScrDyn *dispose);
bool scr_async_disposable_stack_use_fallback(const ScrDyn *stack, const ScrDyn *value,
                                             const ScrDyn *dispose);
bool scr_async_disposable_stack_adopt(const ScrDyn *stack, const ScrDyn *value,
                                      const ScrDyn *on_dispose);
void scr_dyn_symbol_key_set(ScrDyn *value, ScrDyn *key, ScrDyn *stored);
/* scr_dyn_obj_set_field for a symbol-keyed field of a class instance's
 * view: replaces the value whatever the attributes copied into the view.
 * Does not consume stored. */
void scr_dyn_symbol_field_set(ScrDyn *value, ScrDyn *key, ScrDyn *stored);
void scr_dyn_symbol_key_placeholder(ScrDyn *value, ScrDyn *key);
bool scr_dyn_has_key_computed(const ScrDyn *value, const ScrDyn *key);
/* Reflect.has's target check: Node's TypeError pending for a primitive. */
void scr_dyn_reflect_has_target(const ScrDyn *target);
/* Reflect.getPrototypeOf's target check: Node's TypeError for any primitive. */
void scr_dyn_reflect_get_prototype_target(const ScrDyn *target);
bool scr_dyn_has_own_computed(const ScrDyn *value, const ScrDyn *key);
bool scr_dyn_property_is_enumerable_computed(const ScrDyn *value, const ScrDyn *key);
void scr_dyn_key_delete_computed(ScrDyn *value, const ScrDyn *key, bool strict);
bool scr_dyn_reflect_delete_property(ScrDyn *target, const ScrDyn *key);
ScrStr *scr_dyn_string_constructor(const ScrDyn *value);

/* Publishes the consumer table (scr_dyn_ops.h). Call it before handing a
 * checked-dynamic value to a unit that classifies it by comparing its
 * retain/release function against the table. */
void scr_dyn_publish_consumers(void);
/* JS ToPropertyKey: a symbol or string answers itself; any other value runs
 * ToPrimitive with the string hint, keeping a symbol answer as the key and
 * converting a non-symbol primitive with ToString. The answer is a retained
 * string or symbol (+1), or NULL with the exception pending. */
ScrDyn *scr_dyn_property_key_value(const ScrDyn *value);
ScrDyn *scr_dyn_to_numeric(const ScrDyn *value);
ScrDyn *scr_dyn_increment(const ScrDyn *value, bool increment);
/* Unary minus: ToNumeric, then the negation of that number or BigInt. */
ScrDyn *scr_dyn_negate(const ScrDyn *value);
/* Internal constructor consumes a retained symbol with its native operations. */
ScrDyn *scr_dyn_symbol_ref(ScrSym *value, void (*release)(ScrSym *), ScrStr *(*render)(ScrSym *), ScrStr *(*description)(ScrSym *));
ScrDyn *scr_dyn_new_str(ScrStr *s);
/* Throws Node's DataCloneError for a value the clone cannot carry:
 * "<rendered> could not be cloned." with the structured clone's rendering
 * (defined in scr_json.c). */
void scr_clone_value_error(const ScrDyn *v);
ScrDyn *scr_dyn_new_arr(void);
ScrDyn *scr_dyn_array_constructor(void);
/* Gives a builtin constructor value (Object, Array, Error) its builtin
 * `prototype`: non-writable, non-enumerable, non-configurable. Takes the
 * prototype. */
void scr_dyn_fn_seed_prototype(ScrDyn *function, ScrDyn *prototype);
/* The interned builtin constructor `name` (Object, Date, RegExp, Map, Set,
 * Promise, WeakMap, WeakSet) as a dynamic function value: +1. */
ScrDyn *scr_dyn_global_constructor(const ScrStr *name);
/* The same lookup by C string; NULL when Node has no interned constructor
 * of that name (no trap). */
ScrDyn *scr_dyn_global_constructor_opt(const char *name);
extern ScrDyn *(*scr_dyn_global_constructor_opt_hook)(const char *name);
/* That table as another unit reaches it: scr_dyn_invoke.c installs the hook
 * at startup when a program links it, and scr_json.c answers a value's
 * `constructor` (a DataView's, a DOMException's) with the global's own value
 * where it is set and keeps its named refusal where it is NULL. */
extern ScrDyn *(*scr_dyn_global_constructor_hook)(const ScrStr *name);
/* The constructors a dynamic `new` of an interned global builds, installed
 * by the compiler from main() only for programs whose features reach the
 * family (date / mapSet / weakCollections / nodeIsland). A NULL hook answers
 * the same TypeError a class whose implementing unit is not linked raises;
 * a program that never constructs one keeps the family's unit out of the
 * link through section collection. `args` is the argument array and `argc`
 * its length, exactly as dyn_global_construct receives them. */
typedef ScrDyn *(*ScrDynGlobalCtorFn)(const ScrDyn *args, size_t argc);
/* Installs the handle `.constructor` hooks scr_json.c reads. Emitted from
 * main() for every program that links this unit (features.dynInvoke), which
 * is exactly when the startup constructor used to run. */
void scr_dyn_global_constructor_install(void);
/* Installs one constructor family. The install functions live here, in the
 * optional unit, and ask the family's unit for its hook: the only symbol
 * edge is from this unit to an always-linked base unit (scr_lib.c) or to
 * scr_json.c, so no always-linked unit carries an undefined reference to an
 * optional one on any object format. Emitted from main() only when the
 * program links this unit and can reach the family. */
void scr_dyn_ctor_date_install(void);
/* Map, Set, WeakMap, WeakSet and WeakRef (all five live in scr_json.c). */
void scr_dyn_ctor_collections_install(void);
/* The family's hook, defined by the unit that builds it (scr_lib.c's Date,
 * scr_json.c's collections). */
ScrDynGlobalCtorFn scr_dyn_ctor_date_vtable(void);
/* Fills `out` in order: Map, Set, WeakMap, WeakSet, WeakRef. */
void scr_dyn_ctor_collections_vtable(ScrDynGlobalCtorFn *out);
/* The interned function value of an error constructor ("TypeError"), or
 * NULL for other names. */
ScrDyn *scr_dyn_error_constructor(const char *name);
/* A builtin global function (setTimeout, setImmediate, process.nextTick, ...)
 * as an interned dynamic function value: +1. */
ScrDyn *scr_dyn_builtin_function(const ScrStr *name);
/* A standard namespace object (Math, JSON, Reflect read as a JavaScript
 * value): an ordinary object whose Symbol.toStringTag is `tag` (+1).
 * `tag_key` is the Symbol.toStringTag key (borrowed), which the compiler
 * passes so this unit needs no symbol entry points. */
ScrDyn *scr_dyn_namespace_new(const ScrStr *tag, ScrDyn *tag_key);
/* Defines the own data property `key` of a namespace object. `attributes`
 * has bits 1 writable, 2 enumerable, 4 configurable; a function value
 * takes `length` as its length when it is not negative. */
void scr_dyn_namespace_define(ScrDyn *object, const ScrStr *key, ScrDyn *value, double attributes,
                              double length);
/* Marks the own property `key` of `object` as a fenced namespace member
 * (ScrDynEntry.fenced). */
void scr_dyn_fence_member(ScrDyn *object, const ScrStr *key);
/* A constant-key read of an Object.prototype member name: takes the
 * ordinary read's +1 result and answers the inherited member in place of
 * an undefined one (scr_dyn_invoke.c). */
ScrDyn *scr_dyn_inherited_read(const ScrDyn *d, const ScrStr *key, ScrDyn *read);
/* The same answer for a program's non-constant-key read of an ordinary
 * object (the backend's keyed-read helper), through the dyn-invoke unit's
 * table when the program links it (scr_json.c). Takes `read`; +1, or NULL
 * with the exception pending. The runtime's own reads do not call it. */
ScrDyn *scr_dyn_computed_inherited_read(const ScrDyn *d, const ScrStr *key, ScrDyn *read);
/* The member `key` read on Object.prototype itself, or NULL for any other
 * receiver (scr_dyn_invoke.c). */
ScrDyn *scr_dyn_object_prototype_member(const ScrDyn *d, const ScrStr *key);
/* Object.prototype.isPrototypeOf called with the receiver it was read on
 * and one argument: Node's ToObject TypeError on a nullish receiver, false
 * for a primitive argument, otherwise a walk of the argument's prototype
 * chain comparing each link with the receiver by identity (scr_dyn_invoke.c).
 * +1 answer, or NULL with the exception pending. */
ScrDyn *scr_dyn_is_prototype_of(ScrDyn *receiver, ScrDyn *argument);
/* scr_dyn_is_prototype_of as the bool a compiled call answers (false with
 * the exception pending when it threw). */
bool scr_dyn_is_prototype_of_bool(ScrDyn *receiver, ScrDyn *argument);
bool scr_dyn_arr_has_index(const ScrDyn *arr, size_t index);
void scr_dyn_arr_push_hole(ScrDyn *arr);
ScrDyn *scr_dyn_new_obj(void);
ScrDyn *scr_dyn_iterator(const ScrDyn *value, const ScrStr *spell);
/* Shared prototype state for the native array iterator and the for-of guard. */
bool scr_dyn_array_iterator_has_builtin_next(void);
ScrDyn *scr_dyn_array_iterator_resume(const ScrDyn *source, double index);
ScrDyn *scr_dyn_array_iterator_step_at(const ScrDyn *source, double index, bool *done);
ScrDyn *scr_dyn_iterator_prototype_base(void);
/* for-of over a checked-dynamic array without an iterator object
 * (scr_dyn_array_iter.c): guard the builtin iterator methods, read an element
 * at index (+1, or NULL with an exception pending), then read completion. */
bool scr_dyn_array_iter_fast(const ScrDyn *value);
ScrDyn *scr_dyn_array_iter_at(const ScrDyn *array, double index);
bool scr_dyn_array_iter_done(void);
/* for await over a checked-dynamic value (scr_dyn_for_await.c). */
ScrDyn *scr_dyn_async_iterator_open(ScrDyn *value, ScrStr *spell);
bool scr_dyn_async_iterator_was_sync(void);
void scr_dyn_async_iterator_set_sync(bool sync);
ScrDyn *scr_dyn_iterator_optional(const ScrDyn *value);
/* from.js's probe: 2 when value[Symbol.asyncIterator] is set, 1 when
 * value[Symbol.iterator] is, 0 for neither, -1 with an error pending. */
int scr_dyn_iterable_kind(const ScrDyn *value);
/* from.js's iterator: value[Symbol.asyncIterator]() when that method is
 * set (*kind 2), else value[Symbol.iterator]() (*kind 1), reading each
 * method once. +1 iterator; NULL with *kind 0 when neither is set, or
 * with *kind -1 and the error pending (also for a compiled generator,
 * which only typed code can step). */
ScrDyn *scr_dyn_from_iterator(const ScrDyn *value, int *kind);
/* scr_dyn_from_iterator, also answering a compiled generator the method
 * returns when `generators` is set (for await steps it through its
 * checked-dynamic next/return members). */
ScrDyn *scr_dyn_open_iterator(const ScrDyn *value, int *kind, bool generators);
/* One field of an iterator result object (value, done), read the way the
 * for-of protocol reads it. +1, or NULL with the error pending. */
ScrDyn *scr_dyn_iterator_result_get(const ScrDyn *result, const char *key, size_t len);
void scr_dyn_install_iterator_symbol(ScrDyn *key);
/* Whether key is Symbol.iterator (false before the symbol unit registered
 * it). Handle symbol_get ops outside that unit use it for their iterators. */
bool scr_dyn_is_iterator_symbol(const ScrDyn *key);
/* Symbol.for('nodejs.util.inspect.custom'): the symbol unit installs it
 * when the registry creates it; NULL (borrowed) until then. */
void scr_dyn_install_inspect_custom_symbol(ScrDyn *key);
ScrDyn *scr_dyn_inspect_custom_symbol(void);
/* Symbol.for(key) once scr_sym_for_install has run, NULL otherwise: units
 * outside the symbol unit create registered symbols through it. The program
 * calls scr_sym_for_install before its entry when it reads Buffer.prototype
 * as a value (RuntimeFeatures bufferPrototypeObject). Borrows key; +1. */
extern ScrSym *(*scr_sym_for_fn)(ScrStr *key);
void scr_sym_for_install(void);
/* Makes the well-known symbol `name` (Symbol.<name>), installing it as a
 * program's own read does; set by the symbol unit's constructor, NULL in a
 * program without the unit. A Proxy conversion makes Symbol.toPrimitive and
 * Symbol.toStringTag through it. */
extern void (*scr_sym_well_known_make_hook)(const char *name, size_t len);
/* Installs ToNumber's Symbol.toPrimitive step (scr_dyn_number_coerce_js).
 * The program calls it before its entry when it reads Symbol.toPrimitive
 * (RuntimeFeatures toPrimitiveNumber). */
void scr_dyn_to_primitive_number_install(void);
void scr_dyn_install_has_instance_symbol(ScrDyn *key);
void scr_dyn_install_async_iterator_symbol(ScrDyn *key);
void scr_dyn_install_async_dispose_symbol(ScrDyn *key);
void scr_dyn_install_dispose_symbol(ScrDyn *key);
void scr_dyn_install_species_symbol(ScrDyn *key);
/* Records each well-known symbol the symbol unit creates. */
void scr_dyn_install_well_known_symbol(ScrDyn *key);
void scr_dyn_install_to_string_tag_symbol(ScrDyn *key);
/* Symbol.toStringTag (borrowed), or NULL before the program first
 * evaluates it. */
const ScrDyn *scr_dyn_to_string_tag_symbol(void);
/* The string a value answers as a class's Symbol.toStringTag, or NULL when
 * it is not a string (+1). */
ScrStr *scr_dyn_tag_value(const ScrDyn *value);
/* Symbol.toPrimitive (borrowed), or NULL before the program first
 * evaluates it. */
const ScrDyn *scr_dyn_to_primitive_symbol(void);
/* Whether key is Symbol.asyncIterator. */
bool scr_dyn_is_async_iterator_symbol(const ScrDyn *key);
/* Symbol.asyncIterator (+1), or NULL before the symbol unit installed it. */
ScrDyn *scr_dyn_async_iterator_symbol_value(void);
/* True when key is Symbol.asyncDispose (registered by the symbol unit when
 * the program names it); handle symbol_get ops outside that unit use it. */
bool scr_dyn_is_async_dispose_symbol(const ScrDyn *key);
/* Symbol.asyncDispose as the symbol unit installed it (borrowed), or NULL
 * before the program names it. */
ScrDyn *scr_dyn_async_dispose_symbol_value(void);
/* Whether key is Symbol.dispose (registered by the symbol unit when the
 * program names it). */
bool scr_dyn_is_dispose_symbol(const ScrDyn *key);
ScrDyn *scr_dyn_array_values_function(void);
ScrDyn *scr_dyn_array_from_iterator(const ScrDyn *value);
ScrDyn *scr_dyn_iterator_result(ScrDyn *value);
/* Internal consumption of a captured builtin next method. Check can_step
 * once before entering the loop. step returns an owned ordinary value;
 * read step_done immediately afterward, before running any user code. */
bool scr_dyn_iterator_can_step(const ScrDyn *iterator, const ScrDyn *next);
ScrDyn *scr_dyn_iterator_step(const ScrDyn *iterator);
bool scr_dyn_iterator_step_done(const ScrDyn *iterator);
/* A native Map or Set iterator stepped by the compiler's typed walk: the
 * next live entry index of its collection, or -1 once the collection is
 * exhausted (the iterator then ends its iteration). */
double scr_dyn_collection_iterator_index(const ScrDyn *iterator);
/* For util.inspect: a native iterator's kind (0 array or typed array,
 * 1 string, 2 Map, 3 Set, 4 a handle's), its selection (0 values, 1 keys,
 * 2 entries), its collection (NULL once exhausted, and for kinds other
 * than 2 and 3) and the index its next step reads from. */
void scr_dyn_native_iterator_state(const ScrDyn *iterator, unsigned *kind, unsigned *selection,
                                   ScrMap **collection, double *index);
/* For util.inspect: a retained (+1) reference to the collection a Map or Set
 * iterator reads, or NULL once the iterator is exhausted. A render invokes
 * program code between entries, and that code can consume the iterator, which
 * drops the iterator's own reference to the collection; a render that keeps
 * reading the collection holds it through this accessor. */
ScrDyn *scr_dyn_native_iterator_source(const ScrDyn *iterator);
/* A compiled program that boxes generators and calls iterator helpers on
 * untyped values registers the checked functions that read a generator
 * capsule's next and return methods (each takes the capsule). The
 * iterator helpers below then drive compiled generators. */
void scr_dyn_set_generator_members(ScrDyn *next_getter, ScrDyn *return_getter,
                                   ScrDyn *throw_getter);
/* An iterator helper method called on a synchronous generator capsule:
 * true with *out set (+1, or NULL with the exception pending) when
 * `method` is one. NULL until the program registers its generator
 * members. */
extern SCR_TL bool (*scr_dyn_generator_helper_hook)(ScrDyn *recv, const char *method,
                                                    ScrDyn *const *args, size_t argc,
                                                    ScrDyn **out);
/* The Iterator.prototype helper method `name` as a function value (+1),
 * the value a compiled generator's helper property reads; undefined for
 * other names. */
ScrDyn *scr_dyn_iterator_helper_method(const ScrStr *name);
/* The ordinary object snapshot plus a retained typed source. source_access
 * releases that source when materialize=false and returns a fresh snapshot
 * when true. */
ScrDyn *scr_dyn_new_obj_with_identity(
    void *source, void *(*source_retain)(void *),
    ScrDyn *(*source_access)(void *, bool materialize));
bool scr_dyn_obj_same_source(const ScrDyn *a, const ScrDyn *b);
void *scr_dyn_obj_source_cast(const ScrDyn *d,
    ScrDyn *(*source_access)(void *, bool), void *(*source_retain)(void *));
/* Object.create(null): the fresh null-prototype dictionary (see the
 * null_proto flavor flag above). */
ScrDyn *scr_dyn_new_obj_null_proto(void);
ScrDyn *scr_dyn_obj_create(ScrDyn *prototype);
ScrDyn *scr_dyn_obj_create_with_properties(ScrDyn *prototype, ScrDyn *descriptors);
/* The same, where each descriptor may be any object (scr_dyn_descriptor_snapshot). */
ScrDyn *scr_dyn_obj_create_with_properties_shapes(ScrDyn *prototype, ScrDyn *descriptors);
ScrDyn *scr_dyn_get_prototype_for_identity(ScrDyn *object);
/* The prototype read of a class test's walk (scr_dyn_class_test.c, a gated
 * unit): answers for every value, null where no program class's prototype
 * can be on the chain, and scr_dyn_get_prototype_for_identity's answer for
 * the values that have a chain. */
ScrDyn *scr_dyn_class_test_prototype(ScrDyn *object);
bool scr_dyn_bag_create_field(ScrDyn *bag, const ScrStr *key);
bool scr_dyn_is_class_capsule(const ScrDyn *d);
ScrDyn *scr_dyn_get_prototype(ScrDyn *object);
bool scr_dyn_is_plain_object(ScrDyn *value);
ScrDyn *scr_dyn_get_own_property_descriptors(ScrDyn *object);
ScrDyn *scr_dyn_get_own_property_descriptors_traps(ScrDyn *object);
ScrDyn *scr_dyn_set_prototype(ScrDyn *object, ScrDyn *prototype);
ScrDyn *scr_dyn_prevent_extensions(ScrDyn *object);
bool scr_dyn_is_extensible(ScrDyn *object);
bool scr_dyn_is_extensible_query(ScrDyn *object);
ScrDyn *scr_dyn_seal(ScrDyn *object);
bool scr_dyn_is_sealed(const ScrDyn *object);
bool scr_dyn_is_sealed_query(const ScrDyn *object);
ScrDyn *scr_dyn_proxy_new(const ScrDyn *target, const ScrDyn *handler);
bool scr_dyn_is_callable(const ScrDyn *value);
ScrDyn *scr_dyn_proxy_get(const ScrDyn *proxy, const ScrStr *key);
bool scr_dyn_proxy_has(const ScrDyn *proxy, const ScrStr *key);
ScrDyn *scr_dyn_own_descriptor(const ScrDyn *value, const ScrStr *key);
void scr_dyn_proxy_set(ScrDyn *proxy, ScrStr *key, ScrDyn *value);
void scr_dyn_proxy_delete(ScrDyn *proxy, const ScrStr *key);
void scr_dyn_proxy_unsupported(const char *operation);
/* Node's TypeError for an operation on a revoked Proxy: "Cannot perform
 * '<operation>' on a proxy that has been revoked". */
void scr_dyn_proxy_revoked(const char *operation);
/* A Proxy's live target; a revoked Proxy raises Node's TypeError for
 * `operation`, or answers NULL without raising when `operation` is NULL. */
static inline ScrDyn *scr_dyn_proxy_target(const ScrDyn *proxy, const char *operation) {
  if (proxy->v.proxy.target != NULL) return proxy->v.proxy.target;
  if (operation != NULL) scr_dyn_proxy_revoked(operation);
  return NULL;
}
/* Retains the native view, preserving identity and its shared backing
 * allocation across the checked-dynamic boundary. Borrows b. */
ScrDyn *scr_dyn_new_bytes(const ScrBytes *b);
#ifdef SCR_JS_OBJECT_MODEL
/* The element at k of a typed array view as a checked-dynamic value (a BigInt
 * for the BigInt kinds), or undefined past the view's current end. +1. The
 * kind decides inside scr_json.c, so a caller that is not built twice
 * (console.table cells) reads an element through it; a numeric read of a
 * BigInt view would trap. */
ScrDyn *scr_dyn_bytes_item(const ScrBytes *b, size_t k);
#endif
ScrDyn *scr_bytes_constructor(const ScrStr *name);
bool scr_bytes_instanceof(const ScrDyn *value, const ScrDyn *callee);
bool scr_bytes_instanceof_at(const ScrDyn *value, const ScrDyn *callee, const ScrStr *refusal);
bool scr_dyn_data_view_is(const ScrDyn *value);
extern SCR_TL ScrDyn *scr_dyn_active_new_target;
ScrDyn *scr_dyn_construct(const ScrDyn *callee, const ScrDyn *args, const ScrStr *what);
ScrDyn *scr_bytes_construct(const ScrDyn *callee, const ScrDyn *args, const ScrStr *what);
/* A Node module class value (`http.IncomingMessage`, `http2.Http2ServerRequest`,
 * …): one ordinary function with a prototype object per (module, name) per
 * program, so `instanceof` and `constructor` identity compare one value.
 * Answers +1; NULL with the exception pending when the allocation failed.
 * scr_json.c. */
ScrDyn *scr_dyn_builtin_class_value(const ScrStr *module, const ScrStr *name, double arity);
/* Installed by scr_dyn_invoke.c when it interns a builtin constructor value
 * (scr_dyn_global_constructor): false when `callee` is not one of them;
 * otherwise true with `new callee(...args)` in *result (+1, or NULL with
 * the exception pending). */
extern SCR_TL bool (*scr_dyn_global_construct_fn)(const ScrDyn *callee, const ScrDyn *args,
                                                  ScrDyn **result);
/* Installed by scr_builtin_values.c when the program installs its
 * static-member lookup (scr_builtin_statics_install): the static member
 * `key` of the builtin constructor value `fn` (+1), or its property
 * descriptor when `descriptor` is true; NULL without an exception when
 * `fn` is no builtin constructor value or has no such member. Consulted
 * only for keys `fn` has no own property for. */
extern SCR_TL ScrDyn *(*scr_dyn_builtin_static_fn)(const ScrDyn *fn, const char *key, size_t key_len,
                                                   bool descriptor);
/* Installs the program's static-member lookup, a dyn function of the
 * constructor value and the key answering the member's value or null, and
 * for the key "" the name of a constructor the runtime does not intern
 * (borrowed); the first installation stands. The answer for the key "" must
 * depend only on the function's closure identity root and stay the same
 * until the statics state is reset at exit: scr_builtin_values.c keeps it
 * per immortal root (scr_bv_owner_cache). */
void scr_builtin_statics_install(ScrDyn *lookup);
/* Installed with scr_dyn_builtin_static_fn: called with a function value
 * and its property table (borrowed) whenever the table is read for a
 * change or reflection; a builtin constructor's static members become own
 * properties of the table the first time. */
extern SCR_TL void (*scr_dyn_builtin_statics_own_fn)(const ScrDyn *fn, ScrDyn *table);
/* Installed with scr_dyn_builtin_static_fn: the name of the builtin
 * constructor `fn` is (borrowed, static storage), or NULL. */
extern SCR_TL const char *(*scr_dyn_builtin_owner_fn)(const ScrDyn *fn);
ScrDyn *scr_dyn_bytes_key_get(const ScrDyn *value, const ScrStr *key);
/* A typed array's, Buffer's or DataView's own named property (+1), or NULL
 * without an exception when it has none. */
ScrDyn *scr_bytes_named_get(const ScrDyn *view, const char *key, size_t key_len);
/* The Buffer-flavored twin (stream chunks): string coercion/toString
 * decode utf8 instead of joining elements. */
ScrDyn *scr_dyn_new_buffer(const ScrBytes *b);
/* Identity-preserving transit capsule used by ReadableStream.from over
 * typed arrays. The constructor retains `ptr`; matching unbox returns +1.
 * materialize lazily creates and then retains one detached dyn snapshot.
 * The cast cache lets a non-exact dynCheck reuse one safe, compiler-built
 * target view instead of raw-casting structurally different layouts. */
ScrDyn *scr_dyn_new_typed_ref(
    void *ptr, void *(*retain)(void *), void (*release)(void *),
    const char *type_key, size_t type_key_len,
    ScrDyn *(*materialize)(void *),
    void (*commit)(void *, const ScrDyn *));
ScrDyn *scr_dyn_new_typed_ref_traced(
    void *ptr, void *(*retain)(void *), void (*release)(void *),
    const char *type_key, size_t type_key_len,
    ScrDyn *(*materialize)(void *),
    void (*commit)(void *, const ScrDyn *));
/* Intern a type key built at run time (a stack buffer): the typed reference
 * stores the returned pointer, which lives as long as the process. */
const char *scr_dyn_type_key_intern(const char *key, size_t len);

ScrDyn *scr_dyn_new_typed_ref_observed(
    void *ptr, void *(*retain)(void *), void (*release)(void *),
    const char *type_key, size_t type_key_len,
    ScrDyn *(*materialize)(void *),
    void (*commit)(void *, const ScrDyn *));
bool scr_dyn_typed_ref_is(
    const ScrDyn *d, const char *type_key, size_t type_key_len);
bool scr_dyn_typed_ref_is_key(const ScrDyn *d, const ScrStr *type_key);
bool scr_dyn_typed_ref_brand_is_key(const ScrDyn *d, const ScrStr *type_key);
bool scr_dyn_prototypes_replaced(void);
bool scr_dyn_prototype_replaced(const ScrDyn *d);
void *scr_dyn_typed_ref_unbox(const ScrDyn *d); /* +1 */
/* Record views (scr_json.c): a checked conversion's view of the record a
 * capsule holds, or NULL. */
typedef struct {
  const char *key;
  size_t key_len;
  const size_t *offsets;
  /* The source record's declared names in declaration order, as strided
   * tables: what a partial view needs to keep the properties a write adds
   * to a field the source does not declare. */
  const char *names;
  const char *lens;
  size_t name_stride, len_stride, count;
} ScrRecordViewSource;
/* The slot of field `position` of a view, or NULL for a field the viewed
 * record does not declare (a partial record view, record-views.ts). */
void *scr_record_view_slot(void *view, size_t position);
/* A partial view's field the viewed record does not declare: the property
 * a write added for it (borrowed), or NULL. */
ScrDyn *scr_record_view_extra(void *view, const char *name, size_t name_len);
/* Adds or replaces that property; consumes one reference. */
void scr_record_view_extra_set(void *view, const char *name, size_t name_len, ScrDyn *value);
void *scr_record_view_field(void *value, size_t offset, size_t position);
void *scr_dyn_record_view(ScrDyn *d, const ScrRecordViewSource *sources, size_t count,
                          const char *key, size_t key_len, void *(*alloc)(void));
ScrDyn *scr_dyn_class_view_unavailable(void *ptr);
ScrDyn *scr_dyn_typed_ref_materialize(const ScrDyn *d); /* +1 */
ScrDyn *scr_dyn_typed_ref_peek(const ScrDyn *d); /* +1 */
/* What string conversion renders for a capsule (+1): its materialized
 * view, or, for an EventTarget or Event subclass without its own
 * toString, the "[object EventTarget]" / "[object Event]" string of its
 * inherited @@toStringTag. */
ScrDyn *scr_dyn_typed_ref_string_view(const ScrDyn *d);
/* Registers the compiled String(instance) of a class (the method its
 * conversion runs: [Symbol.toPrimitive]("string") or toString) under the
 * type key of the class's instance capsules. The program registers them
 * before it runs; an instance of a class the runtime has no function for
 * keeps the conversion's refusal. */
void scr_dyn_register_class_to_string(ScrStr *type_key, ScrDyn *fn);
/* Whether the program registered a compiled String(instance) for the
 * value's class (a conversion the program defines: Symbol.toPrimitive or
 * toString). */
bool scr_dyn_class_to_string_registered(const ScrDyn *d);
void scr_dyn_typed_ref_commit(ScrDyn *d);
/* Attach per-element access to a live array capsule (idempotent). Indexed
 * reads, `length`, in-range writes, `in`, own-property probes, and array
 * iteration then touch one element instead of rebuilding the snapshot. */
void scr_dyn_typed_ref_bind_array(ScrDyn *d, const ScrDynTypedArrayOps *ops);
/* Attach per-field access to a live record capsule (idempotent). While the
 * capsule has no cached checked view (nothing has added properties or
 * changed its prototype), keyed reads of declared fields, `in`/hasOwn,
 * for-in, Object.keys/values/entries, typeof and Array.isArray answer from
 * the native record, creating only the field values they return. */
void scr_dyn_typed_ref_bind_record(ScrDyn *d, const ScrDynTypedRecordOps *ops);
/* Undeclared properties of checked records (scr_json.c). The checked
 * record builder notes its source object; a record whose source had own
 * properties the shape does not declare keeps them, in own-key order, in a
 * retained view released with the record. Its capsules adopt that view, and
 * the typed serializers consult `has` to serialize through the capsule.
 * `apply` consumes a fresh copying snapshot and returns it merged (+1). */
void scr_record_source_note(void *rec, const ScrDyn *src, const char *const *names,
                            const size_t *lens, size_t count);
bool scr_record_source_has(const void *rec);
/* Whether the record answers reflection from its declared fields alone: no
 * kept source, no link to a wider source (looked for when `may_link`), and
 * no live capsule with a view, a prototype or symbol-keyed members of its
 * own (scr_json.c). */
bool scr_record_reflects_static(const void *rec, bool may_link);
/* A conversion of a native record into a narrower record type links the
 * copy to its source when the source has properties the copy's type does
 * not declare (scr_json.c): `source` moves in and is released with the
 * copy through `release`; `pair` (nonzero) names the conversion's
 * (source type, copy type) pair. scr_record_link_pair answers a copy's
 * pair, 0 when it has no link, and scr_record_link_source its source
 * (borrowed). */
void scr_record_link(void *copy, void *source, void (*release)(void *), uint32_t pair);
/* `dst`, a record of `src`'s shape, keeps src's kept source too. */
void scr_record_source_share(void *dst, const void *src);
uint32_t scr_record_link_pair(const void *copy);
void *scr_record_link_source(const void *copy);
/* A literal that starts with `...src` creates src's keys first, in src's
 * order: when src kept a source, the fresh record `dst` (whose shape's
 * declared names are `names`) keeps one listing the keys it declares in
 * that order. Undeclared keys are not copied, as the literal copies none. */
void scr_record_source_spread(void *dst, const void *src, const char *const *names,
                              const size_t *lens, size_t count);
/* `delete rec.key` of a key the record's declared layout does not hold
 * (scr_record_source_delete.c, a gated unit): removes the own property
 * from the record's kept source (a record view deletes from the record it
 * views). Answers `delete`'s boolean: true when the property is gone, false
 * when it survives — a frozen or non-configurable property, which strict
 * code (`strict`) refuses with Node's TypeError instead. Borrows both. */
bool scr_record_source_delete(void *rec, const char *key, size_t key_len, bool strict);
/* Object.freeze of a record a program may freeze: sets SCR_RC_FROZEN in its
 * rc word (immortal records are left as they are). */
void scr_record_freeze(void *record);
/* Node's TypeError for a write to a frozen record: operation 0 assigns the
 * existing property `key`, 1 adds it, 2 deletes it. `owner` is the object's
 * text in the message ("#<Object>"). */
void scr_record_throw_frozen(ScrStr *key, ScrStr *owner, double operation);
/* The commit of a live record view converts the view into a new record
 * `from`, whose conversion keeps the view's undeclared properties, then
 * moves its fields into `to`: this moves the kept properties to `to` too,
 * replacing any `to` had. */
void scr_record_source_move(void *from, void *to);
ScrDyn *scr_record_source_view(const void *rec);
ScrDyn *scr_record_source_apply(ScrDyn *snapshot, const void *rec);
/* Attach the prototype member names of a class instance capsule
 * (idempotent), so `in` sees its methods and accessors. */
void scr_dyn_typed_ref_bind_class(ScrDyn *d, const ScrDynTypedClassOps *ops);
/* A class instance capsule's inherited Symbol.toStringTag string from its
 * class's getter (+1); NULL when it has none or the getter threw. */
ScrStr *scr_dyn_typed_ref_class_tag(const ScrDyn *d);
/* Attach the bag and prototype hooks of a capsule of a bag-tracked class
 * instance (idempotent). */
void scr_dyn_typed_ref_bind_bag_class(ScrDyn *d, const ScrDynTypedBagClassOps *ops);
/* A native stream seen as `unknown`, filled in by the stream unit with its
 * first stream and NULL before. A capsule whose snapshot adapter is `view`
 * itself holds a stream whose view is exactly the object `view` builds, so
 * a question about one member of it needs no view.
 *   get:    scr_typed_ref_stream_get, the read of one member.
 *   has:    scr_typed_ref_stream_has, `in` and Reflect.has.
 *   member: what the view of `stream` holds under `key`: 0 nothing, 1 a
 *           data property (its value +1 in *value when `value` is not
 *           NULL), 2 a method, -1 when only the view can say.
 * The two questions are reached through the record and named by the stream
 * unit alone, so a program without a stream links neither: all it carries
 * is the comparison with `view`.
 * One record for the process, not one per thread: the functions are the
 * same for every thread, and a capsule that is no stream then pays one
 * comparison with `view` and no thread-local read. The fields are atomic
 * because every thread that makes its first stream while they are still
 * NULL stores the same addresses; `view` goes in last, so a thread that
 * reads it set reads the others set. */
typedef struct ScrStreamRefHooks {
  ScrDyn *(*_Atomic view)(void *stream);
  ScrDyn *(*_Atomic get)(const ScrDyn *capsule, const ScrStr *key);
  int (*_Atomic has)(const ScrDyn *capsule, const ScrStr *key);
  int (*_Atomic member)(void *stream, const char *key, size_t key_len, ScrDyn **value);
  /* The symbol-keyed member a live stream answers itself (its
   * [Symbol.asyncIterator] method), +1, or NULL for the view to answer, and
   * whether a capsule's payload is a live stream (a real type test; the
   * address is in the unit's set only while the stream is allocated). */
  ScrDyn *(*_Atomic symbol)(void *stream, const ScrDyn *key);
  bool (*_Atomic is_stream)(const void *ptr);
  /* A checked-dynamic member write on a live stream's capsule
   * (`stream._flush = fn` after construction): true when the unit stored
   * the value for the hook it names. */
  bool (*_Atomic set)(ScrDyn *capsule, const ScrStr *key, const ScrDyn *value);
  /* A checked-dynamic `delete stream._flush`: true when the unit removed
   * the hook it names, as Node's own property delete does. */
  bool (*_Atomic delete_key)(ScrDyn *capsule, const ScrStr *key);
  /* Object.defineProperty on a live stream's capsule for a hook name: true
   * when the unit stored the descriptor's value or accessor getter. */
  bool (*_Atomic define)(ScrDyn *capsule, const ScrStr *key, const ScrDyn *descriptor);
} ScrStreamRefHooks;
extern ScrStreamRefHooks scr_stream_ref_hooks;
/* ScrStreamRefHooks.get: what the view of live stream capsule `capsule`
 * answers a read of `key`, which is no name of Object.prototype: +1, or
 * NULL when the read needs the view. */
ScrDyn *scr_typed_ref_stream_get(const ScrDyn *capsule, const ScrStr *key);
/* ScrStreamRefHooks.has: whether the view of live stream capsule `capsule`
 * holds `key`, as its own data property or as a method it inherits: 1 or
 * 0, or -1 when the view must answer. */
int scr_typed_ref_stream_has(const ScrDyn *capsule, const ScrStr *key);
/* scr_stream_dyn_view as a capsule's snapshot adapter. */
ScrDyn *scr_stream_ref_view(void *stream);
/* The method `key` that a call on a bag-tracked class instance capsule
 * reads from its view, +1, when an ordinary data property answers it: an
 * own one (a declared field's value from its native slot, or another bag
 * property's value), or else one on the view's prototype chain. NULL when
 * only the view can answer (the caller builds it), and also NULL, with the
 * exception pending, when the prototype hook threw. Never runs user
 * code. */
ScrDyn *scr_dyn_typed_ref_bag_method(const ScrDyn *d, const char *key, size_t key_len);
/* The own data property `key` of a class instance's capsule, +1, as its
 * view holds it; NULL when the instance has no such own data property, or
 * when `key` names a member of its class's prototype or of
 * Object.prototype. NULL with an exception pending when building the view
 * threw. */
ScrDyn *scr_dyn_typed_ref_own_member(const ScrDyn *d, const char *key, size_t key_len);
/* The constructor name of a class instance capsule's own class, for
 * util.inspect; NULL when the capsule is not a bound class instance, its
 * class is anonymous, or its prototype was replaced. */
const ScrStr *scr_dyn_typed_ref_class_name(const ScrDyn *d);
const char *scr_dyn_typed_ref_class_key(const ScrDyn *d);
void scr_dyn_typed_class_set_key(const ScrDynTypedClassOps *ops, const char *type_key);
/* Whether a class instance capsule's class prototype chain defines a
 * method or accessor named key; false for other values. */
bool scr_dyn_typed_ref_class_has(const ScrDyn *d, const ScrStr *key);
/* The own member `key` of a live capsule, from its native value: +1 value
 * for a present record field, an array's `length` and its present or
 * explicitly-undefined elements; NULL when the capsule has no such member
 * or the answer needs the snapshot (holes, out-of-range, or no bound ops). */
ScrDyn *scr_dyn_typed_ref_own_get(const ScrDyn *d, const ScrStr *key);
/* The keyed read d[key] of a capsule without its snapshot: the own member
 * (scr_dyn_typed_ref_own_get), or undefined for a name that the snapshot of
 * a live record or array would not own and nothing it inherits answers;
 * NULL when the read needs the snapshot. */
ScrDyn *scr_dyn_typed_ref_key_get(const ScrDyn *d, const ScrStr *key);
/* +1 view of an own element of a bound live array capsule; NULL for a hole
 * or an index at or past its length. */
ScrDyn *scr_dyn_typed_ref_element(const ScrDyn *d, size_t index);
/* Whether `d` is a live array capsule with nothing of its own: the program
 * gave the array no prototype, no properties and no class, so a hole or an
 * index past its length reads undefined without the view the capsule would
 * otherwise build. An addon walking a caller's sparse array meets one hole
 * per index, and rebuilding that view per hole made the walk quadratic. */
bool scr_dyn_typed_ref_plain_array(const ScrDyn *d);
/* The answer a live array capsule gives for `index` when the array holds no
 * element there (a hole, or an index past the end): a property of the
 * capsule's view for that index, then the array's effective prototype — the
 * one the program gave it, or the builtin array prototype — read with the
 * capsule as the receiver, so an index getter the program installed runs on
 * the array. The undefined value when neither answers (+1), or NULL with an
 * exception pending. It never rebuilds the capsule's view, so an addon
 * walking a sparse array stays linear however many times it has enumerated
 * the array first. */
ScrDyn *scr_dyn_typed_ref_index_read(const ScrDyn *d, size_t index);
/* The live length of a checked array capsule (SIZE_MAX for anything else,
 * including record and class views): reading a capsule's length one element at
 * a time must not rebuild its snapshot. */
size_t scr_dyn_typed_ref_length(const ScrDyn *d);
/* d[index] for a numeric index (+1) when the receiver answers it without
 * the property-key string: an in-range element of a dyn array, or a present
 * or explicitly undefined element of a live array capsule. NULL otherwise
 * (other receivers, holes, out-of-range and non-index numbers), and the
 * caller takes the keyed path. Never throws. */
ScrDyn *scr_dyn_index_get(const ScrDyn *d, double index);
/* d[index] on a dynamic string (+1): the one-character string at an
 * in-range integral UTF-16 index. NULL otherwise (out of range and
 * non-integral numbers), and the caller takes the keyed path. Never
 * throws. */
ScrDyn *scr_dyn_string_index_get(const ScrDyn *d, double index);
/* d[index] on a typed array or Buffer (+1): the element at an in-range
 * integral index. NULL for a DataView (numeric keys name properties), out
 * of range and non-integral numbers. Never throws. */
ScrDyn *scr_dyn_bytes_index_get(const ScrDyn *d, double index);
/* The answers of scr_dyn_index_set: the shortcut stored the element (or
 * ignored an index the receiver does not have), raised while coercing the
 * value or while fencing a receiver, or does not apply and the string-key
 * path must answer. */
typedef enum {
  SCR_DYN_INDEX_NOT_HANDLED = 0,
  SCR_DYN_INDEX_STORED = 1,
  SCR_DYN_INDEX_THREW = 2,
} ScrDynIndexSet;
/* d[index] = value for a Number key (+0 control): the element store of a
 * typed array or a dense array, without forming the key string. A number
 * spells itself as the string-key path spells it, so the index -0 is the
 * element 0. Borrows both operands; anything outside those receivers and
 * their plain element stores answers SCR_DYN_INDEX_NOT_HANDLED, and the
 * caller takes the keyed path (whose mode decides an assignment failure). */
int scr_dyn_index_set(ScrDyn *recv, double index, ScrDyn *value);
void *scr_dyn_typed_ref_cached_cast(
    const ScrDyn *d, const char *type_key, size_t type_key_len); /* +1/NULL */
void scr_dyn_typed_ref_cache_cast(
    ScrDyn *d, const char *type_key, size_t type_key_len, void *ptr,
    void *(*retain)(void *), void (*release)(void *), bool traced);
/* Retains a SCR_DYN_BYTES view (+1) for checked extraction. */
ScrBytes *scr_dyn_bytes_unbox(const ScrDyn *d);
/* Exact numeric typed-array brand; elem is a ScrBytesElem tag. */
bool scr_dyn_bytes_is(const ScrDyn *d, int elem);
bool scr_dyn_typed_array_is(const ScrDyn *d, int elem);
bool scr_dyn_util_type_is(const ScrDyn *value, const ScrStr *probe);
/* isModuleNamespaceObject's brand over this thread's boxed namespaces. Set
 * by scr_module_namespace_dyn.c (linked only into programs that box one);
 * NULL means no value on this thread has the brand. */
extern SCR_TL bool (*scr_module_namespace_dyn_is)(const ScrDyn *value);

/* Primitive wrapper objects (scr_js_wrapper.c, linked only into programs
 * that create one): `new String/Number/Boolean` (kind 0/1/2) and ToObject
 * of any primitive (String, Number, Boolean, BigInt and Symbol wrappers),
 * with the compiled String, Number, Boolean, BigInt and Symbol constructor
 * values; the instanceof, Object.prototype.toString and util.types answers
 * that read the [[PrimitiveValue]] slot; and the guard of the consumers
 * that cannot read it yet. */
ScrDyn *scr_js_wrapper_new(double kind, ScrDyn *value, ScrDyn *constructor);
ScrDyn *scr_js_wrapper_to_object(ScrDyn *value, ScrDyn *string_ctor, ScrDyn *number_ctor,
                                 ScrDyn *boolean_ctor, ScrDyn *bigint_ctor, ScrDyn *symbol_ctor);
/* The program's own constructor for a wrapper kind, installed when a module
 * body starts; the first install for a kind stands. */
void scr_js_wrapper_install_constructors(double kind, ScrDyn *constructor);
bool scr_js_wrapper_instance_of(ScrDyn *value, double kind);
ScrStr *scr_js_wrapper_object_tag(ScrDyn *value);
bool scr_js_wrapper_type_is(ScrDyn *value, ScrStr *probe);
ScrDyn *scr_js_wrapper_guard(ScrDyn *value, ScrStr *consumer);
/* structuredClone's clone of a wrapper (scr_json.c's hook): +1 the same kind
 * over the same primitive, or NULL when `value` is not a wrapper. Installed
 * by the wrapper unit, so a program without one keeps the refusal. */
extern SCR_TL ScrDyn *(*scr_js_wrapper_clone_hook)(const ScrDyn *value);
/* The wrapper unit's primitive prototype of a kind (0 String, 1 Number,
 * 2 Boolean), +1: the object X.prototype reads, so Object.getPrototypeOf(prim)
 * answers it. NULL when the program links no wrapper unit. */
extern ScrDyn *(*scr_js_wrapper_primitive_proto_hook)(double kind);
/* The collection unit's class prototype of a Map, Set, WeakMap or WeakSet
 * value (+1), NULL for any other value. Installed by scr_dyn_collections.c. */
extern ScrDyn *(*scr_dyn_collection_proto_hook)(ScrDyn *value);
/* Function.prototype as a value (+1), installed by the untyped-invoke unit
 * (scr_dyn_invoke.c), which owns it; NULL when the program links no unit
 * that can hold a function prototype. */
extern ScrDyn *(*scr_dyn_function_proto_hook)(void);
/* Stores Function.prototype's call, apply, bind and toString in the function
 * prototype closure's reserved capture slot; installed by
 * scr_dyn_builtin_methods.c, which owns those values, so a program that
 * links no such unit leaves it NULL. A dynamic function-member read calls it
 * before reading the slot, so a `fn.apply` read that precedes the program's
 * first Function.prototype value read still answers the one interned object
 * the later read answers. */
extern void (*scr_dyn_function_members_hook)(void);
/* RegExp.prototype's interned method value for the member `key` (+1), or NULL
 * when this unit holds no value for the name. Installed by
 * scr_dyn_builtin_methods.c, which owns those values, so a program that links
 * no such unit leaves it NULL and keeps scr_regex.c's refusal. A native
 * RegExp read through a checked-dynamic member (`e.test` on an untyped
 * parameter) asks here before it refuses: the value it answers is the one a
 * direct `re.test` read and `RegExp.prototype.test` intern, so the three
 * spellings share an identity as they do in Node. */
extern ScrDyn *(*scr_dyn_regexp_method_hook)(const char *key, size_t len);
/* Date.prototype as a value (+1), installed by scr_dyn_stdlib_prototype.c,
 * which owns it; NULL when the program links no standard-library prototype
 * unit (it cannot name Date.prototype then). */
extern ScrDyn *(*scr_dyn_date_proto_hook)(void);
/* ArrayBuffer.prototype as a value (+1), installed by
 * scr_dyn_stdlib_prototype.c, which owns it; NULL when the program links no
 * standard-library prototype unit (it cannot name ArrayBuffer.prototype
 * then). */
extern ScrDyn *(*scr_dyn_array_buffer_proto_hook)(void);
/* Object.getPrototypeOf's answer for a primitive: its wrapper prototype
 * where the program has one, else the per-kind cached ordinary object. +1. */
ScrDyn *scr_dyn_primitive_prototype(double kind);
ScrArr *scr_js_wrapper_guard_list(ScrArr *values, ScrStr *consumer);
bool scr_js_wrapper_is_string_method(ScrDyn *member, ScrStr *name);
ScrDyn *scr_js_wrapper_this_string(ScrDyn *value, ScrStr *name);
/* Boolean.prototype as a value in a JavaScript source: the wrapper unit's
 * prototype object for Boolean, which is also the prototype of
 * `new Boolean(v)` instances, so its valueOf/toString accept a primitive
 * boolean or a Boolean wrapper receiver and a foreign receiver throws
 * Node's brand-check TypeError. +1; `constructor` is the compiled Boolean
 * constructor value. */
ScrDyn *scr_js_wrapper_boolean_prototype(ScrDyn *constructor);

/* Promise statics called with a foreign constructor (`Promise.all.call(C, …)`,
 * scr_js_promise_generic.c, linked only into programs that make the call):
 * the specification's algorithms over NewPromiseCapability(C) and
 * GetPromiseResolve(C). `name` is one of the six statics, `thisArg` its
 * receiver and `arg` the iterable (the combinators) or the value
 * (resolve/reject). */
ScrDyn *scr_js_promise_generic_call(const ScrStr *name, const ScrDyn *thisArg, const ScrDyn *arg);

/* %Iterator%, %Iterator.prototype% and Iterator.from (scr_js_iterator.c,
 * linked only into programs that reach them): the live prototype holds
 * the interned helper methods every iterator answers; `new Iterator()`
 * throws the abstract-class TypeError; instance_of is
 * OrdinaryHasInstance(%Iterator%, value). All arguments borrowed. */
ScrDyn *scr_js_iterator_prototype(void);
ScrDyn *scr_js_iterator_constructor(void);
ScrDyn *scr_js_iterator_construct(void);
ScrDyn *scr_js_iterator_from(ScrDyn *value);
bool scr_js_iterator_instance_of(ScrDyn *value);
ScrDyn *scr_dyn_util_type_value(const ScrDyn *value, const ScrStr *probe);
void scr_dyn_arr_push(ScrDyn *arr, ScrDyn *item);
/* Spread completion for a runtime-arity argument list (`f(...xs)` in the
 * checked-dynamic tier): flattens `src` into `arr` per JS's spread over the
 * dyn's iterable kinds — arrays element-by-element (retained), strings by
 * code POINT (the string iterator), bytes by byte — and throws V8's exact
 * SPREAD-CALL TypeError for every other kind (pending; callers check):
 * nullish sources spell the spread expression (`what`), everything else is
 * the generic "Spread syntax requires ..." text. Borrows src. */
void scr_dyn_arr_push_spread(ScrDyn *arr, const ScrDyn *src, const char *what);
/* Destructuring pack over a dyn source: iterable kinds (arrays, strings by
 * code point, bytes) collect into a fresh array (+1); every other kind
 * throws V8's destructuring TypeError — `msg` verbatim when non-empty (the
 * compile-time source spelling), else the runtime kind wording. Borrows
 * both; NULL with the exception pending on the throw. */
ScrDyn *scr_dyn_iter_pack(const ScrDyn *src, const ScrStr *msg);
/* A rest element's pack (`const [a, ...rest] = d`): scr_dyn_iter_pack's
 * kinds pack as there, and other iterables step through the iterator
 * protocol to the end. +1, or NULL with the error pending. */
ScrDyn *scr_dyn_destructure_rest(const ScrDyn *src, const ScrStr *msg);
/* Destructuring's first `n` values (`const [a, b] = d`) of a dyn source
 * other than an array, string or bytes (the emitted walk packs those),
 * through the iterator protocol: an iterator with values left closes.
 * `spell` is the compile-time not-iterable wording, or NULL. +1, or NULL
 * with the error pending. */
ScrDyn *scr_dyn_iter_take(const ScrDyn *src, size_t n, const char *spell);
/* A WebIDL sequence conversion's values: true with *out a fresh array (+1) of
 * what `src` yields — packed for arrays, typed arrays and native collections,
 * stepped through the iterator protocol for any other object with
 * Symbol.iterator (a compiled generator included). False with *out untouched
 * when `src` is not an object with an iterator (the caller's record branch or
 * its own not-iterable message), or with the exception pending from reading
 * the iterator. */
bool scr_dyn_sequence_values(const ScrDyn *src, ScrDyn **out);
ScrDyn *scr_dyn_sequence_iterator(const ScrDyn *src, ScrDyn **next);
/* True for typed capsules that iterate through the protocol (a compiled
 * synchronous generator) rather than through their materialized view. */
bool scr_dyn_iterates_by_protocol(const ScrDyn *value);
/* Whether a collection constructor's seed yields its values without running
 * program code: dense arrays, strings, bytes, dense typed views and
 * collections pack, a native iterator over internal slots drains. Every
 * other iterable steps through the iterator protocol, so the constructor
 * inserts one entry per step. An array seed with a hole reads it through the
 * prototype chain, where an inherited indexed getter runs, so it steps. */
bool scr_dyn_seed_packs_natively(const ScrDyn *seed);
/* Map constructor seeds: retain array inputs for live iteration, accept
 * nullish inputs as empty, and validate each entry before reading 0/1. */
ScrDyn *scr_dyn_map_seed_entries(const ScrDyn *src);
ScrDyn *scr_dyn_map_seed_entry(const ScrDyn *entry);
bool scr_weak_map_is(const ScrDyn *value);
bool scr_weak_set_is(const ScrDyn *value);
ScrDyn *scr_weak_map_new(ScrDyn *entries);
ScrDyn *scr_finalization_registry_new(ScrDyn *cleanup);
bool scr_finalization_registry_is(const ScrDyn *value);
ScrDyn *scr_weak_set_new(ScrDyn *values);
/* WeakRef keeps its target alive; deref answers it, as Node answers a
 * target the collector has not freed. */
ScrDyn *scr_weak_ref_new(ScrDyn *target);
bool scr_weak_ref_is(const ScrDyn *value);
/* Ends this thread's weak-collection entries whose key or collection only
 * the entries' own values keep alive; returns how many. A collector pass
 * runs it by itself as the heap grows. */
size_t scr_weak_collect_entries(void);
ScrDyn *scr_dyn_from_entries(ScrDyn *entries);
ScrDyn *scr_dyn_mark_snapshot(ScrDyn *value); /* consumes and returns +1 */
/* Optional non-owning observers, installed by weak collections (worker
 * executables keep the hook in scr_thread_hot). */
#ifndef SCR_WORKERS
extern SCR_TL void (*scr_weak_dispose_hook)(void *);
#endif
void scr_weak_dispose(void *object);
/* The for-of-over-dyn pack accessors (the emitted index loop drives them
 * over a scr_dyn_iter_pack result, which is ARR by construction), and the
 * element read of a computed-read helper: an integer index below the length
 * reads the element. They answer for an ARR and for a live array capsule
 * (the receiver scr_dyn_index_get answers; its elements come back in the
 * keyed read's boxing, a hole through its plain view). scr_dyn_arr_len
 * answers 0 for every other kind; scr_dyn_arr_at answers the undefined
 * singleton for every other kind and past the end. scr_dyn_arr_at is +1. */
double scr_dyn_arr_len(const ScrDyn *d);
ScrDyn *scr_dyn_arr_at(const ScrDyn *d, double i);
/* The dynamic arrays whose callback loop (forEach, map, ...) is running on
 * this thread. A checked conversion of one of them to a typed array must not
 * adopt it in place: the suspended loop reads the dynamic payload, which the
 * adoption replaces. Enter and leave around the loop; active answers whether
 * `arr` is one of them. */
void scr_dyn_arr_iter_enter(ScrDyn *arr);
void scr_dyn_arr_iter_leave(void);
bool scr_dyn_arr_iter_active(const ScrDyn *arr);
ScrDyn *scr_dyn_arr_named_get(const ScrDyn *d, const ScrStr *key);
#ifdef SCR_JS_OBJECT_MODEL
/* Writes canonical index `idx` past the array's dense prefix as an own
 * property under its index spelling, growing the array's length to idx + 1.
 * Borrows value. False with the exception pending when the array's
 * attributes refuse the write. */
bool scr_dyn_arr_sparse_put(ScrDyn *arr, size_t idx, ScrDyn *value);
/* The canonical array index a property name spells (0…2^32-2, no leading
 * zero), the same rule the index write applies. */
bool scr_dyn_arr_index_key(const char *data, size_t len, size_t *out);
/* Array.prototype.pop's element when the length extends past the dense
 * prefix: the +1 element at last-1 (a hole reads through the prototype), or
 * NULL with the exception pending when the own element refuses the delete. */
ScrDyn *scr_dyn_arr_sparse_pop(ScrDyn *arr);
#endif
/* Whether the builtin Array.prototype object exists and carries `key`
 * before the method table installs; the inherited-read fallback leaves a
 * name it owns alone, since the read that reached it already answered. */
bool scr_dyn_array_prototype_owns(const ScrStr *key);
/* The member `key` of an array found before Array.prototype: an own named
 * property, or one on its custom prototype chain (Object.setPrototypeOf).
 * NULL when the chain reaches Array.prototype without it. +1. */
ScrDyn *scr_dyn_arr_custom_member(const ScrDyn *d, const char *key, size_t key_len);
void scr_dyn_obj_set(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
/* An own data property on a function value: the closure's property table,
 * created on first use (the compiler's function values share it). Moves
 * `value`. */
void scr_dyn_fn_set_prop(ScrDyn *function, const char *key, size_t key_len, ScrDyn *value);
void scr_dyn_obj_set_field(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
ScrDyn *scr_dyn_define_property(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor);
/* The same operation for the internal callers that carry a
 * Reflect.defineProperty result (scr_dyn_reflect_define_property and the
 * handle hooks' table definition): a definition the target or a trap REFUSES
 * sets `rejected` and keeps its TypeError pending, while every other failure
 * (an invalid descriptor, an unsupported target, a user getter's or a trap's
 * own error) does not. `rejected` is NULL when the caller reports every
 * failure by throwing. */
ScrDyn *scr_dyn_define_property_impl(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor,
                                     bool *rejected);
/* The same, where the descriptor may be any object (scr_dyn_descriptor_snapshot). */
ScrDyn *scr_dyn_define_property_shapes(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor);
/* Reflect.defineProperty: the Object.defineProperty operation, answering true
 * or false, and throwing only the failures a rejected definition does not
 * cover (an invalid descriptor, an unsupported target, a user getter). */
bool scr_dyn_reflect_define_property(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor);
/* ToPropertyDescriptor of any object: a plain object holding the present
 * fields as own data properties (+1), or NULL with an exception pending. */
ScrDyn *scr_dyn_descriptor_snapshot(const ScrDyn *descriptor);
void scr_dyn_class_field_attributes(ScrDyn *view, ScrStr *name, double bits);
void scr_dyn_class_view_attributes(ScrDyn *view, double bits);
/* The integrity state of a class instance's checked view as CLASS_* bits,
 * added to `bits`. The commits of hierarchies with an integrity word store
 * it in the word, in programs that freeze, seal or prevent extensions of
 * untyped values. `bag`, the instance's new property bag or NULL, stops
 * being extensible with the view. */
double scr_dyn_class_view_integrity(const ScrDyn *view, double bits, ScrDyn *bag);
ScrDyn *scr_class_define_field(ScrDyn *current, double field_bits, double object_bits, ScrStr *name,
                               ScrDyn *descriptor);
double scr_class_defined_bits(ScrDyn *holder, ScrStr *name);
ScrDyn *scr_class_defined_value(ScrDyn *holder, ScrStr *name);
bool scr_class_descriptor_has_value(ScrDyn *descriptor);
void scr_class_throw_read_only(ScrStr *field, ScrStr *owner);
void scr_class_throw_not_extensible(ScrStr *field);
ScrDyn *scr_dyn_get_own_property_descriptor(ScrDyn *target, ScrDyn *key);
ScrDyn *scr_dyn_array_proto_call(ScrDyn *target, ScrStr *method, ScrDyn *args);
/* Array.prototype's generic methods over an array-like receiver
 * (scr_dyn_array_like.c, linked only into programs that call them from a
 * JavaScript source): +1, or NULL with the exception pending. */
ScrDyn *scr_dyn_array_like_call(ScrDyn *recv, ScrStr *method, ScrDyn *args);
/* Number.prototype or Boolean.prototype as a value, from the primitive
 * wrapper unit that owns it (scr_js_wrapper.c): ONE object per kind, also
 * the compiled constructor's `prototype` member (linked only into programs
 * that read the values from a JavaScript source or create wrappers).
 * `kind` is "Number" or "Boolean"; `constructor` is the compiled
 * constructor value (borrowed). +1. */
ScrDyn *scr_dyn_builtin_prototype(const ScrStr *kind, ScrDyn *constructor);
/* A builtin prototype method as a function value (scr_dyn_builtin_methods.c,
 * linked only into programs that read one from a JavaScript source).
 * `owner` is "String" or "RegExp" and `member` its canonical spelling — the
 * String trims ("trim", "trimStart", "trimEnd", so trimLeft/trimRight
 * answer the same object as their standard twin) and RegExp's "exec",
 * "test" and "toString". +1, one function per (owner, member) and thread. */
ScrDyn *scr_dyn_builtin_method_value(const ScrStr *owner, const ScrStr *member);
ScrDyn *scr_dyn_array_prototype(void); /* +1, installs native method adapters */
ScrDyn *scr_dyn_array_prototype_base(void); /* +1, shared native array identity */
/* Names the prototype object of a compiled class `name` for util.inspect
 * (Node prints the constructor's name), unless it already has a name. */
void scr_dyn_name_class_prototype(ScrDyn *prototype, const ScrStr *name);
/* Native arrays read their holes as undefined without consulting
 * Array.prototype, so storing an element on Array.prototype raises SC2020.
 * True (with the error pending) when `recv` is Array.prototype. */
bool scr_dyn_array_prototype_element_fence(const ScrDyn *recv);
bool scr_dyn_is_array_prototype(const ScrDyn *d);
/* The builtin Object.prototype and Error.prototype singletons. */
bool scr_dyn_is_object_prototype(const ScrDyn *d);
bool scr_dyn_is_error_prototype(const ScrDyn *d);
/* The checked-dynamic keyed WRITE (`h.k = v` on a dyn receiver): OBJ sets
 * the member (JS: later writes win, insertion order); undefined/null and
 * non-object kinds throw Node's catchable TypeErrors (strict-mode
 * wording). All three operands BORROWED (the value is retained in). */
void scr_dyn_key_set(ScrDyn *recv, ScrStr *key, ScrDyn *value);
/* The same write at a site whose name is known only at run time, tried
 * first for a receiver of kind OBJ: true when the member was assigned to a
 * plain record (layout mode, no prototype object, extensible) through its
 * layout; false, with nothing done and nothing thrown, when the site must
 * call scr_dyn_key_set. All three operands BORROWED. */
bool scr_dyn_key_set_record(ScrDyn *recv, ScrStr *key, ScrDyn *value);
/* A property DEFINITION (a member of a JavaScript object literal, dynObjLit):
 * it creates or updates the own data property and never runs an inherited
 * accessor, so a `__proto__` member is an ordinary own member instead of
 * Object.prototype's prototype setter. A computed member coerces its key
 * first (scr_dyn_key_define_computed). Every other key behaves as
 * scr_dyn_key_set. All three operands BORROWED (the value is retained in). */
void scr_dyn_key_define(ScrDyn *recv, ScrStr *key, ScrDyn *value);
void scr_dyn_key_define_computed(ScrDyn *recv, ScrDyn *key, ScrDyn *value);
/* The same in sloppy-mode code: an assignment strict mode refuses with a
 * TypeError is ignored. */
void scr_dyn_key_set_sloppy(ScrDyn *recv, ScrStr *key, ScrDyn *value);
/* A gated unit's write path that raises the strict-mode refusal notes it,
 * right after the throw, so a sloppy-mode write drops exactly that
 * exception (scr_dyn_key_set_sloppy) and propagates any other. */
void scr_dyn_assign_failure_note(void);
void scr_dyn_key_set_computed_sloppy(ScrDyn *recv, ScrDyn *key, ScrDyn *value);
/* A named (non-index) property of an extensible, unfrozen ARR, stored as
 * scr_dyn_key_set stores it. Takes ownership of value. */
void scr_dyn_arr_named_put(ScrDyn *arr, const char *key, size_t key_len, ScrDyn *value);
void scr_dyn_key_set_computed(ScrDyn *recv, ScrDyn *key, ScrDyn *value);
void scr_dyn_key_delete(ScrDyn *recv, const ScrStr *key, bool strict);
/* Expression-position `delete` on a primitive base: ToPropertyKey of the
 * key, then ToObject's wrapper, whose own non-configurable properties (a
 * String's indexes and `length`) answer false in sloppy code and throw in
 * strict code. Both operands BORROWED; returns the delete's answer. */
bool scr_dyn_primitive_delete(ScrDyn *recv, const ScrDyn *raw_key, bool strict);
/* Removes the own property `key` of an ordinary object whatever its
 * attributes, as scr_dyn_obj_set_field replaces values. */
void scr_dyn_obj_delete_field(ScrDyn *obj, const ScrStr *key);
/* The same for the own symbol-keyed property `symbol` of an ordinary
 * object. */
void scr_dyn_obj_delete_symbol_field(ScrDyn *obj, ScrDyn *symbol);
/* This thread's global object box (borrowed). Every spelling of the global
 * object answers it; its symbol-keyed properties are the global object's
 * (scr_node_builtin.c). */
ScrDyn *scr_global_object(void);
/* The Node globals the native runtime does not implement (host-globals.ts):
 * the compiler hands over its derived name table (idempotent, first install
 * stands), and the dynamic global object's read and `in` answers throw Node's
 * TypeError for exactly those names (scr_global_host_absent.c). */
void scr_global_host_absent_install(ScrArr *names);
/* True when the name is one of them — the error is pending in that case. */
bool scr_global_host_absent_check(const char *key, size_t length);
/* `key in <global object>`: the check above, then the global object's
 * answer: the program's own properties and the names of Node's global
 * object (`present`, the compiler's table). */
bool scr_global_host_absent_has(ScrStr *key, ScrArr *present);
/* The program's builtin-global lookup, a dyn function (borrowed); the first
 * installation stands. */
void scr_global_values_install(ScrDyn *lookup);
/* An object whose keys are what `for (key in globalThis)` visits (+1). */
ScrDyn *scr_global_for_in_object(void);
/* A read of a name no declaration binds (+1): the global object's own
 * property of that name, or Node's ReferenceError (NULL, pending). */
ScrDyn *scr_global_binding_read(ScrStr *name);
/* The same property for `typeof name` (+1): undefined when absent. */
ScrDyn *scr_global_binding_value(ScrStr *name);
/* Whether the global object has that own property. */
bool scr_global_binding_has(ScrStr *name);
/* Node's navigator global (+1, one box per thread) and its members:
 * navigator.language (+1), navigator.languages (+1, one frozen array per
 * thread) and navigator.platform (+1). */
ScrDyn *scr_navigator_object(void);
ScrStr *scr_navigator_language(void);
ScrDyn *scr_navigator_languages(void);
ScrStr *scr_navigator_platform(void);
ScrDyn *scr_dyn_global_symbol_get(ScrSym *key); /* borrowed key; +1 value */
void scr_dyn_global_symbol_set(ScrSym *key, ScrDyn *value); /* both borrowed */
bool scr_dyn_global_symbol_has(ScrSym *key);
void scr_dyn_global_symbol_delete(ScrSym *key);
/* `key in v` with a runtime key (OBJ own members, ARR length/valid indices,
 * Proxy has traps). Traps and unsupported representations may throw. */
bool scr_dyn_has_key(const ScrDyn *v, const ScrStr *key);
/* The `in` operator: scr_dyn_has_key plus members inherited from builtin
 * prototypes and compiled class prototypes. */
bool scr_dyn_in(const ScrDyn *v, const ScrStr *key);
/* Bare `typeof v` on a dyn value: a +1 string the caller always releases, an
 * immortal static for the native kinds; null answers "object". Never throws. */
ScrStr *scr_dyn_typeof(const ScrDyn *d);
/* Object.prototype.toString.call over the native checked-dynamic tree; +1. */
ScrStr *scr_dyn_object_tag(const ScrDyn *d);
/* The member `key` an ordinary object of `d`'s kind inherits from its
 * builtin prototype (Object.prototype, Array.prototype, ...), or NULL when
 * its own chain defines the name or nothing builtin does. +1. */
ScrDyn *scr_dyn_inherited_member(const ScrDyn *d, const ScrStr *key);
/* That table as scr_json.c reaches it: this unit installs the hook at
 * startup when a program links it, and a JSON-only program keeps the
 * undefined read. */
extern ScrDyn *(*scr_dyn_inherited_member_hook)(const ScrDyn *d, const ScrStr *key);
/* ToString of a native Proxy: ToPrimitive with the string hint runs
 * through the Proxy's traps, as Node's does — @@toPrimitive first, then
 * OrdinaryToPrimitive over 'toString' and 'valueOf', each member read with
 * the get trap and called with the Proxy as `this`. Borrows; +1, or NULL
 * with the exception pending (a trap threw, or no method answered a
 * primitive). */
ScrStr *scr_dyn_proxy_to_string(const ScrDyn *proxy);
/* Receiver-kind-dispatched toString() (Buffer-flavored bytes decode per
 * enc — utf8 default; strings/numbers/booleans/arrays/objects answer
 * JS-exactly; undefined/null throw the catchable TypeError). Borrows; +1. */
ScrStr *scr_dyn_to_string(const ScrDyn *d, const ScrStr *enc);
/** V8's side-effect-free string of a value, the text Node quotes in an
 * unhandled-rejection message and in Intl.ListFormat's element TypeError:
 * primitives as String() answers, an array as [object Array], an object with
 * its own toString as [object Object], any other object as #<Constructor>,
 * and the builtins V8 never exposes as a toString tag as #<Name>. +1. */
ScrStr *scr_dyn_side_effect_free_string(const ScrDyn *value);
/* The method-call spelling `d.toString(enc?)`: identical, except a
 * null-prototype dictionary throws "<what> is not a function" — its
 * prototype chain has no toString (Node's answer). */
ScrStr *scr_dyn_to_string_method(const ScrDyn *d, const ScrStr *enc, const ScrStr *what);
/* Function.prototype.toString over the program's own functions: the module
 * emits its functions' printed text keyed by closure entry point and
 * installs the lookup at startup (function-source-text.ts in the compiler,
 * scr_closure_source in dyn.ts). scr_dyn_fn_source_text answers the text for
 * a function box with a row, NULL for one without (a builtin, which prints
 * the native-code form). Neither throws; the text is static storage. */
typedef const char *(*ScrDynFnSourceLookup)(const void *closure);
void scr_dyn_fn_source_install(ScrDynFnSourceLookup lookup);
const char *scr_dyn_fn_source_text(const ScrDyn *fn);
ScrDyn *scr_dyn_object_prototype(void);
/* Function.prototype as a value: the anonymous function (length 0, empty
 * name) every function's prototype chain links to, and `Function.prototype`
 * reads answer. +1, one function per thread. */
ScrDyn *scr_dyn_function_prototype(void);
ScrDyn *scr_dyn_error_prototype(void);
/* The prototype object of the standard error class `kind` (SCR_ERR_*), or
 * Error.prototype for kinds without a modelled standard class. +1. */
ScrDyn *scr_dyn_error_prototype_for_kind(int kind);
bool scr_dyn_inherits_error_prototype(const ScrDyn *value);
ScrDyn *scr_dyn_error_capture_stack_trace_function(void);
ScrDyn *scr_dyn_function_apply(void);
ScrDyn *scr_dyn_reflect_apply(ScrDyn *target, ScrDyn *receiver, ScrDyn *arguments_list);
/* Reflect.construct(target, argumentsList, newTarget): Node's construction
 * with an explicit newTarget's prototype on the receiver. +1 or NULL with
 * the exception pending. */
ScrDyn *scr_dyn_reflect_construct(const ScrDyn *target, const ScrDyn *arguments,
                                  const ScrDyn *new_target, bool explicit_new_target);
ScrDyn *scr_dyn_apply_array_like(const ScrDyn *target, const ScrDyn *receiver, const ScrDyn *arguments, const char *what);
bool scr_dyn_same_value(const ScrDyn *left, const ScrDyn *right);
ScrDyn *scr_dyn_builtin_method(const ScrStr *prototype, const ScrStr *method);
/* A standard library prototype object as a value — `Date.prototype` read in
 * a JavaScript source (+1, one object per thread; the constructor's
 * `prototype` is the same object). Named by the constructor whose interface
 * it carries; dyn.stdlibPrototype's implementation. */
ScrDyn *scr_dyn_stdlib_prototype(const ScrStr *name);
/* `DataView.prototype` as a value (+1, one object per thread): the
 * getter/setter family, the buffer/byteLength/byteOffset accessors, the
 * constructor and [[@@toStringTag]] = "DataView", over the view's brand
 * check. `tag_key` is the Symbol.toStringTag key (borrowed), which the
 * frontend passes so this unit needs no symbol entry points.
 * dyn.dataViewPrototype's implementation (scr_data_view_proto.c). */
ScrDyn *scr_data_view_prototype(ScrDyn *tag_key);
ScrStr *scr_dyn_to_string_argument(const ScrDyn *d, const ScrDyn *argument, const ScrStr *what);
ScrDyn *scr_dyn_value_of(const ScrDyn *d, const ScrStr *what);
ScrStr *scr_dyn_error_string(const ScrDyn *d);
ScrStr *scr_num_to_string_radix(double value, const ScrDyn *radix);
/* JS String() over the dyn kind (units render "null"/"undefined" where
 * scr_dyn_to_string throws) — the web globals' WebIDL ToString. +1. */
ScrStr *scr_dyn_string_coerce(const ScrDyn *d);
/* JS ToString WITH the object protocol (user toString/valueOf members
 * called, their throws propagating) — the WHATWG USVString conversions.
 * Borrows; +1 or NULL with the exception pending. */
ScrStr *scr_dyn_string_coerce_js(const ScrDyn *d);
/* Buffer.from's Symbol.toPrimitive lookup for a Date, with the receiver held
 * across the getter. Node's from() reads the member once for its typeof and,
 * only when that answer is callable, reads it a second time to call it, so an
 * accessor runs twice and the second answer is the one called. *present
 * reports whether the value owns the member at all: a Date without one
 * inherits Date.prototype's conversion and keeps its class text, while any
 * own member — a non-callable value, undefined, null, or a getter answering
 * one of those — shadows it and leaves from()'s own argument validation in
 * charge. +1 callable second answer; NULL with *present false for an absent
 * member; NULL with *present true and no exception for a non-callable first
 * answer; or NULL with the exception pending (a getter threw, or the second
 * read was no longer callable and threw Node's "is not a function"). */
ScrDyn *scr_dyn_to_primitive_method(const ScrDyn *value, bool *present);
ScrStr *scr_regex_replace_callback(ScrStr *subject, ScrRegex *regex, ScrDyn *callback, bool all);
bool scr_dyn_number_coerce_js(const ScrDyn *d, double *out);
/* Direct-return ABI wrapper for compiler libCalls: JS ToNumber, or NaN
 * with the exception pending when an object hook throws/refuses. */
double scr_dyn_number_coerce(const ScrDyn *d);
double scr_dyn_number_constructor(const ScrDyn *d);
ScrBigInt *scr_dyn_bigint_constructor(const ScrDyn *d);
ScrBigInt *scr_dyn_bigint_coerce(const ScrDyn *d);
ScrDyn *scr_dyn_add(const ScrDyn *left, const ScrDyn *right); /* borrowed; +1 or NULL/pending */
/* The text `"s" + right` appends, for a string left operand: ToPrimitive
 * with the default hint, then ToString, as scr_dyn_add's string case runs
 * them but without copying the left operand. +1 or NULL with the exception
 * pending. */
ScrStr *scr_dyn_add_string_suffix(const ScrDyn *right);
ScrDyn *scr_dyn_arithmetic(const ScrDyn *left, const ScrDyn *right, const ScrStr *operation);
bool scr_dyn_compare(const ScrDyn *left, const ScrDyn *right, const ScrStr *operation);
ScrDyn *scr_dyn_bitwise(const ScrDyn *left, const ScrDyn *right, const ScrStr *operation);

/* `d instanceof TypeError` (and the other builtin error classes) on a
 * checked-dynamic value: the from_error cache resolves the dyn encoding
 * back to its runtime error and the class's stamped preorder interval
 * answers. A dyn value that never came from an error answers false. */
bool scr_dyn_err_instanceof(const ScrDyn *d, double kind);
/* The `instanceof` operator's answer against a built-in error class: the
 * brand test above, or an object whose [[Prototype]] chain reaches the
 * class's prototype (Object.create over an error prototype). */
bool scr_dyn_err_instanceof_ordinary(const ScrDyn *d, double kind);
/* Property read on a checked-dynamic object. Own fields take precedence;
 * runtime Error instances inherit their exact builtin constructor token.
 * The result is owned. */
ScrDyn *scr_dyn_obj_read(const ScrDyn *d, const char *key, size_t key_len);
/* The same read with an explicit receiver: an accessor found on `d` runs
 * with `receiver` as `this`. The keyed collection constructor reads the
 * class's adder off %<Class>.prototype% while the new collection is the
 * receiver, so a getter-installed member sees the collection. The result is
 * owned. */
ScrDyn *scr_dyn_obj_read_with_receiver(const ScrDyn *d, const char *key, size_t key_len,
                                       const ScrDyn *receiver);
/* A runtime reader's semantic read of an OPTION object: an own data property
 * answers directly (the fast path), an own accessor runs its getter with the
 * option object as receiver, an inherited member is found on the prototype
 * chain the same way, an exotic object answers through its own trap (a
 * Proxy's get), and a checked-dynamic typed reference is materialized first.
 * Missing members answer the undefined value. +1, or NULL with the exception
 * pending, so a throwing getter stays catchable where the runtime call is.
 * Runtime-internal: no compiler-emitted caller, so the compiler-facing ABI
 * is unchanged. */
ScrDyn *scr_dyn_option_read(const ScrDyn *options, const char *key, size_t key_len);
/* A compiler-emitted read site with a constant key keeps one of these in
 * zero-initialized thread-local storage: the entry position where the key
 * was last found as an own data property and a reference to the interned
 * key bytes stored there. Objects that share a key spelling share its bytes
 * (scr_dyn_key_copy), so one pointer compare at the remembered position
 * proves the property without hashing or comparing bytes. The held
 * reference keeps the bytes, and therefore the pointer's meaning, alive. */
typedef struct ScrDynReadIc {
  char *key;
  size_t key_len;
  size_t index;
  struct ScrDynReadIc *next; /* this thread's filled sites, for cleanup */
} ScrDynReadIc;
/* scr_dyn_obj_read for a SCR_DYN_OBJ receiver `d` (callers check the kind)
 * and the site's constant key; same result and ownership. */
ScrDyn *scr_dyn_obj_read_ic(const ScrDyn *d, const ScrStr *key, ScrDynReadIc *ic);
/* JS typeof comparison, including null's "object" result. */
bool scr_dyn_is_object(const ScrDyn *d);
void scr_dyn_throw(ScrDyn *d); /* moves; preserves boxed native Error classification */

/* structuredClone over the checked-dynamic tree: JSON-safe data + bytes deep-copy;
 * functions/handles throw the spec's catchable DataCloneError; cycles
 * throw the scriptc fence (the checked-dynamic tree cannot represent them). Option
 * validation (shared with scr_domex_clone) throws Node's exact
 * TypeErrors; any non-empty transfer list throws DataCloneError. The
 * _missing form is the zero-argument call: always throws Node's
 * ERR_MISSING_ARGS. Args borrowed (options NULL-tolerant); results +1. */
ScrDyn *scr_structured_clone(const ScrDyn *value, const ScrDyn *options);
ScrDyn *scr_structured_clone_missing(void);
ScrDyn *scr_structured_clone_transfer_fail(void); /* always throws DataCloneError */
/* The same, naming a Buffer pool slab's ArrayBuffer as Node does when it is
 * the transfer list's first member (borrowed). */
ScrDyn *scr_structured_clone_transfer_fail_with(const ScrDyn *first);
/* Validates a structuredClone options dyn value (throws on failure —
 * callers must check scr_exc_pending). Borrowed, NULL-tolerant. */
void scr_sc_validate_options(const ScrDyn *options);
/* markAsUncloneable(value) and the check structuredClone and postMessage
 * make (scr_json.c); both borrow the value. scr_uncloneable_count is the
 * number of marked values, so the clone paths test it inline and call
 * scr_uncloneable_marked only once something is marked. */
void scr_mark_uncloneable(ScrDyn *value);
bool scr_uncloneable_marked(const ScrDyn *value);
extern SCR_TL size_t scr_uncloneable_count;
/* An %Error as the boundary's dyn shape ({name, message[, code]}).
 * Borrows; +1. */
extern SCR_TL ScrDyn *(*scr_error_custom_prototype_hook)(const ScrStr *name);
ScrDyn *scr_dyn_from_error(const ScrError *e);
/* The Error a dynamic error box was built from (+1), or NULL. */
ScrError *scr_dyn_error_value(const ScrDyn *d);
void scr_error_register_dyn(const ScrVt *vt, ScrDyn *(*box)(void *));
ScrDyn *scr_error_dyn_fields(const ScrError *e);
/* The `stack` member an error view reads as a non-empty string, for
 * util.inspect's stack rendering (Node's getStackString). Borrows the view;
 * +1, or NULL when it is absent, empty or not a string. A throwing getter
 * leaves its exception pending. */
ScrStr *scr_error_dyn_stack_text(const ScrDyn *view);
/* Whether an error view's own `stack` is still the runtime's shared
 * accessor, which cannot resolve an error for a field-built view or a
 * materialized snapshot (util.inspect then falls back to the error's own
 * formatted stack). Borrows the view. */
bool scr_error_dyn_stack_shared(const ScrDyn *view);
void scr_error_dyn_place_name(ScrDyn *view, const char *after, size_t after_len);
/* An Error subclass view of an instance whose class keeps a property bag:
 * `name` and `message` take their committed positions, and data values
 * from the slots (scr_json.c). `name_placed`: the class's construction sets
 * `name`, and the view already has it in place. */
void scr_error_dyn_follow_bag(ScrDyn *view, const ScrDyn *bag, const ScrError *e, bool name_placed);
/* An accessor property of a fresh object: enumerable and configurable,
 * with the given getter and setter (either may be NULL). Moves both. */
void scr_dyn_obj_set_accessor(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *getter, ScrDyn *setter);
/* The getter or setter of an own accessor property, +1 (undefined when none). */
ScrDyn *scr_dyn_obj_accessor_fn(const ScrDyn *obj, const char *key, size_t key_len, bool setter);
/* A class instance's checked view answers the class's accessor-backed
 * members through their getters: every member `ops` lists that the view
 * does not already hold as an own property gets a non-enumerable accessor
 * entry whose getter runs the member's getter on `instance` (the view keeps
 * the instance alive, ±1 through `retain`/`release`). Own data fields are
 * set before this runs, so a field that shadows a getter keeps its value.
 * `view` borrowed; `instance` borrowed, NULL leaves the view unchanged. */
void scr_dyn_class_view_accessors(ScrDyn *view, const ScrDynTypedClassOps *ops, void *instance,
                                  void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
void scr_error_commit_dyn(ScrError *e, const ScrDyn *view);
/* The reverse extraction, riding the same identity cache: a dyn error
 * that came from a runtime ScrError answers THAT instance (+1;
 * out-and-back crossings compare reference-equal); alien %error objects
 * rebuild once and enter the cache. Borrows d. */
ScrError *scr_error_from_dyn(const ScrDyn *d); /* scr_async_dyn.c (gated) */
/* The cache's runtime-internal access pair (scr_json.c owns the storage;
 * the gated extraction reads/writes through these). */
ScrError *scr_errdyn_err_of(const ScrDyn *d); /* +1 or NULL */
void scr_error_capture_stack_trace(ScrDyn *target, const char *through, bool skip);
void scr_errdyn_put(ScrError *e, ScrDyn *d);  /* retains both sides */
/* Sets an own property on an error: its checked-dynamic node, which casts
 * and util.inspect read. Moves value. */
void scr_error_set_prop(ScrError *e, const char *key, size_t key_len, ScrDyn *value);
/* The next error view built on this thread takes this own property before
 * its class name. AssertionError's constructor assigns generatedMessage
 * before name, and the view's shape is still being laid out when the first
 * extra property is attached. Moves value; a pending seed is dropped when
 * replaced. */
void scr_error_seed_own_prop(const char *key, size_t key_len, ScrDyn *value);
/* The seed if no view consumed it (+1), else NULL. */
ScrDyn *scr_error_take_seed(void);
/* Exit-cleanup registrations the seed made on this thread: one, however
 * many assertions seed (the runtime tests pin it). */
size_t scr_error_seed_registration_count(void);
/* scr_throw_node_coded with an own `url` property (error.nodeThrow's
 * fourth argument). Borrows the strings; always throws. */
SCR_COLD void scr_throw_node_coded_url(double kind, const ScrStr *code, const ScrStr *msg,
                                       const ScrStr *url);
ScrDyn *scr_errdyn_view_of(const ScrError *e); /* borrowed or NULL */
/* ToBoolean over the dyn kind (JS-exact); borrowed, never throws. */
bool scr_dyn_truthy(const ScrDyn *d);
/* Math.max/Math.min(...src) over an untyped iterable; `what` names the
 * source in V8's null/undefined spread TypeError. NaN with it pending. */
double scr_dyn_math_fold(const ScrDyn *src, bool max, const ScrStr *what);
/* Math.max/Math.min/Math.hypot over a call's argument pack, whose spread
 * operands only the run time knows: every value converts through ToNumber
 * once, in pack order; mode 0 max, 1 min, 2 hypot. NaN with an exception
 * pending when a conversion throws. */
double scr_dyn_math_fold_many(const ScrDyn *pack, double mode);
int scr_dyn_has_instance_hook(const ScrDyn *value, const ScrDyn *callee);
/* Whether `callee` defines Symbol.hasInstance anywhere on its static chain,
 * without calling it (an island class crossing asks before it registers a
 * representative that would replace the hook). */
int scr_dyn_has_instance_property(const ScrDyn *callee);
/* JS String() over a dyn value (arrays join, [object Object], the error
 * encoding renders "name: message"); borrowed, result +1, never throws. */
ScrStr *scr_dyn_display(const ScrDyn *d);
/* JS === over two dyn values: scalars by value, units by kind, everything
 * reference-shaped by node identity. Borrowed; never throws. */
bool scr_dyn_strict_eq(const ScrDyn *a, const ScrDyn *b);
/* Prototype-method dispatch on a dyn receiver (`recv.m(...)` where `m` is
 * a name a dyn-representable prototype declares — push/slice/forEach/
 * apply/...): implemented (kind, name) pairs run JS-exact semantics; a
 * real-but-unimplemented method throws a "not supported yet" Error;
 * a name the kind's prototype lacks throws Node's "<what> is not a
 * function"; OBJ receivers call the own member. recv/args borrowed,
 * result owned (+1). MAY THROW (NULL with the exception pending). */
ScrDyn *scr_dyn_prepare_method(ScrDyn *recv, const char *method);
/* scr_dyn_prepare_method for a call site named Object.prototype.
 * isPrototypeOf: answers the inherited method when the receiver's chain
 * does not define the name (see scr_dyn_is_prototype_of). The compiler
 * emits it only at such a site. Borrowed recv, result owned (+1), MAY
 * THROW (NULL with the exception pending). */
ScrDyn *scr_dyn_prepare_method_inherited(ScrDyn *recv, const char *method);
ScrDyn *scr_dyn_invoke_prepared(ScrDyn *recv, ScrDyn *callee, const char *method, ScrDyn *const *args, size_t argc, const char *what);
/* scr_dyn_invoke_prepared for a call site whose method name is a constant:
 * *mid_slot, the site's -1-initialized slot, caches the name's method id
 * after the first call, so later calls skip the name lookup. */
ScrDyn *scr_dyn_invoke_prepared_id(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
/* scr_dyn_invoke_prepared_id for a call whose result is discarded: a plain
 * array's push appends without boxing its new length. */
void scr_dyn_invoke_discard_id(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
/* scr_dyn_invoke_prepared_id for Buffer.prototype method names
 * (scr_bytes_dyn.c), one entry per method family: a Buffer receiver runs
 * the method, any other takes the ordinary dispatch. */
ScrDyn *scr_dyn_invoke_buffer_num(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer_write(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer_fill(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer_to_string(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer_search(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke_buffer_wide(ScrDyn *recv, ScrDyn *callee, const char *method, int32_t *mid_slot, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what);
/* The invoke unit installs itself here when it links: units that may call a
 * dynamic method only for a value form (the wrapper prototype's generic
 * string methods called through their function value) reach it through this
 * pointer, so they do not make the whole invoke unit a link dependency of
 * every program that boxes a primitive. NULL means the program links no
 * untyped-call support, and the caller raises its own refusal. */
extern ScrDyn *(*scr_dyn_invoke_fn)(ScrDyn *recv, const char *method, ScrDyn *const *args,
                                    size_t argc, const char *what);
/* A %TypedArray%.prototype method called on a checked typed array (not a
 * DataView): its answer (+1, or NULL with the exception pending), with
 * *handled false for a name it does not implement. */
ScrDyn *scr_dyn_bytes_method(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, bool *handled);
/* A plain object's Symbol.iterator method (+1), read once; NULL when it
 * has none, or with the exception pending from its getter. */
ScrDyn *scr_dyn_iterator_method(const ScrDyn *value);
/* The values the iterator `method` gives for `source` (+1), or NULL with
 * the exception pending. */
ScrDyn *scr_dyn_iterate_with(const ScrDyn *source, ScrDyn *method);
/* Keyed read on a FUNC node: the own-property table first (defineProperties
 * writes land there), then "name" (the box's best-effort static name; ""
 * for anonymous) and "length" (the boxed arity). Returns +1, or NULL when
 * the key answers nothing (the caller's undefined). Never throws. */
ScrDyn *scr_dyn_fn_get(const ScrDyn *d, const char *key, size_t key_len);
/* A function value's own property table, created on first use. +1. */
ScrDyn *scr_dyn_function_properties(const ScrDyn *function);
/* The table a function value already has. +1, or NULL. */
ScrDyn *scr_dyn_function_properties_existing(const ScrDyn *function);
/* The [[Prototype]] a function's own property table carries once
 * Object.setPrototypeOf replaced it (+1, null included as the null value), or
 * NULL while the function still links to Function.prototype. */
ScrDyn *scr_dyn_function_prototype_override(const ScrDyn *function);
/* Object.defineProperties over dyn values: every descriptor of the map is
 * read and converted (scr_dyn_define_props_pending), then each is defined
 * through scr_dyn_define_property, which decides what a target accepts.
 * The map and a descriptor may be typed records held by reference.
 * Returns the target (+1, JS's return), or NULL with a pending catchable
 * TypeError (primitive target, bad map or descriptor: Node's messages). */
ScrDyn *scr_dyn_define_props(ScrDyn *target, ScrDyn *descs);
/* The same, where each descriptor may be any object (scr_dyn_descriptor_snapshot). */
ScrDyn *scr_dyn_define_props_shapes(ScrDyn *target, ScrDyn *descs);
/* Object.defineProperties' read-and-convert half, for the entry points that
 * define the properties themselves (the handle property table): an array of
 * [key, descriptor] pairs (+1), every descriptor read and converted before
 * any definition, or NULL with the exception pending. `read_any` admits
 * descriptor objects of any shape (scr_dyn_descriptor_snapshot); NULL keeps
 * the plain-object rule. */
ScrDyn *scr_dyn_define_props_pending(ScrDyn *descs, ScrDyn *(*read_any)(const ScrDyn *descriptor));
ScrDyn *scr_dyn_define_prototype_props(ScrDyn *target, ScrDyn *descs, ScrDyn *protected_keys);
/* Boxes a closure as a callable dyn value. Ownership of `clo` MOVES in
 * (callers retain first when they keep their own reference); `sig`/`name`
 * must be static literals (the box never frees them; name may be NULL). */
ScrDyn *scr_dyn_new_func(ScrClosure *clo, ScrDynThunk thunk, uint32_t arity, const char *sig, const char *name);
/* Gives a function box made with thunk its typed message entry (an
 * EventEmitter listener registered from it keeps the entry). */
void scr_dyn_func_set_message(ScrDyn *fn, ScrDynThunk thunk, ScrDynMessageListener listener);
/* Gives a function box made with thunk its jsval entry. Emitted call sites
 * of the dynamic tier load v.fn.js directly (at byte 72 on 64-bit targets). */
void scr_dyn_func_set_js(ScrDyn *fn, ScrDynThunk thunk, ScrDynJsEntry entry);
/* Sets a freshly boxed function's `length` (a builtin function value whose
 * length is not its adapter's parameter count). */
void scr_dyn_function_set_length(ScrDyn *fn, uint32_t length);
ScrDyn *scr_dyn_new_class(ScrClassObj *cls, const char *type_key);
/* EventEmitter and the stream constructors as untyped constructor values,
 * and instanceof over untyped constructor functions
 * (scr_dyn_builtin_class.c, linked with the dynBuiltinClass feature). */
ScrDyn *scr_dyn_builtin_class(double kind);
bool scr_dyn_builtin_instanceof(ScrDyn *value, double kind);
bool scr_dyn_function_instanceof(ScrDyn *value, ScrDyn *callee);
/* The stream half of those constructors (scr_dyn_builtin_stream.c, linked
 * with the dynBuiltinStream feature), registered with
 * scr_dyn_builtin_class_streams before the first stream class value is
 * read: construct runs `Readable.call(this, opts)` and the other stream
 * kinds (+1 or NULL with an exception pending), prototype installs a stream
 * kind's methods, and event answers EventEmitter.prototype's methods for a
 * receiver with stream state (true when it handled the call; *result +1 or
 * NULL with an exception pending). */
enum {
  SCR_EE_M_ON, SCR_EE_M_PREPEND, SCR_EE_M_ONCE, SCR_EE_M_PREPEND_ONCE, SCR_EE_M_OFF,
  SCR_EE_M_REMOVE_ALL, SCR_EE_M_EMIT, SCR_EE_M_LISTENERS, SCR_EE_M_RAW_LISTENERS,
  SCR_EE_M_LISTENER_COUNT, SCR_EE_M_EVENT_NAMES, SCR_EE_M_SET_MAX, SCR_EE_M_GET_MAX,
};
typedef struct ScrDynStreamOps {
  ScrDyn *(*construct)(int kind, ScrDyn *self, ScrDyn *const *args, size_t argc);
  void (*prototype)(int kind, ScrDyn *prototype);
  bool (*event)(int method, ScrDyn *self, ScrDyn *const *args, size_t argc, ScrDyn **result);
} ScrDynStreamOps;
void scr_dyn_builtin_class_streams(const ScrDynStreamOps *ops);
/* A stream class value with its stream half (scr_dyn_builtin_stream.c),
 * +1; the stream a JavaScript value stands for (a constructor-function
 * stream or a boxed runtime stream), +1 or NULL; and the constructor-
 * function object of a runtime stream, +1 or NULL. */
ScrDyn *scr_dyn_builtin_stream_class(double kind);
struct ScrStream *scr_dyn_builtin_stream_of(const ScrDyn *value);
ScrDyn *scr_dyn_builtin_stream_object(struct ScrStream *s);
/* The untyped view of a runtime stream in programs that link that unit
 * (+1), a checked cast to a runtime stream class kind (+1 or NULL), and
 * the stream.unboxDyn libCall in those programs (scr_stream_unbox_dyn's
 * contract, also taking constructor-function streams). */
ScrDyn *scr_dyn_builtin_stream_view(struct ScrStream *s);
struct ScrStream *scr_dyn_builtin_stream_check(const ScrDyn *value, double kind);
struct ScrStream *scr_dyn_builtin_stream_unbox(const ScrDyn *value, const ScrStr *message);
/* stream.unboxDynStage in those programs (scr_stream_unbox_dyn_stage's
 * contract, also taking constructor-function streams). */
struct ScrStream *scr_dyn_builtin_stream_unbox_stage(const ScrDyn *value, const ScrStr *message);
/* stream/consumers' source (the sc.source libCall) in those programs:
 * scr_stream_consumer_source's contract, also taking constructor-function
 * streams. */
struct ScrStream *scr_dyn_builtin_stream_consumer_source(const ScrDyn *value, const ScrStr *message);
/* stream.dynNative in those programs: scr_stream_dyn_native's contract,
 * also taking constructor-function streams that keep the runtime's write
 * and end (+1 or NULL). */
struct ScrStream *scr_dyn_builtin_stream_dyn_native(const ScrDyn *value, double side);
/* stream.isDyn in those programs: scr_stream_util_is_dyn's contract, also
 * taking constructor-function streams (+1 or NULL with the error). */
ScrDyn *scr_dyn_builtin_stream_util_is(const ScrDyn *value, double which);
bool scr_dyn_class_is_key(const ScrDyn *value, const ScrStr *type_key);
/* The class-value table slot `value`'s key selects over `bits` slot bits
 * (ir/class-key-index.ts classValueSlot), or -1. */
int scr_dyn_class_value_slot(const ScrDyn *value, int bits);
bool scr_dyn_class_is(const ScrDyn *value, const char *type_key);
/* Calls a dyn value: a non-function kind throws the catchable TypeError
 * "<what> is not a function" (Node's wording — `what` is the call site's
 * callee spelling) and returns NULL; a function kind delegates to the
 * boxed thunk (per-arg checks live there). `args` entries are BORROWED;
 * the result is owned (+1), or NULL with the exception pending. */
ScrDyn *scr_dyn_call(const ScrDyn *d, ScrDyn *const *args, size_t argc, const char *what);
/* scr_dyn_call over a dyn ARRAY's elements (the spread-application form —
 * `f(...args)` after the emitted argument array is built): argv IS the
 * array's items. Borrows both; result owned (+1), or NULL pending. */
ScrDyn *scr_dyn_apply(const ScrDyn *d, const ScrDyn *args, const char *what);
/* The timerified wrapper's construct form (scr_perf.c installs it): answers
 * true when `callee` is such a wrapper and stores the construction in
 * *result. NULL until a wrapper exists, so a program without timerify never
 * reaches the perf unit. */
extern SCR_TL bool (*scr_dyn_timerified_construct_fn)(const ScrDyn *callee,
                                                      const ScrDyn *args, ScrDyn **result);
/* Function.bind borrows its target and arguments, returns a fresh callable. */
ScrDyn *scr_dyn_bind(ScrDyn *target, ScrDyn *const *args, size_t argc);

/* Path spine for dynCheck error messages — a compile-time-shaped linked
 * list the emitted builders stack-allocate per recursion level: `key`
 * non-NULL for an object member segment, else `index` is an array index.
 * Rendered root-first as "$", "$.items[2].price", ... */
typedef struct ScrDynPath {
  const struct ScrDynPath *parent;
  const char *key;
  size_t index;
} ScrDynPath;
ScrSearchParams *scr_dyn_native_search_params_check(const ScrDyn *value, const ScrDynPath *path);
ScrSearchParams *scr_sp_new_checked(const ScrDyn *value);
ScrMap *scr_dyn_native_set_check(const ScrDyn *value, const ScrDynPath *path);
ScrMap *scr_dyn_native_map_check(const ScrDyn *value, const ScrDynPath *path);
bool scr_dyn_native_collection_is(const ScrDyn *value, int map, const char *type);
ScrMap *scr_dyn_native_collection_check(const ScrDyn *value, int map, const char *type, const ScrDynPath *path);
ScrStr *scr_url_checked_to_path(const ScrDyn *value);
ScrStr *scr_url_checked_to_path_options(const ScrDyn *value, const ScrDyn *options);
ScrBytes *scr_url_checked_to_path_buffer(const ScrDyn *value, const ScrDyn *options);
ScrUrl *scr_url_checked_from_path(const ScrDyn *value, const ScrDyn *options);
ScrUrl *scr_dyn_native_url_check(const ScrDyn *value, const ScrDynPath *path);
ScrRegex *scr_dyn_native_regex_check(const ScrDyn *value, const ScrDynPath *path);
ScrClassObj *scr_dyn_class_check(const ScrDyn *value, const char *type_key, const ScrDynPath *path);

/* The dynCheck failure path: builds "TypeError: expected <want> at <path>,
 * got <kind>" (got == NULL renders as "undefined" — a missing object
 * member) and THROWS it through the exception cell (catchable; uncaught it
 * prints as "Uncaught TypeError: ..." and exits 1). This is
 * scriptc-specific behavior — JS `as` never checks (SEMANTICS.md). */
void scr_dyn_check_fail(const ScrDynPath *path, const char *want, const ScrDyn *got);
/* The Date object a checked-dynamic Date handle holds, +1, or NULL with
 * the check failure pending. */
ScrDate *scr_dyn_native_date_check(const ScrDyn *value, const ScrDynPath *path);
/* Names the analysis-proven fact the next checked conversion checks
 * (shape inference's overlay), or NULL: its failure then reports a compiler
 * analysis bug ("<package> <file>:<line>"). */
void scr_dyn_inferred_site(const char *site);

/* Matchers and builders of recursive shapes (records and arrays whose type
 * reaches itself) track the dyn values they visit, so cyclic values match
 * and convert without unbounded recursion. Every matcher and builder of a
 * type holding a recursive shape runs its generated body through
 * scr_dyn_match_visit or scr_dyn_build_visit; the outermost call forms one
 * visit session. Only values with more than one reference are tracked: a
 * value reached twice has at least two. A member read through
 * scr_dyn_obj_read_held marks the reference it returns until
 * scr_dyn_release_held, and that reference is not counted.
 *   scr_dyn_match_visit: true without running `body` when `matcher`
 *     (non-NULL) is already checking `d` further up the stack (the outer
 *     check decides); otherwise body(d).
 *   scr_dyn_build_visit: the value `builder` (non-NULL) already built for
 *     `d` in the session, retained, so a cycle in the input is a cycle in
 *     the output and shared values stay shared; otherwise body(d, path).
 *     The body calls scr_dyn_build_add with the value it allocated for d
 *     before building its members. When the body fails (an exception is
 *     pending), the values it recorded are dropped.
 *   scr_dyn_build_note records a value for (d, builder) whatever d's
 *     reference count (a capsule's cached record, which keeps its identity
 *     when refreshed); scr_dyn_build_rekey replaces a recorded value.
 *   scr_dyn_visit_view: scr_dyn_typed_ref_materialize for a capsule, except
 *     that a capsule materialized earlier in the session answers the same
 *     view without refreshing it (+1). */
ScrDyn *scr_dyn_obj_read_held(const ScrDyn *d, const char *key, size_t key_len);
void scr_dyn_release_held(ScrDyn *d);
bool scr_dyn_match_visit(const ScrDyn *d, const void *matcher, bool (*body)(const ScrDyn *));
void *scr_dyn_build_visit(const ScrDyn *d, const ScrDynPath *path, const void *builder,
                          void *(*body)(const ScrDyn *, const ScrDynPath *),
                          void *(*retain)(void *));
void scr_dyn_build_add(const ScrDyn *d, const void *builder, void *value);
void scr_dyn_build_note(const ScrDyn *d, const void *builder, void *value);
void scr_dyn_build_rekey(const ScrDyn *d, const void *builder, void *value);
ScrDyn *scr_dyn_visit_view(const ScrDyn *capsule);

/* A union's builder converts the arm whose literal discriminator and
 * complete structure matched; every value inside that arm then matched its
 * own type too. Between scr_dyn_trust_enter and scr_dyn_trust_exit (which
 * restores the value enter returned), scr_dyn_trusted_build answers true,
 * and the builder of a nested union whose arms' literals are disjoint picks
 * a plain object's arm by its literal alone instead of matching the arm's
 * structure again (dyn.ts unionArmMatch). Code a getter or proxy trap runs
 * sees false, and so does the rest of the conversion once such code has
 * run: it can return a value the match never saw. */
bool scr_dyn_trust_enter(void);
void scr_dyn_trust_exit(bool previous);
bool scr_dyn_trusted_build(void);

/* ── native handles in the checked-dynamic tree (SCR_DYN_HANDLE) ────────────────────────
 * Per-tag dispatch ops, registered by the handle's owning unit
 * (scr_http_dyn_install / scr_net_dyn_install — emitted main() calls
 * them exactly when the unit is linked, the scr_net_install story), so
 * this always-linked core never references gated units. */
/* A method a handle class answers through invoke, read as a value
 * (`typeof req.json`, `raw[key]()`): the read answers one function per
 * (tag, method) that calls invoke on its `this`. length is the method's
 * Function.prototype.length; rejects marks a method whose call on another
 * receiver answers a rejected promise instead of throwing (the async
 * WebIDL operations: Body's json(), ReadableStream's cancel()).
 * same_as names another entry of the same table whose function this entry
 * is: Node aliases a prototype method by assignment (`MIMEType.prototype
 * .toJSON = MIMEType.prototype.toString`), so both reads answer one
 * function and `mime.toJSON === mime.toString` holds. NULL = own
 * function. */
typedef struct ScrDynHandleMethod {
  const char *name;
  uint32_t length;
  bool rejects;
  const char *invalid_this; /* NULL = the class's (ScrDynHandleOps) */
  const char *same_as;      /* NULL = this entry's own function */
  const char *owner;
} ScrDynHandleMethod;

/* A member name with the length it has, so a lookup compares by length and
 * memcmp without a strlen walk. The runtime asks these tables on every
 * property write of a handle; SCR_DYN_HANDLE_NAME folds the length of a
 * string literal at compile time. */
typedef struct ScrDynHandleName {
  const char *name;
  size_t len;
} ScrDynHandleName;
#define SCR_DYN_HANDLE_NAME(s) { s, sizeof s - 1 }

/* How a class reports a member called on a receiver that is not one of its
 * instances. A WebIDL class brand-checks the receiver and raises a TypeError
 * carrying Node's ERR_INVALID_THIS code; a class whose methods are Node
 * wrappers reading a private slot raises a plain TypeError instead. */
typedef enum ScrDynInvalidThis {
  SCR_DYN_INVALID_THIS_CODED = 0,
  SCR_DYN_INVALID_THIS_PLAIN = 1,
} ScrDynInvalidThis;

typedef struct ScrDynHandleOps {
  const char *cls; /* Node's constructor name — error texts and dynCheck's "got ..." */
  void *(*retain)(void *h);
  void (*release)(void *h);
  /* Member CALL on a dyn handle (`res.end(...)`): dispatch (tag, method)
   * onto the static lowering's entry point with per-arg checks per the
   * static signature. `self` is the receiving box (`return this` methods
   * answer it +1). Result owned (+1) or NULL with the exception pending.
   * Real-but-unimplemented members throw the "not supported yet"
   * Error; names the class's surface never had throw Node's
   * "<what> is not a function". */
  ScrDyn *(*invoke)(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, const char *what);
  /* Property READ with a static equivalent (req.url, res.statusCode):
   * +1 boxed value; NULL = no such modeled property (the caller answers
   * the undefined singleton — the checked-dynamic tree's own-property stance); may throw
   * the "not supported yet" Error for real-but-unmodeled names (NULL +
   * pending). */
  ScrDyn *(*get)(void *h, const char *key, size_t key_len);
  /* Property WRITE with a static equivalent (res.statusCode = 200):
   * true = handled (value borrowed); false = not a modeled property (the
   * caller throws the "not supported yet" Error — Node would take an
   * expando, but a per-box expando would break handle identity). May throw its
   * own catchable error (returns true with the exception pending). */
  bool (*set)(void *h, const char *key, size_t key_len, const ScrDyn *value);
  /* Cross-unit pipe DESTINATION hook (`socket.pipe(res)` — the source's
   * unit cannot name the destination's entry points without breaking
   * link gating): the destination accepts a source handle box, or
   * answers false for a pairing it does not model (the caller throws the
   * "not supported yet" Error). NULL when the tag accepts no pipes. */
  bool (*pipe_from)(void *dst, const ScrDyn *src);
  /* Immutable native iterables may drain into a fresh array. Mutable or
   * effectful iterators need a separate step/close protocol. NULL = not iterable. */
  ScrDyn *(*iter_pack)(void *h);
  /* A live native iterator step; index advances only when a value is emitted. */
  ScrDyn *(*iter_step)(void *h, double *index, unsigned selection);
  /* util.inspect renders `<cls> <view>` for the dyn object this answers
   * (+1); NULL = the class has no inspection, and util.inspect throws the
   * "not supported yet" Error. */
  ScrDyn *(*inspect_view)(void *h);
  /* util.inspect's text for the instance within the depth limit (+1),
   * for a class whose inspector ignores util.inspect's options
   * (TextDecoder's); past the limit util.inspect prints `[cls]`. Takes
   * precedence over inspect_view. */
  ScrStr *(*inspect_text)(void *h);
  /* util.inspect prints the view alone, without the class name (the
   * inspector's view object names no constructor: TextEncoder's). */
  bool inspect_view_bare;
  /* The view is what the class's custom inspector prints. With
   * customInspect: false Node prints the instance's internal slots, which
   * the runtime does not model: util.inspect throws the "not supported yet"
   * Error there, and prints `[cls]` past the depth limit as Node does. */
  bool inspect_custom_only;
  /* structuredClone of the handle (+1 new box); NULL = DataCloneError. */
  ScrDyn *(*clone)(void *h);
  /* JSON.stringify writes `{}` (the class keeps its state in internal
   * slots behind prototype getters) instead of the unsupported fence. */
  bool json_empty_object;
  /* Past the depth limit util.inspect prints `[cls]` (the class's
   * inspector returns `this`) instead of the bare class name. */
  bool inspect_bracketed_past_depth;
  /* The class's inspector formats its view with a new util.inspect call
   * (URL's does): the view renders from the top level with the caller's
   * depth, and its lines take the caller's indentation. Past the depth
   * limit the inspector returns the instance, which has no own
   * properties, so util.inspect prints `cls {}`. */
  bool inspect_view_nested;
  /* The @@toStringTag when it differs from cls: String() answers
   * "[object <tag>]" and util.inspect prints `<cls> [<tag>] <view>`, or
   * `<tag> <view>` when the tag ends with "." and cls, as Node does. */
  const char *to_string_tag;
  /* The view has no properties, so util.inspect prints it in full at any
   * depth, as Node prints `{}`. */
  bool inspect_view_empty;
  /* A symbol-keyed READ (`stack[Symbol.dispose]`, the `using` method
   * lookup): +1 value, or NULL when the class has no member for `key`
   * (the read answers undefined). NULL hook = no symbol-keyed members. */
  ScrDyn *(*symbol_get)(void *h, const ScrDyn *key);
  /* Cross-thread structured clone (postMessage, workerData); NULL =
   * DataCloneError. See ScrDynHandleTransfer. */
  const struct ScrDynHandleTransfer *transfer;
  /* A handle that is also a Node Transform (Cipheriv, Decipheriv): the
   * stream unit builds the handle's Transform from these operations on its
   * first stream use. NULL = the class is not a stream. */
  const struct ScrDynHandleTransform *transform;
  /* A handle that is also a Node Writable (Sign, Verify): the stream unit
   * builds the handle's Writable from these operations on its first stream
   * use. NULL = the class is not a stream. */
  const struct ScrDynHandleWritable *writable;
  /* The class's methods as values, terminated by a NULL name; NULL = a
   * property read answers no methods (member calls still reach invoke).
   * See ScrDynHandleMethod. */
  const ScrDynHandleMethod *methods;
  /* The class's prototype accessors, terminated by a NULL name. A write of
   * one adds no own property: strict code throws V8's getter-only TypeError
   * (a definition still shadows it), and it is the set the fetch classes
   * answer from their interfaces. NULL = the class declares no accessors. */
  const ScrDynHandleName *attributes;
  /* Reflect.get on a class accessor with an explicit receiver that is not
   * an instance of the class raises this TypeError (`key` is the accessor's
   * name). NULL = V8's text: "Illegal invocation", or "Cannot convert
   * undefined or null to object" for a nullish receiver. */
  void (*accessor_brand_error)(const char *key, size_t key_len, const ScrDyn *receiver);
  /* The accessors that answer a rejected promise, not a throw, when a
   * Reflect.get receiver is not an instance of the class (a WebIDL `rejects`
   * attribute such as a reader's closed). NULL = none. */
  const ScrDynHandleName *rejecting_names;
  /* The class name V8's property TypeErrors print when it differs from
   * cls: undici's constructors are `_Request` and `_Response`, which V8
   * shows as `#<_Request>`. NULL = cls. */
  const char *error_cls;
  /* The TypeError a method value called on another receiver raises; NULL =
   * WebIDL's "Illegal invocation". invalid_this_kind decides its code. */
  const char *invalid_this;
  /* A promise rejected with the pending exception (+1), for the rejects
   * methods; the owning unit supplies it, since promises are a gated unit. */
  ScrDyn *(*rejected)(void);
  /* stream.isDestroyed / isErrored / isDisturbed / isReadable /
   * isWritable over a handle of this class (Node's duck-typed predicates):
   * `which` is scr_stream.c's order — 0 destroyed, 1 errored, 2 disturbed,
   * 3 readable, 4 writable. Answers +1, or NULL when the class is not a
   * stream whose state the predicates report (the caller keeps its own
   * answer). The web stream classes answer Node's symbol getters here;
   * only they set it. */
  ScrDyn *(*stream_predicate)(void *h, ScrDynHandleTag tag, double which);
  /* The class's own string keys as a fresh array (+1), in enumeration
   * order, or NULL when the class has none. Object.getOwnPropertyNames,
   * for-in, Object.hasOwn and Object.keys read it; it answers without
   * touching native state, so it also works when that state is gone (a
   * closed database). NULL hook = the class has no own properties. */
  ScrDyn *(*own_names)(void *h);
  /* The class's own enumerable properties as a fresh ordinary object (+1;
   * a snapshot built on the call), or NULL when the class has none. The
   * keys, values, descriptors and serialization of such a handle read it,
   * so they follow the object's own attributes. NULL hook = none. */
  ScrDyn *(*own_view)(void *h);
  /* The descriptor of the class's own property `key` (+1), using the same
   * attributes the view would have: the undefined value when `key` names
   * no own property, or NULL with an exception pending (a closed
   * database's native limits). NULL hook = descriptors read own_view. */
  ScrDyn *(*own_descriptor)(void *h, const char *key, size_t key_len);
  /* `delete handle[key]`: true when the property was removed or never
   * existed, false for a non-configurable own property (the caller throws
   * in strict code). NULL hook = the delete is refused. */
  bool (*delete_key)(void *h, const char *key, size_t key_len);
  /* The owning unit takes the own-property table (+1) of a handle whose
   * properties its native object holds and traces, so the cycle collector
   * sees the table's references like any other edge of the object (the
   * fetch classes). NULL = scr_dyn_handle_props.c's slot table owns the
   * table. See ScrDynHandlePropsHooks.table. */
  void (*adopt_props)(void *h, ScrDyn *props);
  /* The class's own symbol-keyed properties as a fresh ordinary object
   * (+1) whose own properties are symbol-keyed data properties with the
   * class's attributes (DatabaseSync's Symbol(sqlite-type) brand), or NULL
   * when the class has none. Object.getOwnPropertySymbols,
   * getOwnPropertyDescriptors, hasOwn and `in` read it; NULL hook = none. */
  ScrDyn *(*own_symbols)(void *h);
  /* The class's own enumerable string keys as a fresh array (+1), in
   * enumeration order, answered without reading native state (so a closed
   * database's Object.keys and for-in keep working). NULL hook = the
   * own_names list, all of whose properties are enumerable. */
  ScrDyn *(*own_enumerable_names)(void *h);
  /* A JSON value for the class (+1) whose serialization is a primitive or
   * a value of another kind — the X509Certificate's PEM string, which its
   * toJSON() gives: JSON.stringify writes this value in place of the
   * handle. NULL hook = the own-property walk above answers. */
  ScrDyn *(*json_value)(void *h);
  /* Object.defineProperty and Reflect.defineProperty on the class's own
   * properties, `descriptor` read as any descriptor object: the class
   * applies the definition (an added property, or a class accessor's
   * identity rule) or raises Node's TypeError. True when handled (defined
   * or threw); false to leave the definition to the ordinary path.
   * `rejected` marks a TypeError that reports a REJECTED definition (one
   * Reflect.defineProperty answers false for); NULL when the caller reports
   * every failure by throwing. */
  bool (*define_own)(void *h, const char *key, size_t key_len, ScrDyn *descriptor, bool *rejected);
  /* The properties a program set on the handle as a checked object
   * (Node's expando), borrowed; NULL when it has none. The WebIDL stream
   * classes keep their expando here; own-property reflection reads its
   * names after the class's declared ones. NULL hook = the unit keeps no
   * such object; `tag` is the handle's installed class tag, so a unit whose
   * states have several shapes can tell which ones keep an expando. */
  ScrDyn *(*own_props)(void *h, ScrDynHandleTag tag);
  /* How a call on another receiver fails: a coded TypeError by default, and
   * SCR_DYN_INVALID_THIS_PLAIN for a class whose methods are Node wrappers
   * reading a private slot (the crypto ciphers and key agreements). */
  ScrDynInvalidThis invalid_this_kind;
  /* Prototype object for `instanceof` on a handle class whose constructor
   * lives outside scr_dyn_handle_class.c (+1, or NULL). */
  ScrDyn *(*prototype)(void);
} ScrDynHandleOps;

/* The own-property tables of runtime handles (scr_dyn_handle_props.c),
 * consulted by scr_json.c's JavaScript object model build (SCR_JS_OBJECT_MODEL).
 * Each answers true when it handled the operation (its result in the out
 * parameter; NULL results mean an exception is pending) and false to leave
 * the handle to the ordinary path. NULL until the program's first
 * handle.propsInstall. */
typedef struct ScrDynHandlePropsHooks {
  /* The handle's table (borrowed), or NULL when it has none. A table the
   * owning unit adopted (ScrDynHandleOps.adopt_props) is owned and traced
   * by that native object; the slot only maps the handle to it. */
  ScrDyn *(*table)(const ScrDyn *handle);
  /* scr_dyn_handle_install: the ops to install for `tag` in place of
   * `ops` (the wrapped ops when the tag has tables). */
  const ScrDynHandleOps *(*install)(ScrDynHandleTag tag, const ScrDynHandleOps *ops);
  /* The class's own member read for a handle of `tag`, skipping the
   * handle's own-property table: Reflect.get invokes an inherited getter on
   * an explicit receiver, and the receiver's own properties do not take
   * part. NULL result without a pending exception = the class has no such
   * member. */
  ScrDyn *(*class_get)(const ScrDyn *handle, const char *key, size_t key_len);
  /* The table a write of `key` lands in (borrowed, made on first use), or
   * NULL when the write is not a table write (a modeled property, or a
   * member key the slice refuses). */
  ScrDyn *(*write_table)(ScrDyn *handle, const ScrStr *key);
  bool (*in)(const ScrDyn *handle, const ScrStr *key, bool *out);
  bool (*has_own)(const ScrDyn *handle, const ScrStr *key, bool enumerable_only, bool *out);
  bool (*delete_key)(ScrDyn *handle, const ScrStr *key, bool strict);
  bool (*own_descriptor)(ScrDyn *handle, ScrDyn *key, ScrDyn **out);
  /* The same definition for a handle's table. `rejected` carries the
   * Reflect.defineProperty result into the table's definition (see
   * ScrDynHandleOps.define_own); NULL when the caller reports every failure
   * by throwing. */
  bool (*define)(ScrDyn *handle, ScrDyn *key, ScrDyn *descriptor, ScrDyn **out, bool *rejected);
  bool (*own_names)(const ScrDyn *handle, ScrDyn **out);
  /* The ScrObjWalk modes private to scr_json.c: keys 0, values 1, entries 2. */
  bool (*objwalk)(const ScrDyn *handle, int mode, ScrDyn **out);
  bool (*for_in_keys)(const ScrDyn *handle, ScrDyn **out);
  /* A handle of a tag whose table does not retain it is being freed: drop
   * the slot now. The owning unit calls it from the release that frees the
   * object (a fetch Request, Response or Headers list), so the slot never
   * names a freed object. A table the unit adopted is released by the
   * unit itself (the slot does not own it). */
  void (*released)(const void *handle);
  /* op: 0 preventExtensions, 1 seal, 2 freeze (out_value = the handle +1);
   * 3 isExtensible, 4 isSealed, 5 isFrozen (out_bool). */
  bool (*integrity)(ScrDyn *handle, int op, ScrDyn **out_value, bool *out_bool);
} ScrDynHandlePropsHooks;
extern SCR_TL const ScrDynHandlePropsHooks *scr_dyn_handle_props_hooks;
/* The released hook, a plain call for a unit to reach through a weak
 * reference: the table's thread-local pointer above resolves to an address
 * rather than NULL when the unit is linked without the table. */
void scr_dyn_handle_props_released(const void *handle);

/* ToPrimitive hints (scr_ni_to_primitive, Node island objects). */
enum { SCR_DYN_HINT_DEFAULT = 0, SCR_DYN_HINT_NUMBER = 1, SCR_DYN_HINT_STRING = 2 };

/* A WebIDL interface over a handle tag: its constructor value, whose
 * prototype holds the tag's methods (ScrDynHandleOps.methods, the same
 * function values a member read answers) and the getters below, each
 * enumerable and configurable and brand-checked against the tag. Handles of
 * the tag answer the prototype from Object.getPrototypeOf, find its other
 * members through it, and pass `instanceof` against the constructor. */
typedef struct ScrDynHandleAccessor {
  const char *name;
  /* The getter on another receiver answers a rejected promise instead of
   * throwing (a promise-valued attribute such as a reader's `closed`). */
  bool rejects;
} ScrDynHandleAccessor;

typedef struct ScrDynHandleStatic {
  const char *name;
  uint32_t length;
  ScrDynThunk thunk;
} ScrDynHandleStatic;

typedef struct ScrDynHandleClass {
  const char *name;
  uint32_t length;
  /* `new X(...args)`: the new handle (+1), or NULL with the exception
   * pending. NULL = the interface has no constructor ("Illegal
   * constructor"). Arguments are borrowed. */
  ScrDyn *(*construct)(ScrDyn *const *args, size_t argc);
  /* Getters, read through ScrDynHandleOps.get; NULL name terminates. */
  const ScrDynHandleAccessor *accessors;
  /* Static methods of the constructor; NULL name terminates. */
  const ScrDynHandleStatic *statics;
  /* The prototype's methods and getters in definition order (the order
   * Object.keys reports); NULL = the methods, then the getters. */
  const char *const *order;
  /* A call of one of the class's method values
   * (`WritableStream.prototype.close.call(stream)`): the class's method,
   * which an own property of the same name on the handle does not
   * replace. NULL = ScrDynHandleOps.invoke. */
  ScrDyn *(*method_invoke)(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                           const char *what);
  /* Whether Node's instances of this class own no properties (the WebIDL
   * stream classes): getOwnPropertyNames answers an empty list and for-in
   * visits the class prototype's members alone. False leaves the class's
   * own-property reflection unmodelled, which keeps the named refusal: a
   * class whose instances do own properties (node:dns Resolver's
   * enumerable `_handle`) must model them here before reflection answers. */
  bool no_own_properties;
} ScrDynHandleClass;

/* Installs a tag's ops with the class its handles belong to; both outlive
 * the program. */
void scr_dyn_handle_class_install(ScrDynHandleTag tag, const ScrDynHandleOps *ops, const ScrDynHandleClass *klass);
/* Raises the TypeError a call of a class member on another receiver throws:
 * `message` with Node's ERR_INVALID_THIS code, or without a code when the
 * ops ask for a plain TypeError. */
void scr_dyn_handle_throw_invalid_this(const ScrDynHandleOps *ops, const char *message);
/* The tag's constructor value (+1), created on first use; the tag must be
 * installed with a class. */
ScrDyn *scr_dyn_handle_class_value(ScrDynHandleTag tag);
/* The method `name` of the tag's class as the function value a member
 * read answers (+1), or NULL when the class has no such method. */
ScrDyn *scr_dyn_handle_class_method(ScrDynHandleTag tag, const char *name);
/* The method `name` of a handle class that this unit defines itself, as the
 * function value a member read answers (+1): it runs the method on a
 * receiver of the tag and otherwise throws Node's
 * "Method <owner>.<name> called on incompatible receiver <value>". One
 * function per (tag, method), so every instance answers the same value. */
ScrDyn *scr_dyn_handle_class_brand_method(
  ScrDynHandleTag tag, const char *owner, const char *name, size_t name_len, double length);
/* The tag's prototype (+1), created on first use. */
ScrDyn *scr_dyn_handle_class_prototype(ScrDynHandleTag tag);
/* Handles of `tag` (another unit's native representation of the same
 * interface) are instances of the class of `klass_tag`. */
void scr_dyn_handle_class_alias(ScrDynHandleTag tag, ScrDynHandleTag klass_tag);
/* Node builds two classes from one prototype (Cipheriv and Decipheriv from
 * CipherBase.prototype, DiffieHellmanGroup from DiffieHellman's): the
 * methods `owner` declares are the same function values on `tag`'s handles,
 * and a call of one on either class's handle runs on that handle. Install
 * `owner`'s ops before a `tag` handle reads a method: the read answers them. */
void scr_dyn_handle_share_methods(ScrDynHandleTag tag, ScrDynHandleTag owner);
/* Whether `tag`'s handles answer the methods of `owner`'s class. */
bool scr_dyn_handle_shares_methods(ScrDynHandleTag tag, ScrDynHandleTag owner);
/* The instance of the class a handle of an alias tag stands for, which
 * the class's methods and getters run on (+1, or NULL with the exception
 * pending). Without one, they throw their ERR_INVALID_THIS TypeError on
 * the alias's handles. */
void scr_dyn_handle_class_alias_view(ScrDynHandleTag tag, ScrDyn *(*view)(ScrDyn *handle));
/* The receiver a method or getter of the class of `klass_tag` runs on for
 * `self`: true with *out set to self, or to the instance an alias handle
 * stands for (+1, or NULL with the exception pending); false when self is
 * neither. */
bool scr_dyn_handle_class_receiver(ScrDynHandleTag klass_tag, ScrDyn *self, ScrDyn **out);
/* The class tag a handle is an instance of, or SCR_DYNH_CAPACITY for a
 * handle of no class. */
ScrDynHandleTag scr_dyn_handle_class_tag_of(const ScrDyn *handle);
/* The prototype of the class a handle is an instance of (+1), or NULL. */
ScrDyn *scr_dyn_handle_class_prototype_of(const ScrDyn *handle);
/* For a class's ScrDynHandleOps.get: a member that is not one of the
 * class's methods, from the prototype chain with a handle over `h` as the
 * receiver (+1); NULL when the chain has none or with the exception
 * pending. */
ScrDyn *scr_dyn_handle_class_member(ScrDynHandleTag tag, void *h, const char *key, size_t len);
/* A method value's call on a handle of its tag (`self`, borrowed): the
 * class's method_invoke, or the ops' invoke for a tag without one. +1, or
 * NULL with the exception pending. */
ScrDyn *scr_dyn_handle_class_method_call(const ScrDynHandleOps *ops, ScrDyn *self, const char *method,
                                         ScrDyn *const *args, size_t argc);
/* The native method value whose call is running (a method read from a handle
 * and called, possibly after being stored): the handle's implementation
 * consults these to answer the method rather than a property of the same
 * name that happens to hold that very value. NULL between calls. */
extern SCR_TL void *scr_dyn_method_value_target;
extern SCR_TL const char *scr_dyn_method_value_name;
/* The class operations scr_json.c's handle paths reach (instanceof, a method
 * value's receiver and call, and `in`); scr_dyn_handle_class.c installs them
 * from a constructor, so scr_json.c builds one object whether or not a
 * program links that unit; NULL in programs without handle classes. */
typedef struct ScrDynHandleClassOps {
  ScrDyn *(*prototype_of)(const ScrDyn *handle);
  bool (*receiver)(ScrDynHandleTag klass_tag, ScrDyn *self, ScrDyn **out);
  ScrDyn *(*method_call)(const ScrDynHandleOps *ops, ScrDyn *self, const char *method,
                         ScrDyn *const *args, size_t argc);
  /* The class's getters (its ScrDynHandleClass accessors), or NULL for a
   * handle whose class declares none; an alias tag answers its class's
   * table. */
  const ScrDynHandleAccessor *(*accessors)(const ScrDyn *handle);
  /* The class's own method function for `name` (+1), or NULL: the value a
   * handle read answers, so a property that was written back with it is
   * recognised as the method rather than as a replacement. */
  ScrDyn *(*method_value)(ScrDynHandleTag tag, const char *name);
  /* Whether the handle's class declares that its instances own no
   * properties (ScrDynHandleClass.no_own_properties): the one answer
   * own-property reflection takes from the class. False for a class whose
   * instances own properties it does not model, so the reflection keeps
   * its refusal instead of answering an incomplete list. */
  bool (*owns_nothing)(const ScrDyn *handle);
  /* The properties a program added to the handle (borrowed), or NULL: the
   * expando a declared class's instances keep beside their prototype. */
  ScrDyn *(*own_properties)(const ScrDyn *handle);} ScrDynHandleClassOps;
extern const ScrDynHandleClassOps *scr_dyn_handle_class_ops;

/* The operations a Transform handle gives the stream unit (scr_stream.c):
 * the slot where the handle keeps its stream (+1) with the stream's
 * release, update() and final() over bytes (+1 Buffer, or NULL with the
 * exception pending), and the handle's collector trace, since the
 * stream's steps hold the handle. */
typedef struct ScrDynHandleTransform {
  void *(*stream)(void *h);
  void (*set_stream)(void *h, void *stream, void (*release)(void *));
  struct ScrBytes *(*update)(void *h, struct ScrBytes *chunk);
  struct ScrBytes *(*final)(void *h);
  ScrTraceFn trace;
} ScrDynHandleTransform;

/* A handle that is a Node Writable (Sign, Verify): the stream unit builds
 * the handle's Writable from these operations on its first stream use, and
 * each write() hands update() the chunk's bytes exactly as Node's _write
 * does. There is no _final: Node's Sign and Verify finish as soon as their
 * last write completes. The steps hold the handle, so the handle is a
 * collector-headered object whose trace visits its stream (the pair is
 * reclaimed as a cycle). */
typedef struct ScrDynHandleWritable {
  void *(*stream)(void *h);
  void (*set_stream)(void *h, void *stream, void (*release)(void *));
  void (*write)(void *h, struct ScrBytes *chunk);
  ScrTraceFn trace;
} ScrDynHandleWritable;

/* Checked-dynamic member calls and property reads on a Transform handle,
 * installed by the stream unit (scr_stream_install); NULL in a program
 * without it. call answers true with *result set (+1, or NULL with the
 * exception pending) for the members a native stream answers, and get
 * answers a stream property (+1), or NULL for other keys. */
typedef struct ScrHandleStreamHooks {
  bool (*call)(const ScrDynHandleOps *ops, void *h, ScrDyn *self, const char *method,
               ScrDyn *const *args, size_t argc, ScrDyn **result);
  ScrDyn *(*get)(const ScrDynHandleOps *ops, void *h, const char *key, size_t key_len);
} ScrHandleStreamHooks;
extern SCR_TL const ScrHandleStreamHooks *scr_handle_stream_hooks;

/* How a handle crosses threads, supplied by the handle's owning unit so the
 * message encoder (scr_message.c) needs no reference to gated units and no
 * per-tag registry. share runs on the sending thread: it answers a payload
 * that any thread may use, +1, or NULL when this handle cannot be cloned
 * (with an exception pending, or DataCloneError is thrown). adopt runs on
 * the receiving thread and answers a fresh box over the payload (+1; the
 * message keeps its payload reference). drop releases the payload when the
 * message is freed, whether or not it was delivered. All three must be
 * callable from any thread. */
typedef struct ScrDynHandleTransfer {
  void *(*share)(void *h);
  ScrDyn *(*adopt)(void *payload);
  void (*drop)(void *payload);
} ScrDynHandleTransfer;
ScrDyn *scr_dyn_native_handle_iterator(ScrDyn *source, unsigned selection);

/* ── promises in the checked-dynamic tree (SCR_DYN_PROMISE) ────────────────────────────
 * Boxes by REFERENCE (+1 box; retains p). The boundary contract: p
 * settles with a dyn payload — promise<dyn> boxes directly; other inner
 * types go through scr_dyn_new_promise_adapting, which parks an emitted
 * payload-converting adapter (the Promise.race cb-waiter machinery) on
 * `src` and boxes the fresh destination promise instead. Rejections copy
 * raw through the same machinery (reasons are dynamically tagged) and
 * count as HANDLED on src — the boxed destination is the tracked one,
 * like a JS .then chain. */
ScrDyn *scr_dyn_new_promise(ScrPromise *p); /* scr_async_dyn.c (gated) */
/* The allocator view the gated boxes use; installs the release arm's
 * promise-release edge (runtime-internal). */
ScrDyn *scr_dyn_alloc_promise(void (*release_fn)(ScrPromise *p));
extern SCR_TL void (*scr_dyn_promise_release_fn)(ScrPromise *p);
ScrDyn *scr_dyn_new_promise_adapting(ScrPromise *src,
                                     void (*adapt)(ScrPromise *dst, ScrPromise *src));
/* BORROWED peek at the boxed promise; NULL when d is not a promise box. */
ScrPromise *scr_dyn_promise_of(const ScrDyn *d);
/* A property read of a promise box (+1): Promise.prototype.then, catch
 * and finally as function values, and undefined for every other key
 * (promises have no own properties). The method values come from the
 * gated async unit, which installs scr_dyn_promise_member_fn when it boxes
 * a promise. */
ScrDyn *scr_dyn_promise_key_get(const ScrDyn *d, const ScrStr *k);
extern SCR_TL ScrDyn *(*scr_dyn_promise_member_fn)(const char *key, size_t len);
/* Promise.all / allSettled / any over a spread dyn array (borrowed);
 * `reader` (borrowed) reads a program class instance's `then`. +1. */
ScrPromise *scr_dyn_promise_all(const ScrDyn *entries, const ScrDyn *reader);
ScrPromise *scr_dyn_promise_all_settled(const ScrDyn *entries, const ScrDyn *reader);
ScrPromise *scr_dyn_promise_any(const ScrDyn *entries, const ScrDyn *reader);
/* PromiseResolve over one dyn value (borrowed): a native promise is
 * itself, a thenable adopts through its resolve job, a throwing `then`
 * read rejects, and any other value fulfills. +1. */
ScrPromise *scr_dyn_promise_resolve(const ScrDyn *value, const ScrDyn *reader);
/* Resolves `target` with a dyn value (borrowed), as a promise's resolve
 * function does: a native promise adopts, a thenable adopts through its
 * resolve job, a throwing `then` read rejects, and any other value
 * fulfills. */
void scr_dyn_promise_resolve_with(ScrPromise *target, ScrDyn *value);
/* The `then` of a dyn value when it is a thenable (its `then` is a
 * function), +1, and NULL otherwise or when the read threw (the exception
 * stays pending). The stance is the resolution procedure's: an object, a
 * function, a proxy or a typed reference capsule (read through its
 * materialized view, or through `reader` for a program class instance)
 * qualifies; every other kind does not. */
ScrDyn *scr_dyn_thenable_function(const ScrDyn *value, const ScrDyn *reader);

/* Native predicates for typed reference capsules and boxed errors. */
bool scr_dyn_ref_typeof_is(const ScrDyn *d, const char *name);
bool scr_dyn_ref_is_array(const ScrDyn *d);
/* ECMA-262 IsArray, following a Proxy target chain (a revoked Proxy throws). */
bool scr_dyn_is_array(const ScrDyn *d);
/* ECMA-262 Proxy.revocable: a fresh proxy and its revoke function, as a
 * checked-dynamic { proxy, revoke } object. */
ScrDyn *scr_dyn_proxy_revocable(const ScrDyn *target, const ScrDyn *handler);
bool scr_dyn_ref_is_error(const ScrDyn *d);
bool scr_dyn_is_nullish(const ScrDyn *d);

/* ── the ambient receiver (JS `this` inside listener/callback bodies) ──
 * Node calls a handle's listeners with `this` bound to the emitting
 * handle (server.listen(0, function() { this.address().port })), and a
 * dyn OBJ method call binds the object. Compiled closures carry no
 * receiver parameter; instead the CALLING site binds the receiver for
 * the call's synchronous extent (push/pop nest strictly — the runtime is
 * single-threaded and fires listeners synchronously) and a plain-function
 * `this` read (JS entries only — TypeScript keeps the noImplicitThis
 * fence) answers the innermost binding: the emitted libCall dyn.this.
 * With no binding the read answers the strict-mode undefined singleton,
 * exactly the old stance. The receiver survives into nested plain CALLS
 * made during the window (where Node would re-bind undefined) and does
 * NOT survive a resumed async body — both are documented divergences;
 * the payoff is that test/common's mustCall wrapper (`return
 * fn.apply(this, arguments)`) forwards the receiver without extra code. */
void scr_dyn_this_push(void *h, ScrDynHandleTag tag); /* h BORROWED (the firing site holds it); NULL binds undefined */
void scr_dyn_this_push_dyn(const ScrDyn *v);          /* retained for the window */
/* A one-shot dyn entry: the first read takes v (the receiver a plain
 * function reads at entry), and later reads in the window, such as a
 * nested plain call's, answer undefined. */
void scr_dyn_this_push_dyn_once(const ScrDyn *v);
/* A class's typed-ref construction recipe, emitted once per class as a
 * constant (kind: 0 plain, 1 observed, 2 traced capsule). `view` names the
 * live view bound to the new capsule, as eager boxing binds it: 0 none,
 * 1 array ops, 2 record ops, 3 class ops (`ops`). */
typedef struct ScrDynTypedRefRecipe {
  void *(*retain)(void *);
  void (*release)(void *);
  const char *type_key;
  size_t type_key_len;
  ScrDyn *(*materialize)(void *);
  void (*commit)(void *, const ScrDyn *);
  int kind;
  int view;
  const void *ops;
} ScrDynTypedRefRecipe;
/* The live checked-dynamic view of `ptr` boxed with `recipe` (+1): the same
 * interned capsule eager boxing of that value answers, with the recipe's
 * array, record or class view bound. ptr is BORROWED. */
ScrDyn *scr_dyn_typed_box(void *ptr, const ScrDynTypedRefRecipe *recipe);
/* A class instance as the window's receiver, boxed with its recipe only when
 * read. ptr is BORROWED: the caller holds the instance across the window. */
void scr_dyn_this_push_typed(void *ptr, const ScrDynTypedRefRecipe *recipe);
void scr_dyn_this_pop(void);
/* The innermost binding as a dyn value (+1): a boxed handle, the pushed
 * dyn value, or the undefined singleton (empty stack, NULL handle, or a
 * handle whose tag has no installed ops — a unit that fires without its
 * dyn half never binds). */
ScrDyn *scr_dyn_this_get(void);
/* The receiver the current generator's spawn recorded
 * (scr_gen_capture_receiver), or undefined (+1). */
ScrDyn *scr_gen_receiver(void);

/* The data-chunk encoding window (setEncoding — scr_json.c's note): the
 * firing site opens/closes it around a 'data' pass; scr_dyn_new_chunk
 * answers a Buffer-flavored bytes box, or a string inside the window. */
void scr_dyn_chunk_enc(bool utf8);
void scr_dyn_chunk_text(ScrStr *text); /* a decoded string instead; borrowed, NULL closes */
ScrDyn *scr_dyn_new_chunk(const ScrBytes *b);

/* The JSON text of a dyn value: the JSON.stringify text (+1),
 * "undefined" when the root drops (undefined/function), or NULL with a
 * pending exception (a runtime handle inside the tree throws the "not
 * supported yet" Error). */
ScrStr *scr_dyn_format_j(const ScrDyn *d);
/* util.format's %j (Node's tryStringify), +1: over a dyn value, the
 * JSON.stringify(d) text, or "undefined" when it returns undefined; over
 * the text of a typed serializer that may have thrown, the text itself.
 * A circular-structure TypeError becomes "[Circular]"; any other
 * exception stays pending and the result is NULL. */
ScrStr *scr_util_format_j(const ScrDyn *d);
ScrStr *scr_util_format_j_text(ScrStr *text); /* borrows text */
/* util.format's %j over the value a toJSON hook returned, +1: the write
 * step alone, so the hook does not run over its own result. */
ScrStr *scr_util_format_j_value(const ScrDyn *d);
/* Node's ERR_INVALID_ARG_TYPE listener gate over a dyn value — shared by
 * the emitter unit's checked-dynamic registrations and the handle
 * dispatchers' .on(...) paths (both render errors.js's
 * determineSpecificType shapes). Throws when cb is not a function kind. */
void scr_dyn_check_listener(const ScrDyn *cb, const char *argname);
/* errors.js's determineSpecificType tail ("type number (5)", "an
 * instance of Object") rendered into buf when payload-carrying; the
 * generic ERR_INVALID_ARG_TYPE thrower over it (`expected` is the whole
 * "of type ..." clause). The handle dispatchers' per-arg gates. */
const char *scr_dyn_specific_type(const ScrDyn *v, char *buf, size_t cap);
/* The same tail with its true length in *len: a string value keeps the NUL
 * bytes %s would stop at, so the message builders append it by length. */
const char *scr_dyn_specific_type_len(const ScrDyn *v, char *buf, size_t cap, size_t *len);
/* Registers a namespace object built by scr_module_namespace_dyn.c, whose
 * objects are ordinary dyn objects; util.types.isModuleNamespaceObject
 * tests the registry (V8's private-slot brand). The registry borrows the
 * object, which the builder caches for the program's lifetime. */
void scr_dyn_mark_module_namespace(ScrDyn *object);
/* ERR_INVALID_ARG_TYPE with the runtime-rendered Received tail (the
 * error.argTypeThrow libCall). Borrows all three; always throws. */
SCR_COLD void scr_throw_arg_type(const ScrStr *argname, const ScrStr *expected, const ScrDyn *got);
SCR_COLD void scr_dyn_arg_type_fail(const char *argname, const char *expected, const ScrDyn *got);
/* validateString(value, name) for a builtin function read as a value
 * (scr_builtin_values.c): the string (+1), or NULL with Node's
 * ERR_INVALID_ARG_TYPE pending; strings checks each element of a rest list
 * in order and answers them as a string[]. Borrows both. */
ScrStr *scr_value_string(const ScrDyn *value, ScrStr *name);
ScrArr *scr_value_strings(const ScrDyn *args, ScrStr *name);
/* getValidatedPath over an untyped path argument of a synchronous fs
 * function: the path (+1) of a string, a URL or a Uint8Array, or NULL with
 * Node's ERR_INVALID_ARG_TYPE pending under `name`. `descriptor` marks a
 * parameter where Node first asks for a file descriptor: the value converts
 * to a number as that test does (a symbol throws), and a number keeps a
 * named refusal. Borrows both. */
ScrStr *scr_value_fs_path(const ScrDyn *value, ScrStr *name, bool descriptor);
/* readFileSync over an untyped file descriptor with no options: Node's range
 * check, the stat and the read of the caller's Buffer (+1), or NULL with the
 * exception pending. Borrows both. */
ScrBytes *scr_value_fs_read_fd_bytes(const ScrDyn *value, ScrStr *name);
/* writeFileSync and appendFileSync over an untyped file descriptor: Node
 * checks the data, then writes it at the descriptor's current offset and
 * leaves the descriptor open. Empty data writes nothing. Borrows all. */
void scr_value_fs_write_fd(const ScrDyn *value, const ScrDyn *data, ScrStr *name);
/* writeFileSync and appendFileSync over an untyped descriptor with an options
 * argument the descriptor lowering does not model yet. Always throws. */
void scr_value_fs_write_fd_options(const ScrDyn *value, const ScrDyn *data,
                                   const ScrDyn *options, ScrStr *member);
/* getValidatedPath as a value for the fs.promises functions: the path
 * string, or the error the conversion would throw. Borrows both. */
ScrDyn *scr_value_fs_path_value(const ScrDyn *value, ScrStr *name);
/* The property flavor ("The \"options.x\" property must be ...") — the
 * option-bag validators' gate (error.propTypeThrow). Always throws. */
SCR_COLD void scr_throw_prop_type(const ScrStr *name, const ScrStr *expected, const ScrDyn *got);
SCR_COLD void scr_dyn_prop_type_fail(const char *name, const char *expected, const ScrDyn *got);
/* Node's ERR_INVALID_ARG_VALUE ("The argument 'encoding' is invalid
 * encoding. Received 'no'") — reason NULL renders "is invalid".
 * TypeError; always throws catchably. */
SCR_COLD void scr_dyn_arg_value_fail(const char *name, const char *reason, const ScrDyn *got);
/* The ERR_INVALID_ARG_VALUE/%j "Received" renderer (inspect-lite:
 * strings quote, scalars print plain, deep shapes sketch). */
const char *scr_dyn_inspect_lite(const ScrDyn *v, char *buf, size_t cap);
/* Node's inspect of an empty ArrayBufferView (`<Buffer >`, `Uint16Array(0)
 * []`, or the DataView body), cut to 128 characters plus "..." — the
 * "Received" half of the empty-view ERR_INVALID_ARG_VALUE messages (+1). */
ScrStr *scr_dyn_empty_view_inspect(const ScrDyn *value);
ScrStr *scr_str_inspect_quoted(const ScrStr *s, bool truncate);
/* The same rendering with util.inspect's default layout (10000-unit input
 * cap before quote selection, ` +\n  ` joins for a multi-line value, the
 * "N more characters" trailer, then the 128-unit cap) — the whole of
 * ERR_INVALID_ARG_VALUE's "Received" tail for a string. */
ScrStr *scr_str_inspect_value(ScrStr *s);
/* util.inspect(s) itself, past that 128-unit cap: the same layout without
 * it, which is what a Node error message embeds when it prints
 * inspect(value) (ERR_INVALID_SYNC_FORK_INPUT's stdio entry). */
ScrStr *scr_str_inspect_string(ScrStr *s);
/* util.inspect(s) over the program's util.inspect.defaultOptions, which
 * scr_str_inspect_value uses in place of the built-in layout. The inspect
 * unit stores it when the program first reads defaultOptions, the only way
 * those options can differ, so a program that never did links no inspect
 * code for it. NULL until then. */
extern SCR_TL ScrStr *(*scr_str_inspect_value_hook)(ScrStr *s);
/* A ladder's post-validation refuse: throws the compiler-rendered SC2020
 * statement-fence text verbatim (Node's validation errors run first). */
SCR_COLD void scr_throw_lowering_fence(const ScrStr *msg);
/* ERR_OUT_OF_RANGE's "Received" number rendering (Node's
 * addNumericalSeparator underscores past 2^32) — scr_bytes.c's renderer,
 * shared by the fs/net/tls option-ladder validators. */
size_t scr_num_received(double v, char out[48]);
/* Listener-closure builders for the handle dispatchers' .on(...) paths:
 * a runtime-built ScrClosure whose capture is the boxed dyn listener and
 * whose invoke boxes the event tuple back into the checked-dynamic tree and calls through
 * the checked-dynamic machinery. The matching fn-pointer shapes are the
 * per-event thunk types the registration entries take (fire0's zero-arg
 * convention / ScrNetDataFn / ScrChildErrFn). cb borrowed; result +1. */
ScrClosure *scr_dyn_listener_closure0(const ScrDyn *cb);
ScrClosure *scr_dyn_listener_closure_data(const ScrDyn *cb);
ScrClosure *scr_dyn_listener_closure_err(const ScrDyn *cb);
/* The generic pair for fire thunks the OWNING units define (handle-boxing
 * tuples this unit cannot spell: 'connection' sockets, 'request' pairs):
 * the same one-capture closure with a caller-supplied fire, and the
 * capture read those fires start from (+1). */
ScrClosure *scr_dyn_listener_closure_fn(const ScrDyn *cb, void *fire);
ScrDyn *scr_dyn_listener_fn(ScrClosure *cb);
typedef void (*ScrDynListenerDataFn)(ScrClosure *cb, ScrBytes *chunk);
typedef void (*ScrDynListenerErrFn)(ScrClosure *cb, ScrStr *msg);
extern void scr_dyn_listener_fire0(ScrClosure *cb);
extern void scr_dyn_listener_fire_data(ScrClosure *cb, ScrBytes *chunk);
extern void scr_dyn_listener_fire_err(ScrClosure *cb, ScrStr *msg);

void *scr_dyn_retain_v(void *d);
/* After a compiled fast path decremented a surviving value of a kind that
 * can be a cycle candidate and is not one yet (scr_json.c). */
void scr_dyn_release_survivor(ScrDyn *d);
void scr_dyn_release_v(void *d);
void scr_dyn_trace_v(void *d, ScrTraceVisit visit, void *ctx);

#ifdef SCR_RC_AUDIT
long scr_dyn_live_count(void);
long scr_dyn_alloc_count(void);
#endif

/* Checked-object primitives the dynamic tier's inline caches build on
 * (scr_js_object.c). */
/* The builtin Object.prototype node, or NULL before its first use. */
const ScrDyn *scr_dyn_tier_object_prototype(void);
/* A read site's answer for a native array's length or a native iterator's
 * next (scr_js_get_probe_native): +1, or NULL. */
ScrDyn *scr_dyn_tier_unshaped_get(const ScrDyn *receiver, const ScrStr *key);
/* Appends to a layout-mode object the property that `next`, a child of
 * its layout, adds, taking ownership of `value`, exactly as an ordinary
 * insertion would. */
void scr_dyn_tier_append(ScrDyn *obj, const ScrLayout *next, ScrDyn *value);

/* Record views of record types whose values may also be frozen
 * (scr_record_view_frozen.c; compiler record-views.ts). A view is marked by
 * the frozen bit of its rc word, so a marked value of such a type is a view
 * or a frozen record, and the record-source table tells which. */
/* Whether a marked value is a view. */
bool scr_record_marked_is_view(void *obj);
/* The slot of field `position` of a marked value whose own slot is `own`:
 * the viewed record's for a view (NULL for a field a partial view's record
 * does not declare), `own` for a frozen record. */
void *scr_record_marked_slot(void *obj, size_t position, void *own);
/* scr_record_view_field for such a type: any value of it. */
void *scr_record_marked_field(void *value, size_t offset, size_t position);
/* Whether a marked value is frozen: a view answers for the record it views. */
bool scr_record_marked_frozen(void *obj);
/* Object.freeze of a value of such a type: a view freezes the record it
 * views. */
void scr_record_marked_freeze(void *record);
/* scr_dyn_record_view that answers the view a capsule already has also once
 * its record is frozen. */
void *scr_dyn_record_view_kept(ScrDyn *d, const ScrRecordViewSource *sources, size_t count,
                               const char *key, size_t key_len, void *(*alloc)(void));

/* `fn.constructor = value` where the compiler sees a function receiver
 * (dyn.fnOwnSet): the write into the function's own property table, past
 * the refusal scr_dyn_key_set keeps for a receiver known only at run time
 * (scr_dyn_fn_own.c, linked only into programs with such a write).
 * Declared last: a line added above would move every later line of this
 * header in the units that include it. */
void scr_dyn_fn_own_set(ScrDyn *recv, ScrStr *key, ScrDyn *value);

#endif /* SCR_DYN_H */
