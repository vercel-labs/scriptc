/* scriptc runtime — node:http (scr_http.c). Included by scr_runtime.h, which
 * says where new declarations go. */
#ifndef SCR_HTTP_H
#define SCR_HTTP_H

#include "scr_tls.h"

/* ── node:http, the server slice (scr_http.c — compiled only when the
 * program uses it; rides scr_net.c wholesale, design note atop the
 * file). http.createServer returns an ORDINARY ScrNetServer (listen/
 * close/address/'error' reuse the net surface); req/res are lean
 * refcounted handles, listeners dropping at settlement like sockets. */
typedef struct ScrHttpReq ScrHttpReq;
typedef struct ScrHttpRes ScrHttpRes;
typedef void (*ScrHttpReqFn)(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res); /* both +1 */
typedef void (*ScrHttpConnectH2Fn)(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res); /* both +1 */
/* 'upgrade' listeners, both sides: (req-or-res, socket, head) — all +1.
 * The parser steps aside (native reader cleared) and the socket is the
 * listener's raw stream; `head` carries bytes read past the 101/request
 * head. Requests with Connection: upgrade + an Upgrade header fire the
 * server list INSTEAD of 'request'; a 101 response fires the client list
 * INSTEAD of 'response'; either side with NO listener destroys the
 * socket, Node's default. */
typedef void (*ScrHttpUpgradeFn)(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);

ScrHttpReq *scr_http_req_retain(ScrHttpReq *r);
void scr_http_req_release(ScrHttpReq *r);
void *scr_http_req_retain_v(void *p);
void scr_http_req_release_v(void *p);
ScrHttpRes *scr_http_res_retain(ScrHttpRes *r);
void scr_http_res_release(ScrHttpRes *r);
void *scr_http_res_retain_v(void *p);
void scr_http_res_release_v(void *p);

/* ── the h2 compat seam (scr_http.c ⇄ scr_http2.c) ─────────────────────
 * Http2ServerRequest/Http2ServerResponse ARE the req/res handles above;
 * scr_http2.c (linked only when the real h2 surface is used) installs
 * the transport vtable — response write paths become HEADERS/DATA
 * frames — and the request-registration hook that routes
 * server.on("request", ...) on an h2-tagged server ctx to the h2
 * request list. scr_http.c links WITHOUT scr_http2.c, so the seam is a
 * pointer pair, never a hard symbol reference in that direction. */
typedef struct ScrHttpH2Ops {
  void *(*retain)(void *stream);
  void (*release)(void *stream);
  /* Serialize + send the response HEADERS frame: :status first, then the
   * set headers (connection-specific names dropped, h2's rule), then the
   * implicit date unless add_date is false (res.sendDate = false). */
  void (*respond)(void *stream, double status, ScrStr *const *names,
                  ScrStr *const *values, size_t nheaders, bool add_date);
  void (*write)(void *stream, const char *data, size_t n);
  void (*end)(void *stream, const char *data, size_t n); /* DATA + END_STREAM */
  void (*destroy)(void *stream);                          /* res.destroy: RST */
  /* Send a 1xx informational HEADERS block (res.writeContinue/
   * writeEarlyHints/writeInformation): :status first, then the set
   * headers, no END_STREAM. Throws catchably on an invalid status. */
  bool (*write_info)(void *stream, double status, ScrStr *const *names,
                     ScrStr *const *values, size_t nheaders);
  /* The h2 unit's per-field rule for an informational block's headers:
   * pseudo-header, token and connection-specific validation in the given
   * order. False with the throw pending. */
  bool (*pairs_valid)(ScrArr *pairs);
  /* Body bytes the compat request handed to the program (or discarded):
   * the h2 receive window's credit for them returns to the peer. Borrows
   * the stream. */
  void (*consumed)(void *stream, size_t n);
} ScrHttpH2Ops;

void scr_http_set_h2_ops(const ScrHttpH2Ops *ops);
void scr_http_set_h2_request_hook(void (*hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                               void *fn, bool once));
/* The server-side 'checkContinue'/'checkExpectation' registration for an h2
 * ctx: scr_http2.c owns it (the h2 dispatch, and the HTTP/1 parser behind an
 * allowHTTP1 server). */
void scr_http_set_h2_check_hook(void (*hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                             void *fn, bool once, bool expectation));
void scr_http_set_h2_connect_hook(void (*hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                               void *h1_fn, void *h2_fn, bool once));
void scr_http_set_h2_upgrade_hook(void (*hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                               void *fn, bool once));

/* The compat pair, built by scr_http2.c per server stream. */
ScrHttpReq *scr_http_h2_req_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed, nullable*/); /* +1 */
void *scr_http_req_h2_stream(ScrHttpReq *r); /* +1 or NULL */
void *scr_http_req_h2_stream_or_throw(ScrHttpReq *r, ScrStr *member /*borrowed*/); /* +1 */
void *scr_http_res_h2_stream(ScrHttpRes *r);
void *scr_http_res_h2_stream_or_throw(ScrHttpRes *r, ScrStr *member);
void scr_http_h2_req_line(ScrHttpReq *r, ScrStr *method /*borrowed, nullable*/,
                           ScrStr *url /*borrowed, nullable*/);
void scr_http_h2_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/);
void scr_http_h2_req_data(ScrHttpReq *r, const char *data, size_t n);
void scr_http_h2_req_end(ScrHttpReq *r);
void scr_http_h2_req_aborted(ScrHttpReq *r);
void scr_http_h2_req_close(ScrHttpReq *r);
/* A body iterator over an HTTP/2 compatibility request: a stream reset ends
 * it (Node completes the readable) and a session teardown rejects it with
 * ERR_STREAM_PREMATURE_CLOSE, releasing the request. */
void scr_http_h2_req_body_end(ScrHttpReq *r);
void scr_http_h2_req_body_premature_close(ScrHttpReq *r);
/* The trailer block an h2 request received: fills trailers/rawTrailers
 * (lowercased and raw names, joined values — the parser's shape). */
void scr_http_h2_req_trailers(ScrHttpReq *r, ScrArr *pairs /*borrowed [name, value, ...]*/);
/* The trailer pairs an h2 compat response accumulated (res.addTrailers),
 * +1 for the stream to send when 'wantTrailers' fires. */
ScrArr *scr_http_h2_res_trailer_pairs(ScrHttpRes *r); /* +1 */
/* res.writeInformation(statusCode[, headers]) on an h2 response: the 1xx
 * HEADERS block. Node's validation (100..199, never 101) throws
 * ERR_HTTP2_STATUS_INVALID; a started response answers false without
 * sending. */
bool scr_http_h2_res_write_information(ScrHttpRes *r, double status,
                                        ScrArr *pairs /*borrowed [name, value, ...]*/);
ScrHttpRes *scr_http_h2_res_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed*/); /* +1 */
void scr_http_h2_res_close(ScrHttpRes *r);
bool scr_http_h2_res_finished(ScrHttpRes *r);
void scr_http_req_on_aborted(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
/* req.off(event, cb) / removeListener: the LAST listener standing for the
 * same function leaves that event's list (Node's EventEmitter removal
 * order). `kind` selects the list (SCR_HTTP_REQ_OFF_*); an event without a
 * list changes nothing. */
enum {
  SCR_HTTP_REQ_OFF_DATA = 1,
  SCR_HTTP_REQ_OFF_END = 2,
  SCR_HTTP_REQ_OFF_ERROR = 3,
  SCR_HTTP_REQ_OFF_CLOSE = 4,
  SCR_HTTP_REQ_OFF_ABORTED = 5,
};
void scr_http_req_off(ScrHttpReq *r, ScrClosure *cb /*borrowed*/, double kind);
/* res.off(event, cb) / removeListener, the ServerResponse twin. */
enum {
  SCR_HTTP_RES_OFF_CLOSE = 1,
  SCR_HTTP_RES_OFF_FINISH = 2,
  SCR_HTTP_RES_OFF_PREFINISH = 3,
  SCR_HTTP_RES_OFF_DRAIN = 4,
};
void scr_http_res_off(ScrHttpRes *r, ScrClosure *cb /*borrowed*/, double kind);
ScrStr *scr_http_req_http_version(ScrHttpReq *r); /* +1 — "1.0"/"1.1"/"2.0" */
double scr_http_req_http_version_major(ScrHttpReq *r);
double scr_http_req_http_version_minor(ScrHttpReq *r);
bool scr_http_req_aborted_flag(ScrHttpReq *r);
/* req.signal: the message's AbortSignal (+1) — an AbortController built on
 * the first read that aborts when the message is destroyed or closes
 * unfinished. */
ScrDyn *scr_http_req_signal(ScrHttpReq *r);
bool scr_http_req_complete(ScrHttpReq *r);

/* Registers the httpReq/httpRes handle-dispatch ops (SCR_DYNH_HTTP_REQ /
 * SCR_DYNH_HTTP_RES) — emitted main() calls this exactly when the http
 * unit is linked (the scr_net_dyn_install story). */
void scr_http_dyn_install(void);
bool scr_http_header_name_is_token(const ScrStr *name /*borrowed*/);
void scr_http_validate_header_name(ScrStr *name /*borrowed*/, ScrStr *label /*borrowed*/);
void scr_http_validate_header_value(ScrStr *name /*borrowed*/, const ScrDyn *value /*borrowed*/);
ScrDyn *scr_http_status_codes(void); /* +1, shared mutable Node v24 table */
ScrArr *scr_http_methods(void); /* +1, shared mutable Node v24 array */

ScrNetServer *scr_http_create_server(ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn); /* +1 */
/* The unguarded h2-only stream call: throws Node's exact catchable
 * TypeError (member read on undefined). Borrows; never returns. */
void scr_http2_stream_undef_call(ScrStr *member);
/* Late 'request' listener install (server.on/once("request", ...)) — the
 * http2 allowHTTP1 server's handler route (created handler-less), and
 * http.Server's 'request' event. Listeners resolve at REQUEST time (the
 * emit), Node's dispatch. On a server with no HTTP parser (a plain net
 * server) the closure releases unregistered: 'request' never fires
 * there, like Node. */
void scr_http_server_on_request(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once);
void scr_http1_ctx_on_request(void *ctx, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                              ScrNetOnce *shared_once /*moves, nullable*/);
void scr_http1_ctx_on_check(void *ctx, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                            bool expectation, ScrNetOnce *shared_once /*moves, nullable*/);
void scr_http1_ctx_on_connect(void *ctx, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once,
                              ScrNetOnce *shared_once /*moves, nullable*/);
void scr_http1_ctx_on_upgrade(void *ctx, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
void scr_http1_ctx_settle(void *ctx);
/* server.off(event, cb) / removeListener and server.listeners(event) for
 * the HTTP request-side events: the LAST listener standing for the same
 * function leaves the event's list (Node's removal order), and listeners
 * answers a +1 closure array in registration order. `kind` selects the
 * list (SCR_HTTP_OFF_*); a server with no HTTP/1 parser has none of these
 * lists, so both are no-ops there (an empty array for listeners). */
enum {
  SCR_HTTP_OFF_REQUEST = 1,
  SCR_HTTP_OFF_CHECK_CONTINUE = 2,
  SCR_HTTP_OFF_CHECK_EXPECTATION = 3,
  SCR_HTTP_OFF_UPGRADE = 4,
  SCR_HTTP_OFF_CONNECT = 5,
  SCR_HTTP_OFF_CLIENT_ERROR = 6,
  SCR_HTTP_OFF_DROP_REQUEST = 7,
};
void scr_http_server_off(ScrNetServer *s, ScrClosure *cb /*borrowed*/, double kind);
ScrArr *scr_http_server_listeners(ScrNetServer *s, double kind);
ScrStr *scr_http_req_url(ScrHttpReq *r);      /* +1 */
/* Http2ServerRequest.url: the frame's :path (+1), or NULL for Node's
 * undefined (a CONNECT block carries no :path). */
ScrStr *scr_http_req_url_opt(ScrHttpReq *r);
/* Drop the compat request's seeded "/" when the header block carried no
 * :path (the CONNECT shape), Node's undefined url. */
void scr_http_req_clear_url(ScrHttpReq *r);
ScrStr *scr_http_req_method(ScrHttpReq *r);   /* +1 */
/* IncomingMessage's own data properties: an assignment replaces what the
 * getter answers, for this message only. */
void scr_http_req_set_method(ScrHttpReq *r, ScrStr *method /*borrowed*/);
void scr_http_req_set_url(ScrHttpReq *r, ScrStr *url /*borrowed*/);
void scr_http_req_set_headers(ScrHttpReq *r, ScrDyn *value /*borrowed, NULL = undefined*/);
bool scr_http_req_has_headers_override(ScrHttpReq *r);
/* req.headers[name] = value: the write lands in the headers object Node
 * mutates, so later reads see it. */
bool scr_http_req_set_header_name(ScrHttpReq *r, ScrStr *name /*borrowed*/,
                                  ScrDyn *value /*borrowed*/);
ScrDyn *scr_http_req_headers_override(ScrHttpReq *r); /* +1 (immortal undefined when unassigned) */
ScrDyn *scr_http_req_headers_view(ScrHttpReq *r); /* +1 — cached parsed headers object or the assigned one */
ScrStr *scr_http_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL (undefined arm) */
ScrDyn *scr_http_req_header_value(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL (undefined arm) */
ScrDyn *scr_http_req_header_list_value(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 */
ScrStr *scr_http_req_trailer(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL */
ScrArr *scr_http_req_header_values(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL */
ScrArr *scr_http_req_header_list(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1, empty when absent */
ScrArr *scr_http_req_trailer_values(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL */
void scr_http_req_on_data(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once);
/* req.pipe(dest): the IncomingMessage body streams into the destination;
 * natural end ends it (Node's pipe default). Declared below the client
 * typedef for the ClientRequest leg. */
void scr_http_req_pipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/);
void scr_http_req_pipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/);
/* req.unpipe(dst): that destination stops receiving the body. A different
 * destination (or a request with none) changes nothing, as in Node. */
void scr_http_req_unpipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/);
void scr_http_req_unpipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/);
void scr_http_req_on_end(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_set_header(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/);
/* setHeader/appendHeader with a number, string or array value (borrowed);
 * may throw ERR_HTTP_INVALID_HEADER_VALUE. */
void scr_http_res_set_header_dyn(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrDyn *value /*borrowed*/);
void scr_http_res_append_header_dyn(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrDyn *value /*borrowed*/);
/* setHeaders(headers): a Map (or Headers object) of names to values, every
 * set-cookie value collected into one array, as Node applies it. */
void scr_http_res_set_headers_dyn(ScrHttpRes *r, const ScrDyn *headers /*borrowed*/);
/* OutgoingMessage.pipe: emits ERR_STREAM_CANNOT_PIPE on the message's error
 * list (an unhandled 'error' exits, Node's throw of that error). */
void scr_http_outgoing_cannot_pipe(ScrNetLs *l, void *self, ScrDynHandleTag tag);
void scr_http_res_cannot_pipe(ScrHttpRes *r);
void scr_http_res_write_head(ScrHttpRes *r, double status);
void scr_http_res_write_head_n(ScrHttpRes *r, double status, ScrArr *names /*borrowed*/, ScrArr *values /*borrowed*/);
void scr_http_res_write_continue(ScrHttpRes *r);
void scr_http_res_write_processing(ScrHttpRes *r);
void scr_http_res_write_early_hints(ScrHttpRes *r, ScrArr *pairs /*borrowed: [name, value, ...] */);
/* writeEarlyHints on the HTTP/2 compatibility response: Node validates the
 * link (a missing one throws there) and sends the whole hints object in the
 * 103 block; answers whether the block went out. */
bool scr_http_res_write_early_hints_h2(ScrHttpRes *r, ScrArr *pairs);
/* writeInformation(status[, headers]): the generic informational response,
 * status 100..199 but never 101; answers write()'s backpressure boolean. */
bool scr_http_res_write_information(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed, nullable*/);
bool scr_http_res_write_information_cb(ScrHttpRes *r, double status,
                                       ScrArr *pairs /*borrowed, nullable*/,
                                       ScrClosure *cb /*moves, nullable*/);
/* The callback forms: the callback fires once the message is written. */
void scr_http_res_write_continue_cb(ScrHttpRes *r, ScrClosure *cb /*moves, nullable*/);
void scr_http_res_write_processing_cb(ScrHttpRes *r, ScrClosure *cb /*moves, nullable*/);
void scr_http_res_write_early_hints_cb(ScrHttpRes *r, ScrArr *pairs /*borrowed*/,
                                       ScrClosure *cb /*moves, nullable*/);
/* writeHead with a CHECKED-DYNAMIC headers object (borrowed): OBJ
 * entries setHeader in insertion order (string/number values), then the
 * head goes out; undefined/null = the plain head; may throw. */
void scr_http_res_write_head_dyn(ScrHttpRes *r, double status, const ScrDyn *headers);
bool scr_http_res_write_str(ScrHttpRes *r, ScrStr *data /*borrowed*/);
bool scr_http_res_write_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/);
void scr_http_res_end(ScrHttpRes *r);
/* socket.pipe(res): raw source chunks become response body writes; EOF
 * ends the response (the extended-CONNECT bridge leg). Borrows both. */
void scr_http_sock_pipe_res(ScrNetSocket *src, ScrHttpRes *dst /*borrowed*/);
void scr_http_res_end_str(ScrHttpRes *r, ScrStr *data /*borrowed*/);
void scr_http_res_end_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/);
void scr_http_res_add_trailers(ScrHttpRes *r, ScrArr *pairs /*borrowed: [name, value, ...] */);
/* Checked-dynamic chunk forms (the scr_net_sock_write_dynv story). */
bool scr_http_res_write_dynv(ScrHttpRes *r, const ScrDyn *d /*borrowed*/);
/* write(chunk[, encoding][, callback]) / end([data[, encoding]][, callback])
 * when the call carries the extra arguments: the chunk is a string or a
 * Buffer (an encoding applies to a string only), and the callback runs when
 * the chunk has been flushed. */
bool scr_http_res_write_args(ScrHttpRes *r, const ScrDyn *chunk /*borrowed*/,
                             const ScrDyn *encoding /*borrowed*/, const ScrDyn *callback /*borrowed*/);
void scr_http_res_end_args(ScrHttpRes *r, const ScrDyn *chunk /*borrowed*/,
                           const ScrDyn *encoding /*borrowed*/, const ScrDyn *callback /*borrowed*/);
void scr_http_res_end_dynv(ScrHttpRes *r, const ScrDyn *d /*borrowed*/);
bool scr_http_res_headers_sent(ScrHttpRes *r);
bool scr_http_res_writable_ended(ScrHttpRes *r);
bool scr_http_res_send_date(ScrHttpRes *r);
void scr_http_res_set_send_date(ScrHttpRes *r, bool value);
bool scr_http_res_strict_content_length(ScrHttpRes *r);
void scr_http_res_set_strict_content_length(ScrHttpRes *r, bool value);
ScrHttpReq *scr_http_res_request(ScrHttpRes *r); /* +1 */
ScrNetSocket *scr_http_res_socket(ScrHttpRes *r); /* +1 or NULL after finish */
bool scr_http_res_writable_finished(ScrHttpRes *r);
/* The res member surface: statusCode (200 until assigned; inert once the
 * head went out), statusMessage (the reason phrase — assigned value, or
 * the code's default), the header CRUD trio, and end(cb)'s finish slot
 * (fires deferred once the body went out — the res 'close' precedent). */
double scr_http_res_status_get(ScrHttpRes *r);
void scr_http_res_status_set(ScrHttpRes *r, double status);
ScrStr *scr_http_res_status_msg_get(ScrHttpRes *r); /* +1 */
void scr_http_res_status_msg_set(ScrHttpRes *r, ScrStr *msg /*borrowed*/);
ScrStr *scr_http_res_get_header(ScrHttpRes *r, ScrStr *name /*borrowed*/); /* +1 or NULL */
ScrDyn *scr_http_res_get_header_dyn(ScrHttpRes *r, ScrStr *name /*borrowed*/); /* +1, undefined when absent */
ScrArr *scr_http_res_get_header_names(ScrHttpRes *r); /* +1 */
ScrArr *scr_http_res_get_raw_header_names(ScrHttpRes *r); /* +1 */
ScrDyn *scr_http_res_get_headers(ScrHttpRes *r); /* +1 */
bool scr_http_res_has_header_named(ScrHttpRes *r, ScrStr *name /*borrowed*/);
void scr_http_res_remove_header(ScrHttpRes *r, ScrStr *name /*borrowed*/);
void scr_http_res_on_finish(ScrHttpRes *r, ScrClosure *cb /*moves*/);
/* 'prefinish': inside end(), once the last bytes are handed to the socket. */
void scr_http_res_on_prefinish(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once);
/* 'drain': Node's OutgoingMessage event, fired once a write() that answered
 * false has its bytes out. */
void scr_http_res_on_drain(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_on_end_callback(ScrHttpRes *r, ScrClosure *cb /*moves*/);
/* response.writeInformation(statusCode[, headers][, callback]) — an
 * arbitrary 1xx response (100..199, 101 refused). */
void scr_http_res_write_information_dyn(ScrHttpRes *r, const ScrDyn *status /*borrowed*/,
                                        const ScrDyn *headers /*borrowed*/,
                                        ScrClosure *cb /*moves, nullable*/);
/* createServer({ joinDuplicateHeaders: true }): repeated request-header
 * names read back joined ", " (Node's option; the default keeps first). */
void scr_http_server_join_duplicate_headers(ScrNetServer *s);
/* createServer({ requireHostHeader: false }): allow HTTP/1.1 without Host. */
void scr_http_server_allow_missing_host_header(ScrNetServer *s);
/* createServer({ requestTimeout?, headersTimeout? }): the headersTimeout
 * default (min(60000, requestTimeout)) and Node's headersTimeout <=
 * requestTimeout check. MAY THROW. */
void scr_http_server_headers_timeout_default(ScrNetServer *s, const ScrDyn *headers_value /*borrowed*/);
/* createServer({ connectionsCheckingInterval }): Node's validateInteger
 * ladder over the connection checker's period. MAY THROW. */
void scr_http_server_connections_checking_interval(ScrNetServer *s, const ScrDyn *value /*borrowed*/);
/* createServer({ rejectNonStandardBodyWrites: true }). */
void scr_http_server_reject_non_standard_body_writes(ScrNetServer *s, const ScrDyn *value /*borrowed*/);
void scr_http_handler_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
void scr_http_handler_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
void scr_http_handler_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
/* server.on("connect", ...) — fired instead of 'request' for CONNECT.
 * HTTP/1 uses (req, socket, head); HTTP/2 compatibility uses (req, res). */
void scr_http_server_on_connect(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                 ScrHttpUpgradeFn h1_fn, ScrHttpConnectH2Fn h2_fn,
                                 bool once);
void scr_http_server_on_upgrade(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
/* server.on("dropRequest", (req, socket) => ...) — a request past
 * maxRequestsPerSocket (HTTP/1.1 only). */
void scr_http_server_on_drop_request(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn,
                                     bool once);
typedef void (*ScrHttpClientErrorFn)(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_http_server_on_client_error(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                     ScrHttpClientErrorFn fn, bool once);
void scr_http_client_error_thunk0(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_http_client_error_thunk1(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_http_client_error_thunk2(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
/* server.on('checkContinue' | 'checkExpectation', listener). */
void scr_http_server_on_check(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once,
                              bool expectation);
/* The maxHeaderSize option of createServer / http.request; throws Node's
 * ERR_OUT_OF_RANGE for a negative or non-integer value. */
void scr_http_server_max_header_size(ScrNetServer *s, double value);
/* createServer's option checks, run as Node's constructor reads each option
 * (before the next one is read); each leaves Node's error pending. */
bool scr_http_server_max_header_size_check(double value);
void scr_http_server_timeout_option_check(double field, const ScrDyn *value /*borrowed*/);
void scr_http_server_headers_timeout_check(const ScrDyn *request_timeout /*borrowed, nullable*/,
                                           const ScrDyn *headers_timeout /*borrowed, nullable*/);
void scr_http_server_boolean_option_check(const char *name, const ScrDyn *value /*borrowed*/);
void scr_http_server_connections_checking_interval_check(const ScrDyn *value /*borrowed*/);
ScrArr *scr_http_req_raw_headers(ScrHttpReq *r); /* +1 — [name, value, ...], arrival order/case */
ScrArr *scr_http_req_header_pairs(ScrHttpReq *r); /* +1 — lowercased names, the headers snapshot */
ScrArr *scr_http_req_header_lines(ScrHttpReq *r); /* +1 — every line, lowercased names */
ScrArr *scr_http_req_raw_trailers(ScrHttpReq *r); /* +1 — wire order/case after end */
ScrArr *scr_http_req_trailer_pairs(ScrHttpReq *r); /* +1 — lowercased, joined snapshot after end */
ScrStr *scr_http_req_status_message(ScrHttpReq *r); /* +1 or NULL (undefined arm: server request) */
void scr_http_upgrade_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk3(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);

/* The member follow-ups (statusCode / socket / resume / destroy / the
 * error+close listener slots on requests; destroy / close / the
 * flat-pairs writeHead on responses). */
double scr_http_req_status(ScrHttpReq *r); /* < 0 = the undefined arm (server request) */
ScrNetSocket *scr_http_req_socket(ScrHttpReq *r); /* +1 */
void scr_http_req_resume(ScrHttpReq *r);
/* pause()/resume() hold and drain 'data'/'end' delivery (the parser keeps
 * consuming; the drain rides the emit queue); setTimeout delegates to the
 * socket's idle timer; the flags back req.destroyed/req.readable. */
void scr_http_req_pause(ScrHttpReq *r);
void scr_http_req_set_timeout(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/);
void scr_http_req_set_timeout_plain(ScrHttpReq *r, double ms);
bool scr_http_req_destroyed_flag(ScrHttpReq *r);
bool scr_http_req_readable(ScrHttpReq *r);
/* for-await over the body: an on-demand Readable fed by the request's body
 * events, ended when the body completes (+1). */
struct ScrStream;
struct ScrStream *scr_http_req_body_stream(ScrHttpReq *r);
/* flushHeaders/cork/uncork/writableCorked, the res.req backref, the
 * socket-delegated setTimeout, and write(chunk, cb)'s deferred callback. */
void scr_http_res_flush_headers(ScrHttpRes *r);
void scr_http_res_cork(ScrHttpRes *r);
void scr_http_res_uncork(ScrHttpRes *r);
double scr_http_res_writable_corked(ScrHttpRes *r);
/* Node's OutgoingMessage.writableLength (corked bytes + chunk framing + a
 * held head + the socket's unsent bytes) and writableNeedDrain. */
double scr_http_res_writable_length(ScrHttpRes *r);
bool scr_http_res_writable_need_drain(ScrHttpRes *r);
double scr_http_res_writable_high_water_mark(ScrHttpRes *r);
bool scr_http_res_writable_object_mode(ScrHttpRes *r);
bool scr_http_res_destroyed_flag(ScrHttpRes *r);
void scr_http_res_set_req(ScrHttpRes *r, ScrHttpReq *req /*borrowed, nullable*/);
void scr_http_res_set_timeout(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/);
void scr_http_res_set_timeout_plain(ScrHttpRes *r, double ms);
void scr_http_res_on_write_flush(ScrHttpRes *r, ScrClosure *cb /*moves*/);
/* req.setEncoding(enc) — the socket twin's contract; may throw. */
void scr_http_req_set_encoding(ScrHttpReq *r, ScrStr *enc /*borrowed*/);
void scr_http_req_destroy(ScrHttpReq *r);
/* req.destroy(err): the teardown runs now; the given error reaches the
 * message's 'error' listeners on a later sweep, before 'close'. */
void scr_http_req_destroy_error(ScrHttpReq *r, ScrError *err /*borrowed*/);
void scr_http_req_on_error(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http_req_on_close(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_destroy(ScrHttpRes *r);
/* res.destroy(err): the same teardown; Node reports the error nowhere on the
 * response, so its 'error' listeners do not fire. */
void scr_http_res_destroy_error(ScrHttpRes *r, ScrError *err /*borrowed*/);
void scr_http_res_on_close(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_write_head_pairs(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed*/);
/* writeHead(status, object): parallel names and dyn values (string, number
 * or string array), with Node's fast and progressive paths. */
void scr_http_res_write_head_object(ScrHttpRes *r, double status, ScrArr *names /*borrowed*/,
                                    ScrArr *values /*borrowed*/);

/* node:http, the CLIENT slice (http.request/http.get over the net client
 * machinery — one dialed connection per request, no agent pooling; the
 * wire head is Node's exactly). The response arrives as a ScrHttpReq. */
typedef struct ScrHttpClientReq ScrHttpClientReq;
typedef void (*ScrHttpRespFn)(ScrClosure *cb, ScrHttpReq *res); /* res +1 */
void scr_http_client_set_headers_dyn(ScrHttpClientReq *c, const ScrDyn *headers /*borrowed*/);
ScrHttpClientReq *scr_http_client_retain(ScrHttpClientReq *c);
void scr_http_client_release(ScrHttpClientReq *c);
void *scr_http_client_retain_v(void *p);
void scr_http_client_release_v(void *p);
ScrHttpClientReq *scr_http_request(ScrStr *host /*borrowed*/, double port,
                                    ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                    double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                    bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                    ScrHttpRespFn fn); /* +1 */
/* The createConnection form: conn_cb (a `() => net.Socket` closure) runs
 * once, synchronously, and supplies the exchange's socket. */
ScrHttpClientReq *scr_http_request_conn(ScrClosure *conn_cb /*moves*/, ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/, double timeout_ms, ScrArr *header_pairs /*borrowed*/, bool auto_end, ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */
bool scr_http_client_write_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/);
bool scr_http_client_write_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/);
void scr_http_client_end(ScrHttpClientReq *c);
void scr_http_client_end_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/);
void scr_http_client_end_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/);
void scr_http_client_flush_headers(ScrHttpClientReq *c);
void scr_http_client_set_header(ScrHttpClientReq *c, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/);
/* setHeader / appendHeader for a string, number, null or array value. */
void scr_http_client_set_header_dyn(ScrHttpClientReq *c, ScrStr *name /*borrowed*/,
                                    ScrDyn *raw /*borrowed*/);
void scr_http_client_set_header_array(ScrHttpClientReq *c, ScrStr *name /*borrowed*/,
                                      ScrArr *values /*borrowed*/);
void scr_http_client_append_header_dyn(ScrHttpClientReq *c, ScrStr *name /*borrowed*/,
                                       ScrDyn *raw /*borrowed*/);
ScrStr *scr_http_header_array_element(ScrArr *values /*borrowed*/, double index); /* +1 */
ScrStr *scr_http_client_get_header(ScrHttpClientReq *c, ScrStr *name /*borrowed*/); /* +1 or NULL */
ScrDyn *scr_http_client_get_header_dyn(ScrHttpClientReq *c, ScrStr *name /*borrowed*/); /* +1 */
bool scr_http_client_has_header_named(ScrHttpClientReq *c, ScrStr *name /*borrowed*/);
void scr_http_client_remove_header(ScrHttpClientReq *c, ScrStr *name /*borrowed*/);
ScrArr *scr_http_client_get_header_names(ScrHttpClientReq *c); /* +1 */
ScrArr *scr_http_client_get_raw_header_names(ScrHttpClientReq *c); /* +1 */
ScrDyn *scr_http_client_get_headers(ScrHttpClientReq *c); /* +1 */
ScrStr *scr_http_client_method(ScrHttpClientReq *c); /* +1 */
ScrStr *scr_http_client_path(ScrHttpClientReq *c); /* +1 */
ScrStr *scr_http_client_host(ScrHttpClientReq *c); /* +1 */
ScrStr *scr_http_client_protocol(ScrHttpClientReq *c); /* +1 */
bool scr_http_client_headers_sent(ScrHttpClientReq *c);
bool scr_http_client_writable_ended(ScrHttpClientReq *c);
bool scr_http_client_writable_finished(ScrHttpClientReq *c);
ScrNetSocket *scr_http_client_socket(ScrHttpClientReq *c); /* +1 */
bool scr_http_client_reused_socket(ScrHttpClientReq *c);
/* The typed createConnection rewrite's secure-agent check (throws). */
void scr_http_agent_create_connection_check(const ScrDyn *agent /*borrowed*/);
void scr_http_client_set_nodelay(ScrHttpClientReq *c, bool enable);
void scr_http_client_set_socket_keepalive(ScrHttpClientReq *c, bool enable, double delay_ms);
void scr_http_client_set_timeout_cb(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves*/);
void scr_http_client_add_trailers(ScrHttpClientReq *c, ScrArr *pairs /*borrowed*/);
void scr_http_client_cork(ScrHttpClientReq *c);
void scr_http_client_uncork(ScrHttpClientReq *c);
double scr_http_client_writable_corked(ScrHttpClientReq *c);
double scr_http_client_writable_length(ScrHttpClientReq *c);
bool scr_http_client_writable_need_drain(ScrHttpClientReq *c);
void scr_http_client_on_drain(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_cannot_pipe(ScrHttpClientReq *c);
/* Checked-dynamic chunk forms (the scr_net_sock_write_dynv story). */
bool scr_http_client_write_dynv(ScrHttpClientReq *c, const ScrDyn *d /*borrowed*/);
bool scr_http_client_write_args(ScrHttpClientReq *c, const ScrDyn *chunk /*borrowed*/,
                                const ScrDyn *encoding /*borrowed*/, const ScrDyn *callback /*borrowed*/);
void scr_http_client_end_args(ScrHttpClientReq *c, const ScrDyn *chunk /*borrowed*/,
                              const ScrDyn *encoding /*borrowed*/, const ScrDyn *callback /*borrowed*/);
void scr_http_client_end_dynv(ScrHttpClientReq *c, const ScrDyn *d /*borrowed*/);
void scr_http_client_set_timeout(ScrHttpClientReq *c, double ms);
void scr_http_client_destroy(ScrHttpClientReq *c);
/* req.destroy(err): err (borrowed) becomes the request's 'error'. */
void scr_http_client_destroy_error(ScrHttpClientReq *c, ScrError *err);
void scr_http_client_max_header_size(ScrHttpClientReq *c, double value); /* see the server form */
/* request.maxHeadersCount: Node's writable property, null until assigned. */
ScrDyn *scr_http_client_max_headers_count_get(ScrHttpClientReq *c); /* +1 */
void scr_http_client_max_headers_count_set(ScrHttpClientReq *c, const ScrDyn *value /*borrowed*/);
/* http.request's `signal` option (borrowed), checked before the request
 * is built. May throw ERR_INVALID_ARG_TYPE. */
void scr_http_client_signal_check(const ScrDyn *signal);
/* http.request's `protocol` option (borrowed) checked against the
 * agent's scheme (the calling module's when there is no Agent value):
 * throws ERR_INVALID_PROTOCOL on a mismatch, before any dial. The agent
 * form reads the Agent VALUE option's own scheme. */
void scr_http_client_protocol_check(const ScrDyn *protocol, bool secure);
void scr_http_client_protocol_check_agent(const ScrDyn *protocol, bool secure,
                                          const ScrDyn *agent);
/* http.request's `signal` option (borrowed); `add` is
 * events.addAbortListener. May throw ERR_INVALID_ARG_TYPE. */
void scr_http_client_add_abort_signal(ScrHttpClientReq *c, ScrDyn *signal,
                                      ScrDyn *(*add)(ScrDyn *signal, ScrDyn *listener));
void scr_http_client_abort(ScrHttpClientReq *c);
bool scr_http_client_aborted(ScrHttpClientReq *c);
bool scr_http_client_destroyed(ScrHttpClientReq *c);
void scr_http_client_on_response(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn, bool once);
void scr_http_client_on_socket(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
void scr_http_client_on_finish(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_abort(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_continue(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
/* 'information': every 1xx response but 101. `fn` is scr_http_resp_thunk0
 * for a zero-parameter listener or scr_http_information_thunk_dyn, which
 * hands the listener Node's event object. */
void scr_http_client_on_information(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn, bool once);
void scr_http_information_thunk_dyn(ScrClosure *cb, ScrHttpReq *res /* +1 */);
/* fetch(): frame the request body whatever the method, as undici does. */
void scr_http_client_frame_any_method(ScrHttpClientReq *c);
/* 'connect': the response to a CONNECT request, with the socket and the
 * bytes read past the head (the scr_http_upgrade_thunk* adapters). */
void scr_http_client_on_connect(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
/* http.setMaxIdleHTTPParsers(max): validates like Node; there is no parser
 * pool to size. */
void scr_http_set_max_idle_parsers(const ScrDyn *max /*borrowed*/);
/* http.setGlobalProxyFromEnv(proxyEnv?): configures the module's environment
 * proxy (Node 24). An undefined argument reads the process environment. */
void scr_http_set_global_proxy_from_env(const ScrDyn *env /*borrowed*/);
void scr_http_client_on_error(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http_client_on_timeout(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_close(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_upgrade(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
void scr_http_req_pipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/);
/* req.unpipe(dst) for the client-request destination. */
void scr_http_req_unpipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/);
void scr_http_resp_thunk0(ScrClosure *cb, ScrHttpReq *res);
void scr_http_resp_thunk_res(ScrClosure *cb, ScrHttpReq *res);
/* The transport-parameterized client constructor (scr_tls.c's https
 * entry): `wrap` (nullable) installs a transport on the freshly dialed
 * socket before any bytes go out (they buffer until the handshake
 * establishes), and `default_port` is the port the Host header omits
 * (80 for http, 443 for https — Node's rule). scr_http_request is this
 * with no wrap and port 80. */
ScrHttpClientReq *scr_http_request_ex(ScrStr *host /*borrowed*/, double port,
                                       ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                       double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                       bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                       ScrHttpRespFn fn, int default_port,
                                       void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                       bool transport_internal);
/* The same, for a caller that already chose its transport (fetch's proxy):
 * the module's proxy policy does not apply to it. */
ScrHttpClientReq *scr_http_request_ex_direct(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn, int default_port,
                                              void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx); /* +1 */
/* Whether the module's proxy policy routes a request for this host through a
 * proxy (the request's own resolution would then be the proxy's, not the
 * origin's). A malformed proxy value leaves the exception pending. */
bool scr_http_proxy_applies(ScrStr *host /*borrowed*/, double port, bool tls);
/* The same request over a transport the caller already established (the
 * WebSocket dial's resolved connection): `sock` moves. The caller chose the
 * transport before any asynchronous step, so the module's proxy policy is
 * not re-evaluated for it — a policy change while the caller waited must not
 * route the request through a proxy or leak a proxy's credentials. */
ScrHttpClientReq *scr_http_request_ex_socket(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn, int default_port,
                                              void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                              ScrNetSocket *sock /*moves, nullable*/); /* +1 */
/* The URL-string client form (http.get('http://host:port/path')): parses
 * through the WHATWG unit; throws catchably on an unparsable input
 * ("Invalid URL") or a non-http scheme (ERR_INVALID_PROTOCOL) and
 * returns NULL with the exception pending. cb MOVES (nullable). */
ScrHttpClientReq *scr_http_request_url(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                        bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn); /* +1 */
/* Its parse half, shared with scr_tls.c's https spelling: the scheme is
 * checked against `secure` (the calling module), so a mismatch is Node's
 * ERR_INVALID_PROTOCOL rather than an implicit scheme switch, and a URL
 * carrying credentials fences (`api` names the caller in the message).
 * false = the exception is pending and no out-parameter was written. */
bool scr_http_url_parts(ScrStr *url /*borrowed*/, bool secure, const char *api,
                         ScrStr **host_out /*+1*/, double *port_out, ScrStr **path_out /*+1*/);
/* ── the http Agent (new http.Agent(opts) — option surface, getName, and
 * the maxSockets queue over one-dial-per-request connections; keep-alive
 * POOLING is not modeled: keepAlive: true fences at construction).
 * agent_new answers the SCR_DYNH_HTTP_AGENT handle (+1 dyn) or throws.
 * max_sockets/max_free arrive < 0 for "unset" (Infinity / 256);
 * timeout_ms < 0 = no idle timer. request_agent_ex threads the agent dyn
 * (undefined/null = the default path; false = one-shot with Connection:
 * close; an Agent handle = queue accounting); port < 0 means "no port
 * option" — the agent's (settable) defaultPort, then the scheme's. */
ScrDyn *scr_http_agent_new(bool secure, bool keep_alive, double ka_msecs,
                            double max_sockets, double max_free, bool has_max_total,
                            double max_total,
                            double timeout_ms, double port /* < 0 = unset: the option-merge default */,
                            const ScrDyn *scheduling /* borrowed; NULL = 'lifo' */); /* +1 */
ScrHttpClientReq *scr_http_request_agent_ex(ScrStr *host /*borrowed*/, double port,
                                             ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn, int default_port,
                                             void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                             ScrStr *pool_key /*borrowed, nullable: https TLS options*/); /* +1 */
/* http.globalAgent / https.globalAgent: borrowed, and as a +1 value. */
const ScrDyn *scr_http_global_agent(bool secure);
/* The same, only when the program already created it (no allocation). */
const ScrDyn *scr_http_global_agent_existing(bool secure);
/* fetch()'s client request for a direct connection: through fetch's own
 * keep-alive agent, which reuses an idle connection with the same host,
 * port and pool_key (+1). */
ScrHttpClientReq *scr_http_fetch_request(bool secure, ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          ScrArr *header_pairs /*borrowed*/, int default_port,
                                          void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                          ScrStr *pool_key /*borrowed*/);
ScrDyn *scr_http_global_agent_value(bool secure);
ScrHttpClientReq *scr_http_request_agent(ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                          bool auto_end, const ScrDyn *agent /*borrowed*/,
                                          ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */
/* http.request/get with a runtime options record (a RequestOptions
 * variable, or a literal spreading one or setting socketPath). The walk
 * reads the record in the ClientRequest constructor's order; https adds
 * its TLS options (scr_tls.c) and sends through the same path. */
typedef struct ScrHttpReqOpts {
  ScrStr *host;          /* +1: hostname || host || "localhost" */
  double port;           /* < 0: no port option */
  int default_port;      /* defaultPort, the agent's, or the scheme's */
  ScrStr *path;          /* +1 */
  ScrStr *method;        /* +1, upper-cased */
  double timeout;        /* 0 = none */
  ScrArr *headers;       /* +1 name/value pairs */
  ScrDyn *agent;         /* +1, NULL = the global agent */
  ScrDyn *signal;        /* +1, NULL = none */
  ScrStr *socket_path;   /* +1, NULL = dial host:port */
  double max_header_size;
  bool has_max_header_size;
  ScrDyn *view;          /* +1 materialized typed record, if any */
} ScrHttpReqOpts;
bool scr_http_req_opts_read(const ScrDyn *opts /*borrowed*/, bool secure, const char *api,
                            ScrHttpReqOpts *o); /* false = exception pending */
void scr_http_req_opts_free(ScrHttpReqOpts *o);
void scr_http_req_opts_fence(const char *api, const char *key, const char *hint); /* throws */
ScrHttpClientReq *scr_http_req_opts_send(ScrHttpReqOpts *o, bool auto_end,
                                         ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                         ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener),
                                         void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                         ScrStr *pool_key /*borrowed, nullable*/); /* +1 */
ScrHttpClientReq *scr_http_request_dyn(const ScrDyn *opts /*borrowed*/, bool auto_end,
                                       ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                       ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)); /* +1 */
ScrHttpClientReq *scr_https_request_dyn(const ScrDyn *opts /*borrowed*/, bool auto_end,
                                        ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                        ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)); /* +1 */
ScrHttpClientReq *scr_http_request_dyn_secure(const ScrDyn *opts /*borrowed*/, bool auto_end,
                                              bool secure, ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn,
                                              ScrDyn *(*add_abort)(ScrDyn *signal,
                                                                  ScrDyn *listener)); /* +1 */
/* The URL+options form (request(url, options[, cb])): the URL's fields as
 * Node's urlToHttpOptions reads them, the options' own members replacing
 * them (the spread's order), then the runtime options walk above. Both
 * schemes share the merge; scr_tls.c's https spelling is the merged
 * record through scr_https_request_dyn. cb MOVES (nullable); +1, or NULL
 * with the exception pending. */
ScrDyn *scr_http_url_req_options(ScrStr *url /*borrowed*/, const ScrDyn *opts /*borrowed*/,
                                 const char *api); /* +1 */
ScrHttpClientReq *scr_http_request_url_dyn(ScrStr *url /*borrowed*/,
                                           const ScrDyn *opts /*borrowed*/, bool auto_end,
                                           ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                           ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)); /* +1 */
ScrHttpClientReq *scr_https_request_url_dyn(ScrStr *url /*borrowed*/,
                                            const ScrDyn *opts /*borrowed*/, bool auto_end,
                                            ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                            ScrDyn *(*add_abort)(ScrDyn *signal, ScrDyn *listener)); /* +1 */
#ifdef SCR_RC_AUDIT
long scr_http_live_count(void);
#endif

#endif /* SCR_HTTP_H */
