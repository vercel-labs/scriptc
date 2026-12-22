/* node:http — the SERVER and CLIENT slices, layered on scr_net.c's
 * native hooks: a hand-written HTTP/1.1 parser (request OR status line,
 * headers, Content-Length / chunked / read-to-EOF bodies, keep-alive)
 * and Node-shaped serializers (the response's writeHead/setHeader/end
 * with Content-Length or chunked framing, the Date header, keep-alive
 * Connection headers; the client's request head with Node's exact
 * header order and framing decisions).
 *
 * The CLIENT (scr_http_request — http.request/http.get): one dialed
 * connection per request, NO agent pooling (the wire still carries
 * Node's Connection: keep-alive; the socket closes when the response
 * completes — SEMANTICS.md). The response is an ordinary ScrHttpReq
 * (IncomingMessage) parsed in RESPONSE mode: status line instead of
 * request line, and a body that may be EOF-delimited; HEAD/204/304
 * responses have none. Error shapes are Node's: the net layer's
 * 'connect ECONNREFUSED ip:port' via the socket's native error hook, a
 * premature close before any response is 'socket hang up' on the
 * request, and mid-body death is 'aborted' on the RESPONSE (the request
 * just closes) — all pinned by the client differential fixtures.
 * Deferred 'close' emits ride the emit QUEUE drained from scr_net.c's
 * proto sweep, so req/res 'close' fire a pass after the work that
 * flagged them, Node's later-than-the-handler ordering (client order:
 * res 'end', req 'close', res 'close').
 * NO external dependencies — the parser implements exactly what the
 * differential fixtures and portless-shaped handlers exercise, and
 * SEMANTICS.md states its bounds honestly.
 *
 * Object model: http.createServer returns an ORDINARY ScrNetServer (the
 * frontend maps http.Server to the same netServer kind — listen/close/
 * address()/error all reuse the net lowering) whose native-connection
 * hook installs one ScrHttpConn parser per accepted socket. ScrHttpReq /
 * ScrHttpRes are lean refcounted handles (the ScrChild story): the req
 * holds the parsed method/url/headers and the body listener lists
 * (dropped when the body completes or the connection dies); the res
 * holds the socket (+1), the pending header list, and the framing state.
 *
 * Keep-alive: HTTP/1.1 requests keep the connection open (1.0 opts in
 * with Connection: keep-alive) and the parser resets for the next
 * request on the same socket, pipelining included; Connection: close —
 * either side — ends the socket after the response finishes. An open
 * connection idles for keepAliveTimeout + keepAliveTimeoutBuffer (6 s by
 * default) after each response, then times out like Node's.
 *
 * Event dispatch rides scr_net.c wholesale: the request handler and the
 * req 'data'/'end' listeners fire from the socket read path (macrotasks,
 * snapshot semantics, once-before-run), and errors/teardown follow the
 * socket's own story. */
#include "scr_optional.h"
#include "scr_runtime.h"

#include <ctype.h>
#include <limits.h>
#include <math.h> /* INFINITY — the Agent's maxSockets default */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* The HTTP/1 parser has no configurable maxHeaderSize surface yet. Keep its
 * head and trailer block within the existing 64 KiB parser bound, and cap
 * fields per block at Node's default of 1000 (server.maxHeadersCount unset):
 * each stored field owns three strings and three growing arrays. A server
 * answers 431 past either bound or SCR_HTTP_MAX_HEADER_SIZE, like Node. */
#define SCR_HTTP_MAX_HEADER_BYTES 65536u
#define SCR_HTTP_MAX_HEADER_FIELDS 1000u
/* Node's default maxHeaderSize (http.maxHeaderSize): the request target
 * plus every header name and value, without separators or line endings,
 * must stay below it. */
#define SCR_HTTP_MAX_HEADER_SIZE 16384u

static void scr_http_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

static bool scr_http_timeout_valid(double ms) {
  if (isfinite(ms) && ms >= 0) return true;
  char recv[48], msg[176];
  scr_num_received(ms, recv);
  int len = snprintf(msg, sizeof msg,
                     "The value of \"msecs\" is out of range. It must be a non-negative finite number. Received %s", recv);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
  return false;
}

/* Node v24.22.1's STATUS_CODES table, shared by the module export and the
 * default ServerResponse reason phrase. */
static const struct { int code; const char *reason; } scr_http_status_codes_table[] = {
  {100, "Continue"}, {101, "Switching Protocols"}, {102, "Processing"},
  {103, "Early Hints"}, {200, "OK"}, {201, "Created"}, {202, "Accepted"},
  {203, "Non-Authoritative Information"}, {204, "No Content"},
  {205, "Reset Content"}, {206, "Partial Content"}, {207, "Multi-Status"},
  {208, "Already Reported"}, {226, "IM Used"}, {300, "Multiple Choices"},
  {301, "Moved Permanently"}, {302, "Found"}, {303, "See Other"},
  {304, "Not Modified"}, {305, "Use Proxy"}, {307, "Temporary Redirect"},
  {308, "Permanent Redirect"}, {400, "Bad Request"}, {401, "Unauthorized"},
  {402, "Payment Required"}, {403, "Forbidden"}, {404, "Not Found"},
  {405, "Method Not Allowed"}, {406, "Not Acceptable"},
  {407, "Proxy Authentication Required"}, {408, "Request Timeout"},
  {409, "Conflict"}, {410, "Gone"}, {411, "Length Required"},
  {412, "Precondition Failed"}, {413, "Payload Too Large"},
  {414, "URI Too Long"}, {415, "Unsupported Media Type"},
  {416, "Range Not Satisfiable"}, {417, "Expectation Failed"},
  {418, "I'm a Teapot"}, {421, "Misdirected Request"},
  {422, "Unprocessable Entity"}, {423, "Locked"},
  {424, "Failed Dependency"}, {425, "Too Early"},
  {426, "Upgrade Required"}, {428, "Precondition Required"},
  {429, "Too Many Requests"}, {431, "Request Header Fields Too Large"},
  {451, "Unavailable For Legal Reasons"}, {500, "Internal Server Error"},
  {501, "Not Implemented"}, {502, "Bad Gateway"},
  {503, "Service Unavailable"}, {504, "Gateway Timeout"},
  {505, "HTTP Version Not Supported"}, {506, "Variant Also Negotiates"},
  {507, "Insufficient Storage"}, {508, "Loop Detected"},
  {509, "Bandwidth Limit Exceeded"}, {510, "Not Extended"},
  {511, "Network Authentication Required"},
};

static const char *scr_http_reason(int code) {
  for (size_t i = 0; i < sizeof scr_http_status_codes_table / sizeof scr_http_status_codes_table[0]; i++) {
    if (scr_http_status_codes_table[i].code == code) return scr_http_status_codes_table[i].reason;
  }
  return "unknown";
}

static SCR_TL ScrDyn *scr_http_status_codes_value;

static void scr_http_status_codes_cleanup(void) {
  scr_dyn_release(scr_http_status_codes_value);
  scr_http_status_codes_value = NULL;
}

ScrDyn *scr_http_status_codes(void) {
  if (!scr_http_status_codes_value) {
    ScrDyn *codes = scr_dyn_new_obj();
    for (size_t i = 0; i < sizeof scr_http_status_codes_table / sizeof scr_http_status_codes_table[0]; i++) {
      const int code = scr_http_status_codes_table[i].code;
      const char *reason = scr_http_status_codes_table[i].reason;
      char key[4];
      const int key_len = snprintf(key, sizeof key, "%d", code);
      ScrStr *value = scr_str_new(reason, strlen(reason));
      scr_dyn_obj_set(codes, key, (size_t)key_len, scr_dyn_new_str(value));
      scr_str_release(value);
    }
    scr_http_status_codes_value = codes;
    scr_atexit(scr_http_status_codes_cleanup);
  }
  return scr_dyn_retain(scr_http_status_codes_value);
}

static const char *const scr_http_methods_table[] = {
  "ACL", "BIND", "CHECKOUT", "CONNECT", "COPY", "DELETE", "GET", "HEAD",
  "LINK", "LOCK", "M-SEARCH", "MERGE", "MKACTIVITY", "MKCALENDAR",
  "MKCOL", "MOVE", "NOTIFY", "OPTIONS", "PATCH", "POST", "PROPFIND",
  "PROPPATCH", "PURGE", "PUT", "QUERY", "REBIND", "REPORT", "SEARCH",
  "SOURCE", "SUBSCRIBE", "TRACE", "UNBIND", "UNLINK", "UNLOCK", "UNSUBSCRIBE",
};

static SCR_TL ScrArr *scr_http_methods_value;

static void scr_http_methods_cleanup(void) {
  scr_arr_release(scr_http_methods_value);
  scr_http_methods_value = NULL;
}

ScrArr *scr_http_methods(void) {
  if (!scr_http_methods_value) {
    const size_t n = sizeof scr_http_methods_table / sizeof scr_http_methods_table[0];
    ScrArr *methods = scr_arr_new(SCR_ELEM_STR, n);
    for (size_t i = 0; i < n; i++) {
      const char *name = scr_http_methods_table[i];
      scr_arr_push_ref(methods, scr_str_new(name, strlen(name)));
    }
    scr_http_methods_value = methods;
    scr_atexit(scr_http_methods_cleanup);
  }
  return scr_arr_retain(scr_http_methods_value);
}

/* ── the h2 compat transport seam ────────────────────────────────────────
 *
 * Http2ServerRequest/Http2ServerResponse ARE these req/res handles: the
 * http/1 surface is the API template, the h2 stream machinery is the
 * transport. scr_http2.c (linked exactly when the program uses the real
 * h2 surface — this unit can link WITHOUT it) installs a vtable for the
 * response write paths (HEADERS/DATA frames instead of HTTP/1 bytes) and
 * a request-registration hook so server.on("request", ...) on an
 * h2-tagged server ctx routes to the h2 request list. The vtable's
 * typedef lives in scr_runtime.h (both units name it). */
static SCR_TL const ScrHttpH2Ops *scr_http_h2_ops = NULL;
static SCR_TL void (*scr_http_h2_request_hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                         void *fn, bool once) = NULL;
static SCR_TL void (*scr_http_h2_check_hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                       void *fn, bool once, bool expectation) = NULL;
static SCR_TL void (*scr_http_h2_connect_hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                        void *h1_fn, void *h2_fn, bool once) = NULL;
static SCR_TL void (*scr_http_h2_upgrade_hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                        void *fn, bool once) = NULL;

void scr_http_set_h2_ops(const ScrHttpH2Ops *ops) { scr_http_h2_ops = ops; }

void scr_http_set_h2_request_hook(void (*hook)(void *h2ctx, ScrClosure *cb, void *fn, bool once)) {
  scr_http_h2_request_hook = hook;
}
void scr_http_set_h2_check_hook(void (*hook)(void *h2ctx, ScrClosure *cb, void *fn, bool once,
                                             bool expectation)) {
  scr_http_h2_check_hook = hook;
}
void scr_http_set_h2_connect_hook(void (*hook)(void *h2ctx, ScrClosure *cb,
                                               void *h1_fn, void *h2_fn, bool once)) {
  scr_http_h2_connect_hook = hook;
}
void scr_http_set_h2_upgrade_hook(void (*hook)(void *h2ctx, ScrClosure *cb, void *fn, bool once)) {
  scr_http_h2_upgrade_hook = hook;
}

/* ── the request handle ──────────────────────────────────────────────── */

typedef struct ScrHttpBodyBridge ScrHttpBodyBridge;

struct ScrHttpReq {
  size_t rc;
  /* The AsyncLocalStorage context of its creation (+1, NULL outside a
   * store): the deferred emits run in it (scr_http_proto_sweep). A server
   * request is created in its connection's dispatch, which runs in the
   * server's listen() context; a client response in its request's. */
  ScrAlsCtx *als;
  int status;      /* -1 on server requests (Node's undefined statusCode) */
  ScrStr *method;
  ScrStr *url;
  /* method, url and headers are own DATA properties in Node: an assignment
   * replaces what the getter answers, for this message only. The parsed
   * values stay the initial ones (+1 each when a program assigned). */
  ScrStr *method_override;
  ScrStr *url_override;
  ScrDyn *headers_override;
  ScrNetSocket *sock; /* +1 — req.socket, may be NULL defensively */
  void *h2_stream; /* +1 through scr_http_h2_ops — the h2 compat request's
                    * stream (destroy() RSTs it, never the shared socket) */
  ScrStr **hnames;  /* lowercased */
  ScrStr **hnames_raw; /* arrival case — rawHeaders */
  ScrStr **hvalues;
  size_t nheaders; /* every parsed line: rawHeaders, and the framing check */
  /* A client response past request.maxHeadersCount keeps every line — Node's
   * parser does, and its rawHeaders keeps them too — while headers,
   * headersDistinct and getHeader stop at the limit. */
  size_t nheaders_visible;
  bool headers_truncated;
  ScrStr **tnames; /* parsed chunk trailers: lowercased, separate from headers */
  ScrStr **tnames_raw; /* wire case for rawTrailers */
  ScrStr **tvalues;
  size_t ntrailers;
  ScrStr *status_msg; /* client responses' reason phrase; NULL on server requests */
  ScrNetLs data_ls, end_ls, err_ls, close_ls, timeout_ls;
  /* pipe destinations (req.pipe(...) — one of each kind, +1; released at
   * finish, so a piped destination never outlives the body) */
  ScrHttpRes *pipe_res;
  struct ScrHttpClientReq *pipe_client;
  ScrNetSocket *pipe_sock;
  /* the for-await bridge Readable (borrowed; NULL until the body is
   * iterated) — see scr_http_req_body_stream */
  struct ScrHttpBodyBridge *body_bridge;
  bool ended; /* body complete (or connection dead): data/end drop */
  bool end_consumed; /* 'end' fired on a body read through data listeners or a pipe */
  /* setEncoding(enc): 'data' delivers strings decoded with this canonical
   * encoding name (+1; NULL until the program sets one) and the decoder's
   * held partial sequence (scr_strdec_*). */
  ScrStr *encoding;
  double dec_pending;
  bool http10;   /* the parsed version is not 1.1: no default keep-alive or chunking */
  char version[2]; /* the parsed version's digits ("09", "10", "11", "20") */
  bool http2;    /* an h2 compat request (httpVersion "2.0") */
  bool aborted;  /* the connection or h2 stream died with the response unfinished */
  ScrDyn *abort_controller; /* req.signal's controller, +1; NULL until read */
  bool close_queued;
  bool close_emitted; /* settled: err/close listeners dropped */
  bool join_dup; /* joinDuplicateHeaders: repeated names read joined ", " */
  /* pause(): delivery holds — arrived body bytes buffer in pend and
   * 'end' defers (end_pending) until resume() drains through the emit
   * queue, never the resuming stack. A held HTTP/1 server request stops
   * its socket's reads once pend reaches SCR_HTTP_REQ_HOLD_BYTES
   * (sock_held), as Node's readStop does. */
  bool paused;
  bool end_pending;
  bool drain_queued;
  char *pend;
  size_t pend_len, pend_cap;
  /* HTTP/1 server requests start paused like Node's IncomingMessage: body
   * bytes and the completed body's 'end' are held in pend/end_pending until
   * a consumer starts the flow (a 'data' listener, pipe() or resume()), or
   * until the response finishes and the unread request is dumped. */
  bool gated;     /* holds until flowing */
  bool flowing;   /* a consumer or the dump started the flow */
  bool received;  /* the whole body arrived (req.complete) */
  bool body_seen; /* body bytes arrived */
  bool destroyed; /* req.destroy()/the teardown ran — req.destroyed */
  /* the program called destroy(): Node's IncomingMessage._destroy settles a
   * pending iterator as a stream destroy without an error, which rejects
   * with ERR_STREAM_PREMATURE_CLOSE — a peer teardown rejects with
   * "aborted" (ECONNRESET) instead */
  bool local_destroy;
  /* The h2 stream reported an abort or close under the message: Node's
   * compatibility request is complete once that happened, whatever the
   * program did to it (a locally destroyed message stays incomplete until
   * then). */
  bool h2_over;
  /* req.headers as untyped code reads it: built on the first read and
   * kept (+1), so writes to it persist as on Node's cached object */
  struct ScrDyn *headers_view;
  bool sock_held; /* this request stopped its socket's reads */
  ScrNetLs aborted_ls; /* req.on('aborted') — the h2 compat event */
  /* A client response whose body completed while the message was holding
   * (paused, or never consumed): Node emits the request's 'close' and the
   * response's 'close' after 'end' (probed), so the exchange parks both
   * here, and the drain that fires the deferred 'end' queues them in
   * Node's order. close_client holds +1 until then. */
  bool close_after_end;
  struct ScrHttpClientReq *close_client;
  /* req.destroy(err): the error the message reports to its 'error'
   * listeners (Node emits the given error, not the teardown's) (+1). */
  ScrError *destroy_error;
  /* The server connection that parsed this request (borrowed; NULL on h2
   * streams and after the connection detaches the request). destroy(err)
   * reports the error to that server's 'clientError' listeners. */
  struct ScrHttpConn *conn;
};

#ifdef SCR_RC_AUDIT
static SCR_TL long scr_http_live = 0;
long scr_http_live_count(void) { return scr_http_live; }
#endif

ScrHttpReq *scr_http_req_retain(ScrHttpReq *r) {
  if (r->rc != SIZE_MAX) r->rc++;
  return r;
}

#ifdef SCR_HTTP_BODY_ITER
static void scr_http_req_bridge_encoding(ScrHttpReq *r);
#endif

/* req.setEncoding(enc) — IncomingMessage's readable setEncoding (server
 * requests and client responses alike): utf8 flips 'data' delivery to
 * strings (the chunk-encoding window); other REAL Node encodings throw
 * the "not supported yet" Error; unknown names throw Node's
 * ERR_UNKNOWN_ENCODING TypeError. */
void scr_http_req_set_encoding(ScrHttpReq *r, ScrStr *enc /*borrowed*/) {
  ScrStr *canonical =
      enc->len == 0 ? scr_str_new("utf8", 4) : scr_bytes_normalize_encoding(enc);
  if (canonical == NULL) return;
  scr_str_release(r->encoding);
  r->encoding = canonical;
  r->dec_pending = 0;
#ifdef SCR_HTTP_BODY_ITER
  scr_http_req_bridge_encoding(r);
#endif
}

/* IncomingMessage.signal's abort controller comes from the abort unit
 * (scr_fetch.c). Weak bindings keep a program that never reads req.signal
 * from linking it; Mach-O refuses an undefined weak reference, so Apple gets
 * weak definitions and the unit's linked flag as the capability test. */
#if defined(__APPLE__)
__attribute__((weak)) int scr_dyn_abort_unit_linked = 0;
__attribute__((weak)) ScrDyn *scr_abort_signal_controller_new(void) { return NULL; }
__attribute__((weak)) ScrDyn *scr_abort_signal_signal(ScrDyn *controller) {
  (void)controller;
  return NULL;
}
__attribute__((weak)) void scr_abort_signal_abort(ScrDyn *controller) { (void)controller; }
__attribute__((weak)) void scr_abort_signal_drop_listeners(ScrDyn *controller) {
  (void)controller;
}
__attribute__((weak)) int scr_dyn_event_target_unit_linked = 0;
__attribute__((weak)) ScrDyn *scr_events_add_abort_listener(ScrDyn *signal, ScrDyn *listener) {
  (void)signal;
  (void)listener;
  return NULL;
}
static bool scr_http_abort_available(void) { return scr_dyn_abort_unit_linked != 0; }
static bool scr_http_events_available(void) { return scr_dyn_event_target_unit_linked != 0; }
#else
extern ScrDyn *scr_abort_signal_controller_new(void) __attribute__((weak));
extern ScrDyn *scr_abort_signal_signal(ScrDyn *controller) __attribute__((weak));
extern void scr_abort_signal_abort(ScrDyn *controller) __attribute__((weak));
extern void scr_abort_signal_drop_listeners(ScrDyn *controller) __attribute__((weak));
static bool scr_http_abort_available(void) {
  return scr_abort_signal_controller_new != NULL && scr_abort_signal_signal != NULL &&
         scr_abort_signal_abort != NULL && scr_abort_signal_drop_listeners != NULL;
}
extern ScrDyn *scr_events_add_abort_listener(ScrDyn *signal, ScrDyn *listener)
    __attribute__((weak));
static bool scr_http_events_available(void) { return scr_events_add_abort_listener != NULL; }
#endif

static void scr_http_req_abort_signal(ScrHttpReq *r) {
  if (r != NULL && r->abort_controller != NULL && scr_http_abort_available())
    scr_abort_signal_abort(r->abort_controller);
}

/* req.signal (+1): one native AbortSignal per request, created on first
 * read and aborted when the request is destroyed before it completes. */
ScrDyn *scr_http_req_signal(ScrHttpReq *r) {
  if (!scr_http_abort_available()) {
    static const char msg[] = "IncomingMessage.signal is not supported by this runtime build";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
    return NULL;
  }
  if (r->abort_controller == NULL) {
    ScrDyn *controller = scr_abort_signal_controller_new();
    if (controller == NULL) return NULL;
    r->abort_controller = controller;
    if (r->aborted || (r->destroyed && !r->received)) scr_abort_signal_abort(controller);
  }
  return scr_abort_signal_signal(r->abort_controller);
}

static void scr_http_client_queue_close(struct ScrHttpClientReq *c);
/* The request is a collector node: an object the program attaches to it —
 * the headers object an assignment stores, or a bag that holds the request
 * itself — can point back, and the cycle has to be walkable for either to
 * be reclaimed. The trace visits the cycle-capable children; everything
 * else (parsed strings, the socket, the h2 stream, listener closures) keeps
 * its conservative edge and is released by whichever teardown runs. */
static void scr_http_req_trace_native(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrHttpReq *r = obj;
  /* Both slots are strong references of their own: a promoted view sits in
   * both and is two references, so it is visited twice — the release paths
   * unlink first, which is what keeps the counts consistent while an edge
   * goes away. */
  visit(r->headers_override, ctx);
  visit(r->headers_view, ctx);
  visit(r->abort_controller, ctx);
}

/* Everything the request owns. `traced` releases the children the trace
 * visits (the program's teardown); it is false from the collector's gather
 * step, which already released them. */
static void scr_http_req_teardown(ScrHttpReq *r, bool traced) {
  scr_als_ctx_release(r->als);
  scr_str_release(r->method);
  scr_str_release(r->url);
  scr_str_release(r->method_override);
  scr_str_release(r->url_override);
  if (traced) {
    if (r->headers_override != NULL) scr_dyn_release(r->headers_override);
    if (r->headers_view != NULL) scr_dyn_release(r->headers_view);
    if (r->abort_controller != NULL) scr_dyn_release(r->abort_controller);
  }
  for (size_t i = 0; i < r->nheaders; i++) {
    scr_str_release(r->hnames[i]);
    scr_str_release(r->hnames_raw[i]);
    scr_str_release(r->hvalues[i]);
  }
  free(r->hnames);
  free(r->hnames_raw);
  free(r->hvalues);
  for (size_t i = 0; i < r->ntrailers; i++) {
    scr_str_release(r->tnames[i]);
    scr_str_release(r->tnames_raw[i]);
    scr_str_release(r->tvalues[i]);
  }
  free(r->tnames);
  free(r->tnames_raw);
  free(r->tvalues);
  scr_str_release(r->status_msg);
  scr_str_release(r->encoding);
  scr_net_ls_drop(&r->data_ls);
  scr_net_ls_drop(&r->end_ls);
  scr_net_ls_drop(&r->err_ls);
  scr_net_ls_drop(&r->close_ls);
  scr_net_ls_drop(&r->timeout_ls);
  scr_net_ls_drop(&r->aborted_ls);
  if (r->close_client != NULL) {
    /* An abandoned parked response (its body completed while held, and no
     * drain ever fired 'end'): nothing can deliver its deferred closes, so
     * settle the client here through the queue instead of leaving the handle
     * registered for the rest of the process. */
    scr_http_client_queue_close(r->close_client);
    scr_http_client_release(r->close_client);
  }
  if (r->destroy_error != NULL) scr_error_release(r->destroy_error);
  scr_http_res_release(r->pipe_res);
  scr_http_client_release(r->pipe_client);
  scr_net_sock_release(r->pipe_sock);
  free(r->pend);
  if (r->sock) {
    if (r->sock_held) scr_net_sock_hold(r->sock, false);
    scr_net_sock_release(r->sock);
  }
  if (r->h2_stream) scr_http_h2_ops->release(r->h2_stream);
#ifdef SCR_RC_AUDIT
  scr_http_live--;
#endif
  scr_cyc_free(r);
}

static void scr_http_req_free(void *obj) { scr_http_req_teardown((ScrHttpReq *)obj, true); }
static void scr_http_req_gcfree(void *obj) { scr_http_req_teardown((ScrHttpReq *)obj, false); }

static ScrCycType scr_http_req_cyc_type = {
  &scr_http_req_trace_native, &scr_http_req_gcfree, SCR_CYC_KIND_NONE, 0,
};

void scr_http_req_release(ScrHttpReq *r) {
  if (!r || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) {
    scr_cyc_dead(r);
    scr_rc_destroy(r, scr_http_req_free);
  } else {
    scr_cyc_released(r);
  }
}

void *scr_http_req_retain_v(void *p) { return scr_http_req_retain((ScrHttpReq *)p); }
void scr_http_req_release_v(void *p) { scr_http_req_release((ScrHttpReq *)p); }

ScrStr *scr_http_req_url(ScrHttpReq *r) {
  /* An assignment to req.url replaces what the getter answers (Node's own
   * data property). */
  if (r->url_override != NULL) return scr_str_retain(r->url_override);
  /* The HTTP/1 request line always carries a target. An h2 compat CONNECT
   * frame carries no :path and its url is Node's undefined (the
   * http2.reqUrl read answers that arm); this accessor backs the plain
   * string read, which only an unsound h2-to-http cast can reach. */
  if (r->url == NULL) return scr_str_new("", 0);
  return scr_str_retain(r->url);
}

/* Http2ServerRequest.url (+1, or NULL for Node's undefined): the frame's
 * :path. The compat dispatch clears the seeded "/" when the block carried
 * none, so this is the bare field. */
ScrStr *scr_http_req_url_opt(ScrHttpReq *r) {
  if (r->url_override != NULL) return scr_str_retain(r->url_override);
  return r->url != NULL ? scr_str_retain(r->url) : NULL;
}

/* The compat request's url is the frame's :path: a block without one
 * (CONNECT; an extended CONNECT carries :path) reads undefined. */
void scr_http_req_clear_url(ScrHttpReq *r) {
  scr_str_release(r->url);
  r->url = NULL;
}
ScrStr *scr_http_req_method(ScrHttpReq *r) {
  return scr_str_retain(r->method_override != NULL ? r->method_override : r->method);
}

/* Writes to the message's own data properties. Node's IncomingMessage
 * assigns method, url and headers itself and a program may assign them
 * again (util/dev/server.ts builds a request this way); later reads, the
 * server's processing and the checked-dynamic view see the assigned
 * values. */
void scr_http_req_set_method(ScrHttpReq *r, ScrStr *method /*borrowed*/) {
  scr_str_release(r->method_override);
  r->method_override = scr_str_retain(method);
}

void scr_http_req_set_url(ScrHttpReq *r, ScrStr *url /*borrowed*/) {
  scr_str_release(r->url_override);
  r->url_override = scr_str_retain(url);
}

/* The assigned headers object (any checked value). A null or undefined
 * assignment is Node's accessor rebuilding the parsed headers: the object
 * answered before is dropped, so writes made to it do not survive. */
void scr_http_req_set_headers(ScrHttpReq *r, ScrDyn *value /*borrowed*/) {
  if (value == NULL || value->kind == SCR_DYN_NULL || value->kind == SCR_DYN_UNDEF) {
    /* Unlink both slots BEFORE releasing: a release can run a collection,
     * and with a slot still pointing at the object the request's trace would
     * count an edge that is being dropped. Each slot holds a reference of
     * its own: promotion retains the parsed view for headers_override while
     * headers_view keeps the reference it was built with, so an object in
     * both slots holds two. Release both references even when the pointers
     * are equal, or the promoted object keeps the extra one forever. */
    ScrDyn *override = r->headers_override;
    ScrDyn *view = r->headers_view;
    r->headers_override = NULL;
    r->headers_view = NULL;
    if (override != NULL) scr_dyn_release(override);
    if (view != NULL) scr_dyn_release(view);
    return;
  }
  /* Link the replacement first and release the unlinked old value: a
   * release can run a collection, and an aliased old value (the promoted
   * view in both slots) must not be traced while its reference is going. */
  ScrDyn *old = r->headers_override;
  r->headers_override = scr_dyn_retain(value);
  if (old != NULL) scr_dyn_release(old);
}

static ScrDyn *scr_http_req_headers_view_build(ScrHttpReq *r);
static bool scr_http_req_headers_assigned(ScrHttpReq *r);

/* `req.headers[name] = value`: Node mutates the headers object itself, so
 * the write lands in the object every later read answers (a new name
 * appends; an existing one keeps its position). With no assigned object
 * the parsed view is promoted to be that object. */
bool scr_http_req_set_header_name(ScrHttpReq *r, ScrStr *name /*borrowed*/,
                                  ScrDyn *value /*borrowed*/) {
  /* Node writes through to the headers object itself: a later read of the
   * object (and every alias of it) answers the written member. With no
   * assigned object the parsed headers become that object first. */
  ScrDyn *obj;
  if (scr_http_req_headers_assigned(r)) {
    obj = r->headers_override;
  } else {
    ScrDyn *view = scr_http_req_headers_view_build(r); /* +1 */
    r->headers_override = scr_dyn_retain(view);
    scr_dyn_release(view);
    obj = r->headers_override;
  }
  /* A checked-dynamic object is mutated in place, and a record's capsule
   * stores a declared field in place (its checked view commits any other
   * member back into the record), so the assigned object never detaches.
   * Every other kind is Node's strict-mode TypeError. The object is held
   * across the write: a setter it runs through a typed override can
   * replace the message's headers and drop the last other reference. */
  ScrDyn *kept = scr_dyn_retain(obj);
  scr_dyn_key_set(obj, name, value);
  scr_dyn_release(kept);
  return true;
}

/* Node 24's req.headers is a prototype ACCESSOR: its getter answers the
 * parsed headers again when the stored value is null or undefined, and the
 * stored value otherwise (a number or string sticks, as Node keeps it). */
static bool scr_http_req_headers_assigned(ScrHttpReq *r) {
  return r->headers_override != NULL && r->headers_override->kind != SCR_DYN_NULL &&
         r->headers_override->kind != SCR_DYN_UNDEF;
}

bool scr_http_req_has_headers_override(ScrHttpReq *r) {
  return scr_http_req_headers_assigned(r);
}

ScrDyn *scr_http_req_headers_override(ScrHttpReq *r) {
  return scr_http_req_headers_assigned(r) ? scr_dyn_retain(r->headers_override)
                                          : scr_dyn_undefined();
}

/* Case-insensitive equality of HTTP field names. Incoming names happen to
 * be lowercased already; outgoing names retain the spelling of the setter. */
/* Incoming reads: the parsed names are stored lowercased, and Node's headers
 * object is a plain object, so a lookup finds a member only under the exact
 * (lowercase) key — `req.headers["Host"]` is undefined there and here. */
static bool scr_http_name_eq_exact(const ScrStr *lower, const ScrStr *name) {
  return lower->len == name->len && memcmp(lower->data, name->data, name->len) == 0;
}

/* Outgoing operations (getHeader/hasHeader/removeHeader and setHeader's
 * override) are case-insensitive in Node, whatever the stored casing. */
static bool scr_http_name_eq(const ScrStr *stored, const ScrStr *name) {
  if (stored->len != name->len) return false;
  for (size_t j = 0; j < name->len; j++) {
    if (tolower((unsigned char)stored->data[j]) != tolower((unsigned char)name->data[j]))
      return false;
  }
  return true;
}

static bool scr_http_trailer_single_value(const ScrStr *name);

/* The value Node's IncomingMessage stores for names[index]'s field
 * (_addHeaderLine): repeated fields join with ", " ("; " for cookie),
 * except that the single-value fields (host, content-type, ...) keep the
 * first unless joinDuplicateHeaders is set. set-cookie joins with ", " in
 * this string form; its array form is scr_http_req_header_list. Always
 * +1. */
static ScrStr *scr_http_field_value(ScrStr *const *names, ScrStr *const *values, size_t count,
                                    size_t index, bool join_dup) {
  const ScrStr *name = names[index];
  if (!join_dup && scr_http_trailer_single_value(name)) return scr_str_retain(values[index]);
  size_t total = 0, n = 0;
  for (size_t i = 0; i < count; i++) {
    if (!scr_http_name_eq_exact(names[i], name)) continue;
    total += values[i]->len;
    n++;
  }
  if (n == 1) return scr_str_retain(values[index]);
  bool cookie = name->len == 6 && memcmp(name->data, "cookie", 6) == 0;
  const char *sep = cookie ? "; " : ", ";
  char *buf = malloc(total + (n - 1) * 2);
  if (!buf) scr_http_oom();
  size_t off = 0;
  for (size_t i = 0; i < count; i++) {
    if (!scr_http_name_eq_exact(names[i], name)) continue;
    if (off) {
      memcpy(buf + off, sep, 2);
      off += 2;
    }
    memcpy(buf + off, values[i]->data, values[i]->len);
    off += values[i]->len;
  }
  ScrStr *value = scr_str_new(buf, off);
  free(buf);
  return value;
}

/* How many of the parsed lines the headers snapshot exposes. Always
 * r->nheaders except on a client response whose head ran past
 * request.maxHeadersCount: Node's parser consumes every line (rawHeaders
 * and the body framing see them) but stops adding to `headers` there. */
static size_t scr_http_req_visible(const ScrHttpReq *r) {
  return r->headers_truncated ? r->nheaders_visible : r->nheaders;
}

/* The snapshot pairs behind `{ ...req.headers }` (the record-building
 * helper's feed): [lowercased name, value, ...] in arrival order — the
 * same keys the per-name reads answer: each name once, at its first
 * position, with scr_http_field_value's value. Always a fresh +1 array. */
ScrArr *scr_http_req_header_pairs(ScrHttpReq *r) {
  size_t visible = scr_http_req_visible(r);
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, visible * 2);
  for (size_t i = 0; i < visible; i++) {
    bool seen = false;
    for (size_t k = 0; k < i && !seen; k++) seen = scr_http_name_eq_exact(r->hnames[k], r->hnames[i]);
    if (seen) continue;
    scr_arr_push_ref(out, scr_str_retain(r->hnames[i]));
    scr_arr_push_ref(out, scr_http_field_value(r->hnames, r->hvalues, visible, i, r->join_dup));
  }
  return out;
}

/* Every header line as [lowercased name, value, ...] in arrival order,
 * repeated names included: the fetch Response's Headers feed. Always a
 * fresh +1 array. */
ScrArr *scr_http_req_header_lines(ScrHttpReq *r) {
  size_t visible = scr_http_req_visible(r);
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, visible * 2);
  for (size_t i = 0; i < visible; i++) {
    scr_arr_push_ref(out, scr_str_retain(r->hnames[i]));
    scr_arr_push_ref(out, scr_str_retain(r->hvalues[i]));
  }
  return out;
}

/* req.rawHeaders: [name, value, name, value, ...] in arrival order, names
 * in their ORIGINAL case (Node's shape). Always a fresh +1 array. */
ScrArr *scr_http_req_raw_headers(ScrHttpReq *r) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, r->nheaders * 2);
  for (size_t i = 0; i < r->nheaders; i++) {
    scr_arr_push_ref(out, scr_str_retain(r->hnames_raw[i]));
    scr_arr_push_ref(out, scr_str_retain(r->hvalues[i]));
  }
  return out;
}

static ScrArr *scr_http_req_distinct_values(ScrStr *const *names, ScrStr *const *values,
                                            size_t count, ScrStr *name) {
  ScrArr *out = NULL;
  for (size_t i = 0; i < count; i++) {
    if (!scr_http_name_eq_exact(names[i], name)) continue;
    if (!out) out = scr_arr_new(SCR_ELEM_STR, count);
    scr_arr_push_ref(out, scr_str_retain(values[i]));
  }
  return out;
}

ScrArr *scr_http_req_header_values(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  return scr_http_req_distinct_values(r->hnames, r->hvalues, scr_http_req_visible(r), name);
}

/* Every value of a header in arrival order, as Node stores set-cookie:
 * a fresh +1 array, empty when the header is absent. */
ScrArr *scr_http_req_header_list(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  if (r->headers_view != NULL) {
    ScrDyn *value = scr_dyn_obj_get(r->headers_view, name->data, name->len);
    ScrArr *out = scr_arr_new(SCR_ELEM_STR,
                              value != NULL && value->kind == SCR_DYN_ARR ? value->v.arr.len : 0);
    if (value != NULL && value->kind == SCR_DYN_ARR) {
      for (size_t i = 0; i < value->v.arr.len; i++) {
        ScrDyn *item = value->v.arr.items[i];
        if (item->kind == SCR_DYN_STR) scr_arr_push_ref(out, scr_str_retain(item->v.str));
      }
    }
    return out;
  }
  ScrArr *out = scr_http_req_header_values(r, name);
  return out ? out : scr_arr_new(SCR_ELEM_STR, 0);
}

/* `req.headers["set-cookie"]` answering the live member: the array a program
 * assigned (so in-place edits are visible), the parsed values as a fresh
 * array, or undefined. */
ScrDyn *scr_http_req_header_list_value(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  if (r->headers_view != NULL) {
    ScrDyn *value = scr_dyn_obj_get(r->headers_view, name->data, name->len);
    return value != NULL ? scr_dyn_retain(value) : scr_dyn_retain(scr_dyn_undefined());
  }
  /* The first set-cookie read promotes the parsed lines into the live
   * headers object, so every later read answers that one array (Node keeps
   * it on the object); an absent header stays the undefined value. */
  ScrDyn *view = scr_http_req_headers_view_build(r); /* +1 */
  ScrDyn *value = scr_dyn_obj_get(view, name->data, name->len);
  ScrDyn *out = value != NULL ? scr_dyn_retain(value) : scr_dyn_retain(scr_dyn_undefined());
  scr_dyn_release(view);
  return out;
}

ScrArr *scr_http_req_trailer_values(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  return r->ended ? scr_http_req_distinct_values(r->tnames, r->tvalues, r->ntrailers, name) : NULL;
}

/* Trailers become visible only once the body reaches its natural end.
 * Node keeps the first value of these single-value field names and joins
 * other repeated fields (scr_http_field_value), in headers and trailers
 * alike. */
static bool scr_http_trailer_single_value(const ScrStr *name) {
  static const char *const names[] = { "age", "authorization", "content-length",
    "content-type", "etag", "expires", "from", "host", "if-modified-since",
    "if-unmodified-since", "last-modified", "location", "max-forwards",
    "proxy-authorization", "referer", "retry-after", "server", "user-agent", NULL };
  for (size_t i = 0; names[i]; i++) {
    if (name->len == strlen(names[i]) && memcmp(name->data, names[i], name->len) == 0) return true;
  }
  return false;
}

static ScrStr *scr_http_req_trailer_at(ScrHttpReq *r, size_t index) {
  return scr_http_field_value(r->tnames, r->tvalues, r->ntrailers, index, false);
}

ScrStr *scr_http_req_trailer(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  if (!r->ended) return NULL;
  for (size_t i = 0; i < r->ntrailers; i++) {
    if (scr_http_name_eq_exact(r->tnames[i], name)) return scr_http_req_trailer_at(r, i);
  }
  return NULL;
}

ScrArr *scr_http_req_trailer_pairs(ScrHttpReq *r) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, r->ended ? r->ntrailers * 2 : 0);
  if (!r->ended) return out;
  for (size_t i = 0; i < r->ntrailers; i++) {
    bool seen = false;
    for (size_t j = 0; j < i && !seen; j++) seen = scr_http_name_eq_exact(r->tnames[j], r->tnames[i]);
    if (seen) continue;
    scr_arr_push_ref(out, scr_str_retain(r->tnames[i]));
    scr_arr_push_ref(out, scr_http_req_trailer_at(r, i));
  }
  return out;
}

ScrArr *scr_http_req_raw_trailers(ScrHttpReq *r) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, r->ended ? r->ntrailers * 2 : 0);
  if (!r->ended) return out;
  for (size_t i = 0; i < r->ntrailers; i++) {
    scr_arr_push_ref(out, scr_str_retain(r->tnames_raw[i]));
    scr_arr_push_ref(out, scr_str_retain(r->tvalues[i]));
  }
  return out;
}

/* res.statusMessage: the reason phrase on client responses (+1, "" when
 * the status line carried none); NULL on server requests — the
 * compiler's undefined arm, the statusCode split. */
ScrStr *scr_http_req_status_message(ScrHttpReq *r) {
  return r->status_msg ? scr_str_retain(r->status_msg) : NULL;
}

/* Header lookup by (case-insensitively matched) name: +1 value, or NULL —
 * the compiler's undefined arm, exactly process.envGet's contract. */
/* `req.headers[name]` answering the live member itself: the string a
 * program stored, the string[] of a repeated name or a program's array
 * write, or NULL for an absent member. The parsed path answers the same
 * joined string the string read does. */
ScrDyn *scr_http_req_header_value(ScrHttpReq *r, ScrStr *name /*borrowed*/) {
  /* The headers object stores set-cookie as the array of every line, so a
   * per-name read answers that array under any spelling; a computed key
   * reaches this entry rather than the literal-key list lowering. */
  if (name->len == sizeof "set-cookie" - 1 &&
      memcmp(name->data, "set-cookie", sizeof "set-cookie" - 1) == 0)
    return scr_http_req_header_list_value(r, name);
  if (r->headers_view != NULL) {
    ScrDyn *value = scr_dyn_obj_get(r->headers_view, name->data, name->len);
    return value != NULL ? scr_dyn_retain(value) : scr_dyn_retain(scr_dyn_undefined());
  }
  ScrStr *s = scr_http_req_header(r, name); /* +1 or NULL */
  if (s == NULL) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *out = scr_dyn_new_str(s);
  scr_str_release(s);
  return out;
}

ScrStr *scr_http_req_header(ScrHttpReq *r, ScrStr *name) {
  /* Once the program holds the headers OBJECT (req.headers, or a write
   * through it), the object is Node's source of truth: reads answer its
   * members, including writes and deletes made through any alias. */
  if (r->headers_view != NULL) {
    ScrDyn *value = scr_dyn_obj_get(r->headers_view, name->data, name->len);
    if (value != NULL && value->kind == SCR_DYN_STR) return scr_str_retain(value->v.str);
    return NULL;
  }
  size_t visible = scr_http_req_visible(r);
  for (size_t i = 0; i < visible; i++) {
    if (scr_http_name_eq_exact(r->hnames[i], name))
      return scr_http_field_value(r->hnames, r->hvalues, visible, i, r->join_dup);
  }
  return NULL;
}

/* req.pipe(dest) — the proxy legs: an IncomingMessage body streams into
 * a ServerResponse, a ClientRequest, or a raw socket (chunk-for-chunk, no
 * backpressure — divergence 54's stream model); the body's natural end
 * ends the destination, Node's pipe default. A body that already ended
 * ends the destination NOW (nothing more will flow). */
static void scr_http_req_consume(ScrHttpReq *r);
static void scr_http_req_pipe_flow(ScrHttpReq *r);

void scr_http_req_pipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/) {
  if (r->ended) {
    scr_http_res_end(dst);
    return;
  }
  if (r->pipe_res) scr_http_res_release(r->pipe_res);
  r->pipe_res = scr_http_res_retain(dst);
  scr_http_req_pipe_flow(r);
}

/* socket.pipe(res) — the extended-CONNECT bridge leg: a native reader on
 * the SOURCE socket turns raw chunks into response body writes (the
 * response's own framing applies) and EOF into res.end(), pipe's
 * default. The ctx owns the response (+1, released with the socket's
 * native-reader teardown); errors/closes need no handling here — the
 * caller registers its own socket listeners (the portless cleanup). */
typedef struct {
  ScrHttpRes *res; /* +1 */
} ScrSockResPipe;

static void scr_http_sock_res_data(void *ctx, const char *buf, size_t n) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
  if (n > 0) memcpy(chunk->data, buf, n);
  scr_http_res_write_bytes(p->res, chunk);
  scr_bytes_release(chunk);
}

static void scr_http_sock_res_eof(void *ctx) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  scr_http_res_end(p->res);
}

static void scr_http_sock_res_closed(void *ctx) { (void)ctx; }

static void scr_http_sock_res_free(void *ctx) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  scr_http_res_release(p->res);
  free(p);
}

void scr_http_sock_pipe_res(ScrNetSocket *src, ScrHttpRes *dst /*borrowed*/) {
  ScrSockResPipe *p = calloc(1, sizeof *p);
  if (!p) scr_http_oom();
  p->res = scr_http_res_retain(dst);
  scr_net_sock_set_native_reader(src, &scr_http_sock_res_data, &scr_http_sock_res_eof,
                                  &scr_http_sock_res_closed, p, &scr_http_sock_res_free);
}

void scr_http_req_pipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/) {
  if (r->ended) {
    scr_http_client_end(dst);
    return;
  }
  if (r->pipe_client) scr_http_client_release(r->pipe_client);
  r->pipe_client = scr_http_client_retain(dst);
  scr_http_req_pipe_flow(r);
}

void scr_http_req_pipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/) {
  if (r->ended) {
    scr_net_sock_end(dst);
    return;
  }
  if (r->pipe_sock) scr_net_sock_release(r->pipe_sock);
  r->pipe_sock = scr_net_sock_retain(dst);
  scr_http_req_pipe_flow(r);
}

void scr_http_req_on_data(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once) {
  if (r->ended) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->data_ls, cb, (void *)fn, once);
  scr_http_req_consume(r);
}

void scr_http_req_on_end(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->ended) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->end_ls, cb, NULL, once);
}

double scr_http_req_status(ScrHttpReq *r) { return (double)r->status; }

ScrNetSocket *scr_http_req_socket(ScrHttpReq *r) {
  /* +1; a NULL socket cannot reach the program (every req is built over
   * a live connection), but stay defensive for the emitter's contract */
  return r->sock ? scr_net_sock_retain(r->sock) : NULL;
}

/* the deferred-emit queue lives below (the proto sweep) — resume()'s
 * drain rides it; the parser's deliver and the cork flush live below
 * their callers too */
static void scr_http_emit_push(int kind, void *h /*moves +1*/);
static void scr_http_req_mark_destroyed(ScrHttpReq *r);
static void scr_http_req_teardown_transport(ScrHttpReq *r);
static void scr_http_body_iter_fail(ScrHttpReq *r);
static void scr_http_req_deliver(ScrHttpReq *r, const char *data, size_t n);
static void scr_http_res_cork_flush(ScrHttpRes *r);
static void scr_http_res_drop_finish_box(ScrHttpRes *res);
static void scr_http_res_drop_waiters(ScrHttpRes *res);
static void scr_http_res_drop_box(ScrBox **slot);
static void *scr_http_ptr_keep_v(void *p);
static void scr_http_ptr_drop_v(void *p);
#define SCR_HTTP_EMIT_REQ_DRAIN_K 6
#define SCR_HTTP_EMIT_REQ_ITER_DESTROY_K 16

static bool scr_http_req_holding(const ScrHttpReq *r) {
  return r->paused || (r->gated && !r->flowing);
}

/* IncomingMessage's readableHighWaterMark (the stream default, 64 KiB): a
 * held message buffers this many body bytes before its socket stops
 * reading. */
#define SCR_HTTP_REQ_HOLD_BYTES 65536u

/* Stops the socket's reads while an HTTP/1 message holds a full buffer, and
 * restarts them once it flows, ends or is dumped, as Node's readStop when
 * push() returns false. Server requests and client responses are both
 * readable messages: a paused response's body waits at the high-water mark
 * instead of buffering without a bound. h2 compat requests keep reading. */
static void scr_http_req_update_hold(ScrHttpReq *r) {
  bool hold = r->sock != NULL && !r->http2 && !r->ended && scr_http_req_holding(r) &&
              r->pend_len >= SCR_HTTP_REQ_HOLD_BYTES;
  if (hold == r->sock_held) return;
  r->sock_held = hold;
  scr_net_sock_hold(r->sock, hold);
}

static void scr_http_req_queue_drain(ScrHttpReq *r) {
  if (r->drain_queued) return;
  r->drain_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_REQ_DRAIN_K, scr_http_req_retain(r));
}

/* Starts (or restarts) the flow: held bytes and a deferred 'end' drain
 * through the emit queue, never the resuming stack. */
static void scr_http_req_flow(ScrHttpReq *r) {
  r->paused = false;
  r->flowing = true;
  if (r->pend_len > 0 || r->end_pending) scr_http_req_queue_drain(r);
  scr_http_req_update_hold(r);
}

/* A 'data' listener or pipe() starts the flow unless pause() stopped it,
 * like Node's `if (state.flowing !== false) this.resume()`. */
static void scr_http_req_consume(ScrHttpReq *r) {
  if (r->gated && !r->paused && !r->flowing) scr_http_req_flow(r);
}

/* A new pipe destination resumes the message even when pause() or unpipe
 * left it paused: Node's pipe switches the source back to flowing through
 * its own 'data' listener, so a destination piped after an unpipe still
 * receives the whole body. */
static void scr_http_req_pipe_flow(ScrHttpReq *r) {
  if (r->flowing && !r->paused) return;
  scr_http_req_flow(r);
}

#ifdef SCR_HTTP_SERVER_META
/* req.unpipe(dst): that destination stops receiving the body. A
 * destination the request is not piping to changes nothing, as Node's
 * unpipe ignores one it does not hold. */
/* Node pauses a readable whose last pipe destination leaves, even while a
 * 'data' listener is attached: the listener that remains or arrives later
 * reads only after resume(), as Node's flowing state requires, so body
 * bytes that arrive in between wait in the buffer instead of being lost
 * with a listener that leaves. */
static void scr_http_req_pause_without_consumer(ScrHttpReq *r) {
  if (r->pipe_res != NULL || r->pipe_client != NULL || r->pipe_sock != NULL) return;
  if (r->ended) return;
  r->paused = true;
}

void scr_http_req_unpipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/) {
  if (r->pipe_res == NULL || r->pipe_res != dst) return;
  scr_http_res_release(r->pipe_res);
  r->pipe_res = NULL;
  scr_http_req_pause_without_consumer(r);
  scr_http_req_update_hold(r);
}

void scr_http_req_unpipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/) {
  if (r->pipe_client == NULL || r->pipe_client != dst) return;
  scr_http_client_release(r->pipe_client);
  r->pipe_client = NULL;
  scr_http_req_pause_without_consumer(r);
  scr_http_req_update_hold(r);
}

void scr_http_req_unpipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/) {
  if (r->pipe_sock == NULL || r->pipe_sock != dst) return;
  scr_net_sock_release(r->pipe_sock);
  r->pipe_sock = NULL;
  scr_http_req_pause_without_consumer(r);
  scr_http_req_update_hold(r);
}
#endif

/* resume(): releases what pause() or the initial paused state held. */
void scr_http_req_resume(ScrHttpReq *r) {
  if (!scr_http_req_holding(r)) {
    /* Node's resume() starts the flow even before a body chunk arrives (a
     * client response whose callback resumes immediately): later chunks are
     * delivered, or discarded when nothing consumes them, and 'end' fires. */
    if (r->status >= 0 && !r->ended) scr_http_req_flow(r);
    return;
  }
  scr_http_req_flow(r);
}

/* Node's resOnFinish: a request nothing consumed is dumped. Its 'data'
 * listeners are removed, held bytes are discarded and the stream flows,
 * so 'end' fires once the body is complete. */
static void scr_http_req_dump(ScrHttpReq *r) {
  scr_net_ls_drop(&r->data_ls);
  free(r->pend);
  r->pend = NULL;
  r->pend_len = r->pend_cap = 0;
  r->paused = false;
  r->flowing = true;
  scr_http_req_update_hold(r);
}

/* pause(): delivery holds until resume() (scr_http_req_deliver buffers;
 * a completed body's 'end' waits too). */
void scr_http_req_pause(ScrHttpReq *r) {
  if (!r->ended) r->paused = true;
}

/* req.setTimeout(ms[, cb]): Node registers the callback on the message,
 * then arms the socket's idle timer. An incomplete server request can
 * handle the timeout and keep its connection alive. */
void scr_http_req_set_timeout(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  if (!scr_http_timeout_valid(ms)) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (r->ended || r->destroyed || r->close_emitted || !r->sock) {
    /* the message is done — Node no-ops there (never arms, never fires) */
    if (cb) scr_closure_release(cb);
    return;
  }
  scr_net_sock_set_timeout(r->sock, ms);
  if (cb) {
    if (r->status < 0 && !r->h2_stream) scr_net_ls_add(&r->timeout_ls, cb, NULL, false);
    else scr_net_sock_on_timeout(r->sock, cb, true);
  }
}

void scr_http_req_set_timeout_plain(ScrHttpReq *r, double ms) {
  scr_http_req_set_timeout(r, ms, NULL);
}

/* ── for-await over an IncomingMessage ─────────────────────────────────
 * The body is a push stream (data/end listeners), while the compiled
 * `for await (const chunk of req)` consumes a Readable's pull protocol.
 * A bridge Readable is created on demand: the request pushes each body
 * chunk into it, a full bridge pauses the request until the bridge's
 * _read asks for more, and the body's end closes it. The bridge holds
 * the request (+1), so the request outlives the bridge; the request
 * keeps only a borrowed pointer, which the bridge's destroy clears. */
#ifdef SCR_HTTP_BODY_ITER
struct ScrHttpBodyBridge {
  int rc;
  ScrHttpReq *req;   /* +1 */
  ScrStream *stream; /* borrowed while the bridge lives */
  bool destroyed;
};

static ScrHttpBodyBridge *scr_http_body_bridge_retain(ScrHttpBodyBridge *b) {
  b->rc++;
  return b;
}

static void scr_http_body_bridge_release(ScrHttpBodyBridge *b) {
  if (--b->rc > 0) return;
  if (b->req != NULL) scr_http_req_release(b->req);
  free(b);
}

static void *scr_http_body_bridge_retain_v(void *p) { return scr_http_body_bridge_retain(p); }
static void scr_http_body_bridge_release_v(void *p) { scr_http_body_bridge_release(p); }

/* The bridge Readable's _read: the consumer drained below the high-water
 * mark, so a paused request delivers its held body again. */
static void scr_http_body_bridge_read_inv(ScrClosure *cb, ScrStream *s, double size) {
  (void)s;
  (void)size;
  ScrHttpBodyBridge *b = scr_box_get_ref(cb->caps[0]);
  if (b->req != NULL && !b->destroyed) scr_http_req_resume(b->req);
  scr_http_body_bridge_release(b);
}

/* Whether an error carries `code`. */
static bool scr_http_error_code_is(const ScrError *err, const char *code) {
  size_t len = strlen(code);
  return err->code != NULL && err->code->len == len && memcmp(err->code->data, code, len) == 0;
}

/* Node's ConnResetException for a message the peer tore down ("aborted",
 * code ECONNRESET): the error an IncomingMessage is destroyed with, which
 * its async iterator rejects with instead of reaching the end. */
static ScrError *scr_http_req_aborted_error(void) {
  ScrStr *text = scr_str_new("aborted", 7);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
  scr_str_release(text);
  scr_error_set_code(err, "ECONNRESET");
  return err;
}

/* A message the program itself destroyed: its stream is destroyed without an
 * error before the end, which Node's async iterator reports as the eos
 * premature close. */
static ScrError *scr_http_req_premature_close_error(void) {
  ScrStr *text = scr_str_new("Premature close", 15);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
  scr_str_release(text);
  scr_error_set_code(err, "ERR_STREAM_PREMATURE_CLOSE");
  return err;
}

/* The error a torn-down message's iterator rejects with. A program that
 * destroyed the message with an error hands that error to the iterator, as
 * Node's stream destroy does (the same Error value, code included); a
 * destroy without one is the eos premature close, and a peer teardown is
 * the ConnResetException. The caller owns the reference. */
static ScrError *scr_http_req_abort_error(ScrHttpReq *r) {
  if (!r->local_destroy) return scr_http_req_aborted_error();
  if (r->destroy_error != NULL) return scr_error_retain(r->destroy_error);
  return scr_http_req_premature_close_error();
}

/* Settle the for-await bridge with that error: a held body is dropped (Node
 * discards a destroyed message's buffer) and a parked or later next()
 * rejects. The error always reaches the iterator, so it must not also be an
 * unhandled 'error' event on the bridge. */
static void scr_http_body_bridge_fail(ScrHttpBodyBridge *b /*borrowed*/, const ScrHttpReq *r) {
  if (b == NULL || b->stream == NULL || b->destroyed) return;
  ScrStream *s = b->stream;
  scr_stream_next_error_consumed(s);
  ScrError *err = scr_http_req_abort_error(r);
  scr_stream_release(scr_stream_destroy(s, err));
  scr_error_release(err);
}

/* The bridge Readable's _destroy: detach from the request. A completed
 * iteration and an early break both land here. An early break is the
 * iterator's close (AbortError): Node's iterator return destroys the
 * IncomingMessage, which destroys its socket, so the request goes with it.
 * A completed body is left to the response's own teardown. */
static void scr_http_body_bridge_destroy_inv(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  bool iterator_closed = err != NULL && scr_http_error_code_is(err, "ABORT_ERR");
  ScrHttpBodyBridge *b = scr_box_get_ref(cb->caps[0]);
  if (!b->destroyed) {
    b->destroyed = true;
    b->stream = NULL;
    if (b->req != NULL) {
      ScrHttpReq *req = b->req;
      b->req = NULL;
      if (req->body_bridge == b) req->body_bridge = NULL;
      if (iterator_closed && !req->destroyed) {
        /* The flags and 'aborted' are Node's synchronous destroy() state;
         * the transport closes a pass later. */
        scr_http_req_mark_destroyed(req);
        scr_http_emit_push(SCR_HTTP_EMIT_REQ_ITER_DESTROY_K, scr_http_req_retain(req));
      }
      scr_http_req_release(req);
    }
  }
  scr_http_body_bridge_release(b);
  /* a native _destroy answers its callback: the error/close ticks settle a
   * parked iterator and report the destroyed state. destroy_done owns the
   * error it is handed. */
  scr_stream_destroy_done(s, err ? scr_error_retain(err) : NULL);
}

static ScrClosure *scr_http_body_bridge_closure(void *fn) {
  ScrClosure *c = scr_closure_new(fn, 1);
  c->caps[0] = scr_box_new_obj(scr_http_body_bridge_retain_v, scr_http_body_bridge_release_v, NULL);
  return c;
}

/* req.setEncoding while the body iterator is live: the bridge's decoder
 * switches with the message's, as Node's readable does (bytes it already
 * buffered decode with the new encoding). */
static void scr_http_req_bridge_encoding(ScrHttpReq *r) {
  if (r->body_bridge == NULL || r->body_bridge->stream == NULL) return;
  scr_stream_release(scr_stream_set_encoding(r->body_bridge->stream, r->encoding));
}

/* req[Symbol.asyncIterator](): the Readable the compiled for-await loop
 * consumes. The first call creates the bridge and starts the body flow;
 * a request whose body already completed answers an ended Readable. */
ScrStream *scr_http_req_body_stream(ScrHttpReq *r) {
  if (r->body_bridge != NULL) return scr_stream_retain(r->body_bridge->stream);
  ScrHttpBodyBridge *b = calloc(1, sizeof *b);
  if (!b) scr_http_oom();
  b->req = scr_http_req_retain(r);
  ScrClosure *read = scr_http_body_bridge_closure((void *)&scr_http_body_bridge_read_inv);
  ScrClosure *destroy = scr_http_body_bridge_closure((void *)&scr_http_body_bridge_destroy_inv);
  scr_box_set_ref(read->caps[0], scr_http_body_bridge_retain(b));
  scr_box_set_ref(destroy->caps[0], scr_http_body_bridge_retain(b));
  ScrStream *s = scr_stream_new_readable(-1, true, false, read,
                                         (ScrStreamReadInv)&scr_http_body_bridge_read_inv, destroy,
                                         (ScrStreamErrInv)&scr_http_body_bridge_destroy_inv);
  b->stream = s;
  r->body_bridge = b;
  if (r->encoding != NULL) {
    /* setEncoding('utf8'): the iterator's chunks are strings, Node's
     * readable's encoded mode (setEncoding answers the receiver +1) */
    ScrStream *chained = scr_stream_set_encoding(s, r->encoding);
    scr_stream_release(chained);
  }
  if (r->aborted) {
    /* The message was torn down before its body completed; Node discards the
     * bytes it held. The iterator settles as the message's stream does: an
     * h2 compat request whose stream reset or whose session went away
     * completes, while an HTTP/1 message destroyed by the peer rejects with
     * "aborted" (ECONNRESET) and one the program destroyed itself with the
     * stream's premature close. */
    free(r->pend);
    r->pend = NULL;
    r->pend_len = r->pend_cap = 0;
    r->end_pending = false;
    if (r->http2 && !r->local_destroy) {
      scr_stream_push_null(s);
    } else {
      scr_http_body_bridge_fail(b, r);
    }
  } else if (r->pend_len > 0 || r->end_pending) {
    /* The body bytes are held for a consumer, and the response may already
     * have closed: hand the held body to the iterator, as Node yields the
     * buffered chunks, instead of ending it empty. */
    scr_http_req_flow(r);
  } else if (r->h2_stream != NULL && r->local_destroy && !r->ended) {
    /* The program destroyed the request before its body ended: Node's
     * reader rejects with the stream's premature close, never a clean end. */
    free(r->pend);
    r->pend = NULL;
    r->pend_len = r->pend_cap = 0;
    r->end_pending = false;
    scr_http_body_bridge_fail(b, r);
  } else if (r->ended || r->destroyed || r->close_emitted) {
    scr_stream_push_null(s);
  } else {
    scr_http_req_consume(r);
  }
  /* the constructor's +1 is the caller's reference; the bridge keeps only a
   * borrowed pointer */
  return s;
}

/* The request's own paths drive the bridge through these. */
static bool scr_http_body_iter_push(ScrHttpReq *r, ScrBytes *chunk) {
  if (r->body_bridge == NULL || r->body_bridge->stream == NULL) return true;
  /* a full Readable pauses the request, and the bridge's _read resumes it
   * once the consumer drained. An encoded bridge (req.setEncoding) decodes
   * the bytes itself, so a multi-byte character split across body slices
   * stays whole. */
  return scr_stream_push(r->body_bridge->stream, chunk);
}

static void scr_http_body_iter_finish(ScrHttpReq *r, bool fire) {
  if (r->body_bridge == NULL || r->body_bridge->stream == NULL) return;
  if (!fire && r->aborted) {
    /* The body never completed: Node's IncomingMessage was destroyed (a
     * peer teardown with "aborted"/ECONNRESET, the program's own destroy()
     * with the stream's premature close), so the iterator rejects instead of
     * reading a clean EOF, and bytes still held for it are dropped. */
    scr_http_body_bridge_fail(r->body_bridge, r);
  } else {
    scr_stream_push_null(r->body_bridge->stream);
  }
}

static void scr_http_body_iter_end(ScrHttpReq *r) {
  if (r->body_bridge == NULL || r->body_bridge->stream == NULL) return;
  if (r->body_bridge->destroyed) return;
  scr_stream_push_null(r->body_bridge->stream);
}

static void scr_http_body_iter_premature_close(ScrHttpReq *r) {
  ScrHttpBodyBridge *b = r->body_bridge;
  if (b == NULL || b->stream == NULL || b->destroyed || r->ended) return;
  scr_stream_next_error_consumed(b->stream);
  ScrError *err = scr_http_req_premature_close_error();
  scr_stream_release(scr_stream_destroy(b->stream, err));
  scr_error_release(err);
}

static void scr_http_body_iter_fail(ScrHttpReq *r) {
  scr_http_body_bridge_fail(r->body_bridge, r);
}
#else
/* This build's program cannot reach an IncomingMessage's
 * Symbol.asyncIterator (no http.reqBodyStream fact), so the bridge never
 * exists and the request's paths skip it. Keeping the stream unit off this
 * build's link line is what the split is for. */
static bool scr_http_body_iter_push(ScrHttpReq *r, ScrBytes *chunk) {
  (void)r;
  (void)chunk;
  return true;
}
static void scr_http_body_iter_finish(ScrHttpReq *r, bool fire) {
  (void)r;
  (void)fire;
}
static void scr_http_body_iter_end(ScrHttpReq *r) { (void)r; }
static void scr_http_body_iter_premature_close(ScrHttpReq *r) { (void)r; }
static void scr_http_body_iter_fail(ScrHttpReq *r) { (void)r; }
#endif

bool scr_http_req_destroyed_flag(ScrHttpReq *r) { return r->destroyed; }
bool scr_http_req_readable(ScrHttpReq *r) { return !r->ended && !r->destroyed; }

/* destroy(): tears the underlying connection down NOW; the teardown
 * events flow through the socket's native hooks like a peer close. */
static void scr_http_queue_req_close(ScrHttpReq *req);

/* The synchronous half of destroy(): the flags, the 'aborted' event and the
 * signal, which Node reports before destroy() returns. The transport goes
 * separately, so a caller can close it a pass later (the iterator's early
 * return lets the response's end() run first). */
static void scr_http_req_mark_destroyed(ScrHttpReq *r) {
  if (r->destroyed) return;
  r->destroyed = true;
  /* Node's _destroy: an unfinished message is reported 'aborted' and has
   * its signal aborted before destroy() returns, in that order — the
   * 'aborted' listeners run with the signal still unaborted, then the
   * signal's abort listeners run. */
  /* An h2 compatibility request's local destroy is Node's stream destroy:
   * it reports no 'aborted' (that event belongs to a connection or stream
   * that died under the message), so only the HTTP/1 path marks and fires
   * it here. */
  if (r->h2_stream == NULL && (!r->received || !r->ended)) {
    if (!r->aborted) {
      r->aborted = true;
      scr_net_fire0_this(&r->aborted_ls, r, SCR_DYNH_HTTP_REQ);
      scr_net_ls_drop(&r->aborted_ls);
    }
    scr_http_req_abort_signal(r);
  }
}

static void scr_http_client_queue_close(struct ScrHttpClientReq *c);

/* The transport half: the h2 stream or the socket, whichever backs the
 * message. */
static void scr_http_req_teardown_transport(ScrHttpReq *r) {
  if (r->h2_stream != NULL) {
    /* Node's compat request reports 'close' for the destroyed message after
     * the stream reset (and 'error' before it when destroy carried one; that
     * emit is queued by the caller). */
    scr_http_h2_ops->destroy(r->h2_stream);
    scr_http_queue_req_close(r);
    return;
  }
  /* A response whose held body completed parked the exchange's closes
   * (close_after_end/close_client) for the drain that would fire 'end'.
   * Destroying the message releases them now, through the response's own
   * back-reference: once the socket is back in the agent's pool it no
   * longer names the client, so the socket-teardown path cannot. */
  if (r->close_after_end || r->close_client != NULL) {
    r->close_after_end = false;
    ScrHttpClientReq *held = r->close_client;
    r->close_client = NULL;
    if (held != NULL) {
      scr_http_client_queue_close(held);
      scr_http_client_release(held);
    }
  }
  /* Node's order for a destroyed request: 'aborted', then the request's
   * 'close', and the response's close after it — the request's close is
   * queued here, before the socket teardown queues the response's. */
  scr_http_queue_req_close(r);
  if (r->sock) scr_net_sock_destroy(r->sock);
}

void scr_http_req_destroy(ScrHttpReq *r) {
  /* Abort listeners run user code: hold the request across the abort and the
   * teardown so a listener that destroys the connection cannot free it while
   * this call still reads its fields. */
  scr_http_req_retain(r);
  r->local_destroy = true;
  scr_http_req_mark_destroyed(r);
  scr_http_req_teardown_transport(r);
  scr_http_req_release(r);
}

void scr_http_req_on_error(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->err_ls, cb, (void *)fn, once);
}

void scr_http_req_on_close(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->close_ls, cb, NULL, once);
}

/* req.on('aborted'): the connection (or the h2 stream) closed before the
 * response finished. */
void scr_http_req_on_aborted(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted || r->aborted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->aborted_ls, cb, NULL, once);
}

#ifdef SCR_HTTP_SERVER_META
/* The list an SCR_HTTP_REQ_OFF_* kind names; NULL for a kind this message
 * does not have. */
static ScrNetLs *scr_http_req_event_list(ScrHttpReq *r, double kind) {
  switch ((int)kind) {
  case SCR_HTTP_REQ_OFF_DATA: return &r->data_ls;
  case SCR_HTTP_REQ_OFF_END: return &r->end_ls;
  case SCR_HTTP_REQ_OFF_ERROR: return &r->err_ls;
  case SCR_HTTP_REQ_OFF_CLOSE: return &r->close_ls;
  case SCR_HTTP_REQ_OFF_ABORTED: return &r->aborted_ls;
  default: return NULL;
  }
}

/* req.off(event, cb) / removeListener: the LAST listener standing for the
 * same function leaves the event's list — Node's EventEmitter removes the
 * most recently added match, so the scan runs back to front. */
void scr_http_req_off(ScrHttpReq *r, ScrClosure *cb /*borrowed*/, double kind) {
  ScrNetLs *l = scr_http_req_event_list(r, kind);
  if (l != NULL) scr_net_ls_remove_last(l, cb);
}
#endif

/* Body completion: 'end' fires, then both listener lists drop (the
 * settle-releases-listeners story — a handler closure capturing its own
 * req cannot cycle past the body). */
static void scr_http_req_flush_decoder(ScrHttpReq *r);

static void scr_http_req_finish(ScrHttpReq *r, bool fire) {
  if (r->ended) return;
  if (fire && scr_http_req_holding(r)) {
    /* a held body holds 'end' too — the drain finishes the body */
    r->end_pending = true;
    return;
  }
  r->ended = true;
  scr_http_req_update_hold(r);
  if (fire) scr_http_req_flush_decoder(r);
  scr_http_body_iter_finish(r, fire);
  r->end_consumed = fire && (r->data_ls.n > 0 || r->pipe_res || r->pipe_client || r->pipe_sock);
  if (fire) scr_net_fire0_this(&r->end_ls, r, SCR_DYNH_HTTP_REQ);
  scr_net_ls_drop(&r->data_ls);
  scr_net_ls_drop(&r->end_ls);
  /* pipes: a NATURAL end ends the destination (Node's pipe end:true
   * default); an aborted body just drops the edge — the destination's
   * own error/close story is already running */
  if (r->pipe_res) {
    if (fire) scr_http_res_end(r->pipe_res);
    scr_http_res_release(r->pipe_res);
    r->pipe_res = NULL;
  }
  if (r->pipe_client) {
    if (fire) scr_http_client_end(r->pipe_client);
    scr_http_client_release(r->pipe_client);
    r->pipe_client = NULL;
  }
  if (r->pipe_sock) {
    if (fire) scr_net_sock_end(r->pipe_sock);
    scr_net_sock_release(r->pipe_sock);
    r->pipe_sock = NULL;
  }
}

/* A pending outgoing trailer block belongs to exactly one message.
 * Repeated addTrailers calls replace it, as Node's _trailer assignment does. */
typedef struct {
  ScrStr **names, **values;
  size_t len;
} ScrHttpTrailers;

static void scr_http_trailers_clear(ScrHttpTrailers *t) {
  for (size_t i = 0; i < t->len; i++) {
    scr_str_release(t->names[i]);
    scr_str_release(t->values[i]);
  }
  free(t->names);
  free(t->values);
  t->names = t->values = NULL;
  t->len = 0;
}

/* RFC 9110 tchar, one table entry per byte. */
static const unsigned char scr_http_tchar[256] = {
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 1, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0,
    0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
};

static inline bool scr_http_token_char(unsigned char ch) { return scr_http_tchar[ch]; }

/* Whether every byte of p[0..n) is a tchar. */
static bool scr_http_token_span(const char *p, size_t n) {
  unsigned char all = 1;
  for (size_t k = 0; k < n; k++) all &= scr_http_tchar[(unsigned char)p[k]];
  return all != 0;
}

/* Whether `name` is a non-empty RFC 9110 token: Node's validateHeaderName
 * rule. The h2 field checks share it (they build their own lowercased
 * message, as Node does). */
bool scr_http_header_name_is_token(const ScrStr *name /*borrowed*/) {
  return name->len > 0 && scr_http_token_span(name->data, name->len);
}

static void scr_http_throw_invalid_header_name(ScrStr *name /*borrowed*/, ScrStr *label /*borrowed*/);

/* node:http's public validators use the same token and field-vchar rules
 * as OutgoingMessage. Strings are UTF-8 here, so the Latin-1 obs-text
 * range accepted by Node's JS regex is C2/C3 plus one continuation byte. */
void scr_http_validate_header_name(ScrStr *name /*borrowed*/, ScrStr *label /*borrowed*/) {
  if (scr_http_header_name_is_token(name)) return;
  scr_http_throw_invalid_header_name(name, label);
}

/* Node's ERR_INVALID_HTTP_TOKEN for a header name; `name` is the name's
 * string form. A NULL or empty label is "Header name". */
static void scr_http_throw_invalid_header_name(ScrStr *name /*borrowed*/, ScrStr *label /*borrowed*/) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  ScrStr *shown = label != NULL && label->len ? label : NULL;
  if (shown) {
    scr_jb_write(&b, shown->data, shown->len);
  } else {
    scr_jb_puts(&b, "Header name");
  }
  scr_jb_puts(&b, " must be a valid HTTP token [\"");
  scr_jb_write(&b, name->data, name->len);
  scr_jb_puts(&b, "\"]");
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_HTTP_TOKEN");
  scr_str_release(msg);
}

/* Node's strict header-content rule: HTAB, visible ASCII and obs-text
 * (U+0080..U+00FF, the C2/C3 lead bytes in UTF-8). */
static bool scr_http_header_text_valid(const ScrStr *s /*borrowed*/) {
  /* HTAB and visible ASCII only: one pass without branches */
  unsigned other = 0;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    other |= (unsigned)((ch < 0x20 && ch != '\t') | (ch > 0x7e));
  }
  if (other == 0) return true;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    if (ch == '\t' || (ch >= 0x20 && ch <= 0x7e)) continue;
    if ((ch == 0xc2 || ch == 0xc3) && i + 1 < s->len &&
        (unsigned char)s->data[i + 1] >= 0x80 &&
        (unsigned char)s->data[i + 1] <= 0xbf) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

static void scr_http_throw_invalid_header_char(const ScrStr *name /*borrowed*/) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Invalid character in header content [\"");
  scr_jb_write(&b, name->data, name->len);
  scr_jb_puts(&b, "\"]");
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_CHAR");
  scr_str_release(msg);
}

void scr_http_validate_header_value(ScrStr *name /*borrowed*/, const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_UNDEF) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Invalid value \"undefined\" for header \"");
    scr_jb_write(&b, name->data, name->len);
    scr_jb_putc(&b, '"');
    ScrStr *msg = scr_jb_finish(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
    scr_str_release(msg);
    return;
  }

  ScrStr *s = scr_dyn_string_coerce_js(value);
  if (!s) return; /* object coercion threw */
  bool valid = scr_http_header_text_valid(s);
  scr_str_release(s);
  if (!valid) scr_http_throw_invalid_header_char(name);
}

/* OutgoingMessage's ERR_HTTP_HEADERS_SENT once the head is committed;
 * `op` is set, append, remove or write. */
static bool scr_http_headers_unsent(bool sent, const char *op) {
  if (!sent) return true;
  char msg[80];
  int len = snprintf(msg, sizeof msg, "Cannot %s headers after they are sent to the client", op);
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)len, "ERR_HTTP_HEADERS_SENT");
  return false;
}

/* setHeader's and appendHeader's name check: ERR_INVALID_HTTP_TOKEN with
 * the "Header name" label. */
static bool scr_http_header_name_valid(ScrStr *name /*borrowed*/) {
  bool valid = name->len > 0 && scr_http_token_span(name->data, name->len);
  if (!valid) scr_http_throw_invalid_header_name(name, NULL);
  return valid;
}

static bool scr_http_trailers_replace(ScrHttpTrailers *t, ScrArr *pairs /*borrowed*/) {
  scr_http_trailers_clear(t);
  size_t n = (size_t)scr_arr_len(pairs);
  if (n % 2 != 0) {
    static const char msg[] = "The argument 'headers' is invalid.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_VALUE");
    return false;
  }
  t->names = calloc(n / 2, sizeof *t->names);
  t->values = calloc(n / 2, sizeof *t->values);
  if (n > 0 && (!t->names || !t->values)) scr_http_oom();
  for (size_t i = 0; i < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    /* addTrailers' checks, in Node's order: the name is a token, then the
     * value holds only header content characters */
    bool valid = name->len > 0 && scr_http_token_span(name->data, name->len);
    if (!valid) {
      ScrStr *label = scr_str_new("Trailer name", 12);
      scr_http_throw_invalid_header_name(name, label);
      scr_str_release(label);
    } else if (!scr_http_header_text_valid(value)) {
      valid = false;
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "Invalid character in trailer content [\"");
      scr_jb_write(&b, name->data, name->len);
      scr_jb_puts(&b, "\"]");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_CHAR");
      scr_str_release(msg);
    }
    if (!valid) {
      scr_str_release(name);
      scr_str_release(value);
      return false;
    }
    t->names[t->len] = name;
    t->values[t->len] = value;
    t->len++;
  }
  return true;
}

/* ── the response handle ─────────────────────────────────────────────── */

struct ScrHttpRes {
  size_t rc;
  ScrAlsCtx *als; /* +1: as ScrHttpReq's */
  ScrNetSocket *sock; /* +1; writes after the connection died are no-ops */
  void *h2_stream; /* +1 through scr_http_h2_ops — set on h2 compat
                    * responses; every write path routes to frames */
  struct ScrHttpConn *conn; /* backref, no ref (conn outlives via socket ctx) */
  int status;
  ScrStr *status_msg; /* res.statusMessage / writeHead's reason phrase;
                       * NULL = the status code's default phrase */
  ScrStr **hnames; /* as-set (serialized verbatim, Node keeps the case) */
  ScrStr **hvalues;
  uint8_t *hkinds; /* SCR_HTTP_HV_*: how getHeader answers each line */
  size_t nheaders, cap_headers;
  ScrHttpTrailers trailers;
  bool head_sent;
  bool chunked;
  bool finished;
  /* Node's kOutHeaders exists once a header was set or appended: a later
   * writeHead(status, headers) merges into it; without it the writeHead
   * headers go to the wire only. */
  bool header_map_created;
  /* writableHighWaterMark as it was when the response was created: the
   * server's value (or the current default for an h2 response), kept after
   * the connection detaches. */
  double hwm;
  bool no_date; /* res.sendDate = false: suppress the implicit Date header */
  /* Node's _sent100: writeContinue() answered an Expect: 100-continue
   * request, so the final response may keep the connection alive. */
  bool sent100;
  /* removeHeader('connection' / 'content-length' / 'transfer-encoding'):
   * the head adds no such header of its own (Node's _removedConnection,
   * _removedContLen and _removedTE) unless one is set again */
  bool removed_connection, removed_content_length, removed_te;
  bool strict_content_length;
  size_t strict_bytes_written; /* Node counts UTF-8 bytes, not JS characters */
  /* A wire-only writeHead writes its framing headers to the wire without
   * storing them in the header arrays. strictContentLength reads the
   * declared Content-Length and the presence of Transfer-Encoding here. */
  bool wire_has_content_length;
  double wire_content_length;
  bool wire_has_transfer_encoding;
  bool keep_alive; /* the REQUEST's verdict; Connection: close overrides */
  /* res.shouldKeepAlive — Node's plain property: the request's verdict at
   * construction, a program's assignment replaces it as-is (0 reads back
   * 0), and a non-close Connection header sets it true (matchHeader).
   * A bool lives in the value slot; any other assigned value is kept as
   * the override handle. Absent on the h2 compat response, whose class has
   * no such property. */
  bool has_should_keep_alive;
  bool should_keep_alive_val;
  ScrDyn *should_keep_alive_obj;
  /* server.maxRequestsPerSocket counted this request as the last the
   * connection may serve: the head says Connection: close while the
   * socket stays open for the idle timeout (Node's
   * maxRequestsOnConnectionReached, which does not set _last). */
  bool max_requests_reached;
  /* server.maxRequestsPerSocket as the request was parsed (Node snapshots
   * it onto the response as _maxRequestsPerSocket): the Keep-Alive hint's
   * ", max=<value>" suffix, when `~~value > 0`. NULL when unset. */
  ScrDyn *max_requests_per_socket;
  bool destroyed; /* res.destroy()/teardown — res.destroyed (true in 'close') */
  bool unflushed; /* the socket closed before the body went out: no 'finish' */
  bool socket_detached; /* finish/close removes the response's socket view */
  bool socket_assigned; /* the parser handed the socket over after the
                         * response.created/request.start publishes, before
                         * the 'request' listeners (Node's assignSocket) */
  /* cork()/uncork(): corked counts the nesting (res.writableCorked);
   * writes while corked coalesce in cork_buf and flush as ONE write when
   * the count reaches zero (or at end()) — Node's coalescing, and the
   * h2 lane's single DATA frame. */
  int corked;
  char *cork_buf;
  size_t cork_len, cork_cap;
  bool cork_wrote; /* a write() ran while corked: the flush sends a held head */
  /* A write while corked commits the head (headersSent, Node's implicit
   * header) and holds its bytes here until the flush sends them first;
   * writeHead holds them here until the first write(), end() or
   * flushHeaders(). */
  char *held_head;
  size_t held_head_len, held_head_cap;
  /* res.req: the paired request (+1; req never points back — no cycle).
   * A `res.req = null` write clears the READ (req_cleared) — Node's
   * plain-property write. */
  ScrHttpReq *req_ref;
  bool no_body; /* HEAD request or a 1xx/204/304 status: Node's _hasBody false */
  /* Node snapshots the server's rejectNonStandardBodyWrites option onto
   * each response: a body write on a HEAD/1xx/204/304 response throws
   * ERR_HTTP_BODY_NOT_ALLOWED. */
  bool reject_body_writes;
  bool req_cleared;
  ScrNetLs close_ls, timeout_ls;
  ScrNetLs finish_ls; /* res.on('finish') — fires deferred once the body went out */
  ScrNetLs prefinish_ls; /* res.on('prefinish') — fires inside end(), once the body is written */
  /* res.on('drain'): Node's OutgoingMessage 'drain' — a write() that
   * answered false sets need_drain, and the event fires once the write
   * buffer (the corked bytes plus the socket's own) has emptied. */
  ScrNetLs drain_ls;
  bool need_drain;
  bool drain_wait;
  /* The AsyncLocalStorage context of the end() call (+1, NULL outside a
   * store) once `end_ctx_set`: 'finish', the end() callbacks and 'close'
   * after an end run in it, as Node's do. An http2 compatibility response
   * never sets it: its events follow the server stream, which has no
   * store. */
  ScrAlsCtx *end_als;
  bool end_ctx_set;
  ScrNetLs endcb_ls;  /* res.end(cb) — fires just before the 'finish' listeners */
  ScrNetLs wcb_ls;    /* res.write(chunk, cb) — fires once the bytes flushed */
  ScrNetLs wcb_pre_ls; /* write callbacks whose chunks still wait in the cork buffer */
  bool writable_finished; /* set where Node emits 'finish' (writableFinished) */
  bool finish_queued;
  bool finish_wait; /* 'finish' waits on the socket's write completion */
  /* Node finishes a response when the socket has taken ITS last byte: the
   * accepted-byte offset captured at that moment, and the connection's
   * progress list this response waits in meanwhile. */
  bool flush_target_set;
  double flush_target;
  struct ScrHttpConn *flush_conn; /* the connection's wait list this response
                                   * belongs to (survives the request drop,
                                   * which clears `conn`) */
  struct ScrHttpRes *flush_next; /* conn->flush_wait, borrowed */
  ScrBox *finish_box; /* the waiter's owner-side box; cleared when the response settles */
  ScrBox *wcb_box;    /* the write-callback waiter's box; cleared at settle */
  ScrBox *drain_box;  /* the socket-drain waiter's box; cleared at settle */
  bool wcb_queued;
  bool wcb_sock_armed; /* the socket's write-flush hook is armed for wcb_ls */
  bool close_queued;
  /* 'close' arrived while the body (and its 'finish') was still waiting on
   * the socket: it fires once 'finish' has run, Node's order. The watch (a
   * box holding this response) keeps it alive meanwhile and resolves the
   * close if the socket dies first. */
  bool close_after_finish;
  ScrBox *close_box;
  ScrClosure *close_watch; /* the watch registration, +1: unregistered when the
                            * deferral resolves so a keep-alive socket cannot
                            * accumulate one closure per completed response */
  bool close_emitted;
};

ScrHttpRes *scr_http_res_retain(ScrHttpRes *r) {
  /* NULL-tolerant like the client's adapters: an owner box's reference is
   * cleared when the response settles, and a socket callback registered
   * earlier (a drain flush, the deferred close's watch) still asks the box
   * for its response afterwards. */
  if (r == NULL) return NULL;
  if (r->rc != SIZE_MAX) r->rc++;
  return r;
}

static void scr_http_res_flush_unlink(ScrHttpRes *res);

/* As the request: the response is a collector node because a program can
 * hang a value off it that points back. The trace visits the counted
 * dynamic children only; the socket waiters, listener closures and the
 * paired request keep their conservative edges (a cycle through them stays
 * a leak, never a premature free). */
static void scr_http_res_trace_native(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrHttpRes *r = obj;
  visit(r->end_als, ctx);
  visit(r->max_requests_per_socket, ctx);
  visit(r->should_keep_alive_obj, ctx);
  visit(r->req_ref, ctx);
}

static void scr_http_res_teardown(ScrHttpRes *r, bool traced) {
  scr_als_ctx_release(r->als);
  if (traced) {
    scr_als_ctx_release(r->end_als);
    if (r->max_requests_per_socket) scr_dyn_release(r->max_requests_per_socket);
    if (r->should_keep_alive_obj != NULL) scr_dyn_release(r->should_keep_alive_obj);
    if (r->req_ref) scr_http_req_release(r->req_ref);
  }
    for (size_t i = 0; i < r->nheaders; i++) {
      scr_str_release(r->hnames[i]);
      scr_str_release(r->hvalues[i]);
    }
    free(r->hnames);
    free(r->hvalues);
    free(r->hkinds);
    scr_http_trailers_clear(&r->trailers);
    /* a waiter that outlived the response must not read it later */
    scr_http_res_drop_waiters(r);
    /* the connection's flush-wait list must not keep a freed response */
    scr_http_res_flush_unlink(r);
    scr_str_release(r->status_msg);
    scr_net_ls_drop(&r->close_ls);
    scr_net_ls_drop(&r->timeout_ls);
    scr_net_ls_drop(&r->finish_ls);
    scr_net_ls_drop(&r->prefinish_ls);
    scr_net_ls_drop(&r->drain_ls);
    scr_net_ls_drop(&r->endcb_ls);
    scr_net_ls_drop(&r->wcb_ls);
    scr_net_ls_drop(&r->wcb_pre_ls);
    free(r->cork_buf);
    free(r->held_head);
    if (r->close_watch != NULL) {
      scr_closure_release(r->close_watch);
      r->close_watch = NULL;
    }
    if (r->sock) scr_net_sock_release(r->sock);
    if (r->h2_stream) scr_http_h2_ops->release(r->h2_stream);
#ifdef SCR_RC_AUDIT
    scr_http_live--;
#endif
    scr_cyc_free(r);
}

static void scr_http_res_free(void *obj) { scr_http_res_teardown((ScrHttpRes *)obj, true); }
static void scr_http_res_gcfree(void *obj) { scr_http_res_teardown((ScrHttpRes *)obj, false); }

static ScrCycType scr_http_res_cyc_type = {
  &scr_http_res_trace_native, &scr_http_res_gcfree, SCR_CYC_KIND_NONE, 0,
};

void scr_http_res_release(ScrHttpRes *r) {
  if (!r || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) {
    scr_cyc_dead(r);
    scr_rc_destroy(r, scr_http_res_free);
  } else {
    scr_cyc_released(r);
  }
}

void *scr_http_res_retain_v(void *p) { return scr_http_res_retain((ScrHttpRes *)p); }
void scr_http_res_release_v(void *p) { scr_http_res_release((ScrHttpRes *)p); }

bool scr_http_res_headers_sent(ScrHttpRes *r) { return r->head_sent; }
bool scr_http_res_writable_ended(ScrHttpRes *r) { return r->finished; }
bool scr_http_res_send_date(ScrHttpRes *r) { return !r->no_date; }
void scr_http_res_set_send_date(ScrHttpRes *r, bool value) { r->no_date = !value; }
bool scr_http_res_strict_content_length(ScrHttpRes *r) { return r->strict_content_length; }
void scr_http_res_set_strict_content_length(ScrHttpRes *r, bool value) { r->strict_content_length = value; }
ScrHttpReq *scr_http_res_request(ScrHttpRes *r) { return scr_http_req_retain(r->req_ref); }
ScrNetSocket *scr_http_res_socket(ScrHttpRes *r) {
  return r->sock && r->socket_assigned && !r->socket_detached ? scr_net_sock_retain(r->sock)
                                                              : NULL;
}
/* HTTP/1 writableFinished turns true where 'finish' is emitted, not when
 * end() returns; the h2 compat response keeps its stream's answer. */
bool scr_http_res_writable_finished(ScrHttpRes *r) {
  return r->h2_stream != NULL ? r->finished : r->writable_finished;
}

static bool scr_http_res_has_header(ScrHttpRes *r, const char *name);

/* Node checks declared body length only while strictContentLength is true,
 * with no transfer encoding and a body-bearing response. The stored header
 * string has already passed setHeader's validation; strtod matches Node's
 * numeric conversion for the ordinary decimal Content-Length values. */
static bool scr_http_res_expected_length(ScrHttpRes *r, double *expected) {
  if (!r->strict_content_length || r->h2_stream || r->chunked ||
      (r->status >= 100 && r->status < 200) || r->status == 204 || r->status == 304 ||
      scr_http_res_has_header(r, "transfer-encoding") || r->wire_has_transfer_encoding)
    return false;
  if (r->req_ref && r->req_ref->method && r->req_ref->method->len == 4 &&
      memcmp(r->req_ref->method->data, "HEAD", 4) == 0) return false;
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->hnames[i]->len != 14) continue;
    bool match = true;
    for (size_t j = 0; j < 14; j++) {
      if (tolower((unsigned char)r->hnames[i]->data[j]) != "content-length"[j]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    *expected = strtod(r->hvalues[i]->data, NULL);
    return true;
  }
  if (r->wire_has_content_length) {
    *expected = r->wire_content_length;
    return true;
  }
  return false;
}

static void scr_http_res_length_mismatch(ScrHttpRes *r, double expected) {
  char msg[256];
  int n = snprintf(msg, sizeof msg,
    "Response body's content-length of %zu byte(s) does not match the content-length of %.15g byte(s) set in header",
    r->strict_bytes_written, expected);
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "ERR_HTTP_CONTENT_LENGTH_MISMATCH");
}

/* res.statusCode: 200 until assigned (Node's fresh-response default);
 * assignment after the head went out is inert (Node throws on the WRITE
 * paths, not the property — the sent head simply no longer changes). */
double scr_http_res_status_get(ScrHttpRes *r) { return r->status > 0 ? (double)r->status : 200; }

void scr_http_res_status_set(ScrHttpRes *r, double status) {
  if (r->head_sent) return;
  r->status = (int)status;
}

/* An unset statusMessage is undefined until the head chooses the status
 * code's default reason phrase. */
ScrStr *scr_http_res_status_msg_get(ScrHttpRes *r) {
  if (r->status_msg) return scr_str_retain(r->status_msg);
  if (!r->head_sent) return NULL;
  const char *reason = scr_http_reason(r->status > 0 ? r->status : 200);
  return scr_str_new(reason, strlen(reason));
}

void scr_http_res_status_msg_set(ScrHttpRes *r, ScrStr *msg /*borrowed*/) {
  if (r->head_sent) return;
  scr_str_release(r->status_msg);
  r->status_msg = scr_str_retain(msg);
}

/* Outgoing header values keep the type they were set with, like Node's
 * kOutHeaders entries: a string, a number (serialized as String(n)), or
 * an array (one line per element). Each line records its kind; an array
 * is its consecutive same-name LIST lines. */
enum { SCR_HTTP_HV_STR = 0, SCR_HTTP_HV_NUM = 1, SCR_HTTP_HV_LIST = 2 };
/* A bit in hkinds for a line the readable header map does not answer: the
 * headers a bare writeHead(status, headers) writes straight to the head
 * (Node keeps no map for them unless a header was set beforehand). */
#define SCR_HTTP_HV_WIRE_ONLY 0x80

/* getHeader(name)'s first line, as a string (+1), or NULL. */
ScrStr *scr_http_res_get_header(ScrHttpRes *r, ScrStr *name) {
  for (size_t i = 0; i < r->nheaders; i++) {
    if ((r->hkinds[i] & SCR_HTTP_HV_WIRE_ONLY) == 0 && scr_http_name_eq(r->hnames[i], name))
      return scr_str_retain(r->hvalues[i]);
  }
  return NULL;
}

/* The checked-dynamic value of one header line group: a number, a string,
 * or an array of the group's strings (+1). */
static bool scr_http_header_visible(const uint8_t *kinds, size_t i) {
  return kinds == NULL || (kinds[i] & SCR_HTTP_HV_WIRE_ONLY) == 0;
}

static ScrDyn *scr_http_out_value(ScrStr *const *names, ScrStr *const *values, const uint8_t *kinds,
                                  size_t count, size_t first) {
  size_t n = 0;
  for (size_t i = first; i < count; i++)
    n += scr_http_header_visible(kinds, i) && scr_http_name_eq(names[i], names[first]);
  uint8_t kind = kinds ? (uint8_t)(kinds[first] & 0x7f) : SCR_HTTP_HV_STR;
  if (n == 1 && kind == SCR_HTTP_HV_NUM) return scr_dyn_new_num(strtod(values[first]->data, NULL));
  if (n == 1 && kind == SCR_HTTP_HV_STR) return scr_dyn_new_str(values[first]);
  ScrDyn *list = scr_dyn_new_arr();
  for (size_t i = first; i < count; i++) {
    if (scr_http_header_visible(kinds, i) && scr_http_name_eq(names[i], names[first]))
      scr_dyn_arr_push(list, scr_dyn_new_str(values[i]));
  }
  return list;
}

/* getHeader(name): the value as set (case-insensitive), +1; the
 * undefined value when the header is absent. */
ScrDyn *scr_http_res_get_header_dyn(ScrHttpRes *r, ScrStr *name) {
  for (size_t i = 0; i < r->nheaders; i++) {
    if (scr_http_header_visible(r->hkinds, i) && scr_http_name_eq(r->hnames[i], name))
      return scr_http_out_value(r->hnames, r->hvalues, r->hkinds, r->nheaders, i);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Outgoing header snapshots omit the automatically serialized fields. The
 * names API lowercases keys while the raw variant preserves their casing. */
static ScrArr *scr_http_out_header_names(ScrStr **names, const uint8_t *kinds, size_t count,
                                         bool raw) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, count);
  for (size_t i = 0; i < count; i++) {
    if (!scr_http_header_visible(kinds, i)) continue;
    bool seen = false;
    for (size_t j = 0; j < i && !seen; j++)
      seen = scr_http_header_visible(kinds, j) && scr_http_name_eq(names[j], names[i]);
    if (seen) continue;
    if (raw) {
      scr_arr_push_ref(out, scr_str_retain(names[i]));
    } else {
      ScrStr *lower = scr_str_new(names[i]->data, names[i]->len);
      for (size_t j = 0; j < lower->len; j++)
        lower->data[j] = (char)tolower((unsigned char)lower->data[j]);
      scr_arr_push_ref(out, lower);
    }
  }
  return out;
}

/* getHeaders(): lowercased names to each group's value. `kinds` NULL
 * reads every line as a string. */
static ScrDyn *scr_http_out_headers(ScrStr **names, ScrStr **values, const uint8_t *kinds,
                                    size_t count) {
  ScrDyn *out = scr_dyn_new_obj();
  for (size_t i = 0; i < count; i++) {
    if (!scr_http_header_visible(kinds, i)) continue;
    bool seen = false;
    for (size_t j = 0; j < i && !seen; j++)
      seen = scr_http_header_visible(kinds, j) && scr_http_name_eq(names[j], names[i]);
    if (seen) continue;
    ScrStr *lower = scr_str_new(names[i]->data, names[i]->len);
    for (size_t j = 0; j < lower->len; j++)
      lower->data[j] = (char)tolower((unsigned char)lower->data[j]);
    scr_dyn_obj_set(out, lower->data, lower->len, scr_http_out_value(names, values, kinds, count, i));
    scr_str_release(lower);
  }
  return out;
}

ScrArr *scr_http_res_get_header_names(ScrHttpRes *r) {
  return scr_http_out_header_names(r->hnames, r->hkinds, r->nheaders, false);
}

ScrArr *scr_http_res_get_raw_header_names(ScrHttpRes *r) {
  return scr_http_out_header_names(r->hnames, r->hkinds, r->nheaders, true);
}

ScrDyn *scr_http_res_get_headers(ScrHttpRes *r) {
  return scr_http_out_headers(r->hnames, r->hvalues, r->hkinds, r->nheaders);
}

bool scr_http_res_has_header_named(ScrHttpRes *r, ScrStr *name) {
  ScrStr *v = scr_http_res_get_header(r, name);
  if (v) scr_str_release(v);
  return v != NULL;
}

/* Drops every case-insensitive match of `name`; answers the index the
 * first one held (nheaders when there was none), where setHeader puts the
 * replacement so the header keeps its place, like Node's key order. */
static size_t scr_http_res_drop_named(ScrHttpRes *r, const ScrStr *name) {
  size_t w = 0, first = SIZE_MAX;
  for (size_t i = 0; i < r->nheaders; i++) {
    if (scr_http_name_eq(r->hnames[i], name)) {
      if (first == SIZE_MAX) first = w;
      scr_str_release(r->hnames[i]);
      scr_str_release(r->hvalues[i]);
    } else {
      r->hnames[w] = r->hnames[i];
      r->hvalues[w] = r->hvalues[i];
      r->hkinds[w] = r->hkinds[i];
      w++;
    }
  }
  r->nheaders = w;
  return first == SIZE_MAX ? w : first;
}

/* Header changes after an HTTP/1 response's head is committed (writeHead
 * or the first write) throw Node's ERR_HTTP_HEADERS_SENT. An http2
 * compatibility response ignores them. */
static bool scr_http_res_headers_unsent(ScrHttpRes *r, const char *op) {
  if (r->h2_stream != NULL) return !r->head_sent;
  return scr_http_headers_unsent(r->head_sent, op);
}

/* setHeader's checks, in Node's order. On an HTTP/1 response the name is
 * a token (ERR_INVALID_HTTP_TOKEN), then the value holds only header
 * content characters (ERR_INVALID_CHAR). An http2 compatibility response
 * checks the name only, and less strictly. */
static bool scr_http_res_header_valid(ScrHttpRes *r, ScrStr *name /*borrowed*/,
                                      const ScrStr *text /*borrowed, nullable*/) {
  if (r->h2_stream != NULL) {
    /* Http2ServerResponse's own check (assertValidHeader): an empty name
     * or one that holds a space is ERR_INVALID_HTTP_TOKEN */
    if (name->len > 0 && memchr(name->data, ' ', name->len) == NULL) return true;
    scr_http_throw_invalid_header_name(name, NULL);
    return false;
  }
  if (!scr_http_header_name_valid(name)) return false;
  if (text == NULL || scr_http_header_text_valid(text)) return true;
  scr_http_throw_invalid_header_char(name);
  return false;
}

static bool scr_http_name_is(const ScrStr *name, const char *lower);

/* setHeader or appendHeader with a name that is not a string: after the
 * head check, Node's validateHeaderName throws ERR_INVALID_HTTP_TOKEN with
 * the name's string form. An http2 compatibility response checks the type
 * (ERR_INVALID_ARG_TYPE). */
static void scr_http_res_dyn_name_fail(ScrHttpRes *r, const ScrDyn *name, const char *op) {
  if (!scr_http_res_headers_unsent(r, op)) return;
  if (r->h2_stream != NULL) {
    scr_dyn_arg_type_fail("name", "of type string", name);
    return;
  }
  ScrStr *text = scr_dyn_string_coerce_js(name);
  if (text == NULL) return;
  scr_http_throw_invalid_header_name(text, NULL);
  scr_str_release(text);
}

/* removeHeader(name): drops every case-insensitive match. Removing Date
 * turns sendDate off, as in Node. */
void scr_http_res_remove_header(ScrHttpRes *r, ScrStr *name) {
  if (!scr_http_res_headers_unsent(r, "remove")) return;
  if (scr_http_name_is(name, "connection")) r->removed_connection = true;
  else if (scr_http_name_is(name, "content-length")) r->removed_content_length = true;
  else if (scr_http_name_is(name, "transfer-encoding")) r->removed_te = true;
  else if (scr_http_name_is(name, "date")) r->no_date = true;
  scr_http_res_drop_named(r, name);
}

static bool scr_http_res_has_header(ScrHttpRes *r, const char *name) {
  size_t len = strlen(name);
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->hnames[i]->len == len) {
      bool eq = true;
      for (size_t j = 0; j < len && eq; j++) {
        if (tolower((unsigned char)r->hnames[i]->data[j]) != tolower((unsigned char)name[j])) eq = false;
      }
      if (eq) return true;
    }
  }
  return false;
}

/* Grows the header arrays to hold `needed` lines, so a writeHead that
 * stores many headers at once pays for the growth once. */
static void scr_http_res_reserve_headers(ScrHttpRes *r, size_t needed) {
  if (needed <= r->cap_headers) return;
  size_t cap = r->cap_headers ? r->cap_headers : 8;
  while (cap < needed) cap *= 2;
  r->hnames = realloc(r->hnames, cap * sizeof *r->hnames);
  r->hvalues = realloc(r->hvalues, cap * sizeof *r->hvalues);
  r->hkinds = realloc(r->hkinds, cap * sizeof *r->hkinds);
  if (!r->hnames || !r->hvalues || !r->hkinds) scr_http_oom();
  r->cap_headers = cap;
}

/* Inserts one line at `pos` (name and value borrowed). */
static void scr_http_res_insert_header(ScrHttpRes *r, size_t pos, ScrStr *name, ScrStr *value,
                                       uint8_t kind) {
  scr_http_res_reserve_headers(r, r->nheaders + 1);
  memmove(r->hnames + pos + 1, r->hnames + pos, (r->nheaders - pos) * sizeof *r->hnames);
  memmove(r->hvalues + pos + 1, r->hvalues + pos, (r->nheaders - pos) * sizeof *r->hvalues);
  memmove(r->hkinds + pos + 1, r->hkinds + pos, (r->nheaders - pos) * sizeof *r->hkinds);
  r->hnames[pos] = scr_str_retain(name);
  r->hvalues[pos] = scr_str_retain(value);
  r->hkinds[pos] = kind;
  r->nheaders++;
}

/* Append one header line verbatim (the array-valued writeHead expansion:
 * repeated names each get their own line). */
static void scr_http_res_append_header(ScrHttpRes *r, ScrStr *name /*borrowed*/,
                                        ScrStr *value /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "append") || !scr_http_res_header_valid(r, name, value)) return;
  scr_http_res_insert_header(r, r->nheaders, name, value, SCR_HTTP_HV_STR);
  r->header_map_created = true;
}

/* setHeader(name, string): replace-by-name (case-insensitive), Node's
 * semantics. */
void scr_http_res_set_header(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "set") || !scr_http_res_header_valid(r, name, value)) return;
  scr_http_res_insert_header(r, scr_http_res_drop_named(r, name), name, value, SCR_HTTP_HV_STR);
  r->header_map_created = true;
}

/* setHeader for a name the caller proved unique within this writeHead and
 * not present in any earlier map: no replace-by-name scan. */
static void scr_http_res_set_header_unique(ScrHttpRes *r, ScrStr *name /*borrowed*/,
                                           ScrStr *value /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "set") || !scr_http_res_header_valid(r, name, value)) return;
  scr_http_res_insert_header(r, r->nheaders, name, value, SCR_HTTP_HV_STR);
  r->header_map_created = true;
}

/* One element of an outgoing header value: a string, a number (String(n))
 * or another value's string form; undefined throws Node's
 * ERR_HTTP_INVALID_HEADER_VALUE. +1, or NULL with the exception pending. */
static ScrStr *scr_http_header_value_text(const ScrStr *name, const ScrDyn *v) {
  if (v->kind == SCR_DYN_STR) return scr_str_retain(v->v.str);
  if (v->kind == SCR_DYN_NUM) return scr_f64_to_scrstr(v->v.num);
  if (v->kind != SCR_DYN_UNDEF) return scr_dyn_string_coerce_js(v);
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Invalid value \"undefined\" for header \"");
  scr_jb_write(&b, name->data, name->len);
  scr_jb_putc(&b, '"');
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
  scr_str_release(msg);
  return NULL;
}

/* Inserts `value` (a string, a number or an array of either) at `pos`;
 * array elements become LIST lines. Answers the line count, or SIZE_MAX
 * with the exception pending. */
static size_t scr_http_res_insert_value(ScrHttpRes *r, size_t pos, ScrStr *name, const ScrDyn *value,
                                        bool as_list) {
  if (value->kind == SCR_DYN_ARR) {
    size_t n = value->v.arr.len;
    for (size_t i = 0; i < n; i++) {
      ScrStr *text = scr_http_header_value_text(name, value->v.arr.items[i]);
      if (!text) return SIZE_MAX;
      scr_http_res_insert_header(r, pos + i, name, text, SCR_HTTP_HV_LIST);
      scr_str_release(text);
    }
    return n;
  }
  ScrStr *text = scr_http_header_value_text(name, value);
  if (!text) return SIZE_MAX;
  uint8_t kind = as_list ? SCR_HTTP_HV_LIST : value->kind == SCR_DYN_NUM ? SCR_HTTP_HV_NUM : SCR_HTTP_HV_STR;
  scr_http_res_insert_header(r, pos, name, text, kind);
  scr_str_release(text);
  return 1;
}

/* A typed array arrives as a typed reference; header code reads plain
 * dyn arrays. +1. */
static ScrDyn *scr_http_header_value_plain(ScrDyn *value) {
  if (value->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(value))
    return scr_dyn_typed_ref_materialize(value);
  return scr_dyn_retain(value);
}

/* setHeader(name, value) for a number, a string or an array value. */
void scr_http_res_set_header_dyn(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrDyn *raw /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "set") || !scr_http_res_header_valid(r, name, NULL)) return;
  ScrDyn *value = scr_http_header_value_plain(raw);
  if (scr_exc_pending()) {
    scr_dyn_release(value);
    return;
  }
  bool valid = true;
  size_t n = value->kind == SCR_DYN_ARR ? value->v.arr.len : 1;
  for (size_t i = 0; i < n && valid; i++) {
    ScrStr *text = scr_http_header_value_text(name, value->kind == SCR_DYN_ARR ? value->v.arr.items[i] : value);
    valid = text != NULL && scr_http_res_header_valid(r, name, text);
    scr_str_release(text);
  }
  if (valid) {
    scr_http_res_insert_value(r, scr_http_res_drop_named(r, name), name, value, false);
    r->header_map_created = true;
  }
  scr_dyn_release(value);
}

/* appendHeader(name, value): an absent header is set as given; an existing
 * one becomes an array holding its values followed by the new ones. */
void scr_http_res_append_header_dyn(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrDyn *raw /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "append") || !scr_http_res_header_valid(r, name, NULL)) return;
  ScrDyn *value = scr_http_header_value_plain(raw);
  if (scr_exc_pending()) {
    scr_dyn_release(value);
    return;
  }
  bool valid = true;
  size_t n = value->kind == SCR_DYN_ARR ? value->v.arr.len : 1;
  for (size_t i = 0; i < n && valid; i++) {
    ScrStr *text = scr_http_header_value_text(name, value->kind == SCR_DYN_ARR ? value->v.arr.items[i] : value);
    valid = text != NULL && scr_http_res_header_valid(r, name, text);
    scr_str_release(text);
  }
  if (!valid) {
    scr_dyn_release(value);
    return;
  }
  size_t last = SIZE_MAX;
  for (size_t i = 0; i < r->nheaders; i++) {
    if (!scr_http_name_eq(r->hnames[i], name)) continue;
    r->hkinds[i] = SCR_HTTP_HV_LIST;
    last = i;
  }
  if (last == SIZE_MAX) scr_http_res_insert_value(r, r->nheaders, name, value, false);
  else scr_http_res_insert_value(r, last + 1, r->hnames[last], value, true);
  r->header_map_created = true;
  scr_dyn_release(value);
}

/* Node's setHeaders test: `key === 'set-cookie'`, a case-SENSITIVE
 * comparison on the key as the Map holds it. */
static bool scr_http_set_cookie_key(const ScrStr *key) {
  static const char name[] = "set-cookie";
  return key->len == sizeof name - 1 && memcmp(key->data, name, sizeof name - 1) == 0;
}

/* setHeaders(headers): Node's OutgoingMessage.setHeaders — a Map (or a
 * Headers object, which iterates the same [name, value] pairs) whose
 * entries go through setHeader in iteration order. Every set-cookie value
 * collects into ONE array first: a Headers object joins multiple cookies
 * with commas when its get() is used, so Node never splits them apart. */
static void scr_http_set_headers_apply(void *ctx, const ScrDyn *headers,
                                       void (*set)(void *, ScrStr *, ScrDyn *)) {
  if (headers->kind != SCR_DYN_HANDLE ||
      (headers->v.handle.tag != SCR_DYNH_MAP && headers->v.handle.tag != SCR_DYNH_FETCH_HEADERS)) {
    scr_dyn_arg_type_fail("headers", "an instance of Headers or Map", headers);
    return;
  }
  ScrDyn *entries = scr_dyn_map_seed_entries(headers);
  if (entries == NULL) return;
  if (entries->kind != SCR_DYN_ARR) {
    scr_dyn_release(entries);
    scr_dyn_arg_type_fail("headers", "an instance of Headers or Map", headers);
    return;
  }
  ScrStr *cookie_name = scr_str_new("set-cookie", 10);
  ScrDyn *cookies = NULL;
  double count = scr_dyn_arr_len(entries);
  for (double i = 0; i < count; i++) {
    ScrDyn *entry = scr_dyn_index_get(entries, (double)i);
    if (entry == NULL) break;
    ScrDyn *key = scr_dyn_index_get(entry, 0);
    ScrDyn *value = scr_dyn_index_get(entry, 1);
    scr_dyn_release(entry);
    if (key == NULL || value == NULL) {
      scr_dyn_release(key);
      scr_dyn_release(value);
      break;
    }
    if (key->kind != SCR_DYN_STR) {
      /* Node's iteration of a Map hands whatever keys it holds to
       * setHeader, whose validateHeaderName refuses non-strings. */
      scr_dyn_arg_type_fail("name", "of type string", key);
      scr_dyn_release(key);
      scr_dyn_release(value);
      break;
    }
    if (scr_http_set_cookie_key(key->v.str)) {
      /* Node compares the ORIGINAL key with 'set-cookie' (its loop's
       * `key === 'set-cookie'`), so a differently-cased spelling takes
       * setHeader's ordinary path and keeps its case. */
      if (cookies == NULL) cookies = scr_dyn_new_arr();
      /* A Map<string, string[]> hands its array values over as live typed
       * refs (the map's dyn adapter), not dyn arrays: materialize first, or
       * every cookie would collapse into one comma-joined value below. */
      ScrDyn *plain = scr_http_header_value_plain((ScrDyn *)value);
      if (plain == NULL) {
        scr_dyn_release(key);
        scr_dyn_release(value);
        break;
      }
      if (plain->kind == SCR_DYN_ARR) {
        double values = scr_dyn_arr_len(plain);
        for (double j = 0; j < values; j++) {
          ScrDyn *item = scr_dyn_index_get(plain, (double)j);
          if (item == NULL) break;
          scr_dyn_arr_push(cookies, item); /* ownership moves in */
        }
      } else {
        scr_dyn_arr_push(cookies, scr_dyn_retain(plain));
      }
      scr_dyn_release(plain);
    } else {
      set(ctx, key->v.str, value);
    }
    scr_dyn_release(key);
    scr_dyn_release(value);
    if (scr_exc_pending()) break;
  }
  if (cookies != NULL) {
    if (!scr_exc_pending()) set(ctx, cookie_name, cookies);
    scr_dyn_release(cookies);
  }
  scr_str_release(cookie_name);
  scr_dyn_release(entries);
}

static void scr_http_res_set_header_thunk(void *ctx, ScrStr *name, ScrDyn *value) {
  scr_http_res_set_header_dyn((ScrHttpRes *)ctx, name, value);
}

void scr_http_res_set_headers_dyn(ScrHttpRes *r, const ScrDyn *headers /*borrowed*/) {
  if (!scr_http_res_headers_unsent(r, "set")) return;
  scr_http_set_headers_apply(r, headers, scr_http_res_set_header_thunk);
}

static void scr_http_client_set_header_thunk(void *ctx, ScrStr *name, ScrDyn *value) {
  scr_http_client_set_header_dyn((ScrHttpClientReq *)ctx, name, value);
}

/* ClientRequest.setHeaders(headers): Node's OutgoingMessage form — a Headers
 * or Map of names to values, each set through setHeader (arrays keep their
 * several lines, a request has no set-cookie join). */
static bool scr_http_client_header_mutable(struct ScrHttpClientReq *c, const char *what);

void scr_http_client_set_headers_dyn(ScrHttpClientReq *c, const ScrDyn *headers /*borrowed*/) {
  /* Node's setHeaders checks headersSent before it iterates: an empty Map or
   * Headers still throws ERR_HTTP_HEADERS_SENT once the head went out */
  if (!scr_http_client_header_mutable(c, "set")) return;
  scr_http_set_headers_apply(c, headers, scr_http_client_set_header_thunk);
}

/* ServerResponse.pipe(): a response is write-only, so Node's
 * OutgoingMessage.pipe emits ERR_STREAM_CANNOT_PIPE. This surface takes no
 * 'error' listener on a response, and an unhandled 'error' is the throw of
 * its argument, here at the call. */
void scr_http_res_cannot_pipe(ScrHttpRes *r) {
  (void)r;
  static const char msg[] = "Cannot pipe, not readable";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_STREAM_CANNOT_PIPE");
}

/* Grow-and-append head builder. */
typedef struct {
  char *data;
  size_t len, cap;
} ScrHttpBuf;

static void scr_http_buf_append(ScrHttpBuf *b, const char *s, size_t n) {
  if (b->len + n > b->cap) {
    size_t cap = b->cap ? b->cap : 512;
    while (cap < b->len + n) cap *= 2;
    b->data = realloc(b->data, cap);
    if (!b->data) scr_http_oom();
    b->cap = cap;
  }
  memcpy(b->data + b->len, s, n);
  b->len += n;
}

static void scr_http_buf_str(ScrHttpBuf *b, const char *s) { scr_http_buf_append(b, s, strlen(s)); }

/* Decimal digits of v (the status code, Content-Length) without printf. */
static void scr_http_buf_uint(ScrHttpBuf *b, unsigned long long v) {
  char digits[24];
  size_t at = sizeof digits;
  do {
    digits[--at] = (char)('0' + v % 10);
    v /= 10;
  } while (v != 0);
  scr_http_buf_append(b, digits + at, sizeof digits - at);
}

/* ECMAScript ToInt32: NaN and the infinities are 0; everything else
 * truncates toward zero modulo 2^32. */
static int32_t scr_http_to_int32(double d) {
  if (!isfinite(d)) return 0;
  double t = trunc(d);
  double m = fmod(t, 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return (int32_t)(uint32_t)(uint64_t)m;
}

/* The header-line budget Node's parser derives from a maxHeadersCount
 * value: numbers go through `count << 1` (ToInt32, wrapping) into
 * parser.maxHeaderPairs, and the parser counts two per header line, so a
 * positive budget allows that many lines. Zero or below means no limit. A
 * non-number (or an unset property) leaves the parser default,
 * SCR_HTTP_MAX_HEADER_FIELDS lines. Both server.maxHeadersCount and the
 * client's request.maxHeadersCount share this rule. */
static size_t scr_http_header_pair_limit(const ScrDyn *value) {
  if (value == NULL || value->kind != SCR_DYN_NUM) return SCR_HTTP_MAX_HEADER_FIELDS;
  int32_t pairs = (int32_t)((uint32_t)scr_http_to_int32(value->v.num) << 1);
  if (pairs <= 0) return 0;
  return (size_t)(pairs / 2);
}

/* server.maxRequestsPerSocket counts requests only while it is a positive
 * number (Node's isRequestsLimitSet), read per request. */
static bool scr_http_requests_limit(const ScrDyn *value, double *max) {
  if (value == NULL || value->kind != SCR_DYN_NUM || !(value->v.num > 0)) return false;
  *max = value->v.num;
  return true;
}

/* `~~value > 0` over a stored property: ToInt32 of its numeric coercion
 * (a string coerces, a boolean is 0/1, anything else is 0). */
static bool scr_http_dyn_int32_positive(const ScrDyn *value) {
  if (value == NULL) return false;
  double n = 0;
  if (value->kind == SCR_DYN_NUM) n = value->v.num;
  else if (value->kind == SCR_DYN_BOOL) n = value->v.b ? 1 : 0;
  else if (value->kind == SCR_DYN_STR) scr_dyn_number_coerce_js(value, &n);
  return scr_http_to_int32(n) > 0;
}

/* A property value as a template literal would print it (Node's
 * `\`, max=${this._maxRequestsPerSocket}`). */
static void scr_http_buf_dyn_str(ScrHttpBuf *b, const ScrDyn *value) {
  char num[48];
  switch (value->kind) {
  case SCR_DYN_NUM:
    scr_http_buf_append(b, num, scr_f64_to_str(value->v.num, num));
    break;
  case SCR_DYN_STR: scr_http_buf_append(b, value->v.str->data, value->v.str->len); break;
  case SCR_DYN_BOOL: scr_http_buf_str(b, value->v.b ? "true" : "false"); break;
  case SCR_DYN_UNDEF: scr_http_buf_str(b, "undefined"); break;
  case SCR_DYN_NULL: scr_http_buf_str(b, "null"); break;
  default: scr_http_buf_str(b, "[object Object]"); break;
  }
}

/* ASCII case-insensitive name compare against a lowercase literal. */
static bool scr_http_name_is(const ScrStr *name, const char *lower) {
  size_t len = strlen(lower);
  if (name->len != len) return false;
  for (size_t i = 0; i < len; i++) {
    if (tolower((unsigned char)name->data[i]) != lower[i]) return false;
  }
  return true;
}

/* Informational response heads are written with Node's `ascii` encoding.
 * The header validator allows Latin-1 obs-text; collapse its UTF-8 C2/C3
 * spelling back to one wire byte. */
static void scr_http_buf_header_value(ScrHttpBuf *b, const ScrStr *s) {
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    if ((ch == 0xc2 || ch == 0xc3) && i + 1 < s->len) {
      unsigned char next = (unsigned char)s->data[++i];
      /* the Latin-1 byte of the code point: the lead byte carries five
       * bits, not one (dropping them turned U+008D into a raw CR and
       * U+008A into a raw LF on the wire) */
      char byte = (char)(((ch & 0x1f) << 6) | (next & 0x3f));
      scr_http_buf_append(b, &byte, 1);
    } else {
      scr_http_buf_append(b, s->data + i, 1);
    }
  }
}

static bool scr_http_res_informational_h1(ScrHttpRes *r, const char *method) {
  if (r->h2_stream == NULL) return true;
  char msg[128];
  int n = snprintf(msg, sizeof msg, "Http2ServerResponse.%s is not supported by the static runtime yet", method);
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
  return false;
}

/* Node's writeContinue(), writeProcessing() and writeEarlyHints() are
 * writeInformation(): ERR_HTTP_HEADERS_SENT once the head is committed. */

/* The informational family on a response that turned out to be an HTTP/2
 * compatibility one (a handler that types its response as http's
 * ServerResponse): Node's compat methods send the same 1xx block through
 * the stream and answer whether it went out, where the HTTP/1 lane writes
 * a head and throws once that head is sent. */
void scr_http_res_write_continue_cb(ScrHttpRes *r, ScrClosure *cb /*moves, nullable*/) {
  if (r->h2_stream != NULL) {
    if (cb) scr_closure_release(cb);
    scr_http_h2_res_write_information(r, 100, NULL);
    return;
  }
  if (!scr_http_headers_unsent(r->head_sent, "write")) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (r->sock) scr_net_sock_write_native(r->sock, "HTTP/1.1 100 Continue\r\n\r\n", 25);
  r->sent100 = true;
  if (cb) scr_http_res_on_write_flush(r, cb);
}

void scr_http_res_write_continue(ScrHttpRes *r) { scr_http_res_write_continue_cb(r, NULL); }

void scr_http_res_write_processing_cb(ScrHttpRes *r, ScrClosure *cb /*moves, nullable*/) {
  if (!scr_http_res_informational_h1(r, "writeProcessing")) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (!scr_http_headers_unsent(r->head_sent, "write")) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (r->sock) scr_net_sock_write_native(r->sock, "HTTP/1.1 102 Processing\r\n\r\n", 27);
  if (cb) scr_http_res_on_write_flush(r, cb);
}

void scr_http_res_write_processing(ScrHttpRes *r) { scr_http_res_write_processing_cb(r, NULL); }

/* Node's linkValueRegExp from internal/validators: `<...>` followed by
 * optional semicolon parameters. Its string arm refuses an empty or
 * malformed link before the general header-content check runs. */
static bool scr_http_early_link_format(const ScrStr *link) {
  if (link->len < 2 || link->data[0] != '<') return false;
  size_t i = 1;
  while (i < link->len && link->data[i] != '>') {
    if (link->data[i] == '\r' || link->data[i] == '\n') return false;
    i++;
  }
  if (i == link->len) return false;
  i++;
  while (i < link->len) {
    while (i < link->len && isspace((unsigned char)link->data[i])) i++;
    if (i == link->len || link->data[i++] != ';') return false;
    while (i < link->len && isspace((unsigned char)link->data[i])) i++;
    size_t start = i;
    while (i < link->len && link->data[i] != ';' && link->data[i] != '"' &&
           !isspace((unsigned char)link->data[i])) i++;
    if (i == start) return false;
    if (i < link->len && link->data[i] == '"') {
      if (link->data[i - 1] != '=') return false;
      i++;
      while (i < link->len && link->data[i] != ';' && link->data[i] != '"' &&
             !isspace((unsigned char)link->data[i])) i++;
      if (i == link->len || link->data[i++] != '"') return false;
    }
  }
  return true;
}

/* A lowercase `link` controls whether Node sends a 103 at all; when
 * present it is always the first field, followed by the other object
 * properties in insertion order. This static entry accepts string-valued
 * fields. */
static bool scr_http_res_write_early_hints_head(ScrHttpRes *r, ScrStr *link /*borrowed*/,
                                                ScrArr *pairs /*borrowed*/);

/* The hints object's `link` value (the last one wins, Node's object read),
 * or NULL when the object carries none; +1. */
static ScrStr *scr_http_early_hints_link(ScrArr *pairs) {
  size_t count = (size_t)scr_arr_len(pairs);
  ScrStr *link = NULL;
  for (size_t i = 0; i + 1 < count; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    if (name->len == 4 && memcmp(name->data, "link", 4) == 0) {
      scr_str_release(link);
      link = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    }
    scr_str_release(name);
  }
  return link;
}

/* Node's validateLinkHeaderValue and the Link header-content check it runs
 * before the other fields; false with the throw pending. */
static bool scr_http_early_hints_link_ok(ScrStr *link) {
  if (!scr_http_early_link_format(link)) {
    ScrDyn *received = scr_dyn_new_str(link);
    scr_dyn_arg_value_fail("hints", "must be an array or string of format \"</styles.css>; rel=preload; as=style\"", received);
    scr_dyn_release(received);
    return false;
  }
  ScrStr *link_name = scr_str_new("Link", 4);
  ScrDyn *link_value = scr_dyn_new_str(link);
  scr_http_validate_header_value(link_name, link_value);
  scr_dyn_release(link_value);
  scr_str_release(link_name);
  return !scr_exc_pending();
}

/* Node's ERR_HTTP2_STATUS_INVALID for a status the compat response refuses:
 * a number in 100..199 other than 101 (NaN passes the range test, as it does
 * in Node). False with the throw pending. */
static bool scr_http_h2_status_valid(double status) {
  if (!(status < 100 || status > 199) && status != 101) return true;
  char recv[32], msg[64];
  scr_num_received(status, recv);
  int len = snprintf(msg, sizeof msg, "Invalid status code: %s", recv);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_HTTP2_STATUS_INVALID");
  return false;
}

/* Node's header-name rule over a [name, value, ...] list; false with the
 * throw pending. */
static bool scr_http_pairs_names_ok(ScrArr *pairs) {
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    scr_http_validate_header_name(name, NULL);
    scr_str_release(name);
    if (scr_exc_pending()) return false;
  }
  return true;
}

/* res.writeEarlyHints(hints) on the compat response: Node validates the
 * link first (its compat half throws where the HTTP/1 half sends nothing),
 * then every field's name, and only then answers false for a response that
 * already started; the whole hints object rides the 103 block. */
bool scr_http_res_write_early_hints_h2(ScrHttpRes *r, ScrArr *pairs) {
  ScrStr *link = scr_http_early_hints_link(pairs);
  if (link == NULL) {
    scr_dyn_arg_value_fail("hints", "must be an array or string of format \"</styles.css>; rel=preload; as=style\"", scr_dyn_undefined());
    return false;
  }
  bool ok = scr_http_early_hints_link_ok(link);
  scr_str_release(link);
  if (!ok) return false;
  if (!scr_http_pairs_names_ok(pairs)) return false;
  return scr_http_h2_res_write_information(r, 103, pairs);
}

void scr_http_res_write_early_hints_cb(ScrHttpRes *r, ScrArr *pairs /*borrowed*/,
                                        ScrClosure *cb /*moves, nullable*/) {
  if (r->h2_stream != NULL) {
    if (cb) scr_closure_release(cb);
    scr_http_res_write_early_hints_h2(r, pairs);
    return;
  }
  ScrStr *link = scr_http_early_hints_link(pairs);
  if (!link) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (!scr_http_early_hints_link_ok(link)) {
    scr_str_release(link);
    if (cb) scr_closure_release(cb);
    return;
  }
  /* after the link's own checks, before the other fields', as in Node */
  if (!scr_http_headers_unsent(r->head_sent, "write")) {
    scr_str_release(link);
    if (cb) scr_closure_release(cb);
    return;
  }
  bool wrote = scr_http_res_write_early_hints_head(r, link, pairs);
  scr_str_release(link);
  /* the head writer's answer is backpressure, not failure: the callback
   * belongs to the write and must fire once it completes, however much the
   * socket already has buffered (Node fires it from afterWrite) */
  (void)wrote;
  if (cb) {
    if (!scr_exc_pending()) scr_http_res_on_write_flush(r, cb);
    else scr_closure_release(cb);
  }
}

/* The typed entry: the same checks and the same head, no callback. */
void scr_http_res_write_early_hints(ScrHttpRes *r, ScrArr *pairs /*borrowed*/) {
  scr_http_res_write_early_hints_cb(r, pairs, NULL);
}

/* The 103 head with its Link line and the remaining fields: `link` has
 * already been through validateLinkHeaderValue (a string, or an array of
 * them joined with ", "), and the pairs are the other headers. */
static bool scr_http_res_write_early_hints_head(ScrHttpRes *r, ScrStr *link /*borrowed*/,
                                                ScrArr *pairs /*borrowed*/) {
  size_t count = (size_t)scr_arr_len(pairs);
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_str(&b, "HTTP/1.1 103 Early Hints\r\nLink: ");
  scr_http_buf_header_value(&b, link);
  scr_http_buf_str(&b, "\r\n");
  ScrStr *empty_label = scr_str_new("", 0);
  for (size_t i = 0; i + 1 < count; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    if (name->len == 4 && memcmp(name->data, "link", 4) == 0) {
      scr_str_release(name);
      scr_str_release(value);
      continue;
    }
    scr_http_validate_header_name(name, empty_label);
    if (!scr_exc_pending()) {
      ScrDyn *wrapped = scr_dyn_new_str(value);
      scr_http_validate_header_value(name, wrapped);
      scr_dyn_release(wrapped);
    }
    if (scr_exc_pending()) {
      scr_str_release(name);
      scr_str_release(value);
      scr_str_release(empty_label);
      free(b.data);
      return false; /* nothing was written: the callback must not be queued */
    }
    scr_http_buf_append(&b, name->data, name->len);
    scr_http_buf_str(&b, ": ");
    scr_http_buf_header_value(&b, value);
    scr_http_buf_str(&b, "\r\n");
    scr_str_release(name);
    scr_str_release(value);
  }
  scr_str_release(empty_label);
  scr_http_buf_str(&b, "\r\n");
  if (r->sock) scr_net_sock_write_native(r->sock, b.data, b.len);
  free(b.data);
  return true;
}

/* res.writeInformation(status[, headers]): Node's generic informational
 * response. writeContinue(), writeProcessing() and writeEarlyHints() are
 * this call with their own status and headers; the status must be an
 * integer in 100..199 and never 101, and the reason comes from the status
 * table ('unknown' for an unassigned code). Answers write()'s
 * backpressure boolean, as Node's _writeRaw does. */
void scr_http_res_on_write_flush(ScrHttpRes *r, ScrClosure *cb /*moves*/);

bool scr_http_res_write_information(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed, nullable*/) {
  if (r->h2_stream != NULL) return scr_http_h2_res_write_information(r, status, pairs);
  if (!scr_http_headers_unsent(r->head_sent, "write")) return false;
  char recv[48], msg[192];
  if (!isfinite(status) || status != (double)(long long)status) {
    scr_num_received(status, recv);
    int len = snprintf(msg, sizeof msg,
      "The value of \"statusCode\" is out of range. It must be an integer. Received %s", recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (status < 100 || status > 199) {
    scr_num_received(status, recv);
    int len = snprintf(msg, sizeof msg,
      "The value of \"statusCode\" is out of range. It must be >= 100 && <= 199. Received %s", recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if ((int)status == 101) {
    int len = snprintf(msg, sizeof msg, "Invalid status code: %d", (int)status);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_HTTP_INVALID_STATUS_CODE");
    return false;
  }
  ScrHttpBuf b = {NULL, 0, 0};
  char line[96];
  int n = snprintf(line, sizeof line, "HTTP/1.1 %d %s\r\n", (int)status, scr_http_reason((int)status));
  scr_http_buf_append(&b, line, (size_t)n);
  if (pairs != NULL) {
    size_t count = (size_t)scr_arr_len(pairs);
    ScrStr *empty_label = scr_str_new("", 0);
    for (size_t i = 0; i + 1 < count; i += 2) {
      ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
      ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
      scr_http_validate_header_name(name, empty_label);
      if (!scr_exc_pending()) {
        ScrDyn *wrapped = scr_dyn_new_str(value);
        scr_http_validate_header_value(name, wrapped);
        scr_dyn_release(wrapped);
      }
      if (scr_exc_pending()) {
        scr_str_release(name);
        scr_str_release(value);
        scr_str_release(empty_label);
        free(b.data);
        return false;
      }
      scr_http_buf_append(&b, name->data, name->len);
      scr_http_buf_str(&b, ": ");
      scr_http_buf_header_value(&b, value);
      scr_http_buf_str(&b, "\r\n");
      scr_str_release(name);
      scr_str_release(value);
    }
    scr_str_release(empty_label);
  }
  scr_http_buf_str(&b, "\r\n");
  bool accepted = true;
  if (r->sock) {
    scr_net_sock_write_native(r->sock, b.data, b.len);
    /* Node's _writeRaw answers the socket write: false once the buffer is
     * at its 64 KiB high-water mark. */
    accepted = scr_net_sock_writable_length(r->sock) < 65536.0;
  }
  free(b.data);
  return accepted;
}

/* writeInformation(status[, headers][, callback]): the same head, with a
 * callback that fires once the informational response is written (Node's
 * flushEndCallbacks position, the same place the sibling forms use). */
bool scr_http_res_write_information_cb(ScrHttpRes *r, double status,
                                       ScrArr *pairs /*borrowed, nullable*/,
                                       ScrClosure *cb /*moves, nullable*/) {
  bool wrote = scr_http_res_write_information(r, status, pairs);
  if (cb) {
    /* backpressure is not failure: the callback fires once the write
     * completes, as Node's afterWrite does */
    if (r->h2_stream != NULL || scr_exc_pending()) scr_closure_release(cb);
    else scr_http_res_on_write_flush(r, cb);
  }
  return wrote;
}

/* response.writeInformation(statusCode[, headers][, callback]): Node's
 * arbitrary 1xx response (100..199, 101 refused). The header shapes are
 * writeHead's — a flat [name, value, ...] array, an array of [name, value]
 * entries, or an object whose array values stringify with commas — and
 * each line runs Node's name/value validation before the ascii write. */
static ScrStr *scr_http_inspect_short_array(const ScrDyn *list);
static void scr_http_req_odd_headers_fail(const char *api, const ScrDyn *list);

static bool scr_http_information_header_line(ScrHttpBuf *b, ScrStr *name /*borrowed*/,
                                             const ScrDyn *value /*borrowed*/) {
  scr_http_validate_header_name(name, NULL);
  if (!scr_exc_pending()) scr_http_validate_header_value(name, value);
  if (scr_exc_pending()) return false;
  ScrStr *text = scr_dyn_string_coerce_js(value);
  if (text == NULL) return false;
  scr_http_buf_append(b, name->data, name->len);
  scr_http_buf_str(b, ": ");
  scr_http_buf_header_value(b, text);
  scr_http_buf_str(b, "\r\n");
  scr_str_release(text);
  return true;
}

/* A value that is an array in either dynamic spelling: a plain dyn array or
 * a typed reference to one. */
static bool scr_http_information_is_array(const ScrDyn *v) {
  return v->kind == SCR_DYN_ARR ||
         (v->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(v));
}

/* One informational field as the pairs it becomes: an empty array omits the
 * field, a `cookie` array joins with "; ", every other array writes one pair
 * per element, and a scalar writes one pair unless it is undefined. The
 * array is read again on every step, as Node's mapToHeaders does, so a
 * toString that rewrites or appends elements is seen. False with the
 * exception pending. */
static bool scr_http_h2_information_push(ScrArr *pairs, const ScrStr *name,
                                         const ScrDyn *value) {
  if (!scr_http_information_is_array(value)) {
    ScrStr *text = value->kind == SCR_DYN_UNDEF ? NULL : scr_dyn_string_coerce_js(value);
    if (scr_exc_pending()) {
      scr_str_release(text);
      return false;
    }
    if (text == NULL) return true;
    scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)name));
    scr_arr_push_ref(pairs, text);
    return true;
  }
  if (scr_dyn_arr_len(value) == 0) return true;
  if (scr_http_name_is(name, "cookie")) {
    ScrHttpBuf b = {NULL, 0, 0};
    for (double i = 0; i < scr_dyn_arr_len(value); i++) {
      ScrDyn *item = scr_dyn_index_get(value, i);
      ScrStr *text = item != NULL ? scr_dyn_string_coerce_js(item) : NULL;
      scr_dyn_release(item);
      if (text == NULL) {
        free(b.data);
        return false;
      }
      if (i > 0) scr_http_buf_str(&b, "; ");
      scr_http_buf_append(&b, text->data, text->len);
      scr_str_release(text);
    }
    scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)name));
    scr_arr_push_ref(pairs, scr_str_new(b.data != NULL ? b.data : "", b.len));
    free(b.data);
    return true;
  }
  for (double i = 0; i < scr_dyn_arr_len(value); i++) {
    ScrDyn *item = scr_dyn_index_get(value, i);
    ScrStr *text = item != NULL ? scr_dyn_string_coerce_js(item) : NULL;
    scr_dyn_release(item);
    if (text == NULL) return false;
    scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)name));
    scr_arr_push_ref(pairs, text);
  }
  return true;
}

/* The plain object of an HTTP/2 informational header argument: a typed
 * reference is materialized, and any other value is Node's
 * ERR_INVALID_ARG_TYPE for `argname`. `missing_is_empty` reads an undefined
 * or null argument as an empty object (writeInformation's optional headers)
 * where the other callers refuse it. +1; NULL with the throw pending. */
static ScrDyn *scr_http_h2_header_object(const ScrDyn *headers, const char *argname,
                                         bool missing_is_empty) {
  if (headers == NULL || headers->kind == SCR_DYN_UNDEF || headers->kind == SCR_DYN_NULL) {
    if (missing_is_empty) return scr_dyn_new_obj();
    scr_dyn_arg_type_fail(argname, "of type object",
                          headers != NULL ? headers : scr_dyn_undefined());
    return NULL;
  }
  ScrDyn *plain = headers->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(headers)
                                                     : scr_dyn_retain((ScrDyn *)headers);
  if (plain == NULL) return NULL;
  if (plain->kind != SCR_DYN_OBJ) {
    scr_dyn_arg_type_fail(argname, "of type object", plain);
    scr_dyn_release(plain);
    return NULL;
  }
  return plain;
}

/* The pairs of an HTTP/2 informational header object, in insertion order.
 * The names and values are snapshotted before any coercion runs: a value's
 * toString can delete keys of the object or reorder it, so the container is
 * never read again afterwards. writeEarlyHints' fields carry their own name
 * and undefined-value rules, and its normalized `link` rides last. +1; NULL
 * with the exception pending. */
static ScrArr *scr_http_h2_header_pairs(const ScrDyn *object, bool early_hints,
                                        const ScrStr *link) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 0);
  size_t total = scr_dyn_obj_count(object);
  size_t count = 0;
  ScrStr **names = total > 0 ? calloc(total, sizeof *names) : NULL;
  ScrDyn **values = total > 0 ? calloc(total, sizeof *values) : NULL;
  if (total > 0 && (!names || !values)) scr_http_oom();
  for (size_t i = 0; i < total; i++) {
    ScrDynProp entry = scr_dyn_obj_prop_at(object, i);
    if (!entry.enumerable) continue;
    names[count] = scr_str_new(entry.key, entry.key_len);
    values[count] = scr_dyn_retain(entry.value);
    count++;
  }
  bool ok = true;
  for (size_t i = 0; i < count && ok; i++) {
    if (early_hints) {
      if (names[i]->len == 4 && memcmp(names[i]->data, "link", 4) == 0) continue;
      scr_http_validate_header_name(names[i], NULL);
      if (!scr_exc_pending() &&
          (values[i]->kind == SCR_DYN_UNDEF || values[i]->kind == SCR_DYN_NULL)) {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Invalid value \"");
        scr_jb_puts(&b, values[i]->kind == SCR_DYN_UNDEF ? "undefined" : "null");
        scr_jb_puts(&b, "\" for header \"");
        scr_jb_write(&b, names[i]->data, names[i]->len);
        scr_jb_puts(&b, "\"");
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len,
                                 "ERR_HTTP2_INVALID_HEADER_VALUE");
        scr_str_release(msg);
      }
    }
    if (!scr_exc_pending()) scr_http_h2_information_push(pairs, names[i], values[i]);
    ok = !scr_exc_pending();
  }
  for (size_t i = 0; i < count; i++) {
    scr_str_release(names[i]);
    scr_dyn_release(values[i]);
  }
  free(names);
  free(values);
  if (ok && early_hints && link != NULL) {
    scr_arr_push_ref(pairs, scr_str_new("link", 4));
    scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)link));
  }
  if (!ok) {
    scr_arr_release(pairs);
    return NULL;
  }
  return pairs;
}

/* writeInformation on a compat response through the dynamic ladder: Node's
 * status check comes first (ERR_HTTP2_STATUS_INVALID for a number outside
 * 100..199 or exactly 101), then a response that already started answers
 * false, and only then the headers object is read. */
static bool scr_http_h2_res_write_information_dyn(ScrHttpRes *r, const ScrDyn *status,
                                                  const ScrDyn *headers) {
  if (status == NULL || status->kind != SCR_DYN_NUM) {
    ScrStr *text = status != NULL ? scr_dyn_string_coerce_js(status) : NULL;
    ScrHttpBuf b = {NULL, 0, 0};
    scr_http_buf_str(&b, "Invalid status code: ");
    if (text != NULL) {
      scr_http_buf_append(&b, text->data, text->len);
      scr_str_release(text);
    } else {
      scr_http_buf_str(&b, "undefined");
    }
    scr_throw_error_msg_code(SCR_ERR_RANGE, b.data, b.len, "ERR_HTTP2_STATUS_INVALID");
    free(b.data);
    return false;
  }
  if (!scr_http_h2_status_valid(status->v.num)) return false;
  if (r->head_sent || r->destroyed || r->close_emitted) return false;
  ScrDyn *object = scr_http_h2_header_object(headers, "headers", true);
  if (object == NULL) return false;
  ScrArr *pairs = scr_http_h2_header_pairs(object, false, NULL);
  scr_dyn_release(object);
  if (pairs == NULL) return false;
  bool sent = scr_http_h2_res_write_information(r, status->v.num, pairs);
  scr_arr_release(pairs);
  return sent;
}

void scr_http_res_write_information_dyn(ScrHttpRes *r, const ScrDyn *status /*borrowed*/,
                                        const ScrDyn *headers /*borrowed*/,
                                        ScrClosure *cb /*moves, nullable*/) {
  if (r->h2_stream != NULL) {
    if (cb) scr_closure_release(cb);
    scr_http_h2_res_write_information_dyn(r, status, headers);
    return;
  }
  if (!scr_http_headers_unsent(r->head_sent, "write")) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (status->kind != SCR_DYN_NUM) {
    if (cb) scr_closure_release(cb);
    scr_dyn_arg_type_fail("statusCode", "of type number", status);
    return;
  }
  double code = status->v.num;
  bool integer = isfinite(code) && code == floor(code);
  if (!(integer && code >= 100 && code <= 199)) {
    char shown[48];
    scr_num_received(code, shown);
    char msg[192];
    int n = snprintf(msg, sizeof msg,
                     integer ? "The value of \"statusCode\" is out of range. It must be >= 100 && <= 199. Received %s"
                             : "The value of \"statusCode\" is out of range. It must be an integer. Received %s",
                     shown);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
    if (cb) scr_closure_release(cb);
    return;
  }
  if ((int)code == 101) {
    static const char msg[] = "Invalid status code: 101";
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, sizeof msg - 1, "ERR_HTTP_INVALID_STATUS_CODE");
    if (cb) scr_closure_release(cb);
    return;
  }
  ScrHttpBuf b = {NULL, 0, 0};
  char line[64];
  int line_len =
      snprintf(line, sizeof line, "HTTP/1.1 %d %s\r\n", (int)code, scr_http_reason((int)code));
  scr_http_buf_append(&b, line, (size_t)line_len);
  ScrDyn *headers_plain = NULL;
  /* A headers value that crossed in from a typed module arrives as a typed
   * reference (a Record<string, string> imported by a JavaScript file, for
   * one): materialize it into the plain dyn array or object the shape
   * ladder below reads. Materializing only arrays left a record reference
   * to fail the Object check below with a TypeError Node never throws. */
  if (headers != NULL && headers->kind == SCR_DYN_TYPED_REF) {
    headers_plain = scr_dyn_typed_ref_materialize(headers);
    if (headers_plain == NULL) {
      free(b.data);
      if (cb) scr_closure_release(cb);
      return;
    }
    headers = headers_plain;
  }
  bool ok = true;
  if (headers != NULL && headers->kind != SCR_DYN_UNDEF && headers->kind != SCR_DYN_NULL) {
    /* Snapshot the names and values before validating anything: a value's
     * toString/valueOf runs during validation and can mutate the headers
     * container, so the lines must own what they are coercing. */
    size_t count = 0;
    ScrStr **names = NULL;
    ScrDyn **values = NULL;
    if (headers->kind == SCR_DYN_ARR) {
      size_t items = (size_t)scr_dyn_arr_len(headers);
      ScrDyn *first = items > 0 ? scr_dyn_index_get(headers, 0) : NULL;
      bool tuples = first != NULL && scr_http_information_is_array(first);
      scr_dyn_release(first);
      if (tuples) {
        names = malloc(items * sizeof *names);
        values = malloc(items * sizeof *values);
        if (!names || !values) scr_http_oom();
        for (size_t i = 0; i < items; i++) {
          ScrDyn *entry = scr_dyn_index_get(headers, (double)i);
          if (entry == NULL) {
            ok = false;
            break;
          }
          if (!scr_http_information_is_array(entry)) {
            scr_dyn_arg_type_fail("headers", "an instance of Array", entry);
            scr_dyn_release(entry);
            ok = false;
            break;
          }
          ScrDyn *entry_plain =
              entry->kind == SCR_DYN_ARR ? scr_dyn_retain(entry)
                                         : scr_dyn_typed_ref_materialize(entry);
          scr_dyn_release(entry);
          if (entry_plain == NULL) {
            ok = false;
            break;
          }
          ScrDyn *name = scr_dyn_index_get(entry_plain, 0);
          ScrDyn *value = scr_dyn_index_get(entry_plain, 1);
          scr_dyn_release(entry_plain);
          if (value == NULL) value = (ScrDyn *)scr_dyn_undefined();
          if (name == NULL || name->kind != SCR_DYN_STR) {
            scr_dyn_arg_type_fail("name", "of type string",
                                  name ? name : scr_dyn_undefined());
            scr_dyn_release(name);
            scr_dyn_release(value);
            ok = false;
            break;
          }
          names[count] = scr_str_retain(name->v.str);
          values[count] = scr_dyn_retain(value);
          scr_dyn_release(name);
          scr_dyn_release(value);
          count++;
        }
      } else {
        if (items % 2 != 0) {
          scr_http_req_odd_headers_fail("response.writeInformation", headers);
          ok = false;
        } else {
          names = malloc((items / 2) * sizeof *names);
          values = malloc((items / 2) * sizeof *values);
          if (!names || !values) scr_http_oom();
          for (size_t i = 0; i + 1 < items; i += 2) {
            ScrDyn *name = scr_dyn_index_get(headers, (double)i);
            ScrDyn *value = scr_dyn_index_get(headers, (double)(i + 1));
            if (name == NULL || name->kind != SCR_DYN_STR) {
              scr_dyn_arg_type_fail("name", "of type string",
                                    name ? name : scr_dyn_undefined());
              scr_dyn_release(name);
              scr_dyn_release(value);
              ok = false;
              break;
            }
            names[count] = scr_str_retain(name->v.str);
            values[count] = scr_dyn_retain(value);
            scr_dyn_release(name);
            scr_dyn_release(value);
            count++;
          }
        }
      }
    } else if (headers->kind == SCR_DYN_OBJ) {
      size_t items = scr_dyn_obj_count(headers);
      names = malloc(items * sizeof *names);
      values = malloc(items * sizeof *values);
      if (!names || !values) scr_http_oom();
      for (size_t i = 0; i < items; i++) {
        ScrDynProp entry = scr_dyn_obj_prop_at(headers, i);
        names[count] = scr_str_new(entry.key, entry.key_len);
        values[count] = scr_dyn_retain(entry.value);
        count++;
      }
    } else {
      scr_dyn_arg_type_fail("headers", "an instance of Object", headers);
      ok = false;
    }
    for (size_t i = 0; ok && i < count; i++)
      ok = scr_http_information_header_line(&b, names[i], values[i]);
    for (size_t i = 0; i < count; i++) {
      scr_str_release(names[i]);
      scr_dyn_release(values[i]);
    }
    free(names);
    free(values);
  }
  scr_dyn_release(headers_plain);
  if (!ok) {
    free(b.data);
    if (cb) scr_closure_release(cb);
    return;
  }
  scr_http_buf_str(&b, "\r\n");
  if (r->sock) scr_net_sock_write_native(r->sock, b.data, b.len);
  free(b.data);
  if (cb) scr_http_res_on_write_flush(r, cb);
}

static void scr_http_buf_chunk_end(ScrHttpBuf *b, const ScrHttpTrailers *t) {
  scr_http_buf_str(b, "0\r\n");
  for (size_t i = 0; i < t->len; i++) {
    scr_http_buf_append(b, t->names[i]->data, t->names[i]->len);
    scr_http_buf_str(b, ": ");
    scr_http_buf_append(b, t->values[i]->data, t->values[i]->len);
    scr_http_buf_str(b, "\r\n");
  }
  scr_http_buf_str(b, "\r\n");
}

static void scr_http_send_chunk_end(ScrNetSocket *sock, const ScrHttpTrailers *t) {
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_chunk_end(&b, t);
  scr_net_sock_write_native(sock, b.data, b.len);
  free(b.data);
}

/* The Date line has one-second resolution, so it is formatted once per
 * second and reused (Node caches its utcDate string the same way); SCR_TL
 * keeps thread-instanced library sessions on their own copy. */
static void scr_http_buf_date(ScrHttpBuf *b) {
  static SCR_TL time_t cached_sec = (time_t)-1;
  static SCR_TL char cached[64];
  static SCR_TL size_t cached_len;
  time_t now = time(NULL);
  if (now != cached_sec) {
    struct tm tm;
    gmtime_r(&now, &tm);
    static const char *days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    static const char *months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                   "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    int n = snprintf(cached, sizeof cached, "Date: %s, %02d %s %04d %02d:%02d:%02d GMT\r\n",
                     days[tm.tm_wday], tm.tm_mday, months[tm.tm_mon], tm.tm_year + 1900,
                     tm.tm_hour, tm.tm_min, tm.tm_sec);
    cached_len = n > 0 && (size_t)n < sizeof cached ? (size_t)n : 0;
    cached_sec = cached_len > 0 ? now : (time_t)-1;
  }
  scr_http_buf_append(b, cached, cached_len);
}

static bool scr_http_header_has_token(const ScrStr *value, const char *token) {
  size_t token_len = strlen(token);
  for (size_t off = 0; off < value->len;) {
    while (off < value->len &&
           (value->data[off] == ',' || value->data[off] == ' ' || value->data[off] == '\t')) off++;
    size_t end = off;
    while (end < value->len && value->data[end] != ',' &&
           value->data[end] != ' ' && value->data[end] != '\t') end++;
    if (end - off == token_len) {
      bool equal = true;
      for (size_t i = 0; i < token_len && equal; i++) {
        if (tolower((unsigned char)value->data[off + i]) != token[i]) equal = false;
      }
      if (equal) return true;
    }
    while (end < value->len && value->data[end] != ',') end++;
    off = end;
  }
  return false;
}

/* Serializes and sends the head. `body_len` >= 0 fixes Content-Length
 * (the end(data)-before-head path); -1 means chunked unless the user set
 * Content-Length or Transfer-Encoding (Node's useChunkedEncodingByDefault
 * for 1.1). Header order matches Node's storeHeader: user headers as set,
 * then the injected Date / Connection (+Keep-Alive) / framing header. */
static bool scr_http_res_build_head(ScrHttpRes *r, long long body_len, ScrHttpBuf *out);
static bool scr_http_res_status_valid(ScrHttpRes *r, double status);

static void scr_http_res_send_head(ScrHttpRes *r, long long body_len) {
  if (r->head_sent) return;
  if (r->h2_stream != NULL) {
    /* the h2 transport: a HEADERS frame — no HTTP/1 framing headers */
    (void)body_len;
    int status = r->status > 0 ? r->status : 200;
    scr_http_h2_ops->respond(r->h2_stream, (double)status, r->hnames, r->hvalues,
                             r->nheaders, !r->no_date);
    r->head_sent = true;
    return;
  }
  ScrHttpBuf b = {NULL, 0, 0};
  if (!scr_http_res_build_head(r, body_len, &b)) return;
  if (r->sock) scr_net_sock_write_native(r->sock, b.data, b.len);
  free(b.data);
}

static bool scr_http_res_status_msg_valid(ScrHttpRes *r);
/* Whether the paired request carried Expect: 100-continue (Node's
 * _expect_continue): a final response that never sent a 100 closes the
 * connection, since the client may still put bytes on the wire. */
static bool scr_http_res_request_expects_continue(const ScrHttpRes *r) {
  const ScrHttpReq *req = r->req_ref;
  if (req == NULL) return false;
  for (size_t i = 0; i < req->nheaders; i++) {
    if (scr_http_name_is(req->hnames[i], "expect") &&
        scr_http_header_has_token(req->hvalues[i], "100-continue"))
      return true;
  }
  return false;
}

/* Sets res.shouldKeepAlive where Node's writeHead/_storeHeader rewrite it:
 * the property is what a program reads after writeHead, not only the
 * private verdict the head writer uses. A NULL property (the h2 compat
 * response) stays NULL. */
static void scr_http_res_should_keep_alive_set(ScrHttpRes *r, bool value) {
  if (!r->has_should_keep_alive) return;
  scr_dyn_release(r->should_keep_alive_obj);
  r->should_keep_alive_obj = NULL;
  r->should_keep_alive_val = value;
}

/* The HTTP/1 head serialization behind scr_http_res_send_head: fills *out
 * (caller frees) and commits head_sent/chunked, or throws
 * ERR_HTTP_TRAILER_INVALID and returns false with nothing to free. Callers
 * that already hold the body send head and body as one write. */
static bool scr_http_res_build_head(ScrHttpRes *r, long long body_len, ScrHttpBuf *out) {
  int status = r->status > 0 ? r->status : 200;
  /* the implicit head of a res.statusCode assignment runs writeHead's
   * checks; an assigned reason phrase must be header content */
  if (!scr_http_res_status_valid(r, status)) return false;
  if (!scr_http_res_status_msg_valid(r)) return false;
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_str(&b, "HTTP/1.1 ");
  scr_http_buf_uint(&b, (unsigned long long)status);
  scr_http_buf_str(&b, " ");
  /* the assigned reason phrase wins (writeHead's statusMessage argument /
   * the res.statusMessage assignment — "" serializes as an empty phrase,
   * Node's "HTTP/1.1 200 " line) */
  if (r->status_msg) scr_http_buf_append(&b, r->status_msg->data, r->status_msg->len);
  else scr_http_buf_str(&b, scr_http_reason(status));
  scr_http_buf_str(&b, "\r\n");
  /* One pass serializes the user headers and notes the framing-relevant
   * names (case-insensitive, as scr_http_res_has_header compares). */
  bool user_chunked = false, have_date = false, have_connection = false, user_close = false;
  bool have_len = false, declared_trailer = false, user_keep_alive = false;
  /* Node's writeHead: a final response to a request whose Expect:
   * 100-continue is still unanswered cannot keep the connection, since the
   * client may still put bytes on the wire. Setting the property here lets
   * a Connection header the program set itself take it back below, as
   * Node's matchHeader can after writeHead's rule. */
  if (!r->sent100 && scr_http_res_request_expects_continue(r))
    scr_http_res_should_keep_alive_set(r, false);
  /* Node's _storeHeader reads this.shouldKeepAlive: a program's assignment
   * decides whether the head says keep-alive and whether the connection
   * closes after it (an assignment after the head is out changes neither —
   * the finish path keeps this head-time verdict). */
  if (r->has_should_keep_alive)
    r->keep_alive = r->should_keep_alive_obj != NULL ? scr_dyn_truthy(r->should_keep_alive_obj)
                                                     : r->should_keep_alive_val;
  for (size_t i = 0; i < r->nheaders; i++) {
    const ScrStr *name = r->hnames[i];
    scr_http_buf_append(&b, name->data, name->len);
    scr_http_buf_str(&b, ": ");
    scr_http_buf_append(&b, r->hvalues[i]->data, r->hvalues[i]->len);
    scr_http_buf_str(&b, "\r\n");
    switch (name->len) {
    case 4: have_date = have_date || scr_http_name_is(name, "date"); break;
    case 7: declared_trailer = declared_trailer || scr_http_name_is(name, "trailer"); break;
    case 10:
      if (scr_http_name_is(name, "connection")) {
        have_connection = true;
        if (scr_http_header_has_token(r->hvalues[i], "close")) user_close = true;
        else {
          /* Node's matchHeader: a Connection value without "close" makes
           * the message keep-alive and the property true. */
          r->keep_alive = true;
          scr_http_res_should_keep_alive_set(r, true);
        }
      } else if (scr_http_name_is(name, "keep-alive")) {
        user_keep_alive = true;
      }
      break;
    case 14: have_len = have_len || scr_http_name_is(name, "content-length"); break;
    case 17:
      if (scr_http_name_is(name, "transfer-encoding")) {
        have_len = true;
        if (scr_http_header_has_token(r->hvalues[i], "chunked")) user_chunked = true;
      }
      break;
    default: break;
    }
  }
  r->chunked = user_chunked;
  if (!r->no_date && !have_date) {
    scr_http_buf_date(&b);
  }
  /* An HTTP/1.0 request gets no chunked default (Node's
   * useChunkedEncodingByDefault): without a user length the body goes out
   * unframed and the connection closes after it. */
  /* Node's _hasBody: a HEAD request or a 1xx, 204 or 304 status sends no
   * body and no framing header; write() and end() data are dropped. */
  r->no_body = (status >= 100 && status < 200) || status == 204 || status == 304 ||
               (r->req_ref != NULL && r->req_ref->method != NULL && r->req_ref->method->len == 4 &&
                memcmp(r->req_ref->method->data, "HEAD", 4) == 0);
  bool unframed = !have_len && (r->no_body || (r->req_ref != NULL && r->req_ref->http10));
  if (unframed && !r->no_body) r->keep_alive = false;
  /* Node's 204 and 304 responses drop a user-set chunked encoding and
   * close the connection after the head. */
  if (r->chunked && (status == 204 || status == 304)) {
    r->chunked = false;
    r->keep_alive = false;
    /* Node's _storeHeader forces the property false here too (a program
     * reads it after writeHead). */
    scr_http_res_should_keep_alive_set(r, false);
  }
  if (have_connection) {
    /* the user's own Connection header is already serialized; "close"
     * ends the connection after this response */
    if (user_close) r->keep_alive = false;
  } else if (r->removed_connection) {
    /* removeHeader('connection'): no Connection header */
  } else if (r->keep_alive && r->max_requests_reached) {
    /* maximum requests on this connection reached: close while the
     * socket stays open for the idle timeout (Node sets the Connection
     * header but not _last) */
    scr_http_buf_str(&b, "Connection: close\r\n");
  } else if (r->keep_alive) {
    /* Node's Keep-Alive hint: whole seconds of server.keepAliveTimeout,
     * omitted when it is 0 or the user set a Keep-Alive header; the
     * maximum request count rides along while it is a positive int32. */
    scr_http_buf_str(&b, "Connection: keep-alive\r\n");
    ScrNetServer *srv = r->sock != NULL ? scr_net_sock_server(r->sock) : NULL;
    double ka = srv != NULL ? scr_net_server_keep_alive_timeout(srv) : 5000;
    if (ka > 0 && !user_keep_alive) {
      scr_http_buf_str(&b, "Keep-Alive: timeout=");
      scr_http_buf_uint(&b, (unsigned long long)floor(ka / 1000));
      if (scr_http_dyn_int32_positive(r->max_requests_per_socket)) {
        scr_http_buf_str(&b, ", max=");
        scr_http_buf_dyn_str(&b, r->max_requests_per_socket);
      }
      scr_http_buf_str(&b, "\r\n");
    }
  } else {
    scr_http_buf_str(&b, "Connection: close\r\n");
  }
  if (!have_len && !unframed) {
    if (body_len >= 0 && !declared_trailer && !r->removed_content_length) {
      scr_http_buf_str(&b, "Content-Length: ");
      scr_http_buf_uint(&b, (unsigned long long)body_len);
      scr_http_buf_str(&b, "\r\n");
    } else if (!r->removed_te) {
      scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n");
      r->chunked = true;
    } else {
      /* both framing headers removed: the body goes out unframed and the
       * connection closes after it */
      r->keep_alive = false;
    }
  }
  if (declared_trailer && !r->chunked) {
    static const char msg[] = "Trailers are invalid with this transfer encoding";
    free(b.data);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP_TRAILER_INVALID");
    return false;
  }
  scr_http_buf_str(&b, "\r\n");
  r->head_sent = true;
  *out = b;
  return true;
}


/* The framing-relevant names in a user head, found while a wire-only
 * writeHead formats its lines. */
typedef struct {
  bool have_date;
  bool have_connection;
  bool user_close;
  bool have_len;
  bool declared_trailer;
  bool user_keep_alive;
  bool user_chunked;
  /* The strictContentLength state this head would install; committed to
   * the response only once every pair has validated, so a failed writeHead
   * leaves the response's own framing flags untouched. */
  bool wire_has_content_length;
  double wire_content_length;
  bool wire_has_transfer_encoding;
} ScrHttpWireInfo;

/* The framing half of scr_http_res_build_head for a wire-only writeHead:
 * `lines` already holds the user header lines in order, so nothing is
 * stored in the response's header arrays and getHeaders() stays empty. */
static bool scr_http_res_build_head_wire(ScrHttpRes *r, long long body_len,
                                         const char *lines, size_t lines_len,
                                         const ScrHttpWireInfo *info, ScrHttpBuf *out) {
  int status = r->status > 0 ? r->status : 200;
  if (!scr_http_res_status_valid(r, status)) return false;
  if (!scr_http_res_status_msg_valid(r)) return false;
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_str(&b, "HTTP/1.1 ");
  scr_http_buf_uint(&b, (unsigned long long)status);
  scr_http_buf_str(&b, " ");
  if (r->status_msg) scr_http_buf_append(&b, r->status_msg->data, r->status_msg->len);
  else scr_http_buf_str(&b, scr_http_reason(status));
  scr_http_buf_str(&b, "\r\n");
  /* The framing decisions below write response fields; a failed head (an
   * invalid trailer state) restores them so a caught writeHead leaves the
   * response exactly as it found it. */
  bool keep_alive0 = r->keep_alive;
  bool chunked0 = r->chunked;
  bool no_body0 = r->no_body;
  bool head_sent0 = r->head_sent;
  bool ska_has0 = r->has_should_keep_alive;
  bool ska_val0 = r->should_keep_alive_val;
  ScrDyn *ska_obj0 =
      r->should_keep_alive_obj != NULL ? scr_dyn_retain(r->should_keep_alive_obj) : NULL;
  if (lines_len > 0) scr_http_buf_append(&b, lines, lines_len);
  bool user_chunked = info->user_chunked;
  bool have_date = info->have_date;
  bool have_connection = info->have_connection;
  bool user_close = info->user_close;
  bool have_len = info->have_len;
  bool declared_trailer = info->declared_trailer;
  bool user_keep_alive = info->user_keep_alive;
  if (!r->sent100 && scr_http_res_request_expects_continue(r))
    scr_http_res_should_keep_alive_set(r, false);
  if (r->has_should_keep_alive)
    r->keep_alive = r->should_keep_alive_obj != NULL ? scr_dyn_truthy(r->should_keep_alive_obj)
                                                     : r->should_keep_alive_val;
  if (have_connection && !user_close) {
    r->keep_alive = true;
    scr_http_res_should_keep_alive_set(r, true);
  }
  r->chunked = user_chunked;
  if (!r->no_date && !have_date) {
    scr_http_buf_date(&b);
  }
  r->no_body = (status >= 100 && status < 200) || status == 204 || status == 304 ||
               (r->req_ref != NULL && r->req_ref->method != NULL && r->req_ref->method->len == 4 &&
                memcmp(r->req_ref->method->data, "HEAD", 4) == 0);
  bool unframed = !have_len && (r->no_body || (r->req_ref != NULL && r->req_ref->http10));
  if (unframed && !r->no_body) r->keep_alive = false;
  if (r->chunked && (status == 204 || status == 304)) {
    r->chunked = false;
    r->keep_alive = false;
    scr_http_res_should_keep_alive_set(r, false);
  }
  if (have_connection) {
    if (user_close) r->keep_alive = false;
  } else if (r->removed_connection) {
  } else if (r->keep_alive && r->max_requests_reached) {
    scr_http_buf_str(&b, "Connection: close\r\n");
  } else if (r->keep_alive) {
    scr_http_buf_str(&b, "Connection: keep-alive\r\n");
    ScrNetServer *srv = r->sock != NULL ? scr_net_sock_server(r->sock) : NULL;
    double ka = srv != NULL ? scr_net_server_keep_alive_timeout(srv) : 5000;
    if (ka > 0 && !user_keep_alive) {
      scr_http_buf_str(&b, "Keep-Alive: timeout=");
      scr_http_buf_uint(&b, (unsigned long long)floor(ka / 1000));
      if (scr_http_dyn_int32_positive(r->max_requests_per_socket)) {
        scr_http_buf_str(&b, ", max=");
        scr_http_buf_dyn_str(&b, r->max_requests_per_socket);
      }
      scr_http_buf_str(&b, "\r\n");
    }
  } else {
    scr_http_buf_str(&b, "Connection: close\r\n");
  }
  if (!have_len && !unframed) {
    if (body_len >= 0 && !declared_trailer && !r->removed_content_length) {
      scr_http_buf_str(&b, "Content-Length: ");
      scr_http_buf_uint(&b, (unsigned long long)body_len);
      scr_http_buf_str(&b, "\r\n");
    } else if (!r->removed_te) {
      scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n");
      r->chunked = true;
    } else {
      r->keep_alive = false;
    }
  }
  if (declared_trailer && !r->chunked) {
    static const char msg[] = "Trailers are invalid with this transfer encoding";
    free(b.data);
    r->keep_alive = keep_alive0;
    r->chunked = chunked0;
    r->no_body = no_body0;
    r->head_sent = head_sent0;
    scr_dyn_release(r->should_keep_alive_obj);
    r->should_keep_alive_obj = ska_obj0;
    r->has_should_keep_alive = ska_has0;
    r->should_keep_alive_val = ska_val0;
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP_TRAILER_INVALID");
    return false;
  }
  scr_dyn_release(ska_obj0);
  scr_http_buf_str(&b, "\r\n");
  r->head_sent = true;
  *out = b;
  return true;
}

/* One user line into the wire-only head scratch, with the scan build_head
 * uses (case-insensitive names, Node's token checks already passed). */
static void scr_http_res_wire_line(ScrHttpBuf *b, ScrHttpWireInfo *info,
                                   const ScrStr *name, const ScrStr *value) {
  scr_http_buf_append(b, name->data, name->len);
  scr_http_buf_str(b, ": ");
  scr_http_buf_append(b, value->data, value->len);
  scr_http_buf_str(b, "\r\n");
  switch (name->len) {
  case 4:
    info->have_date = info->have_date || scr_http_name_is(name, "date");
    break;
  case 6:
    break;
  case 7:
    info->declared_trailer = info->declared_trailer || scr_http_name_is(name, "trailer");
    break;
  case 10:
    if (scr_http_name_is(name, "connection")) {
      info->have_connection = true;
      if (scr_http_header_has_token(value, "close")) info->user_close = true;
    } else if (scr_http_name_is(name, "keep-alive")) {
      info->user_keep_alive = true;
    }
    break;
  case 14:
    if (scr_http_name_is(name, "content-length")) {
      info->have_len = true;
      /* The header array's Content-Length is what strictContentLength
       * reads on the stored paths; the wire path records it here and the
       * caller commits it after the whole head validates. */
      info->wire_has_content_length = true;
      info->wire_content_length = strtod(value->data, NULL);
    }
    break;
  case 17:
    if (scr_http_name_is(name, "transfer-encoding")) {
      info->have_len = true;
      info->wire_has_transfer_encoding = true;
      if (scr_http_header_has_token(value, "chunked")) info->user_chunked = true;
    }
    break;
  default:
    break;
  }
}

/* One socket write for [head][body in the response's framing][the final
 * chunk + trailers when `last` on a chunked body] — Node likewise hands
 * the implicit head and the first chunk (and end()'s terminator) to the
 * socket as one write, so a small response is one segment instead of a
 * head segment followed by a body segment. The bytes are unchanged. */
static void scr_http_res_arm_wcb(ScrHttpRes *r);

static void scr_http_res_emit(ScrHttpRes *r, const ScrHttpBuf *head, const char *data,
                              size_t len, bool last) {
  if (!r->sock) return;
  if (r->no_body) len = 0;
  ScrNetSlice v[4];
  size_t n = 0;
  char size[32];
  ScrHttpBuf tail = {NULL, 0, 0};
  if (head != NULL && head->len > 0) v[n++] = (ScrNetSlice){head->data, head->len};
  if (r->chunked) {
    if (len > 0) {
      int sn = snprintf(size, sizeof size, "%zx\r\n", len);
      v[n++] = (ScrNetSlice){size, (size_t)sn};
      v[n++] = (ScrNetSlice){data, len};
      scr_http_buf_str(&tail, "\r\n");
    }
    if (last) scr_http_buf_chunk_end(&tail, &r->trailers);
    if (tail.len > 0) v[n++] = (ScrNetSlice){tail.data, tail.len};
  } else if (len > 0) {
    v[n++] = (ScrNetSlice){data, len};
  }
  scr_net_sock_writev_native(r->sock, v, n);
  free(tail.data);
  scr_http_res_arm_wcb(r);
}

/* Writes while corked coalesce here and flush as ONE write when the
 * cork count reaches zero (or at end()) — Node's coalescing, and one
 * DATA frame on the h2 lane. */
static void scr_http_cork_buffer(char **buf, size_t *held_len, size_t *held_cap,
                                 const char *data, size_t len) {
  if (len == 0) return;
  if (*held_len + len > *held_cap) {
    size_t cap = *held_cap ? *held_cap : 1024;
    while (cap < *held_len + len) cap *= 2;
    *buf = realloc(*buf, cap);
    if (!*buf) scr_http_oom();
    *held_cap = cap;
  }
  memcpy(*buf + *held_len, data, len);
  *held_len += len;
}

static void scr_http_res_write_raw(ScrHttpRes *r, const char *data, size_t len) {
  if (r->finished) return;
  if (r->corked > 0) {
    r->cork_wrote = true;
    /* Node's write_() builds the implicit head even while corked */
    if (!r->head_sent && r->h2_stream == NULL) {
      ScrHttpBuf held = {NULL, 0, 0};
      if (!scr_http_res_build_head(r, -1, &held)) return;
      r->held_head = held.data;
      r->held_head_len = held.len;
      r->held_head_cap = held.cap;
    }
    if (scr_exc_pending()) return;
    scr_http_cork_buffer(&r->cork_buf, &r->cork_len, &r->cork_cap, data, len);
    return;
  }
  if (r->h2_stream != NULL) {
    if (!r->head_sent) scr_http_res_send_head(r, -1);
    if (scr_exc_pending()) return;
    scr_http_h2_ops->write(r->h2_stream, data, len);
    return;
  }
  /* streaming: the implicit head (chunked unless the user fixed the
   * length) leaves with this first chunk */
  ScrHttpBuf head = {r->held_head, r->held_head_len, r->held_head_cap};
  r->held_head = NULL;
  r->held_head_len = r->held_head_cap = 0;
  if (!r->head_sent && !scr_http_res_build_head(r, -1, &head)) return;
  if (!scr_exc_pending()) scr_http_res_emit(r, &head, data, len, false);
  free(head.data);
}

/* write()'s answer, below with the rest of the OutgoingMessage
 * backpressure state. */
static bool scr_http_res_write_backpressure(ScrHttpRes *r);

/* Node 24.22's write_(): a write with the socket uncorked corks the
 * message and uncorks it on the next tick, so the chunked writes of one
 * tick go out as one chunk. */
static void scr_http_res_autocork_nt(ScrClosure *cb) {
  ScrHttpRes *r = scr_box_get_ref(cb->caps[0]);
  if (r->corked > 0) scr_http_res_uncork(r);
  scr_http_res_release(r);
}

static void scr_http_res_autocork(ScrHttpRes *r) {
  if (r->finished || r->h2_stream != NULL || r->sock == NULL || r->corked > 0) return;
  r->corked++;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_res_autocork_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_res_retain_v, &scr_http_res_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http_res_retain(r));
  scr_next_tick(cb);
}

/* Node's OutgoingMessage._hasBody at the moment of a write: false for a
 * HEAD request and for 1xx/204/304 responses. build_head stores the same
 * answer in r->no_body, but a write can arrive before the head is built
 * (writeHead holds its head until the first body byte), so the write paths
 * derive it from the status and the request method instead. */
static bool scr_http_res_write_has_body(ScrHttpRes *r) {
  int status = r->status > 0 ? r->status : 200;
  if ((status >= 100 && status < 200) || status == 204 || status == 304) return false;
  if (r->req_ref != NULL && r->req_ref->method != NULL && r->req_ref->method->len == 4 &&
      memcmp(r->req_ref->method->data, "HEAD", 4) == 0)
    return false;
  return true;
}

/* Node's write_ calls _implicitHeader() before it rejects a body write, so
 * a caught ERR_HTTP_BODY_NOT_ALLOWED leaves headersSent true with the head
 * stored but not yet on the wire. Build the head into the held slot the
 * same way a corked write does. */
static void scr_http_res_implicit_head(ScrHttpRes *r) {
  if (r->head_sent || r->h2_stream != NULL) return;
  ScrHttpBuf held = {NULL, 0, 0};
  if (!scr_http_res_build_head(r, -1, &held)) return;
  r->held_head = held.data;
  r->held_head_len = held.len;
  r->held_head_cap = held.cap;
}

/* rejectNonStandardBodyWrites: Node throws from write_ when the response
 * has no body, after the implicit head and before the chunk reaches the
 * socket. True with an exception pending. */
static bool scr_http_res_reject_body_write(ScrHttpRes *r) {
  if (!r->reject_body_writes) return false;
  if (scr_http_res_write_has_body(r)) return false;
  scr_http_res_implicit_head(r);
  if (scr_exc_pending()) return true;
  static const char msg[] = "Adding content for this request method or response status is not allowed.";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP_BODY_NOT_ALLOWED");
  return true;
}

bool scr_http_res_write_str(ScrHttpRes *r, ScrStr *data /*borrowed*/) {
  double expected;
  if (r->head_sent && scr_http_res_expected_length(r, &expected) &&
      (double)(r->strict_bytes_written + data->len) > expected) {
    r->strict_bytes_written += data->len;
    scr_http_res_length_mismatch(r, expected);
    r->strict_bytes_written -= data->len;
    return false;
  }
  if (r->strict_content_length) r->strict_bytes_written += data->len;
  if (scr_http_res_reject_body_write(r)) return false;
  scr_http_res_autocork(r);
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_http_res_write_raw(r, bytes, data->len);
  scr_str_utf8_end(owned);
  return scr_http_res_write_backpressure(r);
}

bool scr_http_res_write_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  double expected;
  if (r->head_sent && scr_http_res_expected_length(r, &expected) &&
      (double)(r->strict_bytes_written + (data->len * scr_bytes_elem_size(data->elem))) > expected) {
    r->strict_bytes_written += (data->len * scr_bytes_elem_size(data->elem));
    scr_http_res_length_mismatch(r, expected);
    r->strict_bytes_written -= (data->len * scr_bytes_elem_size(data->elem));
    return false;
  }
  if (r->strict_content_length) r->strict_bytes_written += (data->len * scr_bytes_elem_size(data->elem));
  if (scr_http_res_reject_body_write(r)) return false;
  scr_http_res_autocork(r);
  scr_http_res_write_raw(r, (const char *)data->data, (data->len * scr_bytes_elem_size(data->elem)));
  return scr_http_res_write_backpressure(r);
}

/* res.flushHeaders(): the head goes out NOW (streaming framing — chunked
 * unless the user fixed the length; the h2 lane's HEADERS frame). */
void scr_http_res_flush_headers(ScrHttpRes *r) {
  if (r->held_head_len > 0 && r->corked > 0 && !r->finished) {
    r->cork_wrote = true; /* the uncork sends it, as Node's corked socket does */
    return;
  }
  if (r->held_head_len > 0 && r->corked == 0 && !r->finished) {
    ScrHttpBuf head = {r->held_head, r->held_head_len, r->held_head_cap};
    r->held_head = NULL;
    r->held_head_len = r->held_head_cap = 0;
    if (r->sock) scr_net_sock_write_native(r->sock, head.data, head.len);
    free(head.data);
    return;
  }
  if (!r->head_sent && !r->finished) scr_http_res_send_head(r, -1);
}

void scr_http_res_add_trailers(ScrHttpRes *r, ScrArr *pairs /*borrowed*/) {
  if (r->finished) return;
  scr_http_trailers_replace(&r->trailers, pairs);
}

/* cork()/uncork(): the count IS res.writableCorked; the last uncork
 * flushes the coalesced bytes as one write. */
void scr_http_res_cork(ScrHttpRes *r) { r->corked++; }

void scr_http_res_uncork(ScrHttpRes *r) {
  if (r->corked == 0) return;
  if (--r->corked == 0) scr_http_res_cork_flush(r);
}

double scr_http_res_writable_corked(ScrHttpRes *r) { return (double)r->corked; }

/* ── OutgoingMessage write backpressure (Node's writableLength, write()'s
 * answer and 'drain') ─────────────────────────────────────────────────
 * Node sizes the message's buffer at getDefaultHighWaterMark() (64 KiB
 * since Node 22) and counts what has not reached the wire: the corked
 * chunk bytes with their chunk framing, a head that has been built but not
 * sent, and the socket's own unsent bytes. */
static size_t scr_http_hex_digits(size_t v) {
  size_t digits = 1;
  while (v >= 16) {
    v >>= 4;
    digits++;
  }
  return digits;
}

double scr_http_res_writable_length(ScrHttpRes *r) {
  double buffered = 0;
  if (r->cork_len != 0) {
    /* Node's kChunkedLength accounting: the payload bytes, ONE chunk's
     * framing when the body is chunked (the corked writes go out as one
     * chunk), and the held head while it has not been sent. */
    buffered = (double)r->cork_len;
    if (r->chunked && r->h2_stream == NULL)
      buffered += (double)(scr_http_hex_digits(r->cork_len) + 4);
    if (r->held_head_len > 0) buffered += (double)r->held_head_len;
  }
  if (r->sock != NULL) buffered += scr_net_sock_writable_length(r->sock);
  return buffered;
}

bool scr_http_res_writable_need_drain(ScrHttpRes *r) {
  return r->need_drain && !r->destroyed && !r->finished;
}

void scr_http_res_on_drain(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->finished || r->destroyed) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->drain_ls, cb, NULL, once);
}

/* The socket's own drain can be the moment the message's buffer empties:
 * the pending write put bytes into the socket's buffer rather than the
 * message's. Node's OutgoingMessage hears it as the socket uncorking;
 * this arm is registered only while a false write is pending. */
static void scr_http_res_maybe_drain(ScrHttpRes *r);
static void scr_http_res_arm_wcb(ScrHttpRes *r);

static void scr_http_res_socket_drained_nt(ScrClosure *cb) {
  ScrHttpRes *r = scr_box_get_ref(cb->caps[0]);
  if (r == NULL) return; /* the response settled: nothing waits on it */
  r->drain_wait = false;
  scr_http_res_drop_box(&r->drain_box);
  scr_http_res_maybe_drain(r);
}

/* The socket's write buffer is where a pending false write's bytes sit: the
 * socket's write-completion callback is the moment they are all out (the
 * sweep's answer, the same one Node's afterWrite arms 'drain' from).
 * Registered only while a false write is pending, so `socket.listeners`
 * never shows it. */
static void scr_http_res_arm_socket_drain(ScrHttpRes *r) {
  if (r->drain_wait || r->sock == NULL) return;
  r->drain_wait = true;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_res_socket_drained_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_ptr_keep_v, &scr_http_ptr_drop_v, NULL);
  scr_box_set_ref(cb->caps[0], r);
  r->drain_box = scr_box_retain(cb->caps[0]);
  scr_net_sock_on_write_flush(r->sock, cb);
}

static void scr_http_res_maybe_drain(ScrHttpRes *r) {
  if (!r->need_drain || r->finished || r->destroyed) return;
  /* 'drain' follows the socket's buffer. The message's own corked bytes
   * leave at the cork flush (which drains again), so arming the socket for
   * bytes it does not hold would wait on a flush that never comes and leave
   * the loop turning on a waiter no event can satisfy. */
  if (r->sock != NULL && scr_net_sock_writable_length(r->sock) != 0) {
    scr_http_res_arm_socket_drain(r);
    return;
  }
  if (scr_http_res_writable_length(r) != 0) return;
  r->need_drain = false;
  /* Node emits 'drain' asynchronously: a handler that writes the next chunk
   * must not re-enter this write's stack (a drain-driven upload would grow
   * the native stack with every chunk) */
  r->need_drain = false;
  if (!scr_net_ls_has_live(&r->drain_ls)) return;
  scr_http_res_retain(r);
  scr_net_fire0_this(&r->drain_ls, r, SCR_DYNH_HTTP_RES);
  scr_http_res_release(r);
}

/* write()'s answer: Node's `writableLength < writableHighWaterMark`, and a
 * false answer makes the next empty buffer emit 'drain'. */
static bool scr_http_res_write_backpressure(ScrHttpRes *r) {
  bool ok = scr_http_res_writable_length(r) < r->hwm;
  if (!ok) r->need_drain = true;
  scr_http_res_maybe_drain(r);
  return ok;
}

/* res.writableHighWaterMark and res.writableObjectMode: the server's
 * highWaterMark, which createServer takes from the stream default at that
 * moment (Node's ServerResponse), and false. createServer's highWaterMark
 * option is not accepted. */
double scr_http_res_writable_high_water_mark(ScrHttpRes *r) { return r->hwm; }

bool scr_http_res_writable_object_mode(ScrHttpRes *r) {
  (void)r;
  return false;
}

bool scr_http_res_destroyed_flag(ScrHttpRes *r) { return r->destroyed || r->close_emitted; }

/* res.req — the paired request; a res.req = null write cleared it. */
void scr_http_res_set_req(ScrHttpRes *r, ScrHttpReq *req /*borrowed*/) {
  if (r->req_ref) scr_http_req_release(r->req_ref);
  r->req_ref = req ? scr_http_req_retain(req) : NULL;
}

/* res.setTimeout(ms[, cb]): a server response handles its own timeout
 * event before the server decides whether to destroy the socket. */
void scr_http_res_set_timeout(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  if (r->finished || r->close_emitted || !r->sock) {
    if (cb) scr_closure_release(cb);
    return;
  }
  scr_net_sock_set_timeout(r->sock, ms);
  if (cb) {
    if (!r->h2_stream) scr_net_ls_add(&r->timeout_ls, cb, NULL, false);
    else scr_net_sock_on_timeout(r->sock, cb, true);
  }
}

void scr_http_res_set_timeout_plain(ScrHttpRes *r, double ms) {
  scr_http_res_set_timeout(r, ms, NULL);
}

static void scr_http_conn_response_finished(struct ScrHttpConn *conn, bool keep_alive);
static void scr_http_queue_res_finish(ScrHttpRes *res);

/* The write callbacks whose chunks waited in the cork buffer reach the
 * socket with the flush (or with end()'s single corked write): they join the
 * socket's list, whose completion runs them at Node's afterWrite. */
static void scr_http_res_wcb_post_pre(ScrHttpRes *r) {
  if (r->wcb_pre_ls.n == 0) return;
  ScrNetLs posted = r->wcb_pre_ls;
  r->wcb_pre_ls = (ScrNetLs){0};
  for (size_t i = 0; i < posted.n; i++)
    scr_net_ls_add(&r->wcb_ls, posted.ls[i].cb, posted.ls[i].fn, posted.ls[i].once);
  free(posted.ls);
}

/* Flush corked bytes as one write (corked already zero, or forced by
 * end()). */
static void scr_http_res_cork_flush(ScrHttpRes *r) {
  /* A head writeHead stored stays held until a write sends it: Node's
   * uncork() with no write while corked sends nothing. */
  bool wrote = r->cork_wrote;
  r->cork_wrote = false;
  /* the callbacks whose chunks waited in the cork buffer reach the socket
   * with this flush (a zero-byte batch completes at it too) */
  scr_http_res_wcb_post_pre(r);
  if (r->cork_len == 0 && (r->held_head_len == 0 || !wrote)) {
    /* nothing to send, but a write with no bytes still completes its
     * callback at the flush */
    scr_http_res_arm_wcb(r);
    return;
  }
  char *held = r->cork_buf;
  size_t held_len = r->cork_len;
  r->cork_buf = NULL;
  r->cork_len = r->cork_cap = 0;
  scr_http_res_write_raw(r, held, held_len);
  free(held);
  /* the flush empties the message's own buffer: a pending false write's
   * 'drain' follows here (or at the socket's own drain when the bytes are
   * still in its buffer) */
  scr_http_res_maybe_drain(r);
  /* write(chunk, cb)s that went into this batch complete with it */
  scr_http_res_arm_wcb(r);
}

static void scr_http_res_end_raw(ScrHttpRes *r, const char *data, size_t len) {
  if (r->finished) return;
  if (!r->end_ctx_set && r->h2_stream == NULL) {
    r->end_ctx_set = true;
    r->end_als = scr_als_capture();
  }
  double expected;
  if (len > 0 && r->head_sent && scr_http_res_expected_length(r, &expected) &&
      (double)(r->strict_bytes_written + len) != expected) {
    r->strict_bytes_written += len;
    scr_http_res_length_mismatch(r, expected);
    r->strict_bytes_written -= len;
    return;
  }
  if (r->strict_content_length) r->strict_bytes_written += len;
  if (len > 0 && scr_http_res_reject_body_write(r)) return;
  if (r->corked > 0 || r->cork_len > 0) {
    /* end() flushes every cork level (Node) — the body streamed, so the
     * framing below takes the already-committed streaming path. A corked
     * chunked message buffers end()'s chunk too: one chunk goes out. */
    /* the corked writes' callbacks go with the bytes either way: the
     * one-write path below does not run the cork flush */
    scr_http_res_wcb_post_pre(r);
    if (r->corked > 0 && r->head_sent && r->chunked && r->h2_stream == NULL && len > 0) {
      scr_http_cork_buffer(&r->cork_buf, &r->cork_len, &r->cork_cap, data, len);
      data = "";
      len = 0;
    }
    r->corked = 0;
    if (r->head_sent && r->chunked && r->h2_stream == NULL && len == 0 && r->sock &&
        (r->cork_len > 0 || (r->held_head_len > 0 && r->cork_wrote))) {
      /* end() of a corked chunked message: the held head, the corked
       * chunk and the terminator leave as one write, as Node's corked
       * socket sends them (one writev instead of two sends). */
      r->cork_wrote = false;
      ScrHttpBuf head = {r->held_head, r->held_head_len, r->held_head_cap};
      r->held_head = NULL;
      r->held_head_len = r->held_head_cap = 0;
      char *held = r->cork_buf;
      size_t held_len = r->cork_len;
      r->cork_buf = NULL;
      r->cork_len = r->cork_cap = 0;
      scr_http_res_emit(r, head.len > 0 ? &head : NULL, held, held_len, true);
      free(held);
      free(head.data);
      if (scr_exc_pending()) return;
      goto finished;
    }
    scr_http_res_cork_flush(r);
    if (scr_exc_pending()) return;
    if (r->finished) return; /* a teardown inside the flush */
  }
  if (r->h2_stream != NULL) {
    if (!r->head_sent) scr_http_res_send_head(r, (long long)len);
    scr_http_h2_ops->end(r->h2_stream, data, len);
    r->finished = true;
    scr_http_queue_res_finish(r);
    return;
  }
  if (!r->head_sent) {
    /* whole body known NOW: Content-Length framing, Node's implicit head,
     * head + body (+ the chunked terminator) as one write */
    ScrHttpBuf head = {NULL, 0, 0};
    if (!scr_http_res_build_head(r, (long long)len, &head)) return;
    if (!scr_exc_pending()) scr_http_res_emit(r, &head, data, len, r->chunked);
    free(head.data);
    if (scr_exc_pending()) return;
  } else {
    /* a head writeHead stored leaves with end()'s data */
    ScrHttpBuf head = {r->held_head, r->held_head_len, r->held_head_cap};
    r->held_head = NULL;
    r->held_head_len = r->held_head_cap = 0;
    scr_http_res_emit(r, head.len > 0 ? &head : NULL, data, len, r->chunked);
    free(head.data);
  }
finished:
  if (scr_http_res_expected_length(r, &expected) &&
      (double)r->strict_bytes_written != expected) {
    scr_http_res_length_mismatch(r, expected);
    return;
  }
  r->finished = true;
  if (r->prefinish_ls.n > 0) {
    /* a listener may drop the last other reference to the response */
    scr_http_res_retain(r);
    scr_net_fire0_this(&r->prefinish_ls, r, SCR_DYNH_HTTP_RES);
    scr_net_ls_drop(&r->prefinish_ls);
    scr_http_res_release(r);
  }
  scr_http_queue_res_finish(r);
  if (r->conn) scr_http_conn_response_finished(r->conn, r->keep_alive);
}

void scr_http_res_end(ScrHttpRes *r) { scr_http_res_end_raw(r, "", 0); }

void scr_http_res_end_str(ScrHttpRes *r, ScrStr *data /*borrowed*/) {
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_http_res_end_raw(r, bytes, data->len);
  scr_str_utf8_end(owned);
}

void scr_http_res_end_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  scr_http_res_end_raw(r, (const char *)data->data, (data->len * scr_bytes_elem_size(data->elem)));
}

/* writeHead's status check: Node truncates the code to an int32 and
 * throws ERR_HTTP_INVALID_STATUS_CODE outside 100..999. */
static bool scr_http_res_status_valid(ScrHttpRes *r, double status) {
  if (r->h2_stream != NULL || (status >= 100 && status < 1000)) return true;
  char num[32];
  size_t n = scr_f64_to_str(status, num);
  char msg[64];
  int len = snprintf(msg, sizeof msg, "Invalid status code: %.*s", (int)n, num);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_HTTP_INVALID_STATUS_CODE");
  return false;
}

/* writeHead's statusMessage check: an assigned reason phrase must be header
 * content. Node validates it before it processes the headers argument (a
 * literal's earlier writeHead may have stored an invalid reason). */
static bool scr_http_res_status_msg_valid(ScrHttpRes *r) {
  if (r->status_msg == NULL || scr_http_header_text_valid(r->status_msg)) return true;
  static const char msg[] = "Invalid character in statusMessage";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_CHAR");
  return false;
}

/* The checks writeHead runs before it stores any header. */
static bool scr_http_res_write_head_ready(ScrHttpRes *r, double status) {
  return scr_http_res_headers_unsent(r, "write") && scr_http_res_status_valid(r, status) &&
         scr_http_res_status_msg_valid(r);
}

void scr_http_res_write_head(ScrHttpRes *r, double status) {
  if (!scr_http_res_write_head_ready(r, status)) return;
  r->status = (int)status;
  if (r->h2_stream != NULL) {
    scr_http_res_send_head(r, -1);
    /* Node's h2 compatibility writeHead stores the status in the readable
     * header map as ":status" (a number); the wire takes it from the
     * respond status instead, and this line is added after the head is out
     * so it never reaches the encoder. */
    if (scr_exc_pending()) return;
    char buf[16];
    int n = snprintf(buf, sizeof buf, "%d", (int)status);
    ScrStr *name = scr_str_new(":status", 7);
    ScrStr *value = scr_str_new(buf, (size_t)n);
    scr_http_res_insert_header(r, r->nheaders, name, value, SCR_HTTP_HV_NUM);
    scr_str_release(name);
    scr_str_release(value);
    return;
  }
  if (scr_http_res_has_header(r, "expect")) {
    scr_http_res_send_head(r, -1); /* Node: an explicit writeHead means chunked unless CL was set */
    return;
  }
  /* Node's writeHead stores the head (_storeHeader) and the first write(),
   * end() or flushHeaders() sends it, with that write's data in one
   * socket write; an Expect header sends it at once. Chunked unless the
   * user set Content-Length. */
  ScrHttpBuf held = {NULL, 0, 0};
  if (!scr_http_res_build_head(r, -1, &held)) return;
  r->held_head = held.data;
  r->held_head_len = held.len;
  r->held_head_cap = held.cap;
}

/* writeHead(status, { ...literal headers... }): the packed form — names
 * and values arrive as parallel string arrays (evaluation order was the
 * literal's), each setHeader'd, then the head goes out. */
/* writeHead(status, headers) with a CHECKED-DYNAMIC headers value (an
 * untyped JS helper's parameter — the suite's test(headers) idiom): OBJ
 * entries setHeader in insertion order (strings verbatim, numbers via
 * ToString, arrays one line per element), then the head goes out.
 * undefined/null headers are the plain head; other kinds throw the
 * ERR_INVALID_ARG_TYPE-flavored fence. */
/* Headers a bare writeHead writes are wire-only: Node keeps no readable map
 * for them unless a header was set beforehand. The h2 compatibility
 * response has no such state (its writeHead sets each header), so only an
 * HTTP/1 response marks them. */
static void scr_http_res_mark_wire_only(ScrHttpRes *r) {
  for (size_t i = 0; i < r->nheaders; i++) r->hkinds[i] |= SCR_HTTP_HV_WIRE_ONLY;
}

/* A writeHead that throws stores nothing in Node when no header map existed
 * before it (a setHeader or appendHeader keeps what it merged). Drops the
 * lines this call inserted past `before`, and the map-created flag if this
 * call was what set it. */
static void scr_http_res_rollback_headers(ScrHttpRes *r, size_t before, bool map_existed) {
  while (r->nheaders > before) {
    size_t i = --r->nheaders;
    scr_str_release(r->hnames[i]);
    scr_str_release(r->hvalues[i]);
  }
  if (!map_existed) r->header_map_created = false;
}

void scr_http_res_write_head_dyn(ScrHttpRes *r, double status, const ScrDyn *headers) {
  if (!scr_http_res_write_head_ready(r, status)) return;
  if (headers->kind == SCR_DYN_UNDEF || headers->kind == SCR_DYN_NULL) {
    scr_http_res_write_head(r, status);
    return;
  }
  if (headers->kind != SCR_DYN_OBJ) {
    scr_dyn_arg_type_fail("headers", "an instance of Object", headers);
    return;
  }
  bool merge_into_map = r->header_map_created;
  bool wire_only = !merge_into_map && r->h2_stream == NULL;
  size_t before = r->nheaders;
  for (size_t i = 0; i < scr_dyn_obj_count(headers); i++) {
    ScrDynProp e = scr_dyn_obj_prop_at(headers, i);
    const ScrDyn *v = e.value;
    ScrStr *name = scr_str_new(e.key, e.key_len);
    if (v->kind == SCR_DYN_STR) {
      scr_http_res_set_header(r, name, v->v.str);
    } else {
      /* numbers, arrays (one line per element) and other values, as
       * setHeader stores them */
      scr_http_res_set_header_dyn(r, name, (ScrDyn *)v);
    }
    scr_str_release(name);
    if (scr_exc_pending()) {
      if (wire_only) scr_http_res_rollback_headers(r, before, merge_into_map);
      return;
    }
  }
  if (wire_only) scr_http_res_mark_wire_only(r);
  scr_http_res_write_head(r, status);
  if (wire_only && scr_exc_pending()) scr_http_res_rollback_headers(r, before, false);
}

void scr_http_res_write_head_n(ScrHttpRes *r, double status, ScrArr *names, ScrArr *values) {
  if (!scr_http_res_write_head_ready(r, status)) return;
  size_t n = (size_t)scr_arr_len(names);
  bool merge_into_map = r->header_map_created;
  bool wire_only = !merge_into_map && r->h2_stream == NULL;
  size_t before = r->nheaders;
  for (size_t i = 0; i < n; i++) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(names, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(values, (double)i);
    scr_http_res_set_header(r, name, value);
    scr_str_release(name);
    scr_str_release(value);
    if (scr_exc_pending()) {
      if (wire_only) scr_http_res_rollback_headers(r, before, merge_into_map);
      return;
    }
  }
  if (wire_only) scr_http_res_mark_wire_only(r);
  scr_http_res_write_head(r, status);
  if (wire_only && scr_exc_pending()) scr_http_res_rollback_headers(r, before, false);
}

/* writeHead(status, record): the flat [k0, v0, k1, v1, ...] pairs the
 * env.pairs helper produces — each entry setHeader'd, then the head goes
 * out (undefined-valued entries were dropped by the helper, the Node-
 * drops-undefined env rule; Node's writeHead would throw on them). */
void scr_http_res_write_head_pairs(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed*/) {
  if (!scr_http_res_write_head_ready(r, status)) return;
  size_t n = (size_t)scr_arr_len(pairs);
  if (n % 2 != 0) {
    /* Node's flat/tuple array form requires name/value pairs. */
    ScrDyn *list = scr_dyn_new_arr();
    for (size_t i = 0; i < n; i++) {
      ScrStr *item = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
      scr_dyn_arr_push(list, scr_dyn_new_str(item));
      scr_str_release(item);
    }
    scr_http_req_odd_headers_fail("response.writeHead", list);
    scr_dyn_release(list);
    return;
  }
  bool merge_into_map = r->header_map_created;
  bool wire_only = !merge_into_map && r->h2_stream == NULL;
  if (wire_only) {
    /* An Expect header makes writeHead send the head at once, and that
     * path reads the stored header map: keep the array route for it. */
    bool has_expect = false;
    for (size_t i = 0; i + 1 < n && !has_expect; i += 2) {
      ScrStr *name = (ScrStr *)scr_arr_peek_ref(pairs, (double)i);
      has_expect = scr_http_name_is(name, "expect");
    }
    if (!has_expect) {
      r->status = (int)status;
      ScrHttpBuf wire = {NULL, 0, 0};
      ScrHttpWireInfo info;
      memset(&info, 0, sizeof info);
      for (size_t i = 0; i + 1 < n; i += 2) {
        ScrStr *name = (ScrStr *)scr_arr_peek_ref(pairs, (double)i);
        ScrStr *value = (ScrStr *)scr_arr_peek_ref(pairs, (double)(i + 1));
        if (!scr_http_res_header_valid(r, name, value)) {
          free(wire.data);
          return;
        }
        scr_http_res_wire_line(&wire, &info, name, value);
      }
      ScrHttpBuf head;
      if (!scr_http_res_build_head_wire(r, -1, wire.data, wire.len, &info, &head)) {
        free(wire.data);
        return;
      }
      free(wire.data);
      /* Every pair validated: install the framing state this head declared. */
      r->wire_has_content_length = info.wire_has_content_length;
      r->wire_content_length = info.wire_content_length;
      r->wire_has_transfer_encoding = info.wire_has_transfer_encoding;
      r->held_head = head.data;
      r->held_head_len = head.len;
      r->held_head_cap = head.cap;
      return;
    }
  }
  size_t before = r->nheaders;
  size_t lines = n / 2;
  if (lines) scr_http_res_reserve_headers(r, r->nheaders + lines);
  /* The pairs are borrowed; remembering the names already seen (also
   * borrowed) makes the repeated-name test a scan without a retain or
   * release per comparison. */
  ScrStr *stack_seen[16];
  ScrStr **seen = stack_seen;
  if (lines > 16) {
    seen = malloc(lines * sizeof *seen);
    if (!seen) scr_http_oom();
  }
  size_t seen_count = 0;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_peek_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_peek_ref(pairs, (double)(i + 1));
    /* A REPEATED name within this pairs array is an ARRAY-VALUED header
     * (["a", "b"] expands to consecutive same-name pairs): the first
     * occurrence replaces any earlier setHeader (Node's writeHead-wins
     * merge), the repeats APPEND — Node writes one line per element. */
    bool repeat = false;
    for (size_t j = 0; j < seen_count && !repeat; j++)
      repeat = scr_http_name_eq(seen[j], name);
    if (repeat) {
      scr_http_res_append_header(r, name, value);
    } else {
      seen[seen_count++] = name;
      if (merge_into_map) scr_http_res_set_header(r, name, value);
      else scr_http_res_set_header_unique(r, name, value);
    }
    if (scr_exc_pending()) {
      if (seen != stack_seen) free(seen);
      if (wire_only) scr_http_res_rollback_headers(r, before, merge_into_map);
      return;
    }
  }
  if (seen != stack_seen) free(seen);
  if (wire_only) scr_http_res_mark_wire_only(r);
  scr_http_res_write_head(r, status);
  if (wire_only && scr_exc_pending()) scr_http_res_rollback_headers(r, before, false);
}

/* writeHead(status, object): Node's two paths. Without earlier headers the
 * literal's keys serialize as written — differently cased keys are their
 * own lines and array values one line per element. With prior setHeader
 * calls Node's progressive path removes every listed key, then setHeader
 * applies each in order, so a later differently cased key replaces the
 * earlier one. */
void scr_http_res_write_head_object(ScrHttpRes *r, double status, ScrArr *names /*borrowed*/,
                                    ScrArr *values /*borrowed*/) {
  if (!scr_http_res_write_head_ready(r, status)) return;
  size_t n = (size_t)scr_arr_len(names);
  bool progressive = r->header_map_created;
  bool wire_only = !progressive && r->h2_stream == NULL;
  size_t before = r->nheaders;
  if (progressive) {
    for (size_t i = 0; i < n; i++) {
      ScrStr *name = (ScrStr *)scr_arr_get_ref(names, (double)i);
      scr_http_res_drop_named(r, name);
      scr_str_release(name);
    }
  }
  for (size_t i = 0; i < n; i++) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(names, (double)i);
    ScrDyn *value = (ScrDyn *)scr_arr_get_ref(values, (double)i);
    if (progressive) {
      scr_http_res_set_header_dyn(r, name, value);
    } else if (scr_http_res_header_valid(r, name, NULL)) {
      /* The fast path still validates every value: append_header runs the
       * header-content check the pairs path uses, so a CR/LF value raises
       * ERR_INVALID_CHAR instead of reaching the wire. Array values write
       * one line per element. */
      ScrDyn *plain = scr_http_header_value_plain(value);
      if (plain != NULL) {
        size_t reps = plain->kind == SCR_DYN_ARR ? plain->v.arr.len : 1;
        ScrStr **texts = reps > 0 ? malloc(reps * sizeof *texts) : NULL;
        if (reps > 0 && texts == NULL) scr_http_oom();
        size_t ready = 0;
        for (size_t k = 0; k < reps && !scr_exc_pending(); k++) {
          const ScrDyn *one = plain->kind == SCR_DYN_ARR ? plain->v.arr.items[k] : plain;
          ScrStr *text = scr_http_header_value_text(name, one);
          if (text == NULL) break;
          if (!scr_http_res_header_valid(r, name, text)) {
            scr_str_release(text);
            break;
          }
          texts[ready++] = text;
        }
        /* Node validates the whole write before it stores any header: an
         * invalid element leaves no partial line behind. */
        if (!scr_exc_pending() && ready == reps) {
          for (size_t k = 0; k < ready; k++) scr_http_res_append_header(r, name, texts[k]);
        }
        for (size_t k = 0; k < ready; k++) scr_str_release(texts[k]);
        free(texts);
      }
      scr_dyn_release(plain);
    }
    scr_str_release(name);
    scr_dyn_release(value);
    if (scr_exc_pending()) {
      if (wire_only) scr_http_res_rollback_headers(r, before, progressive);
      return;
    }
  }
  if (wire_only) scr_http_res_mark_wire_only(r);
  scr_http_res_write_head(r, status);
  if (wire_only && scr_exc_pending()) scr_http_res_rollback_headers(r, before, false);
}

/* res.destroy(): tears the connection down NOW (mid-stream RST is the
 * point — portless aborts a proxied response with it); 'close' follows
 * through the teardown path. Node-matched: no 'error' from a destroy. */
void scr_http_res_destroy(ScrHttpRes *r) {
  r->destroyed = true;
  if (r->h2_stream != NULL) {
    /* h2 compat: destroy the STREAM (RST), never the shared session */
    scr_http_h2_ops->destroy(r->h2_stream);
    return;
  }
  if (r->sock) scr_net_sock_destroy(r->sock);
}

void scr_http_res_on_close(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->close_ls, cb, NULL, once);
}

#ifdef SCR_HTTP_SERVER_META
/* The list an SCR_HTTP_RES_OFF_* kind names; NULL for a kind this
 * response does not have. */
static ScrNetLs *scr_http_res_event_list(ScrHttpRes *r, double kind) {
  switch ((int)kind) {
  case SCR_HTTP_RES_OFF_CLOSE: return &r->close_ls;
  case SCR_HTTP_RES_OFF_FINISH: return &r->finish_ls;
  case SCR_HTTP_RES_OFF_PREFINISH: return &r->prefinish_ls;
  case SCR_HTTP_RES_OFF_DRAIN: return &r->drain_ls;
  default: return NULL;
  }
}

/* res.off(event, cb) / removeListener: the LAST listener standing for the
 * same function leaves the event's list (Node's removal order). */
void scr_http_res_off(ScrHttpRes *r, ScrClosure *cb /*borrowed*/, double kind) {
  ScrNetLs *l = scr_http_res_event_list(r, kind);
  if (l != NULL) scr_net_ls_remove_last(l, cb);
}
#endif

/* ── the deferred-emit queue (scr_net.c's proto sweep drains it) ───────
 *
 * 'close' on requests/responses and the client's own 'close' fire a
 * sweep pass AFTER the work that flagged them — Node's ordering (the
 * handler's synchronous tail runs first; res 'close' precedes req
 * 'close'; the client's res 'end' precedes req 'close' precedes res
 * 'close'). RES_ABORTED is the mid-body premature-close 'error' on a
 * client response ("aborted", Node's message) — queued between the
 * client close and the response close, the oracle-pinned order. Each
 * entry holds +1 on its handle; firing settles the handle (listener
 * lists drop — the cycle story). */

enum {
  SCR_HTTP_EMIT_RES_CLOSE = 1,   /* ScrHttpRes */
  SCR_HTTP_EMIT_REQ_CLOSE = 2,   /* ScrHttpReq */
  SCR_HTTP_EMIT_REQ_ABORTED = 3, /* ScrHttpReq: 'error' ("aborted") */
  SCR_HTTP_EMIT_CLIENT_CLOSE = 4, /* ScrHttpClientReq */
  SCR_HTTP_EMIT_RES_FINISH = 5,  /* ScrHttpRes: the end(cb) callbacks */
  SCR_HTTP_EMIT_REQ_DRAIN = SCR_HTTP_EMIT_REQ_DRAIN_K, /* ScrHttpReq: resume()'s drain */
  SCR_HTTP_EMIT_RES_WCB = 7,     /* ScrHttpRes: write(chunk, cb) callbacks */
  SCR_HTTP_EMIT_CLIENT_SOCKET = 8, /* ScrHttpClientReq: assigned socket */
  SCR_HTTP_EMIT_CLIENT_FINISH = 9, /* ScrHttpClientReq: outgoing body flushed */
  SCR_HTTP_EMIT_CLIENT_ABORT = 10, /* ScrHttpClientReq: abort() notification */
  SCR_HTTP_EMIT_CLIENT_DESTROY_ERROR = 11, /* ScrHttpClientReq: destroy(err) before a dial */
  SCR_HTTP_EMIT_CLIENT_WAE = 12, /* ScrHttpClientReq: a write after end() */
  SCR_HTTP_EMIT_CLIENT_WCB = 13, /* ScrHttpClientReq: write(chunk, cb) callbacks */
  SCR_HTTP_EMIT_CLIENT_WAE_CB = 14, /* ScrHttpWaeCb: the late write callback, ahead of WAE */
  SCR_HTTP_EMIT_CLIENT_DRAIN = 15, /* ScrHttpClientReq: 'drain', off the write stack */
  /* The iterator's early return destroys the message (Node's iterator
   * return destroys its stream); off the returning stack so code after the
   * loop, such as the response's end(), still runs first. */
  SCR_HTTP_EMIT_REQ_ITER_DESTROY = SCR_HTTP_EMIT_REQ_ITER_DESTROY_K, /* ScrHttpReq */
  SCR_HTTP_EMIT_REQ_DESTROY_ERROR = 17, /* ScrHttpReq: destroy(err)'s 'error' */
  SCR_HTTP_EMIT_CLIENT_ERROR = 18 /* ScrHttpClientErr: destroy(err)'s 'clientError' */
};

typedef struct {
  int kind;
  void *h; /* +1 */
} ScrHttpEmit;

struct ScrHttpSrvCtx;

/* destroy(err) on a server message destroys its socket with that error, and
 * Node's socket error handler reports the error to the server's
 * 'clientError' listeners. The connection is gone by the sweep, so the emit
 * holds everything the listeners need on its own. */
typedef struct {
  struct ScrHttpSrvCtx *srv; /* +1 */
  ScrNetSocket *sock;        /* +1 */
  ScrError *err;             /* +1: the error destroy() was given */
  ScrAlsCtx *als;            /* +1: the destroying handler's context */
} ScrHttpClientErr;

static void scr_http_client_err_release(ScrHttpClientErr *p);
static bool scr_http_srv_fire_client_error(struct ScrHttpSrvCtx *srv, ScrNetSocket *sock,
                                           ScrError *e /*borrowed*/);
static void scr_http_queue_client_error(struct ScrHttpConn *conn, ScrError *err /*borrowed*/);

/* A write callback answered for a message that cannot write: the queue runs
 * it ahead of the write-after-end 'error' the same call reports (Node's
 * callback-before-error order). */
typedef struct {
  struct ScrHttpClientReq *c; /* +1 */
  ScrClosure *listener;       /* +1 */
  bool destroyed;             /* ERR_STREAM_DESTROYED instead of WRITE_AFTER_END */
  /* The AsyncLocalStorage context active when the write was queued (+1): the
   * request's own snapshot is dropped at settle, but a callback queued from a
   * 'close' listener must still run in the dispatching store. */
  ScrAlsCtx *als;
} ScrHttpWaeCb;

static SCR_TL ScrHttpEmit *scr_http_emits = NULL;
static SCR_TL size_t scr_http_emits_head = 0, scr_http_emits_len = 0, scr_http_emits_cap = 0;

static void scr_http_client_release_internal(struct ScrHttpClientReq *c);
static void scr_http_client_settle(struct ScrHttpClientReq *c);
static void scr_http_client_queue_close(struct ScrHttpClientReq *c);
static void scr_http_client_fire_error_cb(ScrClosure *listener, const char *code,
                                          const char *message);
static void scr_http_client_emit_socket(struct ScrHttpClientReq *c);
static void scr_http_client_emit_drain(struct ScrHttpClientReq *c);
static void scr_http_client_emit_finish(struct ScrHttpClientReq *c);
static void scr_http_client_queue_wcb_handoff(struct ScrHttpClientReq *c);
static void scr_http_client_emit_destroy_error(struct ScrHttpClientReq *c);
static void scr_http_client_emit_write_after_end(struct ScrHttpClientReq *c);
static void scr_http_client_emit_abort(struct ScrHttpClientReq *c);

/* Exit-time flag (set by the atexit cleanup, which runs BEFORE the net
 * unit's — atexit LIFO, http installs after net): once the emits queue
 * has drained for the last time, teardown paths that would queue close
 * emits (scr_net_cleanup_atexit freeing in-flight parsers) discard the
 * payload instead — nothing will ever sweep again. */
static SCR_TL bool scr_http_exiting = false;

static void scr_http_emit_release(ScrHttpEmit *e);

static void scr_http_emit_push(int kind, void *h /*moves +1*/) {
  if (scr_http_exiting) {
    ScrHttpEmit e = { kind, h };
    scr_http_emit_release(&e);
    return;
  }
  if (scr_http_emits_len == scr_http_emits_cap) {
    /* compact the consumed head first */
    if (scr_http_emits_head > 0) {
      memmove(scr_http_emits, scr_http_emits + scr_http_emits_head,
              (scr_http_emits_len - scr_http_emits_head) * sizeof *scr_http_emits);
      scr_http_emits_len -= scr_http_emits_head;
      scr_http_emits_head = 0;
    }
    if (scr_http_emits_len == scr_http_emits_cap) {
      scr_http_emits_cap = scr_http_emits_cap ? scr_http_emits_cap * 2 : 8;
      scr_http_emits = realloc(scr_http_emits, scr_http_emits_cap * sizeof *scr_http_emits);
      if (!scr_http_emits) scr_http_oom();
    }
  }
  scr_http_emits[scr_http_emits_len].kind = kind;
  scr_http_emits[scr_http_emits_len].h = h;
  scr_http_emits_len++;
}

static void scr_http_emit_release(ScrHttpEmit *e) {
  switch (e->kind) {
  case SCR_HTTP_EMIT_RES_CLOSE:
  case SCR_HTTP_EMIT_RES_WCB:
  case SCR_HTTP_EMIT_RES_FINISH: scr_http_res_release((ScrHttpRes *)e->h); break;
  case SCR_HTTP_EMIT_REQ_CLOSE:
  case SCR_HTTP_EMIT_REQ_DRAIN:
  case SCR_HTTP_EMIT_REQ_ITER_DESTROY:
  case SCR_HTTP_EMIT_REQ_ABORTED:
  case SCR_HTTP_EMIT_REQ_DESTROY_ERROR: scr_http_req_release((ScrHttpReq *)e->h); break;
  case SCR_HTTP_EMIT_CLIENT_CLOSE:
  case SCR_HTTP_EMIT_CLIENT_SOCKET:
  case SCR_HTTP_EMIT_CLIENT_WCB:
  case SCR_HTTP_EMIT_CLIENT_FINISH:
  case SCR_HTTP_EMIT_CLIENT_ABORT:
  case SCR_HTTP_EMIT_CLIENT_WAE:
  case SCR_HTTP_EMIT_CLIENT_DRAIN:
  case SCR_HTTP_EMIT_CLIENT_DESTROY_ERROR:
    scr_http_client_release_internal((struct ScrHttpClientReq *)e->h);
    break;
  case SCR_HTTP_EMIT_CLIENT_WAE_CB: {
    ScrHttpWaeCb *p = (ScrHttpWaeCb *)e->h;
    scr_closure_release(p->listener);
    scr_als_ctx_release(p->als);
    scr_http_client_release_internal(p->c);
    free(p);
    break;
  }
  case SCR_HTTP_EMIT_CLIENT_ERROR: scr_http_client_err_release((ScrHttpClientErr *)e->h); break;
  }
}

/* Enqueue helpers: idempotent per handle (the close_queued flags). */
static void scr_http_queue_res_close(ScrHttpRes *res) {
  if (res->close_queued || res->close_emitted) return;
  res->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_CLOSE, scr_http_res_retain(res));
}

static void scr_http_queue_req_close(ScrHttpReq *req) {
  if (req->close_queued || req->close_emitted) return;
  req->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_REQ_CLOSE, scr_http_req_retain(req));
}

static void scr_http_queue_req_aborted(ScrHttpReq *req) {
  scr_http_emit_push(SCR_HTTP_EMIT_REQ_ABORTED, scr_http_req_retain(req));
}

/* req.destroy(err): the teardown runs now, and the message reports the given
 * error to its 'error' listeners on a later sweep, before 'close' (Node's
 * deferred stream destroy). */
void scr_http_req_destroy_error(ScrHttpReq *r, ScrError *err /*borrowed*/) {
  /* A settled message reports nothing, and an error retained for no event
   * would keep whatever it captured alive: the error is retained only when
   * the deferred 'error' emit is actually queued. The emit is queued
   * whichever listeners exist right now: Node's destroy reports the error
   * on the next tick, so a listener registered after this call still hears
   * it (the fire checks the list then). */
  if (r->close_emitted) return;
  if (!r->destroyed) {
    if (r->destroy_error == NULL) r->destroy_error = scr_error_retain(err);
    /* Node destroys the socket with the error too, so the server's
     * 'clientError' listeners hear it before the message's own 'error'. */
    scr_http_queue_client_error(r->conn, err);
    scr_http_emit_push(SCR_HTTP_EMIT_REQ_DESTROY_ERROR, scr_http_req_retain(r));
  }
  scr_http_req_destroy(r);
  /* A for-await body rejects with this error: the destroy marked the
   * message local, and the deferred emit that clears the error runs on the
   * sweep, so settle the iterator here while both hold. */
  if (!r->close_emitted) scr_http_body_iter_fail(r);
}

/* res.destroy(err): Node reports a ServerResponse's destroy error nowhere on
 * the response (its 'error' listeners do not fire); the connection teardown
 * and the deferred 'close' are the whole observable effect. The server's
 * 'clientError' listeners do hear the error, from the socket teardown. */
void scr_http_res_destroy_error(ScrHttpRes *r, ScrError *err /*borrowed*/) {
  if (!r->destroyed && !r->close_emitted) scr_http_queue_client_error(r->conn, err);
  scr_http_res_destroy(r);
}

/* The end(cb) deferral: 'finish'-time callbacks fire one sweep after the
 * body went out (the handler's synchronous tail runs first, Node's
 * deferred emit — the res 'close' precedent). */
static void scr_http_queue_res_finish(ScrHttpRes *res) {
  if (res->finish_queued || res->unflushed) return;
  /* the offset the socket must have taken for this response to be done:
   * its last byte is the newest accepted byte at this moment */
  if (res->finished && !res->flush_target_set) {
    res->flush_target_set = true;
    if (res->sock != NULL) res->flush_target = scr_net_sock_bytes_written(res->sock);
  }
  res->finish_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_FINISH, scr_http_res_retain(res));
}

/* The response's socket closed before its body went out: 'finish' and the
 * end(cb) callbacks never fire, as in Node, so the ones registered so far
 * are released now (a callback that captures the response would otherwise
 * keep it alive) and later ones are not kept. */
static void scr_http_res_clear_close_watch(ScrHttpRes *res);
static void scr_http_res_close_watch_fired(ScrClosure *cb);

static void scr_http_res_mark_unflushed(ScrHttpRes *res) {
  res->unflushed = true;
  /* 'finish' and the end callbacks can no longer run: the flush that would
   * deliver them is the one that will never come. The waiter's box is
   * cleared so a settled socket cannot find the response through it. */
  res->finish_queued = false;
  res->finish_wait = false;
  scr_http_res_drop_finish_box(res);
  scr_net_ls_drop(&res->prefinish_ls);
  scr_net_ls_drop(&res->finish_ls);
  scr_net_ls_drop(&res->endcb_ls);
  /* a close deferred behind that finish fires now */
  if (res->close_after_finish) {
    scr_http_queue_res_close(res); /* takes its own reference */
    res->close_after_finish = false;
    scr_http_res_clear_close_watch(res);
  }
}

/* res.on('prefinish', cb): Node's OutgoingMessage emits it from end(),
 * synchronously, once the last bytes are handed to the socket and before
 * 'finish'. A response that already ended has emitted it. The HTTP/2
 * compatibility response has no such moment here and refuses by name. */
void scr_http_res_on_prefinish(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->finished || r->unflushed) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->prefinish_ls, cb, NULL, once);
}

/* res.on('finish', cb): fires deferred once the body went out, after the
 * end(cb) callbacks and after the response detached its socket. */
void scr_http_res_on_finish(ScrHttpRes *r, ScrClosure *cb /*moves*/) {
  if (r->unflushed) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->finish_ls, cb, NULL, true);
  if (r->finished) scr_http_queue_res_finish(r);
}

/* res.end(cb)'s callback slot: registered just before the end call. The
 * callbacks run where Node's OutgoingMessage flushes its end callbacks:
 * after writableFinished turns true and before the 'finish' listeners,
 * with the socket still attached. A callback registered after the
 * response finished runs synchronously, where Node passes
 * ERR_STREAM_ALREADY_FINISHED (this surface's callbacks take no
 * arguments). The h2 compat response keeps the 'finish' listener order. */
void scr_http_res_on_end_callback(ScrHttpRes *r, ScrClosure *cb /*moves*/) {
  if (r->h2_stream != NULL) {
    scr_http_res_on_finish(r, cb);
    return;
  }
  if (r->writable_finished) {
    ScrNetLs now = {0};
    scr_net_ls_add(&now, cb, NULL, true);
    scr_net_fire0_this(&now, r, SCR_DYNH_HTTP_RES);
    scr_net_ls_drop(&now);
    return;
  }
  if (r->unflushed) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->endcb_ls, cb, NULL, true);
  if (r->finished) scr_http_queue_res_finish(r);
}

/* res.write(chunk, cb) — Node fires the callback from afterWrite, once the
 * chunk's bytes (or the corked batch holding them) left the socket's write
 * buffer. The socket's write-flush hook is that moment and runs from the
 * sweep, so a callback that writes the next chunk yields to the loop between
 * chunks instead of requeueing in one sweep. */
static void scr_http_res_wcb_flushed(ScrClosure *cb) {
  ScrHttpRes *r = scr_box_get_ref(cb->caps[0]);
  r->wcb_sock_armed = false;
  scr_net_fire0_this(&r->wcb_ls, r, SCR_DYNH_HTTP_RES);
  /* callbacks a firing callback added stay for the next flush */
  scr_http_res_release(r);
}

static void scr_http_res_arm_wcb(ScrHttpRes *r) {
  if (r->wcb_sock_armed || r->sock == NULL || r->wcb_ls.n == 0) return;
  r->wcb_sock_armed = true;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_res_wcb_flushed, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_res_retain_v, &scr_http_res_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http_res_retain(r));
  scr_net_sock_on_write_flush(r->sock, cb);
}

void scr_http_res_on_write_flush(ScrHttpRes *r, ScrClosure *cb /*moves*/) {
  if (r->close_emitted || r->destroyed) {
    /* a late write on a settled response answers its callback once, off the
     * writing stack, so nothing holds the response through the callback */
    scr_next_tick(cb);
    return;
  }
  /* a corked chunk waits in the message's own buffer: its callback joins
   * the socket's list at the cork flush, never at an earlier write's
   * completion */
  if (r->sock != NULL && r->corked > 0) {
    scr_net_ls_add(&r->wcb_pre_ls, cb, NULL, true);
    return;
  }
  scr_net_ls_add(&r->wcb_ls, cb, NULL, true);
  if (r->sock == NULL) {
    /* no socket to flush: the callback still runs on the next sweep */
    if (!r->wcb_queued) {
      r->wcb_queued = true;
      scr_http_emit_push(SCR_HTTP_EMIT_RES_WCB, scr_http_res_retain(r));
    }
    return;
  }
  scr_http_res_arm_wcb(r);
}

static bool scr_http_proto_pending(void) { return scr_http_emits_head < scr_http_emits_len; }

static ScrAlsCtx *scr_http_client_ctx(struct ScrHttpClientReq *c);

/* The context an emit's handle was created in (borrowed). */
static ScrAlsCtx *scr_http_emit_ctx(const ScrHttpEmit *e) {
  switch (e->kind) {
  case SCR_HTTP_EMIT_RES_CLOSE:
  case SCR_HTTP_EMIT_RES_FINISH: {
    const ScrHttpRes *res = (const ScrHttpRes *)e->h;
    return res->end_ctx_set ? res->end_als : res->als;
  }
  case SCR_HTTP_EMIT_RES_WCB: return ((ScrHttpRes *)e->h)->als;
  case SCR_HTTP_EMIT_REQ_CLOSE:
  case SCR_HTTP_EMIT_REQ_DRAIN:
  case SCR_HTTP_EMIT_REQ_ITER_DESTROY:
  case SCR_HTTP_EMIT_REQ_ABORTED:
  case SCR_HTTP_EMIT_REQ_DESTROY_ERROR: return ((ScrHttpReq *)e->h)->als;
  case SCR_HTTP_EMIT_CLIENT_ERROR: return ((ScrHttpClientErr *)e->h)->als;
  case SCR_HTTP_EMIT_CLIENT_WAE_CB: return ((ScrHttpWaeCb *)e->h)->als;
  default: return scr_http_client_ctx((struct ScrHttpClientReq *)e->h);
  }
}

/* ── the HTTP/1 server's diagnostics channels ────────────────────────────
 *
 * Node's _http_server publishes three process-global channels for every
 * request that reaches parserOnIncoming:
 *
 *   http.server.response.created  { request, response }
 *   http.server.request.start     { request, response, socket, server }
 *   http.server.response.finish   { request, response, socket, server }
 *
 * response.created publishes from the ServerResponse constructor and
 * request.start just after it, both before the 'request' listeners run (and
 * before the maxRequestsPerSocket and Expect decisions, so a request the
 * server drops or answers 417 still publishes them). response.finish
 * publishes from the server's own 'finish' listener, which Node registers
 * ahead of any the program adds. CONNECT and Upgrade requests never reach
 * the response creation — 'connect'/'upgrade' take the socket raw — so they
 * publish none of these, and the HTTP/2 compatibility layer's responses
 * are not ServerResponses in Node either, so they are excluded here too.
 *
 * Each publish is guarded by hasSubscribers and the message is built only
 * then. The channels belong to the diagnostics-channel unit, which a
 * program links only when it imports node:diagnostics_channel:
 * `scr_optional_dc` is NULL otherwise. Handles resolve lazily and are
 * cached, the registry interning a name for the process. */

enum {
  SCR_HTTP_SRV_DC_RESPONSE_CREATED,
  SCR_HTTP_SRV_DC_REQUEST_START,
  SCR_HTTP_SRV_DC_RESPONSE_FINISH,
  SCR_HTTP_SRV_DC_CHANNELS,
};

static const char *const scr_http_srv_dc_names[SCR_HTTP_SRV_DC_CHANNELS] = {
  "http.server.response.created",
  "http.server.request.start",
  "http.server.response.finish",
};

static SCR_TL ScrDcHandleCache scr_http_srv_dc_cache[SCR_HTTP_SRV_DC_CHANNELS];

/* The channel's handle, or NaN when the unit is not linked. */
static double scr_http_srv_dc_handle(int index) {
  return scr_dc_channel_handle(&scr_http_srv_dc_cache[index], scr_http_srv_dc_names[index]);
}

static bool scr_http_srv_dc_active(int index) {
  return scr_dc_channel_active(&scr_http_srv_dc_cache[index], scr_http_srv_dc_names[index]);
}

static void scr_http_srv_dc_publish(int index, ScrDyn *message /*+1*/) {
  scr_dc_channel_publish(&scr_http_srv_dc_cache[index], scr_http_srv_dc_names[index], message);
}

/* The message's first two fields, in Node's key order: the request and the
 * response the program holds (the same handles its listeners receive). */
static ScrDyn *scr_http_srv_dc_pair(ScrHttpReq *req, ScrHttpRes *res) {
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "request", 7, scr_dyn_new_handle(req, SCR_DYNH_HTTP_REQ));
  scr_dyn_obj_set(message, "response", 8, scr_dyn_new_handle(res, SCR_DYNH_HTTP_RES));
  return message;
}

/* Appends {socket, server}, the parser's connection and its server. */
static void scr_http_srv_dc_add_conn(ScrDyn *message, ScrNetSocket *sock) {
  scr_dyn_obj_set(message, "socket", 6,
                  sock != NULL ? scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET)
                               : scr_dyn_retain(scr_dyn_undefined()));
  ScrNetServer *server = sock != NULL ? scr_net_sock_server(sock) : NULL;
  scr_dyn_obj_set(message, "server", 6,
                  server != NULL ? scr_dyn_new_handle(server, SCR_DYNH_NET_SERVER)
                                 : scr_dyn_retain(scr_dyn_undefined()));
}

/* ServerResponse's constructor: { request, response }, before request.start. */
static void scr_http_srv_dc_response_created(ScrHttpReq *req, ScrHttpRes *res) {
  if (!scr_http_srv_dc_active(SCR_HTTP_SRV_DC_RESPONSE_CREATED)) return;
  scr_http_srv_dc_publish(SCR_HTTP_SRV_DC_RESPONSE_CREATED, scr_http_srv_dc_pair(req, res));
}

/* parserOnIncoming after the response exists: the 'request' listeners run
 * next. */
static void scr_http_srv_dc_request_start(ScrHttpReq *req, ScrHttpRes *res, ScrNetSocket *sock) {
  if (!scr_http_srv_dc_active(SCR_HTTP_SRV_DC_REQUEST_START)) return;
  ScrDyn *message = scr_http_srv_dc_pair(req, res);
  scr_http_srv_dc_add_conn(message, sock);
  scr_http_srv_dc_publish(SCR_HTTP_SRV_DC_REQUEST_START, message);
}

/* The response's 'finish' (Node's resOnFinish listener): { request,
 * response, socket, server }, ahead of the program's finish listeners. Only
 * an HTTP/1 response has a parsed request behind it; the HTTP/2
 * compatibility response is not a ServerResponse in Node. */
static void scr_http_srv_dc_response_finish(ScrHttpRes *res) {
  if (!scr_http_srv_dc_active(SCR_HTTP_SRV_DC_RESPONSE_FINISH)) return;
  ScrHttpReq *req = res->req_ref;
  if (req == NULL || req->h2_stream != NULL) return;
  ScrDyn *message = scr_http_srv_dc_pair(req, res);
  scr_http_srv_dc_add_conn(message, res->sock);
  scr_http_srv_dc_publish(SCR_HTTP_SRV_DC_RESPONSE_FINISH, message);
}

/* A 'finish' held up by the socket's buffer re-queues when the buffer
 * empties: Node's 'finish' follows afterWrite, not a timer. */

/* The response settled before its finish waiter fired ('close'): the waiter
 * is cleared, so the closure holds no response at all. */
static void scr_http_res_drop_finish_box(ScrHttpRes *res) {
  if (res->finish_box == NULL) return;
  ScrBox *box = res->finish_box;
  res->finish_box = NULL;
  scr_box_set_ref(box, NULL);
  scr_box_release(box);
}

/* Clears one socket-owned waiter's box: the closure finds NULL and releases
 * nothing. */
static void scr_http_res_drop_box(ScrBox **slot) {
  if (*slot == NULL) return;
  ScrBox *box = *slot;
  *slot = NULL;
  scr_box_set_ref(box, NULL);
  scr_box_release(box);
}

/* The deferred close's own reference is the socket-close watch's box: it
 * keeps the response alive after the emit that deferred it, and its firing
 * means the socket died before the flush could run. */
static void scr_http_res_clear_close_watch(ScrHttpRes *res) {
  if (res->close_watch != NULL) {
    scr_net_sock_off_close(res->sock, res->close_watch);
    scr_closure_release(res->close_watch);
    res->close_watch = NULL;
  }
  scr_http_res_drop_box(&res->close_box);
}

static void scr_http_res_close_watch_fired(ScrClosure *cb) {
  ScrHttpRes *res = scr_box_get_ref(cb->caps[0]);
  if (res == NULL) return; /* the close ran: nothing waits on the socket */
  /* this entry is firing: drop our handle without asking the closing socket
   * to unregister it again */
  if (res->close_watch != NULL) {
    scr_closure_release(res->close_watch);
    res->close_watch = NULL;
  }
  /* the socket died with bytes still buffered: the finish can never fire, so
   * the deferred close runs now (mark_unflushed re-queues it) */
  if (res->close_after_finish) scr_http_res_mark_unflushed(res);
  scr_http_res_release(res);
}

/* Every socket-owned waiter goes when the response settles. They exist to
 * pace 'finish' and write callbacks against the connection's buffer, and a
 * slow reader with pipelined keep-alive requests would otherwise keep each
 * completed response — and the request it holds — alive until that whole
 * buffer drains. */
static void scr_http_res_drop_waiters(ScrHttpRes *res) {
  scr_http_res_drop_finish_box(res);
  scr_http_res_drop_box(&res->wcb_box);
  scr_http_res_drop_box(&res->drain_box);
}

static void scr_http_res_flush_link(ScrHttpRes *res);
static void scr_http_res_flush_unlink(ScrHttpRes *res);

static void scr_http_res_finish_flushed_nt(ScrClosure *cb) {
  ScrHttpRes *res = scr_box_get_ref(cb->caps[0]);
  if (res == NULL) return; /* the response settled: nothing waits on it now */
  res->finish_wait = false;
  scr_http_res_flush_unlink(res);
  scr_http_res_drop_finish_box(res);
  scr_http_queue_res_finish(res);
}

static void scr_http_res_arm_finish_flush(ScrHttpRes *res) {
  if (res->finish_wait) return;
  res->finish_wait = true;
  scr_http_res_flush_link(res);
  ScrClosure *cb = scr_closure_new((void *)&scr_http_res_finish_flushed_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_ptr_keep_v, &scr_http_ptr_drop_v, NULL);
  scr_box_set_ref(cb->caps[0], res);
  res->finish_box = scr_box_retain(cb->caps[0]);
  scr_net_sock_on_write_flush(res->sock, cb);
}

static void scr_http_proto_sweep(void) {
  while (scr_http_emits_head < scr_http_emits_len) {
    ScrHttpEmit e = scr_http_emits[scr_http_emits_head++];
    ScrAlsCtx *prev = scr_als_dispatch_enter(scr_http_emit_ctx(&e));
    switch (e.kind) {
    case SCR_HTTP_EMIT_RES_CLOSE: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      if (!res->close_emitted) {
        /* Node's order is 'finish' (with the end callback and the write
         * callbacks that wait on the socket) and then 'close'. A body the
         * socket has not flushed yet therefore holds the close back: the
         * finish path queues it again once 'finish' has run, instead of the
         * close dropping the waiter and its listeners. An aborted or
         * unflushed response has no finish to wait for and closes now. */
        if (res->sock != NULL && !scr_net_sock_destroyed(res->sock) && !res->unflushed &&
            res->finished && (res->finish_queued || res->finish_wait)) {
          res->close_queued = false;
          if (!res->close_after_finish) {
            /* The emit that deferred the close is released after this pass;
             * Node keeps the message alive until 'close', so a socket-close
             * watch holds the response — and resolves the close if the
             * socket dies before the flush can run. */
            res->close_after_finish = true;
            ScrBox *box =
                scr_box_new_obj(&scr_http_res_retain_v, &scr_http_res_release_v, NULL);
            scr_box_set_ref(box, scr_http_res_retain(res));
            res->close_box = box;
            ScrClosure *watch = scr_closure_new((void *)&scr_http_res_close_watch_fired, 1);
            watch->caps[0] = scr_box_retain(box);
            res->close_watch = scr_closure_retain(watch);
            scr_net_sock_on_close(res->sock, watch, true);
          }
          break;
        }
        res->close_emitted = true;
        res->close_after_finish = false;
        res->destroyed = true; /* Node: destroyed reads true inside 'close' */
        res->socket_detached = true;
        scr_net_fire0_this(&res->close_ls, res, SCR_DYNH_HTTP_RES);
        /* Nothing this response owns can fire again: a client that aborts
         * a streaming response never reaches 'drain'/'finish', so their
         * listeners would keep the response — and anything they captured —
         * alive forever (a closure holding the response is a reference
         * cycle the collector cannot see). */
        scr_net_ls_drop(&res->close_ls);
        scr_net_ls_drop(&res->timeout_ls);
        scr_net_ls_drop(&res->drain_ls);
        scr_net_ls_drop(&res->finish_ls);
        scr_net_ls_drop(&res->prefinish_ls);
        scr_net_ls_drop(&res->endcb_ls);
        /* an aborted response still reports the writes that were handed to
         * the socket (Node errors them; this surface answers them once) */
        if (res->wcb_ls.n > 0) scr_net_fire0_this(&res->wcb_ls, res, SCR_DYNH_HTTP_RES);
        scr_net_ls_drop(&res->wcb_ls);
        /* corked writes still in the message's buffer never left it */
        scr_net_ls_drop(&res->wcb_pre_ls);
        res->wcb_sock_armed = false; /* the socket's callbacks find empty lists */
        res->finish_wait = false;
        res->drain_wait = false;
        /* every waiter still holding the response releases it now: nothing of
         * it can fire after 'close'. */
        scr_http_res_drop_waiters(res);
      }
      break;
    }
    case SCR_HTTP_EMIT_RES_WCB: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      res->wcb_queued = false; /* later write(chunk, cb)s re-queue */
      scr_net_fire0_this(&res->wcb_ls, res, SCR_DYNH_HTTP_RES);
      /* the fallback fires the whole list: a later socket flush must not
       * fire these callbacks a second time */
      scr_net_ls_drop(&res->wcb_ls);
      break;
    }
    case SCR_HTTP_EMIT_REQ_CLOSE: {
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      if (!req->close_emitted) {
        req->close_emitted = true;
        req->destroyed = true; /* Node: destroyed reads true inside 'close' */
        if (!req->ended) scr_http_req_abort_signal(req);
        scr_net_fire0_this(&req->close_ls, req, SCR_DYNH_HTTP_REQ);
        scr_net_ls_drop(&req->err_ls);
        scr_net_ls_drop(&req->close_ls);
        scr_net_ls_drop(&req->timeout_ls);
        scr_net_ls_drop(&req->aborted_ls);
        /* The signal's abort listeners captured the request (and usually the
         * response); release them so the settled request is collectable once
         * the program drops it. */
        if (req->abort_controller != NULL && scr_http_abort_available())
          scr_abort_signal_drop_listeners(req->abort_controller);
      }
      break;
    }
    case SCR_HTTP_EMIT_REQ_DRAIN: {
      /* resume() after pause(): the held bytes deliver as one chunk (the
       * reassembled body is the contract), then a deferred 'end'. A
       * re-pause mid-drain re-buffers — the swap keeps the walk sound. */
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      req->drain_queued = false;
      if (!req->paused) {
        char *held = req->pend;
        size_t held_len = req->pend_len;
        req->pend = NULL;
        req->pend_len = req->pend_cap = 0;
        if (held_len > 0) scr_http_req_deliver(req, held, held_len);
        free(held);
        scr_http_req_update_hold(req);
        if (!scr_exc_pending() && !req->paused && req->end_pending) {
          req->end_pending = false;
          scr_http_req_finish(req, true);
          if (req->close_after_end) {
            req->close_after_end = false;
            /* Node's order: the request's 'close' precedes the response's. */
            if (req->close_client != NULL) {
              scr_http_client_queue_close(req->close_client);
              scr_http_client_release(req->close_client);
              req->close_client = NULL;
            }
            scr_http_queue_req_close(req);
          }
        }
      }
      break;
    }
    case SCR_HTTP_EMIT_REQ_ITER_DESTROY: {
      scr_http_req_teardown_transport((ScrHttpReq *)e.h);
      break;
    }
    case SCR_HTTP_EMIT_REQ_ABORTED: {
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      /* Node's IncomingMessage reports its destroy error only to 'error'
       * listeners: without one, 'aborted' and 'close' alone report it. */
      if (!req->close_emitted && req->err_ls.n != 0) {
        ScrStr *msg = scr_str_new("aborted", 7);
        scr_net_fire_err_this(&req->err_ls, msg, req, SCR_DYNH_HTTP_REQ);
        scr_str_release(msg);
      }
      /* the message's signal follows 'aborted', as Node's does */
      scr_http_req_abort_signal(req);
      break;
    }
    case SCR_HTTP_EMIT_REQ_DESTROY_ERROR: {
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      /* Node's stream destroy reports the error destroy() was given to the
       * message's own 'error' listeners, before 'close'. A message with no
       * listener reports it nowhere: the teardown's 'close' is all. */
      if (!req->close_emitted && req->destroy_error != NULL && req->err_ls.n != 0) {
        ScrError *saved = scr_event_error_payload;
        scr_event_error_payload = req->destroy_error;
        scr_net_fire_err_this(&req->err_ls, req->destroy_error->message, req,
                              SCR_DYNH_HTTP_REQ);
        scr_event_error_payload = saved;
      }
      /* The deferred event has been delivered or discarded: the retained
       * error leaves with it, so an Error whose cause points back at the
       * message cannot form a cycle the collector cannot see. */
      if (req->destroy_error != NULL) {
        scr_error_release(req->destroy_error);
        req->destroy_error = NULL;
      }
      break;
    }
    case SCR_HTTP_EMIT_CLIENT_ERROR: {
      ScrHttpClientErr *q = (ScrHttpClientErr *)e.h;
      /* Node's socket error handler: the server's 'clientError' listeners
       * get the error destroy() was given and the socket. A connection
       * with no listener reports it nowhere, as Node does. */
      scr_http_srv_fire_client_error(q->srv, q->sock, q->err);
      break;
    }
    case SCR_HTTP_EMIT_CLIENT_CLOSE:
      scr_http_client_settle((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_SOCKET:
      scr_http_client_emit_socket((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_WCB:
      scr_http_client_queue_wcb_handoff((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_FINISH:
      scr_http_client_emit_finish((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_WAE:
      scr_http_client_emit_write_after_end((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_WAE_CB: {
      ScrHttpWaeCb *p = (ScrHttpWaeCb *)e.h;
      if (p->destroyed)
        scr_http_client_fire_error_cb(p->listener, "ERR_STREAM_DESTROYED",
                                      "Cannot call write after a stream was destroyed");
      else
        scr_http_client_fire_error_cb(p->listener, "ERR_STREAM_WRITE_AFTER_END", "write after end");
      break;
    }
    case SCR_HTTP_EMIT_CLIENT_DRAIN:
      scr_http_client_emit_drain((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_ABORT:
      scr_http_client_emit_abort((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_CLIENT_DESTROY_ERROR:
      scr_http_client_emit_destroy_error((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_RES_FINISH: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      res->finish_queued = false; /* a later on('finish') on the finished res re-queues */
      /* Node's 'finish' follows the body leaving the socket buffer and its
       * writes' callbacks: retry from the next tick while either is due.
       * The socket has to have taken THIS response's bytes, not to be
       * empty — a pipelined peer that does not read completes each
       * response as the kernel accepts its data, as Node does. */
      if (res->sock != NULL && scr_net_sock_bytes_flushed(res->sock) < res->flush_target) {
        scr_http_res_arm_finish_flush(res);
        break;
      }
      scr_http_res_flush_unlink(res);
      /* the body is out: a write callback still waiting for the socket's own
       * flush runs before the response finishes, as Node's afterWrite does */
      if (scr_net_ls_has_live(&res->wcb_ls)) {
        ScrNetLs due = res->wcb_ls;
        res->wcb_ls = (ScrNetLs){0};
        scr_net_fire0_this(&due, res, SCR_DYNH_HTTP_RES);
        scr_net_ls_drop(&due);
      }
      res->wcb_sock_armed = false;
      res->writable_finished = true;
      /* write(chunk, cb) callbacks whose bytes are out run before the end
       * callback and 'finish', Node's afterWrite position */
      if (res->wcb_ls.n > 0) {
        scr_net_fire0_this(&res->wcb_ls, res, SCR_DYNH_HTTP_RES);
        if (scr_exc_pending()) break;
      }
      ScrNetLs endcbs = res->endcb_ls;
      res->endcb_ls = (ScrNetLs){0};
      scr_net_fire0_this(&endcbs, res, SCR_DYNH_HTTP_RES);
      scr_net_ls_drop(&endcbs);
      if (!scr_exc_pending()) {
        /* Node's server registers its own 'finish' listener (resOnFinish)
         * before parserOnIncoming reaches the 'request' event: it publishes
         * the response channel while the response still holds the socket,
         * detaches the socket, and only then do the program's listeners
         * run. */
        scr_http_srv_dc_response_finish(res);
      }
      res->socket_detached = true;
      if (!scr_exc_pending()) {
        scr_net_fire0_this(&res->finish_ls, res, SCR_DYNH_HTTP_RES);
      }
      /* a 'close' that arrived while these bytes were still buffered runs
       * now, after the finish listeners — Node's order */
      if (res->close_after_finish) {
        scr_http_queue_res_close(res); /* takes its own reference */
        res->close_after_finish = false;
        scr_http_res_clear_close_watch(res);
      }
      break;
    }
    }
    scr_als_dispatch_leave(prev);
    scr_http_emit_release(&e);
    if (scr_exc_pending()) return;
  }
  scr_http_emits_head = scr_http_emits_len = 0;
}

static void scr_http_proxy_env_clear(void);
static void scr_http_clients_cleanup(void);
static void scr_http_agents_cleanup(void);

static void scr_http_cleanup_atexit(void) {
  scr_http_exiting = true;
  scr_http_proxy_env_clear();
  while (scr_http_emits_head < scr_http_emits_len) {
    ScrHttpEmit e = scr_http_emits[scr_http_emits_head++];
    scr_http_emit_release(&e);
  }
  free(scr_http_emits);
  scr_http_emits = NULL;
  scr_http_emits_head = scr_http_emits_len = scr_http_emits_cap = 0;
  scr_http_agents_cleanup(); /* break agent↔client edges first */
  scr_http_clients_cleanup();
}

/* One-time wiring into the net sweep (both createServer and request call
 * through here). */
static void scr_http_install(void) {
  static SCR_TL bool installed = false;
  if (installed) return;
  installed = true;
  scr_atexit(scr_http_cleanup_atexit);
  scr_net_set_proto_sweep(&scr_http_proto_pending, &scr_http_proto_sweep);
}

/* ── the per-connection parser ───────────────────────────────────────── */

typedef enum {
  SCR_HTTP_HEAD = 0,
  SCR_HTTP_BODY_CL,
  SCR_HTTP_CHUNK_SIZE,
  SCR_HTTP_CHUNK_DATA,
  SCR_HTTP_CHUNK_CRLF,
  SCR_HTTP_CHUNK_TRAILER,
  SCR_HTTP_BODY_EOF, /* RESPONSE mode: no framing header — body until EOF */
} ScrHttpParseState;

/* agent.totalSocketCount: the sockets an agent dialed that have not
 * closed yet, idle pooled ones included. The agent and each counted
 * connection hold the cell (+1), so a socket that closes after the agent
 * is gone still lowers a live count. */
typedef struct ScrHttpSockCount {
  size_t rc;
  size_t n;
} ScrHttpSockCount;

static void scr_http_sock_count_release(ScrHttpSockCount *k) {
  if (k != NULL && --k->rc == 0) free(k);
}

/* One header line of a server request head, as the validating scan saw it:
 * byte offsets from the line start (the buffer after the leading CRLF skip).
 * The parse below consumes these spans, so a head the scan validated is never
 * walked a second time looking for its colons and line ends. */
typedef struct {
  size_t name_off, name_len;
  size_t value_off, value_end; /* untrimmed: the parse trims like it always did */
} ScrHttpFieldSpan;

/* The request line's parsed spans, recorded by the same scan. */
typedef struct {
  size_t method_off, method_len;
  size_t target_off, target_len;
  bool http10;
  char version[2];
} ScrHttpLineSpan;

typedef struct ScrHttpConn {
  ScrNetSocket *sock;  /* BORROWED: the ctx lives and dies with the socket
                        * (a retained ref here would be a cycle the RC
                        * could never break) */
  struct ScrHttpSrvCtx *srv; /* +1; NULL in client mode — the server ctx
                              * whose 'request' listeners fire per parsed
                              * request (EMIT-time resolution, Node's
                              * dispatch: a listener installed after the
                              * accept but before the request still runs) */
  char *buf;
  size_t len, cap;
  /* Server mode: the head scan's output, reused across heads and reads.
   * nfield_spans is meaningful only when the scan reports DONE. */
  ScrHttpFieldSpan *field_spans;
  size_t field_spans_cap;
  size_t nfield_spans;
  ScrHttpLineSpan line_span;
  ScrHttpParseState state;
  size_t body_remaining;
  size_t head_bytes;
  size_t trailer_bytes, trailer_fields;
  ScrHttpReq *req; /* the in-flight request (server) or response (client),
                    * +1; NULL between requests / before the head */
  ScrHttpRes *res; /* +1; server mode only */
  /* HTTP/1.1 requests this connection has served (Node's
   * state.requestsCount); counted only while maxRequestsPerSocket is a
   * positive number, like Node. */
  size_t requests_count;
  bool pumping; /* inside scr_http_conn_pump */
  struct ScrHttpRes *flush_wait; /* responses whose 'finish' waits for the
                                  * socket to take their bytes, in order */
  struct ScrHttpRes *flush_wait_tail;
  bool keep_alive_timer; /* the socket's idle timer is the keep-alive timeout */
  /* The request's absolute deadlines (Node's connection checker): armed
   * when a request's first byte arrives, the headers deadline cleared when
   * the head completes, the request deadline when the whole message does. */
  double headers_timer, request_timer;
  bool request_timers_armed;
  size_t max_header_size; /* maxHeaderSize option; 0 = SCR_HTTP_MAX_HEADER_SIZE */
  /* The header-line budget the parser enforces (Node's
   * parser.maxHeaderPairs / 2, captured when the connection is set up);
   * 0 = no limit. */
  size_t max_header_pairs;
  struct ScrHttpAgent *count_agent; /* the agent whose count this connection is in */
  struct ScrHttpSockCount *sock_count; /* client mode: the agent count that includes
                                        * this socket (+1), or NULL */
  struct ScrHttpAgent *pool_agent; /* client mode: the agent whose free list holds
                                    * this idle socket (borrowed), or NULL */
  bool header_overflow; /* client mode: the response head exceeded a bound */
  bool client_errored; /* server: 'clientError' listeners took a parse error; later bytes drop */
  bool request_close; /* the last request said Connection: close: the parser refuses later bytes */
  bool late_error; /* the request carried a Transfer-Encoding that does not
                    * end in chunked: the parser fails it after 'request' */
  bool res_close_deferred; /* the response finished inside the pump while
                            * the request body was still arriving */
  bool client_mode; /* RESPONSE parsing: status line, EOF bodies */
  bool client_resp_started; /* the status line parsed (conn-level twin of
                             * the client's response_started — the pump
                             * runs below the client struct's definition) */
  struct ScrHttpClientReq *client; /* +1 in client mode; released at close */
} ScrHttpConn;

static void scr_http_agent_pump(struct ScrHttpAgent *ag, const ScrStr *name);
static struct ScrHttpAgent *scr_http_agent_retain(struct ScrHttpAgent *a);
static void scr_http_agent_release(struct ScrHttpAgent *a);

/* The connection's socket joins an agent's totalSocketCount when it starts
 * to dial, and leaves it when it closes. The connection holds its own
 * reference on the agent for that window: a socket that outlives the
 * program's last reference (the exit sweep runs before the sockets close)
 * still lowers a live count, and the wake it serves the queue with never
 * reaches a freed agent. */
static void scr_http_conn_count(ScrHttpConn *conn, ScrHttpSockCount *k,
                                 struct ScrHttpAgent *ag) {
  if (conn == NULL || conn->sock_count != NULL) return;
  k->rc++;
  k->n++;
  conn->sock_count = k;
  conn->count_agent = ag != NULL ? scr_http_agent_retain(ag) : NULL;
}

static void scr_http_conn_uncount(ScrHttpConn *conn) {
  ScrHttpSockCount *k = conn != NULL ? conn->sock_count : NULL;
  if (k == NULL) return;
  conn->sock_count = NULL;
  k->n--;
  scr_http_sock_count_release(k);
  /* a slot freed: the queued requests get their chance, as Node's
   * removeSocket serves them (destroy() only tears the sockets down) */
  if (conn->count_agent != NULL) {
    struct ScrHttpAgent *ag = conn->count_agent;
    conn->count_agent = NULL;
    scr_http_agent_pump(ag, NULL);
    scr_http_agent_release(ag);
  }
}

/* ── HTTP/1 message checks ───────────────────────────────────────────────
 *
 * The checks Node's parser (llhttp, strict) applies to a message head:
 * the request line's method, target and version, the status line, and each
 * header line's name, value and line ending. scr_http_head_scan walks the
 * bytes received so far; it finds the end of a valid head, reports that a
 * valid prefix needs more bytes, or reports the first invalid byte with
 * llhttp's error code and reason. A client error's message is
 * "Parse Error: <reason>"; a server answers any of them with 400 Bad
 * Request. */

typedef struct {
  const char *code;
  const char *reason;
} ScrHttpParseError;

enum { SCR_HTTP_SCAN_MORE, SCR_HTTP_SCAN_DONE, SCR_HTTP_SCAN_ERROR };

static int scr_http_scan_fail(ScrHttpParseError *err, const char *code, const char *reason) {
  err->code = code;
  err->reason = reason;
  return SCR_HTTP_SCAN_ERROR;
}

/* Whether buf[0..n) names one of http.METHODS, the methods llhttp accepts
 * in a request line (`whole`), or starts one. */
static bool scr_http_method_match(const char *buf, size_t n, bool whole) {
  for (size_t i = 0; i < sizeof scr_http_methods_table / sizeof scr_http_methods_table[0]; i++) {
    size_t len = strlen(scr_http_methods_table[i]);
    if (whole ? len == n : len >= n) {
      if (memcmp(scr_http_methods_table[i], buf, n) == 0) return true;
    }
  }
  return false;
}

/* "HTTP/x.y" at buf[i..]: llhttp accepts 0.9, 1.0, 1.1 and 2.0, and only
 * 1.1 keeps a connection alive and frames bodies by default (*http10 is
 * false only for 1.1). Answers MORE, DONE (i advanced past the version)
 * or ERROR. */
static int scr_http_scan_version(const char *buf, size_t len, size_t *i, bool *http10,
                                 ScrHttpParseError *err) {
  static const char prefix[] = "HTTP/";
  for (size_t k = 0; k < 5; k++) {
    if (*i + k >= len) return SCR_HTTP_SCAN_MORE;
    if (buf[*i + k] != prefix[k]) return scr_http_scan_fail(err, "HPE_INVALID_CONSTANT", "Expected HTTP/, RTSP/ or ICE/");
  }
  if (*i + 8 > len) return SCR_HTTP_SCAN_MORE;
  char major = buf[*i + 5], dot = buf[*i + 6], minor = buf[*i + 7];
  if (major < '0' || major > '9') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Invalid major version");
  if (dot != '.') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Expected dot");
  if (minor < '0' || minor > '9') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Invalid minor version");
  bool known = (major == '0' && minor == '9') || (major == '1' && (minor == '0' || minor == '1')) ||
               (major == '2' && minor == '0');
  if (!known) return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Invalid HTTP version");
  *http10 = !(major == '1' && minor == '1');
  *i += 8;
  return SCR_HTTP_SCAN_DONE;
}

/* A request target byte: visible ASCII (llhttp rejects CTLs, space, DEL
 * and bytes above 0x7e in strict mode). */
static bool scr_http_url_char(unsigned char ch) { return ch > 0x20 && ch < 0x7f; }

/* A header value byte: HTAB, visible ASCII, space and obs-text. */
static bool scr_http_value_char(unsigned char ch) {
  return ch == '\t' || (ch >= 0x20 && ch != 0x7f);
}

/* Whether every byte of p[0..n) is a header value byte. */
static bool scr_http_value_span(const char *p, size_t n) {
  unsigned bad = 0;
  for (size_t k = 0; k < n; k++) {
    unsigned char ch = (unsigned char)p[k];
    bad |= (unsigned)((ch < 0x20 && ch != '\t') | (ch == 0x7f));
  }
  return bad == 0;
}

/* The header lines at buf[i..] up to and including the blank line. On
 * DONE *end is the offset after the head. */
static int scr_http_scan_fields(const char *buf, size_t len, size_t i, bool first_line_of_head,
                                size_t *end, ScrHttpParseError *err,
                                ScrHttpFieldSpan **spans, size_t *nspans, size_t *span_cap) {
  bool first = first_line_of_head;
  if (spans != NULL) *nspans = 0;
  for (;;) {
    if (i >= len) return SCR_HTTP_SCAN_MORE;
    char ch = buf[i];
    if (ch == '\r') {
      if (i + 1 >= len) return SCR_HTTP_SCAN_MORE;
      if (buf[i + 1] != '\n') return scr_http_scan_fail(err, "HPE_STRICT", "Expected LF after headers");
      *end = i + 2;
      return SCR_HTTP_SCAN_DONE;
    }
    if (ch == ' ' || ch == '\t') {
      return first ? scr_http_scan_fail(err, "HPE_UNEXPECTED_SPACE", "Unexpected space after start line")
                   : scr_http_scan_fail(err, "HPE_INVALID_HEADER_TOKEN", "Unexpected whitespace after header value");
    }
    first = false;
    /* field-name ":" — i lands on the colon on both the span and the
     * byte-loop path */
    size_t name = i;
    const char *colon = memchr(buf + i, ':', len - i);
    if (colon != NULL && scr_http_token_span(buf + i, (size_t)(colon - (buf + i)))) i = (size_t)(colon - buf);
    else
      while (i < len && scr_http_token_char((unsigned char)buf[i])) i++;
    if (i >= len) return SCR_HTTP_SCAN_MORE;
    if (buf[i] != ':') {
      bool field = (buf[i] == ' ' && i > name) || (buf[i] == '\n' && i == name);
      return scr_http_scan_fail(err, "HPE_INVALID_HEADER_TOKEN",
                                field ? "Invalid header field char" : "Invalid header token");
    }
    if (i == name) return scr_http_scan_fail(err, "HPE_INVALID_HEADER_TOKEN", "Invalid header token");
    size_t colon_off = i;
    i++;
    /* field-value CRLF: a complete line is checked as one span; the
     * byte loop finds where a bad byte or the end of the input is */
    const char *cr = memchr(buf + i, '\r', len - i);
    if (cr != NULL && scr_http_value_span(buf + i, (size_t)(cr - (buf + i)))) i = (size_t)(cr - buf);
    else
      while (i < len && scr_http_value_char((unsigned char)buf[i])) i++;
    if (i >= len) return SCR_HTTP_SCAN_MORE;
    if (buf[i] == '\n') return scr_http_scan_fail(err, "HPE_CR_EXPECTED", "Missing expected CR after header value");
    if (buf[i] != '\r') return scr_http_scan_fail(err, "HPE_INVALID_HEADER_TOKEN", "Invalid header value char");
    if (i + 1 >= len) return SCR_HTTP_SCAN_MORE;
    if (buf[i + 1] != '\n') return scr_http_scan_fail(err, "HPE_LF_EXPECTED", "Missing expected LF after header value");
    /* hand the validated field to the parse that follows */
    if (spans != NULL) {
      if (*nspans == *span_cap) {
        size_t next = *span_cap == 0 ? 16 : *span_cap * 2;
        ScrHttpFieldSpan *grown = realloc(*spans, next * sizeof *grown);
        if (!grown) scr_http_oom();
        *spans = grown;
        *span_cap = next;
      }
      (*spans)[*nspans].name_off = name;
      (*spans)[*nspans].name_len = colon_off - name;
      (*spans)[*nspans].value_off = colon_off + 1;
      (*spans)[*nspans].value_end = i;
      (*nspans)++;
    }
    i += 2;
  }
}

/* The request line at buf[0..len): METHOD SP+ target SP HTTP/1.x CRLF. On
 * DONE *line_end is the offset after the CRLF. */
static int scr_http_scan_request_line(const char *buf, size_t len, size_t *line_end, bool *http10,
                                      ScrHttpLineSpan *line, ScrHttpParseError *err) {
  size_t i = 0;
  while (i < len && ((buf[i] >= 'A' && buf[i] <= 'Z') || buf[i] == '-')) i++;
  if (i >= len) {
    return scr_http_method_match(buf, i, false) ? SCR_HTTP_SCAN_MORE
                                                : scr_http_scan_fail(err, "HPE_INVALID_METHOD", "Invalid method encountered");
  }
  if (buf[i] != ' ' || !scr_http_method_match(buf, i, true))
    return scr_http_scan_fail(err, "HPE_INVALID_METHOD", "Invalid method encountered");
  size_t method_len = i;
  bool connect = i == 7 && memcmp(buf, "CONNECT", 7) == 0;
  while (i < len && buf[i] == ' ') i++;
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  /* the target: origin form (/...), asterisk form, absolute form
   * (scheme://...), or a CONNECT's authority form */
  size_t target = i;
  unsigned char first = (unsigned char)buf[i];
  if (!connect && first != '/' && first != '*') {
    size_t k = i;
    while (k < len && ((buf[k] >= 'a' && buf[k] <= 'z') || (buf[k] >= 'A' && buf[k] <= 'Z'))) k++;
    static const char sep[] = "://";
    for (size_t s = 0; s < 3; s++) {
      if (k + s >= len) return SCR_HTTP_SCAN_MORE;
      if (k == i || buf[k + s] != sep[s])
        return scr_http_scan_fail(err, "HPE_INVALID_URL", "Invalid characters in url");
    }
  }
  while (i < len && scr_http_url_char((unsigned char)buf[i])) i++;
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  if (i == target || buf[i] != ' ')
    return scr_http_scan_fail(err, "HPE_INVALID_URL", "Invalid char in url path");
  size_t target_len = i - target;
  i++;
  int r = scr_http_scan_version(buf, len, &i, http10, err);
  if (r != SCR_HTTP_SCAN_DONE) return r;
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i] != '\r') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Expected CRLF after version");
  if (i + 1 >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i + 1] != '\n') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Expected CRLF after version");
  *line_end = i + 2;
  if (line != NULL) {
    line->method_off = 0;
    line->method_len = method_len;
    line->target_off = target;
    line->target_len = target_len;
    line->http10 = *http10;
    line->version[0] = buf[i - 3];
    line->version[1] = buf[i - 1];
  }
  return SCR_HTTP_SCAN_DONE;
}

/* The status line at buf[0..len): HTTP/1.x SP 3DIGIT [SP reason] CRLF. */
static int scr_http_scan_status_line(const char *buf, size_t len, size_t *line_end, bool *http10,
                                     ScrHttpParseError *err) {
  size_t i = 0;
  int r = scr_http_scan_version(buf, len, &i, http10, err);
  if (r != SCR_HTTP_SCAN_DONE) return r;
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i] != ' ') return scr_http_scan_fail(err, "HPE_INVALID_VERSION", "Expected space after version");
  i++;
  for (int d = 0; d < 3; d++, i++) {
    if (i >= len) return SCR_HTTP_SCAN_MORE;
    if (buf[i] < '0' || buf[i] > '9') return scr_http_scan_fail(err, "HPE_INVALID_STATUS", "Invalid status code");
  }
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i] >= '0' && buf[i] <= '9') return scr_http_scan_fail(err, "HPE_INVALID_STATUS", "Invalid response status");
  if (buf[i] == ' ') {
    /* the reason phrase: any bytes up to CR */
    while (i < len && buf[i] != '\r' && buf[i] != '\n') i++;
    if (i >= len) return SCR_HTTP_SCAN_MORE;
  }
  if (buf[i] == '\n') return scr_http_scan_fail(err, "HPE_CR_EXPECTED", "Missing expected CR after response line");
  if (buf[i] != '\r') return scr_http_scan_fail(err, "HPE_INVALID_STATUS", "Invalid response status");
  if (i + 1 >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i + 1] != '\n') return scr_http_scan_fail(err, "HPE_STRICT", "Expected LF after response line");
  *line_end = i + 2;
  return SCR_HTTP_SCAN_DONE;
}

/* Content-Length and Transfer-Encoding, in header order, as llhttp checks
 * them: Content-Length is digits (between the whitespace the header
 * parser trimmed) and appears once; the two headers exclude each other;
 * a request's Transfer-Encoding ends in chunked, and nothing follows a
 * chunked coding. A response whose Transfer-Encoding does not end in
 * chunked reads its body until the connection closes. Names are the
 * lowercased header names. *content_length is -1 without the header. */
static bool scr_http_framing_check(ScrStr *const *names, ScrStr *const *values, size_t n,
                                   bool request, bool *chunked, long long *content_length,
                                   ScrHttpParseError *err) {
  bool have_te = false;
  *chunked = false;
  *content_length = -1;
  for (size_t h = 0; h < n; h++) {
    const ScrStr *name = names[h], *v = values[h];
    if (name->len == 14 && memcmp(name->data, "content-length", 14) == 0) {
      if (have_te) {
        scr_http_scan_fail(err, "HPE_INVALID_CONTENT_LENGTH", "Content-Length can't be present with Transfer-Encoding");
        return false;
      }
      if (*content_length >= 0) {
        scr_http_scan_fail(err, "HPE_UNEXPECTED_CONTENT_LENGTH", "Duplicate Content-Length");
        return false;
      }
      if (v->len == 0) {
        scr_http_scan_fail(err, "HPE_INVALID_CONTENT_LENGTH", "Empty Content-Length");
        return false;
      }
      unsigned long long value = 0;
      for (size_t i = 0; i < v->len; i++) {
        unsigned char ch = (unsigned char)v->data[i];
        if (ch < '0' || ch > '9') {
          scr_http_scan_fail(err, "HPE_INVALID_CONTENT_LENGTH", "Invalid character in Content-Length");
          return false;
        }
        if (value > (ULLONG_MAX - (ch - '0')) / 10) {
          scr_http_scan_fail(err, "HPE_INVALID_CONTENT_LENGTH", "Content-Length overflow");
          return false;
        }
        value = value * 10 + (ch - '0');
      }
      *content_length = value > (unsigned long long)LLONG_MAX ? LLONG_MAX : (long long)value;
    } else if (name->len == 17 && memcmp(name->data, "transfer-encoding", 17) == 0) {
      if (*content_length >= 0) {
        scr_http_scan_fail(err, "HPE_INVALID_TRANSFER_ENCODING", "Transfer-Encoding can't be present with Content-Length");
        return false;
      }
      if (v->len == 0) {
        scr_http_scan_fail(err, "HPE_INVALID_TRANSFER_ENCODING", "Empty Transfer-Encoding");
        return false;
      }
      if (request && *chunked) {
        scr_http_scan_fail(err, "HPE_INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value");
        return false;
      }
      have_te = true;
      *chunked = false;
      /* the codings: comma-separated tokens with optional whitespace */
      for (size_t i = 0; i <= v->len;) {
        size_t start = i;
        while (i < v->len && v->data[i] != ',') i++;
        size_t a = start, b = i;
        while (a < b && (v->data[a] == ' ' || v->data[a] == '\t')) a++;
        while (b > a && (v->data[b - 1] == ' ' || v->data[b - 1] == '\t')) b--;
        if (*chunked) {
          /* a coding after chunked */
          if (request) {
            scr_http_scan_fail(err, "HPE_INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value");
            return false;
          }
          *chunked = false;
        }
        bool is_chunked = b - a == 7;
        for (size_t k = 0; k < 7 && is_chunked; k++)
          is_chunked = tolower((unsigned char)v->data[a + k]) == "chunked"[k];
        if (is_chunked) *chunked = true;
        if (i == v->len) break;
        i++; /* the comma */
      }
    }
  }
  if (request && have_te && !*chunked) {
    scr_http_scan_fail(err, "HPE_INVALID_TRANSFER_ENCODING", "Request has invalid `Transfer-Encoding`");
    return false;
  }
  return true;
}

/* Node's bound on one chunk's extension bytes (names and values). */
#define SCR_HTTP_MAX_CHUNK_EXTENSIONS 16384

static int scr_http_scan_chunk_line_end(const char *buf, size_t len, size_t i, const char *after,
                                        size_t *line_end, ScrHttpParseError *err) {
  if (i + 1 >= len) return SCR_HTTP_SCAN_MORE;
  if (buf[i + 1] != '\n') return scr_http_scan_fail(err, "HPE_STRICT", after);
  *line_end = i + 2;
  return SCR_HTTP_SCAN_DONE;
}

/* The scan of a chunk line's extensions needs more input: MORE while the
 * extension bytes so far are within the limit, the overflow error past it. */
static int scr_http_scan_chunk_ext_more(size_t ext_bytes, ScrHttpParseError *err) {
  if (ext_bytes > SCR_HTTP_MAX_CHUNK_EXTENSIONS)
    return scr_http_scan_fail(err, "HPE_CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
  return SCR_HTTP_SCAN_MORE;
}

/* A chunk-size line at buf[0..len): 1*HEXDIG *( ";" name [ "=" value ] )
 * CRLF, each value a token or a quoted string. On DONE *size is the chunk
 * size and *line_end the offset after the CRLF. */
static int scr_http_scan_chunk_size(const char *buf, size_t len, unsigned long long *size,
                                    size_t *line_end, ScrHttpParseError *err) {
  size_t i = 0;
  unsigned long long value = 0;
  for (; i < len; i++) {
    unsigned char ch = (unsigned char)buf[i];
    int digit = ch >= '0' && ch <= '9' ? ch - '0'
              : ch >= 'a' && ch <= 'f' ? ch - 'a' + 10
              : ch >= 'A' && ch <= 'F' ? ch - 'A' + 10
                                       : -1;
    if (digit < 0) break;
    if (value >> 60) return scr_http_scan_fail(err, "HPE_INVALID_CHUNK_SIZE", "Chunk size overflow");
    value = value * 16 + (unsigned)digit;
  }
  if (i >= len) return SCR_HTTP_SCAN_MORE;
  if (i == 0) return scr_http_scan_fail(err, "HPE_INVALID_CHUNK_SIZE", "Invalid character in chunk size");
  *size = value;
  if (buf[i] == '\r') return scr_http_scan_chunk_line_end(buf, len, i, "Expected LF after chunk size", line_end, err);
  if (buf[i] == '\n') return scr_http_scan_fail(err, "HPE_CR_EXPECTED", "Missing expected CR after chunk size");
  if (buf[i] != ';') return scr_http_scan_fail(err, "HPE_INVALID_CHUNK_SIZE", "Invalid character in chunk size");
  size_t ext_bytes = 0;
  while (buf[i] == ';') {
    i++;
    size_t name = i;
    while (i < len && scr_http_token_char((unsigned char)buf[i])) i++;
    ext_bytes += i - name;
    if (ext_bytes > SCR_HTTP_MAX_CHUNK_EXTENSIONS)
      return scr_http_scan_fail(err, "HPE_CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
    if (i >= len) return SCR_HTTP_SCAN_MORE;
    if (i == name) return scr_http_scan_fail(err, "HPE_STRICT", "Invalid character in chunk extensions");
    if (buf[i] == '=') {
      i++;
      size_t start = i;
      if (i < len && buf[i] == '"') {
        /* an open quoted value counts toward the limit before the scan
         * waits for more input */
        for (i++;; i++) {
          if (i >= len) return scr_http_scan_chunk_ext_more(ext_bytes + (i - start), err);
          unsigned char ch = (unsigned char)buf[i];
          if (ch == '"') {
            i++;
            break;
          }
          if (ch == '\\') {
            i++;
            if (i >= len) return scr_http_scan_chunk_ext_more(ext_bytes + (i - start), err);
            ch = (unsigned char)buf[i];
            if (ch != '\t' && (ch < 0x20 || ch == 0x7f))
              return scr_http_scan_fail(err, "HPE_STRICT", "Invalid quoted-pair in chunk extensions quoted value");
            continue;
          }
          if (ch != '\t' && (ch < 0x20 || ch == 0x7f))
            return scr_http_scan_fail(err, "HPE_STRICT", "Invalid character in chunk extensions quoted value");
        }
      } else {
        while (i < len && scr_http_token_char((unsigned char)buf[i])) i++;
      }
      ext_bytes += i - start;
      if (ext_bytes > SCR_HTTP_MAX_CHUNK_EXTENSIONS)
        return scr_http_scan_fail(err, "HPE_CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
      if (i >= len) return SCR_HTTP_SCAN_MORE;
      if (i == start || (buf[i] != ';' && buf[i] != '\r'))
        return scr_http_scan_fail(err, "HPE_STRICT", "Invalid character in chunk extensions value");
    } else if (buf[i] != ';' && buf[i] != '\r') {
      return scr_http_scan_fail(err, "HPE_STRICT", "Invalid character in chunk extensions name");
    }
  }
  return scr_http_scan_chunk_line_end(buf, len, i, "Expected LF after chunk extensions", line_end, err);
}

/* A message head at buf[0..len): the request or status line, the header
 * lines and the blank line, after the CR and LF bytes llhttp skips before
 * a start line. On DONE the head is buf[*skip .. *skip + *head_len). */
static int scr_http_head_scan(const char *buf, size_t len, bool response,
                              ScrHttpFieldSpan **spans, size_t *nspans, size_t *span_cap,
                              ScrHttpLineSpan *line, size_t *skip, size_t *head_len,
                              ScrHttpParseError *err) {
  size_t s = 0;
  while (s < len && (buf[s] == '\r' || buf[s] == '\n')) s++;
  *skip = s;
  if (s >= len) return SCR_HTTP_SCAN_MORE;
  size_t line_end = 0;
  bool http10 = false;
  int r = response ? scr_http_scan_status_line(buf + s, len - s, &line_end, &http10, err)
                   : scr_http_scan_request_line(buf + s, len - s, &line_end, &http10, line, err);
  if (r != SCR_HTTP_SCAN_DONE) return r;
  return scr_http_scan_fields(buf + s, len - s, line_end, true, head_len, err, spans, nspans,
                              span_cap);
}

/* Client-mode forward declarations (implementations live with the client
 * below the server parser). */
static bool scr_http_client_parse_head(ScrHttpConn *conn, size_t head_len, ScrHttpParseError *err);
static void scr_http_client_head_overflow(ScrHttpConn *conn);
static void scr_http_client_parse_error(ScrHttpConn *conn, const ScrHttpParseError *err);

/* The maxHeaderSize bound (target or status message plus header names and
 * values), and the raw-byte bound that backs it while a head is still
 * arriving: large enough for any head under the size bound. */
static size_t scr_http_conn_header_limit(const ScrHttpConn *conn) {
  return conn->max_header_size ? conn->max_header_size : SCR_HTTP_MAX_HEADER_SIZE;
}

static size_t scr_http_conn_raw_limit(const ScrHttpConn *conn) {
  size_t limit = 2 * scr_http_conn_header_limit(conn) + 8192;
  return limit > SCR_HTTP_MAX_HEADER_BYTES ? limit : SCR_HTTP_MAX_HEADER_BYTES;
}

/* The trailer byte budget includes the request/response head and every
 * trailer line on the wire, including the terminating blank line; the field
 * count covers the trailer block alone, like Node's. Counters live on
 * the connection because an early response can release conn->req while the
 * parser must continue consuming and validating its incoming chunk stream. */
static bool scr_http_conn_trailer_fits(const ScrHttpConn *conn, size_t bytes, bool field) {
  size_t raw = scr_http_conn_raw_limit(conn);
  if (conn->head_bytes > raw || conn->trailer_bytes > raw - conn->head_bytes) return false;
  size_t remaining = raw - conn->head_bytes - conn->trailer_bytes;
  if (bytes > remaining) return false;
  return !field || conn->trailer_fields < SCR_HTTP_MAX_HEADER_FIELDS;
}

/* The server-side ctx: the 'request' listener list, shared by every
 * connection. REFCOUNTED: the server's native-conn chain holds one ref
 * (released through scr_http_srv_ctx_free) and each live connection
 * holds one — a socket can outlive its server handle. createServer's
 * eager handler is just the first listener; server.on("request", ...)
 * appends (scr_http_server_on_request), and requests fire the list
 * snapshot-at-emit like every other event here. */
typedef struct ScrHttpSrvCtx {
  int proto; /* SCR_NET_PROTO_HTTP1 — FIRST: the http_ctx alias slot is
              * shared with scr_http2.c's ScrH2SrvCtx; each family checks
              * the tag before treating the ctx as its own */
  size_t rc;
  ScrNetServer *server; /* BORROWED: the handle whose plain properties
                         * (maxHeadersCount, maxRequestsPerSocket) the
                         * parser reads — the ctx aliases may reach a
                         * server other than the socket's owner (the
                         * emitConnection demux) */
  ScrNetLs request_ls;
  ScrNetLs check_continue_ls;    /* 'checkContinue' (req, res) */
  ScrNetLs check_expectation_ls; /* 'checkExpectation' (req, res) */
  ScrNetLs upgrade_ls;
  ScrNetLs connect_ls; /* HTTP CONNECT — the upgrade machinery's twin */
  ScrNetLs drop_request_ls; /* 'dropRequest' (req, socket): a request past
                             * server.maxRequestsPerSocket, answered 503 */
  ScrNetLs client_error_ls; /* 'clientError' (err, socket) */
  bool join_dup; /* createServer({ joinDuplicateHeaders: true }) */
  size_t max_header_size; /* createServer({ maxHeaderSize }); 0 = the default */
  bool require_host_header; /* HTTP/1.1 Host is required by default */
  /* The response streams' highWaterMark: stream.getDefaultHighWaterMark(false)
   * as it was when the server was created (Node's ServerResponse takes the
   * server's value, which createServer defaults to that). */
  double hwm;
  /* createServer({ rejectNonStandardBodyWrites: true }): a body write on a
   * request/status that has no body throws ERR_HTTP_BODY_NOT_ALLOWED. */
  bool reject_non_standard_body_writes;
  /* createServer({ connectionsCheckingInterval }); the connection checker's
   * period. The compiled runtime arms per-connection timers, so the value
   * is the documented property, not a scheduling input. */
  double connections_checking_interval;
} ScrHttpSrvCtx;

static ScrHttpSrvCtx *scr_http_srv_ctx_retain(ScrHttpSrvCtx *ctx) {
  ctx->rc++;
  return ctx;
}

static void scr_http_srv_ctx_release(ScrHttpSrvCtx *ctx) {
  if (--ctx->rc > 0) return;
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->check_continue_ls);
  scr_net_ls_drop(&ctx->check_expectation_ls);
  scr_net_ls_drop(&ctx->upgrade_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->drop_request_ls);
  scr_net_ls_drop(&ctx->client_error_ls);
  free(ctx);
}

static void scr_http_srv_ctx_free(void *p) { scr_http_srv_ctx_release((ScrHttpSrvCtx *)p); }

/* The server-settle hook (scr_net_server_set_proto_settle): the ctx's own
 * listener lists drop when the server settles — no request can fire past
 * the settle (the fd is closed and every connection drained), and a
 * handler closure capturing its own server through a dyn binding box
 * would otherwise cycle through collector-invisible edges. */
static void scr_http_srv_ctx_settle(void *p) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->check_continue_ls);
  scr_net_ls_drop(&ctx->check_expectation_ls);
  scr_net_ls_drop(&ctx->upgrade_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->drop_request_ls);
  scr_net_ls_drop(&ctx->client_error_ls);
}

/* Combined HTTP/2 allowHTTP1 servers retain the HTTP/1 parser ctx behind
 * their h2-facing alias. These narrow hooks let scr_http2.c mirror request
 * listeners and settle both protocol lists without exposing the ctx shape. */
void scr_http1_ctx_on_request(void *p, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                              ScrNetOnce *shared_once /*moves, nullable*/) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) {
    scr_closure_release(cb);
    scr_net_once_release(shared_once);
    return;
  }
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(&ctx->request_ls, cb, (void *)fn, shared_once);
  } else {
    scr_net_ls_add(&ctx->request_ls, cb, (void *)fn, once);
  }
}

void scr_http1_ctx_on_connect(void *p, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once,
                              ScrNetOnce *shared_once /*moves, nullable*/) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) {
    scr_closure_release(cb);
    scr_net_once_release(shared_once);
    return;
  }
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(&ctx->connect_ls, cb, (void *)fn, shared_once);
  } else {
    scr_net_ls_add(&ctx->connect_ls, cb, (void *)fn, once);
  }
}

void scr_http1_ctx_on_check(void *p, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                            bool expectation, ScrNetOnce *shared_once /*moves, nullable*/) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) {
    scr_closure_release(cb);
    scr_net_once_release(shared_once);
    return;
  }
  ScrNetLs *list = expectation ? &ctx->check_expectation_ls : &ctx->check_continue_ls;
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(list, cb, (void *)fn, shared_once);
  } else {
    scr_net_ls_add(list, cb, (void *)fn, once);
  }
}

void scr_http1_ctx_on_upgrade(void *p, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->upgrade_ls, cb, (void *)fn, once);
}

void scr_http1_ctx_settle(void *p) { scr_http_srv_ctx_settle(p); }

static void scr_http_conn_drop_request(ScrHttpConn *conn, bool fire_end) {
  /* the deferred 'close' emits: a request whose body was read to 'end'
   * was destroyed then and closes first; otherwise res before req (Node
   * ends an unread request after the response finishes) */
  if (conn->req && conn->req->end_consumed) scr_http_queue_req_close(conn->req);
  if (conn->res) scr_http_queue_res_close(conn->res);
  if (conn->req) scr_http_queue_req_close(conn->req);
  if (conn->req) {
    conn->req->conn = NULL;
    scr_http_req_finish(conn->req, fire_end);
    scr_http_req_release(conn->req);
    conn->req = NULL;
  }
  if (conn->res) {
    if (!conn->res->finished) scr_http_res_mark_unflushed(conn->res);
    conn->res->conn = NULL;
    scr_http_res_release(conn->res);
    conn->res = NULL;
  }
}

/* Ends a request whose response already finished and detaches the
 * exchange; the queued emits hold their own references. Node emits the
 * request's 'end' after the response's 'close' when body bytes arrived,
 * and before it otherwise. */
static void scr_http_conn_end_after_response(ScrHttpConn *conn) {
  ScrHttpReq *r = conn->req;
  bool before_close = !r->body_seen;
  conn->res_close_deferred = false;
  r->received = true;
  r->end_pending = true;
  if (before_close) scr_http_req_queue_drain(r);
  if (conn->res) scr_http_queue_res_close(conn->res);
  if (!before_close) scr_http_req_queue_drain(r);
  scr_http_queue_req_close(r);
  r->conn = NULL;
  conn->req = NULL;
  scr_http_req_release(r);
  if (conn->res) {
    conn->res->conn = NULL;
    scr_http_res_release(conn->res);
    conn->res = NULL;
  }
}

/* The response finished: with keep-alive the parser waits for the next
 * request (pipelined bytes may already sit in the buffer — the read path
 * keeps parsing); without it the socket half-closes, Node's teardown. A
 * request nothing consumed is dumped first. While its body is still
 * arriving the exchange stays attached, and scr_http_conn_body_done ends
 * the request when the body completes. */
static void scr_http_conn_response_finished(ScrHttpConn *conn, bool keep_alive) {
  ScrHttpReq *r = conn->req;
  /* A deferred parser error (an invalid Transfer-Encoding) is reported
   * after the handler returns, even when the handler ended the response:
   * Node's socketOnError destroys the socket before resOnFinish detaches
   * the request, so the exchange stays attached and the request still
   * aborts. The error path tears the exchange down. */
  if (conn->late_error && r != NULL && !r->ended) return;
  bool close = !keep_alive;
  if (r != NULL && !r->ended && r->gated && !r->flowing) scr_http_req_dump(r);
  if (r != NULL && !r->ended && conn->state != SCR_HTTP_HEAD) {
    /* The rest of the body may already sit in the buffer: inside the pump
     * the response's 'close' waits until the pump stops, so a body that
     * completes there orders its 'end' first. */
    if (conn->pumping) conn->res_close_deferred = true;
    else scr_http_queue_res_close(conn->res);
  } else if (r != NULL && !r->ended) {
    /* the body is complete (a request without one completes after the
     * 'request' listeners return) */
    scr_http_conn_end_after_response(conn);
  } else {
    scr_http_conn_drop_request(conn, false);
  }
  if (close) {
    scr_net_sock_end(conn->sock);
  } else {
    /* Node's resOnFinish: an open connection idles for keepAliveTimeout +
     * keepAliveTimeoutBuffer, then the socket times out and is destroyed
     * unless a 'timeout' listener handles it. */
    ScrNetServer *srv = scr_net_sock_server(conn->sock);
    double ms = srv != NULL ? scr_net_server_keep_alive_ms(srv) : 0;
    if (ms > 0) {
      scr_net_sock_set_timeout(conn->sock, ms);
      conn->keep_alive_timer = true;
    }
  }
}

/* One parsed header line (name lowercased into the req). */
static void scr_http_req_add_header(ScrHttpReq *r, const char *name, size_t nlen,
                                     const char *value, size_t vlen) {
  size_t n = r->nheaders;
  /* Geometric growth with the capacity implied by the count (4, 8, 16,
   * ...): this is the arrays' only appender. */
  if (n == 0 || (n >= 4 && (n & (n - 1)) == 0)) {
    size_t cap = n == 0 ? 4 : n * 2;
    r->hnames = realloc(r->hnames, cap * sizeof *r->hnames);
    r->hnames_raw = realloc(r->hnames_raw, cap * sizeof *r->hnames_raw);
    r->hvalues = realloc(r->hvalues, cap * sizeof *r->hvalues);
    if (!r->hnames || !r->hnames_raw || !r->hvalues) scr_http_oom();
  }
  ScrStr *raw = scr_str_new(name, nlen);
  size_t first_upper = 0;
  while (first_upper < nlen && !(name[first_upper] >= 'A' && name[first_upper] <= 'Z')) first_upper++;
  ScrStr *lower;
  if (first_upper == nlen) {
    lower = scr_str_retain(raw); /* already lowercase: one immutable string serves both */
  } else {
    char small[128];
    char *buf = nlen <= sizeof small ? small : malloc(nlen);
    if (!buf) scr_http_oom();
    for (size_t i = 0; i < nlen; i++) buf[i] = (char)tolower((unsigned char)name[i]);
    lower = scr_str_new(buf, nlen);
    if (buf != small) free(buf);
  }
  r->hnames[n] = lower;
  r->hnames_raw[n] = raw;
  r->hvalues[n] = scr_str_new(value, vlen);
  r->nheaders = n + 1;
}

static void scr_http_req_add_trailer(ScrHttpReq *r, const char *name, size_t nlen,
                                     const char *value, size_t vlen) {
  char *lower = malloc(nlen);
  if (!lower && nlen > 0) scr_http_oom();
  for (size_t i = 0; i < nlen; i++) lower[i] = (char)tolower((unsigned char)name[i]);
  size_t n = r->ntrailers + 1;
  r->tnames = realloc(r->tnames, n * sizeof *r->tnames);
  r->tnames_raw = realloc(r->tnames_raw, n * sizeof *r->tnames_raw);
  r->tvalues = realloc(r->tvalues, n * sizeof *r->tvalues);
  if (!r->tnames || !r->tnames_raw || !r->tvalues) scr_http_oom();
  r->tnames[r->ntrailers] = scr_str_new(lower, nlen);
  r->tnames_raw[r->ntrailers] = scr_str_new(name, nlen);
  r->tvalues[r->ntrailers] = scr_str_new(value, vlen);
  r->ntrailers = n;
  free(lower);
}

static void scr_http_conn_abort_request(ScrHttpConn *conn);
static void scr_http_conn_cancel_request_timers(ScrHttpConn *conn);

/* Parser errors answer Node's fixed responses and close: 400 for
 * malformed input, 413 when a chunk's extensions exceed Node's bound, and
 * 431 when a head or trailer block exceeds the field or byte bound. */
static void scr_http_conn_reject(ScrHttpConn *conn, const char *response, size_t len) {
  scr_http_conn_cancel_request_timers(conn);
  /* Node writes the response only when nothing was written on the
   * connection yet (socketOnError's bytesWritten check): after an earlier
   * response on a kept-alive connection it only closes */
  if (scr_net_sock_bytes_written(conn->sock) == 0) scr_net_sock_write_native(conn->sock, response, len);
  scr_net_sock_end(conn->sock);
  conn->len = 0;
  /* Node's socketOnError destroys the socket, and socketOnClose's
   * abortIncoming then destroys an un-ended request with ECONNRESET
   * "aborted" — even when its response already finished, which is how a
   * deferred Transfer-Encoding error reaches a handler that answered. */
  scr_http_conn_abort_request(conn);
  scr_http_conn_drop_request(conn, false);
}

/* Runs the server's 'clientError' listeners with e and the socket; false
 * without a live listener. An uncaught throw in one listener skips the
 * rest, as the event loop reports it. */
static bool scr_http_srv_fire_client_error(ScrHttpSrvCtx *srv, ScrNetSocket *sock,
                                           ScrError *e /*borrowed*/) {
  if (srv == NULL || sock == NULL || !scr_net_ls_has_live(&srv->client_error_ls)) return false;
  ScrNetL *snap;
  size_t count = scr_net_ls_snapshot(&srv->client_error_ls, &snap);
  scr_dyn_this_push(scr_net_sock_server(sock), SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < count; i++) {
    if (!scr_exc_pending()) {
      ((ScrHttpClientErrorFn)snap[i].fn)(snap[i].cb, scr_error_retain(e), scr_net_sock_retain(sock));
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
  return true;
}

/* destroy(err) on a server message destroys its socket with that error, so
 * Node's socket error handler reports the error to the server's
 * 'clientError' listeners. The teardown is deferred: the listeners run
 * after the handler's synchronous tail, before the message's own 'error'
 * and 'close'. The connection may be gone by then, so the emit holds what
 * the listeners need. */
static void scr_http_queue_client_error(ScrHttpConn *conn, ScrError *err /*borrowed*/) {
  if (conn == NULL || conn->client_mode || conn->srv == NULL || conn->sock == NULL) return;
  ScrHttpClientErr *q = calloc(1, sizeof *q);
  if (!q) scr_http_oom();
  q->srv = scr_http_srv_ctx_retain(conn->srv);
  q->sock = scr_net_sock_retain(conn->sock);
  q->err = scr_error_retain(err);
  q->als = scr_als_capture();
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_ERROR, q);
}

static void scr_http_client_err_release(ScrHttpClientErr *p) {
  scr_http_srv_ctx_release(p->srv);
  scr_net_sock_release(p->sock);
  scr_error_release(p->err);
  scr_als_ctx_release(p->als);
  free(p);
}

/* A parse error with 'clientError' listeners: they get the error (code,
 * "Parse Error: <reason>") and the socket instead of the default answer,
 * and the connection reads nothing more, as Node's parser stays failed.
 * False without a listener. */
static bool scr_http_conn_client_error_message(ScrHttpConn *conn, const char *code,
                                               const char *message) {
  if (conn->client_mode || conn->srv == NULL || !scr_net_ls_has_live(&conn->srv->client_error_ls))
    return false;
  ScrStr *msg = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
  scr_str_release(msg);
  scr_error_set_code(e, code);
  conn->len = 0;
  conn->client_errored = true;
  /* The exchange stays attached while the listeners run: Node emits
   * 'clientError' with the request still in state.incoming, so a listener
   * that closes the socket aborts it ('aborted', then 'error' ECONNRESET
   * "aborted", then 'close'); the socket's close path drops it. */
  scr_http_srv_fire_client_error(conn->srv, conn->sock, e);
  scr_error_release(e);
  return true;
}

static bool scr_http_conn_client_error(ScrHttpConn *conn, const char *code, const char *reason) {
  char text[160];
  int n = snprintf(text, sizeof text, "Parse Error: %s", reason);
  return scr_http_conn_client_error_message(conn, code, text);
}

/* llhttp reports HPE_CLOSED_CONNECTION for any bytes after a message whose
 * request said Connection: close — even when the response's own verdict kept
 * the socket open (a handler's shouldKeepAlive override). Node's socketOnError
 * hands the error to 'clientError' listeners; without one it writes the fixed
 * 400 when no in-flight response head is attached (the finished response has
 * detached from the socket) and destroys the socket. */
static void scr_http_conn_after_request_close(ScrHttpConn *conn) {
  static const char response[] = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";
  if (!scr_http_conn_client_error(conn, "HPE_CLOSED_CONNECTION",
                                  "Data after `Connection: close`")) {
    bool in_flight = conn->res != NULL && !conn->res->finished && conn->res->head_sent;
    scr_http_conn_cancel_request_timers(conn);
    if (!in_flight) scr_net_sock_write_native(conn->sock, response, sizeof response - 1);
    scr_net_sock_end(conn->sock);
  }
  conn->len = 0;
  conn->client_errored = true;
}

/* ── request deadlines (Node's connections checker) ───────────────────
 * Node tracks each parsing request from its first byte and expires it when
 * the head is still incomplete past headersTimeout or the whole message
 * past requestTimeout. The compiled runtime arms one absolute timer per
 * deadline instead of sampling on connectionsCheckingInterval; the wire
 * answer is the same 408 Request Timeout. */
static void scr_http_conn_cancel_request_timers(ScrHttpConn *conn) {
  if (conn->headers_timer != 0) {
    scr_clear_interval(conn->headers_timer);
    conn->headers_timer = 0;
  }
  if (conn->request_timer != 0) {
    scr_clear_interval(conn->request_timer);
    conn->request_timer = 0;
  }
  conn->request_timers_armed = false;
}

static void scr_http_conn_request_timeout(ScrHttpConn *conn) {
  if (conn->sock == NULL) return;
  if (scr_http_conn_client_error_message(conn, "ERR_HTTP_REQUEST_TIMEOUT", "Request timeout"))
    return;
  /* Node's socketOnError writes the 408 only while no response has started
   * on this socket; a kept-alive connection whose next request stalled
   * still gets one. */
  if (conn->res == NULL || !conn->res->head_sent) {
    static const char response[] = "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n";
    scr_net_sock_write_native(conn->sock, response, sizeof response - 1);
  }
  scr_net_sock_destroy(conn->sock);
  conn->len = 0;
  scr_http_conn_abort_request(conn);
  scr_http_conn_drop_request(conn, false);
}

static void scr_http_conn_headers_timeout_nt(ScrClosure *cb) {
  ScrHttpConn *conn = (ScrHttpConn *)scr_box_get_ref(cb->caps[0]);
  if (conn == NULL) return;
  conn->headers_timer = 0;
  if (conn->request_timer != 0) {
    scr_clear_interval(conn->request_timer);
    conn->request_timer = 0;
  }
  conn->request_timers_armed = false;
  scr_http_conn_request_timeout(conn);
}

static void scr_http_conn_request_deadline_nt(ScrClosure *cb) {
  ScrHttpConn *conn = (ScrHttpConn *)scr_box_get_ref(cb->caps[0]);
  if (conn == NULL) return;
  conn->request_timer = 0;
  if (conn->headers_timer != 0) {
    scr_clear_interval(conn->headers_timer);
    conn->headers_timer = 0;
  }
  conn->request_timers_armed = false;
  scr_http_conn_request_timeout(conn);
}

/* The timer box only carries the connection pointer: it is canceled before
 * the connection is freed, so the box neither retains nor releases it. */
static void *scr_http_conn_box_retain(void *p) { return p; }
static void scr_http_conn_box_release(void *p) { (void)p; }

static double scr_http_conn_arm_one(ScrHttpConn *conn, void (*fn)(ScrClosure *), double ms) {
  ScrClosure *cb = scr_closure_new((void *)fn, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_conn_box_retain, &scr_http_conn_box_release, NULL);
  scr_box_set_ref(cb->caps[0], conn);
  double handle = scr_set_timeout_handle(cb, ms);
  scr_timer_unref(handle);
  return handle;
}

static void scr_http_conn_arm_request_timers(ScrHttpConn *conn) {
  if (conn->client_mode || conn->request_timers_armed || conn->srv == NULL ||
      conn->srv->server == NULL)
    return;
  double headers = scr_net_server_timeout_raw(conn->srv->server, 2);
  double request = scr_net_server_timeout_raw(conn->srv->server, 3);
  if (!(headers > 0) && !(request > 0)) return;
  conn->request_timers_armed = true;
  if (headers > 0)
    conn->headers_timer = scr_http_conn_arm_one(conn, &scr_http_conn_headers_timeout_nt, headers);
  if (request > 0)
    conn->request_timer = scr_http_conn_arm_one(conn, &scr_http_conn_request_deadline_nt, request);
}

/* The head completed: its deadline is gone, the request deadline survives
 * until the body does. */
static void scr_http_conn_headers_done(ScrHttpConn *conn) {
  if (conn->headers_timer != 0) {
    scr_clear_interval(conn->headers_timer);
    conn->headers_timer = 0;
  }
}

static void scr_http_conn_bad_request(ScrHttpConn *conn) {
  if (scr_http_conn_client_error(conn, "HPE_INVALID_CONSTANT", "Invalid request")) return;
  static const char bad[] = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";
  scr_http_conn_reject(conn, bad, sizeof bad - 1);
}

static void scr_http_conn_header_overflow(ScrHttpConn *conn) {
  if (scr_http_conn_client_error(conn, "HPE_HEADER_OVERFLOW", "Header overflow")) return;
  static const char overflow[] =
      "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n";
  scr_http_conn_reject(conn, overflow, sizeof overflow - 1);
}

/* A message that fails the parser's checks: the client's request errors
 * with the parse error; the server answers it. */
/* The connection's flush-wait list: responses whose 'finish' waits for the
 * socket to take their own bytes, in write order. */
static void scr_http_res_flush_link(ScrHttpRes *res) {
  struct ScrHttpConn *conn = res->flush_conn;
  if (conn == NULL || conn->flush_wait == res || conn->flush_wait_tail == res) return;
  res->flush_next = NULL;
  if (conn->flush_wait_tail != NULL) conn->flush_wait_tail->flush_next = res;
  else conn->flush_wait = res;
  conn->flush_wait_tail = res;
}

static void scr_http_res_flush_unlink(ScrHttpRes *res) {
  struct ScrHttpConn *conn = res->flush_conn;
  ScrHttpRes *next = res->flush_next;
  res->flush_next = NULL;
  if (conn == NULL) return;
  if (conn->flush_wait == res) {
    conn->flush_wait = next;
    if (next == NULL) conn->flush_wait_tail = NULL;
    return;
  }
  ScrHttpRes *prev = conn->flush_wait;
  while (prev != NULL && prev->flush_next != res) prev = prev->flush_next;
  if (prev == NULL) return;
  prev->flush_next = next;
  if (conn->flush_wait_tail == res) conn->flush_wait_tail = prev;
}

static void scr_http_conn_parse_failed(ScrHttpConn *conn, const ScrHttpParseError *err) {
  if (conn->client_mode) {
    scr_http_client_parse_error(conn, err);
  } else if (scr_http_conn_client_error(conn, err->code, err->reason)) {
    /* the listeners answer it */
  } else if (strcmp(err->code, "HPE_CHUNK_EXTENSIONS_OVERFLOW") == 0) {
    static const char large[] = "HTTP/1.1 413 Payload Too Large\r\nConnection: close\r\n\r\n";
    scr_http_conn_reject(conn, large, sizeof large - 1);
  } else {
    scr_http_conn_bad_request(conn);
  }
}

/* Node answers a missing HTTP/1.1 Host through ServerResponse rather than
 * the parser-error path: the 400 is chunked and includes Date. */
static void scr_http_conn_missing_host(ScrHttpConn *conn) {
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_str(&b, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n");
  scr_http_buf_date(&b);
  scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n");
  scr_net_sock_write_native(conn->sock, b.data, b.len);
  free(b.data);
  scr_net_sock_end(conn->sock);
  conn->len = 0;
  scr_http_conn_drop_request(conn, false);
}

/* Delivers a body slice to a request's data listeners (the parser's
 * feed, and the h2 compat DATA-frame feed). */
/* An h2 compat request consumed n body bytes (delivered to its readers or
 * discarded with no consumer): the stream gives the peer that credit back. */
static void scr_http_req_h2_consume(ScrHttpReq *r, size_t n) {
  if (r->h2_stream == NULL || scr_http_h2_ops == NULL || scr_http_h2_ops->consumed == NULL) return;
  scr_http_h2_ops->consumed(r->h2_stream, n);
}

/* A body slice to the pipes: Node pipes the readable's chunks, so a
 * setEncoding program forwards the decoded text and a byte-mode one the
 * buffer. */
static void scr_http_req_pipe_chunk(ScrHttpReq *r, ScrStr *text, ScrBytes *chunk) {
  if (text != NULL) {
    if (text->len == 0) return;
    if (r->pipe_res) scr_http_res_write_str(r->pipe_res, text);
    if (r->pipe_client) scr_http_client_write_str(r->pipe_client, text);
    if (r->pipe_sock) scr_net_sock_write_str(r->pipe_sock, text);
    return;
  }
  if (r->pipe_res) scr_http_res_write_bytes(r->pipe_res, chunk);
  if (r->pipe_client) scr_http_client_write_bytes(r->pipe_client, chunk);
  if (r->pipe_sock) scr_net_sock_write_bytes(r->pipe_sock, chunk);
}

static void scr_http_req_data_listeners(ScrHttpReq *r, ScrStr *text, ScrBytes *chunk) {
  ScrNetL *snap;
  size_t nl = scr_net_ls_snapshot(&r->data_ls, &snap);
  scr_dyn_this_push(r, SCR_DYNH_HTTP_REQ);
  scr_dyn_chunk_text(text);
  for (size_t i = 0; i < nl; i++) {
    if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, chunk);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_chunk_text(NULL);
  scr_dyn_this_pop();
  free(snap);
}

/* The decoder's held partial at body completion: Node's decoder.end()
 * pushes it as one last chunk before 'end' (a truncated utf8 sequence
 * becomes its replacement chars, base64's remainder its padded text). A
 * Buffer-typed listener receives an empty buffer, the text arriving through
 * the chunk window; the iterator's Readable flushes its own decoder in
 * push_null. */
static void scr_http_req_flush_decoder(ScrHttpReq *r) {
  if (r->encoding == NULL || r->dec_pending == 0) return;
  ScrStr *tail = scr_strdec_end(r->encoding, r->dec_pending);
  r->dec_pending = 0;
  if (tail->len == 0) {
    scr_str_release(tail);
    return;
  }
  if (r->data_ls.n > 0) {
    ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, 0);
    chunk->is_buffer = true;
    scr_http_req_data_listeners(r, tail, chunk);
    scr_bytes_release(chunk);
  }
  if (!scr_exc_pending()) scr_http_req_pipe_chunk(r, tail, NULL);
  scr_str_release(tail);
}

static void scr_http_req_deliver(ScrHttpReq *r, const char *data, size_t n) {
  if (!r || n == 0 || r->ended) return;
  r->body_seen = true;
  if (scr_http_req_holding(r)) {
    /* held: delivery waits for the drain; a full buffer stops the
     * socket's reads */
    if (r->pend_len + n > r->pend_cap) {
      size_t cap = r->pend_cap ? r->pend_cap : 4096;
      while (cap < r->pend_len + n) cap *= 2;
      r->pend = realloc(r->pend, cap);
      if (!r->pend) scr_http_oom();
      r->pend_cap = cap;
    }
    memcpy(r->pend + r->pend_len, data, n);
    r->pend_len += n;
    scr_http_req_update_hold(r);
    return;
  }
  bool piped = r->pipe_res != NULL || r->pipe_client != NULL || r->pipe_sock != NULL;
  if (r->data_ls.n == 0 && !piped && r->body_bridge == NULL) {
    if (!r->flowing && r->status >= 0) {
      /* A client response starts paused, like Node's IncomingMessage: held
       * body bytes wait for a consumer (a data listener, a pipe or a
       * for-await loop) instead of being discarded, so a consumer attached
       * a turn later reads the whole body. resume() sets flowing, and the
       * discard below is the path it takes. Re-entering deliver buffers
       * through the holding branch above. */
      r->gated = true;
      scr_http_req_deliver(r, data, n);
      return;
    }
    /* nobody reads this body: the bytes are discarded, so their receive
     * credit returns now rather than stalling the peer's window */
    scr_http_req_h2_consume(r, n);
    return;
  }
  ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
  chunk->is_buffer = true; /* Node delivers a Buffer */
  memcpy(chunk->data, data, n);
  ScrStr *text = NULL;
  if (r->encoding != NULL)
    text = scr_strdec_stream_write(r->encoding, chunk, &r->dec_pending);
  if (r->data_ls.n > 0 && (text == NULL || text->len > 0))
    scr_http_req_data_listeners(r, text, chunk);
  if (!scr_exc_pending()) {
    if (!scr_http_body_iter_push(r, chunk)) scr_http_req_pause(r);
    scr_http_req_pipe_chunk(r, text, chunk);
  }
  scr_str_release(text);
  scr_bytes_release(chunk);
  scr_http_req_h2_consume(r, n);
}

static void scr_http_conn_body_data(ScrHttpConn *conn, const char *data, size_t n) {
  scr_http_req_deliver(conn->req, data, n);
}

static void scr_http_client_response_done(ScrHttpConn *conn);

/* Body complete: 'end' fires on the request; the response may already be
 * finished (handler answered from the head alone) — then the connection
 * resets here instead. Client mode: 'end' on the response, then the
 * whole exchange tears down (one request per connection). */
static void scr_http_conn_body_done(ScrHttpConn *conn) {
  conn->state = SCR_HTTP_HEAD;
  conn->body_remaining = 0;
  scr_http_conn_cancel_request_timers(conn);
  if (conn->client_mode) {
    scr_http_client_response_done(conn);
    return;
  }
  ScrHttpReq *r = conn->req;
  if (r && !r->ended && conn->res && conn->res->finished) {
    /* the response finished while the body was arriving */
    scr_http_conn_end_after_response(conn);
    return;
  }
  if (r) {
    r->received = true;
    scr_http_req_retain(r);
    scr_http_req_finish(r, true);
    scr_http_req_release(r);
  }
  if (conn->res && conn->res->finished) {
    bool keep = conn->res->keep_alive;
    scr_http_conn_drop_request(conn, false);
    if (!keep) scr_net_sock_end(conn->sock);
  }
}

/* Node's continueExpression, /(?:^|\W)100-continue(?:$|\W)/i. */
static bool scr_http_expects_continue(const ScrStr *value) {
  static const char token[] = "100-continue";
  size_t n = sizeof token - 1;
  for (size_t i = 0; i + n <= value->len; i++) {
    bool before = i == 0 || !(isalnum((unsigned char)value->data[i - 1]) || value->data[i - 1] == '_');
    size_t end = i + n;
    bool after = end == value->len || !(isalnum((unsigned char)value->data[end]) || value->data[end] == '_');
    bool match = before && after;
    for (size_t k = 0; k < n && match; k++) match = tolower((unsigned char)value->data[i + k]) == token[k];
    if (match) return true;
  }
  return false;
}

/* Parses one complete request HEAD sitting at buf[0..head_len). Returns
 * false on malformed input, with *overflow set when the head carries more
 * fields than the parser accepts. */
static void scr_http_conn_abort_incoming(ScrHttpConn *conn);

static bool scr_http_conn_parse_head(ScrHttpConn *conn, size_t head_len, bool *overflow,
                                     ScrHttpParseError *err) {
  const char *buf = conn->buf;
  conn->late_error = false;
  /* The scan that just reported DONE recorded the request line and every
   * field as spans over this same buffer, so the head is consumed here
   * without a second search for line ends, colons or spaces. */
  const ScrHttpLineSpan *line = &conn->line_span;
  const ScrHttpFieldSpan *spans = conn->field_spans;

  ScrHttpReq *req = scr_cyc_alloc(sizeof *req, &scr_http_req_cyc_type);
  if (!req) scr_http_oom();
  req->rc = 1;
  req->als = scr_als_capture();
  req->status = -1; /* Node: statusCode is undefined on server requests */
  req->gated = true;
  req->join_dup = conn->srv != NULL && conn->srv->join_dup;
  req->sock = scr_net_sock_retain(conn->sock);
  req->conn = conn;
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  req->method = scr_str_new(buf + line->method_off, line->method_len);
  req->url = scr_str_new(buf + line->target_off, line->target_len);
  req->http10 = line->http10;
  req->version[0] = line->version[0];
  req->version[1] = line->version[1];
  bool http10 = line->http10;

  size_t header_size = req->url->len;
  for (size_t i = 0; i < conn->nfield_spans; i++) {
    const ScrHttpFieldSpan *s = &spans[i];
    const char *v = buf + s->value_off;
    const char *ve = buf + s->value_end;
    while (v < ve && (*v == ' ' || *v == '\t')) v++;
    while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
    scr_http_req_add_header(req, buf + s->name_off, s->name_len, v, (size_t)(ve - v));
    header_size += s->name_len + (size_t)(ve - v);
  }
  if ((conn->max_header_pairs != 0 && req->nheaders > conn->max_header_pairs) ||
      header_size >= scr_http_conn_header_limit(conn)) {
    *overflow = true; /* the only remaining refusal: the size/count bound */
    scr_http_req_release(req);
    return false;
  }
  conn->head_bytes = head_len;
  conn->trailer_bytes = 0;
  conn->trailer_fields = 0;

  /* framing: Content-Length and Transfer-Encoding as the parser checks
   * them (a failed check is the 400) */
  bool chunked = false;
  long long content_length = 0;
  /* llhttp reports a request Transfer-Encoding that does not end in
   * chunked once the head is complete: 'request' fires, then the error */
  ScrHttpParseError late = {NULL, NULL};
  if (!scr_http_framing_check(req->hnames, req->hvalues, req->nheaders, true, &chunked,
                              &content_length, err)) {
    if (strcmp(err->reason, "Request has invalid `Transfer-Encoding`") != 0) {
      *overflow = false;
      scr_http_req_release(req);
      return false;
    }
    late = *err;
    err->code = err->reason = NULL;
    chunked = false;
    content_length = 0;
    conn->late_error = true;
  }
  if (content_length < 0) content_length = 0;
  bool req_keep_alive = !http10;
  bool has_upgrade_hdr = false;
  bool conn_upgrade_token = false;
  for (size_t i = 0; i < req->nheaders; i++) {
    const ScrStr *n = req->hnames[i];
    const ScrStr *v = req->hvalues[i];
    if (n->len == 7 && memcmp(n->data, "upgrade", 7) == 0) {
      has_upgrade_hdr = true;
    } else if (n->len == 10 && memcmp(n->data, "connection", 10) == 0) {
      /* token scan, case-insensitive enough for close/keep-alive */
      /* Node's parser compares these as a comma-separated token list, each
       * token case-insensitively and exactly: "xupgrade" or "notclose" is
       * not the token (the substring test that used to stand here made them
       * count). */
      if (scr_http_header_has_token(v, "upgrade")) conn_upgrade_token = true;
      if (scr_http_header_has_token(v, "close")) req_keep_alive = false;
      else if (scr_http_header_has_token(v, "keep-alive")) req_keep_alive = true;
    }
  }

  /* HTTP/1.1 requires Host (requireHostHeader). CONNECT requests, and
   * upgrade requests an 'upgrade' listener takes, leave the parser before
   * Node's check. */
  bool is_connect = req->method->len == 7 && memcmp(req->method->data, "CONNECT", 7) == 0;
  bool takes_upgrade = has_upgrade_hdr && conn_upgrade_token && conn->srv->upgrade_ls.n > 0;
  if (!http10 && conn->srv->require_host_header && !is_connect && !takes_upgrade) {
    bool has_host = false;
    for (size_t i = 0; i < req->nheaders; i++) {
      const ScrStr *name = req->hnames[i];
      if (name->len == 4 && memcmp(name->data, "host", 4) == 0) {
        has_host = true;
        break;
      }
    }
    if (!has_host) {
      scr_http_req_release(req);
      scr_http_conn_missing_host(conn);
      return true;
    }
  }

  /* A CONNECT request: 'connect' fires INSTEAD of 'request' — the
   * upgrade machinery's exact shape ((req, socket, head); the parser
   * steps aside; no listener destroys the socket, Node's default). The
   * h2 compat server's HTTP/1.1 arm lands here too; its HTTP/2 arm is
   * dispatched separately with the compatibility response handle. */
  if (is_connect) {
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    if (!scr_net_ls_has_live(&conn->srv->connect_ls)) {
      scr_http_req_release(req);
      conn->len = 0;
      scr_net_sock_destroy(conn->sock);
      return true;
    }
    ScrBytes *head = scr_bytes_new(SCR_BYTES_U8, (double)conn->len);
    head->is_buffer = true; /* the upgrade head is a Buffer */
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->connect_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(req);
    return true;
  }

  /* An Upgrade request (Connection: upgrade + an Upgrade header): the
   * 'upgrade' listeners take the socket RAW — the parser steps aside
   * (fn pointers clear; the conn ctx stays until the socket dies), bytes
   * already read past the head travel as `head`, and no 'request' fires.
   * With no listener the request is an ordinary one, as in Node: a client
   * cannot insist on a protocol change. */
  if (takes_upgrade) {
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    ScrBytes *head = scr_bytes_new(SCR_BYTES_U8, (double)conn->len);
    head->is_buffer = true; /* the upgrade head is a Buffer */
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->upgrade_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(req);
    return true;
  }

  /* server.maxRequestsPerSocket: an HTTP/1.1 request past the limit is
   * not delivered to 'request' — 'dropRequest' fires with (req, socket)
   * and the server answers 503 itself. The counter lives on the
   * connection and only counts while the limit is a positive number; the
   * request that reaches the limit still runs, with Connection: close in
   * its head (see scr_http_res_build_head). */
  const ScrDyn *reqs_limit = conn->srv->server != NULL
                                 ? scr_net_server_max_requests_per_socket_raw(conn->srv->server)
                                 : NULL;
  double reqs_max = 0;
  bool reqs_limited = !http10 && scr_http_requests_limit(reqs_limit, &reqs_max);
  conn->requests_count += reqs_limited ? 1 : 0;
  bool reqs_reached = reqs_limited && reqs_max <= (double)conn->requests_count;
  bool reqs_dropped = reqs_limited && reqs_max < (double)conn->requests_count;

  ScrHttpRes *res = scr_cyc_alloc(sizeof *res, &scr_http_res_cyc_type);
  if (!res) scr_http_oom();
  res->rc = 1;
  res->als = scr_als_capture();
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  res->hwm = conn->srv != NULL ? conn->srv->hwm : scr_stream_get_default_hwm(false);
  res->sock = scr_net_sock_retain(conn->sock);
  res->conn = conn;
  res->flush_conn = conn;
  res->keep_alive = req_keep_alive;
  res->has_should_keep_alive = true;
  res->should_keep_alive_val = req_keep_alive; /* Node's constructor + parserOnIncoming */
  res->reject_body_writes = conn->srv->reject_non_standard_body_writes;
  res->max_requests_reached = reqs_reached;
  if (reqs_limit != NULL) res->max_requests_per_socket = scr_dyn_retain((ScrDyn *)reqs_limit);
  res->req_ref = scr_http_req_retain(req); /* res.req — req never points back */
  conn->req = req; /* conn's +1 */
  conn->res = res;
  conn->request_close = !req_keep_alive;

  /* Node's parserOnIncoming: the response's constructor publishes
   * response.created, then request.start goes out — both before the
   * 'request' listeners and before the maxRequestsPerSocket and Expect
   * decisions (a dropped or 417 request still publishes them). */
  scr_http_srv_dc_response_created(req, res);
  scr_http_srv_dc_request_start(req, res, conn->sock);
  /* Node's assignSocket runs after those publishes, so the response they
   * carry has no socket; the 'request' listeners below see it attached. */
  res->socket_assigned = true;

  if (chunked) {
    conn->state = SCR_HTTP_CHUNK_SIZE;
  } else if (content_length > 0) {
    conn->state = SCR_HTTP_BODY_CL;
    conn->body_remaining = (size_t)content_length;
  } else {
    conn->state = SCR_HTTP_HEAD; /* no body */
  }

  /* consume the head bytes */
  memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
  conn->len -= head_len;

  if (reqs_dropped) {
    /* Past the limit: 'dropRequest' listeners get (req, socket) — there
     * is no upgrade head, so the NULL travels through the same adapters
     * — then the server answers 503 itself. Node still keeps the
     * connection open here (the close header is maxRequestsOnConnection
     * -Reached, which does not set _last), so the response body is dumped
     * and the parser waits for the next request, which is dropped too. */
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->drop_request_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req),
                                       scr_net_sock_retain(conn->sock), NULL);
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    if (scr_exc_pending()) return true;
    scr_http_res_write_head(res, 503);
    scr_http_res_end(res);
    return true;
  }

  /* Expect on an HTTP/1.1 request, as Node's server handles it: with a
   * 'checkContinue' listener, 100-continue goes to it instead of
   * 'request' (the handler calls writeContinue()); without one the server
   * writes "100 Continue" and emits 'request'. Any other expectation goes
   * to 'checkExpectation', or answers 417 without a 'request'. */
  ScrNetLs *handlers = &conn->srv->request_ls;
  const ScrStr *expect = NULL;
  for (size_t i = 0; i < req->nheaders && !http10; i++) {
    if (req->hnames[i]->len == 6 && memcmp(req->hnames[i]->data, "expect", 6) == 0) {
      expect = req->hvalues[i];
      break;
    }
  }
  if (expect != NULL) {
    if (scr_http_expects_continue(expect)) {
      /* The mirror of a once registration consumed through the h2 dispatch
       * is dead here: prune it (releasing its callback) before choosing. */
      scr_net_ls_prune(&conn->srv->check_continue_ls);
      if (scr_net_ls_has_live(&conn->srv->check_continue_ls)) handlers = &conn->srv->check_continue_ls;
      else scr_http_res_write_continue(res);
    } else if (scr_net_ls_has_live(&conn->srv->check_expectation_ls)) {
      handlers = &conn->srv->check_expectation_ls;
    } else {
      scr_http_res_write_head(res, 417);
      scr_http_res_end(res);
      /* Node answers 417 from parserOnIncoming and still reports the
       * parser's error afterwards, so the connection fails rather than
       * parsing the bytes behind the head as another request. */
      if (late.code != NULL) {
        scr_http_conn_abort_request(conn);
        scr_http_conn_parse_failed(conn, &late);
      }
      return true;
    }
  }

  /* fire the 'request' listeners (macrotask, main stack) — snapshot at
   * emit time, the scr_net_fire0 discipline; each listener gets its own
   * req/res refs (the adapters release what their shape drops) */
  {
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(handlers, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpReqFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req), scr_http_res_retain(res));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
  }
  if (scr_exc_pending()) return true; /* the loop surfaces it */
  if (late.code != NULL) {
    scr_http_conn_abort_request(conn);
    scr_http_conn_parse_failed(conn, &late);
    return true;
  }
  if (!chunked && content_length == 0) {
    /* headless body: 'end' delivers to the listeners the handler attached */
    scr_http_conn_body_done(conn);
  }
  return true;
}

/* The parse pump: consume as much of conn->buf as the state machine can. */
static void scr_http_conn_pump(ScrHttpConn *conn) {
  for (;;) {
    if (scr_exc_pending()) return;
    if (conn->state == SCR_HTTP_HEAD) {
      if (conn->client_mode) {
        if (conn->client == NULL || conn->client_resp_started) {
          /* response already delivered (or torn down): stray bytes after
           * the exchange are discarded — the socket is closing anyway */
          conn->len = 0;
          return;
        }
      } else if (conn->req != NULL && conn->res == NULL) {
        return; /* torn down */
      }
      /* between requests, or awaiting a head */
      if (conn->len == 0) return;
      /* byte after a Connection: close message: the parser is closed */
      if (!conn->client_mode && conn->request_close) {
        scr_http_conn_after_request_close(conn);
        return;
      }
      /* the first byte of a request starts its deadlines (Node's parser
       * records message-begin before the head is complete) */
      if (!conn->client_mode && !conn->request_timers_armed)
        scr_http_conn_arm_request_timers(conn);
      ScrHttpParseError err = {NULL, NULL};
      size_t skip = 0, head_len = 0;
      /* Server requests record the head's spans during the validating scan;
       * client responses keep their path untouched (spans are a server-mode
       * saving, and the client parse below is not span-driven). */
      bool span_sink = !conn->client_mode;
      int scan = scr_http_head_scan(
          conn->buf, conn->len, conn->client_mode,
          span_sink ? &conn->field_spans : NULL,
          span_sink ? &conn->nfield_spans : NULL,
          span_sink ? &conn->field_spans_cap : NULL,
          span_sink ? &conn->line_span : NULL, &skip, &head_len, &err);
      if (skip > 0) {
        /* the CR/LF bytes before a start line */
        memmove(conn->buf, conn->buf + skip, conn->len - skip);
        conn->len -= skip;
      }
      if (scan != SCR_HTTP_SCAN_DONE) {
        if (conn->len > scr_http_conn_raw_limit(conn)) {
          conn->header_overflow = true;
          if (conn->client_mode) scr_http_client_head_overflow(conn);
          else scr_http_conn_header_overflow(conn);
        } else if (scan == SCR_HTTP_SCAN_ERROR) {
          scr_http_conn_parse_failed(conn, &err);
        }
        return;
      }
      if (head_len > scr_http_conn_raw_limit(conn)) {
        conn->header_overflow = true;
        if (conn->client_mode) scr_http_client_head_overflow(conn);
        else scr_http_conn_header_overflow(conn);
        return;
      }
      if (conn->client_mode) {
        if (!scr_http_client_parse_head(conn, head_len, &err)) {
          if (err.code != NULL) scr_http_client_parse_error(conn, &err);
          else scr_http_client_head_overflow(conn);
        }
        if (scr_exc_pending()) return;
        continue;
      }
      /* a previous exchange must be COMPLETE before the next parses: the
       * response may still be streaming (keep-alive pipelining waits) */
      if (conn->res != NULL && !conn->res->finished) return;
      if (conn->res != NULL) scr_http_conn_drop_request(conn, false);
      bool overflow = false;
      ScrHttpParseError head_err = {NULL, NULL};
      if (!scr_http_conn_parse_head(conn, head_len, &overflow, &head_err)) {
        if (overflow) scr_http_conn_header_overflow(conn);
        else if (head_err.code != NULL) scr_http_conn_parse_failed(conn, &head_err);
        else scr_http_conn_bad_request(conn);
        return;
      }
      scr_http_conn_headers_done(conn);
      if (conn->state == SCR_HTTP_HEAD) {
        /* no body: the message is complete at the head */
        scr_http_conn_cancel_request_timers(conn);
      }
      continue;
    }
    if (conn->state == SCR_HTTP_BODY_CL) {
      if (conn->len == 0) return;
      size_t take = conn->len < conn->body_remaining ? conn->len : conn->body_remaining;
      scr_http_conn_body_data(conn, conn->buf, take);
      memmove(conn->buf, conn->buf + take, conn->len - take);
      conn->len -= take;
      conn->body_remaining -= take;
      if (conn->body_remaining == 0) scr_http_conn_body_done(conn);
      else return;
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_SIZE) {
      ScrHttpParseError err = {NULL, NULL};
      unsigned long long size = 0;
      size_t consumed = 0;
      int scan = scr_http_scan_chunk_size(conn->buf, conn->len, &size, &consumed, &err);
      if (scan == SCR_HTTP_SCAN_MORE) {
        /* leading zeros do not change a chunk size and the parser accepts
         * any number of them; dropping all but one of a long run keeps it
         * from growing the buffer */
        size_t zeros = 0;
        while (zeros < conn->len && conn->buf[zeros] == '0') zeros++;
        if (zeros > 64) {
          memmove(conn->buf, conn->buf + zeros - 1, conn->len - (zeros - 1));
          conn->len -= zeros - 1;
        }
        return;
      }
      if (scan == SCR_HTTP_SCAN_ERROR) {
        scr_http_conn_parse_failed(conn, &err);
        return;
      }
      memmove(conn->buf, conn->buf + consumed, conn->len - consumed);
      conn->len -= consumed;
      if (size == 0) {
        conn->state = SCR_HTTP_CHUNK_TRAILER;
      } else {
        conn->state = SCR_HTTP_CHUNK_DATA;
        conn->body_remaining = size;
      }
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_DATA) {
      if (conn->len == 0) return;
      size_t take = conn->len < conn->body_remaining ? conn->len : conn->body_remaining;
      scr_http_conn_body_data(conn, conn->buf, take);
      memmove(conn->buf, conn->buf + take, conn->len - take);
      conn->len -= take;
      conn->body_remaining -= take;
      if (conn->body_remaining == 0) conn->state = SCR_HTTP_CHUNK_CRLF;
      else return;
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_CRLF) {
      if (conn->len < 1 || (conn->buf[0] == '\r' && conn->len < 2)) return;
      if (conn->buf[0] != '\r' || conn->buf[1] != '\n') {
        ScrHttpParseError err = {"HPE_STRICT", "Expected LF after chunk data"};
        scr_http_conn_parse_failed(conn, &err);
        return;
      }
      memmove(conn->buf, conn->buf + 2, conn->len - 2);
      conn->len -= 2;
      conn->state = SCR_HTTP_CHUNK_SIZE;
      continue;
    }
    if (conn->state == SCR_HTTP_BODY_EOF) {
      /* RESPONSE mode, no framing header: every arrived byte is body;
       * EOF completes it (the eof hook calls body_done). */
      if (conn->len == 0) return;
      scr_http_conn_body_data(conn, conn->buf, conn->len);
      conn->len = 0;
      return;
    }
    if (conn->state == SCR_HTTP_CHUNK_TRAILER) {
      /* One complete field per pass; preserve wire case/order and keep
       * trailers separate from the head until 'end' fires. The section
       * received so far passes the header-line checks first. */
      if (conn->len == 0) return;
      ScrHttpParseError err = {NULL, NULL};
      size_t section_end = 0;
      if (scr_http_scan_fields(conn->buf, conn->len, 0, false, &section_end, &err, NULL, NULL,
                               NULL) == SCR_HTTP_SCAN_ERROR) {
        scr_http_conn_parse_failed(conn, &err);
        return;
      }
      if (conn->len < 2) return;
      if (conn->buf[0] == '\r' && conn->buf[1] == '\n') {
        if (!scr_http_conn_trailer_fits(conn, 2, false)) {
          conn->header_overflow = true;
          if (conn->client_mode) scr_http_client_head_overflow(conn);
          else scr_http_conn_header_overflow(conn);
          return;
        }
        memmove(conn->buf, conn->buf + 2, conn->len - 2);
        conn->len -= 2;
        conn->trailer_bytes += 2;
        scr_http_conn_body_done(conn);
        continue;
      }
      char *eol = NULL;
      for (size_t i = 0; i + 1 < conn->len; i++) {
        if (conn->buf[i] == '\r' && conn->buf[i + 1] == '\n') {
          eol = conn->buf + i;
          break;
        }
      }
      if (!eol) {
        if (!scr_http_conn_trailer_fits(conn, conn->len, false)) {
          conn->header_overflow = true;
          if (conn->client_mode) scr_http_client_head_overflow(conn);
          else scr_http_conn_header_overflow(conn);
        }
        return;
      }
      char *colon = memchr(conn->buf, ':', (size_t)(eol - conn->buf));
      bool valid = colon != NULL && colon != conn->buf;
      for (char *p = conn->buf; valid && p < colon; p++) valid = scr_http_token_char((unsigned char)*p);
      if (!valid) {
        if (conn->client_mode) scr_http_client_head_overflow(conn);
        else scr_http_conn_bad_request(conn);
        return;
      }
      /* A framing header in the trailer section is a parse error, as in
       * llhttp, whose header checks run on trailer fields too:
       * Content-Length after a chunked body on either side, and
       * Transfer-Encoding in a request. */
      size_t name_len = (size_t)(colon - conn->buf);
      bool length_field = name_len == 14, coding_field = name_len == 17 && !conn->client_mode;
      for (size_t k = 0; k < name_len && (length_field || coding_field); k++) {
        char lower = (char)tolower((unsigned char)conn->buf[k]);
        if (length_field) length_field = lower == "content-length"[k];
        if (coding_field) coding_field = lower == "transfer-encoding"[k];
      }
      if (length_field || coding_field) {
        ScrHttpParseError framing = {NULL, NULL};
        if (length_field) {
          scr_http_scan_fail(&framing, "HPE_INVALID_CONTENT_LENGTH",
                             "Content-Length can't be present with Transfer-Encoding");
        } else {
          scr_http_scan_fail(&framing, "HPE_INVALID_TRANSFER_ENCODING",
                             "Invalid `Transfer-Encoding` header value");
        }
        scr_http_conn_parse_failed(conn, &framing);
        return;
      }
      char *value = colon + 1;
      while (value < eol && (*value == ' ' || *value == '\t')) value++;
      char *end = eol;
      while (end > value && (end[-1] == ' ' || end[-1] == '\t')) end--;
      for (char *p = value; valid && p < end; p++) {
        unsigned char ch = (unsigned char)*p;
        valid = (ch >= 32 || ch == '\t') && ch != 127;
      }
      if (!valid) {
        if (conn->client_mode) scr_http_client_head_overflow(conn);
        else scr_http_conn_bad_request(conn);
        return;
      }
      size_t consumed = (size_t)(eol - conn->buf) + 2;
      if (!scr_http_conn_trailer_fits(conn, consumed, true)) {
        conn->header_overflow = true;
        if (conn->client_mode) scr_http_client_head_overflow(conn);
        else scr_http_conn_header_overflow(conn);
        return;
      }
      /* An early server response releases the request but deliberately leaves
       * this parser in its chunk states so the wire remains validated. */
      if (conn->req) {
        scr_http_req_add_trailer(conn->req, conn->buf, (size_t)(colon - conn->buf),
                                 value, (size_t)(end - value));
      }
      memmove(conn->buf, conn->buf + consumed, conn->len - consumed);
      conn->len -= consumed;
      conn->trailer_bytes += consumed;
      conn->trailer_fields++;
      continue;
    }
    return;
  }
}

/* ── the native socket hooks ─────────────────────────────────────────── */

static void scr_http_conn_data(void *ctx, const char *buf, size_t n) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_errored) return;
  if (conn->pool_agent != NULL) {
    /* Data on an idle pooled socket: the agent destroys the socket, as
     * Node's free-socket read guard does, so the bytes are never read as
     * the next request's response. */
    scr_net_sock_destroy(conn->sock);
    return;
  }
  if (conn->len + n > conn->cap) {
    size_t cap = conn->cap ? conn->cap : 8192;
    while (cap < conn->len + n) cap *= 2;
    conn->buf = realloc(conn->buf, cap);
    if (!conn->buf) scr_http_oom();
    conn->cap = cap;
  }
  memcpy(conn->buf + conn->len, buf, n);
  conn->len += n;
  if (conn->keep_alive_timer) {
    /* the next request restores server.timeout (Node's onParserExecute) */
    conn->keep_alive_timer = false;
    ScrNetServer *srv = scr_net_sock_server(conn->sock);
    scr_net_sock_set_timeout(conn->sock, srv != NULL ? scr_net_server_idle_ms(srv) : 0);
  }
  conn->pumping = true;
  scr_http_conn_pump(conn);
  conn->pumping = false;
  if (conn->res_close_deferred) {
    conn->res_close_deferred = false;
    if (conn->res) scr_http_queue_res_close(conn->res);
  }
}

static void scr_http_client_eof(ScrHttpConn *conn);
static void scr_http_client_closed(ScrHttpConn *conn);
static void scr_http_client_conn_free(ScrHttpConn *conn);

static void scr_http_conn_abort_incoming(ScrHttpConn *conn);
static void scr_http_res_socket_lost(ScrHttpConn *conn);

static void scr_http_conn_eof(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) {
    scr_http_client_eof(conn);
    return;
  }
  /* client FIN between requests: our half closes too (keep-alive over);
   * with a response unfinished the request is aborted, as Node's
   * socketOnEnd aborts it (httpAllowHalfOpen is off) */
  scr_http_conn_abort_incoming(conn);
  scr_http_conn_drop_request(conn, false);
  conn->len = 0;
}

/* Node's abortIncoming for one request: it is destroyed with ECONNRESET
 * "aborted". 'aborted' fires now, then the response's 'close', the
 * request's 'error' (with a listener) and its 'close'. A request whose
 * body was read to 'end' is already destroyed and only closes. This runs
 * whether or not the response finished: a parser failure can arrive after
 * the handler answered, and Node destroys the socket before the response
 * flushes, so 'finish' never fires. */
static void scr_http_conn_abort_request(ScrHttpConn *conn) {
  ScrHttpReq *req = conn->req;
  if (req == NULL || req->end_consumed || req->close_emitted || req->destroyed) return;
  req->destroyed = true;
  req->aborted = true;
  /* the later events queue first: an 'aborted' listener can end the
   * response, which detaches it from the connection and queues the
   * request's 'close'; that response never sends its body */
  ScrHttpRes *res = conn->res != NULL ? scr_http_res_retain(conn->res) : NULL;
  if (res != NULL) {
    scr_http_res_mark_unflushed(res);
    scr_http_queue_res_close(res);
  }
  scr_http_queue_req_aborted(req);
  scr_http_req_retain(req);
  /* 'aborted' first, then the signal's abort listeners — both are user code:
   * they run under the retain, and the abort listeners see the signal
   * aborted, the 'aborted' listeners do not (Node's _destroy order). */
  scr_net_fire0_this(&req->aborted_ls, req, SCR_DYNH_HTTP_REQ);
  scr_net_ls_drop(&req->aborted_ls);
  scr_http_req_abort_signal(req);
  if (res != NULL) scr_http_res_release(res);
  scr_http_req_release(req);
}

/* The close-time form: only an unfinished response can still abort its
 * request (a finished one detached the exchange long ago). */
static void scr_http_conn_abort_incoming(ScrHttpConn *conn) {
  if (conn->req == NULL || conn->res == NULL || conn->res->finished) return;
  scr_http_conn_abort_request(conn);
}

static void scr_http_conn_closed(void *ctx) {
  scr_http_conn_cancel_request_timers((ScrHttpConn *)ctx);
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) {
    scr_http_client_closed(conn);
    return;
  }
  scr_http_res_socket_lost(conn);
  scr_http_conn_abort_incoming(conn);
  scr_http_conn_drop_request(conn, false);
}

/* Socket errors under a parser: the protocol layer owns the story. On
 * the SERVER an abrupt client death (ECONNRESET mid-request) must never
 * crash the process — Node's http server swallows these into request
 * teardown ('error' listeners on the req get "aborted"); the CLIENT
 * routes them to the request handle's 'error'. Always consumed: the
 * underlying socket's own listeners never see a parser-owned error. */
static bool scr_http_client_sock_err(ScrHttpConn *conn, ScrStr *msg);

/* A response whose body is still buffered when the connection dies can
 * never finish: drop its finish wait and listeners so its close is not held
 * back behind a flush that a settled socket will never deliver (Node's
 * socketOnError path). */
static void scr_http_res_socket_lost(ScrHttpConn *conn) {
  /* the socket can no longer take these responses' bytes: nothing of the
   * connection's flush-wait list survives it */
  ScrHttpRes *res = conn->flush_wait;
  while (res != NULL) {
    ScrHttpRes *next = res->flush_next;
    scr_http_res_flush_unlink(res);
    res->flush_conn = NULL;
    res = next;
  }
  if (conn->res == NULL || !conn->res->finished || conn->res->writable_finished) return;
  scr_http_res_mark_unflushed(conn->res);
}

static bool scr_http_conn_err(void *ctx, ScrStr *msg) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) return scr_http_client_sock_err(conn, msg);
  scr_http_res_socket_lost(conn);
  if (conn->req != NULL && conn->res != NULL && !conn->res->finished) {
    scr_http_conn_abort_incoming(conn);
  } else if (conn->req && conn->req->err_ls.n > 0) {
    ScrStr *aborted = scr_str_new("aborted", 7);
    scr_net_fire_err_this(&conn->req->err_ls, aborted, conn->req, SCR_DYNH_HTTP_REQ);
    scr_str_release(aborted);
  }
  scr_http_conn_drop_request(conn, false);
  return true;
}

static void scr_http_conn_free(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  scr_http_conn_cancel_request_timers(conn);
  if (conn->client_mode) {
    scr_http_client_conn_free(conn);
    return;
  }
  scr_http_res_socket_lost(conn);
  scr_http_conn_drop_request(conn, false);
  if (conn->srv) scr_http_srv_ctx_release(conn->srv);
  free(conn->buf);
  free(conn->field_spans);
  free(conn);
}

static bool scr_http_conn_is_idle(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  return !conn->client_mode && conn->state == SCR_HTTP_HEAD &&
         conn->req == NULL && conn->len == 0;
}

/* Node's server socketOnTimeout emits on an incomplete request, then on
 * the active response. Listener presence, including a once listener
 * removed by the emit, prevents the server's unhandled auto-destroy. */
static bool scr_http_conn_server_timeout(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  bool handled = false;
  if (conn->client_mode) return false;
  ScrHttpReq *req = conn->req;
  if (req && !req->ended && !req->destroyed && req->timeout_ls.n > 0) {
    handled = true;
    scr_http_req_retain(req);
    scr_net_fire0_this(&req->timeout_ls, req, SCR_DYNH_HTTP_REQ);
    scr_http_req_release(req);
  }
  if (scr_exc_pending()) return handled;
  ScrHttpRes *res = conn->res;
  if (res && !res->close_emitted && res->timeout_ls.n > 0) {
    handled = true;
    scr_http_res_retain(res);
    scr_net_fire0_this(&res->timeout_ls, res, SCR_DYNH_HTTP_RES);
    scr_http_res_release(res);
  }
  return handled;
}

/* The socket took more bytes: every response whose own offset is reached
 * finishes now (Node's per-message completion), in write order. */
static void scr_http_conn_write_progress(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn == NULL || conn->sock == NULL || conn->flush_wait == NULL) return;
  double flushed = scr_net_sock_bytes_flushed(conn->sock);
  ScrHttpRes *res = conn->flush_wait;
  while (res != NULL) {
    ScrHttpRes *next = res->flush_next;
    if (flushed >= res->flush_target) {
      scr_http_res_flush_unlink(res);
      scr_http_queue_res_finish(res);
    }
    res = next;
  }
}

/* The server's native connection hook: one parser per accepted socket. */
static void scr_http_on_connection(void *ctx, ScrNetSocket *sock) {
  ScrHttpSrvCtx *srv = (ScrHttpSrvCtx *)ctx;
  ScrHttpConn *conn = calloc(1, sizeof *conn);
  if (!conn) scr_http_oom();
  conn->sock = sock; /* borrowed — see the struct comment */
  conn->srv = scr_http_srv_ctx_retain(srv);
  conn->max_header_size = srv->max_header_size;
  conn->max_header_pairs =
      scr_http_header_pair_limit(scr_net_server_max_headers_count_raw(srv->server));
  scr_net_sock_set_native_reader(sock, &scr_http_conn_data, &scr_http_conn_eof,
                                  &scr_http_conn_closed, conn, &scr_http_conn_free);
  scr_net_sock_set_native_idle_checker(sock, &scr_http_conn_is_idle);
  scr_net_sock_set_native_events(sock, NULL, &scr_http_conn_err);
  scr_net_sock_set_native_http_timeout(sock, &scr_http_conn_server_timeout);
  scr_net_sock_set_native_write_progress(sock, &scr_http_conn_write_progress);
  /* Node starts the headers deadline at accept: a client that sends no
   * bytes at all must still time out. */
  scr_http_conn_arm_request_timers(conn);
}

/* The unguarded h2-only stream call (`req.stream.on(...)`): stream IS
 * undefined on every connection this lowering accepts — and on every
 * HTTP/1.1 connection of Node's own allowHTTP1 server — so calling
 * through it is Node's member read on undefined: the exact catchable
 * TypeError, member name interpolated. Borrows the name; never returns. */
void scr_http2_stream_undef_call(ScrStr *member) {
  char msg[128];
  int n = snprintf(msg, sizeof msg, "Cannot read properties of undefined (reading '%.*s')",
                   (int)member->len, member->data);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

/* http.createServer(handler): an ordinary net server whose connections
 * feed the parser; listen/close/address/'error' all ride the net surface.
 * A NULL handler (http2.createSecureServer's route) creates the server
 * with an empty 'request' list — server.on("request", ...) fills it. */
ScrNetServer *scr_http_create_server(ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn) {
  scr_http_install();
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  scr_net_server_enable_http_timeout_surface(s);
  ScrHttpSrvCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_http_oom();
  ctx->proto = SCR_NET_PROTO_HTTP1;
  ctx->rc = 1;
  ctx->server = s;
  ctx->require_host_header = true;
  ctx->hwm = scr_stream_get_default_hwm(false);
  ctx->connections_checking_interval = 30000;
  if (handler != NULL) scr_net_ls_add(&ctx->request_ls, handler, (void *)fn, false);
  scr_net_server_set_native_conn(s, &scr_http_on_connection, ctx, &scr_http_srv_ctx_free);
  scr_net_server_set_http_ctx(s, ctx);
  scr_net_server_set_proto_settle(s, &scr_http_srv_ctx_settle);
  return s;
}

/* Node's validateInteger(value, 'maxHeaderSize', 0). False with the
 * exception pending. */
static bool scr_http_max_header_size_valid(double value) {
  bool integer = isfinite(value) && value == floor(value);
  if (integer && value >= 0 && value <= 9007199254740991.0) return true;
  char shown[48];
  scr_num_received(value, shown);
  char msg[192];
  int n = snprintf(msg, sizeof msg,
                   integer ? "The value of \"maxHeaderSize\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s"
                           : "The value of \"maxHeaderSize\" is out of range. It must be an integer. Received %s",
                   shown);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
  return false;
}

/* http.setMaxIdleHTTPParsers(max): Node's validateInteger(max, 'max', 1)
 * and nothing else to do here. Node keeps a pool of idle parser objects
 * and this sets its size; the compiled parser is state inside each
 * connection, so there is no pool to size. */
void scr_http_set_max_idle_parsers(const ScrDyn *max /*borrowed*/) {
  if (max->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("max", "of type number", max);
    return;
  }
  double value = max->v.num;
  bool integer = isfinite(value) && value == floor(value);
  if (integer && value >= 1 && value <= 9007199254740991.0) return;
  char shown[48];
  scr_num_received(value, shown);
  char msg[192];
  int n = snprintf(msg, sizeof msg,
                   integer ? "The value of \"max\" is out of range. It must be >= 1 && <= 9007199254740991. Received %s"
                           : "The value of \"max\" is out of range. It must be an integer. Received %s",
                   shown);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
}

/* ── the module's environment proxy (Node 24) ─────────────────────────────
 * The function only configures the module; the default agent's requests
 * resolve the proxy per target when they are made. */
typedef struct {
  bool enabled;
  bool from_process; /* configured by NODE_USE_ENV_PROXY, not by the caller */
  ScrStr *http_proxy;  /* HTTP_PROXY / http_proxy */
  ScrStr *https_proxy; /* HTTPS_PROXY / https_proxy */
  ScrStr *no_proxy;    /* NO_PROXY / no_proxy */
} ScrHttpProxyEnv;

static SCR_TL ScrHttpProxyEnv scr_http_proxy_env;
/* An explicit setGlobalProxyFromEnv call outranks the startup switch. */
static SCR_TL bool scr_http_proxy_env_explicit;
/* Whether the startup switch has been read (the environment is read once,
 * as Node reads it at startup). */
static SCR_TL bool scr_http_proxy_env_checked;

static void scr_http_proxy_env_clear(void) {
  scr_str_release(scr_http_proxy_env.http_proxy);
  scr_str_release(scr_http_proxy_env.https_proxy);
  scr_str_release(scr_http_proxy_env.no_proxy);
  scr_http_proxy_env.http_proxy = NULL;
  scr_http_proxy_env.https_proxy = NULL;
  scr_http_proxy_env.no_proxy = NULL;
}

/* One proxy variable: the caller's object first (Node reads both the
 * uppercase and the lowercase spelling), then the process environment when
 * no object was given. Only string values count. */
static ScrStr *scr_http_proxy_env_value(const ScrDyn *env, const char *upper,
                                        const char *lower) {
  if (env != NULL && env->kind != SCR_DYN_UNDEF && env->kind != SCR_DYN_NULL) {
    ScrDyn *materialized =
        env->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(env) : NULL;
    const ScrDyn *obj = materialized != NULL ? materialized : env;
    ScrStr *out = NULL;
    if (obj->kind == SCR_DYN_OBJ) {
      /* Node reads the lowercase spelling first: a present string overrides
       * the uppercase one, while an empty or non-string value falls back */
      const ScrDyn *v = scr_dyn_obj_get(obj, lower, strlen(lower));
      if (v != NULL && (v->kind != SCR_DYN_STR || v->v.str->len == 0)) v = NULL;
      if (v == NULL) v = scr_dyn_obj_get(obj, upper, strlen(upper));
      if (v != NULL && v->kind == SCR_DYN_STR) out = scr_str_retain(v->v.str);
    }
    scr_dyn_release(materialized);
    return out;
  }
  const char *raw = scr_getenv(lower);
  if (raw == NULL || raw[0] == '\0') raw = scr_getenv(upper);
  return raw != NULL ? scr_str_new(raw, strlen(raw)) : NULL;
}

static void scr_http_proxy_env_apply(const ScrDyn *env /*borrowed, nullable*/) {
  scr_http_proxy_env_clear();
  scr_http_proxy_env.http_proxy = scr_http_proxy_env_value(env, "HTTP_PROXY", "http_proxy");
  scr_http_proxy_env.https_proxy = scr_http_proxy_env_value(env, "HTTPS_PROXY", "https_proxy");
  scr_http_proxy_env.no_proxy = scr_http_proxy_env_value(env, "NO_PROXY", "no_proxy");
  scr_http_proxy_env.enabled = true;
}

void scr_http_set_global_proxy_from_env(const ScrDyn *env /*borrowed*/) {
  scr_http_proxy_env_apply(env);
  scr_http_proxy_env.from_process = false;
  scr_http_proxy_env_explicit = true;
  scr_http_proxy_env_checked = true;
}

/* NODE_USE_ENV_PROXY=1 is Node 24's startup switch for the same
 * configuration: the module's proxy is the process environment, with no
 * explicit call. Only "1" enables it, and a program's own call wins. */
static void scr_http_proxy_env_default(void) {
  if (scr_http_proxy_env_checked || scr_http_proxy_env_explicit) return;
  scr_http_proxy_env_checked = true;
  const char *use = scr_getenv("NODE_USE_ENV_PROXY");
  if (use == NULL || strcmp(use, "1") != 0) return;
  scr_http_proxy_env_apply(NULL);
  scr_http_proxy_env.from_process = true;
}

/* The createServer option checks Node's constructor runs as it reads each
 * option, ahead of reading the next one; they leave Node's error pending
 * without needing a server to apply the value to. */
bool scr_http_server_max_header_size_check(double value) {
  return scr_http_max_header_size_valid(value);
}

void scr_http_server_timeout_option_check(double field, const ScrDyn *value /*borrowed*/) {
  static const char *const names[] = {
    "timeout", "keepAliveTimeout", "headersTimeout", "requestTimeout",
    "keepAliveTimeoutBuffer",
  };
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  if (value->kind == SCR_DYN_UNDEF) return;
  if (value->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail(names[i], "of type number", value);
    return;
  }
  scr_net_server_timeout_option_check(field, value->v.num);
}

/* headersTimeout's relation to the request timeout: Node's default,
 * min(60000, requestTimeout), never exceeds it, so only a given headers
 * timeout can fail this check. The condition matches the setter's. */
void scr_http_server_headers_timeout_check(const ScrDyn *request_timeout /*borrowed, nullable*/,
                                           const ScrDyn *headers_timeout /*borrowed, nullable*/) {
  double request = 300000;
  if (request_timeout != NULL && request_timeout->kind == SCR_DYN_NUM)
    request = request_timeout->v.num;
  else if (request_timeout != NULL && request_timeout->kind != SCR_DYN_UNDEF)
    return; /* the type error is pending */
  if (headers_timeout == NULL || headers_timeout->kind == SCR_DYN_UNDEF) return;
  if (headers_timeout->kind != SCR_DYN_NUM) return; /* the type error is pending */
  double headers = headers_timeout->v.num;
  if (request > 0 && headers > 0 && headers > request) {
    char shown[48];
    scr_num_received(headers, shown);
    char msg[192];
    int n = snprintf(msg, sizeof msg,
                     "The value of \"headersTimeout\" is out of range. It must be <= requestTimeout. Received %s",
                     shown);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
  }
}

/* Node's validateBoolean for a createServer option; `name` carries the
 * property name Node's message shows. */
void scr_http_server_boolean_option_check(const char *name, const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_UNDEF) return;
  if (value->kind != SCR_DYN_BOOL) scr_dyn_arg_type_fail(name, "of type boolean", value);
}

/* createServer({ maxHeaderSize }): the server's header size bound. */
void scr_http_server_max_header_size(ScrNetServer *s, double value) {
  if (!scr_http_max_header_size_valid(value)) return;
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->max_header_size = (size_t)value;
}

/* createServer({ joinDuplicateHeaders: true, ... }): repeated request
 * header names read back joined with ", " where Node's default (and this
 * parser's) keeps the first occurrence. A no-op on parserless servers. */
void scr_http_server_join_duplicate_headers(ScrNetServer *s) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->join_dup = true;
}

void scr_http_server_allow_missing_host_header(ScrNetServer *s) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->require_host_header = false;
}

/* createServer({ requestTimeout?, headersTimeout? }): Node derives the
 * headersTimeout default from the request timeout (min(60000,
 * requestTimeout)) and refuses a headers timeout longer than the request
 * timeout. Both fields hold what the option setters just stored. */
void scr_http_server_headers_timeout_default(ScrNetServer *s,
                                             const ScrDyn *headers_value /*borrowed*/) {
  bool headers_given = headers_value != NULL && headers_value->kind != SCR_DYN_UNDEF;
  double request = scr_net_server_timeout_raw(s, 3);
  if (!headers_given) {
    double headers = request < 60000 ? request : 60000;
    scr_net_server_timeout_set(s, 2, headers);
  }
  double headers = scr_net_server_timeout_raw(s, 2);
  if (request > 0 && headers > 0 && headers > request) {
    char shown[48];
    scr_num_received(headers, shown);
    char msg[192];
    int n = snprintf(msg, sizeof msg,
                     "The value of \"headersTimeout\" is out of range. It must be <= requestTimeout. Received %s",
                     shown);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
  }
}

/* createServer({ connectionsCheckingInterval }): Node's validateInteger
 * ladder; an explicit undefined is the absent option. False with the
 * exception pending. */
static bool scr_http_connections_checking_interval_valid(const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_UNDEF) return true;
  if (value->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("connectionsCheckingInterval", "of type number", value);
    return false;
  }
  double interval = value->v.num;
  bool integer = isfinite(interval) && interval == floor(interval);
  if (integer && interval >= 0 && interval <= 9007199254740991.0) return true;
  char shown[48];
  scr_num_received(interval, shown);
  char msg[224];
  int n = snprintf(msg, sizeof msg,
                   integer ? "The value of \"connectionsCheckingInterval\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s"
                           : "The value of \"connectionsCheckingInterval\" is out of range. It must be an integer. Received %s",
                   shown);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
  return false;
}

void scr_http_server_connections_checking_interval_check(const ScrDyn *value /*borrowed*/) {
  scr_http_connections_checking_interval_valid(value);
}

void scr_http_server_connections_checking_interval(ScrNetServer *s,
                                                    const ScrDyn *value /*borrowed*/) {
  if (!scr_http_connections_checking_interval_valid(value)) return;
  if (value->kind == SCR_DYN_UNDEF) return;
  double interval = value->v.num;
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->connections_checking_interval = interval;
}

/* createServer({ rejectNonStandardBodyWrites: true }). */
void scr_http_server_reject_non_standard_body_writes(ScrNetServer *s,
                                                      const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_UNDEF) return; /* the optional field is absent */
  if (value->kind != SCR_DYN_BOOL) {
    scr_dyn_arg_type_fail("options.rejectNonStandardBodyWrites", "of type boolean", value);
    return;
  }
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1)
    ctx->reject_non_standard_body_writes = value->v.b;
}

/* An HTTP event's add: 'newListener' fires first, and a handler's throw
 * abandons the registration, as in Node's addListener. */
static bool scr_http_add_blocked(ScrNetServer *s, const char *event) {
  scr_net_server_notify_new_listener(s, event);
  return scr_exc_pending();
}

/* Late 'request' listener installs (server.on/once("request", ...)): the
 * http2 allowHTTP1 server's handler route, and http.Server's 'request'
 * event. On a server with no HTTP parser the closure releases
 * unregistered — 'request' never fires there, like Node. */
void scr_http_server_on_request(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn,
                                 bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) {
    /* an h2 server's ctx: the compat seam — scr_http2.c's hook owns the
     * registration (Http2ServerRequest/Response over h2 streams) */
    if (scr_http_h2_request_hook != NULL && !scr_net_server_settled(s)) {
      if (scr_http_add_blocked(s, "request")) {
        scr_closure_release(cb);
        return;
      }
      scr_http_h2_request_hook(ctx, cb, (void *)fn, once);
      return;
    }
    ctx = NULL;
  }
  if (ctx == NULL || scr_net_server_settled(s) || scr_http_add_blocked(s, "request")) {
    /* no parser, or the server already settled ('request' can never fire
     * again — an install would only re-arm the cycle the settle broke) */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->request_ls, cb, (void *)fn, once);
}

/* server.on('checkContinue' | 'checkExpectation', (req, res) => ...). */
void scr_http_server_on_check(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                              bool expectation) {
  const char *event = expectation ? "checkExpectation" : "checkContinue";
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) {
    /* an h2 server's ctx: the compat seam — scr_http2.c's hook owns the
     * registration (the h2 dispatch, and the HTTP/1 parser behind an
     * allowHTTP1 server) */
    if (scr_http_h2_check_hook != NULL && !scr_net_server_settled(s)) {
      if (scr_http_add_blocked(s, event)) {
        scr_closure_release(cb);
        return;
      }
      scr_http_h2_check_hook(ctx, cb, (void *)fn, once, expectation);
      return;
    }
    ctx = NULL;
  }
  if (ctx == NULL || scr_net_server_settled(s) || scr_http_add_blocked(s, event)) {
    /* no parser, or the server already settled ('checkContinue' can never
     * fire again — an install would only re-arm the cycle the settle broke) */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(expectation ? &ctx->check_expectation_ls : &ctx->check_continue_ls, cb, (void *)fn,
                 once);
}

#ifdef SCR_HTTP_SERVER_META
/* The HTTP request-side event lists off/removeListener and listeners
 * address; `kind` is SCR_HTTP_OFF_*. */
static ScrNetLs *scr_http_event_list(ScrHttpSrvCtx *ctx, double kind) {
  switch ((int)kind) {
  case SCR_HTTP_OFF_REQUEST: return &ctx->request_ls;
  case SCR_HTTP_OFF_CHECK_CONTINUE: return &ctx->check_continue_ls;
  case SCR_HTTP_OFF_CHECK_EXPECTATION: return &ctx->check_expectation_ls;
  case SCR_HTTP_OFF_UPGRADE: return &ctx->upgrade_ls;
  case SCR_HTTP_OFF_CONNECT: return &ctx->connect_ls;
  case SCR_HTTP_OFF_CLIENT_ERROR: return &ctx->client_error_ls;
  case SCR_HTTP_OFF_DROP_REQUEST: return &ctx->drop_request_ls;
  default: return NULL;
  }
}

void scr_http_server_off(ScrNetServer *s, ScrClosure *cb /*borrowed*/, double kind) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1 || scr_net_server_settled(s)) return;
  ScrNetLs *l = scr_http_event_list(ctx, kind);
  if (l != NULL) scr_net_ls_remove_last(l, cb);
}

ScrArr *scr_http_server_listeners(ScrNetServer *s, double kind) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  ScrNetLs *l = NULL;
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1 && !scr_net_server_settled(s)) {
    l = scr_http_event_list(ctx, kind);
  }
  return scr_net_ls_closure_array(l);
}
#endif

/* ── the h2 compat pair (built by scr_http2.c per server stream) ───────
 *
 * The request materializes from the decoded header list (:method/:path
 * feed the line; EVERY pair — pseudo-headers included — lands in
 * req.headers, Node's compat shape); the response routes its write paths
 * through the h2 ops vtable. Body DATA frames and END_STREAM feed the
 * req exactly like the parser's body states; 'close' rides this unit's
 * deferred-emit queue so ordering matches the http/1 story (res before
 * req). */

ScrHttpReq *scr_http_h2_req_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed, nullable*/) {
  scr_http_install();
  ScrHttpReq *req = scr_cyc_alloc(sizeof *req, &scr_http_req_cyc_type);
  if (!req) scr_http_oom();
  req->rc = 1;
  req->als = scr_als_capture();
  req->status = -1; /* server requests: statusCode is Node's undefined */
  req->http2 = true;
  req->sock = sock ? scr_net_sock_retain(sock) : NULL;
  req->h2_stream = stream != NULL ? scr_http_h2_ops->retain(stream) : NULL;
  req->method = scr_str_new("GET", 3); /* :method replaces it */
  req->url = scr_str_new("/", 1);      /* :path replaces it */
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  return req;
}

void *scr_http_req_h2_stream(ScrHttpReq *r) {
  return r->h2_stream != NULL ? scr_http_h2_ops->retain(r->h2_stream) : NULL;
}

void *scr_http_req_h2_stream_or_throw(ScrHttpReq *r, ScrStr *member /*borrowed*/) {
  if (r->h2_stream != NULL) return scr_http_h2_ops->retain(r->h2_stream);
  scr_http2_stream_undef_call(member);
  return NULL;
}

void *scr_http_res_h2_stream(ScrHttpRes *r) {
  return r->h2_stream != NULL ? scr_http_h2_ops->retain(r->h2_stream) : NULL;
}

void *scr_http_res_h2_stream_or_throw(ScrHttpRes *r, ScrStr *member) {
  if (r->h2_stream != NULL) return scr_http_h2_ops->retain(r->h2_stream);
  scr_http2_stream_undef_call(member);
  return NULL;
}

void scr_http_h2_req_line(ScrHttpReq *r, ScrStr *method /*borrowed, nullable*/,
                           ScrStr *url /*borrowed, nullable*/) {
  if (method != NULL) {
    scr_str_release(r->method);
    r->method = scr_str_retain(method);
  }
  if (url != NULL) {
    scr_str_release(r->url);
    r->url = scr_str_retain(url);
  }
}

void scr_http_h2_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/) {
  scr_http_req_add_header(r, name->data, name->len, value->data, value->len);
}

void scr_http_h2_req_data(ScrHttpReq *r, const char *data, size_t n) {
  scr_http_req_deliver(r, data, n);
}

void scr_http_h2_req_end(ScrHttpReq *r) { scr_http_req_finish(r, true); }

/* httpVersion as "x.y": the parsed line's digits, or the h2 compat
 * request's "2.0". */
static void scr_http_req_version_digits(const ScrHttpReq *r, char text[3]) {
  text[0] = r->version[0] ? r->version[0] : r->http2 ? '2' : '1';
  text[1] = '.';
  text[2] = r->version[0] ? r->version[1] : r->http2 || r->http10 ? '0' : '1';
}

/* Typed member reads shared by both parser lanes: the version triple and
 * the compat pair's aborted/complete flags. */
ScrStr *scr_http_req_http_version(ScrHttpReq *r) {
  char text[3];
  scr_http_req_version_digits(r, text);
  return scr_str_new(text, 3);
}
double scr_http_req_http_version_major(ScrHttpReq *r) {
  char text[3];
  scr_http_req_version_digits(r, text);
  return text[0] - '0';
}
double scr_http_req_http_version_minor(ScrHttpReq *r) {
  char text[3];
  scr_http_req_version_digits(r, text);
  return text[2] - '0';
}
bool scr_http_req_aborted_flag(ScrHttpReq *r) { return r->aborted; }

/* An HTTP/1 message is complete once all of it arrived, aborted or not, as
 * Node's IncomingMessage.complete is. */
bool scr_http_req_complete(ScrHttpReq *r) {
  if (r->h2_stream != NULL) return r->h2_over || ((r->ended || r->received) && !r->aborted);
  return r->received;
}

/* The stream died with the response side open: 'aborted' fires NOW (the
 * teardown macrotask, Node's position), then the close rides the sweep.
 * `aborted` may already be set: destroy() marks an incomplete message
 * aborted so its signal and flag are right from that moment, and this is
 * the event that reports the abort the destroy started. The listener list
 * drops after the first fire, so a repeat call emits nothing. */
/* A body bridge whose message was reset: the compat request's iterator ends
 * the way Node's does for a stream reset (the readable completes). */
void scr_http_h2_req_body_end(ScrHttpReq *r) { scr_http_body_iter_end(r); }

/* A body bridge whose session went away under it: Node's stream iterator
 * rejects with ERR_STREAM_PREMATURE_CLOSE ("Premature close"), which also
 * releases the request the bridge holds. */
void scr_http_h2_req_body_premature_close(ScrHttpReq *r) {
  scr_http_body_iter_premature_close(r);
}

/* 'aborted' on a message whose body did not complete: the flag, then its
 * listeners, then the message's signal (Node's _destroy order). The caller
 * decides what happens to a body iterator. */
static void scr_http_req_fire_aborted(ScrHttpReq *r) {
  if (r->close_emitted) return;
  r->aborted = true;
  scr_net_fire0_this(&r->aborted_ls, r, SCR_DYNH_HTTP_REQ);
  scr_net_ls_drop(&r->aborted_ls);
  scr_http_req_abort_signal(r);
}

void scr_http_h2_req_aborted(ScrHttpReq *r) {
  if (r->close_emitted) return;
  /* A message the PROGRAM destroyed rejects its iterator with the stream's
   * premature close (Node's eos on a destroyed stream); a peer reset or
   * session loss completes the readable, as Node's stream reset does. */
  if (r->local_destroy) {
    /* A request the program destroyed reports 'close', never 'aborted'
     * (that event belongs to a stream or connection that died under the
     * message); the body iterator still fails, as Node's does. */
    scr_http_body_iter_fail(r);
    return;
  }
  r->h2_over = true;
  scr_http_h2_req_body_end(r);
  scr_http_req_fire_aborted(r);
}

void scr_http_h2_req_close(ScrHttpReq *r) {
  /* The close a program's own destroy caused is not the message arriving;
   * a close the stream reports on its own is. */
  if (!r->local_destroy) r->h2_over = true;
  scr_http_queue_req_close(r);
}

void scr_http_h2_req_trailers(ScrHttpReq *r, ScrArr *pairs /*borrowed*/) {
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = scr_arr_get_ref(pairs, (double)(i + 1));
    scr_http_req_add_trailer(r, name->data, name->len, value->data, value->len);
    scr_str_release(name);
    scr_str_release(value);
  }
  /* the trailers arrived: the compat request's 'end' carries them */
  r->received = true;
}

ScrHttpRes *scr_http_h2_res_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed*/) {
  scr_http_install();
  ScrHttpRes *res = scr_cyc_alloc(sizeof *res, &scr_http_res_cyc_type);
  if (!res) scr_http_oom();
  res->rc = 1;
  res->als = scr_als_capture();
  res->hwm = scr_stream_get_default_hwm(false);
  res->sock = sock ? scr_net_sock_retain(sock) : NULL;
  res->socket_assigned = true; /* the compat response reads the session's socket */
  res->h2_stream = scr_http_h2_ops->retain(stream);
  res->keep_alive = true; /* inert on h2 — no Connection header exists */
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  return res;
}

void scr_http_h2_res_close(ScrHttpRes *r) { scr_http_queue_res_close(r); }

bool scr_http_h2_res_write_information(ScrHttpRes *r, double status,
                                        ScrArr *pairs /*borrowed*/) {
  if (!scr_http_h2_status_valid(status)) return false;
  /* Node's compat response answers false once the response started (or the
   * pair has no h2 stream to write to). */
  if (r->head_sent || r->destroyed || r->close_emitted || r->h2_stream == NULL) return false;
  if (isnan(status)) {
    static const char msg[] = "Invalid informational status code: 0";
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, sizeof msg - 1, "ERR_HTTP2_INVALID_INFO_STATUS");
    return false;
  }
  if ((int)status == 101) {
    static const char msg[] =
        "HTTP status code 101 (Switching Protocols) is forbidden in HTTP/2";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP2_STATUS_101");
    return false;
  }
  if (!scr_http_h2_ops->pairs_valid(pairs)) return false;
  size_t n = pairs != NULL ? (size_t)scr_arr_len(pairs) : 0;
  size_t nh = n / 2;
  ScrStr **names = nh > 0 ? calloc(nh, sizeof *names) : NULL;
  ScrStr **values = nh > 0 ? calloc(nh, sizeof *values) : NULL;
  if (nh > 0 && (!names || !values)) scr_http_oom();
  for (size_t i = 0; i < nh; i++) {
    names[i] = scr_arr_get_ref(pairs, (double)(i * 2));
    values[i] = scr_arr_get_ref(pairs, (double)(i * 2 + 1));
  }
  bool sent = scr_http_h2_ops->write_info(r->h2_stream, status, (ScrStr *const *)names,
                                          (ScrStr *const *)values, nh);
  for (size_t i = 0; i < nh; i++) {
    scr_str_release(names[i]);
    scr_str_release(values[i]);
  }
  free(names);
  free(values);
  return sent;
}

ScrArr *scr_http_h2_res_trailer_pairs(ScrHttpRes *r) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, r->trailers.len * 2);
  for (size_t i = 0; i < r->trailers.len; i++) {
    scr_arr_push_ref(pairs, scr_str_retain(r->trailers.names[i]));
    scr_arr_push_ref(pairs, scr_str_retain(r->trailers.values[i]));
  }
  return pairs;
}

bool scr_http_h2_res_finished(ScrHttpRes *r) { return r->finished; }

/* server.on("connect", (req, socket, head) => ...) — HTTP CONNECT, and
 * server.on("upgrade", ...) below: the registration twins of on_request.
 * On a server with no HTTP parser neither list ever fires — honest dead
 * weight, Node's shape. */
void scr_http_server_on_connect(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                 ScrHttpUpgradeFn h1_fn, ScrHttpConnectH2Fn h2_fn,
                                 bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) {
    if (scr_http_h2_connect_hook != NULL && !scr_net_server_settled(s)) {
      if (scr_http_add_blocked(s, "connect")) {
        scr_closure_release(cb);
        return;
      }
      scr_http_h2_connect_hook(ctx, cb, (void *)h1_fn, (void *)h2_fn, once);
      return;
    }
    ctx = NULL;
  }
  if (ctx == NULL || scr_http_add_blocked(s, "connect")) {
    /* no HTTP parser on this server: the event can never fire (Node's
     * net server never emits 'connect' either) — honest dead weight */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->connect_ls, cb, (void *)h1_fn, once);
}

void scr_http_server_on_client_error(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                     ScrHttpClientErrorFn fn, bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1 || scr_http_add_blocked(s, "clientError")) {
    /* no HTTP/1 parser on this server: the event never fires */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->client_error_ls, cb, (void *)fn, once);
}

/* server.on("dropRequest", (req, socket) => ...): a request past
 * maxRequestsPerSocket. Only an HTTP/1 server ever emits it. */
void scr_http_server_on_drop_request(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                     ScrHttpUpgradeFn fn, bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1 || scr_http_add_blocked(s, "dropRequest")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->drop_request_ls, cb, (void *)fn, once);
}

/* The clientError adapters: (err, socket) and its prefixes. Both arrive
 * +1; unused ones release here. */
void scr_http_client_error_thunk2(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  ((void (*)(ScrClosure *, ScrError *, ScrNetSocket *))cb->fn)(cb, err, sock);
}
void scr_http_client_error_thunk1(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *, ScrError *))cb->fn)(cb, err);
}
void scr_http_client_error_thunk0(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  scr_error_release(err);
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_http_server_on_upgrade(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn,
                                  bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) {
    if (scr_http_h2_upgrade_hook != NULL && !scr_net_server_settled(s)) {
      if (scr_http_add_blocked(s, "upgrade")) {
        scr_closure_release(cb);
        return;
      }
      scr_http_h2_upgrade_hook(ctx, cb, (void *)fn, once);
      return;
    }
    ctx = NULL;
  }
  if (ctx == NULL || scr_http_add_blocked(s, "upgrade")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->upgrade_ls, cb, (void *)fn, once);
}

/* The upgrade adapters: (req, socket, head), and every shorter prefix.
 * All three arrive +1; unused ones release here. */
void scr_http_upgrade_thunk3(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrNetSocket *, ScrBytes *))cb->fn)(cb, req, sock, head);
}

void scr_http_upgrade_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrNetSocket *))cb->fn)(cb, req, sock);
}

void scr_http_upgrade_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, req);
}

void scr_http_upgrade_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  scr_http_req_release(req);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* The handler adapters: (req, res), (req), and (). Both handles arrive
 * +1; unused ones release here. */
void scr_http_handler_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrHttpRes *))cb->fn)(cb, req, res);
}

void scr_http_handler_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  scr_http_res_release(res);
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, req);
}

void scr_http_handler_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  scr_http_req_release(req);
  scr_http_res_release(res);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* ── the CLIENT (http.request / http.get) ────────────────────────────────
 *
 * One handle per request, one dialed connection per handle (no agent
 * pooling — SEMANTICS.md; the wire is Node's regardless, Connection:
 * keep-alive included, and the socket closes when the response
 * completes). Ownership: the handle holds the socket (+1) and, once
 * parsed, the response req (+1); the socket's parser ctx holds the
 * handle (+1) until the connection dies — the registry-shaped cycle
 * breaks at teardown exactly like the server's conn→req edge. A live
 * client is registered (+1, atexit-cleaned) so abandoned handles behave
 * like abandoned sockets. */

struct ScrHttpClientReq {
  size_t rc;
  /* The http.request() call's AsyncLocalStorage context (+1): the
   * request's deferred emits ('socket', 'finish', 'close') run in it. */
  ScrAlsCtx *als;
  ScrNetSocket *sock; /* +1 */
  ScrHttpConn *conn;  /* borrowed backref (the socket's ctx); NULL after free */
  /* The writable highWaterMark this request's buffering is judged by:
   * stream.getDefaultHighWaterMark(false) when the request was created. */
  double hwm;
  ScrStr *host, *path, *method;
  ScrStr *proxy_forward; /* proxied: the absolute URI for the request line (+1) */
  ScrStr *proxy_auth;    /* proxied: the proxy-authorization value (+1) or NULL */
  bool proxied;          /* this request goes through the module's proxy */
  bool tunnel_pending;   /* https: the proxy's CONNECT reply is not in yet */
  bool chunk_end_owed;   /* the message ended while the tunnel was pending:
                          * its terminating chunk and trailers still follow */
  int port;
  int default_port; /* the Host header omits it (80 http, 443 https) */
  ScrStr **hnames; /* user headers, verbatim case */
  ScrStr **hvalues; /* the first line's text: framing checks read it */
  ScrDyn **hraw;    /* the value as set (+1): getHeader/getHeaders answer it */
  size_t nheaders;
  bool removed_host;
  bool removed_connection;
  bool one_shot;     /* agent: false — Node's throwaway agent, which never keeps alive */
  ScrHttpTrailers trailers;
  bool frames_any_method; /* fetch(): a body is framed whatever the method */
  bool head_sent;
  bool chunked;      /* streaming framing committed */
  int corked;
  char *cork_buf;
  size_t cork_len, cork_cap;
  /* The writes made before the request's 'socket' event (Node's outputData):
   * their lengths stay in the message's buffer answer until the socket is
   * assigned, and each keeps its own chunk on the wire because the message
   * does not autocork yet. cork_buf holds their bytes in order and
   * pre_sizes holds one length per write, so the flush can frame each one
   * separately (`req.write("a"); req.write("b")` before the socket is two
   * chunks on the wire in Node, not one). */
  size_t *pre_sizes;
  size_t pre_count, pre_cap;
  /* Running totals over pre_sizes: a proxy that pipes an upload into the
   * request before the socket connects writes many times, and
   * writableLength runs on every write, so the sums are kept as writes
   * arrive rather than recomputed. */
  size_t pre_bytes;  /* sum of pre_sizes */
  size_t pre_framed; /* sum of each entry's chunk header and terminator */
  /* the head a corked write committed, sent first at the flush */
  char *held_head;
  size_t held_head_len, held_head_cap;
  bool hold_head;
  bool ended;
  bool destroyed;
  bool aborted;
  bool abort_emitted;
  bool sock_ready;
  bool socket_emitted;
  bool socket_emit_owed; /* queued for an agent slot: the socket is assigned
                          * (and announced) when the queue starts it */
  bool dc_start_published;
  bool pre_flushing; /* a flush of the pre-socket writes is in progress */
  bool finish_queued;
  bool writable_finished;
  bool response_started; /* head parsed, res exists */
  bool response_done;
  bool had_error;
  bool wcb_queued; /* a write-flush callback emit is in the queue */
  bool wcb_handed; /* the callbacks wait on the socket's write completion */
  bool finish_wait; /* 'finish' waits on the socket's write completion */
  /* the socket-owned waiters' owner boxes: cleared when the request settles
   * so a later flush finds nothing to fire or retain (the response's
   * pattern — a closure holding the request is a cycle the collector
   * cannot see) */
  ScrBox *finish_box;
  ScrBox *wcb_box;
  ScrBox *drain_box;
  bool close_queued;
  bool close_emitted; /* settled: listeners dropped, off the registry */
  ScrHttpReq *res; /* +1 once the head parses */
  ScrNetLs resp_ls, err_ls, timeout_ls, close_ls, upgrade_ls, socket_ls, finish_ls, abort_ls;
  /* end(cb) callbacks: Node's flushEndCallbacks runs them before the
   * 'finish' listeners */
  ScrNetLs endcb_ls;
  /* write(chunk, cb): the callbacks of the chunks this message has written,
   * fired when its bytes reach the socket — at the cork flush, not when the
   * socket buffer happens to drain (which can be earlier). */
  ScrNetLs wcb_ls;
  ScrNetLs wcb_pre_ls;    /* write callbacks whose bytes still wait in the message */
  ScrNetLs destroy_cb_ls; /* writes after destroy: answered at settle */
  /* req.on('drain'): Node's OutgoingMessage 'drain' over the request's
   * write buffer (corked bytes plus the socket's), as the response's. */
  ScrNetLs drain_ls;
  bool need_drain;
  bool drain_wait;
  bool drain_emit_queued; /* 'drain' queued for the emit sweep (Node emits it async) */
  ScrNetLs continue_ls; /* 'continue': a 100 Continue response arrived */
  ScrNetLs info_ls;     /* 'information': any 1xx response but 101 (ScrHttpRespFn fires) */
  ScrNetLs connect_ls;  /* 'connect': the response to a CONNECT request (ScrHttpUpgradeFn fires) */
  /* the owning Agent (+1; the agent's entry holds this client +1 too —
   * the cycle breaks at settle, or at the atexit agent sweep) */
  struct ScrHttpAgent *agent;
  ScrError *destroy_error; /* destroy(err) or the signal's AbortError (+1):
                            * fired in place of the teardown's own error */
  ScrDyn *abort_dispose;      /* options.signal: removes the abort listener (+1) */
  double timeout_ms;          /* the timeout option (0 = none), reapplied on a pooled socket */
  size_t max_header_size;     /* the maxHeaderSize option (0 = the default), applied to
                               * whichever parser serves the request */
  ScrDyn *max_headers_count;  /* request.maxHeadersCount as assigned (+1, NULL =
                               * unset): the response parser's header-line budget,
                               * captured when the socket is assigned */
  bool reused;                /* req.reusedSocket: the socket came from an agent's free list */
  bool sock_pooled;
  bool handed_over; /* a CONNECT or upgrade response took the socket */           /* the socket went back to the agent after the response */
  ScrStr *pool_key;           /* https: TLS options a pooled socket must match (+1), or NULL */
  ScrClosure *abort_listener; /* its closure (borrowed); caps[0] points back here */
  struct ScrHttpAgentEnt *agent_ent; /* its entry in the agent's list while listed */
  bool in_registry;
  bool internal_transport;
  struct ScrHttpClientReq *prev, *next;
};

/* registry: +1 each, in registration order; prev/next and the last
 * pointer make registering and unregistering constant-time */
static SCR_TL ScrHttpClientReq *scr_http_clients = NULL;
static SCR_TL ScrHttpClientReq *scr_http_clients_last = NULL;

enum {
  SCR_HTTP_CLI_DC_CREATED,
  SCR_HTTP_CLI_DC_START,
  SCR_HTTP_CLI_DC_ERROR,
  SCR_HTTP_CLI_DC_RESPONSE_FINISH,
  SCR_HTTP_CLI_DC_CHANNELS,
};

static const char *const scr_http_cli_dc_names[SCR_HTTP_CLI_DC_CHANNELS] = {
  "http.client.request.created",
  "http.client.request.start",
  "http.client.request.error",
  "http.client.response.finish",
};

static SCR_TL ScrDcHandleCache scr_http_cli_dc_cache[SCR_HTTP_CLI_DC_CHANNELS];

static double scr_http_cli_dc_handle(int index) {
  return scr_dc_channel_handle(&scr_http_cli_dc_cache[index], scr_http_cli_dc_names[index]);
}

static bool scr_http_cli_dc_active(int index) {
  return scr_dc_channel_active(&scr_http_cli_dc_cache[index], scr_http_cli_dc_names[index]);
}

static void scr_http_cli_dc_publish(int index, ScrDyn *message) {
  scr_dc_channel_publish(&scr_http_cli_dc_cache[index], scr_http_cli_dc_names[index], message);
}

/* { request }: the ClientRequest the program holds, as its own listeners
 * receive it. */
static void scr_http_cli_dc_request(int index, ScrHttpClientReq *c) {
  if (c->internal_transport || !scr_http_cli_dc_active(index)) return;
  if (!scr_dyn_handle_installed(SCR_DYNH_HTTP_CLIENT)) return;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "request", 7, scr_dyn_new_handle(c, SCR_DYNH_HTTP_CLIENT));
  scr_http_cli_dc_publish(index, message);
}

/* The end of the ClientRequest constructor. */
static void scr_http_cli_dc_created(ScrHttpClientReq *c) {
  scr_http_cli_dc_request(SCR_HTTP_CLI_DC_CREATED, c);
}

/* _finish: end() has run and the message holds nothing more for the socket. */
static void scr_http_cli_dc_maybe_start(ScrHttpClientReq *c) {
  if (c->dc_start_published || !c->ended || !c->socket_emitted || c->sock == NULL) return;
  if (c->cork_len != 0 || c->held_head != NULL || c->tunnel_pending) return;
  c->dc_start_published = true;
  scr_http_cli_dc_request(SCR_HTTP_CLI_DC_START, c);
}

/* { request, error }: the error the request's own 'error' listeners get,
 * built by the caller when the message has no system-error shape. */
static void scr_http_cli_dc_error(ScrHttpClientReq *c, ScrError *err) {
  if (c->internal_transport || !scr_http_cli_dc_active(SCR_HTTP_CLI_DC_ERROR)) return;
  if (!scr_dyn_handle_installed(SCR_DYNH_HTTP_CLIENT)) return;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "request", 7, scr_dyn_new_handle(c, SCR_DYNH_HTTP_CLIENT));
  scr_dyn_obj_set(message, "error", 5, scr_dyn_from_error(err));
  scr_http_cli_dc_publish(SCR_HTTP_CLI_DC_ERROR, message);
}

/* { request, response } in parserOnIncomingClient. */
static void scr_http_cli_dc_response_finish(ScrHttpClientReq *c, ScrHttpReq *res) {
  if (c->internal_transport || !scr_http_cli_dc_active(SCR_HTTP_CLI_DC_RESPONSE_FINISH)) return;
  if (!scr_dyn_handle_installed(SCR_DYNH_HTTP_CLIENT) ||
      !scr_dyn_handle_installed(SCR_DYNH_HTTP_REQ))
    return;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "request", 7, scr_dyn_new_handle(c, SCR_DYNH_HTTP_CLIENT));
  scr_dyn_obj_set(message, "response", 8, scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ));
  scr_http_cli_dc_publish(SCR_HTTP_CLI_DC_RESPONSE_FINISH, message);
}

ScrHttpClientReq *scr_http_client_retain(ScrHttpClientReq *c) {
  if (c->rc != SIZE_MAX) c->rc++;
  return c;
}

void scr_http_client_release(ScrHttpClientReq *c) {
  if (!c || c->rc == SIZE_MAX) return;
  if (--c->rc == 0) {
    scr_als_ctx_release(c->als);
    scr_dyn_release(c->max_headers_count);
    scr_net_ls_drop(&c->resp_ls);
    scr_net_ls_drop(&c->err_ls);
    scr_net_ls_drop(&c->timeout_ls);
    scr_net_ls_drop(&c->close_ls);
    scr_net_ls_drop(&c->upgrade_ls);
    scr_net_ls_drop(&c->socket_ls);
    scr_net_ls_drop(&c->finish_ls);
    scr_net_ls_drop(&c->wcb_ls);
    scr_net_ls_drop(&c->wcb_pre_ls);
    scr_net_ls_drop(&c->destroy_cb_ls);
    scr_net_ls_drop(&c->abort_ls);
    scr_net_ls_drop(&c->continue_ls);
    scr_net_ls_drop(&c->info_ls);
    scr_net_ls_drop(&c->connect_ls);
    scr_net_ls_drop(&c->drain_ls);
    scr_str_release(c->host);
    scr_str_release(c->path);
    scr_str_release(c->proxy_forward);
    scr_str_release(c->proxy_auth);
    scr_str_release(c->method);
    for (size_t i = 0; i < c->nheaders; i++) {
      scr_str_release(c->hnames[i]);
      scr_str_release(c->hvalues[i]);
      if (c->hraw[i] != NULL) scr_dyn_release(c->hraw[i]);
    }
    free(c->hnames);
    free(c->hvalues);
    free(c->hraw);
    scr_http_trailers_clear(&c->trailers);
    free(c->cork_buf);
    free(c->pre_sizes);
    free(c->held_head);
    if (c->res) scr_http_req_release(c->res);
    if (c->sock) scr_net_sock_release(c->sock);
    if (c->destroy_error) scr_error_release(c->destroy_error);
    scr_str_release(c->pool_key);
    if (c->abort_listener) scr_box_set_ref(c->abort_listener->caps[0], NULL);
    scr_dyn_release(c->abort_dispose);
#ifdef SCR_RC_AUDIT
    scr_http_live--;
#endif
    free(c);
  }
}

static void scr_http_client_release_internal(struct ScrHttpClientReq *c) {
  scr_http_client_release(c);
}

static ScrAlsCtx *scr_http_client_ctx(struct ScrHttpClientReq *c) { return c->als; }

/* NULL-tolerant: a waiter's owner box is cleared when the request settles,
 * and the box's adapters still see NULL when the socket flush fires. */
void *scr_http_client_retain_v(void *p) {
  return p != NULL ? scr_http_client_retain((ScrHttpClientReq *)p) : NULL;
}
void scr_http_client_release_v(void *p) {
  if (p != NULL) scr_http_client_release((ScrHttpClientReq *)p);
}

static void scr_http_client_register(ScrHttpClientReq *c) {
  if (c->in_registry) return;
  c->in_registry = true;
  c->next = NULL;
  c->prev = scr_http_clients_last;
  if (scr_http_clients_last) scr_http_clients_last->next = c;
  else scr_http_clients = c;
  scr_http_clients_last = scr_http_client_retain(c);
}

#ifdef SCR_RC_AUDIT
/* The registry's links: `c` is reachable from the head, its neighbors
 * point back at it, and the last pointer ends the list. */
static void scr_http_client_registry_audit(const ScrHttpClientReq *c) {
  const ScrHttpClientReq *it = scr_http_clients;
  while (it != NULL && it != c) it = it->next;
  if (it == NULL || (c->prev ? c->prev->next != c : scr_http_clients != c) ||
      (c->next ? c->next->prev != c : scr_http_clients_last != c)) {
    fprintf(stderr, "scr_http: the client registry's links disagree\n");
    abort();
  }
}
#endif

static void scr_http_client_unregister(ScrHttpClientReq *c) {
  if (!c->in_registry) return;
#ifdef SCR_RC_AUDIT
  scr_http_client_registry_audit(c);
#endif
  if (c->prev) c->prev->next = c->next;
  else scr_http_clients = c->next;
  if (c->next) c->next->prev = c->prev;
  else scr_http_clients_last = c->prev;
  c->prev = c->next = NULL;
  c->in_registry = false;
  scr_http_client_release(c);
}

/* Agent bookkeeping (implementation below, with the Agent unit): the
 * settling client leaves its agent's lists and frees a slot. */
static void scr_http_agent_client_done(struct ScrHttpAgent *ag, struct ScrHttpClientReq *c);
static void scr_http_agent_free_remove(struct ScrHttpAgent *a, struct ScrHttpConn *conn, bool wake);
static void scr_http_agent_pump(struct ScrHttpAgent *ag, const ScrStr *name);
static bool scr_http_client_pool(struct ScrHttpConn *conn, struct ScrHttpClientReq *c, double hint);
static double scr_http_response_keep_alive(ScrHttpReq *res, const struct ScrHttpClientReq *c);
static struct ScrHttpAgent *scr_http_agent_release_p(struct ScrHttpAgent *ag);
static void scr_http_client_agent_detach(struct ScrHttpClientReq *c);

/* The queue's CLIENT_CLOSE emit: 'close' fires, the handle settles
 * (listeners drop — the cycle story) and leaves the registry. */
/* Detaches the options.signal listener: the closure stops reaching this
 * request and the signal drops the listener. */
static void scr_http_client_signal_detach(ScrHttpClientReq *c) {
  if (c->abort_listener) {
    scr_box_set_ref(c->abort_listener->caps[0], NULL);
    c->abort_listener = NULL;
  }
  if (c->abort_dispose) {
    ScrDyn *dispose = c->abort_dispose;
    c->abort_dispose = NULL;
    ScrDyn *r = scr_dyn_call(dispose, NULL, 0, "dispose");
    if (r) scr_dyn_release(r);
    scr_dyn_release(dispose);
  }
}

/* Clears one socket-owned waiter's box: the closure finds NULL and releases
 * nothing. */
static void scr_http_client_drop_box(ScrBox **slot) {
  if (*slot == NULL) return;
  ScrBox *box = *slot;
  *slot = NULL;
  scr_box_set_ref(box, NULL);
  scr_box_release(box);
}

static void scr_http_client_settle(struct ScrHttpClientReq *c) {
  if (c->close_emitted) return;
  c->close_emitted = true;
  c->destroyed = true;
  scr_http_client_signal_detach(c);
  /* a socket that does not go back to the pool leaves totalSocketCount
   * before the request's 'close', as Node's agent removes it at the
   * socket's 'close' (c->sock keeps c->conn alive) — and before the agent
   * pumps its queue, so a request waiting on maxTotalSockets sees the freed
   * slot */
  if (c->sock != NULL && !c->sock_pooled) scr_http_conn_uncount(c->conn);
  scr_http_client_agent_detach(c); /* usually already detached at socket close */
  scr_net_fire0(&c->close_ls);
  scr_net_ls_drop(&c->resp_ls);
  scr_net_ls_drop(&c->err_ls);
  scr_net_ls_drop(&c->timeout_ls);
  scr_net_ls_drop(&c->close_ls);
  scr_net_ls_drop(&c->socket_ls);
  scr_net_ls_drop(&c->finish_ls);
  scr_net_ls_drop(&c->endcb_ls);
  /* Writes whose bytes were handed to the socket and never completed answer
   * their callbacks now with ERR_STREAM_DESTROYED, after 'close' (Node's
   * afterWrite on a destroyed stream). Callbacks still waiting in the
   * message's own buffer are dropped silently, as Node drops a write that
   * never left the message.
   *
   * A response that completed while its request's bytes were still in a
   * live socket is not a destroyed stream: Node's afterWrite completes those
   * write callbacks without an error once the socket drains them (the socket
   * may be pooled and keep sending them to the server that still reads). */
  const bool write_drains =
      c->response_done && !c->had_error && !c->aborted && c->sock != NULL &&
      !scr_net_sock_destroyed(c->sock);
  if ((c->socket_emitted && scr_net_ls_has_live(&c->wcb_ls)) ||
      scr_net_ls_has_live(&c->destroy_cb_ls)) {
    if (write_drains && !scr_net_ls_has_live(&c->destroy_cb_ls)) {
      ScrNetLs due = c->wcb_ls;
      c->wcb_ls = (ScrNetLs){0};
      scr_net_fire0_this(&due, c, SCR_DYNH_HTTP_CLIENT);
      scr_net_ls_drop(&due);
    } else {
      static const char destroyed_text[] = "Cannot call write after a stream was destroyed";
      ScrStr *text = scr_str_new(destroyed_text, sizeof destroyed_text - 1);
      ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
      scr_error_set_code(err, "ERR_STREAM_DESTROYED");
      ScrError *saved = scr_event_error_payload;
      scr_event_error_payload = err;
      ScrNetLs due = c->wcb_ls;
      ScrNetLs posted = c->destroy_cb_ls;
      c->wcb_ls = (ScrNetLs){0};
      c->destroy_cb_ls = (ScrNetLs){0};
      ScrNetL *snap;
      size_t due_n = scr_net_ls_snapshot(&due, &snap);
      scr_dyn_this_push(c, SCR_DYNH_HTTP_CLIENT);
      for (size_t i = 0; i < due_n; i++) {
        if (!scr_exc_pending()) scr_dyn_listener_fire_err(snap[i].cb, text);
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      free(due.ls);
      scr_dyn_this_push(c, SCR_DYNH_HTTP_CLIENT);
      size_t post_n = scr_net_ls_snapshot(&posted, &snap);
      for (size_t i = 0; i < post_n; i++) {
        if (!scr_exc_pending()) scr_dyn_listener_fire_err(snap[i].cb, text);
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      free(posted.ls);
      scr_event_error_payload = saved;
      scr_error_release(err);
      scr_str_release(text);
    }
  }
  scr_net_ls_drop(&c->wcb_ls);
  scr_net_ls_drop(&c->wcb_pre_ls);
  scr_net_ls_drop(&c->destroy_cb_ls);
  c->wcb_handed = false; /* the socket's callbacks find empty lists */
  c->finish_wait = false;
  /* request-owned waiters stop here: a socket flush after this point finds
   * NULL and neither fires nor retains the request */
  scr_http_client_drop_box(&c->finish_box);
  scr_http_client_drop_box(&c->wcb_box);
  scr_http_client_drop_box(&c->drain_box);
  scr_net_ls_drop(&c->continue_ls);
  scr_net_ls_drop(&c->info_ls);
  scr_net_ls_drop(&c->drain_ls);
  /* 'upgrade' and 'connect' fire only before the exchange settles, so their
   * listeners cannot fire after this point, and a listener that reads its
   * request holds the handle through the list. The lists must go too. */
  scr_net_ls_drop(&c->upgrade_ls);
  scr_net_ls_drop(&c->connect_ls);
  scr_http_client_unregister(c);
  /* The settled request no longer needs to hold the response object: the
   * user's own handle and any queued response emit keep it alive. Releasing
   * it here breaks the Set -> request -> response -> snapshot -> store ->
   * Set cycle the collector cannot see. */
  if (c->res != NULL) {
    scr_http_req_release(c->res);
    c->res = NULL;
  }
  /* A settled request never dispatches another listener: the snapshot
   * captured at construction is dropped with the listeners (the same cycle
   * as the socket's settle — a Set holding the request, stored in a store
   * reached through the request's own snapshot). */
  scr_als_ctx_release(c->als);
  c->als = NULL;
}

static void scr_http_client_queue_close(ScrHttpClientReq *c) {
  if (c->close_queued || c->close_emitted) return;
  c->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_CLOSE, scr_http_client_retain(c));
}

static void scr_http_client_cork_flush(ScrHttpClientReq *c);

/* The write callbacks whose chunks waited in the message's own buffer (a
 * write made before the socket existed, or while the message was corked)
 * join the socket's list when those bytes reach it — never earlier, or a
 * corked chunk's callback would run on the previous write's completion. */
static void scr_http_client_wcb_post_pre(ScrHttpClientReq *c) {
  if (c->wcb_pre_ls.n == 0) return;
  ScrNetLs posted = c->wcb_pre_ls;
  c->wcb_pre_ls = (ScrNetLs){0};
  for (size_t i = 0; i < posted.n; i++)
    scr_net_ls_add(&c->wcb_ls, posted.ls[i].cb, posted.ls[i].fn, posted.ls[i].once);
  free(posted.ls);
}

static void scr_http_client_queue_finish(ScrHttpClientReq *c) {
  if (!c->ended || !c->sock_ready || c->destroyed || c->close_emitted || c->finish_queued || c->writable_finished) return;
  c->finish_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_FINISH, scr_http_client_retain(c));
}

static void scr_http_client_maybe_drain(ScrHttpClientReq *c, bool flushed);

static void scr_http_client_emit_socket(ScrHttpClientReq *c) {
  if (c->socket_emitted) return;
  if (c->destroyed) {
    scr_net_ls_drop(&c->socket_ls);
    return;
  }
  c->socket_emitted = true;
  /* the writes that waited for the socket go out now — unless the message is
   * corked: those bytes wait for the uncork, as Node's stream cork holds
   * them, callbacks included (the cork flush moves them over) */
  if (c->corked == 0) scr_http_client_cork_flush(c);
  ScrNetL *snap;
  size_t count = scr_net_ls_snapshot(&c->socket_ls, &snap);
  scr_dyn_this_push(c, SCR_DYNH_HTTP_CLIENT);
  for (size_t i = 0; i < count; i++) {
    if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(c->sock));
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
  scr_net_ls_drop(&c->socket_ls);
  /* Node's request 'drain' follows the socket's buffer, so a write that
   * answered false drains here even while its corked bytes wait in the
   * message (they do not hold the socket's 'drain' back). */
  scr_http_client_maybe_drain(c, true);
  scr_http_cli_dc_maybe_start(c);
}

/* 'drain' from the sweep: the write that answered false has returned, so a
 * handler that writes the next chunk adds no frames to that stack. */
static void scr_http_client_emit_drain(struct ScrHttpClientReq *c) {
  c->drain_emit_queued = false;
  /* end() or destroy() between the queue and this sweep: a request that is no
   * longer writable emits no 'drain', as Node's Writable does not. */
  if (c->ended || c->destroyed || c->close_emitted) return;
  scr_net_fire0_this(&c->drain_ls, c, SCR_DYNH_HTTP_CLIENT);
}

static void scr_http_client_finish_flushed_nt(ScrClosure *cb) {
  ScrHttpClientReq *c = scr_box_get_ref(cb->caps[0]);
  if (c == NULL) return; /* the request settled: nothing waits on it */
  scr_http_client_drop_box(&c->finish_box);
  c->finish_wait = false;
  scr_http_client_queue_finish(c);
  scr_http_client_release(c);
}

static void scr_http_client_arm_finish_flush(ScrHttpClientReq *c) {
  if (c->finish_wait) return;
  c->finish_wait = true;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_client_finish_flushed_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_client_retain_v, &scr_http_client_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http_client_retain(c));
  c->finish_box = scr_box_retain(cb->caps[0]);
  scr_net_sock_on_write_flush(c->sock, cb);
}

static void scr_http_client_emit_finish(ScrHttpClientReq *c) {
  c->finish_queued = false;
  if (c->destroyed || c->close_emitted || !c->ended || !c->sock_ready || c->writable_finished) return;
  /* Node's 'finish' comes after the body left the socket buffer and after
   * the writes' own callbacks ran: a request still waiting for either
   * retries from the next tick, never by re-queueing inside the sweep. */
  if (c->sock != NULL && scr_net_sock_writable_length(c->sock) != 0) {
    scr_http_client_arm_finish_flush(c);
    return;
  }
  /* the body is out: its writes' callbacks run before the request finishes */
  if (scr_net_ls_has_live(&c->wcb_ls)) {
    ScrNetLs due = c->wcb_ls;
    c->wcb_ls = (ScrNetLs){0};
    scr_net_fire0_this(&due, c, SCR_DYNH_HTTP_CLIENT);
    scr_net_ls_drop(&due);
  }
  c->wcb_handed = false;
  c->writable_finished = true;
  /* end(cb) callbacks first, then the 'finish' listeners: Node's
   * flushEndCallbacks ahead of the finish emit */
  scr_net_fire0_this(&c->endcb_ls, c, SCR_DYNH_HTTP_CLIENT);
  scr_net_ls_drop(&c->endcb_ls);
  scr_net_fire0_this(&c->finish_ls, c, SCR_DYNH_HTTP_CLIENT);
  scr_net_ls_drop(&c->finish_ls);
  scr_net_ls_drop(&c->wcb_ls);
}

static void scr_http_client_emit_abort(ScrHttpClientReq *c) {
  c->abort_emitted = true;
  scr_net_fire0_this(&c->abort_ls, c, SCR_DYNH_HTTP_CLIENT);
  scr_net_ls_drop(&c->abort_ls);
}

/* 'error' on the request handle: fires NOW (the callers sit in the net
 * sweep / dispatch, Node's own emit spots); no listener exits 1, the
 * unhandled-'error' story. The close follows through the queue. */
/* ClientRequest.pipe(): OutgoingMessage's ERR_STREAM_CANNOT_PIPE, emitted
 * on the request's 'error' list (a listener sees the error; none means the
 * unhandled-error exit, Node's throw of it). */
void scr_http_client_cannot_pipe(ScrHttpClientReq *c) {
  if (!scr_net_ls_has_live(&c->err_ls)) {
    /* no listener: Node's emit throws the error at the call, which a try
     * statement catches — an unhandled 'error' here must not exit the
     * process from inside the caller's frame */
    static const char msg[] = "Cannot pipe, not readable";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_STREAM_CANNOT_PIPE");
    return;
  }
  scr_http_outgoing_cannot_pipe(&c->err_ls, c, SCR_DYNH_HTTP_CLIENT);
}

static void scr_http_client_error(ScrHttpClientReq *c, ScrStr *msg /*borrowed*/) {
  if (c->close_emitted) return;
  c->had_error = true;
  if (c->destroy_error != NULL) {
    /* Node emits the error destroy() was given instead of the teardown's */
    ScrError *saved = scr_event_error_payload;
    scr_event_error_payload = c->destroy_error;
    scr_http_cli_dc_error(c, c->destroy_error);
    scr_net_fire_err(&c->err_ls, c->destroy_error->message);
    scr_event_error_payload = saved;
    return;
  }
  /* A failed connect or lookup reaches the request as Node's system
   * error (errno, syscall, address and port, or hostname), unless the
   * caller already built the error for this message. */
  ScrError *system = scr_event_error_payload == NULL ? scr_net_system_error(msg) : NULL;
  if (system == NULL && scr_event_error_payload == NULL) {
    system = scr_error_new(SCR_ERR_ERROR, msg);
    const char *code = scr_error_event_code(msg);
    if (code != NULL) scr_error_set_code(system, code);
  }
  if (system != NULL) scr_event_error_payload = system;
  if (scr_event_error_payload != NULL) scr_http_cli_dc_error(c, scr_event_error_payload);
  scr_net_fire_err(&c->err_ls, msg);
  if (system != NULL) {
    scr_event_error_payload = NULL;
    scr_error_release(system);
  }
}

/* OutgoingMessage.prototype.pipe: a write-only message is not readable, so
 * Node emits ERR_STREAM_CANNOT_PIPE ('error' with no listener is the throw
 * of that error, which a try statement catches at the call). */
void scr_http_outgoing_cannot_pipe(ScrNetLs *l, void *self, ScrDynHandleTag tag) {
  static const char text[] = "Cannot pipe, not readable";
  ScrStr *msg = scr_str_new(text, sizeof text - 1);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, msg);
  scr_error_set_code(err, "ERR_STREAM_CANNOT_PIPE");
  ScrError *saved = scr_event_error_payload;
  scr_event_error_payload = err;
  scr_net_fire_err_this(l, msg, self, tag);
  scr_event_error_payload = saved;
  scr_error_release(err);
  scr_str_release(msg);
}

/* ── the wire: Node's exact request head ─────────────────────────────── */

/* The array a stored request header holds, as a plain dyn array (+1), or
 * NULL when the header holds one scalar value. getHeader(s) hand the program
 * the stored value itself, and a checked conversion of it at a typed slot
 * (`const v = req.getHeaders()[name]`) adopts that value in place as a live
 * capsule of the typed array. The stored value is then no longer tagged as a
 * dyn array, so every reader takes the array through its plain view instead
 * of the tag; the view also follows writes made through the typed array. */
static ScrDyn *scr_http_client_header_array(ScrHttpClientReq *c, size_t i) {
  if (c->hraw[i] == NULL) return NULL;
  ScrDyn *plain = scr_http_header_value_plain(c->hraw[i]);
  if (plain->kind == SCR_DYN_ARR) return plain;
  scr_dyn_release(plain);
  return NULL;
}

static bool scr_http_client_has_header(ScrHttpClientReq *c, const char *name) {
  size_t len = strlen(name);
  for (size_t i = 0; i < c->nheaders; i++) {
    if (c->hnames[i]->len == len) {
      bool eq = true;
      for (size_t j = 0; j < len && eq; j++) {
        if (tolower((unsigned char)c->hnames[i]->data[j]) != tolower((unsigned char)name[j])) eq = false;
      }
      if (eq) return true;
    }
  }
  return false;
}

static bool scr_http_header_name_is(ScrStr *name, const char *text) {
  size_t len = strlen(text);
  if (name->len != len) return false;
  for (size_t i = 0; i < len; i++)
    if (tolower((unsigned char)name->data[i]) != text[i]) return false;
  return true;
}

ScrStr *scr_http_client_get_header(ScrHttpClientReq *c, ScrStr *name) {
  for (size_t i = 0; i < c->nheaders; i++)
    if (scr_http_name_eq(c->hnames[i], name)) return scr_str_retain(c->hvalues[i]);
  return NULL;
}

/* One element of an array-valued request header, as Node writes it: a hole
 * or a present undefined is the text "undefined" (Node reads the array the
 * way an iterator does), a present element is its string. */
ScrStr *scr_http_header_array_element(ScrArr *values /*borrowed*/, double index) {
  /* a hole and a present undefined both read as "undefined" (Node's
   * iteration of the array yields undefined for each); only a slot holding a
   * value takes the proven-presence accessor */
  if (index < 0 || scr_arr_state(values, index) != (double)SCR_ARR_VALUE)
    return scr_str_new("undefined", 9);
  return (ScrStr *)scr_arr_get_ref(values, index);
}

/* getHeader(name): the value as set (case-insensitive), +1 — an array value
 * answers the array the record holds, a scalar its string, and the undefined
 * value when the header is absent (Node's getHeader). */
ScrDyn *scr_http_client_get_header_dyn(ScrHttpClientReq *c, ScrStr *name) {
  for (size_t i = 0; i < c->nheaders; i++) {
    if (!scr_http_name_eq(c->hnames[i], name)) continue;
    if (c->hraw[i] != NULL) return scr_dyn_retain(c->hraw[i]);
    return scr_dyn_new_str(c->hvalues[i]);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

bool scr_http_client_has_header_named(ScrHttpClientReq *c, ScrStr *name) {
  for (size_t i = 0; i < c->nheaders; i++)
    if (scr_http_name_eq(c->hnames[i], name)) return true;
  return false;
}

ScrArr *scr_http_client_get_header_names(ScrHttpClientReq *c) {
  return scr_http_out_header_names(c->hnames, NULL, c->nheaders, false);
}

ScrArr *scr_http_client_get_raw_header_names(ScrHttpClientReq *c) {
  return scr_http_out_header_names(c->hnames, NULL, c->nheaders, true);
}

ScrDyn *scr_http_client_get_headers(ScrHttpClientReq *c) {
  ScrDyn *out = scr_dyn_new_obj();
  for (size_t i = 0; i < c->nheaders; i++) {
    size_t len = c->hnames[i]->len;
    char *lower = malloc(len + 1);
    if (lower == NULL) scr_http_oom();
    for (size_t j = 0; j < len; j++)
      lower[j] = (char)tolower((unsigned char)c->hnames[i]->data[j]);
    lower[len] = '\0';
    ScrDyn *v = c->hraw[i] != NULL ? scr_dyn_retain(c->hraw[i])
                                   : scr_dyn_new_str(c->hvalues[i]);
    scr_dyn_obj_set(out, lower, len, v);
    free(lower);
  }
  return out;
}

ScrStr *scr_http_client_method(ScrHttpClientReq *c) { return scr_str_retain(c->method); }
ScrStr *scr_http_client_path(ScrHttpClientReq *c) { return scr_str_retain(c->path); }
ScrStr *scr_http_client_host(ScrHttpClientReq *c) { return scr_str_retain(c->host); }
ScrStr *scr_http_client_protocol(ScrHttpClientReq *c) {
  return c->default_port == 443 ? scr_str_new("https:", 6) : scr_str_new("http:", 5);
}
bool scr_http_client_headers_sent(ScrHttpClientReq *c) { return c->head_sent; }
bool scr_http_client_writable_ended(ScrHttpClientReq *c) { return c->ended; }
bool scr_http_client_writable_finished(ScrHttpClientReq *c) { return c->writable_finished; }
ScrNetSocket *scr_http_client_socket(ScrHttpClientReq *c) { return scr_net_sock_retain(c->sock); }
bool scr_http_client_reused_socket(ScrHttpClientReq *c) { return c->reused; }
void scr_http_client_set_nodelay(ScrHttpClientReq *c, bool enable) {
  if (!c->sock) return;
  scr_net_sock_release(scr_net_sock_set_nodelay(c->sock, enable));
}
void scr_http_client_set_socket_keepalive(ScrHttpClientReq *c, bool enable, double delay_ms) {
  if (!c->sock) return;
  scr_net_sock_set_keepalive(c->sock, enable, delay_ms);
}

static bool scr_http_client_header_mutable(ScrHttpClientReq *c, const char *op) {
  return scr_http_headers_unsent(c->head_sent, op);
}

/* Client header values: Node takes a string, a number, null or an array of
 * those, validating every element; the raw value stays for the readers. */
static bool scr_http_client_value_valid(ScrStr *name, const ScrDyn *value) {
  size_t n = value->kind == SCR_DYN_ARR ? value->v.arr.len : 1;
  for (size_t i = 0; i < n; i++) {
    ScrStr *text = scr_http_header_value_text(
        name, value->kind == SCR_DYN_ARR ? value->v.arr.items[i] : value);
    if (text == NULL) return false;
    bool valid = scr_http_header_text_valid(text);
    scr_str_release(text);
    if (!valid) {
      scr_http_throw_invalid_header_char(name);
      return false;
    }
  }
  return true;
}

static void scr_http_client_store_header(ScrHttpClientReq *c, ScrStr *name, ScrDyn *value,
                                         size_t pos) {
  ScrDyn *first = value->kind == SCR_DYN_ARR
                      ? (value->v.arr.len > 0 ? value->v.arr.items[0] : NULL)
                      : value;
  ScrStr *text = NULL;
  if (first != NULL) {
    text = scr_http_header_value_text(name, first);
    if (text == NULL) return;
  }
  if (pos == SIZE_MAX) {
    c->hnames = realloc(c->hnames, (c->nheaders + 1) * sizeof *c->hnames);
    c->hvalues = realloc(c->hvalues, (c->nheaders + 1) * sizeof *c->hvalues);
    c->hraw = realloc(c->hraw, (c->nheaders + 1) * sizeof *c->hraw);
    if (!c->hnames || !c->hvalues || !c->hraw) scr_http_oom();
    pos = c->nheaders++;
  } else {
    scr_str_release(c->hnames[pos]);
    scr_str_release(c->hvalues[pos]);
    if (c->hraw[pos] != NULL) scr_dyn_release(c->hraw[pos]);
  }
  c->hnames[pos] = scr_str_retain(name);
  c->hvalues[pos] = text != NULL ? text : scr_str_new("", 0);
  c->hraw[pos] = scr_dyn_retain(value);
  if (scr_http_header_name_is(name, "host")) c->removed_host = false;
  if (scr_http_header_name_is(name, "connection")) c->removed_connection = false;
}

void scr_http_client_set_header_dyn(ScrHttpClientReq *c, ScrStr *name, ScrDyn *raw) {
  if (!scr_http_client_header_mutable(c, "set")) return;
  ScrStr *label = scr_str_new("Header name", 11);
  scr_http_validate_header_name(name, label);
  scr_str_release(label);
  if (scr_exc_pending()) return;
  ScrDyn *value = scr_http_header_value_plain(raw);
  if (scr_exc_pending()) { scr_dyn_release(value); return; }
  if (scr_http_client_value_valid(name, value)) {
    size_t pos = SIZE_MAX;
    for (size_t i = 0; i < c->nheaders; i++)
      if (scr_http_name_eq(c->hnames[i], name)) { pos = i; break; }
    scr_http_client_store_header(c, name, value, pos);
  }
  scr_dyn_release(value);
}

/* ClientRequest.setHeader(name, values) for a string array: the same value
 * the dynamic form stores, built here so a hole or a present undefined reads
 * as the text "undefined" (Node's iteration) instead of trapping on the way
 * into the dynamic value. */
void scr_http_client_set_header_array(ScrHttpClientReq *c, ScrStr *name /*borrowed*/,
                                      ScrArr *values /*borrowed*/) {
  ScrDyn *arr = scr_dyn_new_arr();
  double n = scr_arr_len(values);
  ScrStr *undefined_text = NULL;
  for (double i = 0; i < n; i++) {
    if (scr_arr_state(values, i) != (double)SCR_ARR_VALUE) {
      if (undefined_text == NULL) undefined_text = scr_str_new("undefined", 9);
      scr_dyn_arr_push(arr, scr_dyn_new_str(undefined_text));
      continue;
    }
    /* the element read is +1; the dynamic value keeps its own reference */
    ScrStr *element = (ScrStr *)scr_arr_get_ref(values, i);
    scr_dyn_arr_push(arr, scr_dyn_new_str(element));
    scr_str_release(element);
  }
  if (undefined_text != NULL) scr_str_release(undefined_text);
  scr_http_client_set_header_dyn(c, name, arr);
  scr_dyn_release(arr);
}

void scr_http_client_append_header_dyn(ScrHttpClientReq *c, ScrStr *name, ScrDyn *raw) {
  if (!scr_http_client_header_mutable(c, "append")) return;
  ScrStr *label = scr_str_new("Header name", 11);
  scr_http_validate_header_name(name, label);
  scr_str_release(label);
  if (scr_exc_pending()) return;
  ScrDyn *value = scr_http_header_value_plain(raw);
  if (scr_exc_pending()) { scr_dyn_release(value); return; }
  /* The value's validation coerces it, which runs user code (a toString
   * that may remove this header): the slot is looked up AFTER that, so it
   * cannot name an entry the coercion dropped. */
  if (!scr_http_client_value_valid(name, value)) { scr_dyn_release(value); return; }
  size_t pos = SIZE_MAX;
  for (size_t i = 0; i < c->nheaders; i++)
    if (scr_http_name_eq(c->hnames[i], name)) { pos = i; break; }
  if (pos == SIZE_MAX) {
    scr_http_client_store_header(c, name, value, SIZE_MAX);
    scr_dyn_release(value);
    return;
  }
  ScrDyn *combined = scr_dyn_new_arr();
  ScrDyn *old = c->hraw[pos];
  ScrDyn *old_arr = scr_http_client_header_array(c, pos);
  if (old_arr != NULL) {
    for (size_t i = 0; i < old_arr->v.arr.len; i++)
      scr_dyn_arr_push(combined, scr_dyn_retain(old_arr->v.arr.items[i]));
    scr_dyn_release(old_arr);
  } else if (old != NULL) {
    scr_dyn_arr_push(combined, scr_dyn_retain(old));
  } else {
    scr_dyn_arr_push(combined, scr_dyn_new_str(c->hvalues[pos]));
  }
  if (value->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < value->v.arr.len; i++)
      scr_dyn_arr_push(combined, scr_dyn_retain(value->v.arr.items[i]));
  } else {
    scr_dyn_arr_push(combined, scr_dyn_retain(value));
  }
  scr_http_client_store_header(c, name, combined, pos);
  scr_dyn_release(combined);
  scr_dyn_release(value);
}

void scr_http_client_set_header(ScrHttpClientReq *c, ScrStr *name, ScrStr *value) {
  ScrDyn *wrapped = scr_dyn_new_str(value);
  scr_http_client_set_header_dyn(c, name, wrapped);
  scr_dyn_release(wrapped);
}

void scr_http_client_remove_header(ScrHttpClientReq *c, ScrStr *name) {
  if (!scr_http_client_header_mutable(c, "remove")) return;
  size_t w = 0;
  for (size_t i = 0; i < c->nheaders; i++) {
    if (scr_http_name_eq(c->hnames[i], name)) {
      scr_str_release(c->hnames[i]);
      scr_str_release(c->hvalues[i]);
      if (c->hraw[i] != NULL) scr_dyn_release(c->hraw[i]);
    } else {
      c->hnames[w] = c->hnames[i];
      c->hvalues[w] = c->hvalues[i];
      c->hraw[w] = c->hraw[i];
      w++;
    }
  }
  c->nheaders = w;
  if (scr_http_header_name_is(name, "host")) c->removed_host = true;
  if (scr_http_header_name_is(name, "connection")) c->removed_connection = true;
}

struct ScrHttpAgent;
static bool scr_http_agent_keeps_alive(const struct ScrHttpAgent *a);

/* Node's ClientRequest.useChunkedEncodingByDefault: false for the methods
 * that normally carry no body. */
static bool scr_http_client_chunks_by_default(const ScrHttpClientReq *c) {
  static const char *const bodiless[] = {"GET", "HEAD", "DELETE", "OPTIONS", "TRACE", "CONNECT"};
  for (size_t i = 0; i < sizeof bodiless / sizeof bodiless[0]; i++) {
    size_t n = strlen(bodiless[i]);
    if (c->method->len == n && memcmp(c->method->data, bodiless[i], n) == 0) return false;
  }
  return true;
}

/* fetch()'s requests go through this client, and undici frames a request
 * body whatever the method (Content-Length for a known length, chunked for
 * a stream), where Node's ClientRequest leaves the methods above without a
 * framing header. Called by scr_fetch.c before it writes the body. */
void scr_http_client_frame_any_method(ScrHttpClientReq *c) { c->frames_any_method = true; }

/* Serializes and sends the head. `body_len` >= 0 fixes Content-Length
 * (the end(data) path — and Node's Content-Length: 0 for empty POST/PUT/
 * PATCH bodies); -1 means STREAMING: chunked unless the caller set the
 * framing. Node's order: user headers verbatim, then Host (unless user-
 * set), Connection: keep-alive, and the framing header. */
static void scr_http_client_send_head(ScrHttpClientReq *c, long long body_len) {
  if (c->head_sent) return;
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_append(&b, c->method->data, c->method->len);
  scr_http_buf_str(&b, " ");
  if (c->proxy_forward != NULL)
    scr_http_buf_append(&b, c->proxy_forward->data, c->proxy_forward->len);
  else
    scr_http_buf_append(&b, c->path->data, c->path->len);
  scr_http_buf_str(&b, " HTTP/1.1\r\n");
  /* Snapshot the user headers before writing anything. The program can hold
   * an array value by reference (getHeader returns the stored value), so the
   * table and its values can change while a value's conversion runs; and
   * reading a hole through the accessor-aware array path would run an
   * inherited getter mid-walk. Each line's name and text are retained here,
   * the array elements are resolved through the accessor-aware array read
   * during this phase, and framing is decided from this same snapshot. */
  typedef struct {
    ScrStr *name;
    ScrStr **values;
    size_t nvalues;
  } ScrHttpHeadLine;
  /* Copy the whole table first: names, raw values and scalar texts are
   * retained before any user conversion runs. A conversion (an element's
   * toString) can call setHeader and grow c->nheaders; the snapshot is sized
   * from and iterates only this captured count, so the new header is not
   * written for this message (Node's keys snapshot behaves the same) and the
   * growth can never write past the allocation. */
  size_t head_count = c->nheaders;
  ScrStr **cap_names = head_count ? malloc(head_count * sizeof *cap_names) : NULL;
  ScrDyn **cap_raw = head_count ? malloc(head_count * sizeof *cap_raw) : NULL;
  ScrStr **cap_text = head_count ? malloc(head_count * sizeof *cap_text) : NULL;
  if (head_count && (!cap_names || !cap_raw || !cap_text)) scr_http_oom();
  for (size_t i = 0; i < head_count; i++) {
    cap_names[i] = scr_str_retain(c->hnames[i]);
    cap_raw[i] = c->hraw[i] != NULL ? scr_dyn_retain(c->hraw[i]) : NULL;
    const ScrDyn *raw = cap_raw[i];
    bool arrayish = raw != NULL &&
                    (raw->kind == SCR_DYN_ARR ||
                     (raw->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(raw)));
    cap_text[i] = arrayish ? NULL : scr_str_retain(c->hvalues[i]);
  }
  ScrHttpHeadLine *snap = head_count ? calloc(head_count, sizeof *snap) : NULL;
  if (head_count && snap == NULL) scr_http_oom();
  size_t nsnap = 0;
  bool snap_host = false, snap_connection = false, snap_trailer = false;
  bool snap_sends_cl = false, snap_sends_te = false, snap_te_chunked = false;
  for (size_t i = 0; i < head_count; i++) {
    ScrStr *name = cap_names[i];
    const ScrDyn *raw = cap_raw[i];
    bool arrayish = raw != NULL &&
                    (raw->kind == SCR_DYN_ARR ||
                     (raw->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(raw)));
    size_t count = 0;
    ScrStr **values = NULL;
    if (!arrayish) {
      count = 1;
      values = malloc(sizeof *values);
      if (values == NULL) scr_http_oom();
      values[0] = cap_text[i]; /* ownership moves into the snapshot */
      cap_text[i] = NULL;
    } else {
      count = (size_t)scr_dyn_arr_len(raw);
      if (count) {
        values = malloc(count * sizeof *values);
        if (values == NULL) scr_http_oom();
        /* Accessor-aware, as Node's array iteration is: a hole reads through
         * the prototype chain and runs its inherited getter here, before
         * anything is written. The array is a retained copy of the stored
         * value, so a getter that removes this header cannot free it; its
         * live length is re-read after each element (Node's iterator sees
         * the live length). The header name is our retained copy, so a
         * getter cannot invalidate it either. */
        size_t k = 0;
        for (;;) {
          size_t live = (size_t)scr_dyn_arr_len(raw);
          if (k >= live) break;
          if (k == count) {
            size_t grown = count ? count * 2 : 1;
            ScrStr **bigger = realloc(values, grown * sizeof *bigger);
            if (bigger == NULL) scr_http_oom();
            values = bigger;
            count = grown;
          }
          ScrDyn *item = scr_dyn_arr_at(raw, (double)k);
          ScrStr *text;
          if (item == NULL || item->kind == SCR_DYN_UNDEF)
            text = scr_str_new("undefined", 9); /* a hole reads as undefined */
          else
            text = scr_http_header_value_text(name, item);
          scr_dyn_release(item);
          if (text == NULL) text = scr_str_new("", 0);
          values[k++] = text;
        }
        count = k;
      }
    }
    snap[nsnap].name = name;
    snap[nsnap].values = values;
    snap[nsnap].nvalues = count;
    nsnap++;
    bool is_host = scr_http_header_name_is(name, "host");
    bool is_conn = scr_http_header_name_is(name, "connection");
    bool is_trailer = scr_http_header_name_is(name, "trailer");
    bool is_cl = scr_http_header_name_is(name, "content-length");
    bool is_te = scr_http_header_name_is(name, "transfer-encoding");
    snap_host |= is_host;
    snap_connection |= is_conn;
    snap_trailer |= is_trailer;
    if (count > 0) {
      snap_sends_cl |= is_cl;
      snap_sends_te |= is_te;
    }
    if (is_te)
      for (size_t k = 0; k < count && !snap_te_chunked; k++)
        snap_te_chunked = scr_http_header_has_token(values[k], "chunked");
  }
  for (size_t i = 0; i < head_count; i++) {
    scr_dyn_release(cap_raw[i]);
    scr_str_release(cap_text[i]);
  }
  free(cap_names);
  free(cap_raw);
  free(cap_text);
  for (size_t i = 0; i < nsnap; i++) {
    ScrHttpHeadLine *h = &snap[i];
    if (h->nvalues == 0) continue; /* an empty array sends no line */
    bool cookie = scr_http_header_name_is(h->name, "cookie");
    if (cookie) {
      /* Node joins a Cookie array into one line with "; " */
      scr_http_buf_append(&b, h->name->data, h->name->len);
      scr_http_buf_str(&b, ": ");
      for (size_t k = 0; k < h->nvalues; k++) {
        if (k > 0) scr_http_buf_str(&b, "; ");
        scr_http_buf_append(&b, h->values[k]->data, h->values[k]->len);
      }
      scr_http_buf_str(&b, "\r\n");
      continue;
    }
    for (size_t k = 0; k < h->nvalues; k++) {
      scr_http_buf_append(&b, h->name->data, h->name->len);
      scr_http_buf_str(&b, ": ");
      scr_http_buf_append(&b, h->values[k]->data, h->values[k]->len);
      scr_http_buf_str(&b, "\r\n");
    }
  }
  if (snap_te_chunked) c->chunked = true;
  if (!c->removed_host && !snap_host) {
    /* Host: name[:port] — the scheme's default port omitted (80 http,
     * 443 https), IPv6 literals bracketed (Node) */
    bool v6 = memchr(c->host->data, ':', c->host->len) != NULL;
    scr_http_buf_str(&b, "Host: ");
    if (v6) scr_http_buf_str(&b, "[");
    scr_http_buf_append(&b, c->host->data, c->host->len);
    if (v6) scr_http_buf_str(&b, "]");
    if (c->port != c->default_port) {
      char pbuf[16];
      snprintf(pbuf, sizeof pbuf, ":%d", c->port);
      scr_http_buf_str(&b, pbuf);
    }
    scr_http_buf_str(&b, "\r\n");
  }
  if (c->proxy_forward != NULL) {
    /* Node's proxy form: the proxy-authorization line (when the proxy URL
     * carries credentials) and the proxy connection line follow Host */
    if (c->proxy_auth != NULL) {
      scr_http_buf_str(&b, "proxy-authorization: ");
      scr_http_buf_append(&b, c->proxy_auth->data, c->proxy_auth->len);
      scr_http_buf_str(&b, "\r\n");
    }
    scr_http_buf_str(&b, "proxy-connection: keep-alive\r\n");
  }
  if (!c->removed_connection && !snap_connection) {
    /* Node asks the server to close only for an agent without keepAlive
     * and without a finite maxSockets (scr_http_agent_keeps_alive), which
     * the throwaway agent of `agent: false` is. */
    if (c->one_shot || (c->agent != NULL && !scr_http_agent_keeps_alive(c->agent)))
      scr_http_buf_str(&b, "Connection: close\r\n");
    else scr_http_buf_str(&b, "Connection: keep-alive\r\n");
  }
  /* Node decides the framing when it serializes the head, from the header
   * values as they read THEN: a value pushed into an array this program got
   * from getHeader() counts, even though the array was empty when it was
   * set. Deciding from a flag cached at set time would send Content-Length
   * (the line is serialized from the live array below) AND the automatic
   * chunked framing — the smuggling pair. */
  bool user_cl = snap_sends_cl || snap_sends_te;
  if (!user_cl) {
    if (!c->frames_any_method && !scr_http_client_chunks_by_default(c)) {
      /* Node's useChunkedEncodingByDefault is false for these methods:
       * the head carries no framing header, whether or not the body
       * length is known, and the body, if any, is written as it is.
       * fetch() frames every body, as undici does. */
    } else if (body_len < 0 || snap_trailer) {
      scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n");
      c->chunked = true;
    } else if (body_len > 0) {
      char cl[48];
      snprintf(cl, sizeof cl, "Content-Length: %lld\r\n", body_len);
      scr_http_buf_str(&b, cl);
    } else {
      /* empty body: POST/PUT/PATCH send Content-Length: 0, everything
       * else sends no framing header at all — Node's method split */
      const ScrStr *m = c->method;
      bool bodied = (m->len == 4 && memcmp(m->data, "POST", 4) == 0) ||
                    (m->len == 3 && memcmp(m->data, "PUT", 3) == 0) ||
                    (m->len == 5 && memcmp(m->data, "PATCH", 5) == 0);
      if (bodied) scr_http_buf_str(&b, "Content-Length: 0\r\n");
    }
  }
  if (snap_trailer && !c->chunked) {
    static const char msg[] = "Trailers are invalid with this transfer encoding";
    free(b.data);
    for (size_t i = 0; i < nsnap; i++) {
      scr_str_release(snap[i].name);
      for (size_t k = 0; k < snap[i].nvalues; k++) scr_str_release(snap[i].values[k]);
      free(snap[i].values);
    }
    free(snap);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP_TRAILER_INVALID");
    return;
  }
  scr_http_buf_str(&b, "\r\n");
  for (size_t i = 0; i < nsnap; i++) {
    scr_str_release(snap[i].name);
    for (size_t k = 0; k < snap[i].nvalues; k++) scr_str_release(snap[i].values[k]);
    free(snap[i].values);
  }
  free(snap);
  c->head_sent = true;
  if (c->hold_head || c->tunnel_pending) {
    c->held_head = b.data;
    c->held_head_len = b.len;
    c->held_head_cap = b.cap;
    return;
  }
  if (c->sock) scr_net_sock_write_native(c->sock, b.data, b.len);
  free(b.data);
}

static void scr_http_client_send_held_head(ScrHttpClientReq *c) {
  if (c->held_head == NULL) return;
  char *head = c->held_head;
  size_t len = c->held_head_len;
  c->held_head = NULL;
  c->held_head_len = c->held_head_cap = 0;
  if (c->sock) scr_net_sock_write_native(c->sock, head, len);
  free(head);
}

/* A message's write(chunk, cb) callbacks are held until its bytes reach the
 * socket (a direct send, or the cork flush) and only then handed to the
 * socket's write-completion list, which is Node's afterWrite: a chunk still
 * in the message's cork buffer, or one the socket has not finished sending,
 * never runs its callback early. */
static void scr_http_client_fire_write_flush(ScrHttpClientReq *c) {
  if (!scr_net_ls_has_live(&c->wcb_ls) || c->wcb_queued) return;
  /* the callbacks run from the emit queue, after the bytes reached the
   * socket and ahead of the request's own 'finish' (Node's afterWrite runs
   * before its finish callback) */
  c->wcb_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WCB, scr_http_client_retain(c));
}

static void scr_http_client_wcb_drained_nt(ScrClosure *cb);

/* The message's write callbacks move to the socket's write completion: their
 * chunks' bytes have reached it, and Node's afterWrite runs when the socket
 * has sent them, which is what paces a callback-driven upload. */
static void scr_http_client_queue_wcb_handoff(ScrHttpClientReq *c) {
  c->wcb_queued = false;
  if (!scr_net_ls_has_live(&c->wcb_ls)) return;
  /* no socket yet: the callbacks stay until one arrives (the next write's
   * flush hands them over, and 'finish' runs any left) */
  if (c->sock == NULL) return;
  if (!c->wcb_handed) {
    c->wcb_handed = true;
    ScrClosure *cb = scr_closure_new((void *)&scr_http_client_wcb_drained_nt, 1);
    cb->caps[0] = scr_box_new_obj(&scr_http_client_retain_v, &scr_http_client_release_v, NULL);
    scr_box_set_ref(cb->caps[0], scr_http_client_retain(c));
    c->wcb_box = scr_box_retain(cb->caps[0]);
    scr_net_sock_on_write_flush(c->sock, cb);
  }
}

/* The socket's write buffer emptied: the chunks are out, so their callbacks
 * run — before the request's own 'finish'. */
static void scr_http_client_wcb_drained_nt(ScrClosure *cb) {
  ScrHttpClientReq *c = scr_box_get_ref(cb->caps[0]);
  if (c == NULL) return; /* the request settled: nothing waits on it */
  scr_http_client_drop_box(&c->wcb_box);
  c->wcb_handed = false;
  /* the due callbacks leave the list before any runs: one that writes
   * again registers its own, which the flush leaves for the next pass */
  ScrNetLs due = c->wcb_ls;
  c->wcb_ls = (ScrNetLs){0};
  scr_net_fire0_this(&due, c, SCR_DYNH_HTTP_CLIENT);
  scr_net_ls_drop(&due);
  if (c->ended && !c->finish_queued && !c->writable_finished && !c->close_emitted) {
    scr_http_client_queue_finish(c);
  }
  scr_http_client_release(c);
}

static void scr_http_client_write_raw(ScrHttpClientReq *c, const char *data, size_t len) {
  if (c->ended || c->destroyed || c->close_emitted) return; /* write-after-end drops (divergence 48's stance) */
  if ((!c->socket_emitted || c->tunnel_pending) && !c->pre_flushing && c->corked == 0 &&
      len > 0) {
    /* Node's message buffers its writes in outputData until its socket is
     * assigned: they wait in this message's buffer — the buffer
     * writableLength reports — instead of reaching the socket early, where
     * the same bytes would be counted twice. */
    if (!c->head_sent) {
      c->hold_head = true;
      scr_http_client_send_head(c, -1);
      c->hold_head = false;
      if (scr_exc_pending()) return;
    }
    if (c->pre_count == c->pre_cap) {
      c->pre_cap = c->pre_cap == 0 ? 4 : c->pre_cap * 2;
      size_t *grown = realloc(c->pre_sizes, c->pre_cap * sizeof *grown);
      if (grown == NULL) scr_http_oom();
      c->pre_sizes = grown;
    }
    c->pre_sizes[c->pre_count++] = len;
    c->pre_bytes += len;
    c->pre_framed += (size_t)scr_http_hex_digits(len) + 4;
    scr_http_cork_buffer(&c->cork_buf, &c->cork_len, &c->cork_cap, data, len);
    return;
  }
  if (c->corked > 0) {
    /* Node's write_() builds the implicit head even while corked */
    if (!c->head_sent) {
      c->hold_head = true;
      scr_http_client_send_head(c, -1);
      c->hold_head = false;
      if (scr_exc_pending()) return;
    }
    scr_http_cork_buffer(&c->cork_buf, &c->cork_len, &c->cork_cap, data, len);
    return;
  }
  if (!c->head_sent) scr_http_client_send_head(c, -1); /* streaming: chunked */
  if (scr_exc_pending()) return;
  scr_http_client_send_held_head(c);
  if (!c->sock || len == 0) {
    /* a write with no bytes still completes: its callback waits for the
     * socket's buffer to be empty like any other write's */
    scr_http_client_fire_write_flush(c);
    return;
  }
  if (c->chunked) {
    char size[32];
    snprintf(size, sizeof size, "%zx\r\n", len);
    scr_net_sock_write_native(c->sock, size, strlen(size));
    scr_net_sock_write_native(c->sock, data, len);
    scr_net_sock_write_native(c->sock, "\r\n", 2);
  } else {
    scr_net_sock_write_native(c->sock, data, len);
  }
  scr_http_client_fire_write_flush(c);
}

/* Node 24.22's write_(): once the request has its socket, a write with the
 * socket uncorked corks the message and uncorks it on the next tick, so the
 * chunked writes of one tick go out as one chunk. */
static void scr_http_client_autocork_nt(ScrClosure *cb) {
  ScrHttpClientReq *c = scr_box_get_ref(cb->caps[0]);
  if (c->corked > 0) scr_http_client_uncork(c);
  scr_http_client_release(c);
}

static void scr_http_client_autocork(ScrHttpClientReq *c) {
  /* Node's write_() corks only once the message has its socket; before the
   * 'socket' event the writes queue in outputData instead (the pre-socket
   * buffer below). */
  if (c->ended || c->destroyed || c->close_emitted || !c->socket_emitted || c->sock == NULL ||
      c->corked > 0)
    return;
  c->corked++;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_client_autocork_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_client_retain_v, &scr_http_client_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http_client_retain(c));
  scr_next_tick(cb);
}

/* write()'s answer, below with the rest of the OutgoingMessage
 * backpressure state. */
static bool scr_http_client_write_backpressure(ScrHttpClientReq *c);
static void scr_http_client_maybe_drain(ScrHttpClientReq *c, bool flushed);

bool scr_http_client_write_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/) {
  if (c->ended && !c->destroyed && !c->close_emitted) {
    scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WAE, scr_http_client_retain(c));
    return false;
  }
  scr_http_client_autocork(c);
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_http_client_write_raw(c, bytes, data->len);
  scr_str_utf8_end(owned);
  return scr_http_client_write_backpressure(c);
}

bool scr_http_client_write_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/) {
  if (c->ended && !c->destroyed && !c->close_emitted) {
    scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WAE, scr_http_client_retain(c));
    return false;
  }
  SCR_BYTES_SNAPSHOT(data);
  scr_http_client_autocork(c);
  scr_http_client_write_raw(c, (const char *)data->data, (data->len * scr_bytes_elem_size(data->elem)));
  return scr_http_client_write_backpressure(c);
}

static void scr_http_client_cork_flush(ScrHttpClientReq *c) {
  /* nothing reaches the wire before the proxy's CONNECT reply */
  if (c->tunnel_pending) return;
  /* the chunks that waited in the message's buffer reach the socket with
   * this flush (a zero-byte batch still completes its write at the flush),
   * so their callbacks join the socket's list now */
  scr_http_client_wcb_post_pre(c);
  if (c->cork_len == 0 && c->held_head == NULL) {
    /* a write with no bytes flushes nothing but still completes its
     * callback at the flush */
    scr_http_client_fire_write_flush(c);
    return;
  }
  /* The head and body queued before the tunnel belong to a message whose
   * end() already ran: the end stopped NEW writes, not these, so they go out
   * now, the held head first. */
  bool was_ended = c->ended;
  c->ended = false;
  if (c->held_head != NULL) {
    scr_http_client_send_held_head(c);
    c->head_sent = true;
  }
  char *held = c->cork_buf;
  size_t held_len = c->cork_len;
  size_t *sizes = c->pre_sizes;
  size_t count = c->pre_count;
  c->cork_buf = NULL;
  c->cork_len = c->cork_cap = 0;
  c->pre_sizes = NULL;
  c->pre_count = c->pre_cap = 0;
  c->pre_bytes = c->pre_framed = 0;
  bool was_pre = c->pre_flushing;
  c->pre_flushing = true;
  if (count > 0) {
    /* Node's outputData: every write made before the socket was assigned
     * goes out as its own chunk. Only a user cork() coalesces them (those
     * writes never reach this list). */
    size_t at = 0;
    for (size_t i = 0; i < count && !scr_exc_pending(); i++) {
      scr_http_client_write_raw(c, held + at, sizes[i]);
      at += sizes[i];
    }
    if (at < held_len && !scr_exc_pending()) scr_http_client_write_raw(c, held + at, held_len - at);
  } else {
    scr_http_client_write_raw(c, held, held_len);
  }
  c->pre_flushing = was_pre;
  free(sizes);
  free(held);
  c->ended = was_ended;
  scr_http_client_fire_write_flush(c);
  scr_http_client_maybe_drain(c, true);
  scr_http_cli_dc_maybe_start(c);
}

void scr_http_client_cork(ScrHttpClientReq *c) { c->corked++; }

void scr_http_client_uncork(ScrHttpClientReq *c) {
  if (c->corked == 0) return;
  if (--c->corked == 0) scr_http_client_cork_flush(c);
}

double scr_http_client_writable_corked(ScrHttpClientReq *c) { return (double)c->corked; }

/* The client half of Node's OutgoingMessage backpressure, the response's
 * writableLength/'drain' accounting over a request's buffer. */
double scr_http_client_writable_length(ScrHttpClientReq *c) {
  double buffered = 0;
  if (c->cork_len != 0) {
    buffered = (double)c->cork_len;
    if (c->chunked) {
      /* Node counts each buffered entry's framing: a write made before the
       * socket is one outputData entry with its own chunk header, while the
       * writes a cork() coalesced are one. pre_framed holds the per-entry
       * sum, so this stays O(1) however many writes have buffered. */
      if (c->pre_count > 0) {
        buffered += (double)c->pre_framed;
        if (c->pre_bytes < c->cork_len)
          buffered += (double)(scr_http_hex_digits(c->cork_len - c->pre_bytes) + 4);
      } else {
        buffered += (double)(scr_http_hex_digits(c->cork_len) + 4);
      }
    }
    if (c->held_head_len > 0) buffered += (double)c->held_head_len;
  }
  if (c->sock != NULL) buffered += scr_net_sock_writable_length(c->sock);
  return buffered;
}

bool scr_http_client_writable_need_drain(ScrHttpClientReq *c) {
  return c->need_drain && !c->destroyed && !c->ended;
}

void scr_http_client_on_drain(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->ended || c->destroyed || c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->drain_ls, cb, NULL, once);
}

static void scr_http_client_socket_drained_nt(ScrClosure *cb) {
  ScrHttpClientReq *c = scr_box_get_ref(cb->caps[0]);
  if (c == NULL) return; /* the request settled: nothing waits on it */
  scr_http_client_drop_box(&c->drain_box);
  c->drain_wait = false;
  scr_http_client_maybe_drain(c, true);
  scr_http_client_release(c);
}

static void scr_http_client_arm_socket_drain(ScrHttpClientReq *c) {
  if (c->drain_wait || c->sock == NULL) return;
  c->drain_wait = true;
  ScrClosure *cb = scr_closure_new((void *)&scr_http_client_socket_drained_nt, 1);
  cb->caps[0] = scr_box_new_obj(&scr_http_client_retain_v, &scr_http_client_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http_client_retain(c));
  c->drain_box = scr_box_retain(cb->caps[0]);
  scr_net_sock_on_write_flush(c->sock, cb);
}

static void scr_http_client_maybe_drain(ScrHttpClientReq *c, bool flushed) {
  if (!c->need_drain || c->ended || c->destroyed || c->close_emitted) return;
  /* While the CONNECT reply is pending nothing request-owned can leave, and
   * the socket's own buffer is empty: arming its flush callback here would
   * re-enter immediately on every tick. The establishment path resumes. */
  if (c->tunnel_pending) return;
  /* No socket yet: the bytes wait in the message, and the socket's
   * assignment (its 'socket' event, where Node's drain follows) runs this. */
  if (c->sock == NULL || !c->socket_emitted) return;
  /* Node's request 'drain' follows the SOCKET's buffer; the message's own
   * corked bytes do not hold it back (they leave at the cork flush). Only
   * bytes in the socket's buffer empty with its flush — arming for anything
   * else would wait on a flush that never comes and leave the loop turning
   * on a waiter no event can satisfy. */
  if (scr_net_sock_writable_length(c->sock) != 0) {
    scr_http_client_arm_socket_drain(c);
    return;
  }
  /* A write that lands in the message's own buffer is not a drain: Node
   * emits 'drain' from a socket flush (or the socket's assignment), so a
   * producer that keeps writing from 'drain' is paced by the socket instead
   * of filling the message's buffer between flushes. */
  if (!flushed) return;
  c->need_drain = false;
  /* Node emits 'drain' asynchronously: a handler that writes the next chunk
   * must not re-enter this write's stack (a drain-driven upload would grow
   * the native stack with every chunk) */
  if (c->drain_emit_queued) return;
  c->drain_emit_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_DRAIN, scr_http_client_retain(c));
}

static bool scr_http_client_write_backpressure(ScrHttpClientReq *c) {
  bool ok = scr_http_client_writable_length(c) < c->hwm;
  if (!ok) c->need_drain = true;
  scr_http_client_maybe_drain(c, false);
  return ok;
}

static void scr_http_client_end_raw(ScrHttpClientReq *c, const char *data, size_t len) {
  if (c->ended || c->destroyed || c->close_emitted) return;
  if (c->corked > 0 || c->cork_len > 0 || c->held_head != NULL) {
    /* A corked chunked request buffers end()'s chunk too: one chunk. */
    if (c->corked > 0 && c->head_sent && c->chunked && len > 0) {
      scr_http_cork_buffer(&c->cork_buf, &c->cork_len, &c->cork_cap, data, len);
      data = "";
      len = 0;
    }
    c->corked = 0;
    scr_http_client_cork_flush(c);
    if (scr_exc_pending()) return;
    if (c->destroyed || c->close_emitted) return;
  }
  if (!c->head_sent) {
    /* whole body known NOW: Content-Length framing (or none — the head
     * serializer's empty-body method split). Head and body go out as one
     * write, as Node sends them: on a connected (reused) socket two writes
     * would be two segments, and the server could answer before the body
     * arrives. */
    c->hold_head = true;
    scr_http_client_send_head(c, (long long)len);
    c->hold_head = false;
    if (scr_exc_pending()) return;
    if (c->chunked) {
      scr_http_client_write_raw(c, data, len);
      /* the terminating chunk and the trailers follow the body on the
       * wire: a body the message still holds goes out first */
      scr_http_client_cork_flush(c);
      if (scr_exc_pending()) return;
      if (c->sock && !c->tunnel_pending) scr_http_send_chunk_end(c->sock, &c->trailers);
      else if (c->tunnel_pending) c->chunk_end_owed = true;
    } else if (c->held_head != NULL && c->tunnel_pending) {
      /* the head waits for the tunnel; this body joins it */
      if (len > 0) {
        char *joined = realloc(c->held_head, c->held_head_len + len);
        if (!joined) scr_http_oom();
        memcpy(joined + c->held_head_len, data, len);
        c->held_head = joined;
        c->held_head_len += len;
        c->held_head_cap = c->held_head_len;
      }
    } else if (c->held_head != NULL) {
      char *head = c->held_head;
      size_t head_len = c->held_head_len;
      c->held_head = NULL;
      c->held_head_len = c->held_head_cap = 0;
      if (c->sock) {
        if (len > 0) {
          char *joined = realloc(head, head_len + len);
          if (!joined) scr_http_oom();
          head = joined;
          memcpy(head + head_len, data, len);
        }
        scr_net_sock_write_native(c->sock, head, head_len + len);
      }
      free(head);
    }
  } else {
    scr_http_client_write_raw(c, data, len);
    scr_http_client_cork_flush(c);
    if (scr_exc_pending()) return;
    if (c->chunked && c->sock && !c->tunnel_pending)
      scr_http_send_chunk_end(c->sock, &c->trailers);
    else if (c->chunked && c->tunnel_pending)
      c->chunk_end_owed = true;
  }
  c->ended = true;
  scr_http_client_queue_finish(c);
  scr_http_cli_dc_maybe_start(c);
}

void scr_http_client_end(ScrHttpClientReq *c) { scr_http_client_end_raw(c, "", 0); }

void scr_http_client_end_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/) {
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_http_client_end_raw(c, bytes, data->len);
  scr_str_utf8_end(owned);
}

void scr_http_client_end_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  scr_http_client_end_raw(c, (const char *)data->data, (data->len * scr_bytes_elem_size(data->elem)));
}

void scr_http_client_flush_headers(ScrHttpClientReq *c) {
  if (!c->head_sent && !c->ended && !c->destroyed) scr_http_client_send_head(c, -1);
}

void scr_http_client_add_trailers(ScrHttpClientReq *c, ScrArr *pairs /*borrowed*/) {
  if (c->ended || c->destroyed) return;
  scr_http_trailers_replace(&c->trailers, pairs);
}

void scr_http_client_set_timeout(ScrHttpClientReq *c, double ms) {
  if (!scr_http_timeout_valid(ms)) return;
  if (c->sock && !c->sock_pooled) scr_net_sock_set_timeout(c->sock, ms);
}

void scr_http_client_set_timeout_cb(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves*/) {
  scr_http_client_set_timeout(c, ms);
  if (scr_exc_pending()) {
    scr_closure_release(cb);
    return;
  }
  scr_http_client_on_timeout(c, cb, false);
}

/* destroy(): tears the connection down NOW. A destroy after the response
 * completed is a quiet no-op past the socket close (Node: just 'close');
 * before it, the teardown surfaces as 'socket hang up' — both flow
 * through the closed hook below. */
void scr_http_client_destroy(ScrHttpClientReq *c) {
  if (c->destroyed) return;
  c->destroyed = true;
  /* a socket already back in the agent's pool belongs to the agent */
  if (c->sock && !c->sock_pooled) scr_net_sock_destroy(c->sock);
}

/* Node's write_(): a write after end() on a message that still has its
 * socket answers ERR_STREAM_WRITE_AFTER_END, whose 'error' is uncaught when
 * the caller has no listener. */
static void scr_http_client_emit_write_after_end(struct ScrHttpClientReq *c) {
  /* Node's deferred error: a message destroyed before the deferred call runs
   * reports to the write callback only (the default callback is a noop, so
   * nothing is emitted), and a settled message has no listeners left. */
  if (c->destroyed || c->close_emitted) return;
  ScrStr *text = scr_str_new("write after end", 15);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
  scr_error_set_code(err, "ERR_STREAM_WRITE_AFTER_END");
  ScrError *saved = scr_event_error_payload;
  scr_event_error_payload = err;
  c->had_error = true;
  scr_net_fire_err(&c->err_ls, text);
  scr_event_error_payload = saved;
  scr_error_release(err);
  scr_str_release(text);
}

static void scr_http_client_emit_destroy_error(ScrHttpClientReq *c) {
  if (c->close_emitted) return;
  scr_http_client_error(c, c->destroy_error->message);
  if (!scr_exc_pending()) scr_http_client_queue_close(c);
}

/* request.maxHeadersCount: Node's ordinary writable property (null until
 * assigned, any value accepted). The response parser's header-line budget
 * is derived from it when a socket is assigned. +1 for the getter. */
ScrDyn *scr_http_client_max_headers_count_get(ScrHttpClientReq *c) {
  return c->max_headers_count != NULL ? scr_dyn_retain(c->max_headers_count)
                                      : scr_dyn_new_null();
}

void scr_http_client_max_headers_count_set(ScrHttpClientReq *c, const ScrDyn *value /*borrowed*/) {
  scr_dyn_release(c->max_headers_count);
  c->max_headers_count = scr_dyn_retain((ScrDyn *)value);
}

/* http.request({ maxHeaderSize }): the response head's size bound. */
void scr_http_client_max_header_size(ScrHttpClientReq *c, double value) {
  if (!scr_http_max_header_size_valid(value)) {
    /* Node throws before dialing: the request goes away without events */
    c->had_error = true;
    scr_http_client_destroy(c);
    return;
  }
  c->max_header_size = (size_t)value;
  if (c->conn != NULL) {
    c->conn->max_header_size = c->max_header_size;
    c->conn->max_header_pairs = scr_http_header_pair_limit(c->max_headers_count);
  }
}

/* req.destroy(err): tears the request down like destroy() and reports
 * `err` (borrowed) as its 'error'. */
void scr_http_client_destroy_error(ScrHttpClientReq *c, ScrError *err) {
  if (c->destroyed || c->close_emitted) return;
  if (c->destroy_error == NULL) c->destroy_error = scr_error_retain(err);
  if (c->sock == NULL) {
    /* not dialed yet: nothing will tear down, so report it from the queue */
    c->destroyed = true;
    c->response_done = true;
    scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_DESTROY_ERROR, scr_http_client_retain(c));
    return;
  }
  scr_http_client_destroy(c);
}

static void *scr_http_ptr_keep_v(void *p) { return p; }
static void scr_http_ptr_drop_v(void *p) { (void)p; }

/* signal.reason (+1, NULL when absent). */
static ScrDyn *scr_http_signal_reason(ScrDyn *signal) {
  if (signal->kind == SCR_DYN_OBJ) {
    ScrDyn *v = scr_dyn_obj_get(signal, "reason", 6);
    return v ? scr_dyn_retain(v) : NULL;
  }
  ScrStr *key = scr_str_new("reason", 6);
  ScrDyn *reason = scr_dyn_handle_key_get(signal, key);
  scr_str_release(key);
  return reason;
}

/* The options.signal listener: caps[0] the request (a plain pointer the
 * request clears when it settles), caps[1] the signal. */
static ScrDyn *scr_http_client_abort_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrHttpClientReq *c = scr_box_get_ref(clo->caps[0]);
  if (c != NULL) {
    ScrDyn *signal = scr_box_get_ref(clo->caps[1]); /* +1 */
    ScrDyn *reason = scr_http_signal_reason(signal);
    ScrError *e = scr_error_abort(reason);
    if (reason) scr_dyn_release(reason);
    scr_dyn_release(signal);
    scr_http_client_retain(c);
    scr_http_client_destroy_error(c, e);
    scr_http_client_release(c);
    scr_error_release(e);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static void *scr_http_dyn_retain_v(void *p) { return p ? scr_dyn_retain(p) : NULL; }
static void scr_http_dyn_release_v(void *p) { scr_dyn_release(p); }

/* The signal's `aborted` value (+1), or NULL with Node's
 * ERR_INVALID_ARG_TYPE pending when the value is not an AbortSignal
 * (validateAbortSignal: an object with an `aborted` property). */
static ScrDyn *scr_http_signal_aborted(const ScrDyn *signal) {
  ScrDyn *aborted_value = NULL;
  if (signal->kind == SCR_DYN_OBJ) {
    ScrDyn *v = scr_dyn_obj_get(signal, "aborted", 7);
    if (v) aborted_value = scr_dyn_retain(v);
  } else if (signal->kind == SCR_DYN_HANDLE) {
    ScrStr *key = scr_str_new("aborted", 7);
    aborted_value = scr_dyn_handle_key_get(signal, key);
    scr_str_release(key);
    if (aborted_value && aborted_value->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(aborted_value);
      aborted_value = NULL;
    }
  }
  if (aborted_value == NULL) scr_dyn_arg_type_fail("signal", "an instance of AbortSignal", signal);
  return aborted_value;
}

/* http.request's `signal` option before the request is built: Node's
 * ClientRequest constructor validates a truthy signal before it dials, so
 * a value that is not an AbortSignal throws ERR_INVALID_ARG_TYPE and no
 * request exists. Borrows the signal. */
void scr_http_client_signal_check(const ScrDyn *signal) {
  if (signal == NULL || !scr_dyn_truthy(signal)) return;
  ScrDyn *aborted_value = scr_http_signal_aborted(signal);
  if (aborted_value != NULL) scr_dyn_release(aborted_value);
}

/* http.request's `signal` option: an aborted signal destroys the request
 * with Node's AbortError now; otherwise the abort event does, until the
 * request closes. A falsy signal is ignored; anything else that is not an
 * AbortSignal throws ERR_INVALID_ARG_TYPE. Borrows the signal. */
void scr_http_client_add_abort_signal(ScrHttpClientReq *c, ScrDyn *signal,
                                      ScrDyn *(*add)(ScrDyn *signal, ScrDyn *listener)) {
  if (signal == NULL || !scr_dyn_truthy(signal)) return;
  ScrDyn *aborted_value = scr_http_signal_aborted(signal);
  if (aborted_value == NULL) return;
  bool aborted = scr_dyn_truthy(aborted_value);
  scr_dyn_release(aborted_value);
  if (aborted) {
    ScrDyn *reason = scr_http_signal_reason(signal);
    ScrError *e = scr_error_abort(reason);
    if (reason) scr_dyn_release(reason);
    scr_http_client_destroy_error(c, e);
    scr_error_release(e);
    return;
  }
  ScrClosure *clo = scr_closure_new((void *)&scr_http_client_abort_thunk, 2);
  clo->caps[0] = scr_box_new_obj(&scr_http_ptr_keep_v, &scr_http_ptr_drop_v, NULL);
  scr_box_set_ref(clo->caps[0], c);
  clo->caps[1] = scr_box_new_obj(&scr_http_dyn_retain_v, &scr_http_dyn_release_v, NULL);
  scr_box_set_ref(clo->caps[1], scr_dyn_retain(signal));
  ScrDyn *listener = scr_dyn_new_func(clo, &scr_http_client_abort_thunk, 0, "()", "onAbort");
  ScrDyn *dispose = add(signal, listener);
  scr_dyn_release(listener);
  if (dispose == NULL) return; /* exception pending */
  c->abort_listener = clo;
  c->abort_dispose = dispose;
}

void scr_http_client_abort(ScrHttpClientReq *c) {
  if (c->aborted) return;
  c->aborted = true;
  bool early_or_complete = !c->socket_emitted || c->response_done;
  /* A request whose socket was already handed to JS emits abort before
   * teardown; an early abort reports close first. The queued emits keep
   * both paths off the caller's stack. */
  if (!early_or_complete)
    scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_ABORT, scr_http_client_retain(c));
  scr_http_client_destroy(c);
  if (early_or_complete) {
    scr_http_client_queue_close(c);
    scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_ABORT, scr_http_client_retain(c));
  }
}

bool scr_http_client_aborted(ScrHttpClientReq *c) { return c->aborted; }

bool scr_http_client_destroyed(ScrHttpClientReq *c) {
  /* Node marks the request destroyed as the socket is handed back to the
   * agent (responseKeepAlive) — the pooled state — and when it closes. */
  return c->destroyed || c->close_emitted || c->sock_pooled;
}

void scr_http_client_on_response(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn, bool once) {
  if (c->close_emitted || c->response_started) {
    /* the event is past (or the handle settled): never fires */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->resp_ls, cb, (void *)fn, once);
}

void scr_http_client_on_socket(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once) {
  if (c->socket_emitted || c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->socket_ls, cb, (void *)fn, once);
}

void scr_http_client_on_finish(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->writable_finished || c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->finish_ls, cb, NULL, once);
}

void scr_http_client_on_continue(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->close_emitted || c->response_started) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->continue_ls, cb, NULL, once);
}

/* request.on('information', (info) => ...): `fn` receives the listener and
 * the interim response's parsed head (+1) and builds Node's event object
 * from it; the fires live with the lowering that registers them, so a
 * program without such a listener links none of that. */
void scr_http_client_on_information(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn,
                                    bool once) {
  if (c->close_emitted || c->response_started) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->info_ls, cb, (void *)fn, once);
}

void scr_http_client_on_abort(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->abort_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->abort_ls, cb, NULL, once);
}

void scr_http_client_on_error(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->err_ls, cb, (void *)fn, once);
}

void scr_http_client_on_upgrade(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once) {
  if (c->close_emitted || c->response_started) {
    /* the exchange already resolved (a 101 fired or a response landed) */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->upgrade_ls, cb, (void *)fn, once);
}

/* request.on('connect', (res, socket, head) => ...): the response to a
 * CONNECT request hands the socket over, whatever its status. */
void scr_http_client_on_connect(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once) {
  if (c->close_emitted || c->response_started) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->connect_ls, cb, (void *)fn, once);
}

void scr_http_client_on_timeout(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->timeout_ls, cb, NULL, once);
}

void scr_http_client_on_close(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->close_ls, cb, NULL, once);
}

/* ── response parsing (the conn's client mode) ───────────────────────── */

/* Whether a 101 response switches protocols. Node's parser decides it from
 * the head, as for a request: an Upgrade header together with a Connection
 * header that names it. A 101 without them is an ordinary final response. */
static bool scr_http_client_response_upgrades(const ScrHttpReq *res) {
  bool has_upgrade_hdr = false;
  bool conn_upgrade_token = false;
  for (size_t i = 0; i < res->nheaders; i++) {
    if (scr_http_name_is(res->hnames[i], "upgrade")) has_upgrade_hdr = true;
    else if (scr_http_name_is(res->hnames[i], "connection") &&
             scr_http_header_has_token(res->hvalues[i], "upgrade")) conn_upgrade_token = true;
  }
  return has_upgrade_hdr && conn_upgrade_token;
}

/* Parses one complete response HEAD sitting at buf[0..head_len):
 * "HTTP/1.x SP status SP reason CRLF" then headers. Returns false on
 * malformed input (the caller hangs up). */
static bool scr_http_client_parse_head(ScrHttpConn *conn, size_t head_len, ScrHttpParseError *err) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return false;
  /* Node reads request.maxHeadersCount when it sets up the socket's parser;
   * this runtime dials inside http.request(), so the head's own parse takes
   * the budget instead — the assignment that follows the constructor lands
   * before any response byte, as it does in Node's deferred dial. */
  conn->max_header_pairs = scr_http_header_pair_limit(c->max_headers_count);
  const char *buf = conn->buf;
  const char *line_end = memchr(buf, '\r', head_len);
  if (!line_end || line_end + 1 >= buf + head_len || line_end[1] != '\n') return false;
  const char *sp1 = memchr(buf, ' ', (size_t)(line_end - buf));
  if (!sp1) return false;
  size_t verlen = (size_t)(sp1 - buf);
  if (verlen != 8 || memcmp(buf, "HTTP/", 5) != 0) return false;
  const char *st = sp1 + 1;
  int status = 0;
  int digits = 0;
  while (st < line_end && *st >= '0' && *st <= '9' && digits < 3) {
    status = status * 10 + (*st - '0');
    st++;
    digits++;
  }
  if (digits != 3) return false;

  ScrHttpReq *res = scr_cyc_alloc(sizeof *res, &scr_http_req_cyc_type);
  if (!res) scr_http_oom();
  res->rc = 1;
  res->als = scr_als_capture();
  res->status = status;
  res->sock = scr_net_sock_retain(conn->sock);
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  res->method = scr_str_new("", 0);
  res->url = scr_str_new("", 0); /* Node: res.url is "" on client responses */
  res->http10 = !(buf[5] == '1' && buf[7] == '1');
  res->version[0] = buf[5];
  res->version[1] = buf[7];
  {
    /* the reason phrase — res.statusMessage ("" when absent, Node) */
    const char *reason = st;
    if (reason < line_end && *reason == ' ') reason++;
    res->status_msg = scr_str_new(reason, (size_t)(line_end - reason));
  }

  /* header lines until the blank line. request.maxHeadersCount is the
   * CLIENT's cap only through truncation: Node's parserOnHeadersComplete
   * stops at parser.maxHeaderPairs entries (two per line) and the rest of
   * the head parses on, unread — no error, unlike the server's 431. */
  const char *p = line_end + 2;
  const char *end = buf + head_len;
  bool ok = true;
  size_t header_size = res->status_msg->len;
  while (p < end) {
    const char *eol = memchr(p, '\r', (size_t)(end - p));
    if (!eol || eol + 1 >= end || eol[1] != '\n') {
      ok = false;
      break;
    }
    if (eol == p) break; /* the blank line */
    const char *colon = memchr(p, ':', (size_t)(eol - p));
    if (!colon || colon == p) {
      ok = false;
      break;
    }
    const char *v = colon + 1;
    while (v < eol && (*v == ' ' || *v == '\t')) v++;
    const char *ve = eol;
    while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
    header_size += (size_t)(colon - p) + (size_t)(ve - v);
    /* Node's parser keeps consuming the line past the limit: rawHeaders
     * holds it, and Content-Length or Transfer-Encoding after the cutoff
     * still frames the body. Only the headers snapshot stops. */
    if (!res->headers_truncated && conn->max_header_pairs != 0 &&
        res->nheaders >= conn->max_header_pairs) {
      res->headers_truncated = true;
      res->nheaders_visible = res->nheaders;
    }
    scr_http_req_add_header(res, p, (size_t)(colon - p), v, (size_t)(ve - v));
    p = eol + 2;
  }
  if (!ok || header_size >= scr_http_conn_header_limit(conn)) {
    conn->header_overflow = ok;
    scr_http_req_release(res);
    return false;
  }
  conn->head_bytes = head_len;
  conn->trailer_bytes = 0;
  conn->trailer_fields = 0;

  /* Node's parserOnIncomingClient treats the response to a CONNECT request
   * as an upgrade whatever its status, before it looks for an
   * informational one: the tunnel starts after this head. */
  bool connect = c->method->len == 7 && memcmp(c->method->data, "CONNECT", 7) == 0;

  /*
   * Informational responses do not settle the request: Node emits
   * 'continue' for a 100, then 'information' for every 1xx, and keeps
   * parsing until the final response. 101 is a final response: the
   * upgrade case below, or an ordinary one.
   */
  if (!connect && status >= 100 && status < 200 && status != 101) {
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    /* a listener may destroy the request: the handle outlives its fires */
    scr_http_client_retain(c);
    if (status == 100) scr_net_fire0(&c->continue_ls);
    if (c->info_ls.n > 0 && !scr_exc_pending()) {
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&c->info_ls, &snap);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) ((ScrHttpRespFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(res));
        scr_closure_release(snap[i].cb);
      }
      free(snap);
    }
    scr_http_client_release(c);
    scr_http_req_release(res);
    return true;
  }

  /* framing: HEAD requests and 204/304 responses have NO body; a
   * Transfer-Encoding ending in chunked is chunked, another one or no
   * framing header means EOF-delimited */
  bool chunked = false;
  long long content_length = -1;
  if (!scr_http_framing_check(res->hnames, res->hvalues, res->nheaders, false, &chunked,
                              &content_length, err)) {
    scr_http_req_release(res);
    return false;
  }
  bool head_req = c->method->len == 4 && memcmp(c->method->data, "HEAD", 4) == 0;
  /* a 101 that is not an upgrade (below) ends at its head, whatever
   * framing it declares: to Node's parser what follows a 101 is another
   * protocol */
  bool no_body = head_req || status == 204 || status == 304 || status == 101;

  /* 101 Switching Protocols with the upgrade headers: 'upgrade' fires
   * INSTEAD of 'response' with (res, socket, head) — the parser steps
   * aside and the raw socket is the listener's (the server-side handover,
   * mirrored). With no listener Node destroys the connection and the
   * request closes without a response or an error; so does this slice.
   * The response to a CONNECT request, whatever its status, takes the
   * same path as 'connect'. */
  if (connect || (status == 101 && scr_http_client_response_upgrades(res))) {
    ScrNetLs *handover = connect ? &c->connect_ls : &c->upgrade_ls;
    c->handed_over = true;
    conn->client_resp_started = true;
    c->response_started = true;
    c->response_done = true; /* the exchange settled: no timeout/hang-up paths */
    c->res = scr_http_req_retain(res);
    /* Node takes the socket out of the agent before the handover: the
     * handed-over socket is the listener's, so agent.sockets and
     * totalSocketCount do not name it inside the handler and its maxSockets
     * slot is already free for the queued requests. */
    scr_http_conn_uncount(conn);
    scr_http_client_agent_detach(c);
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    if (handover->n == 0) {
      scr_http_req_release(res);
      conn->len = 0;
      /* Node destroys the socket, and its close listener then closes the
       * request: 'close' and nothing else, for a CONNECT response and for
       * an upgrade alike. response_done keeps the socket's teardown from
       * settling the request, so its 'close' queues here */
      scr_http_client_queue_close(c);
      scr_net_sock_destroy(conn->sock);
      return true;
    }
    ScrBytes *head = scr_bytes_new(SCR_BYTES_U8, (double)conn->len);
    head->is_buffer = true; /* the upgrade head is a Buffer */
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(handover, &snap);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(res),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(res);
    /* The REQUEST handle's exchange is over: break the ctx→client edge
     * (the parser's native hooks are cleared, so the socket's 'closed'
     * would never break it — the cycle story) and settle 'close' through
     * the queue, Node's req 'close' after an upgrade. The handed-over
     * SOCKET lives on through its own refs. */
    conn->client = NULL;
    scr_http_client_queue_close(c);
    scr_http_client_release(c);
    return true;
  }

  conn->req = res; /* conn's +1 */
  conn->client_resp_started = true;
  c->response_started = true;
  c->res = scr_http_req_retain(res);

  /* consume the head bytes */
  memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
  conn->len -= head_len;

  if (no_body) {
    conn->state = SCR_HTTP_HEAD;
  } else if (chunked) {
    conn->state = SCR_HTTP_CHUNK_SIZE;
  } else if (content_length > 0) {
    conn->state = SCR_HTTP_BODY_CL;
    conn->body_remaining = (size_t)content_length;
  } else if (content_length == 0) {
    conn->state = SCR_HTTP_HEAD;
  } else {
    conn->state = SCR_HTTP_BODY_EOF;
  }

  scr_http_cli_dc_response_finish(c, res);

  /* 'response' fires NOW (macrotask, main stack — Node emits it from the
   * socket's data path too) */
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&c->resp_ls, &snap);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrHttpRespFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(res));
    scr_closure_release(snap[i].cb);
  }
  free(snap);
  if (scr_exc_pending()) return true;

  if (conn->state == SCR_HTTP_HEAD) {
    /* bodiless response: 'end' + teardown immediately */
    scr_http_conn_body_done(conn);
  }
  return true;
}

/* The response completed: 'end' on the response, then the exchange tears
 * down — the socket closes (no pooling) and the deferred closes queue in
 * Node's order (req 'close' before res 'close'). */
static void scr_http_client_response_done(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  ScrHttpReq *res = conn->req;
  if (!c || c->response_done) return;
  c->response_done = true;
  /* the response's reuse verdict, read before the response detaches:
   * -2 = the connection closes, -1 = reusable with no Keep-Alive timeout
   * hint, otherwise the hint in milliseconds */
  double keep_alive_hint = res != NULL ? scr_http_response_keep_alive(res, c) : -2;
  if (res) {
    res->received = true;
    scr_http_req_retain(res);
    scr_http_req_finish(res, true); /* fires 'end' */
  }
  /* Node's order: the REQUEST's 'close' precedes the response's. A held
   * body defers 'end' — and both closes follow it, so the drain that fires
   * 'end' queues them. */
  /* A message destroyed or already closed never parks: there is no drain
   * left to fire its 'end', and the parked client reference would outlive
   * the exchange (a paused response destroyed on a keep-alive agent). */
  if (res != NULL && res->end_pending && !res->destroyed && !res->local_destroy &&
      !res->close_emitted) {
    res->close_after_end = true;
    res->close_client = scr_http_client_retain(c);
  } else {
    scr_http_client_queue_close(c);
  }
  if (res) {
    if (!res->close_after_end) scr_http_queue_req_close(res);
    scr_http_req_release(res);
    /* drop the conn's ref NOW: the response outlives the exchange only
     * through user refs / c->res — a retained conn->req would cycle
     * (res→sock→ctx→res) past every settle */
    conn->req = NULL;
    scr_http_req_release(res);
  }
  /* a keepAlive agent takes the socket back; otherwise it closes quietly */
  if (c->sock && !scr_http_client_pool(conn, c, keep_alive_hint)) scr_net_sock_destroy(c->sock);
}

/* Premature teardown classification, shared by eof/closed/error:
 * before any response head → 'socket hang up' on the REQUEST; mid-body →
 * 'aborted' on the RESPONSE (the request just closes) — both orders
 * oracle-pinned. */
/* An incomplete client response that will never complete: 'aborted' and
 * 'close' queue on it, its body never ends, and the conn drops its
 * reference so the res→sock→ctx→res cycle breaks. */
static void scr_http_client_settle_response(ScrHttpConn *conn) {
  ScrHttpReq *res = conn->req;
  if (res == NULL) return;
  /* HTTP/1 response: 'aborted' now; the body iterator is settled with the
   * destroy error by finish() below, not completed (an h2 reset completes
   * the compat request's bridge instead, see scr_http_h2_req_aborted). */
  scr_http_req_fire_aborted(res);
  if (!res->destroyed) scr_http_queue_req_aborted(res);
  scr_http_queue_req_close(res);
  /* Node's destroy() state: destroyed reads true from the moment the
   * response is settled, including inside the iterator's rejection. */
  res->destroyed = true;
  scr_http_req_finish(res, false); /* body never completes */
  conn->req = NULL;
  scr_http_req_release(res);
}

static void scr_http_client_premature(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  if (!c || c->response_done || c->close_emitted) return;
  c->response_done = true; /* the exchange is over, one way or another */
  if (!c->response_started) {
    if (!c->had_error && (!c->aborted || c->socket_emitted)) {
      ScrStr *msg = scr_str_new("socket hang up", 14);
      scr_http_client_error(c, msg);
      scr_str_release(msg);
      if (scr_exc_pending()) return;
    }
    scr_http_client_queue_close(c);
  } else {
    /* An incomplete client response fires 'aborted' before 'close'. A
     * caller-initiated response.destroy() does not emit an 'error'; a
     * premature peer close still does. */
    scr_http_client_queue_close(c);
    scr_http_client_settle_response(conn);
  }
}

static void scr_http_client_eof(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  if (conn->pool_agent != NULL) {
    /* the server closed an idle pooled connection */
    scr_net_sock_destroy(conn->sock);
    return;
  }
  if (!c) return;
  if (conn->state == SCR_HTTP_BODY_EOF && c->response_started && !c->response_done) {
    /* EOF-delimited body: this IS completion */
    scr_http_conn_body_done(conn);
    return;
  }
  scr_http_client_premature(conn);
}

/* Detach a client from its agent (the socket died, or the handle
 * settled): the entry leaves the lists BEFORE the socket's own 'close'
 * listeners run — Node's agent removes its socket first too, so
 * agent.sockets no longer names it inside a user 'close' handler. */
static void scr_http_client_agent_detach(ScrHttpClientReq *c) {
  if (!c->agent) return;
  struct ScrHttpAgent *ag = c->agent;
  c->agent = NULL;
  scr_http_agent_client_done(ag, c); /* frees the slot; may dial the next */
  scr_http_agent_release_p(ag);
}

static void scr_http_client_closed(ScrHttpConn *conn) {
  scr_http_conn_uncount(conn);
  if (conn->pool_agent != NULL) scr_http_agent_free_remove(conn->pool_agent, conn, true);
  ScrHttpClientReq *c = conn->client;
  if (!c) return;
  scr_http_client_agent_detach(c);
  /* The socket is gone: a response whose body completed with bytes still
   * held closes now, Node's socket-teardown close (the drain that would
   * have queued it after 'end' is moot). Node's order: the request's
   * 'close' precedes the response's. */
  if (c->response_done && c->res != NULL && !c->res->close_emitted && !c->res->destroyed) {
    c->res->close_after_end = false;
    if (c->res->close_client != NULL) {
      scr_http_client_release(c->res->close_client);
      c->res->close_client = NULL;
    }
    scr_http_client_queue_close(c);
    scr_http_queue_req_close(c->res);
  }
  scr_http_client_premature(conn);
  /* the connection is gone: break the ctx→client edge (the client stays
   * alive through user refs / the queue until its 'close' settles) */
  conn->client = NULL;
  scr_http_client_release(c);
}

static bool scr_http_client_sock_err(ScrHttpConn *conn, ScrStr *msg) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return true;
  if (c->response_done || c->close_emitted || (c->aborted && !c->socket_emitted)) return true; /* teardown noise */
  if (!c->response_started) {
    /* connect/read failure before any response: the socket's message IS
     * Node's ('connect ECONNREFUSED ip:port') — fire it on the request */
    c->response_done = true;
    scr_http_client_error(c, msg);
    if (!scr_exc_pending()) scr_http_client_queue_close(c);
  } else {
    scr_http_client_premature(conn);
  }
  return true;
}

/* Header-cap overflow / malformed response head: Node surfaces a parse
 * error on the request; this slice hangs up with the same teardown shape
 * ('socket hang up' when nothing parsed yet). */
static void scr_http_client_head_overflow(ScrHttpConn *conn) {
  conn->len = 0;
  ScrHttpClientReq *c = conn->client;
  if (conn->header_overflow && c != NULL && !c->response_done && !c->close_emitted) {
    /* Node's parser error for a head over maxHeaderSize or the field
     * bound: code HPE_HEADER_OVERFLOW on the request. */
    c->response_done = true;
    ScrStr *msg = scr_str_new("Parse Error: Header overflow", 28);
    scr_http_client_error(c, msg);
    scr_str_release(msg);
    /* a trailer overflow ends a response already in progress: settle it
     * now, since the exchange no longer reaches the premature-close path */
    scr_http_client_settle_response(conn);
    if (scr_exc_pending()) return;
    scr_http_client_queue_close(c);
  } else {
    scr_http_client_premature(conn);
  }
  if (conn->client && conn->client->sock) scr_net_sock_destroy(conn->client->sock);
}

/* A response that fails the parser's checks: the request errors with
 * "Parse Error: <reason>" and the parser's code, and the socket is
 * destroyed, as in Node. */
static void scr_http_client_parse_error(ScrHttpConn *conn, const ScrHttpParseError *err) {
  conn->len = 0;
  /* held across the error emit and the settle, which can detach the
   * request from the connection */
  ScrNetSocket *sock = scr_net_sock_retain(conn->sock);
  ScrHttpClientReq *c = conn->client;
  if (c != NULL && !c->response_done && !c->close_emitted) {
    c->response_done = true;
    char text[160];
    int n = snprintf(text, sizeof text, "Parse Error: %s", err->reason);
    ScrStr *msg = scr_str_new(text, (size_t)n);
    ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
    scr_error_set_code(e, err->code);
    ScrError *saved = scr_event_error_payload;
    scr_event_error_payload = c->destroy_error != NULL ? saved : e;
    scr_http_client_error(c, msg);
    scr_event_error_payload = saved;
    scr_error_release(e);
    scr_str_release(msg);
    scr_http_client_settle_response(conn);
    if (!scr_exc_pending()) scr_http_client_queue_close(c);
  } else {
    scr_http_client_premature(conn);
  }
  scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

/* The client socket's idle timeout: 'timeout' on the request handle
 * (never destroys anything — Node; the caller destroys). */
static void scr_http_client_sock_timeout(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->pool_agent != NULL) {
    /* an idle pooled socket timed out: the agent destroys it */
    scr_net_sock_destroy(conn->sock);
    return;
  }
  ScrHttpClientReq *c = conn->client;
  if (!c || c->response_done || c->close_emitted) return;
  scr_net_fire0(&c->timeout_ls);
}

static void scr_http_client_sock_established(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  ScrHttpClientReq *c = conn->client;
  if (!c) return;
  c->tunnel_pending = false; /* the CONNECT reply is in: bytes flow now */
  c->sock_ready = true;
  /* a dial that never runs the 'socket' emit (a socket-path connect, a
   * transport that establishes on its own) still flushes what the message
   * held for it — unless the message is corked, where the uncork releases
   * it (flushing here would run a corked chunk's callback early) */
  if (c->corked == 0 && (c->cork_len != 0 || c->held_head != NULL))
    scr_http_client_cork_flush(c);
  /* the message ended while the tunnel was pending: the terminating chunk
   * and the trailers follow the body the flush just released */
  if (c->chunk_end_owed) {
    c->chunk_end_owed = false;
    if (c->sock != NULL && !c->destroyed && !c->close_emitted && !scr_exc_pending())
      scr_http_send_chunk_end(c->sock, &c->trailers);
  }
  /* the upload held for the tunnel can drain now */
  scr_http_client_maybe_drain(c, true);
  scr_http_client_queue_finish(c);
}

static void scr_http_client_conn_free(ScrHttpConn *conn) {
  scr_http_conn_uncount(conn);
  if (conn->pool_agent != NULL) scr_http_agent_free_remove(conn->pool_agent, conn, false);
  if (conn->req) {
    scr_http_req_finish(conn->req, false);
    scr_http_req_release(conn->req);
    conn->req = NULL;
  }
  if (conn->client) {
    ScrHttpClientReq *c = conn->client;
    conn->client = NULL;
    scr_http_client_release(c);
  }
  free(conn->buf);
  free(conn->field_spans);
  free(conn);
}

/* ── http.request / http.get ─────────────────────────────────────────── */

/* +1: the method with ASCII lower-case letters upper-cased, as Node's
 * ClientRequest sends and reports it. */
static ScrStr *scr_http_method_upper(ScrStr *method /*borrowed*/) {
  size_t i = 0;
  while (i < method->len && !(method->data[i] >= 'a' && method->data[i] <= 'z')) i++;
  if (i == method->len) return scr_str_retain(method);
  ScrStr *upper = scr_str_new(method->data, method->len);
  for (; i < upper->len; i++)
    if (upper->data[i] >= 'a' && upper->data[i] <= 'z') upper->data[i] = (char)(upper->data[i] - 'a' + 'A');
  return upper;
}

/* ClientRequest's path check: characters outside U+0021..U+00FF throw
 * ERR_UNESCAPED_CHARACTERS. In UTF-8, U+0080..U+00FF are the C2/C3 lead
 * bytes. */
static bool scr_http_request_path_valid(const ScrStr *path /*borrowed*/) {
  for (size_t i = 0; i < path->len; i++) {
    unsigned char ch = (unsigned char)path->data[i];
    if (ch >= 0x21 && ch < 0x80) continue;
    if (ch == 0xc2 || ch == 0xc3) {
      i++;
      continue;
    }
    static const char msg[] = "Request path contains unescaped characters";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_UNESCAPED_CHARACTERS");
    return false;
  }
  return true;
}

/* The ClientRequest constructor's checks that come before any socket
 * exists, in Node's order: the path (ERR_UNESCAPED_CHARACTERS), then the
 * method token (RFC 9110 tchar, at least one; ERR_INVALID_HTTP_TOKEN with
 * the raw method text inside the quotes), then setHeader's checks on each
 * header of the options (a name that is not a token is
 * ERR_INVALID_HTTP_TOKEN, a value outside header content is
 * ERR_INVALID_CHAR), then the same value check on the Host header Node
 * derives from the host option when the options name none. `header_pairs`
 * is NULL when the headers are not an options record to check: fetch()
 * validates its own header list, whose values are byte strings; `host` is
 * NULL when no Host header derives from an option. False with the
 * exception pending. */
/* A pair name carrying the array marker — a leading NUL, which no header
 * name may contain — is Node's array-valued request header (the lowering's
 * convention, needed even for a one-element array: the wire is one line, but
 * getHeader(s) must answer the array). Answers the name without the marker
 * (+1), or NULL when unmarked. A name that is exactly one NUL is not a
 * marked name: scr_http_request_checks reads it as the lowering's sentinel
 * for a literal name Node rejects, before this runs. */
static ScrStr *scr_http_pairs_array_name(const ScrStr *raw) {
  if (raw->len == 0 || raw->data[0] != '\0') return NULL;
  return scr_str_new(raw->data + 1, raw->len - 1);
}

/* A marked pair whose value is a lone NUL stands for an array-valued header
 * with no elements: the wire carries no line, but getHeader(s) answer []. A
 * header value can never hold a NUL (it is ERR_INVALID_CHAR), so the value
 * cannot collide with a real one. */
static bool scr_http_pairs_empty_array(const ScrStr *value) {
  return value->len == 1 && value->data[0] == '\0';
}

static bool scr_http_request_checks(const ScrStr *host /*borrowed, nullable*/,
                                    const ScrStr *path /*borrowed*/, const ScrStr *method /*borrowed*/,
                                    ScrArr *header_pairs /*borrowed, nullable*/) {
  if (!scr_http_request_path_valid(path)) return false;
  bool method_ok = method->len > 0;
  for (size_t i = 0; i < method->len && method_ok; i++) {
    unsigned char ch = (unsigned char)method->data[i];
    method_ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                (ch >= '0' && ch <= '9') ||
                (ch != 0 && strchr("!#$%&'*+-.^_`|~", ch) != NULL);
  }
  if (!method_ok) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Method must be a valid HTTP token [\"");
    scr_jb_write(&b, method->data, method->len);
    scr_jb_puts(&b, "\"]");
    ScrStr *msg = scr_jb_finish(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_HTTP_TOKEN");
    scr_str_release(msg);
    return false;
  }
  bool names_host = false;
  size_t npairs = header_pairs != NULL ? (size_t)scr_arr_len(header_pairs) : 0;
  for (size_t i = 0; i + 1 < npairs; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
    /* A lone NUL name is the lowering's sentinel for a literal header name
     * Node rejects: it cannot travel as a pair name, because a leading NUL
     * is this array's marker. The value is that name, quoted in Node's
     * error. Checking at this entry's turn keeps earlier entries' own errors
     * first, as Node's setHeader loop does; nothing is stored or sent. */
    if (name->len == 1 && name->data[0] == '\0') {
      scr_http_throw_invalid_header_name(value, NULL);
      scr_str_release(name);
      scr_str_release(value);
      return false;
    }
    ScrStr *array_name = scr_http_pairs_array_name(name);
    bool empty_array = array_name != NULL && scr_http_pairs_empty_array(value);
    if (array_name != NULL) {
      scr_str_release(name);
      name = array_name;
    }
    bool valid = scr_http_header_name_valid(name);
    if (valid && !empty_array && !scr_http_header_text_valid(value)) {
      scr_http_throw_invalid_header_char(name);
      valid = false;
    }
    names_host = names_host || scr_http_name_is(name, "host");
    scr_str_release(name);
    scr_str_release(value);
    if (!valid) return false;
  }
  if (host != NULL && !names_host && !scr_http_header_text_valid(host)) {
    ScrStr *name = scr_str_new("Host", 4);
    scr_http_throw_invalid_header_char(name);
    scr_str_release(name);
    return false;
  }
  return true;
}

/* ── the environment proxy's client side (Node 24) ───────────────────────
 * A plain-http request the module's proxy covers is dialed to the proxy and
 * carries the absolute URI, as Node sends it. https targets tunnel with
 * CONNECT, which this runtime does not model yet; they keep going through
 * their own connector until that lands. */

typedef struct {
  ScrStr *host; /* +1 */
  double port;
  ScrStr *auth; /* +1 or NULL: the proxy-authorization value */
} ScrHttpProxyTarget;

static ScrStr *scr_http_proxy_b64(const unsigned char *data, size_t len) {
  static const char alphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  char *out = malloc(len && len < SIZE_MAX ? ((len + 2) / 3) * 4 + 1 : 1);
  if (out == NULL) scr_http_oom();
  size_t at = 0;
  for (size_t i = 0; i < len; i += 3) {
    unsigned v = (unsigned)data[i] << 16;
    if (i + 1 < len) v |= (unsigned)data[i + 1] << 8;
    if (i + 2 < len) v |= data[i + 2];
    out[at++] = alphabet[(v >> 18) & 63];
    out[at++] = alphabet[(v >> 12) & 63];
    out[at++] = i + 1 < len ? alphabet[(v >> 6) & 63] : '=';
    out[at++] = i + 2 < len ? alphabet[v & 63] : '=';
  }
  ScrStr *answer = scr_str_new(out, at);
  free(out);
  return answer;
}

static bool scr_http_ci_at(const char *a, const char *b, size_t len) {
  for (size_t i = 0; i < len; i++)
    if (tolower((unsigned char)a[i]) != tolower((unsigned char)b[i])) return false;
  return true;
}

/* Node's noProxy matching for the forms this runtime models: `*`, a host, a
 * `.suffix`, a bare suffix, and `host:port`. */
static bool scr_http_no_proxy_matches(const ScrStr *list, const ScrStr *host, double port) {
  if (list == NULL) return false;
  size_t at = 0;
  while (at <= list->len) {
    size_t end = at;
    while (end < list->len && list->data[end] != ',') end++;
    size_t s = at, e = end;
    while (s < e && (list->data[s] == ' ' || list->data[s] == '\t')) s++;
    while (e > s && (list->data[e - 1] == ' ' || list->data[e - 1] == '\t')) e--;
    if (e > s) {
      const char *pat = list->data + s;
      size_t plen = e - s;
      if (plen == 1 && pat[0] == '*') return true;
      size_t hlen = plen;
      bool port_ok = true;
      size_t colon = SIZE_MAX;
      for (size_t i = 0; i < plen; i++)
        if (pat[i] == ':') colon = i;
      if (colon != SIZE_MAX && colon + 1 < plen) {
        bool digits = true;
        double want = 0;
        for (size_t i = colon + 1; i < plen; i++) {
          if (pat[i] < '0' || pat[i] > '9') {
            digits = false;
            break;
          }
          want = want * 10 + (pat[i] - '0');
        }
        if (digits) {
          hlen = colon;
          port_ok = want == port;
        }
      }
      if (port_ok) {
        if (plen > 1 && pat[0] == '.') {
          /* ".example.com": the apex and every subdomain */
          if (host->len == hlen - 1 && scr_http_ci_at(host->data, pat + 1, host->len))
            return true;
          if (host->len > hlen && scr_http_ci_at(host->data + host->len - hlen, pat, hlen))
            return true;
        } else if (plen > 2 && pat[0] == '*' && pat[1] == '.') {
          /* "*.example.com": the subdomains, not the apex */
          const char *suffix = pat + 1; /* ".example.com" */
          size_t suffix_len = hlen - 1;
          if (host->len > suffix_len &&
              scr_http_ci_at(host->data + host->len - suffix_len, suffix, suffix_len))
            return true;
        } else if (host->len == hlen && scr_http_ci_at(host->data, pat, hlen)) {
          /* a bare host names exactly that host */
          return true;
        }
      }
    }
    if (end >= list->len) break;
    at = end + 1;
  }
  return false;
}

/* Node's URL parsing decodes the proxy's userinfo before Basic auth. */
static ScrStr *scr_http_pct_decode(const char *p, size_t n) {
  char *out = malloc(n ? n : 1);
  if (out == NULL) scr_http_oom();
  size_t at = 0;
  for (size_t i = 0; i < n; i++) {
    if (p[i] == '%' && i + 2 < n && isxdigit((unsigned char)p[i + 1]) &&
        isxdigit((unsigned char)p[i + 2])) {
      int hi = isdigit((unsigned char)p[i + 1]) ? p[i + 1] - '0'
                                                : tolower((unsigned char)p[i + 1]) - 'a' + 10;
      int lo = isdigit((unsigned char)p[i + 2]) ? p[i + 2] - '0'
                                                : tolower((unsigned char)p[i + 2]) - 'a' + 10;
      out[at++] = (char)((hi << 4) | lo);
      i += 2;
    } else {
      out[at++] = p[i];
    }
  }
  ScrStr *answer = scr_str_new(out, at);
  free(out);
  return answer;
}

/* The module's proxy value for a scheme, when one is configured. */
static const ScrStr *scr_http_proxy_spec(bool secure) {
  scr_http_proxy_env_default();
  if (!scr_http_proxy_env.enabled) return NULL;
  return secure ? scr_http_proxy_env.https_proxy : scr_http_proxy_env.http_proxy;
}

/* A non-empty value that is not a URL at all: Node throws
 * ERR_PROXY_INVALID_CONFIG for it instead of going direct. */
static bool scr_http_proxy_spec_invalid(const ScrStr *spec) {
  if (spec == NULL || spec->len == 0) return false;
  for (size_t i = 0; i + 2 < spec->len; i++)
    if (spec->data[i] == ':' && spec->data[i + 1] == '/' && spec->data[i + 2] == '/') return false;
  return true;
}

/* The proxy as error text shows it: the configured URL with its userinfo
 * removed, so credentials never reach a message or a log. */
static ScrStr *scr_http_proxy_display(const ScrStr *spec) { /* +1, nullable */
  if (spec == NULL) return NULL;
  size_t scheme_end = SIZE_MAX;
  for (size_t i = 0; i + 2 < spec->len; i++)
    if (spec->data[i] == ':' && spec->data[i + 1] == '/' && spec->data[i + 2] == '/') {
      scheme_end = i + 3;
      break;
    }
  size_t path_at = spec->len;
  for (size_t i = scheme_end == SIZE_MAX ? 0 : scheme_end; i < spec->len; i++)
    if (spec->data[i] == '/') {
      path_at = i;
      break;
    }
  if (scheme_end == SIZE_MAX) return scr_str_retain((ScrStr *)spec);
  size_t at_sign = SIZE_MAX;
  for (size_t i = scheme_end; i < path_at; i++)
    if (spec->data[i] == '@') at_sign = i;
  if (at_sign == SIZE_MAX) return scr_str_retain((ScrStr *)spec);
  ScrHttpBuf out = {NULL, 0, 0};
  scr_http_buf_append(&out, spec->data, scheme_end);
  scr_http_buf_append(&out, spec->data + at_sign + 1, spec->len - at_sign - 1);
  ScrStr *answer = scr_str_new(out.data, out.len);
  free(out.data);
  return answer;
}

/* The configured value for ERR_PROXY_INVALID_CONFIG's message: credentials
 * replaced by "[redacted]", and Node's prefix when the value came from the
 * process environment rather than from a setGlobalProxyFromEnv call. */
static ScrStr *scr_http_proxy_invalid_text(const ScrStr *spec) { /* +1 */
  ScrStr *shown;
  size_t scheme_end = SIZE_MAX;
  for (size_t i = 0; i + 2 < spec->len; i++)
    if (spec->data[i] == ':' && spec->data[i + 1] == '/' && spec->data[i + 2] == '/') {
      scheme_end = i + 3;
      break;
    }
  size_t path_at = spec->len;
  for (size_t i = scheme_end == SIZE_MAX ? 0 : scheme_end; i < spec->len; i++)
    if (spec->data[i] == '/') {
      path_at = i;
      break;
    }
  size_t at_sign = SIZE_MAX;
  if (scheme_end != SIZE_MAX)
    for (size_t i = scheme_end; i < path_at; i++)
      if (spec->data[i] == '@') at_sign = i;
  if (at_sign == SIZE_MAX) {
    shown = scr_str_retain((ScrStr *)spec);
  } else {
    ScrHttpBuf out = {NULL, 0, 0};
    scr_http_buf_append(&out, spec->data, scheme_end);
    scr_http_buf_str(&out, "[redacted]");
    scr_http_buf_append(&out, spec->data + at_sign, spec->len - at_sign);
    shown = scr_str_new(out.data, out.len);
    free(out.data);
  }
  if (!scr_http_proxy_env.from_process) return shown;
  ScrHttpBuf prefixed = {NULL, 0, 0};
  scr_http_buf_str(&prefixed, "Invalid proxy URL: ");
  scr_http_buf_append(&prefixed, shown->data, shown->len);
  ScrStr *text = scr_str_new(prefixed.data, prefixed.len);
  free(prefixed.data);
  scr_str_release(shown);
  return text;
}

/* Whether the configured proxy applies to this target, and that it is one
 * this runtime can dial. A configured value that cannot be used fails closed
 * here (Node's ERR_PROXY_INVALID_CONFIG for a malformed value, a named
 * refusal for a scheme this runtime does not dial) — never a direct
 * connection. */
static bool scr_http_proxy_configured(bool secure, const ScrStr *host, double port) {
  const ScrStr *spec = scr_http_proxy_spec(secure);
  /* an empty value configures nothing: the request goes direct, as Node
   * treats an empty proxy variable */
  if (spec == NULL || spec->len == 0 ||
      scr_http_no_proxy_matches(scr_http_proxy_env.no_proxy, host, port))
    return false;
  if (scr_http_proxy_spec_invalid(spec)) {
    ScrStr *text = scr_http_proxy_invalid_text(spec);
    scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_PROXY_INVALID_CONFIG");
    scr_str_release(text);
    return false;
  }
  if (spec->len < 7 || memcmp(spec->data, "http://", 7) != 0) {
    static const char msg[] =
        "environment proxy URLs other than http:// are not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
    return false;
  }
  return true;
}

/* Whether the connection hostname is a plain host or a complete IPv6
 * literal on its own: no controls, whitespace, userinfo or path syntax can
 * reach the proxy's request line through it. */
static bool scr_http_host_literal_valid(const ScrStr *host) {
  if (host->len == 0) return false;
  if (host->data[0] == '[') {
    if (host->len < 3 || host->data[host->len - 1] != ']') return false;
    bool colon = false;
    for (size_t i = 1; i + 1 < host->len; i++) {
      unsigned char ch = (unsigned char)host->data[i];
      if (ch == ':') colon = true;
      else if (!(isxdigit(ch) || ch == '.' || ch == '%')) return false;
    }
    return colon;
  }
  for (size_t i = 0; i < host->len; i++) {
    unsigned char ch = (unsigned char)host->data[i];
    if (ch <= 0x20 || ch >= 0x7f) return false;
    if (ch == '/' || ch == '?' || ch == '#' || ch == '@' || ch == '[' || ch == ']' ||
        ch == '\\')
      return false;
  }
  return true;
}

/* A validated hostname in a request line or header: a bare IPv6 literal gets
 * its one pair of brackets, an already-bracketed one keeps them. */
static void scr_http_buf_host(ScrHttpBuf *b, const ScrStr *host) {
  bool bracketed = host->len > 1 && host->data[0] == '[' && host->data[host->len - 1] == ']';
  bool v6 = !bracketed && memchr(host->data, ':', host->len) != NULL;
  if (v6) scr_http_buf_str(b, "[");
  scr_http_buf_append(b, host->data, host->len);
  if (v6) scr_http_buf_str(b, "]");
}

/* Node's proxied-request target checks (RFC 9112 3.2.2): the authority must
 * parse as a URL, a supplied Host header must name that authority, and the
 * path must be origin-form or an absolute URI for the same authority. Throws
 * Node's errors; the request never dials. */
static bool scr_http_proxy_target_valid(const ScrStr *host, double port, const ScrStr *path,
                                        ScrArr *header_pairs /*borrowed, nullable*/, bool secure) {
  /* the raw bytes go into the proxy's request line, so they are checked
   * before any URL parser can normalize a delimiter away */
  if (!scr_http_host_literal_valid(host)) {
    static const char msg[] = "Invalid URL";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_URL");
    return false;
  }
  ScrHttpBuf base = {NULL, 0, 0};
  scr_http_buf_str(&base, secure ? "https://" : "http://");
  scr_http_buf_host(&base, host);
  if ((int)port != (secure ? 443 : 80)) {
    char pbuf[16];
    snprintf(pbuf, sizeof pbuf, ":%d", (int)port);
    scr_http_buf_str(&base, pbuf);
  }
  ScrStr *source = scr_str_new(base.data, base.len);
  free(base.data);
  /* an authority with controls, whitespace or other URL-breaking syntax is
   * not a URL at all: Node's ERR_INVALID_URL at construction */
  ScrUrl *request_base = scr_url_new(source);
  scr_str_release(source);
  if (request_base == NULL) return false; /* the Invalid URL is pending */
  /* The CONNECT target is only the authority: the path and a supplied Host
   * header are not rewritten for a tunnel, and Node validates neither. */
  if (secure) {
    scr_url_release(request_base);
    return true;
  }
  ScrStr *authority = scr_url_host(request_base); /* +1, host[:port] normalized */
  bool ok = true;
  if (header_pairs != NULL) {
    /* Host however it was given: the name is read through the array marker
     * (an array-valued header carries it), and an array value compares as the
     * whole list, as Node does. A later plain pair replaces an earlier one —
     * Node's setHeader overwrite — while a marked pair's elements stay one
     * array. */
    double pairs = scr_arr_len(header_pairs);
    ScrStr **values = NULL;
    size_t nvalues = 0;
    bool array_valued = false;
    for (double i = 0; i + 1 < pairs; i += 2) {
      /* borrowed: the pairs array outlives this read-only scan */
      ScrStr *raw = (ScrStr *)scr_arr_borrow_ref(header_pairs, i);
      if (raw == NULL) continue;
      ScrStr *array_name = scr_http_pairs_array_name(raw);
      ScrStr *name = array_name != NULL ? array_name : raw;
      bool marked = array_name != NULL;
      bool is_host = name->len == 4 &&
                     tolower((unsigned char)name->data[0]) == 'h' &&
                     tolower((unsigned char)name->data[1]) == 'o' &&
                     tolower((unsigned char)name->data[2]) == 's' &&
                     tolower((unsigned char)name->data[3]) == 't';
      scr_str_release(array_name);
      if (!is_host) continue;
      ScrStr *value = (ScrStr *)scr_arr_borrow_ref(header_pairs, (double)(i + 1));
      if (value == NULL) continue;
      /* The elements of one array are adjacent and spell the pair name the
       * same way; a later property that only differs in case is a new value,
       * which replaces the earlier array (Node's setHeader). */
      bool continues = false;
      if (marked && array_valued && i >= 2) {
        ScrStr *prev = (ScrStr *)scr_arr_borrow_ref(header_pairs, (double)(i - 2));
        continues = prev != NULL && prev->len == raw->len &&
                    memcmp(prev->data, raw->data, raw->len) == 0;
      }
      if (continues) {
        values = realloc(values, (nvalues + 1) * sizeof *values);
        if (values == NULL) scr_http_oom();
        values[nvalues++] = value;
      } else {
        free(values);
        values = malloc(sizeof *values);
        if (values == NULL) scr_http_oom();
        values[0] = value;
        nvalues = 1;
        array_valued = marked;
      }
    }
    bool matches = true;
    if (nvalues > 0) {
      if (array_valued) {
        matches = nvalues == 1;
        for (size_t k = 0; k < nvalues; k++)
          matches = matches && values[k]->len == authority->len &&
                    memcmp(values[k]->data, authority->data, authority->len) == 0;
      } else {
        matches = values[0]->len == authority->len &&
                  memcmp(values[0]->data, authority->data, authority->len) == 0;
      }
    }
    if (!matches) {
      ScrJsonBuf message;
      scr_jb_init(&message);
      scr_jb_puts(&message, "The property 'Host in options.headers' must match the request "
                            "authority (");
      scr_jb_write(&message, authority->data, authority->len);
      scr_jb_puts(&message, "). Received ");
      if (array_valued) {
        scr_jb_puts(&message, nvalues == 0 ? "[]" : "[ ");
        for (size_t k = 0; k < nvalues; k++) {
          if (k > 0) scr_jb_puts(&message, ", ");
          scr_jb_puts(&message, "'");
          scr_jb_write(&message, values[k]->data, values[k]->len);
          scr_jb_puts(&message, "'");
        }
        if (nvalues > 0) scr_jb_puts(&message, " ]");
      } else {
        scr_jb_puts(&message, "'");
        scr_jb_write(&message, values[0]->data, values[0]->len);
        scr_jb_puts(&message, "'");
      }
      ScrStr *text = scr_jb_finish(&message);
      scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
      scr_str_release(text);
      ok = false;
    }
    free(values);
  }
  if (ok && (path->len == 0 || path->data[0] != '/')) {
    ScrUrl *absolute = scr_url_can_parse((ScrStr *)path) ? scr_url_new((ScrStr *)path) : NULL;
    if (absolute == NULL) {
      ScrJsonBuf message;
      scr_jb_init(&message);
      scr_jb_puts(&message, "The property 'options.path' must be in absolute-form or start "
                            "with /. Received '");
      scr_jb_write(&message, path->data, path->len);
      scr_jb_puts(&message, "'");
      ScrStr *text = scr_jb_finish(&message);
      scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
      scr_str_release(text);
      ok = false;
    } else {
      ScrStr *protocol = scr_url_protocol(absolute);
      ScrStr *user = scr_url_username(absolute);
      ScrStr *password = scr_url_password(absolute);
      ScrStr *absolute_host = scr_url_host(absolute);
      if (user->len != 0 || password->len != 0) {
        static const char msg[] = "The property 'options.path' must not contain userinfo, use "
                                  "options.auth instead";
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_VALUE");
        ok = false;
      } else if (protocol->len != 5 || memcmp(protocol->data, "http:", 5) != 0) {
        static const char msg[] = "The property 'options.path' must use http: scheme when "
                                  "specified as an absolute URL";
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_VALUE");
        ok = false;
      } else if (absolute_host->len != authority->len ||
                 memcmp(absolute_host->data, authority->data, authority->len) != 0) {
        ScrJsonBuf message;
        scr_jb_init(&message);
        scr_jb_puts(&message, "The property 'options.path' must match the request authority (");
        scr_jb_write(&message, authority->data, authority->len);
        scr_jb_puts(&message, "). Received '");
        ScrStr *href = scr_url_href(absolute);
        scr_jb_write(&message, href->data, href->len);
        scr_jb_puts(&message, "'");
        scr_str_release(href);
        ScrStr *text = scr_jb_finish(&message);
        scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
        scr_str_release(text);
        ok = false;
      }
      scr_str_release(protocol);
      scr_str_release(user);
      scr_str_release(password);
      scr_str_release(absolute_host);
      scr_url_release(absolute);
    }
  }
  scr_str_release(authority);
  scr_url_release(request_base);
  return ok;
}

/* The proxy a plain-http target goes through, parsed from HTTP_PROXY: an
 * `http://` URL with optional credentials. */
static bool scr_http_proxy_resolve(const ScrStr *host, double port, bool secure,
                                   ScrHttpProxyTarget *out) {
  memset(out, 0, sizeof *out);
  scr_http_proxy_env_default();
  if (!scr_http_proxy_env.enabled) return false;
  const ScrStr *spec = secure ? scr_http_proxy_env.https_proxy : scr_http_proxy_env.http_proxy;
  if (spec == NULL || spec->len < 8 || memcmp(spec->data, "http://", 7) != 0) return false;
  if (scr_http_no_proxy_matches(scr_http_proxy_env.no_proxy, host, port)) return false;
  const char *p = spec->data + 7;
  size_t n = spec->len - 7;
  for (size_t i = 0; i < n; i++) {
    if (p[i] == '/') {
      n = i;
      break;
    }
  }
  size_t at_sign = SIZE_MAX;
  for (size_t i = 0; i < n; i++)
    if (p[i] == '@') at_sign = i;
  if (at_sign != SIZE_MAX) {
    ScrStr *decoded = scr_http_pct_decode(p, at_sign);
    ScrHttpBuf cred = {NULL, 0, 0};
    scr_http_buf_str(&cred, "Basic ");
    ScrStr *basic = scr_http_proxy_b64((const unsigned char *)decoded->data, decoded->len);
    scr_str_release(decoded);
    scr_http_buf_append(&cred, basic->data, basic->len);
    scr_str_release(basic);
    out->auth = scr_str_new(cred.data, cred.len);
    free(cred.data);
    p += at_sign + 1;
    n -= at_sign + 1;
  }
  const char *hp = p;
  size_t hn = n;
  double proxy_port = 80;
  if (n > 0 && p[0] == '[') {
    size_t close = SIZE_MAX;
    for (size_t i = 1; i < n; i++)
      if (p[i] == ']') {
        close = i;
        break;
      }
    if (close == SIZE_MAX) goto fail;
    hp = p + 1;
    hn = close - 1;
    if (close + 1 < n && p[close + 1] == ':') {
      double want = 0;
      for (size_t i = close + 2; i < n; i++) {
        if (p[i] < '0' || p[i] > '9') goto fail;
        want = want * 10 + (p[i] - '0');
      }
      if (want > 65535) goto fail;
      proxy_port = want;
    }
  } else {
    size_t colon = SIZE_MAX;
    for (size_t i = 0; i < n; i++)
      if (p[i] == ':') colon = i;
    if (colon != SIZE_MAX) {
      double want = 0;
      for (size_t i = colon + 1; i < n; i++) {
        if (p[i] < '0' || p[i] > '9') goto fail;
        want = want * 10 + (p[i] - '0');
      }
      if (want > 65535) goto fail;
      proxy_port = want;
      hn = colon;
    }
  }
  if (hn == 0) goto fail;
  out->host = scr_str_new(hp, hn);
  out->port = proxy_port;
  return true;
fail:
  scr_str_release(out->auth);
  out->auth = NULL;
  return false;
}

/* Node's http tunnel refusal: "Failed to establish tunnel to host:port via
 * <proxy>: <status line>", code ERR_PROXY_TUNNEL. */
static void scr_http_tunnel_message(void *ctx, int status, const char *head, size_t head_len,
                                    char *out, size_t cap) {
  (void)status;
  ScrHttpClientReq *c = (ScrHttpClientReq *)ctx;
  size_t line_len = 0;
  while (line_len + 1 < head_len && !(head[line_len] == '\r' && head[line_len + 1] == '\n'))
    line_len++;
  ScrStr *spec = scr_http_proxy_display(scr_http_proxy_env.https_proxy);
  snprintf(out, cap, "Failed to establish tunnel to %.*s:%d via %.*s: %.*s",
           (int)c->host->len, c->host->data, c->port, (int)(spec != NULL ? spec->len : 0),
           spec != NULL ? spec->data : "", (int)line_len, head);
  scr_str_release(spec);
  ScrStr *text = scr_str_new(out, strlen(out));
  ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
  scr_error_set_code(err, "ERR_PROXY_TUNNEL");
  scr_str_release(text);
  if (c->destroy_error != NULL) scr_error_release(c->destroy_error);
  c->destroy_error = err;
}

/* A socket the request constructor will not use: closing it takes it out of
 * the net registry too, so a rejected request leaves no socket (and no
 * captured request context) behind. */
static void scr_http_discard_socket(ScrNetSocket *sock) {
  if (sock == NULL) return;
  scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

/* The proxy half of a request whose socket already connects to the proxy:
 * the CONNECT tunnel for a secure target, or the absolute-form target and
 * the proxy credentials for a plain one. Takes the target's strings. */
static void scr_http_client_proxy_setup(ScrHttpClientReq *c, ScrHttpProxyTarget *proxy,
                                        bool secure) {
  if (secure) {
    ScrHttpBuf head = {NULL, 0, 0};
    char abuf[48];
    scr_http_buf_str(&head, "CONNECT ");
    scr_http_buf_host(&head, c->host);
    snprintf(abuf, sizeof abuf, ":%d HTTP/1.1\r\n", c->port);
    scr_http_buf_str(&head, abuf);
    if (proxy->auth != NULL) {
      scr_http_buf_str(&head, "proxy-authorization: ");
      scr_http_buf_append(&head, proxy->auth->data, proxy->auth->len);
      scr_http_buf_str(&head, "\r\n");
    }
    scr_http_buf_str(&head, "proxy-connection: keep-alive\r\n");
    scr_http_buf_str(&head, "host: ");
    scr_http_buf_host(&head, c->host);
    snprintf(abuf, sizeof abuf, ":%d\r\n\r\n", c->port);
    scr_http_buf_str(&head, abuf);
    c->tunnel_pending = true;
    scr_net_sock_set_tunnel_ex(c->sock, head.data, head.len, &scr_http_tunnel_message, c);
    free(head.data);
    scr_str_release(proxy->auth);
    proxy->auth = NULL;
    scr_str_release(proxy->host);
    proxy->host = NULL;
    return;
  }
  /* the request line carries the absolute URI, as Node's proxy form does;
   * an absolute-form path already names it and is not prefixed again */
  bool absolute_path =
      c->path->len > 0 && c->path->data[0] != '/' && scr_url_can_parse(c->path);
  if (absolute_path) {
    c->proxy_forward = scr_str_retain(c->path);
  } else {
    ScrHttpBuf forward = {NULL, 0, 0};
    scr_http_buf_str(&forward, "http://");
    scr_http_buf_host(&forward, c->host);
    if (c->port != 80) {
      char pbuf[16];
      snprintf(pbuf, sizeof pbuf, ":%d", c->port);
      scr_http_buf_str(&forward, pbuf);
    }
    scr_http_buf_append(&forward, c->path->data, c->path->len);
    c->proxy_forward = scr_str_new(forward.data, forward.len);
    free(forward.data);
  }
  c->proxy_auth = proxy->auth;
  proxy->auth = NULL;
  scr_str_release(proxy->host);
  proxy->host = NULL;
}

static ScrHttpClientReq *scr_http_request_impl(ScrStr *host /*borrowed*/, double port,
                                                ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                                double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                                ScrClosure *cb /*moves, nullable*/,
                                                ScrHttpRespFn fn, int default_port,
                                                void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                                bool env_proxy,
                                                ScrNetSocket *presock /*moves, nullable*/,
                                                bool transport_internal) {
  /* Node's ClientRequest constructor checks; moved-in arguments release
   * when they fail — the request never exists. The entry points that take
   * an options record check its headers before they take a socket. */
  if (!scr_http_request_checks(NULL, path, method, NULL)) {
    if (cb) scr_closure_release(cb);
    scr_http_discard_socket(presock);
    return NULL;
  }
  /* The proxy decision comes before any socket exists. A configured proxy
   * that cannot be used fails closed: a malformed value is Node's
   * ERR_PROXY_INVALID_CONFIG, an unsupported scheme a named refusal, and an
   * unusable URL never becomes a direct connection. */
  ScrHttpProxyTarget proxy;
  memset(&proxy, 0, sizeof proxy);
  bool proxied = false;
  if (env_proxy) {
    bool usable = scr_http_proxy_configured(wrap != NULL, host, port);
    if (scr_exc_pending() ||
        (usable && !scr_http_proxy_target_valid(host, port, path, header_pairs, wrap != NULL))) {
      if (cb) scr_closure_release(cb);
      scr_http_discard_socket(presock);
      return NULL;
    }
    if (usable) {
      proxied = scr_http_proxy_resolve(host, port, wrap != NULL, &proxy);
      if (!proxied) {
        const ScrStr *spec = scr_http_proxy_spec(wrap != NULL);
        if (cb) scr_closure_release(cb);
        scr_http_discard_socket(presock);
        ScrStr *text = scr_http_proxy_invalid_text(spec);
        scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_PROXY_INVALID_CONFIG");
        scr_str_release(text);
        return NULL;
      }
    }
  }
  /* Node's ClientRequest refuses an array under options.headers.host before
   * it dials, the implicit Host being computed from it; a proxied target
   * compares the given value against the authority instead. */
  if (!proxied) {
    size_t pair_count = (size_t)scr_arr_len(header_pairs);
    bool have_host = false;
    bool host_is_array = false;
    for (size_t i = 0; i + 1 < pair_count; i += 2) {
      ScrStr *raw = (ScrStr *)scr_arr_borrow_ref(header_pairs, (double)i);
      if (raw == NULL) continue;
      ScrStr *array_name = scr_http_pairs_array_name(raw);
      ScrStr *name = array_name != NULL ? array_name : raw;
      bool marked = array_name != NULL;
      bool is_host = scr_http_name_is(name, "host");
      scr_str_release(array_name);
      if (!is_host) continue;
      /* the value set last is the one Node keeps: an array replaces an
       * earlier scalar and a later scalar replaces an array */
      have_host = true;
      host_is_array = marked;
    }
    if (have_host && host_is_array) {
      static const char msg[] = "The \"options.headers.host\" property must be of type string. "
                                "Received an instance of Array";
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
      if (cb) scr_closure_release(cb);
      scr_http_discard_socket(presock);
      return NULL;
    }
  }
  scr_http_install();
  ScrHttpClientReq *c = calloc(1, sizeof *c);
  if (!c) scr_http_oom();
  c->rc = 1;
  c->internal_transport = transport_internal;
  c->hwm = scr_stream_get_default_hwm(false);
  c->als = scr_als_capture();
#ifdef SCR_RC_AUDIT
  scr_http_live++;
#endif
  c->host = scr_str_retain(host);
  c->path = scr_str_retain(path);
  c->method = scr_http_method_upper(method);
  c->port = (int)port;
  c->default_port = default_port;
  c->proxied = proxied;
  size_t npairs = (size_t)scr_arr_len(header_pairs);
  if (npairs >= 2) {
    c->hnames = malloc((npairs / 2) * sizeof *c->hnames);
    c->hvalues = malloc((npairs / 2) * sizeof *c->hvalues);
    c->hraw = malloc((npairs / 2) * sizeof *c->hraw);
    if (!c->hnames || !c->hvalues || !c->hraw) scr_http_oom();
    for (size_t i = 0; i + 1 < npairs; i += 2) {
      ScrStr *raw = (ScrStr *)scr_arr_borrow_ref(header_pairs, (double)i);
      ScrStr *value = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
      if (raw == NULL) {
        scr_str_release(value);
        continue;
      }
      ScrStr *array_name = scr_http_pairs_array_name(raw);
      bool array_valued = array_name != NULL;
      bool empty_array = array_valued && scr_http_pairs_empty_array(value);
      /* The elements of one array are adjacent pairs spelling the name the
       * same way; a later property differing only in case starts its own
       * array, which replaces this one as Node's setHeader does. */
      bool continues = false;
      if (array_valued && i >= 2) {
        ScrStr *prev = (ScrStr *)scr_arr_borrow_ref(header_pairs, (double)(i - 2));
        continues = prev != NULL && prev->len == raw->len &&
                    memcmp(prev->data, raw->data, raw->len) == 0;
      }
      ScrStr *name = array_valued ? array_name : scr_str_retain(raw);
      if (empty_array) {
        /* an empty array keeps its entry (getHeader(s) answer []) without a
         * wire line; the value itself is the marker, never sent */
        scr_str_release(value);
        value = scr_str_new("", 0);
      }
      size_t pos = SIZE_MAX;
      for (size_t k = 0; k < c->nheaders; k++)
        if (scr_http_name_eq(c->hnames[k], name)) {
          pos = k;
          break;
        }
      if (pos == SIZE_MAX) {
        c->hnames[c->nheaders] = name;
        c->hvalues[c->nheaders] = value;
        c->hraw[c->nheaders] = NULL;
        pos = c->nheaders++;
        if (array_valued) {
          /* a marked pair is an array even when it is the only element */
          ScrDyn *arr = scr_dyn_new_arr();
          if (!empty_array) scr_dyn_arr_push(arr, scr_dyn_new_str(c->hvalues[pos]));
          c->hraw[pos] = arr;
        }
        continue;
      }
      /* A repeated name is Node's setHeader overwrite: the value set last
       * wins, an array value replaces whatever came before (its own marked
       * pairs follow one another and append to it), and the entry keeps the
       * last spelling of the name. */
      if (array_valued) {
        if (c->hraw[pos] == NULL || !continues) {
          if (c->hraw[pos] != NULL) scr_dyn_release(c->hraw[pos]);
          ScrDyn *arr = scr_dyn_new_arr();
          if (!empty_array) scr_dyn_arr_push(arr, scr_dyn_new_str(value));
          scr_str_release(c->hvalues[pos]);
          c->hvalues[pos] = scr_str_retain(value);
          c->hraw[pos] = arr;
        } else if (!empty_array) {
          scr_dyn_arr_push(c->hraw[pos], scr_dyn_new_str(value));
        }
      } else {
        if (c->hraw[pos] != NULL) {
          scr_dyn_release(c->hraw[pos]);
          c->hraw[pos] = NULL;
        }
        scr_str_release(c->hvalues[pos]);
        c->hvalues[pos] = scr_str_retain(value);
      }
      scr_str_release(c->hnames[pos]);
      c->hnames[pos] = scr_str_retain(name);
      scr_str_release(name);
      scr_str_release(value);
    }
  }
  if (!scr_http_client_has_header(c, "host")) {
    /* Node queues the implicit Host header at construction, so all three
     * outgoing header readers see it before end()/flushHeaders(). */
    ScrHttpBuf hostbuf = {NULL, 0, 0};
    scr_http_buf_host(&hostbuf, c->host);
    if (c->port != c->default_port) {
      char portbuf[16];
      snprintf(portbuf, sizeof portbuf, ":%d", c->port);
      scr_http_buf_str(&hostbuf, portbuf);
    }
    ScrStr *host_name = scr_str_new("Host", 4);
    ScrStr *host_value = scr_str_new(hostbuf.data, hostbuf.len);
    free(hostbuf.data);
    scr_http_client_set_header(c, host_name, host_value);
    scr_str_release(host_name);
    scr_str_release(host_value);
  }
  if (cb) scr_net_ls_add(&c->resp_ls, cb, (void *)fn, true);

  if (presock != NULL) {
    c->sock = presock;
    scr_net_sock_set_context(c->sock, c->als);
    if (proxied) scr_http_client_proxy_setup(c, &proxy, wrap != NULL);
  } else if (proxied) {
    /* the socket connects to the proxy, never to the origin */
    ScrStr *dial = scr_net_blocking_lookup(proxy.host);
    c->sock = scr_net_connect(proxy.port, dial, NULL);
    scr_str_release(dial);
    if (c->sock == NULL) {
      scr_str_release(proxy.host);
      scr_str_release(proxy.auth);
      ScrStr *text = scr_http_proxy_invalid_text(scr_http_proxy_spec(wrap != NULL));
      scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_PROXY_INVALID_CONFIG");
      scr_str_release(text);
      scr_http_client_release(c);
      return NULL;
    }
    scr_http_client_proxy_setup(c, &proxy, wrap != NULL);
  } else {
    ScrStr *dial = scr_net_blocking_lookup(host);
    c->sock = scr_net_connect(port, dial, NULL);
    scr_str_release(dial);
    if (c->sock == NULL) {
      /* The dial refused the port with its exception pending (Node's
       * validatePort runs before any socket exists); the half-built
       * request releases and the throw reaches the caller. */
      scr_http_client_release(c);
      return NULL;
    }
  }
  ScrHttpConn *conn = calloc(1, sizeof *conn);
  if (!conn) scr_http_oom();
  conn->sock = c->sock; /* borrowed */
  conn->client_mode = true;
  conn->client = scr_http_client_retain(c);
  c->conn = conn;
  scr_net_sock_set_native_reader(c->sock, &scr_http_conn_data, &scr_http_conn_eof,
                                  &scr_http_conn_closed, conn, &scr_http_conn_free);
  scr_net_sock_set_native_events(c->sock, &scr_http_client_sock_timeout, &scr_http_conn_err);
  /* the transport (scr_tls.c's https) wraps the dialed socket before any
   * bytes go out — everything below buffers until its handshake ends */
  if (wrap) wrap(c->sock, wrap_ctx);
  scr_net_sock_set_native_established(c->sock, &scr_http_client_sock_established);
  c->sock_ready = scr_net_sock_established(c->sock);
  c->timeout_ms = timeout_ms > 0 ? timeout_ms : 0;
  if (timeout_ms > 0) scr_net_sock_set_timeout(c->sock, timeout_ms);
  scr_http_client_register(c);
  /* Node emits 'socket' when the agent assigns a socket: a request that
   * queued for a slot holds its socket object already, but the event waits
   * for the queue to start it */
  if (presock != NULL && scr_net_sock_dial_pending(presock)) c->socket_emit_owed = true;
  else scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_SOCKET, scr_http_client_retain(c));
  return c;
}

/* The end of every ClientRequest constructor, once the request knows its
 * agent (which decides the Connection header). Node stores the head at
 * once when the options carry an Expect header, and _storeHeader sends it
 * without waiting for a body chunk (`if (state.expect) this._send('')`):
 * the server answers 100 Continue to a head, and the caller writes the
 * body from its 'continue' listener. http.get then ends the request.
 * Tolerates the NULL of a constructor that threw. */
static ScrHttpClientReq *scr_http_client_constructed(ScrHttpClientReq *c, bool auto_end) {
  if (c == NULL) return NULL;
  if (!c->head_sent && !c->destroyed && scr_http_client_has_header(c, "expect"))
    scr_http_client_send_head(c, -1);
  scr_http_cli_dc_created(c);
  if (auto_end) scr_http_client_end(c);
  return c;
}

/* Shared by the scheme's request entries: `env_proxy` says the module's
 * proxy policy applies to this request. fetch()'s own transport has already
 * chosen its proxy, so it passes false and the HTTP layer leaves it alone. */
static ScrHttpClientReq *scr_http_request_ex_impl(ScrStr *host /*borrowed*/, double port,
                                                  ScrStr *path /*borrowed*/,
                                                  ScrStr *method /*borrowed*/, double timeout_ms,
                                                  ScrArr *header_pairs /*borrowed*/, bool auto_end,
                                                  ScrClosure *cb /*moves, nullable*/,
                                                  ScrHttpRespFn fn, int default_port,
                                                  void (*wrap)(ScrNetSocket *, void *),
                                                  void *wrap_ctx, bool env_proxy,
                                                  bool transport_internal) {
  return scr_http_client_constructed(
      scr_http_request_impl(host, port, path, method, timeout_ms, header_pairs, cb, fn,
                            default_port, wrap, wrap_ctx, env_proxy, NULL, transport_internal),
      auto_end);
}

ScrHttpClientReq *scr_http_request_ex(ScrStr *host /*borrowed*/, double port,
                                       ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                       double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                       bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                       ScrHttpRespFn fn, int default_port,
                                       void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                       bool transport_internal) {
  return scr_http_request_ex_impl(host, port, path, method, timeout_ms, header_pairs, auto_end, cb,
                                  fn, default_port, wrap, wrap_ctx, true, transport_internal);
}

ScrHttpClientReq *scr_http_request_ex_direct(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn, int default_port,
                                              void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx) {
  return scr_http_request_ex_impl(host, port, path, method, timeout_ms, header_pairs, auto_end, cb,
                                  fn, default_port, wrap, wrap_ctx, false, true);
}

/* Whether the module's proxy policy routes a request for this host through a
 * proxy: a caller that establishes the origin's transport itself needs to
 * know that the request will dial a configured proxy instead. A malformed
 * proxy value leaves the error pending, as the request constructor does. */
bool scr_http_proxy_applies(ScrStr *host /*borrowed*/, double port, bool tls) {
  return scr_http_proxy_configured(tls, host, port);
}

/* The same request over a transport the caller already established (the
 * WebSocket dial's resolved connection): `sock` moves. The caller decided
 * the transport before any asynchronous step, so the module's proxy policy
 * is NOT re-evaluated here: a policy that changed while the caller was
 * waiting must not route this request through a proxy, and must never let a
 * proxy's credentials reach the origin it dialed. */
ScrHttpClientReq *scr_http_request_ex_socket(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn, int default_port,
                                              void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                              ScrNetSocket *sock /*moves, nullable*/) {
  return scr_http_client_constructed(
      scr_http_request_impl(host, port, path, method, timeout_ms, header_pairs, cb, fn,
                            default_port, wrap, wrap_ctx, false, sock, true),
      auto_end);
}

/* http.request({ createConnection, ... }): the caller's DIALER supplies
 * the socket — conn_cb runs ONCE, synchronously (Node invokes it from
 * the request constructor's onSocket path), and its socket carries the
 * exchange exactly like a dialed one (head bytes buffer through connect
 * and flush on establishment). The Host header defaults to "localhost"
 * — the proxy shape sets headers.host itself, which wins verbatim. */
ScrHttpClientReq *scr_http_request_conn(ScrClosure *conn_cb /*moves*/, ScrStr *path /*borrowed*/,
                                         ScrStr *method /*borrowed*/, double timeout_ms,
                                         ScrArr *header_pairs /*borrowed*/, bool auto_end,
                                         ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn) {
  /* Node checks the path, the method and the headers before it calls
   * createConnection; the Host header is the fixed "localhost" */
  if (!scr_http_request_checks(NULL, path, method, header_pairs)) {
    scr_closure_release(conn_cb);
    if (cb != NULL) scr_closure_release(cb);
    return NULL;
  }
  ScrNetSocket *sock = ((ScrNetSocket *(*)(ScrClosure *))conn_cb->fn)(conn_cb); /* +1 result */
  scr_closure_release(conn_cb);
  if (scr_exc_pending() || sock == NULL) {
    /* the dialer threw: NULL result, dummy-released past the emitted
     * pending check (the libCall is in the may-throw seed set) */
    if (cb != NULL) scr_closure_release(cb);
    scr_net_sock_release(sock);
    return NULL;
  }
  ScrStr *host = scr_str_new("localhost", 9);
  ScrHttpClientReq *c = scr_http_request_impl(host, 80, path, method, timeout_ms, header_pairs,
                                               cb, fn, 80, NULL, NULL, false, sock, false);
  scr_str_release(host);
  return scr_http_client_constructed(c, auto_end);
}

/* http.request without an agent option: the request goes through
 * http.globalAgent, as in Node. */
ScrHttpClientReq *scr_http_request(ScrStr *host /*borrowed*/, double port,
                                    ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                    double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                    bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                    ScrHttpRespFn fn) {
  return scr_http_request_agent_ex(host, port, path, method, timeout_ms, header_pairs, auto_end,
                                    NULL, cb, fn, 80, NULL, NULL, NULL);
}

/* ── the http Agent ──────────────────────────────────────────────────────
 *
 * Options, getName, destroy, and REAL maxSockets accounting over the
 * one-dial-per-request connection model: an over-limit request's socket
 * defers its dial (scr_net_connect_deferred) and queues; a dying
 * active connection frees the slot and starts the next dial. What the
 * runtime cannot express stays a NAMED fence: keep-alive socket POOLING
 * (keepAlive: true) fences at construction — agent.freeSockets is
 * always empty; the runtime does not emulate a pool.
 *
 * Ownership: the agent registers (+1, atexit-swept); entries hold their
 * client +1 and the client holds the agent +1 — the cycle breaks when
 * the client's socket dies (scr_http_client_agent_detach) or at the
 * atexit sweep. */

typedef struct ScrHttpAgentEnt {
  ScrStr *name; /* getName's shape: "host:port:" */
  ScrHttpClientReq *client; /* +1 while listed */
  bool queued;              /* waiting for a slot: the dial is deferred */
  struct ScrHttpAgentEnt *prev, *next;
} ScrHttpAgentEnt;

typedef struct ScrHttpAgent {
  size_t rc;
  bool secure;      /* https.Agent: protocol/defaultPort answers */
  bool keep_alive;  /* keepAlive: finished connections return to free_socks */
  bool fifo;        /* scheduling: 'fifo' takes the oldest free socket, 'lifo' the newest */
  ScrDyn *scheduling_val; /* the property: the constructor's value, then any assignment */
  double ka_msecs;
  double max_sockets; /* INFINITY = Node's default */
  double max_free;
  /* maxTotalSockets: Node's cap across every name (INFINITY by default),
   * counted over live and idle sockets together. */
  double max_total;
  double timeout_ms; /* < 0 = unset */
  /* without a timeout, how long an idle pooled socket stays open (0 = until
   * the server closes it); fetch's agent keeps undici's 4 s */
  double idle_ms;
  double default_port; /* settable (agent.defaultPort = p) */
  bool destroyed;
  ScrHttpAgentEnt *ents, *ents_last; /* append order — Node's FIFO queue */
  size_t nqueued; /* entries with queued set */
  size_t pump_depth; /* a queue pass is running: wakes inside it are deferred to it */
  bool pump_pending;  /* a wake arrived while a pass ran: the pass re-runs */
  struct ScrHttpAgentFree *free_socks; /* keepAlive: idle sockets, most recent first */
  ScrHttpSockCount *sock_count; /* totalSocketCount (+1) */
  bool in_registry;
  struct ScrHttpAgent *next;
} ScrHttpAgent;

/* One idle socket in a keepAlive agent's free list, with its parser. */
typedef struct ScrHttpAgentFree {
  ScrStr *name;         /* getName's key */
  ScrStr *pool_key;     /* https: the TLS options the socket was verified with (+1), or NULL */
  ScrNetSocket *sock;   /* +1 */
  struct ScrHttpConn *conn; /* the socket's parser (owned by the socket) */
  struct ScrHttpAgentFree *next;
} ScrHttpAgentFree;

static SCR_TL ScrHttpAgent *scr_http_agents = NULL; /* registry: +1 each, atexit-swept */

/* Node's ClientRequest: an agent without keepAlive and without a finite
 * maxSockets asks the server to close; any other agent keeps alive. */
static bool scr_http_agent_keeps_alive(const ScrHttpAgent *a) {
  return a->keep_alive || isfinite(a->max_sockets);
}

static ScrHttpAgent *scr_http_agent_retain(ScrHttpAgent *a) {
  a->rc++;
  return a;
}

static void scr_http_agent_release(ScrHttpAgent *a) {
  if (!a || --a->rc > 0) return;
  while (a->free_socks) {
    ScrHttpAgentFree *f = a->free_socks;
    a->free_socks = f->next;
    f->conn->pool_agent = NULL;
    scr_str_release(f->name);
    scr_str_release(f->pool_key);
    scr_net_sock_release(f->sock);
    free(f);
  }
  ScrHttpAgentEnt *e = a->ents;
  while (e) {
    ScrHttpAgentEnt *next = e->next;
    e->client->agent_ent = NULL;
    scr_str_release(e->name);
    scr_http_client_release(e->client);
    free(e);
    e = next;
  }
  scr_dyn_release(a->scheduling_val);
  scr_http_sock_count_release(a->sock_count);
  free(a);
}

static struct ScrHttpAgent *scr_http_agent_release_p(struct ScrHttpAgent *ag) {
  scr_http_agent_release(ag);
  return NULL;
}

static void *scr_http_agent_retain_v(void *p) { return scr_http_agent_retain((ScrHttpAgent *)p); }
static void scr_http_agent_release_v(void *p) { scr_http_agent_release((ScrHttpAgent *)p); }

/* Actives (dialed, not settled) under a name. */
static size_t scr_http_agent_active(const ScrHttpAgent *a, const ScrStr *name) {
  size_t n = 0;
  for (const ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
    if (!e->queued && e->name->len == name->len &&
        memcmp(e->name->data, name->data, name->len) == 0) n++;
  }
  return n;
}

static bool scr_http_name_same(const ScrStr *a, const ScrStr *b) {
  return a->len == b->len && memcmp(a->data, b->data, a->len) == 0;
}

static size_t scr_http_agent_free_count(const ScrHttpAgent *a, const ScrStr *name) {
  size_t n = 0;
  for (const ScrHttpAgentFree *f = a->free_socks; f; f = f->next) n += scr_http_name_same(f->name, name);
  return n;
}

static bool scr_http_key_same(const ScrStr *a, const ScrStr *b) {
  return a == NULL ? b == NULL : b != NULL && scr_http_name_same(a, b);
}

/* Takes a free socket for `name` off the list, or NULL: the most recently
 * freed one under 'lifo' scheduling, the oldest under 'fifo'. Destroyed
 * sockets leave the list first, as Node drops them before it picks
 * (`while (freeSockets[0].destroyed) freeSockets.shift()`), so a request made
 * right after agent.destroy() never takes a socket that is on its way out. */
static ScrHttpAgentFree *scr_http_agent_free_take(ScrHttpAgent *a, const ScrStr *name,
                                                  const ScrStr *pool_key) {
  ScrHttpAgentFree *dead_list = NULL;
  for (ScrHttpAgentFree **link = &a->free_socks; *link;) {
    if ((*link)->sock == NULL || !scr_net_sock_destroyed((*link)->sock)) {
      link = &(*link)->next;
      continue;
    }
    ScrHttpAgentFree *dead = *link;
    *link = dead->next;
    /* their release can run the socket's close and re-enter the agent, so
     * they leave the list now and are released once the pick is made */
    dead->next = dead_list;
    dead_list = dead;
  }
  ScrHttpAgentFree **found = NULL;
  for (ScrHttpAgentFree **link = &a->free_socks; *link; link = &(*link)->next) {
    if (!scr_http_name_same((*link)->name, name) || !scr_http_key_same((*link)->pool_key, pool_key))
      continue;
    found = link;
    if (!a->fifo) break;
  }
  ScrHttpAgentFree *picked = found != NULL ? *found : NULL;
  if (found != NULL) *found = picked->next;
  /* the dead entries: Node's removeSocket bookkeeping — the slot leaves the
   * totals and the queue gets the capacity */
  while (dead_list != NULL) {
    ScrHttpAgentFree *dead = dead_list;
    dead_list = dead->next;
    if (dead->conn != NULL) {
      /* leave the pool before the slot does: the wake may run a teardown
       * that reaches this connection again */
      dead->conn->pool_agent = NULL;
      scr_http_conn_uncount(dead->conn);
    }
    ScrStr *dead_name = dead->name; /* ownership moves to the pump */
    ScrStr *dead_key = dead->pool_key;
    scr_net_sock_release(dead->sock);
    free(dead);
    scr_http_agent_pump(a, dead_name);
    scr_str_release(dead_name);
    scr_str_release(dead_key);
  }
  return picked;
}

/* Puts a socket taken by scr_http_agent_free_take back where it was
 * relative to the other sockets for its name. */
static void scr_http_agent_free_untake(ScrHttpAgent *a, ScrHttpAgentFree *f) {
  ScrHttpAgentFree **link = &a->free_socks;
  if (a->fifo) {
    while (*link) link = &(*link)->next;
  }
  f->next = *link;
  *link = f;
}

/* The idle socket closed (or its parser is going away): it leaves the
 * free list, and the slot it held under maxTotalSockets is free — the
 * requests queued for it get their chance now, as Node's removeSocket
 * serves the queue. */
static void scr_http_agent_free_remove(struct ScrHttpAgent *a, struct ScrHttpConn *conn, bool wake) {
  for (ScrHttpAgentFree **link = &a->free_socks; *link; link = &(*link)->next) {
    if ((*link)->conn != conn) continue;
    ScrHttpAgentFree *f = *link;
    *link = f->next;
    conn->pool_agent = NULL;
    ScrStr *name = f->name; /* ownership moves to the pump */
    ScrStr *pool_key = f->pool_key;
    scr_net_sock_release(f->sock);
    free(f);
    if (wake) {
      scr_http_agent_pump(a, name);
      scr_str_release(name);
    } else {
      scr_str_release(name);
    }
    scr_str_release(pool_key);
    return;
  }
  conn->pool_agent = NULL;
}

/* Binds request `c` to a pooled socket in place of its deferred,
 * never-dialed one: the deferred socket's parser is dropped, its buffered
 * bytes move to the pooled socket, and the pooled parser serves `c`.
 * `reused` is req.reusedSocket: Node sets it when a new request takes a
 * free socket, not when a queued request receives a freed one. */
static void scr_http_client_rebind(ScrHttpClientReq *c, ScrHttpAgentFree *f, bool reused) {
  ScrNetSocket *old = c->sock;
  ScrHttpConn *oldconn = c->conn;
  scr_net_sock_set_native_reader(old, NULL, NULL, NULL, NULL, NULL);
  scr_net_sock_set_native_events(old, NULL, NULL);
  scr_net_sock_set_native_established(old, NULL);
  scr_net_sock_move_writes(old, f->sock);
  if (oldconn != NULL) {
    scr_http_conn_uncount(oldconn);
    if (oldconn->client) scr_http_client_release(oldconn->client);
    free(oldconn->buf);
    free(oldconn);
  }
  scr_net_sock_destroy(old);
  scr_net_sock_release(old);
  ScrHttpConn *conn = f->conn;
  c->sock = f->sock; /* the free entry's +1 moves */
  /* Node runs a pooled socket's events for this request in its context. */
  scr_net_sock_set_context(c->sock, c->als);
  c->conn = conn;
  conn->client = scr_http_client_retain(c);
  conn->pool_agent = NULL;
  /* the pooled parser still holds the previous request's limit */
  conn->max_header_size = c->max_header_size;
  conn->max_header_pairs = scr_http_header_pair_limit(c->max_headers_count);
  conn->state = SCR_HTTP_HEAD;
  conn->len = 0;
  conn->body_remaining = 0;
  conn->client_resp_started = false;
  conn->header_overflow = false;
  conn->head_bytes = conn->trailer_bytes = conn->trailer_fields = 0;
  scr_str_release(f->name);
  scr_str_release(f->pool_key);
  free(f);
  c->reused = reused;
  c->sock_ready = true;
  scr_net_sock_set_ref(c->sock, true);
  scr_net_sock_set_timeout(c->sock, c->timeout_ms);
  scr_http_client_queue_finish(c);
}

/* Whether the request's own header `name` carries `token`. */
static bool scr_http_client_has_header_value(const ScrHttpClientReq *c, const char *name,
                                             const char *token) {
  for (size_t i = 0; i < c->nheaders; i++) {
    if (scr_http_header_name_is(c->hnames[i], name) && scr_http_header_has_token(c->hvalues[i], token))
      return true;
  }
  return false;
}

/* A client response's keep-alive verdict: -2 when the connection closes
 * after it (Connection: close, HTTP/1.0 without keep-alive, or a body
 * delimited by the connection closing), otherwise the Keep-Alive header's
 * /^timeout=(\d+)/ hint in milliseconds, or -1 without one. */
static double scr_http_response_keep_alive(ScrHttpReq *res, const struct ScrHttpClientReq *c) {
  bool keep = !res->http10, framed = false;
  double hint = -1;
  for (size_t i = 0; i < res->nheaders; i++) {
    const ScrStr *n = res->hnames[i];
    const ScrStr *v = res->hvalues[i];
    if (scr_http_header_name_is((ScrStr *)n, "connection")) {
      if (scr_http_header_has_token(v, "close")) keep = false;
      else if (scr_http_header_has_token(v, "keep-alive")) keep = true;
    } else if (scr_http_header_name_is((ScrStr *)n, "content-length") ||
               scr_http_header_name_is((ScrStr *)n, "transfer-encoding")) {
      framed = true;
    } else if (scr_http_header_name_is((ScrStr *)n, "keep-alive") && v->len > 8 &&
               memcmp(v->data, "timeout=", 8) == 0 && isdigit((unsigned char)v->data[8])) {
      double seconds = 0;
      for (size_t k = 8; k < v->len && isdigit((unsigned char)v->data[k]); k++) seconds = seconds * 10 + (v->data[k] - '0');
      hint = seconds * 1000;
    }
  }
  bool head = c->method->len == 4 && memcmp(c->method->data, "HEAD", 4) == 0;
  bool bodiless = head || res->status == 204 || res->status == 304 || (res->status >= 100 && res->status < 200);
  if (!keep || (!framed && !bodiless)) return -2;
  return hint;
}

/* Node's agent.keepSocketAlive after a response: the socket returns to the
 * agent's free list (unref'd, with the agent's timeout lowered to the
 * server's Keep-Alive hint less one second) unless the response or request
 * asked to close, the request did not finish, or the free list for the
 * name is full. Answers whether the socket was kept. */
static bool scr_http_client_pool(struct ScrHttpConn *conn, struct ScrHttpClientReq *c, double hint) {
  ScrHttpAgent *ag = c->agent;
  if (ag == NULL || !ag->keep_alive || ag->destroyed || c->destroyed || c->aborted) return false;
  /* the origin-keyed pool serves direct requests: a connection to the proxy
   * would hand a later direct request to the proxy's operator */
  if (c->proxied) return false;
  if (hint == -2 || !c->ended || conn->len != 0 || scr_http_client_has_header_value(c, "connection", "close"))
    return false;
  /* an upload still in the socket's buffer is not pooled: the next request
   * would inherit bytes it never wrote */
  if (conn->sock != NULL && scr_net_sock_writable_length(conn->sock) != 0) return false;
  if (c->agent_ent == NULL) return false;
  /* a socket whose peer already closed is not kept for the next request */
  if (scr_net_sock_peer_closed(conn->sock)) return false;
  ScrStr *name = scr_str_retain(c->agent_ent->name);
  if ((double)scr_http_agent_free_count(ag, name) >= ag->max_free) {
    scr_str_release(name);
    return false;
  }
  double timeout = ag->timeout_ms > 0 ? ag->timeout_ms : ag->idle_ms;
  if (hint >= 0) {
    double server = hint - 1000;
    if (server < 0) {
      scr_str_release(name);
      return false;
    }
    if (server < timeout) timeout = server;
  }
  ScrHttpAgentFree *f = calloc(1, sizeof *f);
  if (!f) scr_http_oom();
  f->name = name;
  f->pool_key = c->pool_key ? scr_str_retain(c->pool_key) : NULL;
  f->sock = scr_net_sock_retain(c->sock);
  f->conn = conn;
  /* A response whose held body completed parked the exchange's closes
   * (close_after_end/close_client) for the drain that would fire 'end', and
   * the response keeps the client alive for it. The socket belongs to the
   * agent now, and clearing conn->client below cuts the path that would
   * settle the client when the socket is torn down, so the client's own
   * reference to the response would leave the pair unreachable from any
   * settle: a response nobody drains would leak the whole exchange.
   *
   * Drop that edge here. The response keeps the parked back-reference and
   * still queues both closes in Node's order when it drains, so a response
   * read later closes after 'end'; a response the program drops instead
   * settles the client from its release, where no drain is left to run. */
  if (c->res != NULL && (c->res->close_after_end || c->res->close_client != NULL)) {
    ScrHttpReq *parked = c->res;
    c->res = NULL;
    scr_http_req_release(parked);
  }
  /* the parser no longer serves this request */
  conn->client = NULL;
  conn->pool_agent = ag;
  f->next = ag->free_socks;
  ag->free_socks = f;
  c->sock_pooled = true;
  scr_net_sock_set_ref(f->sock, false);
  scr_net_sock_set_timeout(f->sock, timeout);
  scr_http_client_agent_detach(c); /* frees the slot: a queued request takes the socket */
  scr_http_client_release(c);      /* the parser's reference */
  return true;
}

/* The settling/dying client leaves the lists; a freed slot starts the
 * first queued dial for the same name (Node's FIFO). */
static void scr_http_agent_client_done(struct ScrHttpAgent *ag, struct ScrHttpClientReq *c) {
  ScrStr *name = NULL;
  ScrHttpAgentEnt *done = c->agent_ent;
  if (done != NULL) {
#ifdef SCR_RC_AUDIT
    /* the entry list's links and the queued count agree */
    size_t queued = 0;
    bool listed = false;
    for (const ScrHttpAgentEnt *it = ag->ents; it; it = it->next) {
      listed = listed || it == done;
      queued += it->queued;
    }
    if (!listed || done->client != c || queued != ag->nqueued ||
        (done->prev ? done->prev->next != done : ag->ents != done) ||
        (done->next ? done->next->prev != done : ag->ents_last != done)) {
      fprintf(stderr, "scr_http: an agent's entry list disagrees with its links\n");
      abort();
    }
#endif
    c->agent_ent = NULL;
    if (done->prev) done->prev->next = done->next;
    else ag->ents = done->next;
    if (done->next) done->next->prev = done->prev;
    else ag->ents_last = done->prev;
    if (done->queued) ag->nqueued--;
    name = done->name; /* ownership moves out for the pump below */
    scr_http_client_release(done->client);
    free(done);
  }
  scr_http_agent_pump(ag, name);
  scr_str_release(name);
}

/* The 'socket' event for a request the queue has just started: Node assigns
 * and announces the socket at that moment, not when the request was made. */
static void scr_http_client_socket_assigned(ScrHttpClientReq *c) {
  if (!c->socket_emit_owed) return;
  c->socket_emit_owed = false;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_SOCKET, scr_http_client_retain(c));
}

/* Starts the requests queued under the freed name (Node's FIFO), then — when
 * that name had nothing to start — the first queued request whose own origin
 * has no live socket and whose dial stays under maxTotalSockets (Node's
 * cross-origin path; the queue is not FIFO across origins). */
/* Closes one idle pooled socket and frees its slot. */
static void scr_http_agent_free_drop_one(ScrHttpAgent *a) {
  if (a->free_socks == NULL) return;
  ScrNetSocket *sock = scr_net_sock_retain(a->free_socks->sock);
  ScrHttpConn *conn = a->free_socks->conn;
  scr_http_agent_free_remove(a, conn, false);
  scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

/* Makes room for a proxied request when idle pooled connections hold the
 * total: such a request can never use them, and a kept-alive connection must
 * not hold capacity it cannot give back until its idle timeout. True when the
 * total has room afterwards. */
static bool scr_http_agent_reclaim_slot(ScrHttpAgent *ag) {
  if ((double)ag->sock_count->n < ag->max_total) return true;
  if (ag->free_socks == NULL) return false;
  scr_http_agent_free_drop_one(ag);
  return (double)ag->sock_count->n < ag->max_total;
}

/* One pass over the queue: the named origin first, then a queued request
 * under another origin when the total has room (Node's cross-origin path). */
static void scr_http_agent_pump_pass(struct ScrHttpAgent *ag, const ScrStr *name) {
  bool started = false;
  if (name != NULL) {
    for (ScrHttpAgentEnt *e = ag->ents; e; e = e->next) {
      if (!(e->queued && e->name->len == name->len &&
            memcmp(e->name->data, name->data, name->len) == 0))
        continue;
      /* a proxied request never takes a pooled direct connection: its
       * buffered head carries proxy routing and credentials */
      ScrHttpAgentFree *f = e->client->proxied
                                ? NULL
                                : scr_http_agent_free_take(ag, name, e->client->pool_key);
      if (f != NULL &&
          (scr_net_sock_peer_closed(f->sock) || scr_net_sock_writable_length(f->sock) != 0)) {
        /* the peer closed while the socket sat in the free list (its own
         * I/O may not have run yet), or an upload is still in its buffer:
         * the queued request must dial fresh */
        scr_str_release(f->name);
        scr_str_release(f->pool_key);
        scr_net_sock_destroy(f->sock);
        scr_net_sock_release(f->sock);
        free(f);
        f = NULL;
      }
      if (f != NULL) {
        e->queued = false;
        ag->nqueued--;
        /* 'socket' precedes the 'finish' the rebind queues */
        scr_http_client_socket_assigned(e->client);
        scr_http_client_rebind(e->client, f, false);
        started = true;
      } else if (e->client->proxied && !scr_http_agent_reclaim_slot(ag)) {
        /* idle pooled connections hold the total and cannot serve it */
      } else if (scr_http_agent_active(ag, name) < ag->max_sockets &&
                 (double)ag->sock_count->n < ag->max_total) {
        e->queued = false;
        ag->nqueued--;
        if (e->client->sock) {
          scr_http_conn_count(e->client->conn, ag->sock_count, ag);
          scr_net_sock_dial_start(e->client->sock);
        }
        scr_http_client_socket_assigned(e->client);
        started = true;
      }
      break;
    }
  }
  /* Node's cross-origin path: when the name that just freed nothing (or
   * the name's own queue is empty), a request queued under another name
   * starts if that origin has no live socket and the total stays under
   * maxTotalSockets. The queue is not FIFO across origins, as in Node. */
  if (!started && (double)ag->sock_count->n >= ag->max_total) {
    for (ScrHttpAgentEnt *e = ag->ents; e; e = e->next) {
      if (e->queued && e->client->proxied) {
        scr_http_agent_reclaim_slot(ag);
        break;
      }
    }
  }
  if (!started && (double)ag->sock_count->n < ag->max_total) {
    for (ScrHttpAgentEnt *e = ag->ents; e; e = e->next) {
      if (!e->queued || scr_http_agent_active(ag, e->name) > 0) continue;
      e->queued = false;
      ag->nqueued--;
      if (e->client->sock) {
        scr_http_conn_count(e->client->conn, ag->sock_count, ag);
        scr_net_sock_dial_start(e->client->sock);
      }
      scr_http_client_socket_assigned(e->client);
      break;
    }
  }
}

static void scr_http_agent_pump(struct ScrHttpAgent *ag, const ScrStr *name) {
  /* A wake raised while a pass is running (a pruned socket's slot coming
   * back, a settle) is deferred to it: the pass re-runs and serves the
   * released capacity, so no wake is lost and no waiter is dequeued twice. */
  if (ag->pump_depth > 0) {
    ag->pump_pending = true;
    return;
  }
  /* Node's removeSocket serves the queue whenever a slot frees, including
   * after destroy(): destroy() only tears the sockets down */
  if (ag->nqueued == 0) return;
  ag->pump_depth++;
  ag->pump_pending = false;
  scr_http_agent_pump_pass(ag, name);
  /* a later pass scans every queued entry: the origin that woke the first
   * pass is not the only one a release can serve */
  while (ag->pump_pending && ag->nqueued > 0) {
    ag->pump_pending = false;
    scr_http_agent_pump_pass(ag, NULL);
  }
  ag->pump_depth--;
}

/* getName's string builder — Node's exact shape:
 * host:port:localAddress[:family][:socketPath]. */
static ScrStr *scr_http_agent_name(const char *host, size_t host_len, const char *port,
                                    size_t port_len, const char *laddr, size_t laddr_len,
                                    int family, const char *spath, size_t spath_len) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  if (host_len == 0) { scr_jb_puts(&b, "localhost"); }
  else for (size_t i = 0; i < host_len; i++) scr_jb_putc(&b, host[i]);
  scr_jb_putc(&b, ':');
  for (size_t i = 0; i < port_len; i++) scr_jb_putc(&b, port[i]);
  scr_jb_putc(&b, ':');
  for (size_t i = 0; i < laddr_len; i++) scr_jb_putc(&b, laddr[i]);
  if (family == 4 || family == 6) {
    scr_jb_putc(&b, ':');
    scr_jb_putc(&b, family == 4 ? '4' : '6');
  }
  if (spath_len > 0) {
    scr_jb_putc(&b, ':');
    for (size_t i = 0; i < spath_len; i++) scr_jb_putc(&b, spath[i]);
  }
  return scr_jb_finish(&b);
}

/* ── the public getName key (Node's lib/https.js) ───────────────────────
 *
 * http.Agent#getName is host:port:localAddress[:family][:socketPath] over
 * the request options (a falsy port or localAddress contributes nothing);
 * https.Agent appends one field per documented TLS option, in Node's order,
 * with Node's `name += options.x`: a truthy option contributes String(value),
 * the definedness-tested ones contribute anything but undefined, and pfx
 * pairs each entry's buf/passphrase through getPfxAgentKey. The result is the
 * key the method answers, and the key the agent pools sockets by. */
static const ScrDyn *scr_http_agent_opt(const ScrDyn *opts, const char *key) {
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return NULL;
  return scr_dyn_obj_get(opts, key, strlen(key));
}

/* JS truthiness of a checked-dynamic value (Node's `if (options.x)`). */
static bool scr_http_agent_truthy(const ScrDyn *v) {
  if (v == NULL) return false;
  switch (v->kind) {
    case SCR_DYN_NULL:
    case SCR_DYN_UNDEF: return false;
    case SCR_DYN_BOOL: return v->v.b;
    case SCR_DYN_NUM: return v->v.num != 0 && v->v.num == v->v.num;
    case SCR_DYN_STR: return v->v.str->len > 0;
    default: return true;
  }
}

/* Strict equality of two option values (`servername !== host`). */
static bool scr_http_agent_same(const ScrDyn *a, const ScrDyn *b) {
  if (a == NULL || b == NULL) return a == b;
  if (a->kind != b->kind) return false;
  if (a->kind == SCR_DYN_STR) {
    return a->v.str->len == b->v.str->len &&
           memcmp(a->v.str->data, b->v.str->data, a->v.str->len) == 0;
  }
  if (a->kind == SCR_DYN_NUM) return a->v.num == b->v.num;
  if (a->kind == SCR_DYN_BOOL) return a->v.b == b->v.b;
  return a == b;
}

/* A TLS option appended the way Node's `name += options.x` does it. A
 * typed reference (an array or buffer a native cell carries) answers the
 * checked-dynamic value it materializes to first. False when the text
 * cannot be produced — a throwing getter, a Symbol, a failing coercion —
 * with that exception pending: Node's `name += value` throws there and
 * names the key no further. */
static bool scr_http_agent_put_text(ScrJsonBuf *b, const ScrDyn *v) {
  /* The conversion below runs program code (Symbol.toPrimitive, toString),
   * which can delete the option that owns `v`; Node's `name += value` keeps
   * the value it read, so hold it for the conversion. */
  ScrDyn *held = v != NULL ? scr_dyn_retain((ScrDyn *)v) : NULL;
  ScrDyn *view = v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(v) : NULL;
  if (v->kind == SCR_DYN_TYPED_REF && view == NULL) { /* the exception is pending */
    scr_dyn_release(held);
    return false;
  }
  if (view != NULL) v = view;
  ScrStr *s = scr_dyn_string_coerce(v);
  /* A proxy's ToString answers "" with its failed conversion pending. */
  bool ok = s != NULL && !scr_exc_pending();
  if (ok) {
    for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);
  }
  scr_str_release(s);
  if (view) scr_dyn_release(view);
  scr_dyn_release(held);
  return ok;
}

/* A pfx entry (or its buf/passphrase) is interpolated into the key as a
 * template literal, so the program's ToString runs: a plain object's own
 * toString answers the text (or throws), where the option's own text path
 * answers the class tag. Node's `${entry}` does the same. */
static bool scr_http_agent_put_entry(ScrJsonBuf *b, const ScrDyn *v) {
  /* The entry's toString can delete the pfx member (or the option) that
   * owns it; the value being converted stays alive, as Node's reference
   * does. */
  ScrDyn *held = v != NULL ? scr_dyn_retain((ScrDyn *)v) : NULL;
  ScrDyn *view = v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(v) : NULL;
  if (v->kind == SCR_DYN_TYPED_REF && view == NULL) { /* the exception is pending */
    scr_dyn_release(held);
    return false;
  }
  const ScrDyn *value = view != NULL ? view : v;
  bool ok;
  if (value->kind == SCR_DYN_OBJ || value->kind == SCR_DYN_PROXY) {
    ScrStr *s = scr_dyn_string_coerce_js(value);
    ok = s != NULL && !scr_exc_pending();
    if (ok) {
      for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);
    }
    scr_str_release(s);
  } else {
    ok = scr_http_agent_put_text(b, value);
  }
  if (view) scr_dyn_release(view);
  scr_dyn_release(held);
  return ok;
}

/* Node's getName for pfx: a value that is not an array appends
 * String(value) (the passphrase is not part of it); an array appends each
 * entry's `buf` (or the entry) and `passphrase` (or the option's), each
 * between colons. False with the failure pending when an entry read or a
 * conversion throws: Node's iterator reads each index through the
 * prototype chain, so a hole whose inherited getter throws stops the key
 * with that error. */
static bool scr_http_agent_put_pfx(ScrJsonBuf *b, const ScrDyn *pfx, const ScrDyn *pass) {
  /* The option is borrowed from the caller's record, and an entry's toString
   * (or a passphrase conversion) is program code that can delete the
   * initializer's only owning property for it. Hold the value for the whole
   * walk, as Node's local iterator reference does. */
  ScrDyn *pfx_held = pfx->rc == SIZE_MAX ? NULL : scr_dyn_retain((ScrDyn *)pfx);
  ScrDyn *view = pfx->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(pfx) : NULL;
  if (pfx->kind == SCR_DYN_TYPED_REF && view == NULL) { /* the exception is pending */
    scr_dyn_release(pfx_held);
    return false;
  }
  const ScrDyn *value = view != NULL ? view : pfx;
  bool ok = true;
  if (value->kind != SCR_DYN_ARR) {
    ok = scr_http_agent_put_entry(b, value);
  } else {
    size_t n = (size_t)scr_dyn_arr_len(value);
    for (size_t i = 0; i < n; i++) {
      ScrDyn *item = scr_dyn_arr_at(value, (double)i);
      if (item == NULL) {
        ok = false; /* a hole's inherited getter threw */
        break;
      }
      ScrDyn *itemView =
          item->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(item) : NULL;
      if (item->kind == SCR_DYN_TYPED_REF && itemView == NULL) {
        scr_dyn_release(item);
        ok = false;
        break;
      }
      const ScrDyn *entry = itemView != NULL ? itemView : item;
      const ScrDyn *raw = entry;
      const ScrDyn *pair = pass;
      if (entry->kind == SCR_DYN_OBJ) {
        const ScrDyn *buf = scr_dyn_obj_get(entry, "buf", 3);
        const ScrDyn *own = scr_dyn_obj_get(entry, "passphrase", 10);
        if (buf != NULL && scr_http_agent_truthy(buf)) raw = buf;
        if (own != NULL && scr_http_agent_truthy(own)) pair = own;
      }
      /* The buf conversion runs program code that can delete this entry's
       * members (its own passphrase included) or the option's passphrase:
       * hold both values before converting either, so the second conversion
       * still reads the values Node's local references keep. */
      ScrDyn *raw_hold = raw != NULL ? scr_dyn_retain((ScrDyn *)raw) : NULL;
      ScrDyn *pair_hold = pair != NULL ? scr_dyn_retain((ScrDyn *)pair) : NULL;
      scr_jb_putc(b, ':');
      ok = scr_http_agent_put_entry(b, raw_hold);
      if (ok) {
        scr_jb_putc(b, ':');
        ok = scr_http_agent_put_entry(b, pair_hold != NULL ? pair_hold : scr_dyn_undefined());
      }
      scr_dyn_release(raw_hold);
      scr_dyn_release(pair_hold);
      if (itemView) scr_dyn_release(itemView);
      scr_dyn_release(item);
      if (!ok) break;
    }
  }
  if (view) scr_dyn_release(view);
  scr_dyn_release(pfx_held);
  return ok;
}

static ScrStr *scr_http_agent_public_name(const ScrDyn *opts, bool secure) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  /* The host is read once here and compared again at the servername field,
   * after conversions that run program code and can delete the option: hold
   * it for the whole key, as Node's local reference does. */
  const ScrDyn *host_borrowed = scr_http_agent_opt(opts, "host");
  ScrDyn *host_hold = host_borrowed != NULL ? scr_dyn_retain((ScrDyn *)host_borrowed) : NULL;
  const ScrDyn *host = host_hold;
  ScrDyn *pass_hold = NULL;
  if (scr_http_agent_truthy(host)) {
    if (!scr_http_agent_put_text(&b, host)) goto pending;
  } else {
    scr_jb_puts(&b, "localhost");
  }
  scr_jb_putc(&b, ':');
  const ScrDyn *port = scr_http_agent_opt(opts, "port");
  if (scr_http_agent_truthy(port) && !scr_http_agent_put_text(&b, port)) goto pending;
  scr_jb_putc(&b, ':');
  const ScrDyn *laddr = scr_http_agent_opt(opts, "localAddress");
  if (scr_http_agent_truthy(laddr) && !scr_http_agent_put_text(&b, laddr)) goto pending;
  const ScrDyn *family = scr_http_agent_opt(opts, "family");
  if (family != NULL && family->kind == SCR_DYN_NUM &&
      (family->v.num == 4 || family->v.num == 6)) {
    scr_jb_putc(&b, ':');
    scr_jb_putc(&b, family->v.num == 4 ? '4' : '6');
  }
  const ScrDyn *spath = scr_http_agent_opt(opts, "socketPath");
  if (scr_http_agent_truthy(spath)) {
    scr_jb_putc(&b, ':');
    if (!scr_http_agent_put_text(&b, spath)) goto pending;
  }
  if (!secure) {
    scr_dyn_release(host_hold);
    return scr_jb_finish(&b);
  }
  /* https.Agent's fields, in Node's order; a truthy option appends
   * String(value) after the field's own ':' (an absent one leaves the
   * colon), and the definedness-tested ones append anything but undefined. */
  {
    static const struct {
      const char *key;
      int kind; /* 0 truthy text, 1 defined text, 2 servername, 3 pfx,
                 * 4 sigalgs JSON */
    } fields[] = {
      { "ca", 0 }, { "cert", 0 }, { "clientCertEngine", 0 }, { "ciphers", 0 },
      { "key", 0 }, { "pfx", 3 }, { "rejectUnauthorized", 1 }, { "servername", 2 },
      { "minVersion", 0 }, { "maxVersion", 0 }, { "secureProtocol", 0 }, { "crl", 0 },
      { "honorCipherOrder", 1 }, { "ecdhCurve", 0 }, { "dhparam", 0 },
      { "secureOptions", 1 }, { "sessionIdContext", 0 }, { "sigalgs", 4 },
      { "privateKeyIdentifier", 0 }, { "privateKeyEngine", 0 },
    };
    /* The passphrase is read before the fields but used by pfx, after the
     * earlier fields' conversions may have run program code that deletes
     * it: hold it across the loop. */
    const ScrDyn *pass_borrowed = scr_http_agent_opt(opts, "passphrase");
    pass_hold = pass_borrowed != NULL ? scr_dyn_retain((ScrDyn *)pass_borrowed) : NULL;
    const ScrDyn *pass = pass_hold;
    for (size_t i = 0; i < sizeof fields / sizeof fields[0]; i++) {
      const ScrDyn *v = scr_http_agent_opt(opts, fields[i].key);
      scr_jb_putc(&b, ':');
      switch (fields[i].kind) {
        case 0:
          if (scr_http_agent_truthy(v) && !scr_http_agent_put_text(&b, v)) goto pending;
          break;
        case 1:
          if (v != NULL && v->kind != SCR_DYN_UNDEF && !scr_http_agent_put_text(&b, v))
            goto pending;
          break;
        case 2:
          if (scr_http_agent_truthy(v) && !scr_http_agent_same(v, host) &&
              !scr_http_agent_put_text(&b, v))
            goto pending;
          break;
        case 3:
          if (scr_http_agent_truthy(v) && !scr_http_agent_put_pfx(&b, v, pass)) goto pending;
          break;
        case 4:
          if (scr_http_agent_truthy(v)) {
            /* JSON serialization runs the program's toJSON/getters: the
             * value stays alive across them. */
            ScrDyn *held = v != NULL ? scr_dyn_retain((ScrDyn *)v) : NULL;
            scr_jb_put_dyn(&b, v);
            scr_dyn_release(held);
            if (scr_exc_pending()) goto pending;
          }
          break;
        default: break;
      }
    }
    scr_dyn_release(pass_hold);
  }
  scr_dyn_release(host_hold);
  return scr_jb_finish(&b);
pending:
  /* Node's `name += value` throws at the failing field: the key is not
   * answered, and the exception reaches the caller. */
  {
    ScrStr *unused = scr_jb_finish(&b);
    scr_str_release(unused);
  }
  scr_dyn_release(pass_hold);
  scr_dyn_release(host_hold);
  return NULL;
}

/* A registered agent (+1), the half of new http.Agent(opts) after option
 * validation. */
static ScrHttpAgent *scr_http_agent_alloc(bool secure, bool keep_alive, double ka_msecs,
                                          double max_sockets, double max_free, double max_total,
                                          double timeout_ms, double port, bool fifo) {
  scr_http_install();
  ScrHttpAgent *a = calloc(1, sizeof *a);
  if (!a) scr_http_oom();
  a->rc = 1;
  a->sock_count = calloc(1, sizeof *a->sock_count);
  if (!a->sock_count) scr_http_oom();
  a->sock_count->rc = 1;
  a->secure = secure;
  a->keep_alive = keep_alive;
  a->fifo = fifo;
  {
    ScrStr *sched = scr_str_new(fifo ? "fifo" : "lifo", 4);
    a->scheduling_val = scr_dyn_new_str(sched);
    scr_str_release(sched);
  }
  a->ka_msecs = ka_msecs >= 0 ? ka_msecs : 1000;
  a->max_sockets = max_sockets >= 0 ? max_sockets : (double)INFINITY;
  a->max_free = max_free >= 0 ? max_free : 256;
  /* Node's validateNumber(options.maxTotalSockets, 'maxTotalSockets', 1)
   * runs in the constructor, before the agent exists (see
   * scr_http_agent_new); a negative value here means the option was absent. */
  a->max_total = max_total >= 0 ? max_total : (double)INFINITY;
  a->timeout_ms = timeout_ms;
  /* an agent-options `port` merges under portless request options (Node
   * merges agent options into each connection) — the settable
   * defaultPort carries it */
  a->default_port = port >= 0 ? port : secure ? 443 : 80;
  /* registry (+1): the atexit sweep breaks agent↔client edges a program
   * legitimately leaves in flight */
  a->in_registry = true;
  a->next = scr_http_agents;
  scr_http_agents = scr_http_agent_retain(a);
  return a;
}

ScrDyn *scr_http_agent_new(bool secure, bool keep_alive, double ka_msecs,
                            double max_sockets, double max_free, bool has_max_total,
                            double max_total, double timeout_ms, double port /* < 0 = unset */,
                            const ScrDyn *scheduling) {
  scr_http_install();
  /* Node's validateNumber(maxTotalSockets, 'maxTotalSockets', 1): zero,
   * a negative value and NaN are out of range, and the constructor throws
   * before the agent exists. */
  if (has_max_total && (isnan(max_total) || max_total < 1)) {
    char recv[48], msg[176];
    scr_num_received(max_total, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"maxTotalSockets\" is out of range. It must be >= 1. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  /* Node: options.scheduling || 'lifo', then validateOneOf */
  bool fifo = false;
  if (scheduling != NULL && scr_dyn_truthy(scheduling)) {
    const ScrStr *s = scheduling->kind == SCR_DYN_STR ? scheduling->v.str : NULL;
    if (s != NULL && s->len == 4 && memcmp(s->data, "fifo", 4) == 0) fifo = true;
    else if (s == NULL || s->len != 4 || memcmp(s->data, "lifo", 4) != 0) {
      scr_dyn_arg_value_fail("scheduling", "must be one of: 'fifo', 'lifo'", scheduling);
      return NULL;
    }
  }
  ScrHttpAgent *a = scr_http_agent_alloc(secure, keep_alive, ka_msecs, max_sockets, max_free,
                                         has_max_total ? max_total : -1, timeout_ms, port, fifo);
  ScrDyn *d = scr_dyn_new_handle(a, SCR_DYNH_HTTP_AGENT);
  scr_http_agent_release(a); /* the handle's retain holds it */
  return d;
}

/* http.globalAgent / https.globalAgent: Node's
 * new Agent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 }),
 * created on first use. Borrowed (the thread keeps it until exit). */
static SCR_TL ScrDyn *scr_http_global_agents[2];

const ScrDyn *scr_http_global_agent(bool secure) {
  ScrDyn **slot = &scr_http_global_agents[secure ? 1 : 0];
  if (*slot == NULL) *slot = scr_http_agent_new(secure, true, -1, -1, -1, false, -1, 5000, -1, NULL);
  return *slot;
}

/* The global agent only if the program created one. A fetch-only program
 * never reads http.globalAgent, and this lookup must not create it there:
 * the handle's ops come from the http unit such a program does not link. */
const ScrDyn *scr_http_global_agent_existing(bool secure) {
  return scr_http_global_agents[secure ? 1 : 0];
}

/* http.globalAgent as a value (+1). */
ScrDyn *scr_http_global_agent_value(bool secure) {
  return scr_dyn_retain((ScrDyn *)scr_http_global_agent(secure));
}

/* agent.destroy(): tears down every listed connection (actives destroy
 * their sockets, queued dials never start) — Node destroys in-use
 * sockets too; there is no free pool here. */
static void scr_http_agent_destroy(ScrHttpAgent *a) {
  a->destroyed = true;
  /* Idle pooled sockets close; each leaves the bookkeeping at its own
   * 'close', as Node's do, so freeSockets still lists them right after
   * destroy() and empties as they settle. */
  size_t nfree = 0;
  for (ScrHttpAgentFree *f = a->free_socks; f; f = f->next) nfree++;
  if (nfree != 0) {
    ScrNetSocket **socks = malloc(nfree * sizeof *socks);
    if (!socks) scr_http_oom();
    size_t i = 0;
    for (ScrHttpAgentFree *f = a->free_socks; f != NULL && i < nfree; f = f->next)
      socks[i++] = scr_net_sock_retain(f->sock);
    for (size_t k = 0; k < i; k++) {
      scr_net_sock_destroy(socks[k]);
      scr_net_sock_release(socks[k]);
    }
    free(socks);
  }
  /* destroying sockets detaches entries re-entrantly — walk a snapshot */
  for (;;) {
    ScrHttpClientReq *victim = NULL;
    for (ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
      if (e->client->sock && !e->client->close_emitted) {
        victim = e->client;
        break;
      }
    }
    if (!victim) break;
    scr_http_client_agent_detach(victim); /* leaves the list first */
    scr_net_sock_destroy(victim->sock);
  }
}

/* The socketPath option of the next request built through
 * scr_http_request_agent_ex (borrowed; the caller keeps it alive across
 * the call), like https's servername: that request dials the Unix socket
 * instead of host:port, and the agent keys its sockets by the path, as
 * Node's getName does. */
static SCR_TL ScrStr *scr_http_next_socket_path = NULL;
/* The Unix-socket dialer, set by the runtime options path that sets the
 * path; a pointer (not static) so ordinary requests do not link the
 * Unix-socket half of the net unit. */
extern SCR_TL ScrNetSocket *(*scr_http_socket_dialer)(ScrStr *path, bool deferred);
SCR_TL ScrNetSocket *(*scr_http_socket_dialer)(ScrStr *path, bool deferred) = NULL;

/* A request through agent `ag`: an idle pooled socket for the request's
 * name (and pool_key) serves it, a free slot dials, and otherwise it
 * queues. socket_path (borrowed, nullable) dials a Unix socket. */
static ScrHttpClientReq *scr_http_request_pooled(ScrHttpAgent *ag, ScrStr *host /*borrowed*/,
                                                 double port, ScrStr *path /*borrowed*/,
                                                 ScrStr *method /*borrowed*/, double timeout_ms,
                                                 ScrArr *header_pairs /*borrowed*/, bool auto_end,
                                                 ScrClosure *cb /*moves, nullable*/,
                                                 ScrHttpRespFn fn, int default_port,
                                                 void (*wrap)(ScrNetSocket *, void *),
                                                 void *wrap_ctx, ScrStr *pool_key /*borrowed*/,
                                                 ScrStr *socket_path /*borrowed*/,
                                                 bool option_headers, bool transport_internal) {
  /* the constructor's checks come before the agent takes or dials a socket;
   * option_headers says the pairs are an options record's, not fetch()'s */
  if (!scr_http_request_checks(option_headers ? host : NULL, path, method,
                               option_headers ? header_pairs : NULL)) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  double p = port >= 0 ? port
           : ag->default_port > 0 ? ag->default_port
           : (double)default_port;
  char portbuf[16];
  int portn = snprintf(portbuf, sizeof portbuf, "%d", (int)p);
  ScrStr *name = scr_http_agent_name(host->data, host->len, portbuf, (size_t)portn,
                                      NULL, 0, 0, socket_path ? socket_path->data : NULL,
                                      socket_path ? socket_path->len : 0);
  const ScrDyn *global_agent = scr_http_global_agent_existing(default_port == 443);
  bool env_proxy = global_agent != NULL && global_agent->kind == SCR_DYN_HANDLE &&
                   global_agent->v.handle.ptr == (void *)ag;
  /* The proxy policy decides before the agent takes or defers a socket: a
   * proxied request never reuses a direct pooled connection and never gets
   * an origin-bound deferred dial, and a configured proxy that cannot be
   * used throws here, before anything is dialed. */
  /* an explicit socketPath names the destination: the proxy never covers it */
  bool proxied = env_proxy && socket_path == NULL &&
                 scr_http_proxy_configured(wrap != NULL, host, p);
  if (scr_exc_pending()) {
    if (cb) scr_closure_release(cb);
    scr_str_release(name);
    return NULL;
  }
  /* a covered request's target is checked before the agent takes, defers or
   * creates any socket: a rejected target leaves nothing behind */
  if (proxied && !scr_http_proxy_target_valid(host, p, path,
                                              option_headers ? header_pairs : NULL,
                                              wrap != NULL)) {
    if (cb) scr_closure_release(cb);
    scr_str_release(name);
    return NULL;
  }
  /* a free pooled socket for the name serves the request right away; a
   * proxied request never takes one, since the pool holds direct dials */
  ScrHttpAgentFree *reuse =
      !proxied && ag->keep_alive ? scr_http_agent_free_take(ag, name, pool_key) : NULL;
  /* the agent's limits cover proxied requests too */
  bool queue = reuse == NULL && (scr_http_agent_active(ag, name) >= ag->max_sockets ||
                                 (double)ag->sock_count->n >= ag->max_total);
  ScrNetSocket *presock = NULL;
  if (proxied) {
    if (queue || reuse != NULL) {
      /* a waiting request's dial targets the proxy, never the origin */
      ScrHttpProxyTarget target;
      if (scr_http_proxy_resolve(host, p, wrap != NULL, &target)) {
        presock = scr_net_connect_deferred(target.port, target.host);
        scr_str_release(target.host);
        scr_str_release(target.auth);
      }
    }
  } else if (socket_path != NULL) {
    presock = scr_http_socket_dialer(socket_path, queue || reuse != NULL);
  } else if (queue || reuse != NULL) {
    presock = scr_net_connect_deferred(p, host);
  }
  ScrHttpClientReq *c = scr_http_request_impl(host, p, path, method, timeout_ms, header_pairs,
                                               cb, fn, default_port, wrap, wrap_ctx,
                                               env_proxy && socket_path == NULL, presock,
                                               transport_internal);
  if (c == NULL) { /* a constructor check threw: nothing registered */
    if (reuse != NULL) scr_http_agent_free_untake(ag, reuse); /* back to the list it came from */
    scr_str_release(name);
    return NULL;
  }
  c->pool_key = pool_key ? scr_str_retain(pool_key) : NULL;
  if (ag->timeout_ms >= 0 && timeout_ms <= 0) {
    c->timeout_ms = ag->timeout_ms;
    scr_net_sock_set_timeout(c->sock, ag->timeout_ms);
  }
  if (reuse != NULL) {
    /* 'socket' precedes the 'finish' the rebind queues */
    scr_http_client_socket_assigned(c);
    scr_http_client_rebind(c, reuse, true);
  } else if (!queue) {
    scr_http_conn_count(c->conn, ag->sock_count, ag); /* dialed now */
  }
  c->agent = scr_http_agent_retain(ag);
  ScrHttpAgentEnt *e = calloc(1, sizeof *e);
  if (!e) scr_http_oom();
  e->name = name; /* ownership moves */
  e->client = scr_http_client_retain(c);
  e->queued = queue;
  if (queue) ag->nqueued++;
  e->prev = ag->ents_last;
  if (ag->ents_last) ag->ents_last->next = e;
  else ag->ents = e;
  ag->ents_last = e;
  c->agent_ent = e;
  /* a proxied request that could not start may be able to now that serving
   * it cannot take a pooled connection (and idle ones may be reclaimed) */
  if (queue && proxied) scr_http_agent_pump_pass(ag, NULL);
  return scr_http_client_constructed(c, auto_end);
}

ScrHttpClientReq *scr_http_request_agent_ex(ScrStr *host /*borrowed*/, double port,
                                             ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn, int default_port,
                                             void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                             ScrStr *pool_key /*borrowed, nullable*/) {
  ScrStr *socket_path = scr_http_next_socket_path;
  scr_http_next_socket_path = NULL;
  /* the null/undefined arms: the scheme's global agent, like Node */
  if (agent == NULL || agent->kind == SCR_DYN_UNDEF || agent->kind == SCR_DYN_NULL)
    agent = scr_http_global_agent(default_port == 443);
  /* agent: false — Node's throwaway Agent: exactly this client's model.
   * It never keeps alive, so the head asks the server to close, after
   * Host, where Node's _storeHeader writes it; the request's own headers
   * do not list a Connection field. */
  if (agent->kind == SCR_DYN_BOOL && !agent->v.b) {
    /* the constructor's checks come before a Unix socket is dialed */
    if (!scr_http_request_checks(host, path, method, header_pairs)) {
      if (cb) scr_closure_release(cb);
      return NULL;
    }
    double p = port >= 0 ? port : (double)default_port;
    ScrNetSocket *presock = socket_path != NULL ? scr_http_socket_dialer(socket_path, false) : NULL;
    ScrHttpClientReq *c = scr_http_request_impl(host, p, path, method, timeout_ms, header_pairs,
                                                 cb, fn, default_port, wrap, wrap_ctx, false,
                                                 presock, false);
    if (c != NULL) c->one_shot = true;
    return scr_http_client_constructed(c, auto_end);
  }
  if (agent->kind != SCR_DYN_HANDLE || agent->v.handle.tag != SCR_DYNH_HTTP_AGENT) {
    if (cb) scr_closure_release(cb);
    scr_dyn_arg_type_fail("options.agent", "an instance of http.Agent, false, null, or undefined", agent);
    return NULL;
  }
  return scr_http_request_pooled((ScrHttpAgent *)agent->v.handle.ptr, host, port, path, method,
                                 timeout_ms, header_pairs, auto_end, cb, fn, default_port, wrap,
                                 wrap_ctx, pool_key, socket_path, true, false);
}

/* http.request's `protocol` option before the request is built: Node's
 * ClientRequest compares the declared scheme against the agent's (the
 * calling module's when the options carry no Agent value) and throws
 * ERR_INVALID_PROTOCOL before it dials. A falsy value means "the agent's",
 * so there is nothing to check; every other value coerces for the
 * message, as Node's template does. Borrows the option value and the
 * agent value. */
static void scr_http_client_protocol_check_impl(const ScrDyn *protocol, bool secure,
                                                 const ScrDyn *agent) {
  if (protocol == NULL || !scr_dyn_truthy(protocol)) return;
  if (agent != NULL && agent->kind == SCR_DYN_HANDLE && agent->v.handle.tag == SCR_DYNH_HTTP_AGENT)
    secure = ((ScrHttpAgent *)agent->v.handle.ptr)->secure;
  const char *expected = secure ? "https:" : "http:";
  ScrStr *p = scr_dyn_string_coerce_js(protocol);
  if (p == NULL) return; /* the coercion threw (a symbol, say) */
  if (p->len != strlen(expected) || memcmp(p->data, expected, p->len) != 0) {
    char msg[192];
    int n = snprintf(msg, sizeof msg, "Protocol \"%.*s\" not supported. Expected \"%s\"",
                     (int)(p->len < 64 ? p->len : 64), p->data, expected);
    scr_str_release(p);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_PROTOCOL");
    return;
  }
  scr_str_release(p);
}

void scr_http_client_protocol_check(const ScrDyn *protocol, bool secure) {
  scr_http_client_protocol_check_impl(protocol, secure, NULL);
}

void scr_http_client_protocol_check_agent(const ScrDyn *protocol, bool secure,
                                           const ScrDyn *agent) {
  scr_http_client_protocol_check_impl(protocol, secure, agent);
}

/* The agents fetch() dispatches through, like undici's global dispatcher:
 * keep-alive connections per origin with no socket limit and no timeout on
 * a request in flight; an idle connection closes after 4 s, or the server's
 * Keep-Alive hint less one second when that is shorter. */
static SCR_TL ScrHttpAgent *scr_http_fetch_agents[2];

ScrHttpClientReq *scr_http_fetch_request(bool secure, ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          ScrArr *header_pairs /*borrowed*/, int default_port,
                                          void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                          ScrStr *pool_key /*borrowed*/) {
  ScrHttpAgent **slot = &scr_http_fetch_agents[secure ? 1 : 0];
  if (*slot == NULL) {
    *slot = scr_http_agent_alloc(secure, true, -1, -1, -1, -1, -1, -1, false);
    (*slot)->idle_ms = 4000;
  }
  return scr_http_request_pooled(*slot, host, port, path, method, 0, header_pairs, false, NULL, NULL,
                                 default_port, wrap, wrap_ctx, pool_key, NULL, false, true);
}

ScrHttpClientReq *scr_http_request_agent(ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                          bool auto_end, const ScrDyn *agent /*borrowed*/,
                                          ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn) {
  return scr_http_request_agent_ex(host, port, path, method, timeout_ms, header_pairs, auto_end,
                                    agent, cb, fn, 80, NULL, NULL, NULL);
}

/* The atexit sweep: break agent↔client edges a program leaves in flight
 * (queued dials that never ran) so the RC audit sees a clean heap. */
static void scr_http_agents_cleanup(void) {
  for (size_t i = 0; i < 2; i++) {
    scr_dyn_release(scr_http_global_agents[i]);
    scr_http_global_agents[i] = NULL;
    if (scr_http_fetch_agents[i]) scr_http_agent_release(scr_http_fetch_agents[i]);
    scr_http_fetch_agents[i] = NULL;
  }
  while (scr_http_agents) {
    ScrHttpAgent *a = scr_http_agents;
    scr_http_agents = a->next;
    a->in_registry = false;
    ScrHttpAgentEnt *e = a->ents;
    a->ents = a->ents_last = NULL;
    a->nqueued = 0;
    while (e) {
      ScrHttpAgentEnt *next = e->next;
      e->client->agent_ent = NULL;
      if (e->client->agent) {
        scr_http_agent_release(e->client->agent);
        e->client->agent = NULL;
      }
      scr_str_release(e->name);
      scr_http_client_release(e->client);
      free(e);
      e = next;
    }
    scr_http_agent_release(a);
  }
}

/* Exit-time registry cleanup (the net-unit precedent): clients a program
 * legitimately leaves in flight at exit release their listeners and
 * registry references so the RC audit sees a clean heap. */
static void scr_http_clients_cleanup(void) {
  while (scr_http_clients) {
    ScrHttpClientReq *c = scr_http_clients;
    scr_net_ls_drop(&c->resp_ls);
    scr_net_ls_drop(&c->err_ls);
    scr_net_ls_drop(&c->timeout_ls);
    scr_net_ls_drop(&c->close_ls);
    scr_net_ls_drop(&c->upgrade_ls);
    scr_net_ls_drop(&c->connect_ls);
    scr_net_ls_drop(&c->drain_ls);
    scr_http_client_unregister(c);
  }
}

/* The response-callback adapters: res arrives +1; the zero-param shape
 * releases it. */
void scr_http_resp_thunk0(ScrClosure *cb, ScrHttpReq *res) {
  scr_http_req_release(res);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_http_resp_thunk_res(ScrClosure *cb, ScrHttpReq *res) {
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, res);
}

/* ── checked-dynamic handle dispatch (SCR_DYN_HANDLE ops) ──────────────
 *
 * The receiver surface behind `server.on('request', mustCall((req, res)
 * => ...))`: the mustCall wrapper makes the listener dyn, req/res box
 * into the checked-dynamic tree as HANDLE values, and member uses inside the listener
 * body dispatch HERE — onto the very entry points the static lowerings
 * use, with per-argument gates shaped like Node's (the libCall signature
 * table in validate.ts is the modeled surface; this dispatcher mirrors
 * it name for name).
 *
 * Honesty ladder (the scr_dyn_invoke stance):
 *   - modeled member: the static entry point's exact semantics;
 *   - a member the class HAS but this table does not model: a
 *     "not supported yet" Error instead of a wrong result;
 *   - anything else: Node's "<spelling> is not a function" for calls,
 *     the undefined singleton for reads (the checked-dynamic tree's own-property answer;
 *     SEMANTICS.md documents the remainder).
 *
 * Ownership: invoke/get/set receive BORROWED handles/args and answer
 * owned (+1) results; listener registrations retain the dyn callback
 * into a runtime-built adapter closure (scr_dyn_listener_closure*). */

static void scr_http_dynh_unsupported(const char *cls, const char *member, const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'%s.prototype.%s' on a dynamic value is not supported yet%s%s",
                   cls, member, what ? " — " : "", what ? what : "");
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
}

static void scr_http_dynh_not_fn(const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

static void scr_http_dynh_event_unsupported(const char *cls, const ScrDyn *name) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "listening for '");
  if (name->kind == SCR_DYN_STR) {
    scr_jb_write(&b, name->v.str->data, name->v.str->len);
  }
  scr_jb_puts(&b, "' on a dynamic ");
  scr_jb_puts(&b, cls);
  scr_jb_puts(&b, " is not supported yet");
  { ScrStr *refused = scr_jb_finish(&b); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
}

static bool scr_http_dynh_name_is(const ScrDyn *name, const char *lit) {
  size_t n = strlen(lit);
  return name->kind == SCR_DYN_STR && name->v.str->len == n &&
         memcmp(name->v.str->data, lit, n) == 0;
}

static bool scr_http_dynh_in(const char *m, const char *const *names) {
  for (size_t i = 0; names[i]; i++) {
    if (strcmp(m, names[i]) == 0) return true;
  }
  return false;
}

/* The registration-family gate shared by every handle class: on/once/
 * addListener (prepend* is unmodeled — these per-event lists know no
 * front). Answers the once flag; leaves reg=false for other names. */
static bool scr_http_dynh_reg(const char *method, bool *once) {
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) {
    *once = false;
    return true;
  }
  if (strcmp(method, "once") == 0) {
    *once = true;
    return true;
  }
  return false;
}

/* String/Buffer chunk gate (res.end/res.write/socket.write): answers
 * which flavor, throws Node's ERR_INVALID_ARG_TYPE otherwise. */
static bool scr_http_dynh_chunk_ok(const ScrDyn *chunk) {
  if (chunk->kind == SCR_DYN_STR || chunk->kind == SCR_DYN_BYTES) return true;
  scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
  return false;
}

/* An optional trailing encoding argument on write/end: utf8 spellings
 * pass through (string chunks already carry utf8 bytes); every other
 * real Node encoding decodes the STRING chunk through Buffer.from's
 * decoder into *out (+1; buffer chunks ignore the encoding, Node);
 * unknown names throw Node's ERR_UNKNOWN_ENCODING. False = exception
 * pending. */
static bool scr_http_dynh_encode(const ScrDyn *chunk, const ScrDyn *enc, ScrBytes **out) {
  *out = NULL;
  if (enc->kind != SCR_DYN_STR || !scr_bytes_is_encoding(enc->v.str)) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Unknown encoding: ");
    if (enc->kind == SCR_DYN_STR) {
      for (size_t i = 0; i < enc->v.str->len && i < 64; i++) scr_jb_putc(&b, enc->v.str->data[i]);
    }
    ScrStr *msg = scr_jb_finish(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_UNKNOWN_ENCODING");
    scr_str_release(msg);
    return false;
  }
  if (chunk->kind != SCR_DYN_STR) return true; /* buffers carry their bytes */
  /* lowercase + alias normalization down to scr_bytes_from_str's arms */
  char low[10];
  size_t n = enc->v.str->len < 9 ? enc->v.str->len : 9;
  for (size_t i = 0; i < n; i++) {
    char c = enc->v.str->data[i];
    low[i] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
  }
  low[n] = 0;
  const char *canon = low;
  if (strcmp(low, "utf8") == 0 || strcmp(low, "utf-8") == 0) return true; /* passthrough */
  if (strcmp(low, "binary") == 0) canon = "latin1";
  else if (strcmp(low, "ucs2") == 0 || strcmp(low, "ucs-2") == 0 || strcmp(low, "utf-16le") == 0) canon = "utf16le";
  ScrStr *cs = scr_str_new(canon, strlen(canon));
  *out = scr_bytes_from_str(chunk->v.str, cs);
  scr_str_release(cs);
  return true;
}

/* ── write/end with the extra arguments (encoding, callback) ──────────
 * A typed call may carry an encoding for a string chunk and a callback that
 * runs once the chunk is flushed: OutgoingMessage.write(chunk[, encoding]
 * [, callback]) and end([data[, encoding]][, callback]). The arguments
 * cross as checked-dynamic values — the chunk is a string or a Buffer, the
 * encoding applies only to a string (a buffer ignores it, as in Node), and
 * the callback is a function. */

/* The string chunk in `encoding` (+1), or NULL when the chunk carries its
 * own bytes or no encoding was given; *failed is set with the exception
 * pending for an unknown encoding. */
static ScrBytes *scr_http_typed_encoded(const ScrDyn *chunk, const ScrDyn *encoding, bool *failed) {
  *failed = false;
  if (chunk->kind != SCR_DYN_STR) return NULL;
  if (encoding->kind == SCR_DYN_UNDEF || encoding->kind == SCR_DYN_NULL) return NULL;
  ScrBytes *out = NULL;
  if (!scr_http_dynh_encode(chunk, encoding, &out)) {
    *failed = true;
    return NULL;
  }
  return out;
}

bool scr_http_res_write_args(ScrHttpRes *r, const ScrDyn *chunk, const ScrDyn *encoding,
                             const ScrDyn *callback) {
  if (!scr_http_dynh_chunk_ok(chunk)) return false;
  bool failed = false;
  ScrBytes *decoded = scr_http_typed_encoded(chunk, encoding, &failed);
  if (failed) return false;
  if (callback->kind == SCR_DYN_FUNC)
    scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(callback));
  bool accepted;
  if (decoded != NULL) {
    accepted = scr_http_res_write_bytes(r, decoded);
    scr_bytes_release(decoded);
  } else if (chunk->kind == SCR_DYN_STR) {
    accepted = scr_http_res_write_str(r, chunk->v.str);
  } else {
    accepted = scr_http_res_write_bytes(r, chunk->v.bytes);
  }
  return accepted;
}

void scr_http_res_end_args(ScrHttpRes *r, const ScrDyn *chunk, const ScrDyn *encoding,
                           const ScrDyn *callback) {
  bool has_body = chunk->kind != SCR_DYN_UNDEF && chunk->kind != SCR_DYN_NULL;
  if (!has_body) {
    if (callback->kind == SCR_DYN_FUNC)
      scr_http_res_on_end_callback(r, scr_dyn_listener_closure0(callback));
    scr_http_res_end(r);
    return;
  }
  if (!scr_http_dynh_chunk_ok(chunk)) return;
  bool failed = false;
  ScrBytes *decoded = scr_http_typed_encoded(chunk, encoding, &failed);
  if (failed) return;
  if (callback->kind == SCR_DYN_FUNC)
    scr_http_res_on_end_callback(r, scr_dyn_listener_closure0(callback));
  if (decoded != NULL) {
    scr_http_res_end_bytes(r, decoded);
    scr_bytes_release(decoded);
  } else if (chunk->kind == SCR_DYN_STR) {
    scr_http_res_end_str(r, chunk->v.str);
  } else {
    scr_http_res_end_bytes(r, chunk->v.bytes);
  }
}

/* Fires a stream callback with Node's error (code and message), the way the
 * generated error-listener adapters deliver one. */
static void scr_http_client_fire_error_cb(ScrClosure *listener, const char *code,
                                          const char *message) {
  ScrStr *text = scr_str_new(message, strlen(message));
  ScrError *err = scr_error_new(SCR_ERR_ERROR, text);
  scr_error_set_code(err, code);
  ScrError *saved = scr_event_error_payload;
  scr_event_error_payload = err;
  scr_dyn_listener_fire_err(listener, text);
  scr_event_error_payload = saved;
  scr_error_release(err);
  scr_str_release(text);
}

/* A write callback for a message that can no longer accept writes: queued
 * ahead of the write-after-end report so the callback runs first, as Node's
 * afterWrite does. */
static void scr_http_client_queue_late_write_cb(ScrHttpClientReq *c, const ScrDyn *callback) {
  ScrHttpWaeCb *p = malloc(sizeof *p);
  if (!p) scr_http_oom();
  p->c = scr_http_client_retain(c);
  p->listener = scr_dyn_listener_closure_err(callback);
  p->destroyed = false;
  p->als = scr_als_capture();
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WAE_CB, p);
}

bool scr_http_client_write_args(ScrHttpClientReq *c, const ScrDyn *chunk, const ScrDyn *encoding,
                                const ScrDyn *callback) {
  if (!scr_http_dynh_chunk_ok(chunk)) return false;
  /* A destroyed message answers a write's callback with
   * ERR_STREAM_DESTROYED, at 'close' (queued below, fired by settle); no
   * 'error' event, as Node's destroyed stream reports nothing more. */
  if ((c->destroyed || c->close_emitted) && callback->kind == SCR_DYN_FUNC) {
    if (c->close_emitted) {
      /* past 'close': answer through the queue like the other late
       * callbacks, with the destroyed stream's error */
      ScrHttpWaeCb *p = malloc(sizeof *p);
      if (!p) scr_http_oom();
      p->c = scr_http_client_retain(c);
      p->listener = scr_dyn_listener_closure_err(callback);
      p->destroyed = true;
      p->als = scr_als_capture();
      scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WAE_CB, p);
    } else {
      /* destroyed but not closed yet: settle answers it after 'close' */
      scr_net_ls_add(&c->destroy_cb_ls, scr_dyn_listener_closure0(callback), NULL, true);
    }
    return false;
  }
  if (c->destroyed || c->close_emitted) return false;
  /* a message that already ended accepts no more writes; the callback still
   * completes, and it never joins a list that will not fire */
  if (c->ended || c->writable_finished) {
    if (callback->kind == SCR_DYN_FUNC) scr_http_client_queue_late_write_cb(c, callback);
    /* Node reports a write after end on the message's 'error' list until the
     * response completes — including from the 'finish' listener, which runs
     * before the response's 'end' — with or without a callback; once the
     * response is done the callback alone is answered. */
    if (c->ended && !c->response_done && !c->destroyed && !c->close_emitted)
      scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_WAE, scr_http_client_retain(c));
    return false;
  }
  bool failed = false;
  ScrBytes *decoded = scr_http_typed_encoded(chunk, encoding, &failed);
  if (failed) return false;
  /* Node corks the message before it buffers the chunk (write_()), so the
   * callback's list follows where the bytes land: a chunk written before
   * the socket exists or while the message is corked waits in the message's
   * own buffer, and its callback moves to the socket's list at the cork
   * flush — never at an earlier write's completion. A destroyed message
   * drops those, as Node drops a write that never left the message. */
  scr_http_client_autocork(c);
  if (callback->kind == SCR_DYN_FUNC) {
    ScrNetLs *waiting = c->socket_emitted && c->corked == 0 ? &c->wcb_ls : &c->wcb_pre_ls;
    scr_net_ls_add(waiting, scr_dyn_listener_closure0(callback), NULL, true);
  }
  bool accepted;
  if (decoded != NULL) {
    accepted = scr_http_client_write_bytes(c, decoded);
    scr_bytes_release(decoded);
  } else if (chunk->kind == SCR_DYN_STR) {
    accepted = scr_http_client_write_str(c, chunk->v.str);
  } else {
    accepted = scr_http_client_write_bytes(c, chunk->v.bytes);
  }
  return accepted;
}

void scr_http_client_end_args(ScrHttpClientReq *c, const ScrDyn *chunk, const ScrDyn *encoding,
                              const ScrDyn *callback) {
  bool has_body = chunk->kind != SCR_DYN_UNDEF && chunk->kind != SCR_DYN_NULL;
  /* a destroyed request never answers an end() callback (Node drops it with
   * the destroyed stream's queued work) */
  if (c->destroyed || c->close_emitted) return;
  /* a late end(): the request already finished, so its callback completes
   * now instead of joining a list that will never fire */
  if (c->writable_finished) {
    /* Node answers a late end() callback synchronously, with its
     * already-finished error (the caller's next statement still sees it) */
    if (callback->kind == SCR_DYN_FUNC) {
      ScrClosure *cb = scr_dyn_listener_closure_err(callback);
      scr_http_client_fire_error_cb(cb, "ERR_STREAM_ALREADY_FINISHED",
                                    "Cannot call end after a stream was finished");
      scr_closure_release(cb);
    }
    return;
  }
  /* end(cb): the callback runs when the request's body has gone out, with or
   * without data in this call — ahead of the 'finish' listeners. */
  if (callback->kind == SCR_DYN_FUNC)
    scr_net_ls_add(&c->endcb_ls, scr_dyn_listener_closure0(callback), NULL, true);
  if (!has_body) {
    scr_http_client_end(c);
    return;
  }
  if (!scr_http_dynh_chunk_ok(chunk)) return;
  bool failed = false;
  ScrBytes *decoded = scr_http_typed_encoded(chunk, encoding, &failed);
  if (failed) return;
  if (decoded != NULL) {
    scr_http_client_end_bytes(c, decoded);
    scr_bytes_release(decoded);
  } else if (chunk->kind == SCR_DYN_STR) {
    scr_http_client_end_str(c, chunk->v.str);
  } else {
    scr_http_client_end_bytes(c, chunk->v.bytes);
  }
}

/* ── IncomingMessage (SCR_DYNH_HTTP_REQ) ─────────────────────────────── */

static ScrDyn *scr_http_dynh_req_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpReq *r = (ScrHttpReq *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "data")) {
      scr_http_req_on_data(r, scr_dyn_listener_closure_data(cb), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (scr_http_dynh_name_is(name, "end")) {
      scr_http_req_on_end(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "error")) {
      scr_http_req_on_error(r, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_http_dynh_name_is(name, "close")) {
      scr_http_req_on_close(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "aborted")) {
      scr_http_req_on_aborted(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "timeout") && r->sock != NULL) {
      /* the socket's idle timer — req.setTimeout's event, Node's delegation */
      scr_net_sock_on_timeout(r->sock, scr_dyn_listener_closure0(cb), once);
    } else {
      scr_http_dynh_event_unsupported("IncomingMessage", name);
      return NULL;
    }
    return scr_dyn_retain(self); /* chaining, like Node */
  }
  if (strcmp(method, "resume") == 0) {
    scr_http_req_resume(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pause") == 0) {
    scr_http_req_pause(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    ScrClosure *cb = NULL;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) cb = scr_dyn_listener_closure0(args[1]);
    else if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    scr_http_req_set_timeout(r, ms->v.num, cb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setEncoding") == 0) {
    const ScrDyn *enc = argc > 0 ? args[0] : scr_dyn_undefined();
    if (enc->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("encoding", "of type string", enc);
      return NULL;
    }
    scr_http_req_set_encoding(r, enc->v.str);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "destroy") == 0) {
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF) {
      scr_http_dynh_unsupported("IncomingMessage", "destroy", "destroy(error) carries a payload this surface does not model");
      return NULL;
    }
    scr_http_req_destroy(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pipe") == 0) {
    const ScrDyn *dst = argc > 0 ? args[0] : scr_dyn_undefined();
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_HTTP_RES) {
      scr_http_req_pipe_res(r, (ScrHttpRes *)dst->v.handle.ptr);
      return scr_dyn_retain((ScrDyn *)dst); /* pipe answers the destination */
    }
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_http_req_pipe_sock(r, (ScrNetSocket *)dst->v.handle.ptr);
      return scr_dyn_retain((ScrDyn *)dst);
    }
    scr_http_dynh_unsupported("IncomingMessage", "pipe", "only ServerResponse and Socket destinations are modeled");
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    /* Real prototype members without a modeled dispatch: "not supported yet". */
    static const char *const known[] = { "unpipe",
      "read", "push", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners",
      "isPaused", "wrap", "cork", "uncork", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("IncomingMessage", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

/* req.headers as untyped code reads it: built once from the parsed pairs
 * (lowercased names, arrival order, first value kept, as the per-name read
 * answers) and kept (+1), so writes to it persist. */
static ScrDyn *scr_http_req_headers_view_build(ScrHttpReq *r) {
  if (r->headers_view != NULL) return scr_dyn_retain(r->headers_view);
  ScrArr *pairs = scr_http_req_header_pairs(r);
  ScrDyn *obj = scr_dyn_new_obj();
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    /* Keep-FIRST on repeated names (scr_dyn_obj_set is later-wins) —
     * the per-name read's rule (scr_http_req_header), so h.headers.x
     * and h.headers['x'] agree; joinDuplicateHeaders pairs arrive
     * pre-joined and unique. */
    if (!scr_dyn_obj_get(obj, name->data, name->len)) {
      scr_dyn_obj_set(obj, name->data, name->len, scr_dyn_new_str(value));
    }
    scr_str_release(name);
    scr_str_release(value);
  }
  scr_arr_release(pairs);
  {
    /* Node's req.headers answers set-cookie as an array of every line
     * (the loop above keeps the first line for every other name). */
    ScrStr *cookie = scr_str_new("set-cookie", sizeof "set-cookie" - 1);
    ScrArr *lines = scr_http_req_header_list(r, cookie); /* +1 */
    scr_str_release(cookie);
    size_t count = (size_t)scr_arr_len(lines);
    if (count > 0) {
      ScrDyn *list = scr_dyn_new_arr();
      for (size_t i = 0; i < count; i++) {
        ScrStr *line = (ScrStr *)scr_arr_get_ref(lines, (double)i);
        scr_dyn_arr_push(list, scr_dyn_new_str(line));
        scr_str_release(line);
      }
      scr_dyn_obj_set(obj, "set-cookie", sizeof "set-cookie" - 1, list);
    }
    scr_arr_release(lines);
  }
  r->headers_view = scr_dyn_retain(obj);
  return obj;
}

/* The headers object a plain `req.headers` read answers: the assigned
 * object when the program replaced it, otherwise the cached parsed view —
 * the same instance every read (Node's identity), whose set-cookie member
 * is an array and whose writes persist. +1. */
ScrDyn *scr_http_req_headers_view(ScrHttpReq *r) {
  if (scr_http_req_headers_assigned(r)) return scr_dyn_retain(r->headers_override);
  return scr_http_req_headers_view_build(r);
}

static ScrDyn *scr_http_dynh_req_get(void *h, const char *key, size_t key_len) {
  ScrHttpReq *r = (ScrHttpReq *)h;
  (void)key_len;
  if (strcmp(key, "url") == 0) {
    if (r->url == NULL) return scr_dyn_undefined(); /* h2 CONNECT: no :path */
    ScrStr *s = scr_http_req_url(r);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "httpVersion") == 0) {
    /* The parsed request/status line's version — the 1.0 tests read it;
     * the h2 compat request answers Node's "2.0". */
    char text[3];
    scr_http_req_version_digits(r, text);
    ScrStr *v = scr_str_new(text, 3);
    ScrDyn *d = scr_dyn_new_str(v);
    scr_str_release(v);
    return d;
  }
  if (strcmp(key, "signal") == 0) return scr_http_req_signal(r);
  if (strcmp(key, "httpVersionMajor") == 0) return scr_dyn_new_num(scr_http_req_http_version_major(r));
  if (strcmp(key, "httpVersionMinor") == 0) return scr_dyn_new_num(scr_http_req_http_version_minor(r));
  if (strcmp(key, "method") == 0) {
    ScrStr *s = scr_http_req_method(r);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "headers") == 0) {
    /* The accessor's answer: the assigned value, or the parsed headers
     * when it was never assigned or was assigned null/undefined. */
    if (scr_http_req_headers_assigned(r)) return scr_dyn_retain(r->headers_override);
    return scr_http_req_headers_view_build(r);
  }
  if (strcmp(key, "rawHeaders") == 0) {
    ScrArr *raw = scr_http_req_raw_headers(r);
    ScrDyn *arr = scr_dyn_new_arr();
    size_t n = (size_t)scr_arr_len(raw);
    for (size_t i = 0; i < n; i++) {
      ScrStr *s = (ScrStr *)scr_arr_get_ref(raw, (double)i);
      scr_dyn_arr_push(arr, scr_dyn_new_str(s));
      scr_str_release(s);
    }
    scr_arr_release(raw);
    return arr;
  }
  if (strcmp(key, "statusCode") == 0) {
    double st = scr_http_req_status(r);
    /* Node's IncomingMessage constructor sets statusCode = null; only a
     * client response assigns a number (the static lane's typed surface
     * spells this number|undefined — the checked-dynamic tree can afford Node's null). */
    return st < 0 ? scr_dyn_new_null() : scr_dyn_new_num(st);
  }
  if (strcmp(key, "statusMessage") == 0) {
    ScrStr *s = scr_http_req_status_message(r);
    if (!s) return scr_dyn_new_null(); /* null on server requests, like statusCode */
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    ScrNetSocket *s = scr_http_req_socket(r);
    if (!s) return NULL;
    ScrDyn *d = scr_dyn_new_handle(s, SCR_DYNH_NET_SOCKET);
    scr_net_sock_release(s);
    return d;
  }
  if (strcmp(key, "stream") == 0) {
    /* Node's compat request exposes the HTTP/2 stream it is carried on. */
    void *st = scr_http_req_h2_stream(r); /* +1 */
    if (st == NULL) return scr_dyn_retain(scr_dyn_undefined());
    ScrDyn *d = scr_dyn_new_handle(st, SCR_DYNH_H2_STREAM);
    scr_http_h2_ops->release(st); /* the handle holds its own reference */
    return d;
  }
  if (strcmp(key, "aborted") == 0) return scr_dyn_new_bool(r->aborted);
  if (strcmp(key, "complete") == 0) {
    /* Over an HTTP/2 stream the compat request is complete once the message
     * ended or was aborted, Node's IncomingMessage over h2 (a reset message
     * takes no more body). */
    if (r->http2) return scr_dyn_new_bool(r->ended || r->aborted);
    return scr_dyn_new_bool(r->ended);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_req_destroyed_flag(r));
  if (strcmp(key, "signal") == 0) return scr_http_req_signal(r);
  if (strcmp(key, "readable") == 0) return scr_dyn_new_bool(scr_http_req_readable(r));
  if (strcmp(key, "readableEnded") == 0) return scr_dyn_new_bool(r->ended);
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(r->close_emitted);
  {
    /* Real instance properties without a modeled read throw "not supported
     * yet" instead of answering undefined where Node has a value. */
    static const char *const known[] = {
      "trailers", "rawTrailers", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("IncomingMessage", key, NULL);
      return NULL;
    }
  }
  return NULL; /* unknown key: the undefined singleton (SEMANTICS.md) */
}

static bool scr_http_dynh_req_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpReq *r = (ScrHttpReq *)h;
  (void)key_len;
  /* method, url and headers are own data properties Node assigns itself and
   * a program may assign again. The headers object carries any value, as
   * JavaScript's write does; method and url are the strings the typed
   * surface allows, and anything else keeps the named refusal. */
  if (strcmp(key, "headers") == 0) {
    /* An assigned undefined is the property's value, as in JavaScript:
     * reads answer undefined until the next assignment. */
    scr_http_req_set_headers(r, (ScrDyn *)value);
    return true;
  }
  if (strcmp(key, "method") == 0 || strcmp(key, "url") == 0) {
    if (value->kind != SCR_DYN_STR) return false;
    if (strcmp(key, "method") == 0) scr_http_req_set_method(r, value->v.str);
    else scr_http_req_set_url(r, value->v.str);
    return true;
  }
  return false; /* no other modeled writable properties — the caller throws "not supported yet" */
}

/* ── ServerResponse (SCR_DYNH_HTTP_RES) ──────────────────────────────── */

/* writeHead's header-object form over a dyn OBJ: flatten into the
 * [k0, v0, k1, v1, ...] pairs the static lowering feeds
 * scr_http_res_write_head_pairs (repeats append — array values expand to
 * consecutive same-name pairs). Numbers format through String(n). NULL =
 * a value this surface cannot honestly carry (exception pending). */
/* A pair name carrying the lowering's array marker (a leading NUL): the
 * request options store merges adjacent pairs with the same marked name into
 * one array-valued entry. A response head takes the plain repeated-name form
 * instead — a leading NUL would fail the header-name check. */
static ScrStr *scr_http_pairs_marked_name(const char *key, size_t len) {
  char *buf = malloc(len + 1);
  if (!buf) scr_http_oom();
  buf[0] = '\0';
  if (len > 0) memcpy(buf + 1, key, len);
  ScrStr *s = scr_str_new(buf, len + 1);
  free(buf);
  return s;
}

/* Every rejection path: the materialized view (a reference this walk took)
 * and the pair array the caller will not receive are released together. */
static ScrArr *scr_http_dynh_pairs_fail(ScrArr *pairs, ScrDyn *materialized) {
  scr_dyn_release(materialized);
  scr_arr_release(pairs);
  return NULL;
}

static ScrArr *scr_http_dynh_pairs(const ScrDyn *headers, bool marked) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, scr_dyn_obj_count(headers) * 2);
  for (size_t i = 0; i < scr_dyn_obj_count(headers); i++) {
    ScrDynProp e = scr_dyn_obj_prop_at(headers, i);
    const ScrDyn *v = e.value;
    /* a typed record's member crosses as a typed reference: its ordinary
     * view is what the walk reads (an array value especially) */
    ScrDyn *materialized = v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(v) : NULL;
    if (materialized != NULL) v = materialized;
    if (v->kind == SCR_DYN_ARR) {
      /* An array value is one line per element: the marked-pair form keeps
       * every element (the store merges them into one array-valued entry,
       * Node's setHeader value), and an empty array keeps its entry with
       * the lone-NUL value marker so getHeader answers []. */
      if (v->v.arr.len == 0) {
        if (marked) {
          scr_arr_push_ref(pairs, scr_http_pairs_marked_name(e.key, e.key_len));
          scr_arr_push_ref(pairs, scr_str_new("\0", 1));
        }
        scr_dyn_release(materialized);
        continue;
      }
      for (size_t k = 0; k < v->v.arr.len && !scr_exc_pending(); k++) {
        const ScrDyn *one = v->v.arr.items[k];
        ScrStr *vs;
        if (one->kind == SCR_DYN_STR) {
          vs = scr_str_retain(one->v.str);
        } else if (one->kind == SCR_DYN_NUM) {
          vs = scr_f64_to_scrstr(one->v.num);
        } else {
          ScrJsonBuf b;
          scr_jb_init(&b);
          scr_jb_puts(&b, "Invalid value \"");
          scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
          scr_jb_puts(&b, "\" for header \"");
          for (size_t c = 0; c < e.key_len; c++) scr_jb_putc(&b, e.key[c]);
          scr_jb_putc(&b, '"');
          ScrStr *msg = scr_jb_finish(&b);
          scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
          scr_str_release(msg);
          return scr_http_dynh_pairs_fail(pairs, materialized);
        }
        scr_arr_push_ref(
            pairs,
            marked ? scr_http_pairs_marked_name(e.key, e.key_len)
                   : scr_str_new(e.key, e.key_len));
        scr_arr_push_ref(pairs, vs);
      }
      if (scr_exc_pending()) return scr_http_dynh_pairs_fail(pairs, materialized);
      scr_dyn_release(materialized);
      continue;
    }
    size_t reps = 1;
    for (size_t k = 0; k < reps; k++) {
      const ScrDyn *one = v->kind == SCR_DYN_ARR ? v->v.arr.items[k] : v;
      ScrStr *vs;
      if (one->kind == SCR_DYN_STR) {
        vs = scr_str_retain(one->v.str);
      } else if (one->kind == SCR_DYN_NUM) {
        vs = scr_f64_to_scrstr(one->v.num);
      } else {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Invalid value \"");
        scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
        scr_jb_puts(&b, "\" for header \"");
        for (size_t c = 0; c < e.key_len; c++) scr_jb_putc(&b, e.key[c]);
        scr_jb_putc(&b, '"');
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
        scr_str_release(msg);
        return scr_http_dynh_pairs_fail(pairs, materialized);
      }
      scr_arr_push_ref(pairs, scr_str_new(e.key, e.key_len));
      scr_arr_push_ref(pairs, vs);
    }
    scr_dyn_release(materialized);
  }
  return pairs;
}

/* writeHead's RAW-array form over a dyn ARR: [k0, v0, k1, v1, ...]
 * flattens into the same pairs feed; an odd length throws Node's
 * ERR_INVALID_ARG_VALUE; value slots may be arrays (consecutive
 * same-name lines) or numbers (String(n)). NULL = exception pending. */
static ScrArr *scr_http_dynh_flat_pairs(const ScrDyn *list) {
  size_t n = list->v.arr.len;
  /* Node's array-of-[name, value] entries: each entry becomes one line and
   * a repeated name appends, the flat form's rules. */
  if (n > 0 && list->v.arr.items[0]->kind == SCR_DYN_ARR) {
    ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, n * 2);
    for (size_t i = 0; i < n; i++) {
      const ScrDyn *entry = list->v.arr.items[i];
      if (entry->kind != SCR_DYN_ARR) {
        scr_arr_release(pairs);
        scr_dyn_arg_type_fail("headers", "an instance of Array", entry);
        return NULL;
      }
      const ScrDyn *name = entry->v.arr.len > 0 ? entry->v.arr.items[0] : scr_dyn_undefined();
      const ScrDyn *value = entry->v.arr.len > 1 ? entry->v.arr.items[1] : scr_dyn_undefined();
      if (name->kind != SCR_DYN_STR) {
        scr_arr_release(pairs);
        scr_dyn_arg_type_fail("name", "of type string", name);
        return NULL;
      }
      size_t reps = value->kind == SCR_DYN_ARR ? value->v.arr.len : 1;
      for (size_t rep = 0; rep < reps; rep++) {
        const ScrDyn *one = value->kind == SCR_DYN_ARR ? value->v.arr.items[rep] : value;
        ScrStr *vs;
        if (one->kind == SCR_DYN_STR) {
          vs = scr_str_retain(one->v.str);
        } else if (one->kind == SCR_DYN_NUM) {
          vs = scr_f64_to_scrstr(one->v.num);
        } else {
          ScrJsonBuf b;
          scr_jb_init(&b);
          scr_jb_puts(&b, "Invalid value \"");
          scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
          scr_jb_puts(&b, "\" for header \"");
          scr_jb_write(&b, name->v.str->data, name->v.str->len);
          scr_jb_putc(&b, '"');
          ScrStr *msg = scr_jb_finish(&b);
          scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
          scr_str_release(msg);
          scr_arr_release(pairs);
          return NULL;
        }
        scr_arr_push_ref(pairs, scr_str_new(name->v.str->data, name->v.str->len));
        scr_arr_push_ref(pairs, vs);
      }
    }
    return pairs;
  }
  if (n % 2 != 0) {
    static const char msg[] = "The argument 'headers' is invalid.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_VALUE");
    return NULL;
  }
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, n);
  for (size_t i = 0; i + 1 < n; i += 2) {
    const ScrDyn *k = list->v.arr.items[i];
    const ScrDyn *v = list->v.arr.items[i + 1];
    if (k->kind != SCR_DYN_STR) {
      scr_arr_release(pairs);
      scr_dyn_arg_type_fail("name", "of type string", k);
      return NULL;
    }
    size_t reps = v->kind == SCR_DYN_ARR ? v->v.arr.len : 1;
    for (size_t rep = 0; rep < reps; rep++) {
      const ScrDyn *one = v->kind == SCR_DYN_ARR ? v->v.arr.items[rep] : v;
      ScrStr *vs;
      if (one->kind == SCR_DYN_STR) {
        vs = scr_str_retain(one->v.str);
      } else if (one->kind == SCR_DYN_NUM) {
        vs = scr_f64_to_scrstr(one->v.num);
      } else {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Invalid value \"");
        scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
        scr_jb_puts(&b, "\" for header \"");
        scr_jb_write(&b, k->v.str->data, k->v.str->len);
        scr_jb_putc(&b, '"');
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
        scr_str_release(msg);
        scr_arr_release(pairs);
        return NULL;
      }
      scr_arr_push_ref(pairs, scr_str_new(k->v.str->data, k->v.str->len));
      scr_arr_push_ref(pairs, vs);
    }
  }
  return pairs;
}

/* A flat [name, value, ...] ScrArr from an informational response's headers
 * argument: an ordinary object's own entries in insertion order, every value
 * in Node's template spelling (numbers and booleans as text, arrays joined by
 * commas). +1; NULL with the argument TypeError pending for a non-object. */
/* One [name, value] pair appended to an informational response's pairs, with
 * Node's processInformationHeader checks: the name, the value as given (an
 * undefined value is ERR_HTTP_INVALID_HEADER_VALUE, not the text), then the
 * template's string form — an array joins with commas. */
static bool scr_http_dynh_push_pair(ScrArr *pairs, const ScrStr *name, const ScrDyn *value) {
  /* The value belongs to the headers object; its validation and conversion
   * both run user code (toString), which may delete the entry and free the
   * value — hold a reference across them. */
  ScrDyn *held = scr_dyn_retain((ScrDyn *)value);
  scr_http_validate_header_name((ScrStr *)name, NULL);
  if (!scr_exc_pending()) scr_http_validate_header_value((ScrStr *)name, held);
  if (scr_exc_pending()) {
    scr_dyn_release(held);
    return false;
  }
  ScrStr *text = scr_dyn_string_coerce_js(held);
  scr_dyn_release(held);
  if (text == NULL) return false;
  scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)name));
  scr_arr_push_ref(pairs, text);
  return true;
}

/* The pairs of an informational headers object, in insertion order; a
 * `skip` key is left out (writeEarlyHints writes its own Link line). +1;
 * NULL with the exception pending for a bad name, value or coercion. */
static ScrArr *scr_http_dynh_header_pairs_skip(const ScrDyn *headers, const char *skip,
                                               size_t skip_len) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 8);
  if (headers->kind == SCR_DYN_UNDEF || headers->kind == SCR_DYN_NULL) return pairs;
  if (headers->kind != SCR_DYN_OBJ) {
    scr_dyn_arg_type_fail("headers", "of type object", headers);
    scr_arr_release(pairs);
    return NULL;
  }
  for (size_t i = 0; i < scr_dyn_obj_count(headers); i++) {
    ScrDynProp e = scr_dyn_obj_prop_at(headers, i);
    if (skip != NULL && e.key_len == skip_len && memcmp(e.key, skip, skip_len) == 0) continue;
    ScrStr *name = scr_str_new(e.key, e.key_len);
    bool ok = scr_http_dynh_push_pair(pairs, name, e.value);
    scr_str_release(name);
    if (!ok) break;
  }
  if (scr_exc_pending()) {
    scr_arr_release(pairs);
    return NULL;
  }
  return pairs;
}

static ScrArr *scr_http_dynh_header_pairs(const ScrDyn *headers) {
  return scr_http_dynh_header_pairs_skip(headers, NULL, 0);
}

/* validateLinkHeaderValue: one link string, or an array of them joined with
 * ", " (an empty array answers the empty string). +1, or NULL with Node's
 * ERR_INVALID_ARG_VALUE pending for an element or value that is not a link. */
static ScrStr *scr_http_early_link_value_plain(const ScrDyn *link) {
  static const char *const format_hint =
    "must be an array or string of format \"</styles.css>; rel=preload; as=style\"";
  if (link->kind == SCR_DYN_STR) {
    if (!scr_http_early_link_format(link->v.str)) {
      ScrDyn *received = scr_dyn_new_str(link->v.str);
      scr_dyn_arg_value_fail("hints", format_hint, received);
      scr_dyn_release(received);
      return NULL;
    }
    return scr_str_retain(link->v.str);
  }
  if (link->kind == SCR_DYN_ARR) {
    double n = scr_dyn_arr_len(link);
    if (n == 0) return scr_str_new("", 0);
    ScrHttpBuf b = {NULL, 0, 0};
    for (double i = 0; i < n; i++) {
      ScrDyn *item = scr_dyn_index_get(link, i);
      if (item == NULL) {
        free(b.data);
        return NULL;
      }
      if (item->kind == SCR_DYN_STR && scr_http_early_link_format(item->v.str)) {
        if (i > 0) scr_http_buf_str(&b, ", ");
        scr_http_buf_append(&b, item->v.str->data, item->v.str->len);
        scr_dyn_release(item);
        continue;
      }
      ScrDyn *received =
        item->kind == SCR_DYN_STR ? scr_dyn_new_str(item->v.str) : scr_dyn_retain(item);
      scr_dyn_arg_value_fail("hints", format_hint, received);
      scr_dyn_release(received);
      scr_dyn_release(item);
      free(b.data);
      return NULL;
    }
    ScrStr *out = scr_str_new(b.data != NULL ? b.data : "", b.len);
    free(b.data);
    return out;
  }
  ScrDyn *received = scr_dyn_retain((ScrDyn *)link);
  scr_dyn_arg_value_fail("hints", format_hint, received);
  scr_dyn_release(received);
  return NULL;
}

/* The value as a plain dyn first: an array written in a typed source arrives
 * as a live typed ref, not a dyn array. */
static ScrStr *scr_http_early_link_value(const ScrDyn *link) {
  ScrDyn *plain = scr_http_header_value_plain((ScrDyn *)link);
  if (plain == NULL) return NULL;
  ScrStr *out = scr_http_early_link_value_plain(plain);
  scr_dyn_release(plain);
  return out;
}

static ScrDyn *scr_http_dynh_res_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "close")) {
      scr_http_res_on_close(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "finish")) {
      scr_http_res_on_finish(r, scr_dyn_listener_closure0(cb));
    } else if (scr_http_dynh_name_is(name, "prefinish")) {
      scr_http_res_on_prefinish(r, scr_dyn_listener_closure0(cb), once);
      if (scr_exc_pending()) return NULL;
    } else if (scr_http_dynh_name_is(name, "drain")) {
      scr_http_res_on_drain(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "timeout") && r->sock != NULL) {
      /* the socket's idle timer — res.setTimeout's event, Node's delegation */
      scr_net_sock_on_timeout(r->sock, scr_dyn_listener_closure0(cb), once);
    } else {
      scr_http_dynh_event_unsupported("ServerResponse", name);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "writeInformation") == 0) {
    const ScrDyn *status = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *headers = argc > 1 ? args[1] : scr_dyn_undefined();
    if (r->h2_stream != NULL) {
      bool sent = scr_http_h2_res_write_information_dyn(r, status, headers);
      if (scr_exc_pending()) return NULL;
      return scr_dyn_new_bool(sent);
    }
    ScrClosure *cb = NULL;
    if (argc > 2 && args[2]->kind == SCR_DYN_FUNC) {
      cb = scr_dyn_listener_closure0(args[2]);
    } else if (argc > 2 && args[2]->kind != SCR_DYN_UNDEF) {
      scr_dyn_arg_type_fail("callback", "of type function", args[2]);
      return NULL;
    }
    scr_http_res_write_information_dyn(r, status, headers, cb);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(true);
  }
  if (strcmp(method, "end") == 0) {
    /* end() / end(chunk) / end(chunk, enc) / end(cb) / end(chunk, cb) /
     * end(chunk, enc, cb) — Node's whole shape family. */
    size_t i = 0;
    const ScrDyn *chunk = NULL;
    const ScrDyn *cb = NULL;
    ScrBytes *decoded = NULL;
    if (i < argc && args[i]->kind == SCR_DYN_FUNC) {
      cb = args[i++];
    } else if (i < argc && args[i]->kind != SCR_DYN_UNDEF && args[i]->kind != SCR_DYN_NULL) {
      if (!scr_http_dynh_chunk_ok(args[i])) return NULL;
      chunk = args[i++];
      if (i < argc && args[i]->kind == SCR_DYN_STR) { /* encoding */
        if (!scr_http_dynh_encode(chunk, args[i], &decoded)) return NULL;
        i++;
      }
      if (i < argc && args[i]->kind == SCR_DYN_FUNC) cb = args[i++];
    }
    if (i < argc && args[i]->kind != SCR_DYN_UNDEF) {
      scr_bytes_release(decoded);
      scr_http_dynh_unsupported("ServerResponse", "end", "this argument shape is not modeled");
      return NULL;
    }
    if (cb) scr_http_res_on_end_callback(r, scr_dyn_listener_closure0(cb));
    if (decoded != NULL) {
      scr_http_res_end_bytes(r, decoded);
      scr_bytes_release(decoded);
    } else if (chunk == NULL) {
      scr_http_res_end(r);
    } else if (chunk->kind == SCR_DYN_STR) {
      scr_http_res_end_str(r, chunk->v.str);
    } else {
      scr_http_res_end_bytes(r, chunk->v.bytes);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (!scr_http_dynh_chunk_ok(chunk)) return NULL;
    ScrBytes *decoded = NULL;
    size_t i = 1;
    if (i < argc && args[i]->kind == SCR_DYN_STR) { /* encoding */
      if (!scr_http_dynh_encode(chunk, args[i], &decoded)) return NULL;
      i++;
    }
    if (i < argc && args[i]->kind == SCR_DYN_FUNC) {
      /* write(chunk[, enc], cb): fires from the queue once the chunk
       * entered the socket buffer — this surface's flush moment */
      scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(args[i]));
      i++;
    }
    bool ok;
    if (decoded != NULL) {
      ok = scr_http_res_write_bytes(r, decoded);
      scr_bytes_release(decoded);
    } else if (chunk->kind == SCR_DYN_STR) {
      ok = scr_http_res_write_str(r, chunk->v.str);
    } else {
      ok = scr_http_res_write_bytes(r, chunk->v.bytes);
    }
    /* write()'s answer: Node's writableLength below the 64 KiB high-water
     * mark; a false answer's 'drain' follows once the buffer empties. */
    return scr_dyn_new_bool(ok);
  }
  if (strcmp(method, "flushHeaders") == 0) {
    scr_http_res_flush_headers(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "cork") == 0) {
    scr_http_res_cork(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "uncork") == 0) {
    scr_http_res_uncork(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    ScrClosure *tcb = NULL;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) tcb = scr_dyn_listener_closure0(args[1]);
    else if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    scr_http_res_set_timeout(r, ms->v.num, tcb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getHeaders") == 0) return scr_http_res_get_headers(r);
  if (strcmp(method, "getHeaderNames") == 0) {
    ScrArr *names = scr_http_res_get_header_names(r);
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t k = 0; k < names->len; k++) {
      ScrStr *n = (ScrStr *)scr_arr_get_ref(names, (double)k);
      scr_dyn_arr_push(out, scr_dyn_new_str(n));
      scr_str_release(n);
    }
    scr_arr_release(names);
    return out;
  }
  if (strcmp(method, "writeHead") == 0) {
    const ScrDyn *st = argc > 0 ? args[0] : scr_dyn_undefined();
    if (st->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("statusCode", "of type number", st);
      return NULL;
    }
    size_t i = 1;
    if (i < argc && args[i]->kind == SCR_DYN_STR) {
      scr_http_res_status_msg_set(r, args[i]->v.str);
      i++;
    }
    if (i < argc && args[i]->kind == SCR_DYN_OBJ) {
      ScrArr *pairs = scr_http_dynh_pairs(args[i], false);
      if (!pairs) return NULL;
      scr_http_res_write_head_pairs(r, st->v.num, pairs);
      scr_arr_release(pairs);
      i++;
    } else if (i < argc && args[i]->kind == SCR_DYN_ARR) {
      /* the RAW-array form: [k0, v0, k1, v1, ...] — an even length is
       * Node's contract (ERR_INVALID_ARG_VALUE otherwise), values may be
       * arrays (consecutive same-name lines, the setHeader expansion),
       * and per NAME the list overrides what setHeader() stored while
       * other names survive — the object form's writeHead-wins merge
       * (oracle-pinned: a res with setHeader('a') plus writeHead(200,
       * ['test', ...]) sends both). */
      ScrArr *pairs = scr_http_dynh_flat_pairs(args[i]);
      if (!pairs) return NULL;
      scr_http_res_write_head_pairs(r, st->v.num, pairs);
      scr_arr_release(pairs);
      i++;
    } else if (i < argc && args[i]->kind != SCR_DYN_UNDEF) {
      scr_http_dynh_unsupported("ServerResponse", "writeHead", "only the header-object and raw-array forms are modeled");
      return NULL;
    } else {
      scr_http_res_write_head(r, st->v.num);
    }
    return scr_dyn_retain(self); /* chaining: writeHead(...).end(...) */
  }
  if (strcmp(method, "setHeaders") == 0) {
    const ScrDyn *headers = argc > 0 ? args[0] : scr_dyn_undefined();
    scr_http_res_set_headers_dyn(r, headers);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setHeader") == 0 || strcmp(method, "appendHeader") == 0) {
    bool set = method[0] == 's';
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *value = argc > 1 ? args[1] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_http_res_dyn_name_fail(r, name, set ? "set" : "append");
      return NULL;
    }
    if (set) scr_http_res_set_header_dyn(r, name->v.str, (ScrDyn *)value);
    else scr_http_res_append_header_dyn(r, name->v.str, (ScrDyn *)value);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    return scr_http_res_get_header_dyn(r, name->v.str);
  }
  if (strcmp(method, "hasHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    return scr_dyn_new_bool(scr_http_res_has_header_named(r, name->v.str));
  }
  if (strcmp(method, "removeHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    scr_http_res_remove_header(r, name->v.str);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_res_destroy(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(method, "pipe") == 0) {
    /* OutgoingMessage.prototype.pipe: a response is not readable. Node
     * emits the error as 'error'; a response of this surface takes no
     * 'error' listener, and an unhandled 'error' is the throw of its
     * argument, here at the call. */
    static const char msg[] = "Cannot pipe, not readable";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_STREAM_CANNOT_PIPE");
    return NULL;
  }
  if (strcmp(method, "writeContinue") == 0 || strcmp(method, "writeProcessing") == 0) {
    bool processing = strcmp(method, "writeProcessing") == 0;
    if (r->h2_stream != NULL) {
      if (processing) {
        scr_http_dynh_not_fn(what);
        return NULL;
      }
      bool sent = scr_http_h2_res_write_information(r, 100, NULL);
      if (scr_exc_pending()) return NULL;
      return scr_dyn_new_bool(sent);
    }
    if (processing) scr_http_res_write_processing(r);
    else scr_http_res_write_continue(r);
    if (scr_exc_pending()) return NULL;
    /* writeContinue(cb)/writeProcessing(cb): the callback fires once the
     * head has gone out (Node's _writeRaw callback). */
    if (argc > 0 && args[0]->kind == SCR_DYN_FUNC)
      scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(args[0]));
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "writeEarlyHints") == 0) {
    /* Node's writeEarlyHints: the hints object, its link (a string or an
     * array joined with ", "), and no head at all — no callback either —
     * when the link is absent, null, undefined, or an empty array. */
    const ScrDyn *hints = argc > 0 ? args[0] : scr_dyn_undefined();
    if (r->h2_stream != NULL) {
      ScrDyn *object = scr_http_h2_header_object(hints, "hints", false);
      if (object == NULL) return NULL;
      const ScrDyn *link = scr_dyn_obj_get(object, "link", 4);
      ScrStr *link_value =
          scr_http_early_link_value(link != NULL ? link : scr_dyn_undefined());
      ScrArr *pairs = link_value != NULL ? scr_http_h2_header_pairs(object, true, link_value) : NULL;
      bool sent = false;
      if (pairs != NULL && link_value->len > 0)
        sent = scr_http_h2_res_write_information(r, 103, pairs);
      scr_arr_release(pairs);
      scr_str_release(link_value);
      scr_dyn_release(object);
      if (scr_exc_pending()) return NULL;
      return scr_dyn_new_bool(sent);
    }
    if (hints->kind != SCR_DYN_OBJ) {
      scr_dyn_arg_type_fail("hints", "of type object", hints);
      return NULL;
    }
    const ScrDyn *link = scr_dyn_obj_get(hints, "link", 4);
    if (link == NULL || link->kind == SCR_DYN_NULL || link->kind == SCR_DYN_UNDEF)
      return scr_dyn_retain(scr_dyn_undefined());
    ScrStr *link_value = scr_http_early_link_value(link);
    if (link_value == NULL) return NULL;
    if (link_value->len == 0) {
      scr_str_release(link_value);
      return scr_dyn_retain(scr_dyn_undefined());
    }
    ScrArr *rest = scr_http_dynh_header_pairs_skip(hints, "link", 4);
    if (rest == NULL) {
      scr_str_release(link_value);
      return NULL;
    }
    /* the general header-value rule the typed call applies before the head
     * goes out: no CR or LF anywhere in the value (the format check above
     * only covers the target part, so a value with a CR/LF after a
     * semicolon would otherwise reach the wire) */
    ScrStr *link_name = scr_str_new("Link", 4);
    ScrDyn *link_box = scr_dyn_new_str(link_value);
    scr_http_validate_header_value(link_name, link_box);
    scr_dyn_release(link_box);
    scr_str_release(link_name);
    if (scr_exc_pending()) {
      scr_str_release(link_value);
      scr_arr_release(rest);
      return NULL;
    }
    if (!scr_http_headers_unsent(r->head_sent, "write")) {
      scr_str_release(link_value);
      scr_arr_release(rest);
      return NULL;
    }
    bool wrote = scr_http_res_write_early_hints_head(r, link_value, rest);
    scr_str_release(link_value);
    scr_arr_release(rest);
    if (scr_exc_pending()) return NULL;
    if (wrote && argc > 1 && args[1]->kind == SCR_DYN_FUNC)
      scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(args[1]));
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "writeInformation") == 0) {
    const ScrDyn *status = argc > 0 ? args[0] : scr_dyn_undefined();
    if (status->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("statusCode", "of type number", status);
      return NULL;
    }
    ScrArr *pairs = scr_http_dynh_header_pairs(argc > 1 ? args[1] : scr_dyn_undefined());
    if (pairs == NULL) return NULL;
    bool accepted = scr_http_res_write_information(r, status->v.num, pairs);
    scr_arr_release(pairs);
    if (scr_exc_pending()) return NULL;
    if (argc > 2 && args[2]->kind == SCR_DYN_FUNC)
      scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(args[2]));
    return scr_dyn_new_bool(accepted);
  }
  {
    static const char *const known[] = {
      "addTrailers", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners", "setDefaultEncoding", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("ServerResponse", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

static ScrDyn *scr_http_dynh_res_get(void *h, const char *key, size_t key_len) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  (void)key_len;
  if (strcmp(key, "statusCode") == 0) return scr_dyn_new_num(scr_http_res_status_get(r));
  if (strcmp(key, "statusMessage") == 0) {
    if (r->req_ref != NULL && r->req_ref->http2) {
      /* HTTP/2 has no reason phrase: the compat response answers "". */
      ScrStr *reason = scr_str_new("", 0);
      ScrDyn *d = scr_dyn_new_str(reason);
      scr_str_release(reason);
      return d;
    }
    ScrStr *s = scr_http_res_status_msg_get(r);
    if (!s) return scr_dyn_retain(scr_dyn_undefined());
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "headersSent") == 0) return scr_dyn_new_bool(scr_http_res_headers_sent(r));
  if (strcmp(key, "finished") == 0 || strcmp(key, "writableEnded") == 0) {
    /* One flag serves both (Node splits ended-vs-flushed; this surface
     * flushes synchronously into the socket buffer — SEMANTICS.md). */
    return scr_dyn_new_bool(r->finished);
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    ScrNetSocket *sock = scr_http_res_socket(r);
    if (!sock) return scr_dyn_new_null();
    ScrDyn *view = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
    scr_net_sock_release(sock);
    return view;
  }
  if (strcmp(key, "req") == 0) {
    if (r->req_cleared || r->req_ref == NULL) return scr_dyn_new_null();
    return scr_dyn_new_handle(r->req_ref, SCR_DYNH_HTTP_REQ);
  }
  if (strcmp(key, "stream") == 0) {
    void *st = scr_http_res_h2_stream(r);
    if (st == NULL) return NULL;
    ScrDyn *d = scr_dyn_new_handle(st, SCR_DYNH_H2_STREAM);
    scr_http_h2_ops->release(st);
    return d;
  }
  if (strcmp(key, "writableCorked") == 0) return scr_dyn_new_num(scr_http_res_writable_corked(r));
  if (strcmp(key, "writableLength") == 0) return scr_dyn_new_num(scr_http_res_writable_length(r));
  if (strcmp(key, "writableNeedDrain") == 0)
    return scr_dyn_new_bool(scr_http_res_writable_need_drain(r));
  if (strcmp(key, "writableFinished") == 0) return scr_dyn_new_bool(scr_http_res_writable_finished(r));
  if (strcmp(key, "writableHighWaterMark") == 0) return scr_dyn_new_num(scr_http_res_writable_high_water_mark(r));
  if (strcmp(key, "writableObjectMode") == 0) return scr_dyn_new_bool(scr_http_res_writable_object_mode(r));
  if (strcmp(key, "sendDate") == 0) return scr_dyn_new_bool(!r->no_date);
  if (strcmp(key, "strictContentLength") == 0)
    return scr_dyn_new_bool(r->strict_content_length);
  if (strcmp(key, "shouldKeepAlive") == 0) {
    /* Node's plain property: the request's verdict, a program's assignment
     * as-is; absent on the h2 compat response (Node's class has none). */
    if (!r->has_should_keep_alive) return scr_dyn_retain(scr_dyn_undefined());
    return r->should_keep_alive_obj != NULL
               ? scr_dyn_retain(r->should_keep_alive_obj)
               : scr_dyn_new_bool(r->should_keep_alive_val);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_res_destroyed_flag(r));
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(r->close_emitted);
  {
    static const char *const known[] = { "chunkedEncoding", "errored", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("ServerResponse", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_res_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  (void)key_len;
  if (strcmp(key, "statusCode") == 0) {
    if (value->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("statusCode", "of type number", value);
      return true; /* handled: the exception is pending */
    }
    scr_http_res_status_set(r, value->v.num);
    return true;
  }
  if (strcmp(key, "statusMessage") == 0) {
    if (value->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("statusMessage", "of type string", value);
      return true;
    }
    scr_http_res_status_msg_set(r, value->v.str);
    return true;
  }
  if (strcmp(key, "sendDate") == 0) {
    /* Node's boolean flag over the implicit Date header (ToBoolean, like
     * the property's own coercion). */
    r->no_date = !scr_dyn_truthy(value);
    return true;
  }
  if (strcmp(key, "strictContentLength") == 0) {
    r->strict_content_length = scr_dyn_truthy(value);
    return true;
  }
  if (strcmp(key, "shouldKeepAlive") == 0) {
    /* Node stores the assigned value as-is (0 reads back 0). */
    if (r->has_should_keep_alive && value->kind == SCR_DYN_BOOL) {
      r->should_keep_alive_val = value->v.b;
      scr_dyn_release(r->should_keep_alive_obj);
      r->should_keep_alive_obj = NULL;
    } else {
      if (!r->has_should_keep_alive) {
        r->has_should_keep_alive = true;
        r->should_keep_alive_val = false;
      }
      scr_dyn_release(r->should_keep_alive_obj);
      r->should_keep_alive_obj = scr_dyn_retain((ScrDyn *)value);
    }
    return true;
  }
  if (strcmp(key, "req") == 0 &&
      (value->kind == SCR_DYN_NULL || value->kind == SCR_DYN_UNDEF)) {
    /* res.req is a plain property in Node — a null/undefined write
     * clears the read; other writes raise the named fence (the handle
     * cannot carry arbitrary values). */
    r->req_cleared = true;
    return true;
  }
  return false;
}

/* Pipe DESTINATION hook: `req.pipe(res)` dispatches inside this unit,
 * but `socket.pipe(res)` arrives from scr_net.c, which cannot name this
 * unit's entry points — the destination accepts the source here. */
static bool scr_http_dynh_res_pipe_from(void *dst, const ScrDyn *src) {
  ScrHttpRes *r = (ScrHttpRes *)dst;
  if (src->kind == SCR_DYN_HANDLE && src->v.handle.tag == SCR_DYNH_NET_SOCKET) {
    scr_http_sock_pipe_res((ScrNetSocket *)src->v.handle.ptr, r);
    return true;
  }
  if (src->kind == SCR_DYN_HANDLE && src->v.handle.tag == SCR_DYNH_HTTP_REQ) {
    scr_http_req_pipe_res((ScrHttpReq *)src->v.handle.ptr, r);
    return true;
  }
  return false;
}

/* IncomingMessage's methods as values: the class exposes destroy as a
 * member function, so `req.destroy` reads as a function like Node's (and
 * the same value on every read); the call already reached the invoke arm. */
static const ScrDynHandleMethod scr_http_req_methods[] = {
  {"destroy", 7, false, NULL, NULL},
  {NULL, 0, false, NULL, NULL},
};

static const ScrDynHandleOps scr_http_dynh_req_ops = {
  .cls = "IncomingMessage",
  .retain = &scr_http_req_retain_v,
  .release = &scr_http_req_release_v,
  .invoke = &scr_http_dynh_req_invoke,
  .get = &scr_http_dynh_req_get,
  .set = &scr_http_dynh_req_set,
  .methods = scr_http_req_methods,
};

static const ScrDynHandleOps scr_http_dynh_res_ops = {
  "ServerResponse",
  &scr_http_res_retain_v,
  &scr_http_res_release_v,
  &scr_http_dynh_res_invoke,
  &scr_http_dynh_res_get,
  &scr_http_dynh_res_set,
  &scr_http_dynh_res_pipe_from,
};

/* The 'request' fire for a DYN listener registered through the netServer
 * handle dispatch (`server.on('request', wrapper)` where `server` lives
 * in a dyn binding): box req/res by reference and call through the
 * checked-dynamic machinery. The ScrHttpReqFn ABI — req/res arrive +1
 * and the adapter owns them, like the compiler-emitted adapters. */
static void scr_http_dynh_fire_reqres(ScrClosure *cb, ScrHttpReq *req /* +1 */,
                                      ScrHttpRes *res /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dreq = scr_dyn_new_handle(req, SCR_DYNH_HTTP_REQ);
  ScrDyn *dres = scr_dyn_new_handle(res, SCR_DYNH_HTTP_RES);
  ScrDyn *args[2] = { dreq, dres };
  ScrDyn *r = scr_dyn_call(fn, args, 2, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dres);
  scr_dyn_release(dreq);
  scr_dyn_release(fn);
  scr_http_req_release(req);
  scr_http_res_release(res);
}

/* The 'dropRequest' fire for a listener registered through the handle
 * dispatch: (request, socket). The ScrHttpUpgradeFn ABI with a NULL head
 * — both handles arrive +1 and the adapter owns them. */
static void scr_http_dynh_fire_dropped(ScrClosure *cb, ScrHttpReq *req /* +1 */,
                                       ScrNetSocket *sock /* +1 */, ScrBytes *head /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dreq = scr_dyn_new_handle(req, SCR_DYNH_HTTP_REQ);
  ScrDyn *dsock = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *args2[2] = { dreq, dsock };
  ScrDyn *r = scr_dyn_call(fn, args2, 2, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dsock);
  scr_dyn_release(dreq);
  scr_dyn_release(fn);
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  scr_http_req_release(req);
}

/* The netServer dyn dispatch's http-event hook (scr_net_set_dynh_http_on):
 * 'request' and 'dropRequest' register; anything else answers false and
 * the net side throws the "not supported yet" Error. */
static bool scr_http_dynh_server_on(ScrNetServer *s, const char *event, const ScrDyn *cb,
                                    bool once) {
  if (strcmp(event, "request") == 0) {
    scr_http_server_on_request(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_reqres),
                               (ScrHttpReqFn)&scr_http_dynh_fire_reqres, once);
    return true;
  }
  if (strcmp(event, "dropRequest") == 0) {
    scr_http_server_on_drop_request(
        s, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_dropped),
        (ScrHttpUpgradeFn)&scr_http_dynh_fire_dropped, once);
    return true;
  }
  return false;
}

/* ── ClientRequest (SCR_DYNH_HTTP_CLIENT) ────────────────────────────── */

/* The 'response' fire for a DYN listener (the reqres adapter's shape):
 * res arrives +1, boxes, and the checked-dynamic call runs. */
static void scr_http_dynh_fire_resp(ScrClosure *cb, ScrHttpReq *res /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dres = scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ);
  ScrDyn *args1[1] = { dres };
  ScrDyn *r = scr_dyn_call(fn, args1, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dres);
  scr_dyn_release(fn);
  scr_http_req_release(res);
}

/* The 'information' event's argument, as Node's parserOnIncomingClient
 * builds it from the interim response: an ordinary object with these
 * seven keys in this order. +1. */
static ScrDyn *scr_http_information_event(ScrHttpReq *res /*borrowed*/) {
  static const char *const keys[] = {"statusCode", "statusMessage", "httpVersion",
                                     "httpVersionMajor", "httpVersionMinor", "headers",
                                     "rawHeaders"};
  ScrDyn *info = scr_dyn_new_obj();
  for (size_t i = 0; i < sizeof keys / sizeof keys[0]; i++) {
    size_t n = strlen(keys[i]);
    scr_dyn_obj_set(info, keys[i], n, scr_http_dynh_req_get(res, keys[i], n)); /* moves */
  }
  return info;
}

/* The fire of a compiled (info) => void listener; the zero-parameter
 * shape registers with scr_http_resp_thunk0. The listener owns its +1
 * parameter. */
void scr_http_information_thunk_dyn(ScrClosure *cb, ScrHttpReq *res /* +1 */) {
  ScrDyn *info = scr_http_information_event(res);
  scr_http_req_release(res);
  ((void (*)(ScrClosure *, ScrDyn *))cb->fn)(cb, info);
}

/* The same fire for a listener registered through the handle dispatch. */
static void scr_http_dynh_fire_info(ScrClosure *cb, ScrHttpReq *res /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *info = scr_http_information_event(res);
  ScrDyn *args1[1] = { info };
  ScrDyn *r = scr_dyn_call(fn, args1, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(info);
  scr_dyn_release(fn);
  scr_http_req_release(res);
}

/* The 'connect' fire for a listener registered through the handle
 * dispatch: (response, socket, head), each boxed by reference. The
 * ScrHttpUpgradeFn ABI: all three arrive +1 and the adapter owns them. */
static void scr_http_dynh_fire_handover(ScrClosure *cb, ScrHttpReq *res /* +1 */, ScrNetSocket *sock /* +1 */,
                                        ScrBytes *head /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dres = scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ);
  ScrDyn *dsock = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *dhead = scr_dyn_new_bytes(head);
  ScrDyn *args3[3] = { dres, dsock, dhead };
  ScrDyn *r = scr_dyn_call(fn, args3, 3, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dhead);
  scr_dyn_release(dsock);
  scr_dyn_release(dres);
  scr_dyn_release(fn);
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  scr_http_req_release(res);
}

static ScrDyn *scr_http_dynh_client_invoke(void *h, ScrDyn *self, const char *method,
                                           ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "response")) {
      scr_http_client_on_response(c, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_resp),
                                  (ScrHttpRespFn)&scr_http_dynh_fire_resp, once);
    } else if (scr_http_dynh_name_is(name, "error")) {
      scr_http_client_on_error(c, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_http_dynh_name_is(name, "close")) {
      scr_http_client_on_close(c, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "timeout")) {
      scr_http_client_on_timeout(c, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "continue")) {
      scr_http_client_on_continue(c, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "information")) {
      scr_http_client_on_information(c, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_info),
                                     (ScrHttpRespFn)&scr_http_dynh_fire_info, once);
    } else if (scr_http_dynh_name_is(name, "connect")) {
      scr_http_client_on_connect(c, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_handover),
                                 (ScrHttpUpgradeFn)&scr_http_dynh_fire_handover, once);
    } else if (scr_http_dynh_name_is(name, "drain")) {
      scr_http_client_on_drain(c, scr_dyn_listener_closure0(cb), once);
    } else {
      scr_http_dynh_event_unsupported("ClientRequest", name);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "end") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (chunk->kind == SCR_DYN_STR) scr_http_client_end_str(c, chunk->v.str);
    else if (chunk->kind == SCR_DYN_BYTES) scr_http_client_end_bytes(c, chunk->v.bytes);
    else if (chunk->kind == SCR_DYN_UNDEF || chunk->kind == SCR_DYN_NULL) scr_http_client_end(c);
    else {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (!scr_http_dynh_chunk_ok(chunk)) return NULL;
    bool ok = chunk->kind == SCR_DYN_STR ? scr_http_client_write_str(c, chunk->v.str)
                                         : scr_http_client_write_bytes(c, chunk->v.bytes);
    return scr_dyn_new_bool(ok);
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_client_destroy(c);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    scr_http_client_set_timeout(c, ms->v.num);
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      scr_http_client_on_timeout(c, scr_dyn_listener_closure0(args[1]), true);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "flushHeaders") == 0) {
    if (!c->head_sent && !c->destroyed) scr_http_client_send_head(c, -1);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "setHeader") == 0 || strcmp(method, "appendHeader") == 0) {
    bool set = method[0] == 's';
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *value = argc > 1 ? args[1] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    if (set) scr_http_client_set_header_dyn(c, name->v.str, (ScrDyn *)value);
    else scr_http_client_append_header_dyn(c, name->v.str, (ScrDyn *)value);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    ScrStr *value = scr_http_client_get_header(c, name->v.str);
    if (value == NULL) return scr_dyn_undefined();
    ScrDyn *boxed = scr_dyn_new_str(value);
    scr_str_release(value);
    return boxed;
  }
  if (strcmp(method, "hasHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    return scr_dyn_new_bool(scr_http_client_has_header_named(c, name->v.str));
  }
  if (strcmp(method, "removeHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    scr_http_client_remove_header(c, name->v.str);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "getHeaderNames") == 0) {
    ScrArr *names = scr_http_client_get_header_names(c);
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t i = 0; i < scr_arr_len(names); i++) {
      /* get_ref answers +1; scr_dyn_new_str retains its own reference. */
      ScrStr *n = (ScrStr *)scr_arr_get_ref(names, (double)i);
      scr_dyn_arr_push(out, scr_dyn_new_str(n));
      scr_str_release(n);
    }
    scr_arr_release(names);
    return out;
  }
  if (strcmp(method, "getRawHeaderNames") == 0) {
    ScrArr *names = scr_http_client_get_raw_header_names(c);
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t i = 0; i < scr_arr_len(names); i++) {
      ScrStr *n = (ScrStr *)scr_arr_get_ref(names, (double)i);
      scr_dyn_arr_push(out, scr_dyn_new_str(n));
      scr_str_release(n);
    }
    scr_arr_release(names);
    return out;
  }
  if (strcmp(method, "getHeaders") == 0) return scr_http_client_get_headers(c);
  if (strcmp(method, "pipe") == 0) {
    /* OutgoingMessage.prototype.pipe over an untyped value: the same answer
     * as the typed call — a request without an 'error' listener throws
     * ERR_STREAM_CANNOT_PIPE at the call rather than ending the process. */
    scr_http_client_cannot_pipe(c);
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    static const char *const known[] = { "abort", "setNoDelay", "setSocketKeepAlive",
      "cork", "uncork", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("ClientRequest", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

static ScrDyn *scr_http_dynh_client_get(void *h, const char *key, size_t key_len) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  (void)key_len;
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    if (!c->sock) return scr_dyn_new_null();
    return scr_dyn_new_handle(c->sock, SCR_DYNH_NET_SOCKET);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_client_destroyed(c));
  /* writableEnded, and its deprecated alias `finished` */
  if (strcmp(key, "writableEnded") == 0 || strcmp(key, "finished") == 0)
    return scr_dyn_new_bool(c->ended);
  if (strcmp(key, "writableLength") == 0) return scr_dyn_new_num(scr_http_client_writable_length(c));
  if (strcmp(key, "writableNeedDrain") == 0)
    return scr_dyn_new_bool(scr_http_client_writable_need_drain(c));
  if (strcmp(key, "path") == 0) {
    ScrDyn *d = scr_dyn_new_str(c->path);
    return d;
  }
  if (strcmp(key, "method") == 0) return scr_dyn_new_str(c->method);
  {
    static const char *const known[] = { "aborted", "host", "protocol", "res",
      "reusedSocket", "maxHeadersCount", "headersSent", "writableFinished", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("ClientRequest", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_client_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_http_dynh_client_ops = {
  "ClientRequest",
  &scr_http_client_retain_v,
  &scr_http_client_release_v,
  &scr_http_dynh_client_invoke,
  &scr_http_dynh_client_get,
  &scr_http_dynh_client_set,
  NULL,
};

/* ── Agent (SCR_DYNH_HTTP_AGENT) ─────────────────────────────────────── */

/* A string-ish option field out of a dyn OBJ: STR answers its bytes,
 * NUM formats (the port), everything else reads as absent. */
static ScrStr *scr_http_dynh_opt_str(const ScrDyn *opts, const char *key) {
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return NULL;
  const ScrDyn *v = scr_dyn_obj_get(opts, key, strlen(key));
  if (v == NULL) return NULL;
  if (v->kind == SCR_DYN_STR) return scr_str_retain(v->v.str);
  if (v->kind == SCR_DYN_NUM) return scr_f64_to_scrstr(v->v.num);
  return NULL;
}

/* A hook's socket argument: the typed ref materialized first, then the net
 * socket handle. NULL with `*view` untouched when the value is not one. */
static ScrNetSocket *scr_http_agent_socket_arg(const ScrDyn *value, ScrDyn **view) {
  ScrDyn *materialized =
      value != NULL && value->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(value) : NULL;
  const ScrDyn *d = materialized != NULL ? materialized : value;
  ScrNetSocket *sock = d != NULL && d->kind == SCR_DYN_HANDLE &&
          d->v.handle.tag == SCR_DYNH_NET_SOCKET
      ? (ScrNetSocket *)d->v.handle.ptr
      : NULL;
  *view = materialized;
  return sock;
}

/* agent.keepSocketAlive(socket): Node's defaults — keep-alive with the
 * agent's keepAliveMsecs, the socket unref'd, the agent's timeout (0 when
 * unset) — and true. */
static ScrDyn *scr_http_agent_keep_socket_alive(ScrHttpAgent *a, ScrDyn *const *args, size_t argc) {
  ScrDyn *view = NULL;
  ScrNetSocket *sock = argc > 0 ? scr_http_agent_socket_arg(args[0], &view) : NULL;
  if (sock == NULL) {
    scr_dyn_arg_type_fail("socket", "an instance of net.Socket",
                          argc > 0 ? args[0] : scr_dyn_undefined());
    scr_dyn_release(view);
    return NULL;
  }
  scr_dyn_release(view);
  scr_net_sock_set_keepalive(sock, true, a->ka_msecs);
  scr_net_sock_set_ref(sock, false);
  scr_net_sock_set_timeout(sock, a->timeout_ms > 0 ? a->timeout_ms : 0);
  return scr_dyn_new_bool(true);
}

/* agent.reuseSocket(socket, request): the socket is referenced again and
 * carries the agent's timeout. */
static ScrDyn *scr_http_agent_reuse_socket(ScrHttpAgent *a, ScrDyn *const *args, size_t argc) {
  (void)a;
  ScrDyn *view = NULL;
  ScrNetSocket *sock = argc > 0 ? scr_http_agent_socket_arg(args[0], &view) : NULL;
  if (sock == NULL) {
    scr_dyn_arg_type_fail("socket", "an instance of net.Socket",
                          argc > 0 ? args[0] : scr_dyn_undefined());
    scr_dyn_release(view);
    return NULL;
  }
  scr_dyn_release(view);
  /* Node: the request learns its socket came from the free list, and the
   * socket is referenced again. The timeout is left as it is — Node applies
   * the request's own timeout next to the reuse, so the agent's timeout
   * must not overwrite a request-specific one. */
  if (argc > 1) {
    ScrDyn *req_view = args[1] != NULL && args[1]->kind == SCR_DYN_TYPED_REF
                           ? scr_dyn_typed_ref_materialize(args[1])
                           : NULL;
    const ScrDyn *req = req_view != NULL ? req_view : args[1];
    if (req != NULL && req->kind == SCR_DYN_HANDLE && req->v.handle.tag == SCR_DYNH_HTTP_CLIENT)
      ((ScrHttpClientReq *)req->v.handle.ptr)->reused = true;
    scr_dyn_release(req_view);
  }
  scr_net_sock_set_ref(sock, true);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The hooks as values: `const keep = agent.keepSocketAlive` keeps working
 * after the program drops its agent — the closure holds it. */
static ScrDyn *scr_http_agent_keep_alive_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrHttpAgent *a = scr_box_get_ref(clo->caps[0]); /* +1 */
  if (a == NULL) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *answer = scr_http_agent_keep_socket_alive(a, args, argc);
  scr_http_agent_release(a);
  return answer;
}

static ScrDyn *scr_http_agent_reuse_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrHttpAgent *a = scr_box_get_ref(clo->caps[0]); /* +1 */
  if (a == NULL) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *answer = scr_http_agent_reuse_socket(a, args, argc);
  scr_http_agent_release(a);
  return answer;
}

static ScrDyn *scr_http_agent_hook_value(ScrHttpAgent *a, bool keep) {
  ScrDynThunk thunk = keep ? &scr_http_agent_keep_alive_thunk : &scr_http_agent_reuse_thunk;
  ScrClosure *clo = scr_closure_new((void *)thunk, 1);
  clo->caps[0] = scr_box_new_obj(&scr_http_agent_retain_v, &scr_http_agent_release_v, NULL);
  scr_box_set_ref(clo->caps[0], scr_http_agent_retain(a));
  return scr_dyn_new_func(clo, thunk, keep ? 1 : 2, keep ? "(socket)" : "(socket,request)",
                          keep ? "keepSocketAlive" : "reuseSocket");
}

/* agent.createConnection(options[, callback]): Node's default dialer is
 * net.createConnection, so the net unit's dynamic entry does the work — its
 * argument ladder, validation and dial. The `signal` option rides the
 * event-target unit's abort-listener entry when the program links it; that
 * unit installs the entry in its table (scr_optional.h), so a program that
 * never makes an AbortSignal does not link it and no object format has to
 * resolve a reference to a unit that is not there. */

static ScrDyn *scr_http_agent_create_connection(ScrHttpAgent *a, ScrDyn *const *args,
                                                 size_t argc) {
  /* An https agent's default dialer is tls.connect. This path builds a plain
   * net socket, so a secure agent's call refuses instead of handing back an
   * unencrypted connection for traffic the program asked to secure. */
  if (a != NULL && a->secure) {
    static const char secure_text[] =
        "https.Agent createConnection (a TLS dial from an options record) is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, secure_text, sizeof secure_text - 1, "SC2020");
    return NULL;
  }
  static const char fence_text[] =
      "http.Agent createConnection options here are not supported by the runtime";
  ScrStr *fence = scr_str_new(fence_text, sizeof fence_text - 1);
  ScrNetSocket *sock = scr_net_connect_dyn(
      argc > 0 ? args[0] : scr_dyn_undefined(), argc > 1 ? args[1] : NULL,
      argc > 2 ? args[2] : NULL, NULL,
      scr_optional_event_target != NULL ? scr_optional_event_target->add_abort_listener : NULL,
      fence);
  scr_str_release(fence);
  if (sock == NULL) return NULL; /* an exception is pending */
  ScrDyn *out = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  scr_net_sock_release(sock);
  return out;
}

/* The typed rewrite's receiver check: the net dialer it lowers to builds a
 * plaintext socket, so an Agent value whose class is secure (an https.Agent,
 * however it is typed at the call site) must refuse instead of dialing.
 * The check is fail-closed: only an agent this runtime built and knows to be
 * plaintext may dial. A Node-island (or otherwise foreign) value could be an
 * https.Agent whose TLS dialer this lowering bypasses, which would silently
 * downgrade the connection to plaintext, so it refuses too. */
void scr_http_agent_create_connection_check(const ScrDyn *agent /*borrowed*/) {
  if (agent == NULL) return;
  if (agent->kind == SCR_DYN_HANDLE && agent->v.handle.tag == SCR_DYNH_HTTP_AGENT) {
    ScrHttpAgent *a = (ScrHttpAgent *)agent->v.handle.ptr;
    if (a == NULL || !a->secure) return;
    static const char secure_text[] =
        "https.Agent createConnection (a TLS dial from an options record) is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, secure_text, sizeof secure_text - 1, "SC2020");
    return;
  }
  static const char foreign_text[] =
      "createConnection on an Agent this compiled program did not create is not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, foreign_text, sizeof foreign_text - 1, "SC2020");
}

/* The dialer as a value, held like the other hooks. */
static ScrDyn *scr_http_agent_connect_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrHttpAgent *a = scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrDyn *answer = scr_http_agent_create_connection(a, args, argc);
  scr_http_agent_release(a);
  return answer;
}

static ScrDyn *scr_http_agent_connect_value(ScrHttpAgent *a) {
  ScrClosure *clo = scr_closure_new((void *)&scr_http_agent_connect_thunk, 1);
  clo->caps[0] = scr_box_new_obj(&scr_http_agent_retain_v, &scr_http_agent_release_v, NULL);
  scr_box_set_ref(clo->caps[0], scr_http_agent_retain(a));
  return scr_dyn_new_func(clo, &scr_http_agent_connect_thunk, 2, "(options,callback)",
                          "createConnection");
}

static ScrDyn *scr_http_dynh_agent_invoke(void *h, ScrDyn *self, const char *method,
                                          ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    /* Agent events ('free'/'timeout') ride the pooling the runtime does
     * not have — a named error, never an inert listener. */
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    scr_http_dynh_event_unsupported("Agent", name);
    return NULL;
  }
  if (strcmp(method, "getName") == 0) {
    const ScrDyn *opts = argc > 0 ? args[0] : scr_dyn_undefined();
    ScrDyn *view = opts->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(opts) : NULL;
    if (opts->kind == SCR_DYN_TYPED_REF && view == NULL) return NULL; /* pending */
    if (view != NULL) opts = view;
    ScrStr *name = scr_http_agent_public_name(opts, a->secure);
    scr_dyn_release(view);
    /* A failing option (a throwing getter, a Symbol, a failing coercion)
     * throws out of getName, as Node's key construction does. */
    if (name == NULL) return NULL;
    ScrDyn *d = scr_dyn_new_str(name);
    scr_str_release(name);
    return d;
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_agent_destroy(a);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(method, "keepSocketAlive") == 0)
    return scr_http_agent_keep_socket_alive(a, args, argc);
  if (strcmp(method, "reuseSocket") == 0) return scr_http_agent_reuse_socket(a, args, argc);
  if (strcmp(method, "createConnection") == 0)
    return scr_http_agent_create_connection(a, args, argc);
  {
    static const char *const known[] = { "createSocket",
      "addRequest", "removeSocket", "off", "removeListener",
      "removeAllListeners", "emit", "prependListener", "prependOnceListener",
      "listenerCount", "listeners", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("Agent", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  (void)self;
  return NULL;
}

/* The sockets/requests snapshots: name → array (fresh objects per read;
 * the tests read lengths, membership, and key presence — empty buckets
 * are OMITTED, Node deletes drained keys). */
static ScrDyn *scr_http_dynh_agent_table(ScrHttpAgent *a, bool queued) {
  ScrDyn *obj = scr_dyn_new_obj();
  for (ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
    if (e->queued != queued) continue;
    ScrDyn *item = queued
        ? scr_dyn_new_handle(e->client, SCR_DYNH_HTTP_CLIENT)
        : e->client->sock ? scr_dyn_new_handle(e->client->sock, SCR_DYNH_NET_SOCKET) : NULL;
    if (item == NULL) continue;
    ScrDyn *arr = scr_dyn_obj_get(obj, e->name->data, e->name->len); /* borrowed */
    if (arr == NULL || arr->kind != SCR_DYN_ARR) {
      ScrDyn *fresh = scr_dyn_new_arr();
      scr_dyn_arr_push(fresh, item); /* moves */
      scr_dyn_obj_set(obj, e->name->data, e->name->len, fresh); /* moves */
    } else {
      scr_dyn_arr_push(arr, item); /* moves */
    }
  }
  return obj;
}

static ScrDyn *scr_http_dynh_agent_get(void *h, const char *key, size_t key_len) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  (void)key_len;
  if (strcmp(key, "maxSockets") == 0) return scr_dyn_new_num(a->max_sockets);
  if (strcmp(key, "maxTotalSockets") == 0) return scr_dyn_new_num(a->max_total);
  if (strcmp(key, "maxFreeSockets") == 0) return scr_dyn_new_num(a->max_free);
  if (strcmp(key, "keepAlive") == 0) return scr_dyn_new_bool(a->keep_alive);
  if (strcmp(key, "keepAliveMsecs") == 0) return scr_dyn_new_num(a->ka_msecs);
  if (strcmp(key, "scheduling") == 0) return scr_dyn_retain(a->scheduling_val);
  if (strcmp(key, "defaultPort") == 0) return scr_dyn_new_num(a->default_port);
  if (strcmp(key, "protocol") == 0) {
    ScrStr *s = scr_str_new(a->secure ? "https:" : "http:", a->secure ? 6 : 5);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "sockets") == 0) return scr_http_dynh_agent_table(a, false);
  if (strcmp(key, "requests") == 0) return scr_http_dynh_agent_table(a, true);
  if (strcmp(key, "freeSockets") == 0) {
    /* { name: [socket, ...] }, oldest first like Node's arrays */
    ScrDyn *obj = scr_dyn_new_obj();
    for (ScrHttpAgentFree *f = a->free_socks; f; f = f->next) {
      ScrDyn *arr = scr_dyn_obj_get(obj, f->name->data, f->name->len);
      if (arr == NULL) {
        arr = scr_dyn_new_arr();
        scr_dyn_obj_set(obj, f->name->data, f->name->len, arr);
      }
      ScrDyn *item = scr_dyn_new_handle(f->sock, SCR_DYNH_NET_SOCKET);
      scr_dyn_arr_push(arr, item);
    }
    /* the list is most recent first: reverse each array into Node's order */
    for (size_t i = 0; i < scr_dyn_obj_count(obj); i++) {
      ScrDyn *arr = scr_dyn_obj_value_at(obj, i);
      for (size_t l = 0, r = arr->v.arr.len ? arr->v.arr.len - 1 : 0; l < r; l++, r--) {
        ScrDyn *t = arr->v.arr.items[l];
        arr->v.arr.items[l] = arr->v.arr.items[r];
        arr->v.arr.items[r] = t;
      }
    }
    return obj;
  }
  if (strcmp(key, "totalSocketCount") == 0) return scr_dyn_new_num((double)a->sock_count->n);
  /* the socket hooks are functions in Node: the two the runtime implements
   * answer a bound function, the dial hook stays a named fence */
  if (strcmp(key, "keepSocketAlive") == 0) return scr_http_agent_hook_value(a, true);
  if (strcmp(key, "reuseSocket") == 0) return scr_http_agent_hook_value(a, false);
  if (strcmp(key, "createConnection") == 0) return scr_http_agent_connect_value(a);
  {
    /* the hooks are functions in Node: a read must not answer
     * undefined, and an assignment is refused in the setter below */
    static const char *const known[] = { "options", "maxTotalSockets", "createSocket", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("Agent", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_agent_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  (void)key_len;
  if (strcmp(key, "scheduling") == 0) {
    /* a plain property: any assigned value is kept, as Node's is, and the
     * pick order follows it — Node reads `this.scheduling === 'fifo'` at
     * the moment it takes a free socket */
    scr_dyn_release(a->scheduling_val);
    a->scheduling_val = scr_dyn_retain((ScrDyn *)value);
    a->fifo = value->kind == SCR_DYN_STR && value->v.str->len == 4 &&
              memcmp(value->v.str->data, "fifo", 4) == 0;
    return true;
  }
  if (strcmp(key, "defaultPort") == 0 || strcmp(key, "maxSockets") == 0 ||
      strcmp(key, "maxTotalSockets") == 0 || strcmp(key, "maxFreeSockets") == 0 ||
      strcmp(key, "keepAliveMsecs") == 0) {
    if (value->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail(key, "of type number", value);
      return true; /* handled: the exception is pending */
    }
    if (strcmp(key, "defaultPort") == 0) a->default_port = value->v.num;
    else if (strcmp(key, "maxSockets") == 0) a->max_sockets = value->v.num;
    else if (strcmp(key, "maxTotalSockets") == 0) a->max_total = value->v.num;
    else if (strcmp(key, "maxFreeSockets") == 0) a->max_free = value->v.num;
    else a->ka_msecs = value->v.num;
    return true;
  }
  return false; /* createSocket/createConnection installs: the named fence */
}

static const ScrDynHandleOps scr_http_dynh_agent_ops = {
  "Agent",
  &scr_http_agent_retain_v,
  &scr_http_agent_release_v,
  &scr_http_dynh_agent_invoke,
  &scr_http_dynh_agent_get,
  &scr_http_dynh_agent_set,
  NULL,
};

void scr_http_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_HTTP_REQ, &scr_http_dynh_req_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_RES, &scr_http_dynh_res_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_CLIENT, &scr_http_dynh_client_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_AGENT, &scr_http_dynh_agent_ops);
  scr_net_set_dynh_http_on(&scr_http_dynh_server_on);
}

/* Checked-dynamic chunks into TYPED res/client handles — the
 * scr_net_sock_write_dynv story (the static lowering's dyn-data arm). */
bool scr_http_res_write_dynv(ScrHttpRes *r, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) return scr_http_res_write_str(r, d->v.str);
  if (d->kind == SCR_DYN_BYTES) return scr_http_res_write_bytes(r, d->v.bytes);
  scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
  return false;
}

void scr_http_res_end_dynv(ScrHttpRes *r, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_res_end_str(r, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_res_end_bytes(r, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_http_res_end(r);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

bool scr_http_client_write_dynv(ScrHttpClientReq *c, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) return scr_http_client_write_str(c, d->v.str);
  if (d->kind == SCR_DYN_BYTES) return scr_http_client_write_bytes(c, d->v.bytes);
  scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
  return false;
}

void scr_http_client_end_dynv(ScrHttpClientReq *c, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_client_end_str(c, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_client_end_bytes(c, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_http_client_end(c);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

/* http.request/get with a URL-STRING first argument — the suite's
 * `http.get(`http://127.0.0.1:${port}/x`)` spelling. Parses through the
 * WHATWG unit (scr_url.c, always linked): an unparsable input throws
 * scr_url_new's catchable "Invalid URL" TypeError; a non-http scheme
 * throws Node's ERR_INVALID_PROTOCOL shape. Path is pathname + search
 * (fragment dropped, Node's client behavior). cb MOVES (nullable);
 * result +1 or NULL with the exception pending. */
#include "scr_url_internal.h"

/* The URL forms' credentials fence, shared with the URL+options merge
 * below. `api` names the calling entry point ("https.request"). */
static void scr_http_req_url_credentials_fail(const char *api) {
  scr_http_req_opts_fence(
      api, "auth",
      "a URL's username and password are not sent; put the Authorization header in headers");
}

bool scr_http_url_parts(ScrStr *url /*borrowed*/, bool secure, const char *api,
                         ScrStr **host_out /*+1*/, double *port_out, ScrStr **path_out /*+1*/) {
  ScrUrl *u = scr_url_new(url);
  if (!u) return false; /* Invalid URL pending */
  /* A URL's username and password become Node's `auth` option, which sets
   * the Authorization header. This client sets none of the auth shapes, so
   * credentials in the URL are a fence rather than a request that quietly
   * leaves them off. */
  if (u->userinfo->len > 0) {
    scr_http_req_url_credentials_fail(api);
    scr_url_release(u);
    return false;
  }
  /* The scheme is checked against the MODULE the call came from, not read
   * off the URL: http.get('https://…') is Node's ERR_INVALID_PROTOCOL, not
   * an implicit upgrade to https. Hence `secure` as a parameter. */
  const char *want = secure ? "https" : "http";
  const size_t wantlen = secure ? 5 : 4;
  if (!(u->scheme->len == wantlen && memcmp(u->scheme->data, want, wantlen) == 0)) {
    char msg[128];
    int n = snprintf(msg, sizeof msg, "Protocol \"%.*s:\" not supported. Expected \"%s:\"",
                     (int)(u->scheme->len < 32 ? u->scheme->len : 32), u->scheme->data, want);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_PROTOCOL");
    scr_url_release(u);
    return false;
  }
  double port = secure ? 443 : 80;
  if (u->port->len > 0) {
    port = 0;
    for (size_t i = 0; i < u->port->len; i++) port = port * 10 + (u->port->data[i] - '0');
  }
  /* IPv6 authority arrives bracketed ("[::1]") — the dial wants the bare
   * address, like Node's client strips them. */
  if (u->host->len >= 2 && u->host->data[0] == '[' && u->host->data[u->host->len - 1] == ']') {
    *host_out = scr_str_new(u->host->data + 1, u->host->len - 2);
  } else {
    *host_out = scr_str_retain(u->host);
  }
  if (u->query->len > 0) {
    *path_out = scr_str_concat(u->path, u->query);
  } else {
    *path_out = u->path->len > 0 ? scr_str_retain(u->path) : scr_str_new("/", 1);
  }
  *port_out = port;
  scr_url_release(u);
  return true;
}

ScrHttpClientReq *scr_http_request_url(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                        bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn) {
  ScrStr *host;
  ScrStr *path;
  double port;
  if (!scr_http_url_parts(url, false, "http.request", &host, &port, &path)) {
    if (cb) scr_closure_release(cb);
    return NULL; /* Invalid URL / ERR_INVALID_PROTOCOL / credentials pending */
  }
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 0); /* request_impl reads the pairs array */
  ScrHttpClientReq *c = scr_http_request_ex(host, port, path, method, 0, pairs, auto_end,
                                             cb, fn, 80, NULL, NULL, false);
  scr_arr_release(pairs);
  scr_str_release(host);
  scr_str_release(path);
  return c;
}

/* ── http.request(options) with a runtime options record ─────────────────
 *
 * The options value of http.request/get when the compiler cannot see an
 * object literal: a RequestOptions variable, or a literal that spreads one
 * or sets socketPath. Node's ClientRequest constructor reads it at run
 * time; so does this walk, in Node's validation order and with its error
 * shapes. Documented options outside the implemented set throw the
 * runtime fence when they carry a value, rather than being ignored;
 * undocumented keys are ignored, as Node ignores them. */

/* The documented options this walk does not implement. A truthy value
 * fences; setHost and setDefaultHeaders fence only when false. */
static const char *const SCR_HTTP_REQ_FENCED_OPTIONS[] = {
  "auth", "createConnection", "family", "hints", "httpValidation", "insecureHTTPParser",
  "joinDuplicateHeaders", "localAddress", "localPort", "lookup", "uniqueHeaders", NULL,
};

static const char SCR_HTTP_REQ_SUPPORTED[] =
    "hostname/host, port, path, method, headers, timeout, agent, signal, socketPath, "
    "defaultPort, protocol, and maxHeaderSize are the supported options";

/* validateHeaderName and validateHeaderValue over one pair of the flat
 * headers array: a name that is not a string throws
 * ERR_INVALID_HTTP_TOKEN with its string form, and an array value
 * validates each element. */
static void scr_http_req_validate_header_pair(const ScrDyn *name, const ScrDyn *value) {
  ScrStr *label = scr_str_new("", 0);
  if (name->kind == SCR_DYN_STR) {
    scr_http_validate_header_name(name->v.str, label);
  } else {
    ScrStr *text = scr_dyn_string_coerce_js(name);
    if (text != NULL) {
      scr_http_throw_invalid_header_name(text, label);
      scr_str_release(text);
    }
  }
  scr_str_release(label);
  if (scr_exc_pending()) return;
  if (value->kind == SCR_DYN_ARR) {
    for (size_t k = 0; k < value->v.arr.len && !scr_exc_pending(); k++)
      scr_http_validate_header_value(name->v.str, value->v.arr.items[k]);
  } else {
    scr_http_validate_header_value(name->v.str, value);
  }
}

/* util.inspect's one-line rendering of a short array ("[ 'x-a', 5 ]"): up
 * to six primitive entries whose rendering stays within inspect's
 * 80-column break length (a start of n + 11, plus the separators and each
 * entry). NULL when inspect would group or break the entries, or an entry
 * is not a primitive or renders outside ASCII (inspect counts UTF-16
 * units). */
static ScrStr *scr_http_inspect_short_array(const ScrDyn *list) {
  size_t n = list->v.arr.len;
  if (n == 0 || n > 6) return NULL;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "[ ");
  size_t total = 2 * n + 11;
  bool fits = true;
  for (size_t i = 0; i < n && fits; i++) {
    const ScrDyn *v = list->v.arr.items[i];
    ScrStr *part = NULL;
    switch (v->kind) {
    case SCR_DYN_STR: part = scr_str_inspect_quoted(v->v.str, false); break;
    case SCR_DYN_NUM:
      part = v->v.num == 0 && signbit(v->v.num) ? scr_str_new("-0", 2) : scr_f64_to_scrstr(v->v.num);
      break;
    case SCR_DYN_BOOL: part = v->v.b ? scr_str_new("true", 4) : scr_str_new("false", 5); break;
    case SCR_DYN_NULL: part = scr_str_new("null", 4); break;
    case SCR_DYN_UNDEF: part = scr_str_new("undefined", 9); break;
    default: break;
    }
    if (part == NULL) {
      fits = false;
      break;
    }
    for (size_t k = 0; k < part->len && fits; k++) fits = (unsigned char)part->data[k] < 0x80;
    total += part->len;
    if (total > 80) fits = false;
    if (i > 0) scr_jb_puts(&b, ", ");
    scr_jb_write(&b, part->data, part->len);
    scr_str_release(part);
  }
  scr_jb_puts(&b, " ]");
  ScrStr *out = scr_jb_finish(&b);
  if (fits) return out;
  scr_str_release(out);
  return NULL;
}

/* Node's ERR_INVALID_ARG_VALUE for a flat headers array of odd length.
 * Arrays whose inspected form scr_http_inspect_short_array cannot
 * reproduce fence instead. */
static void scr_http_req_odd_headers_fail(const char *api, const ScrDyn *list) {
  ScrStr *shown = scr_http_inspect_short_array(list);
  if (shown == NULL) {
    scr_http_req_opts_fence(api, "headers",
                            "the odd-length headers array error prints up to six short primitive entries here");
    return;
  }
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The argument 'headers' is invalid. Received ");
  scr_jb_write(&b, shown->data, shown->len);
  scr_str_release(shown);
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(msg);
}

void scr_http_req_opts_fence(const char *api, const char *key, const char *hint) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, api);
  scr_jb_puts(&b, " option '");
  scr_jb_puts(&b, key);
  scr_jb_puts(&b, "' has no static lowering — ");
  scr_jb_puts(&b, hint);
  { ScrStr *refused = scr_jb_finish(&b); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
}

void scr_http_req_opts_free(ScrHttpReqOpts *o) {
  scr_str_release(o->host);
  scr_str_release(o->path);
  scr_str_release(o->method);
  scr_str_release(o->socket_path);
  if (o->headers) scr_arr_release(o->headers);
  scr_dyn_release(o->agent);
  scr_dyn_release(o->signal);
  scr_dyn_release(o->view);
  memset(o, 0, sizeof *o);
}

/* A member of the options record, NULL when absent or undefined. */
static const ScrDyn *scr_http_req_opt(const ScrDyn *opts, const char *key) {
  const ScrDyn *v = scr_dyn_obj_get(opts, key, strlen(key));
  return v == NULL || v->kind == SCR_DYN_UNDEF ? NULL : v;
}

static bool scr_http_req_truthy(const ScrDyn *v) { return v != NULL && scr_dyn_truthy(v); }

/* validatePort's accepted values: an integer in [0, 65535] or a string
 * holding one. NaN when the value is not a valid port. */
static double scr_http_req_port_value(const ScrDyn *v) {
  if (v->kind == SCR_DYN_NUM) {
    double n = v->v.num;
    return n == n && trunc(n) == n && n >= 0 && n <= 65535 ? n : NAN;
  }
  if (v->kind == SCR_DYN_STR) {
    bool blank = true;
    for (size_t i = 0; i < v->v.str->len && blank; i++)
      blank = isspace((unsigned char)v->v.str->data[i]) != 0;
    if (blank) return NAN;
    ScrStr *s = scr_str_retain(v->v.str);
    double n = scr_string_to_number(s);
    scr_str_release(s);
    return n == n && trunc(n) == n && n >= 0 && n <= 65535 ? n : NAN;
  }
  return NAN;
}

/* Reads `opts` (borrowed) into `o` in the ClientRequest constructor's
 * order. False with the exception pending (`o` holds nothing). */
bool scr_http_req_opts_read(const ScrDyn *opts, bool secure, const char *api, ScrHttpReqOpts *o) {
  memset(o, 0, sizeof *o);
  o->port = -1;
  o->default_port = secure ? 443 : 80;
  if (opts != NULL && opts->kind == SCR_DYN_TYPED_REF) {
    o->view = scr_dyn_typed_ref_materialize(opts);
    opts = o->view;
  }
  if (opts == NULL || opts->kind == SCR_DYN_UNDEF || opts->kind == SCR_DYN_NULL) {
    opts = NULL; /* Node spreads it: every option takes its default */
  } else if (opts->kind != SCR_DYN_OBJ) {
    scr_http_req_opts_fence(api, "options", "pass an options object or a URL string");
    scr_http_req_opts_free(o);
    return false;
  }
#define OPT(key) (opts != NULL ? scr_http_req_opt(opts, key) : NULL)
  /* agent: false, null/undefined (the global agent), or an Agent */
  const ScrDyn *agent = OPT("agent");
  if (agent != NULL && agent->kind != SCR_DYN_NULL &&
      !(agent->kind == SCR_DYN_BOOL && !agent->v.b) &&
      !(agent->kind == SCR_DYN_HANDLE && agent->v.handle.tag == SCR_DYNH_HTTP_AGENT)) {
    scr_dyn_prop_type_fail("options.agent", "one of Agent-like Object, undefined, or false", agent);
    scr_http_req_opts_free(o);
    return false;
  }
  if (agent != NULL) o->agent = scr_dyn_retain((ScrDyn *)agent);
  bool agent_secure = secure;
  if (agent != NULL && agent->kind == SCR_DYN_HANDLE)
    agent_secure = ((ScrHttpAgent *)agent->v.handle.ptr)->secure;
  /* path: String(options.path) when truthy, without unescaped characters */
  const ScrDyn *path = OPT("path");
  if (scr_http_req_truthy(path)) {
    o->path = scr_dyn_string_coerce_js(path);
    if (o->path == NULL) {
      scr_http_req_opts_free(o);
      return false;
    }
    if (!scr_http_request_path_valid(o->path)) {
      scr_http_req_opts_free(o);
      return false;
    }
  } else {
    o->path = scr_str_new("/", 1);
  }
  /* protocol: options.protocol || the agent's, which must match */
  const ScrDyn *protocol = OPT("protocol");
  const char *expected = agent_secure ? "https:" : "http:";
  if (scr_http_req_truthy(protocol)) {
    ScrStr *p = scr_dyn_string_coerce_js(protocol);
    if (p == NULL) {
      scr_http_req_opts_free(o);
      return false;
    }
    if (p->len != strlen(expected) || memcmp(p->data, expected, p->len) != 0) {
      char msg[192];
      int n = snprintf(msg, sizeof msg, "Protocol \"%.*s\" not supported. Expected \"%s\"",
                       (int)(p->len < 64 ? p->len : 64), p->data, expected);
      scr_str_release(p);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_PROTOCOL");
      scr_http_req_opts_free(o);
      return false;
    }
    scr_str_release(p);
  }
  /* defaultPort, then port (validated when the dial is TCP) */
  const ScrDyn *default_port = OPT("defaultPort");
  if (scr_http_req_truthy(default_port) && default_port->kind == SCR_DYN_NUM)
    o->default_port = (int)default_port->v.num;
  else if (agent != NULL && agent->kind == SCR_DYN_HANDLE)
    o->default_port = (int)((ScrHttpAgent *)agent->v.handle.ptr)->default_port;
  const ScrDyn *port = OPT("port");
  /* host: validateHost(hostname) || validateHost(host) || 'localhost' */
  static const char *const host_keys[] = { "hostname", "host" };
  for (size_t i = 0; i < 2; i++) {
    const ScrDyn *h = OPT(host_keys[i]);
    if (h == NULL || h->kind == SCR_DYN_NULL) continue;
    if (h->kind != SCR_DYN_STR) {
      char name[24];
      snprintf(name, sizeof name, "options.%s", host_keys[i]);
      scr_dyn_prop_type_fail(name, "of type string or one of undefined or null", h);
      scr_http_req_opts_free(o);
      return false;
    }
    if (o->host == NULL && h->v.str->len > 0) o->host = scr_str_retain(h->v.str);
  }
  if (o->host == NULL) o->host = scr_str_new("localhost", 9);
  const ScrDyn *set_host = OPT("setHost");
  if (set_host != NULL && set_host->kind == SCR_DYN_BOOL && !set_host->v.b) {
    scr_http_req_opts_fence(api, "setHost", "the Host header is always sent — leave setHost at its true default");
    scr_http_req_opts_free(o);
    return false;
  }
  const ScrDyn *set_default = OPT("setDefaultHeaders");
  if (set_default != NULL && set_default->kind == SCR_DYN_BOOL && !set_default->v.b) {
    scr_http_req_opts_fence(api, "setDefaultHeaders", "the default headers are always sent — leave setDefaultHeaders at its true default");
    scr_http_req_opts_free(o);
    return false;
  }
  const ScrDyn *socket_path = OPT("socketPath");
  /* timeout: getTimerDuration(options.timeout, 'timeout') */
  const ScrDyn *timeout = OPT("timeout");
  if (timeout != NULL) {
    if (timeout->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("timeout", "of type number", timeout);
      scr_http_req_opts_free(o);
      return false;
    }
    double t = timeout->v.num;
    if (!(t >= 0 && isfinite(t))) {
      char recv[48], msg[192];
      scr_num_received(t, recv);
      int n = snprintf(msg, sizeof msg,
                       "The value of \"timeout\" is out of range. It must be a non-negative finite number. Received %s",
                       recv);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
      scr_http_req_opts_free(o);
      return false;
    }
    o->timeout = t;
  }
  /* method: a string token, upper-cased; GET when absent or empty */
  const ScrDyn *method = OPT("method");
  if (method != NULL && method->kind != SCR_DYN_NULL && method->kind != SCR_DYN_STR) {
    scr_dyn_prop_type_fail("options.method", "of type string", method);
    scr_http_req_opts_free(o);
    return false;
  }
  if (method != NULL && method->kind == SCR_DYN_STR && method->v.str->len > 0) {
    o->method = scr_str_new(method->v.str->data, method->v.str->len);
    for (size_t i = 0; i < o->method->len; i++) {
      if (!scr_http_token_char((unsigned char)o->method->data[i])) {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Method must be a valid HTTP token [\"");
        scr_jb_write(&b, o->method->data, o->method->len);
        scr_jb_puts(&b, "\"]");
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_HTTP_TOKEN");
        scr_str_release(msg);
        scr_http_req_opts_free(o);
        return false;
      }
    }
    for (size_t i = 0; i < o->method->len; i++) {
      unsigned char ch = (unsigned char)o->method->data[i];
      if (ch >= 'a' && ch <= 'z') o->method->data[i] = (char)(ch - 'a' + 'A');
    }
  } else {
    o->method = scr_str_new("GET", 3);
  }
  const ScrDyn *max_header = OPT("maxHeaderSize");
  if (max_header != NULL) {
    if (max_header->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("maxHeaderSize", "of type number", max_header);
      scr_http_req_opts_free(o);
      return false;
    }
    o->max_header_size = max_header->v.num;
    o->has_max_header_size = true;
  }
  for (size_t i = 0; SCR_HTTP_REQ_FENCED_OPTIONS[i] != NULL; i++) {
    if (scr_http_req_truthy(OPT(SCR_HTTP_REQ_FENCED_OPTIONS[i]))) {
      scr_http_req_opts_fence(api, SCR_HTTP_REQ_FENCED_OPTIONS[i], SCR_HTTP_REQ_SUPPORTED);
      scr_http_req_opts_free(o);
      return false;
    }
  }
  /* headers: an object (String(number) values, arrays as repeated lines)
   * or the flat [name, value, ...] array */
  const ScrDyn *headers = OPT("headers");
  ScrDyn *headers_view = NULL;
  if (headers != NULL && headers->kind == SCR_DYN_TYPED_REF) {
    headers_view = scr_dyn_typed_ref_materialize(headers);
    headers = headers_view;
  }
  if (headers != NULL && headers->kind == SCR_DYN_OBJ) {
    for (size_t i = 0; i < scr_dyn_obj_count(headers); i++) {
      ScrDynProp e = scr_dyn_obj_prop_at(headers, i);
      ScrStr *name = scr_str_new(e.key, e.key_len);
      ScrStr *label = scr_str_new("", 0);
      scr_http_validate_header_name(name, label);
      scr_str_release(label);
      const ScrDyn *v = e.value;
      if (!scr_exc_pending()) {
        if (v->kind == SCR_DYN_ARR) {
          for (size_t k = 0; k < v->v.arr.len && !scr_exc_pending(); k++)
            scr_http_validate_header_value(name, v->v.arr.items[k]);
        } else {
          scr_http_validate_header_value(name, v);
        }
      }
      scr_str_release(name);
      if (scr_exc_pending()) break;
    }
    if (!scr_exc_pending()) o->headers = scr_http_dynh_pairs(headers, true);
  } else if (headers != NULL && headers->kind == SCR_DYN_ARR) {
    /* Node's _storeHeader checks that the flat [name, value, ...] form has
     * an even length, then validates each name and value. The
     * [[name, value], ...] entry form is not modeled. */
    size_t n = headers->v.arr.len;
    if (n > 0 && headers->v.arr.items[0]->kind == SCR_DYN_ARR) {
      scr_http_req_opts_fence(
          api, "headers",
          "headers is an object of string or number values or a flat [name, value, ...] array here");
    } else if (n % 2 != 0) {
      scr_http_req_odd_headers_fail(api, headers);
    } else {
      for (size_t i = 0; i < n && !scr_exc_pending(); i += 2)
        scr_http_req_validate_header_pair(headers->v.arr.items[i], headers->v.arr.items[i + 1]);
    }
    if (!scr_exc_pending()) o->headers = scr_http_dynh_flat_pairs(headers);
  } else if (headers != NULL && headers->kind != SCR_DYN_NULL) {
    scr_http_req_opts_fence(api, "headers", "headers is an object of string or number values here");
  }
  scr_dyn_release(headers_view);
  if (scr_exc_pending()) {
    scr_http_req_opts_free(o);
    return false;
  }
  if (o->headers == NULL) o->headers = scr_arr_new(SCR_ELEM_STR, 0);
  const ScrDyn *signal = OPT("signal");
  if (signal != NULL) o->signal = scr_dyn_retain((ScrDyn *)signal);
  /* the connection: a Unix socket (net validates the path) or host:port */
  if (scr_http_req_truthy(socket_path)) {
    if (socket_path->kind != SCR_DYN_STR) {
      scr_dyn_prop_type_fail("options.path", "of type string", socket_path);
      scr_http_req_opts_free(o);
      return false;
    }
    o->socket_path = scr_str_retain(socket_path->v.str);
    if (scr_http_req_truthy(port)) {
      double n = scr_http_req_port_value(port);
      if (n == n) o->port = n;
    }
  } else if (scr_http_req_truthy(port)) {
    double n = scr_http_req_port_value(port);
    if (n != n) {
      char detail[96], msg[192];
      const char *d = scr_dyn_specific_type(port, detail, sizeof detail);
      int len = snprintf(msg, sizeof msg, "Port should be >= 0 and < 65536. Received %s.", d);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_SOCKET_BAD_PORT");
      scr_http_req_opts_free(o);
      return false;
    }
    o->port = n;
  }
#undef OPT
  return true;
}

/* Builds the request `o` describes (its references stay with `o`). The
 * signal is checked before construction and attached after it, like the
 * literal lowering's sequence. +1, or NULL with the exception pending. */
ScrHttpClientReq *scr_http_req_opts_send(ScrHttpReqOpts *o, bool auto_end,
                                         ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                         ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener),
                                         void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                         ScrStr *pool_key /*borrowed, nullable*/) {
  if (o->signal != NULL) {
    scr_http_client_signal_check(o->signal);
    if (scr_exc_pending()) {
      if (cb) scr_closure_release(cb);
      return NULL;
    }
  }
  /* without a port option the agent's default port applies (< 0), and
   * without an agent the scheme's */
  double port = o->port >= 0 ? o->port : o->agent != NULL && o->agent->kind == SCR_DYN_HANDLE ? -1
                                                                                     : o->default_port;
  scr_http_next_socket_path = o->socket_path;
  scr_http_socket_dialer = &scr_net_connect_path;
  ScrHttpClientReq *c = scr_http_request_agent_ex(
      o->host, port, o->path, o->method, o->timeout, o->headers, auto_end, o->agent, cb, fn,
      o->default_port, wrap, wrap_ctx, pool_key);
  if (c == NULL) return NULL;
  if (o->has_max_header_size) {
    scr_http_client_max_header_size(c, o->max_header_size);
    if (scr_exc_pending()) return c;
  }
  if (o->signal != NULL) scr_http_client_add_abort_signal(c, o->signal, add_abort);
  return c;
}

/* http.request/http.get(options[, cb]) with a runtime options record. */
ScrHttpClientReq *scr_http_request_dyn(const ScrDyn *opts /*borrowed*/, bool auto_end,
                                       ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                       ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)) {
  ScrHttpReqOpts o;
  if (!scr_http_req_opts_read(opts, false, "http.request", &o)) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  ScrHttpClientReq *c = scr_http_req_opts_send(&o, auto_end, cb, fn, add_abort, NULL, NULL, NULL);
  scr_http_req_opts_free(&o);
  return c;
}

/* The options record a URL+options call reads, built as Node builds it:
 * `{ ...urlToHttpOptions(new URL(url)), ...options }`. The URL is parsed
 * fresh here (an unparsable input throws scr_url_new's catchable "Invalid
 * URL", and credentials fence), every URL field arrives with Node's own
 * meaning (hostname without IPv6 brackets, port only when the URL has one,
 * path as pathname plus search), and the options' own members then replace
 * the URL's through Object.assign — the spread's order, so `protocol` for
 * one can override the URL's scheme, exactly Node's merge. +1, or NULL with
 * the exception pending; `api` names the calling entry point. */
ScrDyn *scr_http_url_req_options(ScrStr *url /*borrowed*/, const ScrDyn *opts /*borrowed*/,
                                 const char *api) {
  ScrUrl *u = scr_url_new(url);
  if (u == NULL) return NULL; /* Invalid URL pending */
  if (u->userinfo->len > 0) {
    scr_http_req_url_credentials_fail(api);
    scr_url_release(u);
    return NULL;
  }
  ScrDyn *merged = scr_url_to_http_options(u);
  scr_url_release(u);
  if (merged == NULL) return NULL; /* a URL component read threw */
  if (opts != NULL && opts->kind != SCR_DYN_UNDEF && opts->kind != SCR_DYN_NULL) {
    ScrDyn *assigned = scr_dyn_assign(merged, opts);
    scr_dyn_release(merged);
    merged = assigned;
  }
  return merged;
}

/* http.request/http.get(url[, options][, cb]) — the URL-string form whose
 * options value the compiler cannot see into (or that carries Node's
 * merge semantics the literal path does not model). The merged record then
 * takes the same runtime walk as the options form. */
ScrHttpClientReq *scr_http_request_url_dyn(ScrStr *url /*borrowed*/,
                                           const ScrDyn *opts /*borrowed*/, bool auto_end,
                                           ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                           ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)) {
  ScrDyn *merged = scr_http_url_req_options(url, opts, "http.request");
  if (merged == NULL) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  ScrHttpClientReq *c = scr_http_request_dyn(merged, auto_end, cb, fn, add_abort);
  scr_dyn_release(merged);
  return c;
}
