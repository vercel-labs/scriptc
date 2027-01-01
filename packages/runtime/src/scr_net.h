/* scriptc runtime — node:net (scr_net.c) and the socket transport hooks.
 * Included by scr_runtime.h, which says where new declarations go. */
#ifndef SCR_NET_H
#define SCR_NET_H

#include <ctype.h>

#include "scr_bytes.h"

/* ── node:net (scr_net.c — compiled and linked ONLY when the program
 * uses the net surface, like scr_events.c; see native-toolchain.ts) ─────────────────
 * TCP servers and sockets over the unit's own readiness poller
 * (scr_platform.h: kqueue on macOS/BSD, epoll on Linux): refcounted handles
 * whose listeners MOVE in and drop at settlement (the ScrChild ownership
 * story), consumer-driven reads (the stdin discipline), deferred
 * 'listening'/'error'/'close' emits delivered by the loop's dispatch
 * hook. The emitted main calls scr_net_install() before %main; net-free
 * builds keep their exact link line. Full design note atop scr_net.c. */
typedef struct ScrNetServer ScrNetServer;
typedef struct ScrNetSocket ScrNetSocket;
typedef void (*ScrNetConnFn)(ScrClosure *cb, ScrNetSocket *sock); /* sock +1 */
typedef void (*ScrNetDataFn)(ScrClosure *cb, ScrBytes *chunk);    /* borrowed */

/* The listener-list family (snapshot firing, once-before-run): owned by
 * scr_net.c, reused by scr_http.c for the request-body event lists. */
typedef struct ScrNetOnce ScrNetOnce;

typedef struct {
  ScrClosure *cb; /* owned */
  void *fn;       /* adapter with the event's firing ABI */
  bool once;
  ScrNetOnce *shared_once; /* owned, nullable: one once registration mirrored across lists */
} ScrNetL;

typedef struct {
  ScrNetL *ls;
  size_t n, cap;
} ScrNetLs;

void scr_net_ls_add(ScrNetLs *l, ScrClosure *cb, void *fn, bool once);
/* The AsyncLocalStorage context a socket's events run in from now on
 * (borrowed; scr_net.c keeps the creation context otherwise). */
struct ScrAlsCtx;
void scr_net_sock_set_context(ScrNetSocket *s, struct ScrAlsCtx *ctx);
ScrNetOnce *scr_net_once_new(void); /* +1 */
ScrNetOnce *scr_net_once_retain(ScrNetOnce *once); /* +1 */
void scr_net_once_release(ScrNetOnce *once);
void scr_net_ls_add_shared_once(ScrNetLs *l, ScrClosure *cb, void *fn,
                                ScrNetOnce *once /*moves*/);
bool scr_net_ls_has_live(const ScrNetLs *l);
/* Drop the entries whose shared once token already fired, releasing their
 * callbacks and token references. */
void scr_net_ls_prune(ScrNetLs *l);
void scr_net_ls_drop(ScrNetLs *l);
size_t scr_net_ls_snapshot(ScrNetLs *l, ScrNetL **out);
void scr_net_fire0(ScrNetLs *l);
/* The receiver-binding twins: the emitting handle rides the pass as the
 * ambient receiver (scr_dyn_this_push — `this` in listener bodies).
 * `self` BORROWED; NULL binds undefined (= the plain spellings above). */
void scr_net_fire0_this(ScrNetLs *l, void *self, ScrDynHandleTag tag);
void scr_net_fire_err_this(ScrNetLs *l, ScrStr *msg, void *self, ScrDynHandleTag tag);

/* Protocol-layer (scr_http.c) hooks: a C-level connection consumer on
 * servers, and a C-level reader on sockets (counts as a consumer for
 * read-arming; the context BORROWS its socket and is freed with it). */
typedef void (*ScrNetNativeConnFn)(void *ctx, ScrNetSocket *sock);
typedef void (*ScrNetNativeDataFn)(void *ctx, const char *buf, size_t n);
typedef void (*ScrNetNativeEventFn)(void *ctx);
typedef bool (*ScrNetNativeTimeoutHandledFn)(void *ctx);
typedef bool (*ScrNetNativeErrFn)(void *ctx, ScrStr *msg); /* true = consumed */
void scr_net_server_set_native_conn(ScrNetServer *s, ScrNetNativeConnFn fn, void *ctx, void (*ctx_free)(void *));
/* The HTTP-parser ctx ALIAS: scr_http.c stamps its server ctx here so
 * late 'request' listener installs (scr_http_server_on_request) can
 * reach it even after a TLS wrap replaced the native-conn hook (the
 * https/http2 servers: scr_tls.c owns the native ctx, the http ctx sits
 * inside it). BORROWED — owned via the native-conn chain, valid while
 * the server lives; NULL on servers with no HTTP parser. */
void scr_net_server_set_http_ctx(ScrNetServer *s, void *ctx);
void *scr_net_server_get_http_ctx(ScrNetServer *s);
/* The protocol layer's settle hook: called once when the server settles
 * ('close' emitted, lists dropped) with the http_ctx alias — scr_http.c
 * drops its own request/upgrade/connect lists there (the settle-releases-
 * listeners story across the layer seam). */
void scr_net_server_set_proto_settle(ScrNetServer *s, void (*fn)(void *));
/* The protocol close hook (http_ctx): runs when the server stops
 * listening, before its idle connections are torn down. */
void scr_net_server_set_proto_close(ScrNetServer *s, void (*fn)(void *));
/* the native context's settle hook: releases the listeners it owns that can
 * no longer fire once the server settles */
void scr_net_server_set_native_settle(ScrNetServer *s, void (*fn)(void *));
bool scr_net_server_settled(ScrNetServer *s); /* 'close' already emitted */
/* The dyn-dispatch hook for HTTP server events: scr_http.c registers it
 * at scr_http_dyn_install, and the netServer handle ops route
 * on('request', ...) (and future http events) through it — link gating
 * keeps scr_net.c from naming http entry points. Returns false for an
 * event the http layer does not model (the caller throws the "not
 * supported yet" Error). */
void scr_net_set_dynh_http_on(bool (*fn)(ScrNetServer *, const char *, const ScrDyn *, bool));
void scr_net_sock_set_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data, ScrNetNativeEventFn eof, ScrNetNativeEventFn closed, void *ctx, void (*ctx_free)(void *));
/* A protocol takeover (http2.performServerHandshake): the socket may still
 * own the context of a reader that stepped aside (an HTTP/1 upgrade or
 * CONNECT handover keeps it until socket death) — install the new reader and
 * release that context, so the taking-over protocol does not leak it. */
void scr_net_sock_adopt_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data,
                                      ScrNetNativeEventFn eof, ScrNetNativeEventFn closed,
                                      void *ctx, void (*ctx_free)(void *));
void scr_net_sock_set_native_idle_checker(ScrNetSocket *s, bool (*fn)(void *));
/* The upgrade handover: clear the reader's fn pointers, keep the ctx. */
void scr_net_sock_clear_native_reader(ScrNetSocket *s);
/* Install reader callbacks while the registered protocol context (and its
 * free hook) stays with the socket, freed at its death: the upgrade
 * handover, where a parser hands the socket to a frame reader without
 * orphaning its own context. The callbacks receive `reader_ctx`. */
void scr_net_sock_set_native_reader_keep_ctx(ScrNetSocket *s, ScrNetNativeDataFn data,
                                              ScrNetNativeEventFn eof,
                                              ScrNetNativeEventFn closed, void *reader_ctx);
/* The accepting server (BORROWED; NULL on client sockets) — the protocol
 * layer's receiver for server-level fires ('request': this === server). */
ScrNetServer *scr_net_sock_server(ScrNetSocket *s);
/* Binds a socket to the server it was handed to (the emit('connection')
 * hand-over), so a handshake that server rejects reports 'tlsClientError' on
 * it. Separate from the accepting server's accounting. */
void scr_net_sock_set_owner_server(ScrNetSocket *s, ScrNetServer *srv);
ScrNetServer *scr_net_sock_owner_server(ScrNetSocket *s);
/* socket.setEncoding(enc): utf8 flips 'data' delivery to strings (the
 * chunk-encoding window); real-but-unsupported encodings throw the "not
 * supported yet" Error;
 * unknown names throw Node's ERR_UNKNOWN_ENCODING. May throw. */
void scr_net_sock_set_encoding(ScrNetSocket *s, ScrStr *enc /*borrowed*/);
/* The untyped form: a missing or undefined encoding means utf8, a non-string
 * is Node's argument TypeError. May throw. */
void scr_net_sock_set_encoding_dyn(ScrNetSocket *s, const ScrDyn *enc /*borrowed*/);
bool scr_net_sock_destroyed(ScrNetSocket *s); /* socket.destroyed */
/* The socket carries an HTTP/2 session already (a handshake, an accepted h2
 * connection, or a client session): a second handshake over it is Node's
 * ERR_HTTP2_SOCKET_BOUND. */
void scr_net_sock_set_h2_bound(ScrNetSocket *s);
bool scr_net_sock_h2_bound(ScrNetSocket *s);
bool scr_net_sock_writable(ScrNetSocket *s);  /* socket.writable */
bool scr_net_sock_established(ScrNetSocket *s); /* connected, including TLS handshake */
void scr_net_sock_set_native_events(ScrNetSocket *s, ScrNetNativeEventFn timeout, ScrNetNativeErrFn err);
void scr_net_sock_set_native_http_timeout(ScrNetSocket *s, ScrNetNativeTimeoutHandledFn fn);
void scr_net_sock_set_native_write_progress(ScrNetSocket *s, ScrNetNativeEventFn fn);
void scr_net_sock_write_native(ScrNetSocket *s, const char *buf, size_t n);
/* Several protocol-layer slices in order as one write: a single vectored
 * syscall when the bytes can go out immediately, else the same buffering
 * as consecutive scr_net_sock_write_native calls. */
typedef struct {
  const char *data;
  size_t len;
} ScrNetSlice;
void scr_net_sock_writev_native(ScrNetSocket *s, const ScrNetSlice *slices, size_t n);
/* The protocol layer's deferred-emit hook: `pending` joins the loop's
 * liveness test, `sweep` runs at every net sweep top. */
void scr_net_set_proto_sweep(bool (*pending)(void), void (*sweep)(void));
void scr_net_fire_err(ScrNetLs *l, ScrStr *msg); /* unhandled => exit(1) */
/* Node's system error (errno, code, syscall and the address, port or
 * hostname) for a failure message of this unit's shape; NULL for any other
 * message, +1 otherwise. */
ScrError *scr_net_system_error(ScrStr *msg);

ScrNetServer *scr_net_server_retain(ScrNetServer *s);
void scr_net_server_release(ScrNetServer *s);
void *scr_net_server_retain_v(void *p);
void scr_net_server_release_v(void *p);
ScrNetSocket *scr_net_sock_retain(ScrNetSocket *s);
void scr_net_sock_release(ScrNetSocket *s);
void *scr_net_sock_retain_v(void *p);
void scr_net_sock_release_v(void *p);

ScrNetServer *scr_net_create_server(ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn); /* +1 */
ScrNetServer *scr_net_create_server_opts(const ScrDyn *options /*borrowed*/, ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn); /* +1 */
void scr_net_listen(ScrNetServer *s, double port, ScrClosure *cb /*moves, nullable*/);
/* listen({ port, host, ipv6Only, reusePort }): host is an IP literal ("" =
 * the dual-stack any default); ipv6Only sets IPV6_V6ONLY before the bind.
 * The old entry point ignores reusePort and is retained for old IR. */
void scr_net_listen_opts(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                          bool ipv6_only, ScrClosure *cb /*moves, nullable*/);
/* Additive ABI for listen({ port, host, ipv6Only, reusePort }): reuse_port
 * requests the platform matrix documented in scr_net.c. Unsupported
 * platforms and kernels fail asynchronously; they never fall back to an
 * ordinary single listener. */
void scr_net_listen_opts_reuse_port(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                                    bool ipv6_only, bool reuse_port,
                                    ScrClosure *cb /*moves, nullable*/);
double scr_net_server_port(ScrNetServer *s); /* address().port */
bool scr_net_server_listening(ScrNetServer *s);
void scr_net_sock_set_ref(ScrNetSocket *s, bool ref);
void scr_net_sock_move_writes(ScrNetSocket *from, ScrNetSocket *to);
bool scr_net_sock_peer_closed(ScrNetSocket *s);
void scr_net_server_set_ref(ScrNetServer *s, bool ref);
bool scr_net_sock_has_ref(ScrNetSocket *s);
double scr_net_server_keep_alive_ms(ScrNetServer *s);
double scr_net_server_keep_alive_timeout(ScrNetServer *s);
double scr_net_server_idle_ms(ScrNetServer *s);
/* Writable http.Server timeout property storage. `field` is the compiler
 * ABI selector: timeout, keepAliveTimeout, headersTimeout, requestTimeout,
 * keepAliveTimeoutBuffer. Typed reads validate that no dynamic write left
 * a non-number in the ordinary JS property slot. */
double scr_net_server_timeout_get(ScrNetServer *s, double field);
/* As the HTTP timeout checker reads a field: a non-number reads 0. */
double scr_net_server_timeout_raw(ScrNetServer *s, double field);
void scr_net_server_timeout_set(ScrNetServer *s, double field, double value);
void scr_net_server_set_timeout_plain(ScrNetServer *s, double ms);
void scr_net_server_set_timeout_cb(ScrNetServer *s, double ms, ScrClosure *cb /*moves*/, ScrNetConnFn fn);
void scr_net_server_on_timeout(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
/* Marks the shared net-server handle as an HTTP/1 or HTTPS server. The
 * dynamic handle uses this to keep HTTP-only fields off net/TLS/H2. */
void scr_net_server_enable_http_timeout_surface(ScrNetServer *s);
/* Constructor-option twin: undefined is absent; otherwise validates type
 * and a non-negative safe integer before storing, matching Node's option
 * ladder (plain property writes do not validate). */
bool scr_net_server_timeout_option_check(double field, double value);
void scr_net_server_timeout_option_set(ScrNetServer *s, double field, const struct ScrDyn *value);
ScrStr *scr_net_server_addr_ip(ScrNetServer *s);     /* +1 — address().address */
ScrStr *scr_net_server_addr_family(ScrNetServer *s); /* +1 — address().family */
void scr_net_server_close(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/);
void scr_net_server_close_dyn(ScrNetServer *s, const ScrDyn *listener /*borrowed*/);
void scr_net_sock_on_lookup(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/, bool once);
void scr_net_lookup_install(void);
ScrStr *scr_net_server_unix_path(ScrNetServer *s); /* +1, "" unless listening on a path */
void scr_net_server_address_check(ScrNetServer *s);  /* throws for a Unix-socket server */
void scr_net_server_close_all_connections(ScrNetServer *s);
void scr_net_server_close_idle_connections(ScrNetServer *s);
ScrDyn *scr_net_server_max_connections_get(ScrNetServer *s); /* +1 */
void scr_net_server_max_connections_set(ScrNetServer *s, const ScrDyn *value /*borrowed*/);
/* http.Server's maxHeadersCount / maxRequestsPerSocket: ordinary writable
 * properties of any value (the getters answer +1: null / 0 until set). The
 * raw views are borrowed for the HTTP layer's numeric coercions (NULL =
 * unset); the scalar setters back the static lowerings. */
ScrDyn *scr_net_server_max_headers_count_get(ScrNetServer *s);
void scr_net_server_max_headers_count_set(ScrNetServer *s, const ScrDyn *value /*borrowed*/);
const ScrDyn *scr_net_server_max_headers_count_raw(const ScrNetServer *s);
ScrDyn *scr_net_server_max_requests_per_socket_get(ScrNetServer *s);
void scr_net_server_max_requests_per_socket_set(ScrNetServer *s,
                                                const ScrDyn *value /*borrowed*/);
const ScrDyn *scr_net_server_max_requests_per_socket_raw(const ScrNetServer *s);
void scr_net_server_on_drop(ScrNetServer *s, const ScrDyn *listener /*borrowed*/, bool once);
void scr_net_server_get_connections(ScrNetServer *s, const ScrDyn *callback /*borrowed*/);
/* The REAL close behind `wrapper.close.bind(wrapper)` — never consults
 * the override (the proxy-through idiom cannot recurse). */
void scr_net_server_close_direct(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/);
/* wrapper.close = fn — the override MOVES in (a compiler-emitted
 * zero-arg wrapper); reassignment releases the old one. */
void scr_net_server_set_close_override(ScrNetServer *s, ScrClosure *ov /*moves*/);
void scr_net_server_on_error(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
/* tls/https servers' 'tlsClientError': registration (fn is one of the
 * thunks below, by the listener's arity) and the TLS unit's fire. */
void scr_net_server_on_client_error(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn, bool once);
void scr_net_server_fire_client_error(ScrNetServer *s, ScrError *err /*borrowed*/,
                                      ScrNetSocket *sock /*borrowed*/);
void scr_net_client_error_thunk0(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_net_client_error_thunk1(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_net_client_error_thunk2(ScrClosure *cb, ScrError *err, ScrNetSocket *sock);
void scr_net_server_on_close(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once);
/* server.on('listening', cb): the deferred 'listening' list listen(port,
 * cb) rides — fires once per successful bind; late registrations on an
 * already-listening server never fire (Node's once-per-listen emit). */
void scr_net_server_on_listening(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once);
/* server.off(event, cb) / removeListener: the LAST listener standing for
 * the same function leaves that event's list (Node's EventEmitter
 * removal order). `kind` selects the list (SCR_NET_OFF_*). */
enum {
  SCR_NET_OFF_ERROR = 1,
  SCR_NET_OFF_CLOSE = 2,
  SCR_NET_OFF_LISTENING = 3,
  SCR_NET_OFF_CONNECTION = 4,
  SCR_NET_OFF_TIMEOUT = 5,
  SCR_NET_OFF_DROP = 6,
  SCR_NET_OFF_NEW_LISTENER = 7,
  SCR_NET_OFF_CLIENT_ERROR = 8,
  /* The TLS handshake-complete list ('secureConnection'), which fires
   * beside the 'connection' list but is a separate registry. */
  SCR_NET_OFF_SECURE_CONNECTION = 9,
};
void scr_net_server_off(ScrNetServer *s, ScrClosure *cb /*borrowed*/, double kind);
/* server.listeners(event): a +1 closure array of the event's listeners in
 * registration order, each the function value the program registered
 * (Node's identity semantics). `kind` selects the list (SCR_NET_OFF_*). */
ScrArr *scr_net_server_listeners(ScrNetServer *s, double kind);
/* The list-order +1 array behind every listeners() entry point (net lists
 * and the http lists in scr_http.c). */
ScrArr *scr_net_ls_closure_array(ScrNetLs *l);
/* EventEmitter removal: the LAST entry standing for the same function
 * (through any adapter) leaves the list — Node's removeListener order. */
void scr_net_ls_remove_last(ScrNetLs *l, ScrClosure *cb /*borrowed*/);
/* server.on('newListener', cb): Node's meta event, fired with the event
 * name BEFORE a listener joins its list. */
void scr_net_server_on_new_listener(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn,
                                    bool once);
void scr_net_new_listener_thunk0(ScrClosure *cb, ScrStr *name);
void scr_net_new_listener_thunk1(ScrClosure *cb, ScrStr *name);
/* The add-time notify the registration entry points run (scr_http.c's
 * server handlers included). No-op when no 'newListener' listener is
 * registered. */
void scr_net_server_notify_new_listener(ScrNetServer *s, const char *event);
void scr_net_server_on_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
/* 'secureConnection' — the deferred-connection list (TLS handshake
 * timing); released unread on a server without deferral (a plain net
 * server never fires it, like Node). */
void scr_net_server_on_secure_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
/* A listener for an event this server never fires: registered, inert. */
void scr_net_server_on_inert(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn, bool once);
ScrNetSocket *scr_net_connect(double port, ScrStr *host /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/); /* +1 */
ScrNetSocket *scr_net_connect_checked(double port, ScrStr *host /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/); /* +1 */
/* new net.Socket([options]): an unconnected socket (+1, or NULL with the
 * throw pending). allowHalfOpen and signal lower; a descriptor (a number
 * argument or options.fd) and the readable/writable sides throw the
 * lowering fence. */
ScrNetSocket *scr_net_sock_construct(const ScrDyn *options,
                                     ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *),
                                     const ScrStr *fence);
/* socket.connect(port[, host][, connectListener]): an idle socket dials
 * (port and host validated first). */
void scr_net_sock_connect_missing(ScrNetSocket *s);
void scr_net_sock_connect_path(ScrNetSocket *s, const ScrDyn *target /*borrowed*/, const ScrDyn *extra1 /*borrowed*/, const ScrDyn *slot /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/);
void scr_net_sock_connect_port(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/,
                               ScrClosure *cb /*moves, nullable*/);
bool scr_net_host_chk(const ScrStr *host /*borrowed, nullable*/);
/* connect with a validated autoSelectFamilyAttemptTimeout option: the
 * budget runs Node's validateInt32-from-1 ladder (ERR_OUT_OF_RANGE /
 * ERR_INVALID_ARG_TYPE) and is then inert — the single dial has nothing
 * to time. +1, or NULL with the throw pending. */
ScrNetSocket *scr_net_connect_attempt(double port, ScrStr *host /*borrowed*/, const ScrDyn *t /*borrowed*/);
/* net.connect/createConnection over dynamic arguments (a runtime option
 * bag or positional values the compiler cannot type): Node's normalizeArgs
 * — the Socket constructor's ladder, the module's timeout, connect()'s
 * missing-argument check and lookupAndConnect's validation — then the dial
 * with the options this runtime models (family, hints, local bind, fd,
 * signal, blockList, keepAlive, typeOfService, attempt budget). Parts that
 * stay unmodeled (an onread interface, a caller lookup) fence after their
 * validation. +1, or NULL with an exception pending; `cb` moves. */
ScrNetSocket *scr_net_connect_dyn(const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2,
                                  ScrClosure *cb /*moves, nullable*/,
                                  ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *),
                                  const ScrStr *fence);
/* Server.prototype.listen over dynamic arguments: Node's normalizeArgs,
 * the already-listening check, the bound-socket adoption, then the option
 * bag's signal, fd, port and path in Node's order (with the backlog and
 * the ipv6Only/reusePort flags). `fence` reports the parts still
 * unmodeled (an adopted handle) after their validation. `cb` moves. */
void scr_net_listen_dyn(ScrNetServer *s, const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2,
                        double argc, ScrClosure *cb /*moves, nullable*/,
                        ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *), const ScrStr *fence);
/* The port of listen(arg[, ...]) for a checked-dynamic first argument
 * (Node's normalizeArgs and validatePort): 0 for a function, undefined or
 * null; ERR_SOCKET_BAD_PORT pending for a bad port; the fence pending for
 * an options object or a pipe path. Borrowed. */
double scr_net_listen_port_dyn(const ScrDyn *v, const ScrStr *fence);
/* connect with a caller lookup (net.connect({ ..., lookup })): invokes
 * lookup(hostname, options, answer-closure) synchronously; answer_fn is
 * the emitted per-shape thunk that decodes the answer down to
 * scr_net_lookup_answer. Dials the answered addresses in order. */

ScrStr *scr_net_blocking_lookup(ScrStr *host /*borrowed*/);
ScrNetSocket *scr_net_connect_lookup(double port, ScrStr *host /*borrowed*/,
                                      ScrClosure *lookup /*moves*/, void *answer_fn,
                                      const ScrDyn *attempt /*borrowed, nullable*/); /* +1 */
void scr_net_lookup_answer(ScrClosure *self, bool has_err, ScrStr *msg /*borrowed, nullable*/,
                            ScrArr *ips /*borrowed, nullable*/);
/* write(): Node's Writable answer — false when the bytes the write left
 * unsent reach the 65536-byte high-water mark, after which 'drain' fires
 * when the write buffer empties; false on an ended or closed socket. */
bool scr_net_sock_write_str(ScrNetSocket *s, ScrStr *data /*borrowed*/);
bool scr_net_sock_write_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
double scr_net_sock_writable_length(ScrNetSocket *s);
bool scr_net_sock_writable_need_drain(ScrNetSocket *s);
void scr_net_sock_on_drain(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_end(ScrNetSocket *s);
void scr_net_sock_end_str(ScrNetSocket *s, ScrStr *data /*borrowed*/);
void scr_net_sock_end_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
bool scr_net_sock_write_encoded(ScrNetSocket *s, ScrStr *data /*borrowed*/, ScrStr *enc /*borrowed*/);
void scr_net_sock_end_encoded(ScrNetSocket *s, ScrStr *data /*borrowed*/, ScrStr *enc /*borrowed*/);
bool scr_net_sock_write_bytes_encoded(ScrNetSocket *s, ScrBytes *data /*borrowed*/,
                                      ScrStr *enc /*borrowed*/);
void scr_net_sock_end_bytes_encoded(ScrNetSocket *s, ScrBytes *data /*borrowed*/,
                                    ScrStr *enc /*borrowed*/);
/* Checked-dynamic chunk forms (an untyped JS payload into a typed
 * socket): STR/BYTES dispatch; end() takes undefined/null as no chunk;
 * anything else throws Node's ERR_INVALID_ARG_TYPE chunk TypeError. */
bool scr_net_sock_write_dynv(ScrNetSocket *s, const ScrDyn *d /*borrowed*/);
void scr_net_sock_end_dynv(ScrNetSocket *s, const ScrDyn *d /*borrowed*/);
void scr_net_sock_destroy(ScrNetSocket *s);
/* Flow control (pause/resume — see the struct's flag comments), the
 * FIN-flushed destroy (destroySoon), TCP_NODELAY, the deferred write/
 * finish callbacks (write(chunk, cb) / end(cb) — sweep-fired), and the
 * counters/flags the compat surface reads. */
ScrNetSocket *scr_net_sock_pause(ScrNetSocket *s);            /* +1: chaining */
ScrNetSocket *scr_net_sock_resume(ScrNetSocket *s);           /* +1: chaining */
void scr_net_sock_hold(ScrNetSocket *s, bool hold); /* protocol read hold (not pause) */
ScrNetSocket *scr_net_sock_set_nodelay(ScrNetSocket *s, bool enable); /* +1: chaining */
/* socket.setNoDelay(enable) with the argument as written: missing or
 * undefined means true (Node's Boolean(enable === undefined ? true : it)). */
ScrNetSocket *scr_net_sock_set_nodelay_dyn(ScrNetSocket *s, const ScrDyn *enable /*borrowed*/);
void scr_net_sock_set_keepalive(ScrNetSocket *s, bool enable, double delay_ms);
void scr_net_sock_destroy_soon(ScrNetSocket *s);
void scr_net_sock_on_finish(ScrNetSocket *s, ScrClosure *cb /*moves*/);
void scr_net_sock_on_write_flush(ScrNetSocket *s, ScrClosure *cb /*moves*/);
double scr_net_sock_bytes_written(ScrNetSocket *s);
double scr_net_sock_bytes_flushed(ScrNetSocket *s);
bool scr_net_sock_readable(ScrNetSocket *s);
/* The deferred dial (the http agent's maxSockets queue): the socket
 * registers "connecting" and buffers writes; dial_start runs the dial. */
ScrNetSocket *scr_net_connect_deferred(double port, ScrStr *host /*borrowed, nullable*/); /* +1 */
/* A client dial whose name is resolved off the loop thread: whether the
 * dial needs a lookup at all (an address literal does not), and the lookup
 * itself. `answered` runs on the loop thread with the resolver's addresses
 * (in resolver order, duplicates dropped; `ips` and each string are +1 and
 * the pair is owned by the callback's context, not retained by the
 * runtime), or with n == 0 when the lookup failed. `cancel` runs instead
 * when the loop ends before the answer arrives, so the context still
 * frees. Both callbacks are required. */
bool scr_net_host_needs_lookup(const ScrStr *host);
typedef void (*ScrNetResolveFn)(void *ctx, ScrStr **ips, size_t n);
typedef void (*ScrNetResolveCancelFn)(void *ctx);
void scr_net_resolve_async(ScrStr *host /*borrowed*/, ScrNetResolveFn answered,
                           ScrNetResolveCancelFn cancel, void *ctx);
/* The dial over answers that lookup produced: the addresses are tried in
 * order, like the socket's own chain, and `name` stays the peer the errors
 * and events report. */
ScrNetSocket *scr_net_connect_resolved(double port, ScrStr *name /*borrowed*/,
                                       ScrStr **ips, size_t n); /* +1 */
ScrNetSocket *scr_net_connect_lookup_dyn(double port, ScrStr *host /*borrowed*/, const ScrDyn *lookup /*borrowed*/, const ScrDyn *attempt /*borrowed, nullable*/); /* +1, NULL on throw */
bool scr_net_validate_port_dyn(const ScrDyn *v, const char *name, double *out);
void scr_net_missing_args(void);
/* A client socket for the Unix socket at `path`, dialed now or (deferred)
 * by scr_net_sock_dial_start. A failure is the deferred 'error'. */
ScrNetSocket *scr_net_connect_path(ScrStr *path /*borrowed*/, bool deferred); /* +1 */
/* Node's isPipeName: a string that does not read as a number names a Unix socket path. */
bool scr_net_dyn_pipe_name(const ScrDyn *v);
/* net.connect(path[, cb]) and connect({ path }): with `pipe_name_rule`, a
 * numeric string is a localhost port, as in Node. */
ScrNetSocket *scr_net_connect_path_checked(ScrStr *path /*borrowed*/, bool pipe_name_rule,
                                           ScrClosure *cb /*moves, nullable*/); /* +1 */
/* server.listen(path[, cb]): a Unix-socket server, its file removed at close. */
void scr_net_listen_path(ScrNetServer *s, ScrStr *path /*borrowed*/, ScrClosure *cb /*moves, nullable*/);
void scr_net_sock_dial_start(ScrNetSocket *s);
/* Whether the socket's dial is still waiting to be started: a request that
 * queued for an agent slot holds its socket before it connects. */
bool scr_net_sock_dial_pending(ScrNetSocket *s);
void scr_net_sock_set_timeout(ScrNetSocket *s, double ms);
ScrDyn *scr_net_sock_timeout_get(ScrNetSocket *s); /* +1 */
bool scr_net_sock_allow_half_open(ScrNetSocket *s);
void scr_net_sock_on_timeout(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
ScrStr *scr_net_sock_remote_address(ScrNetSocket *s); /* +1 or NULL (undefined arm) */
double scr_net_sock_remote_port(ScrNetSocket *s);    /* NaN = undefined */
ScrStr *scr_net_sock_remote_family(ScrNetSocket *s); /* +1 or NULL */
ScrStr *scr_net_sock_servername(ScrNetSocket *s);
ScrStr *scr_net_sock_local_address(ScrNetSocket *s); /* +1 or NULL */
double scr_net_sock_local_port(ScrNetSocket *s);     /* NaN = undefined */
ScrStr *scr_net_sock_local_family(ScrNetSocket *s);  /* +1 or NULL */
ScrDyn *scr_net_sock_address(ScrNetSocket *s);       /* +1: socket.address() */
/* socket.resetAndDestroy(): RST close (deferred to 'connect' while
 * connecting); throws ERR_INVALID_HANDLE_TYPE on TLS. +1: chaining. */
ScrNetSocket *scr_net_sock_reset_and_destroy(ScrNetSocket *s);
/* net.SocketAddress and net.BlockList: native handles. The constructors
 * take the argument array; parse answers undefined when the input is not
 * a socket address. All +1, borrowed arguments; may throw. */
ScrDyn *scr_net_socket_address_new(const ScrDyn *args);
ScrDyn *scr_net_socket_address_parse(const ScrDyn *input);
bool scr_net_is_socket_address(const ScrDyn *value);
ScrDyn *scr_net_block_list_new(const ScrDyn *args);
bool scr_net_is_block_list(const ScrDyn *value);
bool scr_net_block_list_blocks(const ScrDyn *list, const char *ip, int family);
/* net.BoundSocket: construction validates its options and binds (TCP or a
 * Unix-socket path); server.listen(bound[, cb]) adopts the descriptor. All
 * +1, borrowed arguments; may throw. */
ScrDyn *scr_net_bound_socket_new(const ScrDyn *args);
bool scr_net_is_bound_socket(const ScrDyn *value);
void scr_net_listen_bound(ScrNetServer *s, const ScrDyn *bound);
void scr_net_listen_bound_cb(ScrNetServer *s, const ScrDyn *bound, ScrClosure *cb /*moves, nullable*/);
ScrDyn *scr_net_block_list_private_ranges(void);
/* server.dropMaxConnection: a stored value (+1 get, borrowed set). */
ScrDyn *scr_net_server_drop_max_connection_get(ScrNetServer *s);
void scr_net_server_drop_max_connection_set(ScrNetServer *s, const ScrDyn *value);
ScrDyn *scr_net_sock_addr_field(ScrNetSocket *s, double field); /* +1 */
double scr_net_sock_bytes_read(ScrNetSocket *s);
bool scr_net_sock_connecting(ScrNetSocket *s);
bool scr_net_sock_pending(ScrNetSocket *s);
ScrStr *scr_net_sock_ready_state(ScrNetSocket *s); /* +1 */
void scr_net_sock_on_ready(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_on_close_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/, bool once);
void scr_net_sock_on_write_flush_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/);
void scr_net_sock_on_finish_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/);
/* socket.setKeepAlive([enable][, initialDelay][, interval][, count]):
 * Node's positional form (its object form when enable is an object) —
 * Boolean(enable), milliseconds truncated to seconds, interval only when
 * not undefined, count passed through. Answers the socket (+1), or NULL
 * with the exception pending when a ToNumber throws. */
ScrNetSocket *scr_net_sock_set_keepalive_args_ret(ScrNetSocket *s, const ScrDyn *enable,
                                                  const ScrDyn *delay, const ScrDyn *interval,
                                                  const ScrDyn *count); /* +1 */
/* socket.setKeepAlive({ enable, initialDelay, interval, count }): Node's
 * option form — Boolean(enable), ~~(delay/1000) seconds, the optional
 * interval (seconds) and count. False with the exception pending when a
 * value's ToNumber throws. */
bool scr_net_sock_set_keepalive_opts(ScrNetSocket *s, const ScrDyn *options /*borrowed*/);
/* socket.getTypeOfService() / setTypeOfService(tos): Node's 0..255
 * integer ladder (throws), the cached value before a handle exists, and
 * the ErrnoException of a failing getsockopt/setsockopt. The setter
 * answers the socket (+1), Node's chaining. */
double scr_net_sock_get_tos(ScrNetSocket *s);
ScrNetSocket *scr_net_sock_set_tos(ScrNetSocket *s, double tos);
/* socket.bufferSize: the unsent bytes of a socket with a handle, or
 * undefined (NULL dyn) before one exists. */
ScrDyn *scr_net_sock_buffer_size(ScrNetSocket *s); /* +1 */
/* socket.autoSelectFamilyAttemptedAddresses: +1 array of "$ip:$port"
 * under a multi-address dial, undefined (Node's absent property) before
 * such a dial starts. */
ScrDyn *scr_net_sock_attempted_addresses(ScrNetSocket *s); /* +1 */
/* The happy-eyeballs attempt events ('connectionAttempt' = 0,
 * 'connectionAttemptFailed' = 1, 'connectionAttemptTimeout' = 2). */
void scr_net_sock_on_attempt(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/,
                             double which, bool once);
/* server[Symbol.asyncDispose](): resolves at once for a server that never
 * listened, otherwise awaits the close. +1 promise. */
ScrPromise *scr_net_server_async_dispose(ScrNetServer *s);
void scr_net_sock_set_timeout_checked(ScrNetSocket *s, double ms);
void scr_net_sock_set_timeout_cb(ScrNetSocket *s, double ms, ScrClosure *cb /*moves*/);
double scr_net_is_ip(const ScrDyn *input);
bool scr_net_is_ipv4(const ScrDyn *input);
bool scr_net_is_ipv6(const ScrDyn *input);
/* net.isIP's own text tests, as Node's IPv4Reg and IPv6Reg match: dotted
 * decimal without leading zeros, and the RFC 4291 text forms (one "::"
 * standing for at least one group, an IPv4 tail as two groups) with an
 * optional nonempty %zone of [0-9a-zA-Z-.:]. The zone is validated separately
 * from the address it follows, so a scoped literal keeps its zone. Inline
 * here so a unit that needs the test without scr_net.c's link (the dgram
 * unit's dns literal checks) shares this one definition. */
static inline bool scr_net_ipv4_text(const char *p, size_t n) {
  size_t i = 0;
  for (int part = 0; part < 4; part++) {
    if (part > 0) {
      if (i >= n || p[i] != '.') return false;
      i++;
    }
    size_t start = i;
    int value = 0;
    while (i < n && p[i] >= '0' && p[i] <= '9' && i - start < 3) value = value * 10 + (p[i++] - '0');
    size_t digits = i - start;
    if (digits == 0 || (digits > 1 && p[start] == '0') || value > 255) return false;
  }
  return i == n;
}

static inline bool scr_net_ipv6_text(const char *p, size_t n) {
  /* an optional zone: '%' and at least one of [0-9a-zA-Z-.:] */
  for (size_t i = 0; i < n; i++) {
    if (p[i] != '%') continue;
    if (i + 1 == n) return false;
    for (size_t j = i + 1; j < n; j++) {
      char c = p[j];
      if (!(isalnum((unsigned char)c) || c == '-' || c == '.' || c == ':')) return false;
    }
    n = i;
    break;
  }
  int groups = 0;
  bool compressed = false;
  size_t i = 0;
  if (n >= 2 && p[0] == ':' && p[1] == ':') {
    compressed = true;
    i = 2;
    if (i == n) return true;
  } else if (n >= 1 && p[0] == ':') {
    return false;
  }
  while (i < n) {
    size_t start = i;
    while (i < n && isxdigit((unsigned char)p[i]) && i - start < 5) i++;
    size_t digits = i - start;
    if (i < n && p[i] == '.') {
      /* the IPv4 tail ends the address */
      if (!scr_net_ipv4_text(p + start, n - start)) return false;
      groups += 2;
      i = n;
      break;
    }
    if (digits == 0 || digits > 4) return false;
    groups++;
    if (i == n) break;
    if (p[i] != ':') return false;
    i++;
    if (i < n && p[i] == ':') {
      if (compressed) return false;
      compressed = true;
      i++;
      if (i == n) break;
    } else if (i == n) {
      return false; /* a single trailing ':' */
    }
  }
  return compressed ? groups <= 7 : groups == 8;
}

/* 4 for an IPv4 literal, 6 for an IPv6 one, 0 otherwise. */
static inline double scr_net_ip_text_family(const char *text, size_t len) {
  return scr_net_ipv4_text(text, len) ? 4 : scr_net_ipv6_text(text, len) ? 6 : 0;
}

bool scr_net_sock_encrypted(ScrNetSocket *s); /* true = TLS transport (false maps to the undefined arm) */
void scr_net_sock_pipe(ScrNetSocket *src, ScrNetSocket *dst);
void scr_net_sock_on_data(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once);
void scr_net_sock_on_end(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_on_close(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
/* Unregisters a specific close callback again (the deferred-close watch is
 * removed when its deferral resolves). A closed socket ignores it. */
void scr_net_sock_off_close(ScrNetSocket *s, ScrClosure *cb /*borrowed*/);
void scr_net_sock_on_error(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_net_sock_on_connect(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
/* The paused-mode surface (the demux path: once('readable') + read(1) +
 * unshift + emit('connection')). 'readable' listeners are consumers —
 * arrived bytes buffer in the receive buffer and the event announces
 * them (and EOF, where read answers NULL). read(n) answers exactly n
 * buffered bytes (+1) or NULL — Node's less-than-n answer; n <= 0 drains
 * everything. unshift returns bytes to the FRONT of the stream, ahead of
 * anything still in the kernel. emit('connection', sock) routes a socket
 * into another server's protocol layer — the TLS target's 'connection'
 * defers to its handshake, the http target's parser drains the buffered
 * peek first. */
void scr_net_sock_on_readable(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
ScrBytes *scr_net_sock_read_bytes(ScrNetSocket *s, double n); /* +1 or NULL */
void scr_net_sock_unshift_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
void scr_net_server_emit_connection(ScrNetServer *srv, ScrNetSocket *sock /*borrowed*/);
void scr_net_data_thunk0(ScrClosure *cb, ScrBytes *chunk);
void scr_net_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk);
void scr_net_data_thunk_str(ScrClosure *cb, ScrBytes *chunk);
/* The dynCheck-adapted listener's flavor: boxes the chunk as a
 * Buffer-flavored dyn (toString decodes utf8, Node's 'data' payload). */
void scr_net_data_thunk_dyn(ScrClosure *cb, ScrBytes *chunk);
void scr_net_conn_thunk0(ScrClosure *cb, ScrNetSocket *sock);
void scr_net_conn_thunk_sock(ScrClosure *cb, ScrNetSocket *sock);
void scr_net_install(void);
/* Registers the netSocket handle-dispatch ops (SCR_DYNH_NET_SOCKET) —
 * emitted main() calls this alongside scr_net_install exactly when the
 * net unit is linked, so the always-linked dyn core never references
 * this unit's entry points. */
void scr_net_dyn_install(void);
#ifdef SCR_RC_AUDIT
long scr_net_live_count(void);
#endif

/* ── the socket TRANSPORT hooks (scr_tls.c — compiled only into
 * TLS-using binaries; scr_net.c stays transport-agnostic through this
 * ops table). A transport sits UNDER the socket kind: reads and writes
 * redirect through xread/xwrite once installed (read(2)/write(2) shapes —
 * >0 bytes, 0 EOF, -1 with errno, EAGAIN meaning retry on readiness),
 * writes buffer until the handshake establishes, and readiness events
 * drive `handshake` until it answers done (1) or failed (-1 — the
 * transport reports the failure itself via scr_net_sock_transport_error
 * first, Node-shaped message or NULL for the server's tlsClientError
 * default, which tears down without an 'error' event). `on_established`
 * (nullable) lets a protocol layer attach AFTER the handshake (the https
 * parser); `pending` answers whether decrypted bytes sit buffered inside
 * the transport (the sweep drains them — the poller can't see bytes that
 * already left the kernel); `shutdown_write` sends the close_notify
 * before the FIN. The ops table is static storage in the transport unit;
 * tctx is freed via `free` when the socket handle dies. */
typedef struct ScrNetTransportOps {
  ssize_t (*xread)(void *tctx, char *buf, size_t n);
  ssize_t (*xwrite)(void *tctx, const char *buf, size_t n);
  int (*handshake)(void *tctx);
  void (*on_established)(void *tctx);
  bool (*pending)(void *tctx);
  void (*shutdown_write)(void *tctx);
  void (*free)(void *tctx);
  /* nullable: runs after the established socket's 'connect' listeners
   * (the TLS 'secure' event, which Node emits after secureConnect) */
  void (*after_established)(void *tctx);
  /* nullable: runs when the closed socket settles, after its own
   * listeners drop; the transport drops the listeners it holds */
  void (*settle)(void *tctx);
  /* nullable: the established socket's fd is writable; the transport
   * writes what it holds back (TLS holds its final handshake flight) */
  void (*drain)(void *tctx);
  ScrStr *(*servername)(void *tctx);
  /* A linked transport's ciphertext source follows the socket's own flow
   * control: pause() stops reading the inner stream (Node stops reading
   * when the readable buffer passes its high-water mark), resume() starts
   * it again. NULL for descriptor transports. */
  void (*flow)(void *tctx, bool paused);
} ScrNetTransportOps;
void scr_net_sock_set_transport(ScrNetSocket *s, const ScrNetTransportOps *ops, void *tctx);
/* new tls.TLSSocket(socket) and tls.connect({ socket }): a fresh socket
 * takes over an open connection (fd, buffered bytes, peer identity); the
 * old socket stays open without I/O, forwards end() and destroy(), and
 * fires 'close' just before the new one. +1, or NULL when the socket has
 * no open, idle connection to give. Set the transport on the result, then
 * call scr_net_sock_adopt_start. */
ScrNetSocket *scr_net_sock_adopt(ScrNetSocket *raw);
void scr_net_sock_adopt_start(ScrNetSocket *t);

/* ── linked sockets: TLS over an arbitrary Duplex (scr_tls.c) ──────────
 * A socket with NO descriptor whose ciphertext side is an inner stream.
 * The transport owns that stream, hands the bytes it receives to the
 * engine itself, and reports the stream's readiness through the entries
 * below. Every other arm (plaintext write and 'drain', decrypted 'data',
 * EOF and 'end', 'close', destroy) runs exactly as for a dialed socket,
 * so the handle a program holds behaves like a net.Socket. This is what
 * new tls.TLSSocket(duplex, options), tls.connect({ socket: duplex }) and
 * tlsServer.emit('connection', duplex) stand on. The transport is set
 * before scr_net_sock_link_start, which begins the handshake at the next
 * sweep (Node starts a wrapped socket's handshake asynchronously too). */
ScrNetSocket *scr_net_sock_new_linked(void); /* +1, registered */
bool scr_net_sock_is_linked(const ScrNetSocket *s);
/* Ciphertext from the inner stream reached the engine's hands: step the
 * handshake, or deliver the decrypted plaintext, until it wants more. */
void scr_net_sock_link_kick(ScrNetSocket *s);
/* The same pass, deferred to the next sweep: Node's stream delivers the
 * peer's bytes in their own tick, so one side's events (a client's
 * secureConnect) land before the other's, and no engine call nests. */
void scr_net_sock_link_schedule(ScrNetSocket *s);
/* The inner stream ended: the next pass reads until the engine answers EOF,
 * which is where the socket's 'end' comes from. */
void scr_net_sock_link_eof(ScrNetSocket *s);
/* The inner stream can take writes again: held ciphertext and buffered
 * plaintext go out now, and a handshake waiting on a write resumes. */
void scr_net_sock_link_writable(ScrNetSocket *s);
/* The inner stream failed: the socket reports `msg` as its 'error' and
 * closes, Node's shape for an error on the wrapped stream. */
void scr_net_sock_link_failure(ScrNetSocket *s, const char *msg);
void scr_net_sock_link_start(ScrNetSocket *s);
/* Routes a client socket through an HTTP CONNECT proxy. Call it right
 * after the dial (scr_net_connect to the proxy) and before any transport
 * is set: once TCP is up, `request` (the CONNECT head, copied) is sent
 * and the proxy's response head is read. A 200 status starts the
 * transport handshake, or fires 'connect'; any other status fails the
 * socket with "Proxy response (<status>) !== 200 when HTTP Tunneling". */
void scr_net_sock_set_tunnel(ScrNetSocket *s, const char *request, size_t len);
/* The tunnel's failure report: `status` is the proxy's status code (-1 when
 * the head is not an HTTP status line), `head`/`head_len` the response head.
 * The formatter writes the socket error's text; without one the runtime's
 * own (undici's) wording is used. */
typedef void (*ScrNetTunnelMsgFn)(void *ctx, int status, const char *head, size_t head_len,
                                  char *out, size_t cap);
void scr_net_sock_set_tunnel_ex(ScrNetSocket *s, const char *request, size_t len,
                                ScrNetTunnelMsgFn msg_fn, void *ctx);
/* The status code of a CONNECT response head (head[0..len) ends with the
 * blank line), or -1 when it does not start with an HTTP/1.x status
 * line; and undici's message for a status other than 200 (or -1). */
int scr_net_tunnel_status(const char *head, size_t len);
void scr_net_tunnel_failure(int status, char *msg, size_t cap);
int scr_net_sock_fd(ScrNetSocket *s);
/* The host a client socket was told to dial (Node's socket._host). +1;
 * NULL on server sockets. */
ScrStr *scr_net_sock_dial_name(ScrNetSocket *s);
/* Drain up to n bytes of the socket's receive buffer (peeked/unshifted
 * bytes — the demux path); consumers call it before the fd. */
size_t scr_net_sock_take_buffered(ScrNetSocket *s, char *buf, size_t n);
/* Arm the write filter for a handshake send that hit EAGAIN. */
void scr_net_sock_transport_want_write(ScrNetSocket *s);
/* The socket's transport context, guarded by the ops table identity —
 * NULL when the socket carries no transport or a different one (the SNI
 * answer path re-finds its engine from the boxed socket). */
void *scr_net_sock_transport_ctx_for(ScrNetSocket *s, const ScrNetTransportOps *ops);
/* Re-drive a parked handshake (the asynchronous SNI answer arrived —
 * no fd readiness is coming: the client is waiting for the ServerHello). */
void scr_net_sock_transport_resume(ScrNetSocket *s);
/* Replay raw bytes at the FRONT of the receive buffer — the SNI
 * pre-parse handing the consumed ClientHello back to the TLS bio. */
void scr_net_sock_replay(ScrNetSocket *s, const char *data, size_t len);
/* Transport-level failure: msg (borrowed, Node's message shape) defers
 * 'error' + teardown to the sweep; NULL tears down without an 'error'
 * event, Node's default for an unhandled server-side handshake failure. */
/* The peer ended the stream before the transport's handshake finished:
 * 'end' fires now, ahead of the failure the transport reports next. */
void scr_net_sock_transport_ended(ScrNetSocket *s);
void scr_net_sock_transport_error(ScrNetSocket *s, const char *msg);
/* An error that leaves the socket open: 'error' fires from the sweep with
 * `code` (static storage), and the socket ends when the peer closes, as
 * Node's TLS socket reports a fatal alert after its handshake. */
void scr_net_sock_transport_report(ScrNetSocket *s, const char *msg, const char *code);
/* The same with the error's code given (static storage), for messages
 * whose text does not name it. */
void scr_net_sock_transport_error_code(ScrNetSocket *s, const char *msg, const char *code);
/* A transport failure carrying its own error object (moves): the socket
 * emits that error with its message and code. */
void scr_net_sock_transport_error_obj(ScrNetSocket *s, ScrDyn *err);
/* The peer closed before the handshake finished on a wrapped socket:
 * 'end', then 'close' without an error. */
void scr_net_sock_transport_eof(ScrNetSocket *s);
/* Registers a listener that fires when the transport establishes, once
 * TCP is up (a socket that took over an open connection is up from the
 * start). */
void scr_net_sock_on_established(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
/* Defer the server's 'connection' listeners to handshake completion —
 * tls.createServer's handler is the 'secureConnection' event, fired with
 * the socket only once the TLS layer stands (Node's timing). */
void scr_net_server_defer_connections(ScrNetServer *s);
bool scr_net_server_is_tls(const ScrNetServer *s);
/* The current native-connection hook (the https wrapper reads the http
 * parser installer it is about to wrap). */
void scr_net_server_get_native_conn(ScrNetServer *s, ScrNetNativeConnFn *fn, void **ctx, void (**ctx_free)(void *));

/* ── the checked-dynamic TLS-member hooks (scr_tls.c registers them when
 * linked — scr_net.c stays TLS-agnostic, the dynh_http_on precedent).
 * Each answers whether it HANDLED the member: `get` fills *out (+1, or
 * NULL for the undefined arm) for TLSSocket property reads (authorized,
 * authorizationError); `on` registers TLS event names ('secureConnect');
 * `invoke` claims TLSSocket method names (the honest per-member fences
 * for the not-yet-modeled surface). Unhandled members fall through to
 * the plain-socket dispatch unchanged. */
typedef struct ScrNetDynhTlsHooks {
  bool (*get)(ScrNetSocket *s, const char *key, struct ScrDyn **out);
  bool (*on)(ScrNetSocket *s, const char *event, const struct ScrDyn *cb, bool once);
  bool (*invoke)(ScrNetSocket *s, const char *method, struct ScrDyn *const *args, size_t argc,
                 struct ScrDyn **out);
} ScrNetDynhTlsHooks;
void scr_net_set_dynh_tls(const ScrNetDynhTlsHooks *hooks);

#endif /* SCR_NET_H */
