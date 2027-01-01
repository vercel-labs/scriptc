
#include "scr_platform.h"
#include "scr_runtime.h"
#include "scr_stream.h"
#include "scr_system_errors.h"
#include "scr_optional.h"

#include <errno.h>
#include <limits.h>
#include <ctype.h>
#include <math.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <io.h>      /* _get_osfhandle: the CRT-descriptor form of the fd audit */
#include <windows.h> /* GetFileType/GetConsoleMode: uv_guess_handle's arm */
#include <stdint.h>  /* intptr_t: the SOCKET value carried in the int fd */
#else
#include <arpa/inet.h>
#include <netdb.h> /* getaddrinfo — the client bridges' blocking lookup */
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <sys/stat.h> /* fstat: the adopted-fd type audit */
#include <sys/un.h> /* AF_UNIX: listen(path) and http's socketPath */
#if defined(__linux__)
#include <sys/syscall.h> /* SYS_renameat2: the no-replace socket publication */
#endif
#if defined(__FreeBSD__) || defined(__DragonFly__) || defined(_AIX) || defined(__sun)
#include <sys/param.h>
#endif
#endif

/* MinGW's errno headers do not expose ENOTSUP on every supported toolchain.
 * Keep a stable internal value for the Node/libuv unsupported reuse-port
 * result, while preserving the platform's EOPNOTSUPP spelling when present. */
#ifndef ENOTSUP
#ifdef EOPNOTSUPP
#define ENOTSUP EOPNOTSUPP
#else
#define ENOTSUP 4095
#endif
#endif

/* The flag renameat2(2) takes to refuse a rename onto an existing name; the
 * value <linux/fs.h> gives it, spelled here so the publication below needs
 * none of that header's kernel-only declarations. */
#ifndef RENAME_NOREPLACE
#define RENAME_NOREPLACE 1
#endif

/* renameatx_np(2) is the same refusal on macOS, and its flag value and
 * declaration are spelled the same way: <stdio.h> only offers them to a
 * translation unit compiled with the full C dialect, while the publication
 * below has to work in the strict-ANSI one the tests use. */
#if defined(__APPLE__) && !defined(RENAME_EXCL)
#define RENAME_EXCL 0x00000004
extern int renameatx_np(int, const char *, int, const char *, unsigned int);
#endif

/* bind(2) takes a pathname and has no descriptor-relative form, so a staged
 * Unix socket is named through the platform spelling that does resolve from a
 * directory descriptor: Darwin's per-thread working directory (no public
 * prototype) and FreeBSD's bindat(2). The Darwin symbol is weak so a target
 * that does not export it still links, and the bind fails closed there. */
#if defined(__APPLE__)
extern int pthread_fchdir_np(int) __attribute__((weak_import));
#endif
#if defined(__FreeBSD__)
extern int bindat(int, int, const struct sockaddr *, socklen_t);
#endif

#include "scr_system_error_event.h"

static void scr_net_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

#ifdef _WIN32
/* ── the winsock arm ───────────────────────────────────────────────────
 * The BSD socket calls this file speaks, respelled once so every call
 * site below stays byte-identical: SOCKETs narrow through the int fd
 * contract (kernel handles fit — scr_child.c's stdio plumbing relies on
 * the same), failures land their WSA code in errno TRANSLATED to the
 * POSIX constant the call sites and the error-name table test (libuv
 * performs the same translation for Node, so the spellings agree with
 * the Windows oracle), socket reads are recv (ReadFile/_read do not
 * apply to winsock handles), and close is closesocket. WSAStartup lives
 * in scrp_poller_new (scr_loop_wsapoll.c) — every socket() site in this
 * file is preceded by scr_net_poller_init(). Two call-shape notes: a
 * pending nonblocking connect answers WSAEWOULDBLOCK where the sites
 * test EINPROGRESS (the connect wrapper translates), and SO_ERROR
 * answers a WSA code the getsockopt wrapper maps before the table sees
 * it. No SIGPIPE exists on Windows — a closed-peer send just fails. */
static int scr_w32_map_err(int e) {
  switch (e) {
  case WSAEWOULDBLOCK: return EAGAIN;
  case WSAEINTR: return EINTR;
  case WSAECONNREFUSED: return ECONNREFUSED;
  case WSAECONNRESET: return ECONNRESET;
  case WSAECONNABORTED: return ECONNABORTED;
  case WSAESHUTDOWN: return EPIPE; /* libuv's map: send-after-shutdown is EPIPE */
  case WSAEADDRINUSE: return EADDRINUSE;
  case WSAEACCES: return EACCES;
  case WSAEADDRNOTAVAIL: return EADDRNOTAVAIL;
  case WSAETIMEDOUT: return ETIMEDOUT;
  case WSAEHOSTUNREACH: return EHOSTUNREACH;
  case WSAENETUNREACH: return ENETUNREACH;
  case WSAEINVAL: return EINVAL;
  default: return e;
  }
}

static void scr_w32_seterr(void) { errno = scr_w32_map_err((int)WSAGetLastError()); }

static int scr_w32_socket(int af, int type, int proto) {
  SOCKET s = socket(af, type, proto);
  if (s == INVALID_SOCKET) {
    scr_w32_seterr();
    return -1;
  }
  return (int)s;
}

static int scr_w32_bind(int fd, const struct sockaddr *sa, socklen_t len) {
  if (bind((SOCKET)fd, sa, (int)len) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_connect(int fd, const struct sockaddr *sa, socklen_t len) {
  if (connect((SOCKET)fd, sa, (int)len) != 0) {
    int e = (int)WSAGetLastError();
    /* pending nonblocking connect: WSAEWOULDBLOCK here is the callers'
     * EINPROGRESS, not recv's EAGAIN */
    errno = e == WSAEWOULDBLOCK ? EINPROGRESS : scr_w32_map_err(e);
    return -1;
  }
  return 0;
}

static int scr_w32_listen(int fd, int backlog) {
  if (listen((SOCKET)fd, backlog) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_accept(int fd, struct sockaddr *sa, socklen_t *len) {
  int ilen = len != NULL ? (int)*len : 0;
  SOCKET s = accept((SOCKET)fd, sa, len != NULL ? &ilen : NULL);
  if (len != NULL) *len = (socklen_t)ilen;
  if (s == INVALID_SOCKET) {
    scr_w32_seterr();
    return -1;
  }
  return (int)s;
}

static int scr_w32_getsockname(int fd, struct sockaddr *sa, socklen_t *len) {
  int ilen = (int)*len;
  int rc = getsockname((SOCKET)fd, sa, &ilen);
  *len = (socklen_t)ilen;
  if (rc != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_setsockopt(int fd, int level, int name, const void *val, socklen_t len) {
  if (setsockopt((SOCKET)fd, level, name, (const char *)val, (int)len) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_getsockopt(int fd, int level, int name, void *val, socklen_t *len) {
  int ilen = (int)*len;
  int rc = getsockopt((SOCKET)fd, level, name, (char *)val, &ilen);
  *len = (socklen_t)ilen;
  if (rc != 0) {
    scr_w32_seterr();
    return -1;
  }
  if (level == SOL_SOCKET && name == SO_ERROR && ilen == (int)sizeof(int)) {
    *(int *)val = scr_w32_map_err(*(int *)val); /* the table speaks POSIX */
  }
  return 0;
}

static ssize_t scr_w32_read(int fd, void *buf, size_t len) {
  int n = recv((SOCKET)fd, (char *)buf, len > 0x40000000 ? 0x40000000 : (int)len, 0);
  if (n < 0) scr_w32_seterr();
  return n;
}

static int scr_w32_close(int fd) {
  if (closesocket((SOCKET)fd) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

#define socket(af, type, proto) scr_w32_socket((af), (type), (proto))
#define bind(fd, sa, len) scr_w32_bind((fd), (sa), (len))
#define connect(fd, sa, len) scr_w32_connect((fd), (sa), (len))
#define listen(fd, backlog) scr_w32_listen((fd), (backlog))
#define accept(fd, sa, len) scr_w32_accept((fd), (sa), (len))
#define getsockname(fd, sa, len) scr_w32_getsockname((fd), (sa), (len))
#define setsockopt(fd, l, n, v, len) scr_w32_setsockopt((fd), (l), (n), (v), (len))
#define getsockopt(fd, l, n, v, len) scr_w32_getsockopt((fd), (l), (n), (v), (len))
#define read(fd, buf, len) scr_w32_read((fd), (buf), (len))
#define close(fd) scr_w32_close(fd)
#define SHUT_WR SD_SEND
#endif /* _WIN32 */

/* Node's error-code names for the socket errors this slice can meet. */
static const char *scr_net_errname(int err) {
  switch (err) {
  case ECONNREFUSED: return "ECONNREFUSED";
  case ECONNRESET: return "ECONNRESET";
  case ECONNABORTED: return "ECONNABORTED";
  case EPIPE: return "EPIPE";
  case EADDRINUSE: return "EADDRINUSE";
  case EACCES: return "EACCES";
  case EADDRNOTAVAIL: return "EADDRNOTAVAIL";
  case ETIMEDOUT: return "ETIMEDOUT";
  case EHOSTUNREACH: return "EHOSTUNREACH";
  case ENETUNREACH: return "ENETUNREACH";
#ifdef EHOSTDOWN
  case EHOSTDOWN: return "EHOSTDOWN"; /* absent from the win32 CRT */
#endif
  case EINVAL: return "EINVAL";
  case ENOTSUP: return "ENOTSUP";
#if defined(EOPNOTSUPP) && (!defined(ENOTSUP) || EOPNOTSUPP != ENOTSUP)
  case EOPNOTSUPP: return "EOPNOTSUPP";
#endif
  default: return "EUNKNOWN";
  }
}

/* ── listener lists (the events/child snapshot discipline) ─────────────
 * The types live in scr_runtime.h: scr_http.c reuses the whole family
 * for its request-body listener lists. */

struct ScrNetOnce {
  size_t rc;
  bool fired;
};

ScrNetOnce *scr_net_once_new(void) {
  ScrNetOnce *once = calloc(1, sizeof *once);
  if (!once) scr_net_oom();
  once->rc = 1;
  return once;
}

ScrNetOnce *scr_net_once_retain(ScrNetOnce *once) {
  once->rc++;
  return once;
}

void scr_net_once_release(ScrNetOnce *once) {
  if (once != NULL && --once->rc == 0) free(once);
}

void scr_net_ls_add(ScrNetLs *l, ScrClosure *cb, void *fn, bool once) {
  if (l->n == l->cap) {
    l->cap = l->cap ? l->cap * 2 : 2;
    l->ls = realloc(l->ls, l->cap * sizeof *l->ls);
    if (!l->ls) scr_net_oom();
  }
  l->ls[l->n].cb = cb;
  l->ls[l->n].fn = fn;
  l->ls[l->n].once = once;
  l->ls[l->n].shared_once = NULL;
  l->n++;
}

void scr_net_ls_add_shared_once(ScrNetLs *l, ScrClosure *cb, void *fn,
                                ScrNetOnce *once /*moves*/) {
  scr_net_ls_add(l, cb, fn, true);
  l->ls[l->n - 1].shared_once = once;
}

/* Drop the entries whose shared once token already fired (the mirror of a
 * once registration consumed through another list): their callbacks and
 * token references are released, the live entries keep their order. */
void scr_net_ls_prune(ScrNetLs *l) {
  size_t w = 0;
  for (size_t i = 0; i < l->n; i++) {
    ScrNetL entry = l->ls[i];
    if (entry.shared_once != NULL && entry.shared_once->fired) {
      scr_closure_release(entry.cb);
      scr_net_once_release(entry.shared_once);
      continue;
    }
    l->ls[w++] = entry;
  }
  l->n = w;
}

bool scr_net_ls_has_live(const ScrNetLs *l) {
  for (size_t i = 0; i < l->n; i++) {
    if (l->ls[i].shared_once == NULL || !l->ls[i].shared_once->fired) return true;
  }
  return false;
}

void scr_net_ls_drop(ScrNetLs *l) {
  for (size_t i = 0; i < l->n; i++) {
    scr_closure_release(l->ls[i].cb);
    scr_net_once_release(l->ls[i].shared_once);
  }
  free(l->ls);
  l->ls = NULL;
  l->n = l->cap = 0;
}

/* Snapshot for a firing pass: entries retained; `once` entries leave the
 * LIVE list before their callback runs (Node's once semantics — a
 * re-delivery during the callback re-registers cleanly). Caller invokes
 * each snapshot entry, releases it, and frees the vector. */
size_t scr_net_ls_snapshot(ScrNetLs *l, ScrNetL **out) {
  size_t n = l->n;
  if (n == 0) {
    *out = NULL;
    return 0;
  }
  ScrNetL *snap = malloc(n * sizeof *snap);
  if (!snap) scr_net_oom();
  size_t nsnap = 0;
  size_t w = 0;
  for (size_t i = 0; i < l->n; i++) {
    ScrNetL entry = l->ls[i];
    bool emit = entry.shared_once == NULL || !entry.shared_once->fired;
    if (emit) {
      if (entry.shared_once != NULL) entry.shared_once->fired = true;
      snap[nsnap] = entry;
      snap[nsnap].shared_once = NULL;
      scr_closure_retain(snap[nsnap].cb);
      nsnap++;
    }
    if (l->ls[i].once) {
      scr_closure_release(l->ls[i].cb);
      scr_net_once_release(l->ls[i].shared_once);
    } else {
      l->ls[w++] = l->ls[i];
    }
  }
  l->n = w;
  if (nsnap == 0) {
    free(snap);
    snap = NULL;
  }
  *out = snap;
  return nsnap;
}

/* Fire a zero-payload event list (end/close/connect/listening) with the
 * emitting handle bound as the ambient receiver for each callback (Node
 * calls listeners with `this` === the emitter — scr_runtime.h's design
 * note). `self` is BORROWED (the caller keeps the handle alive across
 * the pass); NULL binds the undefined receiver. */
void scr_net_fire0_this(ScrNetLs *l, void *self, ScrDynHandleTag tag) {
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

void scr_net_fire0(ScrNetLs *l) { scr_net_fire0_this(l, NULL, 0); }

/* A list mixing zero-argument closures (fn NULL) with dyn listeners
 * (fn = a ScrNetArgFn) — the close(hadError) and write(chunk, cb(err))
 * shapes: the dyn ones receive `arg`. */
typedef void (*ScrNetArgFn)(ScrClosure *cb, const ScrDyn *arg);

static void scr_net_fire_arg_this(ScrNetLs *l, const ScrDyn *arg, void *self, ScrDynHandleTag tag) {
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      if (snap[i].fn != NULL) ((ScrNetArgFn)snap[i].fn)(snap[i].cb, arg);
      else ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* The dyn listener's call with one argument (none for NULL). */
static void scr_net_dyn_fire_arg(ScrClosure *cb, const ScrDyn *arg) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *args[1] = { (ScrDyn *)arg };
  scr_dyn_release(scr_dyn_call(fn, args, arg != NULL ? 1 : 0, "listener"));
  scr_dyn_release(fn);
}

/* The JS function a listener entry stands for: the boxed function of a
 * dyn listener closure, otherwise the closure's own identity. */
static ScrClosure *scr_net_listener_root(const ScrNetL *e) {
  ScrClosure *c = e->cb;
  if (e->fn == (void *)&scr_net_dyn_fire_arg || c->fn == (void *)&scr_dyn_listener_fire0) {
    ScrDyn *boxed = scr_dyn_listener_fn(c);
    ScrClosure *inner = boxed->kind == SCR_DYN_FUNC ? boxed->v.fn.clo : NULL;
    scr_dyn_release(boxed);
    if (inner != NULL) return inner->identity ? inner->identity : inner;
  }
  return c->identity ? c->identity : c;
}

/* The closure array 'listeners' answers: every entry's function value in
 * list order, each +1. */
static ScrArrOps scr_net_closure_arr_ops = { &scr_closure_retain_v, &scr_closure_release_v,
                                             &scr_closure_trace_v };

ScrArr *scr_net_ls_closure_array(ScrNetLs *l) {
  ScrArr *out = scr_arr_new_ops(&scr_net_closure_arr_ops, 0);
  if (l == NULL) return out;
  for (size_t i = 0; i < l->n; i++) {
    scr_arr_push_ref(out, scr_closure_retain(scr_net_listener_root(&l->ls[i])));
  }
  return out;
}

/* The 'newListener' thunks: the listener takes the event name, which the
 * runtime hands over borrowed and the thunk retains for it. */
void scr_net_new_listener_thunk0(ScrClosure *cb, ScrStr *name) {
  (void)name;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_new_listener_thunk1(ScrClosure *cb, ScrStr *name) {
  ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, scr_str_retain(name));
}

void scr_net_ls_remove_last(ScrNetLs *l, ScrClosure *cb /*borrowed*/) {
  ScrClosure *root = cb->identity ? cb->identity : cb;
  for (size_t left = l->n; left > 0; left--) {
    size_t i = left - 1;
    if (scr_net_listener_root(&l->ls[i]) != root) continue;
    scr_closure_release(l->ls[i].cb);
    scr_net_once_release(l->ls[i].shared_once);
    memmove(&l->ls[i], &l->ls[i + 1], (l->n - i - 1) * sizeof *l->ls);
    l->n--;
    return;
  }
}

/* The listener standing for the same function as `root` (through any
 * adapter) leaves the list: removeListener's first match. */
static void scr_net_ls_remove_fn(ScrNetLs *l, ScrClosure *root) {
  root = root->identity ? root->identity : root;
  for (size_t i = 0; i < l->n; i++) {
    ScrClosure *c = l->ls[i].cb;
    if (scr_net_listener_root(&l->ls[i]) != root) continue;
    scr_closure_release(c);
    scr_net_once_release(l->ls[i].shared_once);
    memmove(&l->ls[i], &l->ls[i + 1], (l->n - i - 1) * sizeof *l->ls);
    l->n--;
    return;
  }
}

/* Fire an error list through the ScrChildErrFn adapters (msg borrowed),
 * the emitting handle bound as the ambient receiver. An 'error' with NO
 * listener is fatal, like Node's unhandled 'error' EventEmitter throw:
 * print and die 1 (_Exit skips atexit on purpose — the loop dies
 * mid-turn with registries live, like process.exit). Exported:
 * scr_http.c's req/res/client fire their 'error' the same way. */
void scr_net_fire_err_this(ScrNetLs *l, ScrStr *msg, void *self, ScrDynHandleTag tag) {
  if (l->n == 0) {
    scr_stdout_settle();
    fflush(stdout);
    fprintf(stderr, "Unhandled 'error' event: Error: %s\n", msg->data);
    _Exit(1);
  }
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrChildErrFn)snap[i].fn)(snap[i].cb, msg);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

void scr_net_fire_err(ScrNetLs *l, ScrStr *msg) { scr_net_fire_err_this(l, msg, NULL, 0); }

/* Node's system error for a net failure message this unit writes
 * (scr_system_error_event.h); NULL for any other message, +1 otherwise.
 * The http unit builds its client errors through it too. */
ScrError *scr_net_system_error(ScrStr *msg) { return scr_system_error_from_message(msg); }

/* ── the handles ─────────────────────────────────────────────────────── */

enum { SCR_NET_K_SERVER = 1, SCR_NET_K_SOCKET = 2, SCR_NET_K_ATTEMPT = 3 };

/* The happy-eyeballs attempt timer's poller key: a second timer per socket,
 * distinct from the idle timeout's socket-keyed one, so both can run.
 * Embedded in the socket (lifetime = the handle's), the udata the dispatch
 * routes on. */
typedef struct ScrNetAttemptTimer {
  int kind;
  struct ScrNetSocket *s;
} ScrNetAttemptTimer;

/* One attempt event waiting for the sweep: the runtime dials inside the
 * caller's stack, where a listener the program has not attached yet must
 * still receive the event (Node's dial runs on a next tick) and where the
 * records must stay ahead of the dial's 'error'. `err` is the failure
 * message for 'connectionAttemptFailed' (+1). */
typedef struct ScrNetAttemptEv {
  struct ScrNetAttemptEv *next;
  int which; /* SCR_NET_ATTEMPT / _FAILED / _TIMEOUT */
  ScrStr *ip; /* +1 */
  int port;
  int family;
  ScrStr *err; /* +1, failure only */
} ScrNetAttemptEv;

enum { SCR_NET_ATTEMPT = 0, SCR_NET_ATTEMPT_FAILED = 1, SCR_NET_ATTEMPT_TIMEOUT = 2 };

struct ScrNetServer {
  int kind; /* FIRST: poller udata routes on it */
  size_t rc;
  /* The AsyncLocalStorage contexts of the listen() and close() calls
   * (+1, NULL outside a store): 'listening', 'connection' and 'error' run
   * in the first, 'close' and the close() callbacks in the second, as
   * Node runs them in its handle's and its close request's contexts. */
  ScrAlsCtx *listen_ctx, *close_ctx;
  int fd; /* -1 while not listening */
  int port;
  bool listening;
  bool exclusive;
  bool reuse_port;
  bool adopted;
  bool unrefd;        /* server.unref(): does not keep the loop alive */
  bool closing;       /* close() called; 'close' fires when conns drain */
  bool close_emitted; /* settled: off the registry, listeners dropped */
  bool emit_listening;
  /* The writable http.Server timeout property values. Kept on the shared
   * server handle because http/https servers retain that handle identity;
   * plain net servers never expose these fields through the static type
   * surface. Indices match lower-server.ts's selector ABI. */
  double http_timeouts[5];
  /* A dynamic write may store any JS value on these ordinary writable
   * properties. Numeric writes stay in http_timeouts; every other value
   * is retained here so dynamic reads preserve kind and identity. */
  ScrDyn *http_timeout_dyn[5];
  bool http_timeout_surface; /* true only for HTTP/1 and HTTPS servers */
  bool defer_conn; /* TLS: 'connection' fires post-handshake, not at accept */
  bool bound_v6;       /* the bound family (address()'s 'IPv6'/'IPv4' split) */
  ScrStr *bound_host;  /* the explicit bind host (NULL = the host-less any:
                        * '::' when bound_v6, else '0.0.0.0' — Node's own
                        * address().address answers) */
  ScrStr *pending_err; /* deferred listen failure */
  ScrError *listen_err;
  ScrStr *unix_path;   /* listen(path): the bound socket file, removed at close */
  size_t nconns;
  ScrNetLs conn_ls, secure_conn_ls, err_ls, close_ls, listening_cbs, timeout_ls;
  /* 'newListener' (event): Node's meta event, fired before every add */
  ScrNetLs new_listener_ls;
  /* tls/https servers: 'tlsClientError' (err, tlsSocket), fired by the
   * TLS unit for a handshake that fails */
  ScrNetLs client_error_ls;
  /* listeners for events this server never fires ('keylog' on a plain
   * server, any unknown name): Node's EventEmitter keeps them, inert */
  ScrNetLs inert_ls;
  /* server.maxConnections (unset = undefined) and its 'drop' listeners */
  bool max_conns_set;
  double max_conns;
  ScrNetLs drop_ls;
  /* net.createServer(options): Node's ServerOpts, applied to every
   * accepted socket — allowHalfOpen, pauseOnConnect, noDelay (this
   * runtime's accept default), keepAlive with its initial delay in
   * milliseconds, and highWaterMark — plus the inbound blockList (+1,
   * NULL when none). */
  bool opts_allow_half_open;
  bool opts_pause_on_connect;
  bool opts_keep_alive;
  bool opts_ka_delay_given;
  double opts_ka_delay_ms;
  bool opts_hwm_set;
  double opts_hwm;
  ScrDyn *opts_block_list;
  /* server.dropMaxConnection (NULL = undefined): Node reads it only in
   * cluster mode, so here it is a stored value */
  ScrDyn *drop_max_connection;
  /* http.Server's maxHeadersCount / maxRequestsPerSocket (NULL = unset,
   * reading null and 0): ordinary writable properties of any value, kept
   * as assigned so a dynamic write preserves its kind. Only
   * http_timeout_surface servers expose them, like the timeout fields. */
  ScrDyn *max_headers_count;
  ScrDyn *max_requests_per_socket;
  /* protocol layer (scr_http.c): a C-level connection consumer + its
   * context, freed with the handle */
  ScrNetNativeConnFn native_conn;
  void *native_ctx;
  void (*native_ctx_free)(void *);
  /* the native context's settle-time hook: releases the listeners the
   * context owns that can no longer fire once the server settles */
  void (*native_settle)(void *);
  /* the HTTP-parser ctx ALIAS (borrowed — owned through the native-conn
   * chain): late 'request' installs reach it even after a TLS wrap
   * replaced native_ctx (the https/http2 servers). NULL = no parser. */
  void *http_ctx;
  /* The protocol layer's settle hook (scr_http.c): drops the ctx's OWN
   * listener lists when the server settles — the settle-releases-
   * listeners story extended across the layer seam. A request handler
   * capturing its own server through a dyn binding box would otherwise
   * cycle through edges the collector cannot trace (box → dyn → handle →
   * ctx → closure → box). Takes http_ctx; NULL = no hook. */
  void (*proto_settle)(void *http_ctx);
  /* The protocol's close hook: called with http_ctx when the server stops
   * listening, before its idle connections are torn down. The h2 server
   * closes every live session there (GOAWAY, then streams drain), which
   * is Node's closeAllSessions. */
  void (*proto_close)(void *http_ctx);
  /* wrapper.close = fn — the portless close-proxy idiom: when set,
   * server.close() invokes THIS closure (a compiler-emitted zero-arg
   * wrapper around the user override) instead of closing; the override
   * body reaches the real close through its bound `origClose` value
   * (scr_net_server_close_direct — never re-consults the override). */
  ScrClosure *close_override;
  /* listen({ signal }): the abort listener registered on the option's
   * AbortSignal (NULL without one); it closes the server. Disposed at the
   * 'close', as Node's `self.once('close', disposable)`. */
  ScrDyn *abort_dispose;
  /* close-REQUEST order (a global stamp set by close_direct): drained
   * servers settle in ascending order, matching Node's emission order
   * when several close in one turn (the wrapper-closes-inner idiom). */
  size_t close_seq;
  bool in_registry;
  struct ScrNetServer *next;
};

struct ScrNetSocket {
  int kind; /* FIRST: poller udata routes on it */
  size_t rc;
  /* The AsyncLocalStorage context of the socket's creation (+1, NULL
   * outside a store): its I/O events ('connect', 'data', 'end', 'close',
   * 'error', 'timeout') run in it, as Node runs them in its handle's
   * context. An accepted socket has none, except under an HTTP or TLS
   * server, whose sockets take the server's listen() context. end_ctx is
   * the end() call's context, for 'finish' and the end() callback (Node's
   * shutdown request). */
  ScrAlsCtx *als, *end_ctx;
  int fd; /* -1 once closed */
  /* read/write highWaterMark: stream.getDefaultHighWaterMark(false) as it
   * was when the socket was created (Node's getHighWaterMark at
   * construction), and the read-ahead cap that follows it (Node reads ahead
   * by the readable high-water mark). */
  double hwm;
  size_t read_ahead;
  bool unrefd; /* socket.unref(): does not keep the loop alive */
  /* The socket already carries an HTTP/2 session (a handshake, an h2
   * server's accepted connection, or a client session): a second
   * performServerHandshake over it is Node's ERR_HTTP2_SOCKET_BOUND. */
  bool h2_bound;
  bool connecting;
  bool dc_socket_published;
  bool rd_eof;    /* peer FIN seen (or read half abandoned) */
  bool fin_seen;  /* peer FIN seen: 'end' fired (Node's writeAfterFIN state) */
  /* new net.Socket({ allowHalfOpen }): the peer's FIN leaves the write
   * half open (Node's stream option; false ends it, the default) */
  bool allow_half_open;
  /* setEncoding(enc): the canonical encoding (+1, NULL without one) and the
   * StringDecoder's packed partial sequence (scr_strdec_*). 'data' then
   * delivers the decoded strings. */
  ScrStr *encoding;
  double dec_pending;
  bool wr_ending; /* end() called: FIN when the buffer drains */
  bool wr_done;   /* FIN sent (or write half dead) */
  bool had_error;
  bool emit_close;    /* fd closed; 'close' fires at the next sweep */
  bool close_emitted; /* settled */
  bool read_armed, write_armed;
  /* write buffer: [whead, wlen) of wbuf is unsent */
  char *wbuf;
  size_t whead, wlen, wcap;
  /* a write callback queued another one during this sweep: the next batch
   * waits for the next tick instead of draining in the same sweep */
  bool wcb_deferred;
  /* Node's writable state.length: each write with bytes in the buffer
   * counts in full until its last byte is sent (a partly sent write
   * included). wq[wq_head, wq_n) holds those writes in order, each with
   * the offset where its bytes end, counted from wbase, the offset of
   * wbuf[0] in everything buffered since the buffer last emptied. */
  struct ScrNetPendingWrite {
    size_t end, len;
  } *wq;
  size_t wq_head, wq_n, wq_cap;
  size_t wbase, wpending;
  /* receive buffer: [rhead, rlen) of rbuf is arrived-but-unconsumed —
   * fed by paused-mode reads ('readable' consumers) and unshift; drained
   * FIRST by every consumer (data listeners, the parser attach, the TLS
   * bio) so a peeked byte re-enters the stream ahead of the kernel's */
  char *rbuf;
  size_t rhead, rlen, rcap;
  ScrNetSocket *pipe_dst; /* +1; src EOF end()s the dst, Node's pipe default */
  /* peer identity for Node-shaped connect error messages */
  char peer_ip[64];
  int peer_port;
  /* connect({ localAddress, localPort }): bind(2) before connect(2).
   * local_ip holds the validated IP literal; local_port is 0 when the
   * option was absent. */
  char local_ip[64];
  bool local_set;
  int local_port;
  /* connect({ blockList }): the checked net.BlockList handle (+1, NULL
   * without one) — the multi-address dial skips every blocked answer. */
  ScrDyn *block_list;
  /* connect({ family, hints }): the resolved address family (0 = both)
   * and the getaddrinfo flags the lookup carries. */
  int dial_family;
  int dial_hints;
  /* connect({ fd }): an adopted descriptor (already checked a socket),
   * dialed in place of a fresh socket(); -1 without one. */
  int adopt_fd;
  /* connect({ signal }): the addAbortListener disposable (+1; NULL
   * without one), disposed at 'close'. An abort destroys the socket with
   * Node's AbortError. */
  ScrDyn *abort_dispose;
  /* remoteAddress, cached at first read like Node's _getpeername — a
   * value read while connected survives destroy; never-read sockets
   * answer undefined after close */
  ScrStr *remote_cache;
  int remote_port_cache;
  bool remote_v6_cache;
  ScrStr *pending_err; /* deferred connect failure */
  /* the pending error is an idle socket's abort: Node emits it only when a
   * listener is present when the deferred error would fire */
  bool err_optional;
  /* pending_err's code when its message does not name one (static
   * storage; NULL = the code the message maps to), and its name when the
   * error is not an Error (Node's AbortError) */
  const char *pending_code;
  const char *pending_name;
  /* an error object to emit in place of one rebuilt from the text (a
   * custom verifier's own Error); +1 */
  ScrDyn *pending_err_obj;
  /* the caller-lookup dial (net.connect with a lookup option): true while
   * the lookup decides; dial_ips holds its answered addresses (+1 each),
   * dialed in order — a connect failure closes the fd and tries
   * dial_ips[dial_i]; the LAST failure's message surfaces (Node's
   * autoSelectFamily aggregate is the documented divergence) */
  bool lookup_wait;
  /* a deferred dial (the http agent's maxSockets queue): registered and
   * "connecting" (writes buffer), the actual dial starts on
   * scr_net_sock_dial_start */
  bool dial_deferred;
  ScrStr **dial_ips;
  size_t dial_n, dial_i;
  /* a host name the dial resolves first (+1; NULL for IP literals) */
  ScrStr *dial_host;
  /* the host a client dial was given, Node's socket._host (+1; NULL on
   * server sockets): tls.connect({ socket }) verifies against it */
  ScrStr *host_name;
  /* the in-flight dial chain's LAST failure — surfaced (moved into
   * pending_err) only when the list exhausts; a later success drops it */
  ScrStr *dial_err;
  /* dial_err's code when its message does not name one (ERR_IP_BLOCKED) */
  const char *dial_err_code;
  /* a dial that is not the TCP sockaddr path (the Unix-socket connect):
   * scr_net_sock_dial_peer hands the dial to it; unix_path is its target */
  void (*dial_hook)(ScrNetSocket *s);
  ScrStr *unix_path;
  /* 'lookup' listeners and the resolutions waiting to reach them (the
   * lookup unit's records; see scr_net_lookup_ops) */
  ScrNetLs lookup_ls;
  /* Node's happy-eyeballs attempt events ('connectionAttempt',
   * 'connectionAttemptFailed', 'connectionAttemptTimeout') — dyn
   * listeners, as the 'lookup' ones — and the autoSelectFamily state they
   * report: the effective flag (the process-wide default when the connect
   * does not set it), the attempted-address list (+1 while the property is
   * present), the in-flight attempt the timeout names, its budget, and the
   * timer running while more addresses remain. */
  ScrNetLs attempt_ls, attempt_fail_ls, attempt_timeout_ls;
  ScrDyn *attempted;
  bool autosel;
  bool attempt_armed;
  ScrNetAttemptTimer attempt_timer;
  char attempt_ip[64];
  int attempt_family;
  double attempt_ms;
  ScrNetAttemptEv *attempt_evs;
  /* setTypeOfService's value (Node's kSetTOS): cached for the
   * getsockopt-less moments, applied once a handle exists. */
  bool tos_set;
  double tos;
  /* setKeepAlive's state (Node's kSetKeepAlive*): cached the same way, the
   * delays and the interval in whole seconds and 0 for a knob the program
   * never set. */
  bool ka_set, ka_enable;
  int ka_delay_s, ka_interval_s, ka_count;
  struct ScrNetLookupEv *lookup_evs;
  ScrNetLs data_ls, end_ls, close_ls, err_ls, conn_ls, timeout_ls, readable_ls;
  /* Writable backpressure: a user write answered false (the bytes it left
   * unsent reached SCR_NET_WRITE_HWM), so 'drain' fires once the write
   * buffer empties */
  ScrNetLs drain_ls;
  bool need_drain;
  /* Flow control (pause()/resume()): user_paused holds reads OFF even
   * with consumers (kernel/TCP backpressure is the buffer); flowing
   * counts as a consumer even with no 'data' listener
   * (resume()'s flow-and-discard drain, how Node reaches 'end' on an
   * unconsumed stream). resume() clears user_paused and sets flowing. */
  bool user_paused;
  bool flowing;
  /* scr_net_sock_hold: a protocol consumer (an HTTP/1 server request
   * holding unread body bytes) stops reads without touching the user's
   * pause state */
  bool hold;
  /* EOF arrived while the socket buffered for a consumer it does not have
   * yet: 'end' waits until one drains the buffer (Node's readable state) */
  bool eof_pending;
  /* destroySoon(): end() now, destroy once the FIN actually went out */
  bool destroy_on_finish;
  /* socket.bytesWritten: every byte accepted by the write paths (user
   * writes, protocol heads, pipe deliveries — plaintext on TLS sockets) */
  size_t bytes_written;
  /* The prefix of bytes_written the kernel has actually taken: a protocol
   * that finishes one message at a time (HTTP/1 responses) compares this
   * against the offset its own last byte had when accepted. */
  size_t bytes_flushed;
  /* end(callback)/write(chunk, callback): 'finish'-shaped callbacks fire
   * from the SWEEP (never the registering stack — Node defers them too).
   * finish_ls waits for the FIN (wr_done); wcb_ls waits for the write
   * buffer to drain (this surface's flush moment). */
  ScrNetLs finish_ls, wcb_ls;
  /* The error of the last user write when the socket's state rejected it
   * (static text, NULL after an accepted write): that write's callback
   * receives it on the next tick. */
  const char *write_err_code, *write_err_msg;
  bool finish_pending; /* wr_done seen: fire finish_ls at the next sweep */
  /* The socket closed before it connected (destroy() while connecting,
   * or a connect that failed): its queued write callbacks receive
   * ERR_SOCKET_CLOSED_BEFORE_CONNECTION. */
  bool closed_before_connect;
  /* Node answers such a write from a once 'close' listener the write
   * itself registers, so the answer runs where the write happened among
   * the application's close listeners: remember how many were registered
   * when the first write queued while connecting. */
  bool wcb_close_armed;
  size_t wcb_close_at;
  /* a connection an HTTP server accepted: its setEncoding throws
   * ERR_HTTP_SOCKET_ENCODING for good. */
  bool http_server_conn;
  ScrNetLs ready_ls;   /* 'ready': right after the client's 'connect' listeners */
  size_t bytes_read;   /* socket.bytesRead: every byte delivered from the peer */
  /* a server whose 'connection' waits for this socket's handshake — the
   * TLS defer target (+1; the socket's own `server` backref stays the
   * ACCEPTING server, which may be the demux wrapper) */
  ScrNetServer *conn_pending;
  /* conn_pending names the handshake's secure list (TLS accept), not the
   * plain 'connection' list of a demux emission. */
  bool conn_pending_secure;
  /* the idle timer (setTimeout): a one-shot poller timer keyed by this
   * socket's pointer, re-armed on every read/write/connect activity —
   * 'timeout' fires once per idle period and never destroys the socket,
   * Node's semantics */
  double timeout_ms;
  bool timeout_ever; /* setTimeout ran: socket.timeout answers the value */
  bool timeout_armed;
  bool timeout_external; /* a protocol layer runs the period on its own timer */
  ScrNetServer *server; /* +1 backref (accepted sockets), NULL for clients */
  /* The server a socket was handed to with emit('connection'): Node keeps it
   * as the TLSSocket's `server` (its 'tlsClientError' fires there), but the
   * socket is NOT that server's counted connection, so this backref never
   * touches its nconns. +1 */
  ScrNetServer *owner_server;
  /* protocol layer (scr_http.c): a C-level reader — counts as a consumer
   * for read-arming; its context BORROWS this socket and is freed with it */
  ScrNetNativeDataFn native_data;
  ScrNetNativeEventFn native_eof;
  ScrNetNativeEventFn native_closed;
  ScrNetNativeEventFn native_timeout;
  ScrNetNativeTimeoutHandledFn native_http_timeout; /* HTTP req/res timeout handled */
  ScrNetNativeEventFn native_write_progress; /* the write buffer moved: a
                                              * protocol layer checks whether
                                              * a waiting message completed */
  ScrNetNativeEventFn native_established; /* client connect completed (the
                                           * h2 session's 'connect' moment;
                                           * fires before conn_ls) */
  ScrNetNativeErrFn native_err; /* true = consumed (the protocol layer owns
                                 * the error story); false falls through to
                                 * this socket's own err_ls */
  bool (*native_idle)(void *); /* HTTP parser: no active request or partial head */
  void *native_ctx;
  void (*native_ctx_free)(void *);
  /* The active reader's own context when it differs from the protocol
   * context above (the WebSocket client keeps the HTTP parser's context
   * registered for teardown while reading frames itself). NULL means the
   * callbacks receive native_ctx. */
  void *native_reader_ctx;
  /* Contexts of readers a protocol takeover replaced (http2.performServerHandshake
   * over an upgrade/CONNECT socket): the stepped-aside reader may still be
   * running when the takeover happens, so they are released with the socket. */
  struct ScrNetRetiredCtx {
    void *ctx;
    void (*free_fn)(void *);
  } *retired;
  size_t nretired, retired_cap;
  /* transport layer (scr_tls.c): reads/writes redirect through the ops
   * once set; writes buffer and readiness drives the handshake until
   * t_est. Sits BELOW the protocol layer — an https socket carries both
   * (the parser in native_*, the TLS engine here). */
  const ScrNetTransportOps *tops;
  void *tctx;
  bool t_est;
  bool t_want_write; /* a handshake send hit EAGAIN: arm the write filter */
  bool in_registry;
  struct ScrNetSocket *prev, *next;
  /* the registry position (registration order) and the sweep work queue
   * slot: 0 outside the queue, SCR_NET_WORK_LATER waiting for the next
   * sweep, otherwise the heap index plus one */
  unsigned long long reg_seq;
  long work_slot;
  /* an HTTP CONNECT tunnel (scr_net_sock_set_tunnel), set from the dial
   * until the proxy answers 200: writes buffer and the transport
   * handshake waits until the tunnel is up */
  struct ScrNetTunnel *tunnel;
  /* new tls.TLSSocket(socket) and tls.connect({ socket }): on the wrapped
   * socket, the socket that took over its connection (+1; end() and
   * destroy() act on it); on that socket, the one it took over (+1; its
   * 'close' fires just before this socket's, as in Node) */
  struct ScrNetSocket *adopted_by;
  struct ScrNetSocket *adopted_from;
  /* A LINKED socket (the block above scr_net_sock_new_linked): no
   * descriptor — its ciphertext side is an inner stream the transport
   * owns, which reports readiness through the scr_net_sock_link_*
   * entries. Everything else runs as for a dialed socket. */
  bool linked;
  /* the inner stream ended: the engine may need a read or two more to
   * answer EOF (a close_notify arrives with the stream's end and the
   * engine reports it on the next call) */
  bool link_eof_seen;
  /* a link kick the transport queued: the sweep steps the handshake or
   * delivers plaintext, with no descriptor readiness coming */
  bool link_kick;
};

/* The CONNECT head still being sent from out_off, and the proxy's
 * response head as it arrives. */
typedef struct ScrNetTunnel {
  char *out;
  size_t out_len, out_off;
  char *in;
  size_t in_len;
  /* bytes a wrapped socket left unsent, which go out before the
   * transport's own; no response head is read */
  bool send_only;
  ScrNetTunnelMsgFn msg_fn; /* the failure message formatter, or NULL */
  void *msg_ctx;
} ScrNetTunnel;

/* The 'lookup' event's half of the runtime, installed by the first
 * 'lookup' registration: programs without a 'lookup' listener never link
 * it, and the hook sites below are a NULL check. */
typedef struct ScrNetLookupOps {
  /* a host name resolved (ip/family) or failed (err_msg, ip NULL) */
  void (*record)(ScrNetSocket *s, const char *host, size_t host_len, const char *ip, int family,
                 const char *err_msg);
  void (*flush)(ScrNetSocket *s); /* deliver the recorded resolutions */
  void (*free)(ScrNetSocket *s);
} ScrNetLookupOps;
/* Not static: the compiler must not resolve the calls through it to the
 * one implementation, which would link that half into every program. */
extern SCR_TL const ScrNetLookupOps *scr_net_lookup_ops;
SCR_TL const ScrNetLookupOps *scr_net_lookup_ops = NULL;

static void scr_net_tunnel_free(ScrNetTunnel *t) {
  if (t == NULL) return;
  free(t->out);
  free(t->in);
  free(t);
}

#ifdef SCR_RC_AUDIT
static SCR_TL long scr_net_live = 0;
long scr_net_live_count(void) { return scr_net_live; }
#endif

static SCR_TL ScrNetServer *scr_net_servers = NULL; /* registry: +1 each, tail-appended */
/* the socket registry: +1 each, tail-appended; prev/next and the last
 * pointer make registering and unregistering constant-time */
static SCR_TL ScrNetSocket *scr_net_socks = NULL;
static SCR_TL ScrNetSocket *scr_net_socks_last = NULL;
static SCR_TL ScrPoller *scr_net_poller = NULL;

/* ── RC ──────────────────────────────────────────────────────────────── */

static void scr_net_close_fd_raw(int fd); /* forget-then-close, defined below */

/* The listen() call's context: the server's 'listening', 'connection'
 * and 'error' events run in it. */
static void scr_net_server_capture_listen(ScrNetServer *s) {
  scr_als_ctx_release(s->listen_ctx);
  s->listen_ctx = scr_als_capture();
}

ScrNetServer *scr_net_server_retain(ScrNetServer *s) {
  if (s->rc != SIZE_MAX) s->rc++;
  return s;
}

void scr_net_server_release(ScrNetServer *s) {
  if (!s || s->rc == SIZE_MAX) return;
  if (--s->rc == 0) {
    if (s->native_ctx_free) s->native_ctx_free(s->native_ctx);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->secure_conn_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->listening_cbs);
    scr_net_ls_drop(&s->timeout_ls);
    scr_net_ls_drop(&s->drop_ls);
    scr_net_ls_drop(&s->new_listener_ls);
    scr_net_ls_drop(&s->inert_ls);
    scr_net_ls_drop(&s->client_error_ls);
    scr_als_ctx_release(s->listen_ctx);
    scr_als_ctx_release(s->close_ctx);
    scr_closure_release(s->close_override);
    scr_dyn_release(s->abort_dispose);
    for (size_t i = 0; i < 5; i++) scr_dyn_release(s->http_timeout_dyn[i]);
    scr_dyn_release(s->drop_max_connection);
    scr_dyn_release(s->opts_block_list);
    scr_dyn_release(s->max_headers_count);
    scr_dyn_release(s->max_requests_per_socket);
    scr_str_release(s->bound_host);
    scr_str_release(s->pending_err);
    scr_error_release(s->listen_err);
    scr_str_release(s->unix_path);
    if (s->fd >= 0) scr_net_close_fd_raw(s->fd);
#ifdef SCR_RC_AUDIT
    scr_net_live--;
#endif
    scr_weak_dispose_inline(s); /* weak collections keyed by this socket or server */
    free(s);
  }
}

void *scr_net_server_retain_v(void *p) { return scr_net_server_retain((ScrNetServer *)p); }
void scr_net_server_release_v(void *p) { scr_net_server_release((ScrNetServer *)p); }

ScrNetSocket *scr_net_sock_retain(ScrNetSocket *s) {
  if (s->rc != SIZE_MAX) s->rc++;
  return s;
}

void scr_net_sock_release(ScrNetSocket *s) {
  if (!s || s->rc == SIZE_MAX) return;
  if (--s->rc == 0) {
    if (s->native_ctx_free) s->native_ctx_free(s->native_ctx);
    for (size_t i = 0; i < s->nretired; i++) s->retired[i].free_fn(s->retired[i].ctx);
    free(s->retired);
    if (s->tops && s->tops->free) s->tops->free(s->tctx);
    scr_net_ls_drop(&s->data_ls);
    scr_net_ls_drop(&s->end_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->timeout_ls);
    scr_net_ls_drop(&s->readable_ls);
    scr_net_ls_drop(&s->drain_ls);
    scr_net_ls_drop(&s->finish_ls);
    scr_net_ls_drop(&s->wcb_ls);
    scr_net_ls_drop(&s->ready_ls);
    scr_als_ctx_release(s->als);
    scr_als_ctx_release(s->end_ctx);
    scr_str_release(s->pending_err);
    scr_dyn_release(s->pending_err_obj);
    scr_str_release(s->encoding);
    scr_str_release(s->remote_cache);
    for (size_t i = 0; i < s->dial_n; i++) scr_str_release(s->dial_ips[i]);
    free(s->dial_ips);
    scr_str_release(s->dial_err);
    scr_str_release(s->dial_host);
    scr_str_release(s->host_name);
    scr_str_release(s->unix_path);
    scr_net_ls_drop(&s->lookup_ls);
    if (s->lookup_evs != NULL) scr_net_lookup_ops->free(s);
    scr_net_ls_drop(&s->attempt_ls);
    scr_net_ls_drop(&s->attempt_fail_ls);
    scr_net_ls_drop(&s->attempt_timeout_ls);
    if (s->attempt_armed && scr_net_poller != NULL)
      scrp_timer_cancel(scr_net_poller, &s->attempt_timer);
    while (s->attempt_evs != NULL) {
      ScrNetAttemptEv *ev = s->attempt_evs;
      s->attempt_evs = ev->next;
      scr_str_release(ev->ip);
      scr_str_release(ev->err);
      free(ev);
    }
    scr_dyn_release(s->attempted);
    scr_dyn_release(s->block_list);
    scr_dyn_release(s->abort_dispose);
    scr_net_tunnel_free(s->tunnel);
    free(s->wbuf);
    free(s->wq);
    free(s->rbuf);
    if (s->pipe_dst) scr_net_sock_release(s->pipe_dst);
    if (s->conn_pending) scr_net_server_release(s->conn_pending);
    if (s->server) scr_net_server_release(s->server);
    if (s->adopted_by) scr_net_sock_release(s->adopted_by);
    if (s->adopted_from) scr_net_sock_release(s->adopted_from);
    if (s->fd >= 0) scr_net_close_fd_raw(s->fd);
#ifdef SCR_RC_AUDIT
    scr_net_live--;
#endif
    scr_weak_dispose_inline(s); /* weak collections keyed by this socket or server */
    free(s);
  }
}

void *scr_net_sock_retain_v(void *p) { return scr_net_sock_retain((ScrNetSocket *)p); }
void scr_net_sock_release_v(void *p) { scr_net_sock_release((ScrNetSocket *)p); }

enum {
  SCR_NET_DC_CLIENT_SOCKET,
  SCR_NET_DC_SERVER_SOCKET,
  SCR_NET_DC_LISTEN_START,
  SCR_NET_DC_LISTEN_END,
  SCR_NET_DC_LISTEN_ERROR,
  SCR_NET_DC_CHANNELS,
};

static const char *const scr_net_dc_names[SCR_NET_DC_CHANNELS] = {
  "net.client.socket",
  "net.server.socket",
  "tracing:net.server.listen:asyncStart",
  "tracing:net.server.listen:asyncEnd",
  "tracing:net.server.listen:error",
};

/* The channels these events publish to, resolved once: scr_dc keeps the
 * registry and answers a handle per name, so the cache holds the handle
 * rather than a second registry of its own. */
static SCR_TL bool scr_net_dc_resolved[SCR_NET_DC_CHANNELS];
static SCR_TL double scr_net_dc_handles[SCR_NET_DC_CHANNELS];

/* node:diagnostics_channel is an optional unit: a program that never opens a
 * channel does not link it, so these entry points are weak and the net
 * channels stay silent there. */
#pragma weak scr_dc_channel
#pragma weak scr_dc_has_subscribers
#pragma weak scr_dc_publish

/* The name as the dyn string scr_dc's entry points take (+1). */
static ScrDyn *scr_net_dc_name(int index) {
  const char *text = scr_net_dc_names[index];
  ScrStr *name = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(name); /* retains the string */
  scr_str_release(name);
  return value;
}

static double scr_net_dc_handle(int index) {
  if ((void *)scr_dc_channel == NULL) return NAN;
  if (!scr_net_dc_resolved[index]) {
    ScrDyn *name = scr_net_dc_name(index);
    scr_net_dc_handles[index] = scr_dc_channel(name);
    scr_dyn_release(name);
    scr_net_dc_resolved[index] = true;
  }
  return scr_net_dc_handles[index];
}

static bool scr_net_dc_active(int index) {
  if ((void *)scr_dc_has_subscribers == NULL) return false;
  ScrDyn *name = scr_net_dc_name(index);
  bool active = scr_dc_has_subscribers(name);
  scr_dyn_release(name);
  return active;
}

static void scr_net_dc_publish(int index, ScrDyn *message) {
  if ((void *)scr_dc_publish == NULL) return;
  scr_dc_publish(scr_net_dc_handle(index), message);
}

/* The socket a channel message carries: the program's own handle. Answers
 * whether a subscriber ran. */
static bool scr_net_dc_socket(int index, ScrNetSocket *s) {
  if (!scr_net_dc_active(index)) return false;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "socket", 6, scr_dyn_new_handle(s, SCR_DYNH_NET_SOCKET));
  scr_net_dc_publish(index, message);
  return true;
}

/* Socket.prototype.connect: once per dial, before the dial starts. Answers
 * whether a subscriber ran, which may have torn the socket down. */
static bool scr_net_dc_client_socket(ScrNetSocket *s) {
  if (s->dc_socket_published) return false;
  s->dc_socket_published = true;
  return scr_net_dc_socket(SCR_NET_DC_CLIENT_SOCKET, s);
}

/* onconnection, after the 'connection' listeners. */
static void scr_net_dc_server_socket(ScrNetSocket *sock) {
  (void)scr_net_dc_socket(SCR_NET_DC_SERVER_SOCKET, sock);
}

/* Server.prototype.listen's asyncStart: the caller's own options object for
 * the object form, Node's synthesized record for the positional ones. */
static void scr_net_dc_listen_start(ScrNetServer *s, const ScrDyn *options) {
  if (!scr_net_dc_active(SCR_NET_DC_LISTEN_START) ||
      false)
    return;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "server", 6, scr_dyn_new_handle(s, SCR_DYNH_NET_SERVER));
  scr_dyn_obj_set(message, "options", 7, scr_dyn_retain((ScrDyn *)options));
  scr_net_dc_publish(SCR_NET_DC_LISTEN_START, message);
}

static void scr_net_dc_listen_start_port(ScrNetServer *s, double port, ScrStr *host) {
  if (!scr_net_dc_active(SCR_NET_DC_LISTEN_START)) return;
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "port", 4, scr_dyn_new_num(port));
  if (host != NULL) scr_dyn_obj_set(options, "host", 4, scr_dyn_new_str(host));
  scr_net_dc_listen_start(s, options);
  scr_dyn_release(options);
}

/* listen("1234"): a numeric string is the port, and normalizeArgs keeps the
 * caller's string as its value. */
static void scr_net_dc_listen_start_path(ScrNetServer *s, ScrStr *path, bool numeric_port) {
  if (!scr_net_dc_active(SCR_NET_DC_LISTEN_START)) return;
  ScrDyn *options = scr_dyn_new_obj();
  if (numeric_port) scr_dyn_obj_set(options, "port", 4, scr_dyn_new_str(path));
  else scr_dyn_obj_set(options, "path", 4, scr_dyn_new_str(path));
  scr_net_dc_listen_start(s, options);
  scr_dyn_release(options);
}

/* The handle listens: ahead of the deferred 'listening' emit. */
static void scr_net_dc_listen_end(ScrNetServer *s) {
  if (!scr_net_dc_active(SCR_NET_DC_LISTEN_END))
    return;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "server", 6, scr_dyn_new_handle(s, SCR_DYNH_NET_SERVER));
  scr_net_dc_publish(SCR_NET_DC_LISTEN_END, message);
}

/* A failed listen: the error object is built here, published, and kept for
 * the deferred 'error' event so both see the same object. */
static void scr_net_dc_listen_error(ScrNetServer *s, ScrStr *msg) {
  if (!scr_net_dc_active(SCR_NET_DC_LISTEN_ERROR) ||
      false)
    return;
  ScrError *err = scr_net_system_error(msg);
  if (err == NULL) return;
  scr_error_release(s->listen_err);
  s->listen_err = err;
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "server", 6, scr_dyn_new_handle(s, SCR_DYNH_NET_SERVER));
  scr_dyn_obj_set(message, "error", 5, scr_dyn_from_error(err));
  scr_net_dc_publish(SCR_NET_DC_LISTEN_ERROR, message);
}

/* ── poller plumbing (the scr_platform.h seam) ───────────────────────── */

static bool scr_net_poller_init(void) {
  if (scr_net_poller != NULL) return true;
  scr_net_poller = scrp_poller_new();
  return scr_net_poller != NULL;
}

static void scr_net_nonblock(int fd) {
#ifdef _WIN32
  u_long one = 1;
  ioctlsocket((SOCKET)fd, FIONBIO, &one);
  /* FD_CLOEXEC's spelling: spawned children must not inherit the socket */
  SetHandleInformation((HANDLE)(SOCKET)fd, HANDLE_FLAG_INHERIT, 0);
#else
  fcntl(fd, F_SETFL, O_NONBLOCK);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
#ifdef SO_NOSIGPIPE
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
#endif
}

/* SO_REUSEADDR on listeners, POSIX only — libuv's exact split. On Unix
 * the flag lets a restarted server rebind its TIME_WAIT port (Node's
 * behavior, so the historical call stands). On Windows the SAME flag
 * means port hijacking: a second bind of an actively-listened port
 * SUCCEEDS and so does its listen(), so EADDRINUSE never surfaces — the
 * net-port-check/net-error-codes fixtures hang waiting for an 'error'
 * that never comes. Winsock's default already permits the TIME_WAIT
 * rebind, so omitting the flag there loses nothing and restores Node's
 * (libuv's) EADDRINUSE. */
static void scr_net_listen_reuseaddr(int fd) {
#ifdef _WIN32
  (void)fd;
#else
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
#endif
}

/* Node/libuv's TCP reuse-port matrix. SO_REUSEPORT is deliberately NOT
 * selected merely because a platform header happens to expose it: macOS's
 * meaning is not the required TCP load-balancing contract, and Windows'
 * SO_REUSEADDR is port hijacking rather than reuse-port support. FreeBSD's
 * ordinary SO_REUSEPORT does not distribute connections, so FreeBSD 12+
 * uses the load-balancing spelling instead. A setsockopt failure is returned
 * to the caller so an unsupported kernel cannot become a singleton without an error. */
static int scr_net_listen_reuseport(int fd) {
  int rc;
#if defined(__FreeBSD__) && defined(__FreeBSD_version) && \
    __FreeBSD_version >= 1200000 && defined(SO_REUSEPORT_LB)
  int one = 1;
  rc = setsockopt(fd, SOL_SOCKET, SO_REUSEPORT_LB, &one, sizeof one);
#elif (defined(__linux__) || defined(_AIX73) || \
       (defined(__DragonFly__) && defined(__DragonFly_version) && __DragonFly_version >= 300600) || \
       (defined(__sun) && !defined(__illumos__) && defined(SO_FLOW_NAME))) && \
      defined(SO_REUSEPORT)
  int one = 1;
  rc = setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof one);
#else
  (void)fd;
  errno = ENOTSUP;
  return -1;
#endif
#if defined(__linux__) && defined(ENOPROTOOPT)
  /* Linux kernels predating 3.9 expose no reuse-port TCP support. Keep
   * Node's stable unsupported result instead of leaking ENOPROTOOPT. */
  if (rc != 0 && errno == ENOPROTOOPT) errno = ENOTSUP;
#endif
  return rc;
}

/* Shared bind setup for both host-less and explicit-interface listeners.
 * SO_REUSEADDR remains first, reuse-port is requested next, and both are
 * complete before bind/listen. The returned errno is the native failure. */
static int scr_net_bind_listen(int fd, const struct sockaddr *sa, socklen_t salen,
                               bool reuse_port, int backlog) {
  scr_net_listen_reuseaddr(fd);
  if (reuse_port && scr_net_listen_reuseport(fd) != 0) return -1;
  scr_net_nonblock(fd);
  int rc = bind(fd, sa, salen);
  if (rc == 0) rc = listen(fd, backlog);
  return rc;
}

/* libuv treats a descriptor whose type it cannot take as an EINVAL: a
 * non-stream or non-socket fd answers "listen EINVAL: invalid argument".
 * These two map what the adopted-fd path can surface. */
static int scr_net_fd_uv_errno(int err) {
  switch (err) {
  case EACCES:
  case EADDRINUSE:
  case EADDRNOTAVAIL:
  case ENOSPC:
  case EPIPE: return err;
  default: return EINVAL;
  }
}

static const char *scr_net_uv_reason(int err) {
  switch (err) {
  case EACCES: return "permission denied";
  case EADDRINUSE: return "address already in use";
  case EPERM: return "operation not permitted";
  case EADDRNOTAVAIL: return "address not available";
  case ENOSPC: return "no space left on device";
  case EPIPE: return "broken pipe";
  default: return "invalid argument";
  }
}

static const char *scr_net_listen_reason(int err, bool explicit_host) {
  if (err == EADDRINUSE) return "address already in use";
#ifdef EADDRNOTAVAIL
  if (explicit_host && err == EADDRNOTAVAIL) return "address not available";
#endif
  if (err == ENOTSUP) return "operation not supported";
#if defined(EOPNOTSUPP) && (!defined(ENOTSUP) || EOPNOTSUPP != ENOTSUP)
  if (err == EOPNOTSUPP) return "operation not supported";
#endif
  return "permission denied";
}

/* write(2) to a socket with SIGPIPE suppressed. macOS sets SO_NOSIGPIPE
 * per fd above (send() path unchanged: write, exactly the historical
 * call); Linux has no SO_NOSIGPIPE — MSG_NOSIGNAL on each send is the
 * per-socket equivalent, turning a closed-peer write into EPIPE for the
 * deferred 'error' sweep instead of process death. */
static ssize_t scr_net_send(int fd, const void *buf, size_t len) {
#if defined(_WIN32)
  /* No SIGPIPE exists on Windows: a closed-peer send fails outright
   * (WSAECONNRESET/WSAESHUTDOWN, mapped) for the deferred 'error' sweep. */
  int n = send((SOCKET)fd, (const char *)buf, len > 0x40000000 ? 0x40000000 : (int)len, 0);
  if (n < 0) scr_w32_seterr();
  return n;
#elif defined(MSG_NOSIGNAL)
  return send(fd, buf, len, MSG_NOSIGNAL);
#else
  return write(fd, buf, len);
#endif
}

/* The idle timer rides the same poller: one-shot, keyed by the socket
 * pointer (kqueue: EVFILT_TIMER ident; epoll: a per-key timerfd), in
 * milliseconds. Re-arming an armed key replaces the deadline. */
static void scr_net_sock_timer_arm(ScrNetSocket *s) {
  if (scr_net_poller == NULL || s->fd < 0 || s->timeout_ms <= 0) return;
  if (s->timeout_external) return;
  (void)scrp_timer_arm(scr_net_poller, s, s->timeout_ms, s);
  s->timeout_armed = true;
}

static void scr_net_sock_timer_cancel(ScrNetSocket *s) {
  if (!s->timeout_armed) return;
  s->timeout_armed = false;
  if (scr_net_poller == NULL) return;
  scrp_timer_cancel(scr_net_poller, s); /* may already have fired */
}

/* Activity: every read/write/connect resets the idle clock (re-arming an
 * existing timer replaces its deadline). */
static void scr_net_sock_touch(ScrNetSocket *s) {
  if (s->timeout_ms > 0 && s->fd >= 0) scr_net_sock_timer_arm(s);
}

/* Drop a watched fd's registrations and close it — forget MUST precede
 * close(2) under epoll (see scr_platform.h; the kqueue forget is a
 * no-op). Every close of a possibly-watched fd in this unit goes through
 * here. */
static void scr_net_close_fd_raw(int fd) {
  if (fd < 0) return;
  if (scr_net_poller != NULL) scrp_forget(scr_net_poller, fd);
  close(fd);
}

/* NULL-poller-safe watch wrappers (the historical scr_net_filter guards);
 * registration failures are ignored exactly as kevent's always were. */
static void scr_net_watch_read(int fd, void *udata, bool on) {
  if (scr_net_poller == NULL) return;
  (void)scrp_watch_read(scr_net_poller, fd, udata, on);
}

static void scr_net_watch_write(int fd, void *udata, bool on) {
  if (scr_net_poller == NULL) return;
  (void)scrp_watch_write(scr_net_poller, fd, udata, on);
}

/* ── registries ──────────────────────────────────────────────────────── */

static void scr_net_server_register(ScrNetServer *s) {
  if (s->in_registry) return;
  s->in_registry = true;
  s->next = NULL;
  ScrNetServer **link = &scr_net_servers;
  while (*link) link = &(*link)->next;
  *link = scr_net_server_retain(s);
}

static void scr_net_server_unregister(ScrNetServer *s) {
  if (!s->in_registry) return;
  ScrNetServer **link = &scr_net_servers;
  while (*link && *link != s) link = &(*link)->next;
  if (*link) {
    *link = s->next;
    s->next = NULL;
    s->in_registry = false;
    scr_net_server_release(s);
  }
}

/* The sweep's work queue: the registered sockets that may have deferred
 * work — bytes buffered for a consumer, write callbacks waiting for the
 * drain, 'finish', an error or 'close'. A socket joins when one of those
 * states may have begun (scr_net_work_add at each site) and leaves when a
 * sweep visit leaves it none, so the sweep and scr_net_flags_pending visit
 * these sockets only rather than the whole registry. The queue is a
 * min-heap on reg_seq, so the sweep visits sockets in registry order. A
 * socket that joins during a sweep at or before the visit position waits
 * in `later` for the next sweep, the pass where a registry walk would
 * reach it. */
#define SCR_NET_WORK_LATER (-1L)

static SCR_TL unsigned long long scr_net_reg_seq = 0;
static SCR_TL ScrNetSocket **scr_net_work = NULL;
static SCR_TL size_t scr_net_work_n = 0, scr_net_work_cap = 0;
static SCR_TL ScrNetSocket **scr_net_work_later = NULL;
static SCR_TL size_t scr_net_work_later_n = 0, scr_net_work_later_cap = 0;
static SCR_TL bool scr_net_sweeping = false;
static SCR_TL unsigned long long scr_net_sweep_pos = 0;
static SCR_TL ScrNetSocket *scr_net_sweep_cur = NULL;

static void scr_net_work_set(size_t i, ScrNetSocket *s) {
  scr_net_work[i] = s;
  s->work_slot = (long)i + 1;
}

static void scr_net_work_up(size_t i) {
  ScrNetSocket *s = scr_net_work[i];
  while (i > 0) {
    size_t parent = (i - 1) / 2;
    if (scr_net_work[parent]->reg_seq <= s->reg_seq) break;
    scr_net_work_set(i, scr_net_work[parent]);
    i = parent;
  }
  scr_net_work_set(i, s);
}

static void scr_net_work_down(size_t i) {
  ScrNetSocket *s = scr_net_work[i];
  for (;;) {
    size_t child = 2 * i + 1;
    if (child >= scr_net_work_n) break;
    if (child + 1 < scr_net_work_n &&
        scr_net_work[child + 1]->reg_seq < scr_net_work[child]->reg_seq) child++;
    if (s->reg_seq <= scr_net_work[child]->reg_seq) break;
    scr_net_work_set(i, scr_net_work[child]);
    i = child;
  }
  scr_net_work_set(i, s);
}

static void scr_net_work_push(ScrNetSocket ***buf, size_t *n, size_t *cap, ScrNetSocket *s) {
  if (*n == *cap) {
    *cap = *cap ? *cap * 2 : 16;
    *buf = realloc(*buf, *cap * sizeof **buf);
    if (!*buf) scr_net_oom();
  }
  (*buf)[(*n)++] = s;
}

/* The queue holds no reference: unregistering a socket removes it. */
static void scr_net_work_add(ScrNetSocket *s) {
  if (s->work_slot != 0 || !s->in_registry || s == scr_net_sweep_cur) return;
  if (scr_net_sweeping && s->reg_seq <= scr_net_sweep_pos) {
    scr_net_work_push(&scr_net_work_later, &scr_net_work_later_n, &scr_net_work_later_cap, s);
    s->work_slot = SCR_NET_WORK_LATER;
    return;
  }
  scr_net_work_push(&scr_net_work, &scr_net_work_n, &scr_net_work_cap, s);
  scr_net_work_up(scr_net_work_n - 1);
}

/* A write callback that queues another callback must yield to the loop: the
 * sweep fires one batch, the next tick re-arms the socket's work. */
static void scr_net_wcb_yield_tick(ScrClosure *cb) {
  ScrNetSocket *s = scr_box_get_ref(cb->caps[0]);
  s->wcb_deferred = false;
  scr_net_work_add(s);
  scr_net_sock_release(s);
}

static void scr_net_sock_defer_wcb(ScrNetSocket *s) {
  if (s->wcb_deferred) return;
  s->wcb_deferred = true;
  ScrClosure *cb = scr_closure_new((void *)&scr_net_wcb_yield_tick, 1);
  cb->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_net_sock_retain(s));
  scr_next_tick(cb);
}

static ScrNetSocket *scr_net_work_pop(void) {
  ScrNetSocket *s = scr_net_work[0];
  s->work_slot = 0;
  if (--scr_net_work_n > 0) {
    scr_net_work_set(0, scr_net_work[scr_net_work_n]);
    scr_net_work_down(0);
  }
  return s;
}

static void scr_net_work_remove(ScrNetSocket *s) {
  if (s->work_slot == SCR_NET_WORK_LATER) {
    for (size_t i = 0; i < scr_net_work_later_n; i++) {
      if (scr_net_work_later[i] == s) {
        scr_net_work_later[i] = scr_net_work_later[--scr_net_work_later_n];
        break;
      }
    }
  } else if (s->work_slot > 0) {
    size_t i = (size_t)(s->work_slot - 1);
    if (i != --scr_net_work_n) {
      ScrNetSocket *moved = scr_net_work[scr_net_work_n];
      scr_net_work_set(i, moved);
      scr_net_work_up(i);
      scr_net_work_down((size_t)(moved->work_slot - 1));
    }
  }
  s->work_slot = 0;
}

static void scr_net_sock_register(ScrNetSocket *s) {
  if (s->in_registry) return;
  s->in_registry = true;
  s->next = NULL;
  s->reg_seq = ++scr_net_reg_seq;
  s->prev = scr_net_socks_last;
  if (scr_net_socks_last) scr_net_socks_last->next = s;
  else scr_net_socks = s;
  scr_net_socks_last = scr_net_sock_retain(s);
  scr_net_work_add(s);
}

#ifdef SCR_RC_AUDIT
/* The registry's links: `s` is reachable from the head, its neighbors
 * point back at it, and the last pointer ends the list. */
static void scr_net_sock_registry_audit(const ScrNetSocket *s) {
  const ScrNetSocket *it = scr_net_socks;
  while (it != NULL && it != s) it = it->next;
  if (it == NULL || (s->prev ? s->prev->next != s : scr_net_socks != s) ||
      (s->next ? s->next->prev != s : scr_net_socks_last != s)) {
    fprintf(stderr, "scr_net: the socket registry's links disagree\n");
    abort();
  }
}
#endif

static void scr_net_sock_unregister(ScrNetSocket *s) {
  if (!s->in_registry) return;
#ifdef SCR_RC_AUDIT
  scr_net_sock_registry_audit(s);
#endif
  if (s->prev) s->prev->next = s->next;
  else scr_net_socks = s->next;
  if (s->next) s->next->prev = s->prev;
  else scr_net_socks_last = s->prev;
  s->prev = s->next = NULL;
  s->in_registry = false;
  scr_net_work_remove(s);
  scr_net_sock_release(s);
}

/* ── socket state machine ────────────────────────────────────────────── */

static ScrNetSocket *scr_net_sock_new(void) {
  ScrNetSocket *s = calloc(1, sizeof *s);
  if (!s) scr_net_oom();
  s->kind = SCR_NET_K_SOCKET;
  s->rc = 1;
  s->fd = -1;
  s->hwm = scr_stream_get_default_hwm(false);
  s->read_ahead = s->hwm >= (double)SIZE_MAX ? SIZE_MAX : (size_t)s->hwm;
  s->adopt_fd = -1;
  s->autosel = scr_net_get_default_autosel();
  s->attempt_ms = scr_net_get_autosel_timeout();
  s->attempt_timer.kind = SCR_NET_K_ATTEMPT;
  s->attempt_timer.s = s;
  s->attempt_family = 4;
  s->als = scr_als_capture();
#ifdef SCR_RC_AUDIT
  scr_net_live++;
#endif
  return s;
}

/* Consumer-driven read arming (the stdin discipline: never read a byte
 * nobody consumes — the socket buffer is the backpressure). */
/* Node's readableHighWaterMark for sockets: with no consumer the stream
 * still reads ahead that far, so a peer's close is seen (the socket's
 * captured read_ahead). */

static void scr_net_sock_update_read(ScrNetSocket *s) {
  /* every consumer and flow change re-arms here: buffered bytes may now
   * have a consumer */
  scr_net_work_add(s);
  bool want = !s->linked && s->fd >= 0 && !s->connecting && !s->rd_eof && !s->hold &&
              ((s->h2_bound && s->native_data == NULL && s->native_eof != NULL) ||
               (!s->user_paused &&
                (s->data_ls.n > 0 || s->pipe_dst != NULL || s->native_data != NULL ||
                 (s->tunnel != NULL && !s->tunnel->send_only) /* the proxy's CONNECT answer */ ||
                 s->flowing /* resume(): flow (and discard sans listeners) */ ||
                 s->readable_ls.n > 0 /* paused-mode consumer: bytes buffer */ ||
                 s->tops != NULL /* a transport is ALWAYS a consumer: the TLS
                                  * layer must process protocol frames (the
                                  * handshake, close_notify, 1.3 tickets)
                                  * even when no app consumer exists, and a
                                  * peer's FIN must reach the teardown —
                                  * decrypted app data buffers like the
                                  * paused-mode path's */ ||
                 s->wr_done /* FIN sent: drain to EOF so the peer's close is
                             * seen even with no consumer — Node resumes a
                             * finished socket the same way */ ||
                 (!s->eof_pending && s->rlen - s->rhead < s->read_ahead)
                 /* no consumer yet: read ahead into the buffer, as Node's
                  * stream does up to its high-water mark */))) &&
              !(s->tunnel != NULL && s->tunnel->send_only);
  if (want && !s->read_armed) {
    scr_net_watch_read(s->fd, s, true);
    s->read_armed = true;
  } else if (!want && s->read_armed) {
    scr_net_watch_read(s->fd, s, false);
    s->read_armed = false;
  }
}

static void scr_net_sock_update_write(ScrNetSocket *s) {
  /* a linked socket has no descriptor readiness: its transport drives the
   * pending writes from the inner stream's own drain (link_writable) */
  if (s->linked) return;
  bool want = s->fd >= 0 &&
              (s->connecting || (s->tunnel != NULL ? s->tunnel->out_off < s->tunnel->out_len
                                              : s->wlen > s->whead || s->t_want_write));
  if (want && !s->write_armed) {
    scr_net_watch_write(s->fd, s, true);
    s->write_armed = true;
  } else if (!want && s->write_armed) {
    scr_net_watch_write(s->fd, s, false);
    s->write_armed = false;
  }
}

/* Close the fd (registrations dropped first — the epoll obligation) and
 * flag the 'close' sweep. */
static void scr_net_sock_close_fd(ScrNetSocket *s) {
  scr_net_sock_timer_cancel(s);
  if (s->fd >= 0) {
    scr_net_close_fd_raw(s->fd);
    s->fd = -1;
    s->read_armed = s->write_armed = false;
  }
  if (!s->close_emitted) s->emit_close = true;
  scr_net_work_add(s);
}

/* The FIN half: called when the write half is ENDING and the buffer just
 * drained (or was empty). Full close once the read half is done too. */
static void scr_net_sock_maybe_finish_write(ScrNetSocket *s) {
  if ((s->fd < 0 && !s->linked) || !s->wr_ending || s->wr_done || s->wlen > s->whead ||
      s->tunnel != NULL)
    return;
  /* a transport says goodbye first (TLS close_notify), best-effort */
  if (s->tops && s->t_est) s->tops->shutdown_write(s->tctx);
  /* a linked socket's FIN is the inner stream's own end(), which the
   * transport's shutdown_write above sent */
  if (!s->linked) shutdown(s->fd, SHUT_WR);
  s->wr_done = true;
  if (s->finish_ls.n > 0) {
    s->finish_pending = true; /* end(cb): the sweep fires it */
    scr_net_work_add(s);
  }
  if (s->destroy_on_finish) {
    /* destroySoon(): the FIN is out — tear down now (Node's 'finish'-then-
     * destroy). The close emits through the ordinary sweep. */
    scr_net_sock_close_fd(s);
    return;
  }
  if (s->rd_eof) scr_net_sock_close_fd(s);
  else scr_net_sock_update_read(s); /* the drain-to-EOF mode arms here */
}

/* The write buffer emptied (or its bytes moved elsewhere): every pending
 * write is complete. */
static void scr_net_sock_wq_clear(ScrNetSocket *s) {
  s->whead = s->wlen = 0;
  s->wq_head = s->wq_n = 0;
  s->wbase = 0;
  s->wpending = 0;
}

/* Completes the pending writes whose last byte the flush has sent. */
static void scr_net_sock_wq_settle(ScrNetSocket *s) {
  size_t sent_to = s->wbase + s->whead;
  while (s->wq_head < s->wq_n && s->wq[s->wq_head].end <= sent_to) {
    s->wpending -= s->wq[s->wq_head].len;
    s->wq_head++;
  }
  if (s->wq_head == s->wq_n) s->wq_head = s->wq_n = 0;
}

/* Append bytes to the write buffer (post-immediate-write remainder, or
 * everything while connecting/buffered). `counted` is the length of the
 * write they belong to, which counts in full until they are sent. */
static void scr_net_sock_buffer(ScrNetSocket *s, const char *data, size_t len, size_t counted) {
  if (len == 0) return;
  /* compact the consumed head first */
  if (s->whead > 0) {
    memmove(s->wbuf, s->wbuf + s->whead, s->wlen - s->whead);
    s->wbase += s->whead;
    s->wlen -= s->whead;
    s->whead = 0;
  }
  if (s->wlen + len > s->wcap) {
    size_t cap = s->wcap ? s->wcap : 4096;
    while (cap < s->wlen + len) cap *= 2;
    s->wbuf = realloc(s->wbuf, cap);
    if (!s->wbuf) scr_net_oom();
    s->wcap = cap;
  }
  memcpy(s->wbuf + s->wlen, data, len);
  s->wlen += len;
  if (s->wq_n == s->wq_cap && s->wq_head > 0) {
    /* reclaim the completed writes before growing: a buffer that never
     * empties completes old writes while new ones arrive */
    memmove(s->wq, s->wq + s->wq_head, (s->wq_n - s->wq_head) * sizeof *s->wq);
    s->wq_n -= s->wq_head;
    s->wq_head = 0;
  }
  if (s->wq_n == s->wq_cap) {
    s->wq_cap = s->wq_cap ? s->wq_cap * 2 : 8;
    s->wq = realloc(s->wq, s->wq_cap * sizeof *s->wq);
    if (!s->wq) scr_net_oom();
  }
  s->wq[s->wq_n].end = s->wbase + s->wlen;
  s->wq[s->wq_n].len = counted;
  s->wq_n++;
  s->wpending += counted;
}

/* 'drain' once a false write's bytes are all out: Node's afterWrite emits
 * it when needDrain is set and nothing is pending, unless the stream is
 * ending or destroyed. */
static void scr_net_sock_maybe_drain(ScrNetSocket *s) {
  if (!s->need_drain || s->wlen > s->whead) return;
  if (s->wr_ending || s->close_emitted || s->fd < 0) return;
  s->need_drain = false;
  scr_net_fire0_this(&s->drain_ls, s, SCR_DYNH_NET_SOCKET);
}

static void scr_net_sock_write_raw(ScrNetSocket *s, const char *data, size_t len);

/* The write half takes writes: not ending or closed, and connected,
 * connecting, or waiting to dial (the agent's deferred dial, the caller
 * lookup), which buffers them until the connection is established. A dial
 * that has already failed (the failure and its close wait for the sweep)
 * still takes writes: Node's socket is still connecting when the error
 * lands, so the write queues and its callback gets
 * ERR_SOCKET_CLOSED_BEFORE_CONNECTION just before the close (an explicit
 * destroy() ends the write half first and keeps answering
 * ERR_STREAM_DESTROYED). */
static bool scr_net_sock_write_open(ScrNetSocket *w) {
  if (w->wr_ending || w->close_emitted) return false;
  return w->fd >= 0 || w->linked || w->dial_deferred || w->lookup_wait ||
         (w->closed_before_connect && !w->wr_done);
}

/* A user write: Writable.write's answer, as Node 24's writeOrBuffer
 * computes it after the socket writes. Each write with bytes still
 * unsent counts in full (wpending, Node's state.length), so the answer is
 * false when the pending writes reach the high-water mark, and needDrain
 * is set. A write the kernel takes at once answers true whatever its
 * size. A write to an ended or closed socket answers false, and so does
 * one whose send fails and closes the socket. */
/* A user write the socket's state rejects, as Node's Socket.write and
 * Writable.write answer it: after the peer's FIN (Node's writeAfterFIN,
 * allowHalfOpen false) EPIPE "This socket has been ended by the other
 * party"; after end() ERR_STREAM_WRITE_AFTER_END; after destroy()
 * ERR_STREAM_DESTROYED. The write's callback receives the error on the
 * next tick. The first two destroy a socket that is not destroyed yet with
 * the error, so 'error' and 'close' follow. */
static void scr_net_sock_write_rejected(ScrNetSocket *w) {
  bool destroy = true;
  if (w->fin_seen && !w->allow_half_open) {
    w->write_err_code = "EPIPE";
    w->write_err_msg = "This socket has been ended by the other party";
  } else if (w->wr_ending) {
    w->write_err_code = "ERR_STREAM_WRITE_AFTER_END";
    w->write_err_msg = "write after end";
  } else {
    w->write_err_code = "ERR_STREAM_DESTROYED";
    w->write_err_msg = "Cannot call write after a stream was destroyed";
    destroy = false;
  }
  if (!destroy || w->fd < 0 || w->close_emitted) return;
  if (!w->pending_err) {
    w->pending_err = scr_str_new(w->write_err_msg, strlen(w->write_err_msg));
    w->pending_code = w->write_err_code;
  }
  w->had_error = true;
  scr_net_sock_close_fd(w);
}

static bool scr_net_sock_user_write(ScrNetSocket *s, const char *data, size_t len) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  w->write_err_code = w->write_err_msg = NULL;
  bool open = scr_net_sock_write_open(w);
  if (!open) {
    scr_net_sock_write_rejected(w);
    return false;
  }
  scr_net_sock_write_raw(s, data, len);
  if (!scr_net_sock_write_open(w)) return false;
  bool ok = w->wpending < w->hwm;
  if (!ok) w->need_drain = true;
  return ok;
}

static void scr_net_sock_append_rbuf(ScrNetSocket *s, const char *data, size_t len);

/* A write failed (EPIPE/ECONNRESET), so the fd is about to close. Drain any
 * bytes the peer already delivered into the kernel receive buffer first
 * (for example an HTTP/2 GOAWAY frame or an early HTTP response) so the sweep
 * delivers them to the protocol layer before the write error and close. */
static void scr_net_sock_drain_before_close(ScrNetSocket *s) {
  if (s->fd < 0 || s->tops != NULL || s->rd_eof || s->user_paused || s->hold) return;
  if (s->data_ls.n == 0 && s->pipe_dst == NULL && s->native_data == NULL && !s->flowing) return;
  for (int i = 0; i < 8; i++) {
    char buf[16384];
    ssize_t n = read(s->fd, buf, sizeof buf);
    if (n <= 0) break;
    s->bytes_read += (size_t)n;
    scr_net_sock_append_rbuf(s, buf, (size_t)n);
  }
}

/* The write path shared by write()/end(data)/pipe delivery. Ignored on a
 * dead or ended write half (Node fires 'error' there; this slice drops —
 * SEMANTICS.md documents the bound). */
static void scr_net_sock_write_raw(ScrNetSocket *s, const char *data, size_t len) {
  if (s->adopted_by != NULL) {
    /* Node writes these bytes to the wire as they are, between the TLS
     * records of the socket that took over (the peer then fails the
     * session). Bytes the kernel cannot take now end that socket. */
    ScrNetSocket *t = s->adopted_by;
    while (len > 0 && t->fd >= 0) {
      ssize_t sent = scr_net_send(t->fd, data, len);
      if (sent < 0 && errno == EINTR) continue;
      if (sent <= 0) {
        scr_net_sock_destroy(t);
        break;
      }
      data += sent;
      len -= (size_t)sent;
    }
    return;
  }
  /* A socket whose dial hasn't STARTED yet (the agent's deferred dial,
   * the caller-lookup wait) has no fd but is logically connecting —
   * bytes buffer and flush at establishment like any mid-connect write.
   * A dial that already failed has no fd either; its writes queue the
   * same way and answer at the close. */
  bool pre_dial = s->fd < 0 &&
                  (s->dial_deferred || s->lookup_wait ||
                   (s->closed_before_connect && !s->wr_done)) &&
                  !s->wr_ending && !s->close_emitted;
  if (!pre_dial && ((s->fd < 0 && !s->linked) || s->wr_ending || s->close_emitted)) return;
  if (len == 0) return;
  s->bytes_written += len; /* accepted bytes (Node counts buffered ones too) */
  if (pre_dial || s->connecting || s->tunnel != NULL || s->wlen > s->whead ||
      (s->tops && !s->t_est)) {
    /* mid-connect and mid-handshake bytes buffer; the flush after
     * 'connect'/establishment sends them */
    if (!s->wcb_close_armed && (s->connecting || pre_dial)) {
      /* Node's _writeGeneric registers a once 'close' listener for a
       * write queued while connecting; remember where it would sit. */
      s->wcb_close_armed = true;
      s->wcb_close_at = s->close_ls.n;
    }
    scr_net_sock_buffer(s, data, len, len);
    scr_net_sock_update_write(s);
    return;
  }
  ssize_t sent = s->tops ? s->tops->xwrite(s->tctx, data, len) : scr_net_send(s->fd, data, len);
  if (sent > 0) {
    scr_net_sock_touch(s);
    s->bytes_flushed += (size_t)sent;
  }
  if (sent < 0) {
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) sent = 0;
    else {
      /* Delivery failure (EPIPE/ECONNRESET): defer to the error sweep. */
      char msg[96];
      snprintf(msg, sizeof msg, "write %s", scr_net_errname(errno));
      if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
      s->had_error = true;
      scr_net_sock_drain_before_close(s);
      scr_net_sock_close_fd(s);
      return;
    }
  }
  if ((size_t)sent < len) {
    scr_net_sock_buffer(s, data + sent, len - (size_t)sent, len);
    scr_net_sock_update_write(s);
  }
}

/* Ordered slices as ONE write (an HTTP head with its body, a chunk with
 * its framing): when the bytes would go out immediately on a plain socket
 * — the state where scr_net_sock_write_raw attempts its syscall — one
 * vectored send carries them all and any unsent tail buffers exactly as
 * write_raw's would. Every other state (connecting, already buffered, a
 * transport, ending/closed) takes write_raw per slice, which buffers or
 * drops identically to consecutive writes. The peer sees the same bytes
 * in the same order; only the segmenting differs (Node writes these
 * pieces with one writev as well). */
void scr_net_sock_writev_native(ScrNetSocket *s, const ScrNetSlice *slices, size_t n) {
#if defined(_WIN32)
  for (size_t i = 0; i < n; i++) scr_net_sock_write_raw(s, slices[i].data, slices[i].len);
#else
  struct iovec iov[8];
  int cnt = 0;
  size_t total = 0;
  bool immediate = n <= 8 && s->fd >= 0 && !s->wr_ending && !s->close_emitted &&
                   !s->connecting && s->tunnel == NULL && s->wlen == s->whead && !s->tops;
  if (immediate) {
    for (size_t i = 0; i < n; i++) {
      if (slices[i].len == 0) continue;
      iov[cnt].iov_base = (void *)slices[i].data;
      iov[cnt++].iov_len = slices[i].len;
      total += slices[i].len;
    }
  }
  if (!immediate || cnt < 2) {
    for (size_t i = 0; i < n; i++) scr_net_sock_write_raw(s, slices[i].data, slices[i].len);
    return;
  }
  s->bytes_written += total; /* accepted bytes, as write_raw counts them */
  struct msghdr msg;
  memset(&msg, 0, sizeof msg);
  msg.msg_iov = iov;
  msg.msg_iovlen = cnt;
#if defined(MSG_NOSIGNAL)
  ssize_t sent = sendmsg(s->fd, &msg, MSG_NOSIGNAL);
#else
  ssize_t sent = sendmsg(s->fd, &msg, 0);
#endif
  if (sent > 0) {
    scr_net_sock_touch(s);
    s->bytes_flushed += (size_t)sent;
  }
  if (sent < 0) {
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) sent = 0;
    else {
      char msg_text[96];
      snprintf(msg_text, sizeof msg_text, "write %s", scr_net_errname(errno));
      if (!s->pending_err) s->pending_err = scr_str_new(msg_text, strlen(msg_text));
      s->had_error = true;
      scr_net_sock_drain_before_close(s);
      scr_net_sock_close_fd(s);
      return;
    }
  }
  if ((size_t)sent < total) {
    size_t skip = (size_t)sent;
    for (int i = 0; i < cnt; i++) {
      size_t len = iov[i].iov_len;
      if (skip >= len) {
        skip -= len;
        continue;
      }
      scr_net_sock_buffer(s, (const char *)iov[i].iov_base + skip, len - skip, len);
      skip = 0;
    }
    scr_net_sock_update_write(s);
  }
#endif
}

/* Flush on write-readiness; drives the FIN when ENDING. */
static void scr_net_sock_flush(ScrNetSocket *s) {
  if (s->tunnel != NULL) return; /* nothing moves until the proxy answers */
  if (s->tops && !s->t_est) return; /* nothing moves until the handshake ends */
  bool progressed = false;
  while ((s->fd >= 0 || s->linked) && s->wlen > s->whead) {
    ssize_t sent = s->tops ? s->tops->xwrite(s->tctx, s->wbuf + s->whead, s->wlen - s->whead)
                           : scr_net_send(s->fd, s->wbuf + s->whead, s->wlen - s->whead);
    if (sent < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        /* bytes went out before the socket filled: a layer waiting on a
         * message's last byte (HTTP/1 responses) must still hear about the
         * progress, or a response whose final byte just went out waits for a
         * flush that may never come */
        if (progressed && s->native_write_progress != NULL)
          s->native_write_progress(s->native_ctx);
        return;
      }
      char msg[96];
      snprintf(msg, sizeof msg, "write %s", scr_net_errname(errno));
      if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
      s->had_error = true;
      scr_net_sock_drain_before_close(s);
      scr_net_sock_close_fd(s);
      return;
    }
    if (sent > 0) {
      scr_net_sock_touch(s);
      progressed = true;
      s->bytes_flushed += (size_t)sent;
    }
    s->whead += (size_t)sent;
    scr_net_sock_wq_settle(s);
  }
  if (s->wlen == s->whead) {
    scr_net_sock_wq_clear(s);
    scr_net_sock_update_write(s);
    scr_net_sock_maybe_finish_write(s);
    /* Node's afterWrite for a write the socket completed later: 'drain'
     * now, unless the write half is ending or the socket is gone */
    scr_net_sock_maybe_drain(s);
  }
  /* the kernel took more bytes: a layer that finishes messages one at a
   * time checks its own offset here (HTTP/1 responses) */
  if (progressed && s->native_write_progress != NULL) s->native_write_progress(s->native_ctx);
}

/* The decoded string of the 'data' emit in progress (borrowed, NULL for a
 * Buffer emit): the string-typed listener adapter answers it. */
static SCR_TL ScrStr *scr_net_chunk_text = NULL;

/* One 'data' emit to the listeners: the chunk as a Buffer, or `text` (the
 * decoded string after setEncoding). Exactly one of chunk and text is
 * non-NULL. */
static void scr_net_sock_fire_data(ScrNetSocket *s, ScrBytes *chunk, ScrStr *text) {
  ScrBytes *empty = NULL;
  if (chunk == NULL) chunk = empty = scr_bytes_new(SCR_BYTES_U8, 0);
  ScrNetL *snap;
  size_t nl = scr_net_ls_snapshot(&s->data_ls, &snap);
  scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
  ScrStr *outer = scr_net_chunk_text;
  scr_net_chunk_text = text;
  scr_dyn_chunk_text(text);
  for (size_t i = 0; i < nl; i++) {
    if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, chunk);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_chunk_text(NULL);
  scr_net_chunk_text = outer;
  scr_dyn_this_pop();
  free(snap);
  scr_bytes_release(empty);
}

/* One decoded 'data' string after setEncoding: the pipe destination
 * writes it, as Node's pipe writes the string chunk (UTF-8), and the
 * 'data' listeners receive it. */
static void scr_net_sock_emit_text(ScrNetSocket *s, ScrStr *text) {
  if (s->pipe_dst) {
    char *owned;
    const char *bytes = scr_str_utf8(text, &owned);
    scr_net_sock_write_raw(s->pipe_dst, bytes, text->len);
    scr_str_utf8_end(owned);
  }
  if (s->data_ls.n > 0) scr_net_sock_fire_data(s, NULL, text);
}

/* EOF: 'end' fires now (directly — Node's poll-phase emit), then the
 * write half ends (allowHalfOpen false), and the fd closes once the FIN
 * is out. 'close' waits for the sweep. */
static void scr_net_sock_eof(ScrNetSocket *s) {
  s->rd_eof = true;
  s->fin_seen = true;
  scr_net_sock_update_read(s);
  if (s->native_eof) {
    s->native_eof(s->native_reader_ctx != NULL ? s->native_reader_ctx : s->native_ctx);
    if (scr_exc_pending()) return;
  }
  if (s->encoding != NULL && (s->data_ls.n > 0 || s->pipe_dst != NULL)) {
    /* the decoder's end(): a held partial sequence is the last 'data',
     * and the pipe destination receives it before its end() */
    ScrStr *tail = scr_strdec_end(s->encoding, s->dec_pending);
    s->dec_pending = 0;
    if (tail->len > 0) scr_net_sock_emit_text(s, tail);
    scr_str_release(tail);
    if (scr_exc_pending()) return;
  }
  if (s->pipe_dst) {
    /* pipe's end-the-destination default */
    ScrNetSocket *dst = s->pipe_dst;
    if (!dst->wr_ending && dst->fd >= 0) {
      dst->wr_ending = true;
      scr_net_sock_maybe_finish_write(dst);
    }
  }
  scr_net_fire0_this(&s->end_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  if (!s->wr_ending && !s->allow_half_open) {
    s->wr_ending = true;
    scr_net_sock_maybe_finish_write(s);
  }
  if (s->wr_done) scr_net_sock_close_fd(s);
}

/* Deliver one arrived chunk to the socket's consumers (the protocol
 * layer, the pipe destination, the 'data' listeners). Returns false when
 * a callback threw (the caller bails; the loop surfaces it). */
static bool scr_net_sock_deliver(ScrNetSocket *s, const char *buf, size_t n) {
  if (s->native_data) {
    s->native_data(s->native_reader_ctx != NULL ? s->native_reader_ctx : s->native_ctx, buf, n);
    if (scr_exc_pending()) return false;
    /* the protocol layer OWNS this chunk exclusively — an upgrade
     * handover inside the call (native reader cleared, 'data' listeners
     * registered) must not re-deliver bytes the parser consumed; the
     * next chunk takes the listener path */
    return true;
  }
  if (s->encoding != NULL && (s->pipe_dst != NULL || s->data_ls.n > 0)) {
    /* the decoder answers the complete characters; a partial sequence
     * waits for the next chunk, and an empty answer emits nothing */
    ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
    chunk->is_buffer = true;
    memcpy(chunk->data, buf, n);
    ScrStr *text = scr_strdec_write(s->encoding, s->dec_pending, chunk);
    s->dec_pending = scr_strdec_next(s->encoding, s->dec_pending, chunk);
    scr_bytes_release(chunk);
    if (text->len > 0) scr_net_sock_emit_text(s, text);
    scr_str_release(text);
    return !scr_exc_pending();
  }
  if (s->pipe_dst) scr_net_sock_write_raw(s->pipe_dst, buf, n);
  if (s->data_ls.n > 0) {
    ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
    chunk->is_buffer = true; /* Node delivers a Buffer */
    memcpy(chunk->data, buf, n);
    scr_net_sock_fire_data(s, chunk, NULL);
    scr_bytes_release(chunk);
    if (scr_exc_pending()) return false;
  }
  return true;
}

/* One readable wake: read until EAGAIN/EOF OR a bounded batch, one 'data'
 * emit per read(2) chunk (Node's chunking is arrival-driven too — only the
 * reassembled bytes are contractual, the stdin stance). The batch bound is
 * the loop's fairness fence: a continuously writing peer can otherwise keep
 * every nonblocking read successful forever and strand timers plus every
 * other fd inside this function. All poller arms are level-triggered, so
 * unread kernel bytes make the socket ready again on the next loop turn.
 * Peeked/unshifted bytes in the receive buffer deliver first — they precede
 * the kernel's in the stream. A TLS socket drains those through the engine's
 * bio instead. */
static void scr_net_sock_append_rbuf(ScrNetSocket *s, const char *data, size_t len);
static void scr_net_sock_transport_pump(ScrNetSocket *s);

static void scr_net_sock_read(ScrNetSocket *s) {
  scr_net_work_add(s); /* a transport may keep plaintext it decrypted */
  size_t reads_left = 32; /* at most 2 MiB with the 64 KiB read buffer */
  if (s->tunnel != NULL) return; /* readiness feeds the tunnel pump instead */
  if (s->tops && !s->t_est) return; /* readiness feeds the handshake pump instead */
  for (;;) {
    if ((s->fd < 0 && !s->linked) || s->user_paused || s->hold) return;
    if (s->h2_bound && s->native_data == NULL && s->native_eof != NULL) return;
    bool flowing = s->data_ls.n > 0 || s->pipe_dst || s->native_data || s->flowing;
    /* buffered (peeked/unshifted) bytes first — they precede the
     * kernel's in the stream; a TLS engine drains them through its bio */
    if (!s->tops && flowing && s->rlen > s->rhead) {
      char buf[65536];
      size_t take = scr_net_sock_take_buffered(s, buf, sizeof buf);
      if (!scr_net_sock_deliver(s, buf, take)) return;
      scr_net_sock_update_read(s);
      continue;
    }
    if (s->rd_eof) return;
    /* No consumer: read ahead into the buffer up to the high-water mark,
     * as Node's stream does, so a peer's close is seen. An ESTABLISHED
     * transport keeps processing protocol frames (close alerts, 1.3
     * tickets) and drops app data, as a finished socket does. */
    bool read_ahead = !flowing && s->readable_ls.n == 0 && !s->wr_done &&
                      !(s->tops != NULL && s->t_est);
    if (read_ahead && (s->tops != NULL || s->eof_pending ||
                       s->rlen - s->rhead >= s->read_ahead)) {
      scr_net_sock_update_read(s);
      return;
    }
    char buf[65536];
    ssize_t n = s->tops ? s->tops->xread(s->tctx, buf, sizeof buf) : read(s->fd, buf, sizeof buf);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) return;
      char msg[96];
      snprintf(msg, sizeof msg, "read %s", scr_net_errname(errno));
      if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
      s->had_error = true;
      scr_net_sock_close_fd(s);
      return;
    }
    if (n == 0) {
      if (read_ahead && s->rlen > s->rhead) {
        /* bytes nobody has read yet: 'end' waits for a consumer to
         * drain them (the next read after the drain sees EOF again) */
        s->eof_pending = true;
        scr_net_sock_update_read(s);
        return;
      }
      /* EOF announces 'readable' first (Node: a read() there answers
       * null — the demux's dead-peer arm), then 'end' and the teardown */
      scr_net_fire0_this(&s->readable_ls, s, SCR_DYNH_NET_SOCKET);
      if (scr_exc_pending()) return;
      scr_net_sock_eof(s);
      return;
    }
    scr_net_sock_touch(s);
    s->bytes_read += (size_t)n;
    if (flowing) {
      if (!scr_net_sock_deliver(s, buf, (size_t)n)) return;
    } else if (read_ahead) {
      scr_net_sock_append_rbuf(s, buf, (size_t)n);
    } else if (s->readable_ls.n == 0) {
      /* the drain-to-EOF modes (wr_done, or an established transport
       * with no consumer): bytes arriving with nobody listening drop —
       * Node's resumed-but-unconsumed stream for the FIN-sent arm; for
       * the transport arm the peer would have to send app data at a
       * handler-less server for the difference to observe */
    } else {
      /* paused mode ('readable' consumers only): buffer and announce —
       * the listener consumes via read()/unshift */
      scr_net_sock_append_rbuf(s, buf, (size_t)n);
      scr_net_fire0_this(&s->readable_ls, s, SCR_DYNH_NET_SOCKET);
      if (scr_exc_pending()) return;
      if (s->tops && !s->t_est) {
        /* the listener routed this socket into a TLS server: the peeked
         * bytes now belong to the engine, and the poller may never signal
         * again if the whole flight is already buffered — pump NOW */
        scr_net_sock_transport_pump(s);
        return;
      }
    }
    scr_net_sock_update_read(s); /* a once-listener may have been the last consumer */
    if (--reads_left == 0) return;
    /* A short read drained the kernel buffer: return to the poller instead
     * of paying a read() that answers EAGAIN (libuv's UV_HANDLE_READ_PARTIAL
     * rule — the level-triggered poller reports any later bytes or EOF).
     * Transports keep draining: their engine may hold decrypted bytes the
     * fd no longer signals. */
    if (!s->tops && (size_t)n < sizeof buf) return;
  }
}

static void scr_net_sock_transport_pump(ScrNetSocket *s);

static void scr_net_sock_dial_next(ScrNetSocket *s);
static void scr_net_sock_connected(ScrNetSocket *s);
static void scr_net_sock_tunnel_pump(ScrNetSocket *s);
static void scr_net_sock_apply_tos(ScrNetSocket *s);
static void scr_net_keepalive_apply(ScrNetSocket *s);
static void scr_net_attempt_queue(ScrNetSocket *s, int which, const char *ip, int family,
                                  const char *err);
static void scr_net_attempt_fire(ScrNetSocket *s);
static void scr_net_attempt_cancel(ScrNetSocket *s);
/* connect({ keepAlive, typeOfService }) and connect({ blockList }) reach
 * their setters, which live with the socket-option and BlockList units
 * further down. */
void scr_net_sock_set_keepalive(ScrNetSocket *s, bool enable, double delay_ms);
ScrNetSocket *scr_net_sock_set_tos(ScrNetSocket *s, double tos);
bool scr_net_is_block_list(const ScrDyn *v);
/* the dial's blockList filter (defined beside the BlockList unit) */
static bool scr_net_sock_ip_blocked(ScrNetSocket *s, const char *ip, int family);
/* the dial's local-address bind (defined with the address chain) */
static int scr_net_sock_bind_local(ScrNetSocket *s, int fd, int family, char *err, size_t errcap);
/* the Unix/Windows-pipe listener (defined with the listen path entry);
 * answers the errno of a chmod that failed after a successful bind, which
 * Node throws as 'uv_pipe_chmod', and 0 otherwise */
static int scr_net_listen_path_impl(ScrNetServer *s, ScrStr *path, int backlog, ScrClosure *cb,
                                    bool readable_all, bool writable_all, bool dc);
#ifndef _WIN32
/* the post-bind chmod failure, thrown as Node's 'uv_pipe_chmod' error */
static void scr_net_throw_pipe_chmod(int err);
#endif
/* libuv's spelling of an errno for the adopted-fd listen path */
static int scr_net_fd_uv_errno(int err);
static const char *scr_net_uv_reason(int err);

/* Connect completion (write-readiness while connecting). */
static void scr_net_sock_connect_done(ScrNetSocket *s) {
  int err = 0;
  socklen_t len = sizeof err;
  if (getsockopt(s->fd, SOL_SOCKET, SO_ERROR, &err, &len) != 0) err = errno;
  s->connecting = false;
  scr_net_attempt_cancel(s);
  if (err == 0) s->closed_before_connect = false; /* a socket that connects again after a failure */
  if (err != 0 && s->dial_i < s->dial_n) {
    /* a caller-lookup dial with addresses left: record the failure
     * (last-wins, surfaced only on exhaustion) and retry QUIETLY — no
     * 'error'/'close' until the list runs out */
    char msg[128];
    snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(err), s->peer_ip,
             s->peer_port);
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_new(msg, strlen(msg));
    s->dial_err_code = NULL;
    scr_net_attempt_queue(s, SCR_NET_ATTEMPT_FAILED, s->peer_ip, s->attempt_family, msg);
    scr_net_close_fd_raw(s->fd); /* registrations dropped, then the fd */
    s->fd = -1;
    s->read_armed = s->write_armed = false;
    scr_net_sock_dial_next(s);
    return;
  }
  if (err != 0) {
    s->closed_before_connect = true;
    char msg[128];
    snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(err), s->peer_ip,
             s->peer_port);
    scr_net_attempt_queue(s, SCR_NET_ATTEMPT_FAILED, s->peer_ip, s->attempt_family, msg);
    if (s->dial_n > 0) {
      /* the dial chain's LAST address failed asynchronously */
      scr_str_release(s->dial_err);
      s->dial_err = NULL;
      s->dial_err_code = NULL;
      if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    } else if (!s->pending_err) {
      s->pending_err = scr_str_new(msg, strlen(msg));
    }
    s->had_error = true;
    scr_net_sock_close_fd(s);
    return;
  }
  if (s->dial_err) {
    /* an earlier address failed but THIS one connected: the recorded
     * failure never surfaces */
    scr_str_release(s->dial_err);
    s->dial_err = NULL;
    s->dial_err_code = NULL;
  }
  scr_net_sock_apply_tos(s); /* Node's afterConnect re-applies a cached TOS */
  if (s->ka_set) scr_net_keepalive_apply(s); /* and a cached setKeepAlive */
  if (s->tunnel != NULL) {
    /* TCP to the proxy is up: the CONNECT exchange runs first */
    scr_net_sock_touch(s);
    scr_net_sock_tunnel_pump(s);
    return;
  }
  scr_net_sock_connected(s);
}

/* The connection is usable (TCP up, and the proxy tunnel when there is
 * one): the transport handshake starts, or 'connect' fires and buffered
 * writes flush. */
static void scr_net_sock_connected(ScrNetSocket *s) {
  if (s->lookup_evs != NULL) {
    scr_net_lookup_ops->flush(s);
    if (scr_exc_pending()) return;
  }
  if (s->attempt_evs != NULL) {
    scr_net_attempt_fire(s);
    if (scr_exc_pending()) return;
  }
  scr_net_sock_update_write(s); /* keeps the filter iff bytes are buffered */
  scr_net_sock_update_read(s);
  scr_net_sock_touch(s);
  if (s->tops && !s->t_est) {
    /* TCP is up; the TLS handshake starts now. 'connect' listeners wait
     * for establishment (they registered as secureConnect) and buffered
     * bytes flush there too. */
    scr_net_sock_transport_pump(s);
    return;
  }
  if (s->native_established) {
    s->native_established(s->native_ctx);
    if (scr_exc_pending()) return;
  }
  scr_net_fire0_this(&s->ready_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  scr_net_sock_flush(s);
}

/* Fails a tunnel being set up: the message is the socket's 'error'. */
static void scr_net_sock_tunnel_fail(ScrNetSocket *s, const char *msg) {
  if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
  s->had_error = true;
  scr_net_sock_close_fd(s);
}

int scr_net_tunnel_status(const char *head, size_t len) {
  if (len >= 12 && memcmp(head, "HTTP/1.", 7) == 0 && head[8] == ' ' &&
      isdigit((unsigned char)head[9]) && isdigit((unsigned char)head[10]) &&
      isdigit((unsigned char)head[11])) {
    return (head[9] - '0') * 100 + (head[10] - '0') * 10 + (head[11] - '0');
  }
  return -1;
}

void scr_net_tunnel_failure(int status, char *msg, size_t cap) {
  if (status < 0) {
    /* llhttp's message for a response that does not start with a status line */
    snprintf(msg, cap, "Response does not match the HTTP/1.1 protocol (Expected HTTP/, RTSP/ or ICE/)");
  } else {
    snprintf(msg, cap, "Proxy response (%d) !== 200 when HTTP Tunneling", status);
  }
}

/* The proxy's response head is at most this long. */
#define SCR_NET_TUNNEL_HEAD_MAX 16384u

/* Drives the CONNECT exchange off readiness: sends the request head,
 * then reads the proxy's response head. A 200 status makes the
 * connection usable (bytes after the head belong to the tunnel); any
 * other status fails the socket with undici's message. */
static void scr_net_sock_tunnel_pump(ScrNetSocket *s) {
  ScrNetTunnel *t = s->tunnel;
  while (s->fd >= 0 && t->out_off < t->out_len) {
    ssize_t sent =
        scr_net_send(s->fd, t->out + t->out_off, t->out_len - t->out_off);
    if (sent < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      char msg[96];
      snprintf(msg, sizeof msg, "write %s", scr_net_errname(errno));
      scr_net_sock_tunnel_fail(s, msg);
      return;
    }
    t->out_off += (size_t)sent;
  }
  scr_net_sock_update_write(s);
  if (s->fd < 0 || t->out_off < t->out_len) return;
  if (t->send_only) {
    scr_net_tunnel_free(t);
    s->tunnel = NULL;
    scr_net_sock_connected(s);
    return;
  }
  for (;;) {
    char buf[4096];
    ssize_t n = read(s->fd, buf, sizeof buf);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        scr_net_sock_update_read(s);
        return;
      }
      char msg[96];
      snprintf(msg, sizeof msg, "read %s", scr_net_errname(errno));
      scr_net_sock_tunnel_fail(s, msg);
      return;
    }
    if (n == 0) {
      scr_net_sock_tunnel_fail(s, "socket hang up");
      return;
    }
    if (t->in_len + (size_t)n > SCR_NET_TUNNEL_HEAD_MAX) {
      scr_net_sock_tunnel_fail(s, "Proxy response head is too large");
      return;
    }
    char *grown = realloc(t->in, t->in_len + (size_t)n);
    if (!grown) scr_net_oom();
    t->in = grown;
    memcpy(t->in + t->in_len, buf, (size_t)n);
    t->in_len += (size_t)n;
    size_t end = 0;
    for (size_t i = 3; i < t->in_len; i++) {
      if (memcmp(t->in + i - 3, "\r\n\r\n", 4) == 0) {
        end = i + 1;
        break;
      }
    }
    if (end == 0) continue;
    int status = scr_net_tunnel_status(t->in, end);
    if (status != 200) {
      char msg[512];
      if (t->msg_fn != NULL)
        t->msg_fn(t->msg_ctx, status, t->in, end, msg, sizeof msg);
      else
        scr_net_tunnel_failure(status, msg, sizeof msg);
      scr_net_sock_tunnel_fail(s, msg);
      return;
    }
    scr_net_sock_append_rbuf(s, t->in + end, t->in_len - end);
    scr_net_tunnel_free(t);
    s->tunnel = NULL;
    scr_net_sock_touch(s);
    scr_net_sock_connected(s);
    return;
  }
}

/* Drive the transport handshake off readiness until it settles. On
 * establishment: the protocol layer attaches (https' parser), a
 * deferred server 'connection' fires ('secureConnection' timing), the
 * socket's own 'connect' listeners fire (the client's secureConnect),
 * buffered writes flush, and any plaintext that rode in with the final
 * handshake flight delivers. Failure already tore the socket down via
 * scr_net_sock_transport_error. */
static void scr_net_sock_transport_pump(ScrNetSocket *s) {
  if (!s->tops || s->t_est || (s->fd < 0 && !s->linked) || s->connecting || s->tunnel != NULL)
    return;
  int r = s->tops->handshake(s->tctx);
  if (r == 0) {
    scr_net_sock_update_read(s);
    scr_net_sock_update_write(s);
    return;
  }
  if (r < 0) return; /* the transport reported the failure */
  s->t_est = true;
  scr_net_sock_touch(s);
  if (s->tops->on_established) {
    s->tops->on_established(s->tctx);
    if (scr_exc_pending()) return;
  }
  if (s->conn_pending) {
    /* the deferred 'connection' ('secureConnection' timing): the target
     * is the server this socket was routed INTO — the accepting server
     * for a plain TLS accept, the emit('connection') target after a
     * demux */
    ScrNetServer *target = s->conn_pending;
    bool secure_list = s->conn_pending_secure;
    s->conn_pending = NULL;
    s->conn_pending_secure = false;
    if (!target->close_emitted) {
      ScrNetLs *list = secure_list ? &target->secure_conn_ls : &target->conn_ls;
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(list, &snap);
      scr_dyn_this_push(target, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(s));
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
    }
    scr_net_server_release(target);
    if (scr_exc_pending()) return;
  }
  if (s->native_established) {
    s->native_established(s->native_ctx);
    if (scr_exc_pending()) return;
  }
  scr_net_fire0_this(&s->conn_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  scr_net_fire0_this(&s->ready_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  if (s->tops->after_established) {
    s->tops->after_established(s->tctx);
    if (scr_exc_pending()) return;
  }
  scr_net_sock_flush(s);
  scr_net_sock_update_read(s);
  scr_net_sock_update_write(s);
  scr_net_sock_read(s); /* plaintext buffered inside the engine, if any */
}

/* ── linked sockets (TLS over an arbitrary Duplex) ─────────────────────
 * The block atop scr_net.h states the contract: no descriptor, and the
 * transport (TLS) reports the inner stream's readiness here. Registration
 * is the dialed socket's, so every sweep, 'close' and settle arm runs
 * unchanged. */
ScrNetSocket *scr_net_sock_new_linked(void) {
  ScrNetSocket *s = scr_net_sock_new();
  s->linked = true;
  scr_net_sock_register(s);
  return s;
}

bool scr_net_sock_is_linked(const ScrNetSocket *s) { return s != NULL && s->linked; }

void scr_net_sock_link_start(ScrNetSocket *s) {
  if (s == NULL || s->close_emitted) return;
  /* Node starts a wrapped socket's handshake off the constructing stack:
   * the sweep runs it one turn later. */
  s->link_kick = true;
  scr_net_work_add(s);
}

/* Ciphertext is in the engine's hands (the transport queued it itself):
 * step the handshake, or deliver decrypted plaintext, in this stack, so
 * the answer is in play before the inner stream's 'data' emit returns. */
/* One service pass over a linked socket: step the handshake, or deliver the
 * decrypted plaintext, and then let the transport drain whatever the pass
 * unlocked (a TLS 1.3 write parks until the peer's post-handshake records
 * arrive, and no descriptor readiness is coming). */
static void scr_net_sock_link_service(ScrNetSocket *s) {
  if (s->close_emitted) return;
  scr_net_sock_touch(s);
  if (s->tops != NULL && !s->t_est) {
    scr_net_sock_transport_pump(s);
  } else {
    scr_net_sock_read(s);
    /* the inner stream ended: the engine answers the pending EOF on the
     * call after the one that consumed the final record */
    if (s->link_eof_seen && !s->rd_eof && !scr_exc_pending()) {
      for (int i = 0; i < 4 && !s->rd_eof && !scr_exc_pending(); i++) scr_net_sock_read(s);
    }
  }
  /* Bytes that arrived may unlock plaintext the engine parked (a TLS 1.3
   * write asks for the peer's post-handshake records first): let the
   * transport drain what it holds and retry the socket's buffer, since no
   * descriptor readiness is coming. */
  if (scr_exc_pending() || s->close_emitted || s->tops == NULL || !s->t_est) return;
  if (s->tops->drain != NULL) s->tops->drain(s->tctx);
  if (!scr_exc_pending() && !s->close_emitted && s->wlen > s->whead) scr_net_sock_flush(s);
}

/* The transport received bytes: run the pass now, in this stack. */
void scr_net_sock_link_kick(ScrNetSocket *s) {
  if (s == NULL) return;
  scr_net_sock_link_service(s);
}

/* The transport received bytes and the pass can wait a turn: Node's stream
 * delivers the peer's data in its own tick, so the events of one side land
 * before the other's (a TLS 1.3 client's secureConnect comes before the
 * server's 'secure'), and no engine call nests inside another. */
void scr_net_sock_link_schedule(ScrNetSocket *s) {
  if (s == NULL || s->close_emitted) return;
  s->link_kick = true;
  scr_net_work_add(s);
}

/* The inner stream ended: the next pass reads until the engine reports
 * EOF (Node's 'end' follows the close_notify). */
void scr_net_sock_link_eof(ScrNetSocket *s) {
  if (s == NULL || s->close_emitted) return;
  s->link_eof_seen = true;
  scr_net_sock_link_schedule(s);
}

void scr_net_sock_link_writable(ScrNetSocket *s) {
  if (s == NULL || s->close_emitted) return;
  s->t_want_write = false;
  if (s->tops != NULL && s->tops->drain != NULL) s->tops->drain(s->tctx);
  if (scr_exc_pending() || s->close_emitted) return;
  if (s->tops != NULL && !s->t_est) {
    scr_net_sock_transport_pump(s);
    return;
  }
  scr_net_sock_flush(s);
}

void scr_net_sock_link_failure(ScrNetSocket *s, const char *msg) {
  if (s == NULL || s->close_emitted) return;
  if (msg != NULL && !s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
  s->had_error = true;
  scr_net_sock_close_fd(s);
}

/* ── the server ──────────────────────────────────────────────────────── */

static ScrNetServer *scr_net_server_new(void) {
  ScrNetServer *s = calloc(1, sizeof *s);
  if (!s) scr_net_oom();
  s->kind = SCR_NET_K_SERVER;
  s->rc = 1;
  s->fd = -1;
  s->http_timeouts[0] = 0;      /* timeout */
  s->http_timeouts[1] = 5000;   /* keepAliveTimeout */
  s->http_timeouts[2] = 60000;  /* headersTimeout */
  s->http_timeouts[3] = 300000; /* requestTimeout */
  s->http_timeouts[4] = 1000;   /* keepAliveTimeoutBuffer */
#ifdef SCR_RC_AUDIT
  scr_net_live++;
#endif
  return s;
}

ScrNetServer *scr_net_create_server(ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn) {
  ScrNetServer *s = scr_net_server_new();
  if (handler) scr_net_ls_add(&s->conn_ls, handler, (void *)fn, false);
  return s;
}

static bool scr_net_dyn_truthy(const ScrDyn *v);
static bool scr_net_validate_number_dyn(const ScrDyn *v, const char *name);
static void scr_net_dynh_fire_conn(ScrClosure *cb, ScrNetSocket *sock /* +1 */);

/* A ServerOpts member read the way Node reads a property: an accessor on a
 * boxed record runs with the record as its receiver (the raw own-data
 * lookup the option walks elsewhere use would answer the accessor's
 * function instead of calling it). Owned (+1); NULL when the member is
 * absent or undefined. */
static ScrDyn *scr_net_server_opt_read(const ScrDyn *o, const char *name, size_t len) {
  ScrDyn *v = scr_dyn_obj_read(o, name, len);
  if (v == NULL) return NULL;
  if (v->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(v);
    return NULL;
  }
  return v;
}

/* net.createServer(options[, listener]): Node's ServerOpts read the way
 * its Server constructor reads them — allowHalfOpen, pauseOnConnect,
 * noDelay and keepAlive for their truthiness, keepAliveInitialDelay and
 * highWaterMark as numbers, blockList as a net.BlockList (a falsy member
 * is no list). An options value that is not an object throws Node's
 * ERR_INVALID_ARG_TYPE; null and undefined mean no option set. +1, or
 * NULL with the exception pending. */
ScrNetServer *scr_net_create_server_opts(const ScrDyn *options /*borrowed*/,
                                         ScrClosure *handler /*moves, nullable*/,
                                         ScrNetConnFn fn) {
  const ScrDyn *v = options != NULL ? options : scr_dyn_undefined();
  ScrDyn *owned = v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(v) : NULL;
  const ScrDyn *o = owned != NULL ? owned : v;
  ScrNetServer *s = NULL;
  if (o->kind == SCR_DYN_FUNC) {
    /* Node: a function argument IS the connection listener — the options
     * record is not read, and a listener passed beside it is replaced. */
    s = scr_net_server_new();
    if (handler != NULL) scr_closure_release(handler);
    scr_net_ls_add(&s->conn_ls, scr_dyn_listener_closure_fn(o, (void *)&scr_net_dynh_fire_conn),
                   (void *)&scr_net_dynh_fire_conn, false);
    scr_dyn_release(owned);
    return s;
  }
  if (o->kind == SCR_DYN_UNDEF || o->kind == SCR_DYN_NULL) {
    /* createServer() and createServer(null): the default option set */
  } else if (o->kind != SCR_DYN_OBJ && o->kind != SCR_DYN_ARR) {
    scr_dyn_arg_type_fail("options", "of type object", o);
    goto fail;
  }
  s = scr_net_server_new();
  {
    /* Node reads the option properties off any object it accepts, an array
     * included: a blockList set on an array-backed options value must still
     * drop blocked connections (keys are not skipped by shape). */
    ScrDyn *m = scr_net_server_opt_read(o, "allowHalfOpen", 13);
    s->opts_allow_half_open = m != NULL && scr_net_dyn_truthy(m);
    scr_dyn_release(m);
    if (scr_exc_pending()) goto fail;
    m = scr_net_server_opt_read(o, "pauseOnConnect", 14);
    s->opts_pause_on_connect = m != NULL && scr_net_dyn_truthy(m);
    scr_dyn_release(m);
    if (scr_exc_pending()) goto fail;
    m = scr_net_server_opt_read(o, "keepAlive", 9);
    s->opts_keep_alive = m != NULL && scr_net_dyn_truthy(m);
    scr_dyn_release(m);
    if (scr_exc_pending()) goto fail;
    m = scr_net_server_opt_read(o, "keepAliveInitialDelay", 21);
    if (m != NULL) {
      if (!scr_net_validate_number_dyn(m, "options.keepAliveInitialDelay")) {
        scr_dyn_release(m);
        goto fail;
      }
      s->opts_ka_delay_given = true;
      s->opts_ka_delay_ms = m->v.num < 0 ? 0 : m->v.num;
      scr_dyn_release(m);
    }
    if (scr_exc_pending()) goto fail;
    m = scr_net_server_opt_read(o, "highWaterMark", 13);
    if (m != NULL) {
      if (m->kind != SCR_DYN_NUM) {
        scr_dyn_prop_type_fail("options.highWaterMark", "of type number", m);
        scr_dyn_release(m);
        goto fail;
      }
      s->opts_hwm_set = true;
      s->opts_hwm = m->v.num;
      scr_dyn_release(m);
    }
    if (scr_exc_pending()) goto fail;
    m = scr_net_server_opt_read(o, "blockList", 9);
    if (m != NULL && scr_net_dyn_truthy(m)) {
      if (!scr_net_is_block_list(m)) {
        scr_dyn_prop_type_fail("options.blockList", "an net.BlockList", m);
        scr_dyn_release(m);
        goto fail;
      }
      s->opts_block_list = scr_dyn_retain(m);
    }
    scr_dyn_release(m);
    if (scr_exc_pending()) goto fail;
    /* noDelay: TCP_NODELAY is this runtime's accept default (a documented
     * divergence shared with the dial path) */
  }
  if (handler != NULL) scr_net_ls_add(&s->conn_ls, handler, (void *)fn, false);
  scr_dyn_release(owned);
  return s;
fail:
  scr_dyn_release(owned);
  if (handler != NULL) scr_closure_release(handler);
  if (s != NULL) scr_net_server_release_v(s);
  return NULL;
}

/* listen() on a server that is listening: Node throws
 * ERR_SERVER_ALREADY_LISTEN at the call, so a caller that catches it
 * keeps running (the callback it passed, if any, is never registered). */
static SCR_COLD void scr_net_listen_again(ScrClosure *cb /*moves, nullable*/) {
  if (cb) scr_closure_release(cb);
  static const char msg[] = "Listen method has been called more than once without closing.";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_SERVER_ALREADY_LISTEN");
}

static bool scr_net_server_add_blocked(ScrNetServer *s, const char *event);
static void scr_net_server_listen_bound_adopt_dyn(ScrNetServer *s, const ScrDyn *boundv);
static void scr_net_listen_any_impl(ScrNetServer *s, double port, bool reuse_port, bool ipv6_only,
                                    int backlog);

/* listen(..., callback) adds the callback with once('listening', callback)
 * before it binds, as Node's Server.prototype.listen does: 'newListener'
 * fires first, and a handler that throws abandons the listen. Returns
 * whether the listen goes on; an abandoned listen releases the callback. */
static bool scr_net_listen_add_cb(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/) {
  if (cb == NULL) return true;
  if (scr_net_server_add_blocked(s, "listening")) {
    scr_closure_release(cb);
    return false;
  }
  scr_net_ls_add(&s->listening_cbs, cb, NULL, true);
  return true;
}

/* listen(port): bind + listen NOW (Node fails synchronously into an async
 * 'error'); success defers the listen callback ('listening') to the next
 * dispatch pass, Node's next-tick emit. Binds like Node's host-less
 * listen: IPv6 any with dual-stack when the kernel allows, IPv4 fallback. */
static void scr_net_listen_any(ScrNetServer *s, double port, bool reuse_port, bool ipv6_only,
                               int backlog, ScrClosure *cb /*moves, nullable*/, bool dc) {
  if (s->listening) {
    scr_net_listen_again(cb);
    return;
  }
  if (dc) scr_net_dc_listen_start_port(s, port, NULL);
  if (!scr_net_listen_add_cb(s, cb)) return;
  scr_net_listen_any_impl(s, port, reuse_port, ipv6_only, backlog);
}

static void scr_net_listen_any_impl(ScrNetServer *s, double port, bool reuse_port, bool ipv6_only,
                                    int backlog) {
  s->reuse_port = reuse_port;
  s->adopted = false;
  scr_net_server_capture_listen(s);
  if (s->close_emitted) return;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  int p = (int)port;
  int fd = socket(AF_INET6, SOCK_STREAM, 0);
  bool v6 = fd >= 0;
  if (v6) {
    int off = ipv6_only ? 1 : 0;
    setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &off, sizeof off);
  } else {
    fd = socket(AF_INET, SOCK_STREAM, 0);
  }
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  int rc;
  if (v6) {
    struct sockaddr_in6 addr;
    memset(&addr, 0, sizeof addr);
    addr.sin6_family = AF_INET6;
    addr.sin6_addr = in6addr_any;
    addr.sin6_port = htons((uint16_t)p);
    rc = scr_net_bind_listen(fd, (struct sockaddr *)&addr, sizeof addr, reuse_port, backlog);
  } else {
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = INADDR_ANY;
    addr.sin_port = htons((uint16_t)p);
    rc = scr_net_bind_listen(fd, (struct sockaddr *)&addr, sizeof addr, reuse_port, backlog);
  }
  if (rc != 0) {
    int err = errno;
    close(fd);
    char msg[128];
    /* Node: "listen EADDRINUSE: address already in use :::4000" */
    snprintf(msg, sizeof msg, "listen %s: %s %s:%d", scr_net_errname(err),
             scr_net_listen_reason(err, false),
             v6 ? "::" : "0.0.0.0", p);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_dc_listen_error(s, s->pending_err);
    scr_net_server_register(s); /* the sweep delivers the failure */
    return;
  }
  /* the real port (ephemeral listen(0) discovers it here) */
  struct sockaddr_storage bound;
  socklen_t blen = sizeof bound;
  if (getsockname(fd, (struct sockaddr *)&bound, &blen) == 0) {
    s->port = bound.ss_family == AF_INET6
                  ? ntohs(((struct sockaddr_in6 *)&bound)->sin6_port)
                  : ntohs(((struct sockaddr_in *)&bound)->sin_port);
  }
  s->fd = fd;
  s->listening = true;
  s->emit_listening = true;
  s->bound_v6 = v6;
  scr_net_watch_read(fd, s, true);
  scr_net_server_register(s);
  scr_net_dc_listen_end(s);
}

void scr_net_listen(ScrNetServer *s, double port, ScrClosure *cb /*moves, nullable*/) {
  scr_net_listen_any(s, port, false, false, 511, cb, true);
}

/* listen({ port, host, ipv6Only, reusePort }) — the explicit-interface bind
 * (portless's listenOnProxyInterface): host is an IP literal ("" = the
 * host-less dual-stack default above; "localhost" pins to 127.0.0.1, the
 * connect-side divergence); ipv6Only sets IPV6_V6ONLY before the bind
 * (meaningful on v6 addresses — "::" with ipv6Only leaves v4 to its own
 * listener, exactly the portless pair). Failures are the async 'error'
 * with Node's listen message naming the requested host; a non-IP host is
 * the async getaddrinfo ENOTFOUND (no resolver in this slice). */
static void scr_net_listen_opts_impl(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                                     bool ipv6_only, bool reuse_port, int backlog,
                                     ScrClosure *cb /*moves, nullable*/, bool dc) {
  if (s->listening) {
    scr_net_listen_again(cb);
    return;
  }
  if (dc) scr_net_dc_listen_start_port(s, port, host != NULL && host->len != 0 ? host : NULL);
  if (host == NULL || host->len == 0) {
    if (!scr_net_listen_add_cb(s, cb)) return;
    if (s->close_emitted) return;
    scr_net_listen_any_impl(s, port, reuse_port, ipv6_only, backlog);
    return;
  }
  if (!scr_net_listen_add_cb(s, cb)) return;
  s->reuse_port = reuse_port;
  s->adopted = false;
  scr_net_server_capture_listen(s);
  if (s->close_emitted) return;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  int p = (int)port;
  char h[64];
  snprintf(h, sizeof h, "%.*s", (int)(host->len < 63 ? host->len : 63), host->data);
  if (strcmp(h, "localhost") == 0) snprintf(h, sizeof h, "127.0.0.1");
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  bool v6 = false;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)p);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)p);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
    v6 = true;
  }
  if (!sa) {
    char msg[160];
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_dc_listen_error(s, s->pending_err);
    scr_net_server_register(s);
    return;
  }
  int fd = socket(sa->sa_family, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  if (v6) {
    int only = ipv6_only ? 1 : 0;
    setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
  }
  int rc = scr_net_bind_listen(fd, sa, salen, reuse_port, backlog);
  if (rc != 0) {
    int err = errno;
    close(fd);
    char msg[160];
    snprintf(msg, sizeof msg, "listen %s: %s %s:%d", scr_net_errname(err),
             scr_net_listen_reason(err, true),
             h, p);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_dc_listen_error(s, s->pending_err);
    scr_net_server_register(s);
    return;
  }
  struct sockaddr_storage bound;
  socklen_t blen = sizeof bound;
  if (getsockname(fd, (struct sockaddr *)&bound, &blen) == 0) {
    s->port = bound.ss_family == AF_INET6
                  ? ntohs(((struct sockaddr_in6 *)&bound)->sin6_port)
                  : ntohs(((struct sockaddr_in *)&bound)->sin_port);
  }
  s->fd = fd;
  s->listening = true;
  s->emit_listening = true;
  s->bound_v6 = v6;
  scr_str_release(s->bound_host);
  s->bound_host = scr_str_new(h, strlen(h));
  scr_net_watch_read(fd, s, true);
  scr_net_server_register(s);
  scr_net_dc_listen_end(s);
}

void scr_net_listen_opts(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                          bool ipv6_only, ScrClosure *cb /*moves, nullable*/) {
  scr_net_listen_opts_impl(s, port, host, ipv6_only, false, 511, cb, true);
}

void scr_net_listen_opts_reuse_port(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                                    bool ipv6_only, bool reuse_port,
                                    ScrClosure *cb /*moves, nullable*/) {
  scr_net_listen_opts_impl(s, port, host, ipv6_only, reuse_port, 511, cb, true);
}

double scr_net_server_port(ScrNetServer *s) { return (double)s->port; }
bool scr_net_server_listening(ScrNetServer *s) { return s->listening; }

double scr_net_server_timeout_get(ScrNetServer *s, double field) {
  static const char *const names[] = {
    "timeout", "keepAliveTimeout", "headersTimeout", "requestTimeout",
    "keepAliveTimeoutBuffer",
  };
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  if (s->http_timeout_dyn[i] != NULL) {
    scr_dyn_arg_type_fail(names[i], "of type number", s->http_timeout_dyn[i]);
    return 0; /* pending exception; typed reads validate an any-written value */
  }
  return s->http_timeouts[i];
}

/* A timeout field as the HTTP timeout checker reads it: a non-number value
 * reads 0 (Node's NumberIsFinite guard), never a pending exception. */
double scr_net_server_timeout_raw(ScrNetServer *s, double field) {
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  if (s->http_timeout_dyn[i] != NULL) return 0;
  return s->http_timeouts[i];
}

void scr_net_server_timeout_set(ScrNetServer *s, double field, double value) {
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  scr_dyn_release(s->http_timeout_dyn[i]);
  s->http_timeout_dyn[i] = NULL;
  s->http_timeouts[i] = value;
}

/* The idle period a keep-alive connection gets after a response:
 * keepAliveTimeout + keepAliveTimeoutBuffer, or 0 (no timer) when
 * keepAliveTimeout is 0 or holds a non-number. */
double scr_net_server_keep_alive_ms(ScrNetServer *s) {
  if (s->http_timeout_dyn[1] != NULL || s->http_timeouts[1] <= 0) return 0;
  double buffer = s->http_timeout_dyn[4] == NULL ? s->http_timeouts[4] : 0;
  return s->http_timeouts[1] + buffer;
}

/* server.keepAliveTimeout in milliseconds (0 when unset or not a number). */
double scr_net_server_keep_alive_timeout(ScrNetServer *s) {
  return s->http_timeout_dyn[1] == NULL && s->http_timeouts[1] > 0 ? s->http_timeouts[1] : 0;
}

/* server.timeout as a socket idle period (0 = none). */
double scr_net_server_idle_ms(ScrNetServer *s) {
  return s->http_timeout_dyn[0] == NULL && s->http_timeouts[0] > 0 ? s->http_timeouts[0] : 0;
}

void scr_net_server_set_timeout_plain(ScrNetServer *s, double ms) {
  scr_net_server_timeout_set(s, 0, ms);
}

void scr_net_server_set_timeout_cb(ScrNetServer *s, double ms, ScrClosure *cb /*moves*/,
                                    ScrNetConnFn fn) {
  scr_net_server_timeout_set(s, 0, ms);
  scr_net_server_on_timeout(s, cb, fn, false);
}

void scr_net_server_enable_http_timeout_surface(ScrNetServer *s) {
  s->http_timeout_surface = true;
}

/* Constructor-option validation is intentionally separate from the plain
 * writable-property setter above. Node validates these option values as
 * non-negative safe integers, while later property assignments store the
 * number directly. */
bool scr_net_server_timeout_option_check(double field, double value) {
  static const char *const names[] = {
    "timeout", "keepAliveTimeout", "headersTimeout", "requestTimeout",
    "keepAliveTimeoutBuffer",
  };
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  char recv[48], msg[224];
  if (!(isfinite(value) && trunc(value) == value)) {
    scr_num_received(value, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be an integer. Received %s",
                       names[i], recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (value < 0 || value > 9007199254740991.0) {
    scr_num_received(value, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s",
                       names[i], recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

void scr_net_server_timeout_option_set(ScrNetServer *s, double field, const ScrDyn *value) {
  int i = (int)field;
  if (i < 0 || i >= 5) abort(); /* compiler/runtime ABI violation */
  if (value->kind == SCR_DYN_UNDEF) return; /* optional field is absent */
  if (value->kind != SCR_DYN_NUM) {
    static const char *const names[] = {
      "timeout", "keepAliveTimeout", "headersTimeout", "requestTimeout",
      "keepAliveTimeoutBuffer",
    };
    scr_dyn_arg_type_fail(names[i], "of type number", value);
    return;
  }
  if (!scr_net_server_timeout_option_check(field, value->v.num)) return;
  scr_net_server_timeout_set(s, field, value->v.num);
}

/* address()'s other two fields — the bound host ('::'/'0.0.0.0' for the
 * host-less any, the normalized explicit host otherwise) and the family
 * string. Answer the any-form defaults before listen (Node answers null
 * there — the serverPort stance, port 0). */
ScrStr *scr_net_server_addr_ip(ScrNetServer *s) {
  if (s->bound_host) return scr_str_retain(s->bound_host);
  return s->bound_v6 ? scr_str_new("::", 2) : scr_str_new("0.0.0.0", 7);
}

ScrStr *scr_net_server_addr_family(ScrNetServer *s) {
  return s->bound_v6 ? scr_str_new("IPv6", 4) : scr_str_new("IPv4", 4);
}

/* The REAL close — what the bound `origClose` value reaches (never
 * consults the override, so the portless proxy-through idiom cannot
 * recurse). */
void scr_net_server_close_direct(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/) {
  if (s->close_emitted) {
    /* A closed server: Node runs the callback at the 'close' it emits
     * again, with ERR_SERVER_NOT_RUNNING (the callback's adapter builds
     * it: scr_net_server_close_dyn). The settled server has dropped its
     * listeners, so only the callback runs. */
    if (cb) scr_next_tick(cb);
    return;
  }
  scr_als_ctx_release(s->close_ctx);
  s->close_ctx = scr_als_capture();
  if (cb) scr_net_ls_add(&s->close_ls, cb, NULL, true);
  if (s->listening) {
    scr_net_close_fd_raw(s->fd); /* stops accepting NOW (registrations dropped first) */
    s->fd = -1;
    s->listening = false;
#ifndef _WIN32
    /* a Unix-socket server removes its socket file as it closes, like
     * libuv's pipe close */
    if (s->unix_path != NULL) unlink(s->unix_path->data);
#endif
  }
  /* A close BEFORE the deferred 'listening' delivered cancels it — Node's
   * emitListeningNT checks the handle close() nulled, so the listen
   * callback never runs (test-net-listen-close-server's mustNotCall). */
  if (s->emit_listening) {
    s->emit_listening = false;
    scr_net_ls_drop(&s->listening_cbs);
  }
  if (!s->closing) {
    static SCR_TL size_t scr_net_close_seq = 0;
    s->close_seq = ++scr_net_close_seq;
  }
  s->closing = true; /* the sweep fires 'close' once nconns drains */
  /* Node's http2 server close runs closeAllSessions BEFORE its idle
   * connection sweep, so every live session gets its GOAWAY. */
  if (s->proto_close != NULL && s->http_ctx != NULL) s->proto_close(s->http_ctx);
  /* a server that never listened is not registered yet: Node still emits
   * its 'close' (and runs close callbacks) */
  scr_net_server_register(s);
  /* Node's http server.close() first closes its idle keep-alive
   * connections; busy ones end after their response (scr_http.c). Only
   * HTTP connections carry an idle probe, so plain net servers keep
   * their connections. */
  scr_net_server_close_idle_connections(s);
}

void scr_net_server_close(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/) {
  if (s->close_override != NULL && !s->close_emitted) {
    /* The override runs INSTEAD of the close; a close callback still
     * fires when the override's origClose completes the close — Node's
     * behavior with the callback passed through. */
    if (cb) scr_net_ls_add(&s->close_ls, cb, NULL, true);
    ScrClosure *ov = scr_closure_retain(s->close_override);
    ((void (*)(ScrClosure *))ov->fn)(ov);
    scr_closure_release(ov);
    return;
  }
  scr_net_server_close_direct(s, cb);
}

/* server[Symbol.asyncDispose](): Node resolves at once when the server has
 * no handle (never listened, or close() already dropped it), else closes
 * through close() and fulfills when 'close' fires (the promisified
 * callback). */
static void scr_net_server_dispose_done(ScrClosure *cb) {
  ScrPromise *p = scr_box_get_ref(cb->caps[0]); /* +1 */
  if (p != NULL) scr_promise_fulfill_void(p);
  scr_promise_release(p);
}

ScrPromise *scr_net_server_async_dispose(ScrNetServer *s) {
  /* Node's `if (!this._handle) return;`: close() nulls the handle at once,
   * so a server already closing resolves without waiting for 'close'. */
  if (s->fd < 0 || s->close_emitted) return scr_promise_settled_void();
  ScrPromise *p = scr_promise_new();
  ScrClosure *cb = scr_closure_new((void *)&scr_net_server_dispose_done, 1);
  cb->caps[0] = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_promise_retain(p));
  scr_net_server_close(s, cb); /* ownership moves in */
  return p;
}

static void scr_net_server_close_http_connections(ScrNetServer *s, bool idle_only) {
  ScrNetSocket *sock = scr_net_socks;
  while (sock) {
    ScrNetSocket *next = sock->next;
    if (sock->server == s && sock->native_idle != NULL && sock->fd >= 0 &&
        (!idle_only || sock->native_idle(sock->native_reader_ctx != NULL ? sock->native_reader_ctx : sock->native_ctx))) {
      scr_net_sock_retain(sock);
      scr_net_sock_destroy(sock);
      scr_net_sock_release(sock);
    }
    sock = next;
  }
}

void scr_net_server_close_all_connections(ScrNetServer *s) {
  scr_net_server_close_http_connections(s, false);
}

void scr_net_server_close_idle_connections(ScrNetServer *s) {
  scr_net_server_close_http_connections(s, true);
}

/* server.maxConnections: undefined until set; a set number turns away
 * connections once that many are open ('drop'). Setting undefined or
 * null unsets it. +1 for the getter. */
ScrDyn *scr_net_server_max_connections_get(ScrNetServer *s) {
  return s->max_conns_set ? scr_dyn_new_num(s->max_conns) : scr_dyn_retain(scr_dyn_undefined());
}

void scr_net_server_max_connections_set(ScrNetServer *s, const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL) {
    s->max_conns_set = false;
    return;
  }
  double n = NAN;
  scr_dyn_number_coerce_js(value, &n);
  s->max_conns_set = true;
  s->max_conns = n;
}

/* server.dropMaxConnection: the value as assigned (undefined until set).
 * +1 for the getter. */
ScrDyn *scr_net_server_drop_max_connection_get(ScrNetServer *s) {
  return scr_dyn_retain(s->drop_max_connection != NULL ? s->drop_max_connection : scr_dyn_undefined());
}

void scr_net_server_drop_max_connection_set(ScrNetServer *s, const ScrDyn *value /*borrowed*/) {
  scr_dyn_release(s->drop_max_connection);
  s->drop_max_connection = scr_dyn_retain((ScrDyn *)value);
}

/* server.maxHeadersCount / server.maxRequestsPerSocket: Node's plain
 * writable properties (null and 0 until assigned). The getters answer +1;
 * the setters store the value as assigned so a dynamic write keeps its
 * kind, and the borrowed raw views let the HTTP layer apply Node's numeric
 * coercions. */
ScrDyn *scr_net_server_max_headers_count_get(ScrNetServer *s) {
  return s->max_headers_count != NULL ? scr_dyn_retain(s->max_headers_count) : scr_dyn_new_null();
}

void scr_net_server_max_headers_count_set(ScrNetServer *s, const ScrDyn *value /*borrowed*/) {
  scr_dyn_release(s->max_headers_count);
  s->max_headers_count = value != NULL ? scr_dyn_retain((ScrDyn *)value) : NULL;
}

const ScrDyn *scr_net_server_max_headers_count_raw(const ScrNetServer *s) {
  return s->max_headers_count;
}

ScrDyn *scr_net_server_max_requests_per_socket_get(ScrNetServer *s) {
  return s->max_requests_per_socket != NULL ? scr_dyn_retain(s->max_requests_per_socket)
                                            : scr_dyn_new_num(0);
}

void scr_net_server_max_requests_per_socket_set(ScrNetServer *s,
                                                const ScrDyn *value /*borrowed*/) {
  scr_dyn_release(s->max_requests_per_socket);
  s->max_requests_per_socket = value != NULL ? scr_dyn_retain((ScrDyn *)value) : NULL;
}

const ScrDyn *scr_net_server_max_requests_per_socket_raw(const ScrNetServer *s) {
  return s->max_requests_per_socket;
}

void scr_net_server_notify_new_listener(ScrNetServer *s, const char *event) {
  if (s->new_listener_ls.n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&s->new_listener_ls, &snap);
  ScrStr *name = scr_str_new(event, strlen(event));
  scr_dyn_this_push(s, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((void (*)(ScrClosure *, ScrStr *))snap[i].fn)(snap[i].cb, name);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  scr_str_release(name);
  free(snap);
}

/* A registration the server keeps or drops: 'newListener' fires before the
 * add, and a handler's throw abandons the add, as in Node's addListener. */
static bool scr_net_server_add_blocked(ScrNetServer *s, const char *event) {
  scr_net_server_notify_new_listener(s, event);
  return scr_exc_pending();
}

void scr_net_server_on_drop(ScrNetServer *s, const ScrDyn *listener /*borrowed*/, bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "drop")) return;
  scr_net_ls_add(&s->drop_ls, scr_dyn_listener_closure_fn(listener, (void *)&scr_net_dyn_fire_arg),
                 (void *)&scr_net_dyn_fire_arg, once);
}

/* server.getConnections(cb): cb(null, count) on the next tick, with the
 * count at the call, as Node's process.nextTick(end, null, count). */
static void scr_net_get_connections_fire(ScrClosure *self) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(self->caps[0]);
  ScrDyn *args[2] = { scr_dyn_new_null(), scr_dyn_new_num(scr_box_get_f64(self->caps[1])) };
  scr_dyn_release(scr_dyn_call(fn, args, 2, "callback"));
  scr_dyn_release(args[0]);
  scr_dyn_release(args[1]);
  scr_dyn_release(fn);
}

void scr_net_server_get_connections(ScrNetServer *s, const ScrDyn *callback /*borrowed*/) {
  ScrClosure *clo = scr_dyn_listener_closure_fn(callback, (void *)&scr_net_get_connections_fire);
  ScrClosure *job = scr_closure_new((void *)&scr_net_get_connections_fire, 2);
  job->caps[0] = scr_box_retain(clo->caps[0]);
  job->caps[1] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(job->caps[1], (double)s->nconns);
  scr_closure_release(clo);
  scr_next_tick(job);
}

/* wrapper.close = fn: the override MOVES in (a compiler-emitted zero-arg
 * wrapper — see the struct comment); reassignment releases the old one,
 * matching JS's last-write-wins. */
void scr_net_server_set_close_override(ScrNetServer *s, ScrClosure *ov /*moves*/) {
  scr_closure_release(s->close_override);
  s->close_override = ov;
}

/* A listener for an event this server never fires (Node's EventEmitter
 * keeps any event name): it stays registered and inert until the server
 * settles, so listenerCount/removeListener see it as Node's would. */
void scr_net_server_on_inert(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn, bool once) {
  scr_net_ls_add(&s->inert_ls, cb, fn, once);
}

void scr_net_server_on_client_error(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn, bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "tlsClientError")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->client_error_ls, cb, fn, once);
}

typedef void (*ScrNetClientErrorFn)(ScrClosure *, ScrError *, ScrNetSocket *);

/* Node emits 'tlsClientError' from the accepted connection's handshake,
 * which has no AsyncLocalStorage store, not from the server's listen()
 * context the connection's other events run in. */
void scr_net_server_fire_client_error(ScrNetServer *s, ScrError *err /*borrowed*/,
                                      ScrNetSocket *sock /*borrowed*/) {
  if (s->client_error_ls.n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&s->client_error_ls, &snap);
  ScrAlsCtx *prev = scr_als_dispatch_enter(NULL);
  scr_dyn_this_push(s, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrNetClientErrorFn)snap[i].fn)(snap[i].cb, err, sock);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  scr_als_dispatch_leave(prev);
  free(snap);
}

/* The 'tlsClientError' listener adapters by arity; the arguments arrive
 * borrowed and the listener takes them +1. */
void scr_net_client_error_thunk0(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  (void)err;
  (void)sock;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_client_error_thunk1(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  (void)sock;
  ((void (*)(ScrClosure *, ScrError *))cb->fn)(cb, scr_error_retain(err));
}

void scr_net_client_error_thunk2(ScrClosure *cb, ScrError *err, ScrNetSocket *sock) {
  ((void (*)(ScrClosure *, ScrError *, ScrNetSocket *))cb->fn)(cb, scr_error_retain(err),
                                                              scr_net_sock_retain(sock));
}

void scr_net_server_on_new_listener(ScrNetServer *s, ScrClosure *cb /*moves*/, void *fn,
                                    bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "newListener")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->new_listener_ls, cb, fn, once);
}

void scr_net_server_on_error(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn,
                              bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "error")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->err_ls, cb, (void *)fn, once);
}

void scr_net_server_on_close(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "close")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->close_ls, cb, NULL, once);
}

#ifdef SCR_NET_SERVER_OFF
/* server.off(event, cb) / removeListener: the LAST listener standing for
 * the same function leaves the event's list — Node's EventEmitter removes
 * the most recently added match, so the scan runs back to front. The
 * SCR_NET_SERVER_OFF build of the unit carries it, so a program that never
 * removes a listener keeps the default object byte for byte. */
/* The list an SCR_NET_OFF_* kind names; NULL for a kind this server does
 * not have. */
static ScrNetLs *scr_net_server_event_list(ScrNetServer *s, double kind) {
  switch ((int)kind) {
  case SCR_NET_OFF_ERROR: return &s->err_ls;
  case SCR_NET_OFF_CLOSE: return &s->close_ls;
  case SCR_NET_OFF_LISTENING: return &s->listening_cbs;
  case SCR_NET_OFF_CONNECTION: return &s->conn_ls;
  case SCR_NET_OFF_TIMEOUT: return &s->timeout_ls;
  case SCR_NET_OFF_DROP: return &s->drop_ls;
  case SCR_NET_OFF_NEW_LISTENER: return &s->new_listener_ls;
  case SCR_NET_OFF_CLIENT_ERROR: return &s->client_error_ls;
  case SCR_NET_OFF_SECURE_CONNECTION: return &s->secure_conn_ls;
  default: return NULL;
  }
}

void scr_net_server_off(ScrNetServer *s, ScrClosure *cb /*borrowed*/, double kind) {
  ScrNetLs *l = scr_net_server_event_list(s, kind);
  if (l != NULL) scr_net_ls_remove_last(l, cb);
}

ScrArr *scr_net_server_listeners(ScrNetServer *s, double kind) {
  return scr_net_ls_closure_array(scr_net_server_event_list(s, kind));
}
#endif

/* server.on('listening', cb): joins the deferred 'listening' list the
 * listen(port, cb) callback rides (the sweep fires it once after a
 * successful bind — Node's next-tick emit). A registration AFTER the
 * emit sits inert forever, exactly Node's once-per-listen event; a
 * settled (closed) server releases the closure unregistered. */
void scr_net_server_on_listening(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "listening")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->listening_cbs, cb, NULL, once);
}

/* 'secureConnection': a TLS server's handshake-complete event, its own
 * list fired at establishment (Node's secureConnection timing) beside the
 * route's handler; on a plain server the event never fires in Node, so
 * the registration is released unread. */
void scr_net_server_on_secure_connection(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                          ScrNetConnFn fn, bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "secureConnection")) {
    scr_closure_release(cb);
    return;
  }
  if (!s->defer_conn) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->secure_conn_ls, cb, (void *)fn, once);
}

void scr_net_server_on_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn,
                                   bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "connection")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->conn_ls, cb, (void *)fn, once);
}

void scr_net_server_on_timeout(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn,
                                bool once) {
  if (s->close_emitted || scr_net_server_add_blocked(s, "timeout")) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->timeout_ls, cb, (void *)fn, once);
}

/* One end of a dropped connection as Node's 'drop' data reports it. */
static void scr_net_drop_side(ScrDyn *data, const char *prefix, const struct sockaddr_storage *ss) {
  char addr[INET6_ADDRSTRLEN] = "";
  int port = 0;
  bool v6 = ss->ss_family == AF_INET6;
  if (v6) {
    inet_ntop(AF_INET6, &((const struct sockaddr_in6 *)ss)->sin6_addr, addr, sizeof addr);
    port = ntohs(((const struct sockaddr_in6 *)ss)->sin6_port);
  } else {
    inet_ntop(AF_INET, &((const struct sockaddr_in *)ss)->sin_addr, addr, sizeof addr);
    port = ntohs(((const struct sockaddr_in *)ss)->sin_port);
  }
  char key[24];
  int n = snprintf(key, sizeof key, "%sAddress", prefix);
  ScrStr *a = scr_str_new(addr, strlen(addr));
  scr_dyn_obj_set(data, key, (size_t)n, scr_dyn_new_str(a));
  scr_str_release(a);
  n = snprintf(key, sizeof key, "%sPort", prefix);
  scr_dyn_obj_set(data, key, (size_t)n, scr_dyn_new_num(port));
  n = snprintf(key, sizeof key, "%sFamily", prefix);
  ScrStr *f = scr_str_new(v6 ? "IPv6" : "IPv4", 4);
  scr_dyn_obj_set(data, key, (size_t)n, scr_dyn_new_str(f));
  scr_str_release(f);
}

/* A connection past server.maxConnections: 'drop' with the local and
 * remote addresses (a null-prototype object in Node), then the close. */
static void scr_net_server_drop_conn(ScrNetServer *srv, int fd) {
  if (srv->drop_ls.n > 0) {
    ScrDyn *data = scr_dyn_new_obj();
    data->null_proto = true;
    struct sockaddr_storage ss;
    socklen_t len = sizeof ss;
    if (getsockname(fd, (struct sockaddr *)&ss, &len) == 0) scr_net_drop_side(data, "local", &ss);
    len = sizeof ss;
    if (getpeername(fd, (struct sockaddr *)&ss, &len) == 0) scr_net_drop_side(data, "remote", &ss);
    scr_net_fire_arg_this(&srv->drop_ls, data, srv, SCR_DYNH_NET_SERVER);
    scr_dyn_release(data);
  }
  scr_net_close_fd_raw(fd);
}

/* Accept until EAGAIN; each connection fires the 'connection' listeners
 * directly (the accepted socket passes +1 per listener via the adapter). */
static void scr_net_server_accept(ScrNetServer *srv) {
  for (;;) {
    if (!srv->listening || srv->fd < 0) return;
    int fd = accept(srv->fd, NULL, NULL);
    if (fd < 0) {
      if (errno == EINTR) continue;
      return; /* EAGAIN or a transient failure: the next wake retries */
    }
    scr_net_nonblock(fd);
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
    if (srv->opts_block_list != NULL) {
      /* net.createServer({ blockList }): Node destroys a connection from a
       * blocked address before any 'connection' listener runs. */
      struct sockaddr_storage peer;
      socklen_t peer_len = sizeof peer;
      char ip[INET6_ADDRSTRLEN];
      const char *text = NULL;
      int family = 0;
      if (getpeername(fd, (struct sockaddr *)&peer, &peer_len) == 0) {
        if (peer.ss_family == AF_INET) {
          text = inet_ntop(AF_INET, &((struct sockaddr_in *)&peer)->sin_addr, ip, sizeof ip);
          family = 4;
        } else if (peer.ss_family == AF_INET6) {
          text = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&peer)->sin6_addr, ip, sizeof ip);
          family = 6;
        }
      }
      if (text != NULL && scr_net_block_list_blocks(srv->opts_block_list, text, family)) {
        close(fd);
        continue;
      }
    }
    if (srv->max_conns_set && (double)srv->nconns >= srv->max_conns) {
      /* server.maxConnections: Node closes the connection and emits
       * 'drop' with the addresses instead of 'connection' */
      scr_net_server_drop_conn(srv, fd);
      if (scr_exc_pending()) return;
      continue;
    }
    ScrNetSocket *sock = scr_net_sock_new();
    /* Node runs an accepted socket's own events with no store, except
     * under the protocol layer (an HTTP or TLS server), whose connections
     * run in the listen() context this accept runs in. */
    if (!srv->native_conn && !srv->defer_conn) {
      scr_als_ctx_release(sock->als);
      sock->als = NULL;
    }
    sock->fd = fd;
    sock->server = scr_net_server_retain(srv);
    srv->nconns++;
    /* net.createServer(options): the accepted socket's option set, applied
     * before the 'connection' listeners see the socket. */
    if (srv->opts_allow_half_open) sock->allow_half_open = true;
    if (srv->opts_hwm_set) {
      sock->hwm = srv->opts_hwm;
      sock->read_ahead = srv->opts_hwm > 0
                             ? (srv->opts_hwm >= (double)SIZE_MAX ? SIZE_MAX : (size_t)srv->opts_hwm)
                             : 0;
    }
    if (srv->opts_keep_alive)
      scr_net_sock_set_keepalive(sock, true, srv->opts_ka_delay_given ? srv->opts_ka_delay_ms : 0);
    /* pauseOnConnect: the socket starts paused, so its data waits for
     * resume() (Node's `socket.pause()` before the connection event) */
    if (srv->opts_pause_on_connect) sock->user_paused = true;
    scr_net_sock_register(sock);
    if (srv->http_timeout_surface && srv->http_timeouts[0] > 0)
      scr_net_sock_set_timeout(sock, srv->http_timeouts[0]);
    if (srv->native_conn) {
      /* A protocol layer that records the server it belongs to (the TLS
       * transport's tlsClientError) needs the accepting server here too,
       * exactly as an emitted connection does. The backref is not the
       * counted ownership, so the connection accounting is unchanged. */
      if (sock->owner_server == NULL) scr_net_sock_set_owner_server(sock, srv);
      /* the protocol layer (scr_http.c / scr_tls.c) claims the connection */
      srv->native_conn(srv->native_ctx, sock);
      if (scr_exc_pending()) return;
    }
    if (srv->defer_conn) {
      /* the handshake's 'secureConnection'/handler wait for establishment */
      sock->conn_pending = scr_net_server_retain(srv);
      sock->conn_pending_secure = true;
    }
    /* Node's 'connection' fires when the TCP connection is accepted, with
     * the raw socket, before the transport's handshake starts. */
    {
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&srv->conn_ls, &snap);
      scr_dyn_this_push(srv, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(sock));
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      if (!scr_exc_pending()) scr_net_dc_server_socket(sock);
      /* With no consumer yet the socket still reads ahead, as Node's
       * stream does from the start, so a peer's FIN or reset is seen. */
      if (!srv->native_conn && !scr_exc_pending()) scr_net_sock_update_read(sock);
    }
    scr_net_sock_release(sock); /* registry + server-count refs remain */
    if (scr_exc_pending()) return;
  }
}

/* ── the client ──────────────────────────────────────────────────────── */

/* connect(port, host): numeric IPv4/IPv6 hosts, "localhost" (pinned to
 * 127.0.0.1 — the documented divergence from Node's family autoselect),
 * and host names resolved through getaddrinfo. The connect callback registers as once('connect'). Never throws: every
 * failure is the async 'error' event, like Node. */

ScrStr *scr_net_blocking_lookup(ScrStr *host /*borrowed*/) {
  if (host->len == 9 && memcmp(host->data, "localhost", 9) == 0) return scr_str_retain(host);
  struct in_addr a4;
  struct in6_addr a6;
  if (inet_pton(AF_INET, host->data, &a4) == 1 || inet_pton(AF_INET6, host->data, &a6) == 1) {
    return scr_str_retain(host);
  }
  if (!scr_net_poller_init()) return scr_str_retain(host); /* WSAStartup on win32 */
  struct addrinfo hints;
  memset(&hints, 0, sizeof hints);
  hints.ai_socktype = SOCK_STREAM;
  struct addrinfo *res = NULL;
  if (getaddrinfo(host->data, NULL, &hints, &res) != 0 || res == NULL) {
    if (res) freeaddrinfo(res);
    return scr_str_retain(host);
  }
  char ip[INET6_ADDRSTRLEN] = "";
  const char *out = NULL;
  if (res->ai_family == AF_INET) {
    out = inet_ntop(AF_INET, &((struct sockaddr_in *)res->ai_addr)->sin_addr, ip, sizeof ip);
  } else if (res->ai_family == AF_INET6) {
    out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)res->ai_addr)->sin6_addr, ip, sizeof ip);
  }
  freeaddrinfo(res);
  if (!out) return scr_str_retain(host);
  return scr_str_new(ip, strlen(ip));
}

/* ── the off-loop lookup ─────────────────────────────────────────────── */

bool scr_net_host_needs_lookup(const ScrStr *host) {
  struct in_addr a4;
  struct in6_addr a6;
  return inet_pton(AF_INET, host->data, &a4) != 1 && inet_pton(AF_INET6, host->data, &a6) != 1;
}

typedef struct ScrNetResolve {
  ScrStr *host;         /* +1: read by the worker, released on the loop */
  struct addrinfo *res; /* the worker's answers */
  int rc;
  ScrStr **ips; /* +1 each, built on the loop and handed to `answered` */
  size_t n;
  ScrNetResolveFn answered;
  ScrNetResolveCancelFn cancel;
  void *ctx;
  bool delivered;
} ScrNetResolve;

/* The worker's half: only the resolver runs on the pool thread, so the
 * loop thread never waits on it. */
static void scr_net_resolve_work(void *payload) {
  ScrNetResolve *job = payload;
  struct addrinfo hints;
  memset(&hints, 0, sizeof hints);
  hints.ai_socktype = SOCK_STREAM;
#ifndef _WIN32
  hints.ai_flags = AI_ADDRCONFIG;
#endif
  job->rc = getaddrinfo(job->host->data, NULL, &hints, &job->res);
}

/* The loop's half: the answers become address strings (duplicates dropped,
 * resolver order kept, so the dial tries them in the order the resolver
 * ranked them) and the caller's callback sees them. */
static void scr_net_resolve_after(void *payload) {
  ScrNetResolve *job = payload;
  if (job->rc == 0 && job->res != NULL) {
    size_t n = 0;
    for (struct addrinfo *ai = job->res; ai != NULL; ai = ai->ai_next) {
      if (ai->ai_family == AF_INET || ai->ai_family == AF_INET6) n++;
    }
    if (n > 0) {
      job->ips = calloc(n, sizeof *job->ips);
      if (!job->ips) scr_net_oom();
    }
    for (struct addrinfo *ai = job->res; ai != NULL && job->n < n; ai = ai->ai_next) {
      char ip[INET6_ADDRSTRLEN];
      const char *out = NULL;
      if (ai->ai_family == AF_INET) {
        out = inet_ntop(AF_INET, &((struct sockaddr_in *)ai->ai_addr)->sin_addr, ip, sizeof ip);
      } else if (ai->ai_family == AF_INET6) {
        out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)ai->ai_addr)->sin6_addr, ip, sizeof ip);
      }
      if (out == NULL) continue;
      bool seen = false;
      for (size_t i = 0; i < job->n && !seen; i++) seen = strcmp(job->ips[i]->data, ip) == 0;
      if (seen) continue;
      job->ips[job->n++] = scr_str_new(ip, strlen(ip));
    }
  }
  if (job->res != NULL) {
    freeaddrinfo(job->res);
    job->res = NULL;
  }
  job->delivered = true;
  job->answered(job->ctx, job->ips, job->n);
}

/* The job's cleanup, on the loop after the callback or at teardown when the
 * loop ended first. The answers belong to the callback's context, which is
 * told to free them when it never saw them. */
static void scr_net_resolve_destroy(void *payload) {
  ScrNetResolve *job = payload;
  if (!job->delivered) job->cancel(job->ctx);
  if (job->res != NULL) freeaddrinfo(job->res);
  for (size_t i = 0; i < job->n; i++) scr_str_release(job->ips[i]);
  free(job->ips);
  scr_str_release(job->host);
  free(job);
}

void scr_net_resolve_async(ScrStr *host, ScrNetResolveFn answered, ScrNetResolveCancelFn cancel,
                           void *ctx) {
  /* The resolver runs on a pool thread, so the platform's socket layer must
   * already be up — WSAStartup is the poller's, and it belongs to the loop
   * thread (the dial's own blocking lookup initializes it the same way). */
  if (!scr_net_poller_init()) {
    answered(ctx, NULL, 0);
    return;
  }
  ScrNetResolve *job = calloc(1, sizeof *job);
  if (!job) scr_net_oom();
  job->host = scr_str_retain(host);
  job->answered = answered;
  job->cancel = cancel;
  job->ctx = ctx;
  scr_work_submit(job, &scr_net_resolve_work, &scr_net_resolve_after, &scr_net_resolve_destroy);
}

ScrNetSocket *scr_net_connect_resolved(double port, ScrStr *name, ScrStr **ips, size_t n) {
  if (ips == NULL || n == 0) return NULL;
  ScrNetSocket *s = scr_net_sock_new();
  s->peer_port = (int)port;
  snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s", (int)(name->len < 63 ? name->len : 63),
           name->data);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true; /* logically connecting while the addresses dial */
  s->dial_ips = malloc(n * sizeof *s->dial_ips);
  if (!s->dial_ips) scr_net_oom();
  for (size_t i = 0; i < n; i++) s->dial_ips[i] = scr_str_retain(ips[i]);
  s->dial_n = n;
  s->dial_i = 0;
  scr_net_sock_register(s);
  scr_net_sock_dial_next(s);
  return s;
}

/* Records a host connect target: IP literals dial as given, "localhost"
 * is pinned to 127.0.0.1 (the documented divergence from Node's family
 * autoselect), and any other name is resolved when the dial starts. */
static void scr_net_sock_set_peer(ScrNetSocket *s, ScrStr *host /*borrowed, nullable*/) {
  const char *h = host && host->len > 0 ? host->data : "localhost";
  scr_str_release(s->host_name);
  s->host_name = scr_str_new(h, strlen(h));
  if (strcmp(h, "localhost") == 0) {
    h = "127.0.0.1";
    if (scr_net_lookup_ops != NULL) scr_net_lookup_ops->record(s, "localhost", 9, h, 4, NULL);
  }
  snprintf(s->peer_ip, sizeof s->peer_ip, "%s", h);
  struct in_addr a4;
  struct in6_addr a6;
  if (inet_pton(AF_INET, h, &a4) != 1 && inet_pton(AF_INET6, h, &a6) != 1)
    s->dial_host = scr_str_retain(host);
}

/* Resolves dial_host the way Node's lookupAndConnect does: getaddrinfo
 * for stream sockets of any family, with AI_ADDRCONFIG except on
 * Windows. The answers are deduplicated and ordered like Node's
 * autoSelectFamily list (families alternate, starting with the first
 * answer's), then dialed in order through the address chain: a failed
 * connect tries the next address, and the last failure is the 'error'.
 * The attempt timer that starts the next address while one is still
 * pending is not modeled. A failed lookup is Node's deferred
 * "getaddrinfo <code> <host>" error. */
static void scr_net_sock_dial_host(ScrNetSocket *s) {
  ScrStr *host = s->dial_host;
  s->dial_host = NULL;
  struct addrinfo hints;
  memset(&hints, 0, sizeof hints);
  /* connect({ family, hints }): the resolver's family and flags; the
   * default flags are Node's ADDRCONFIG whenever neither was given */
  hints.ai_family = s->dial_family == 4 ? AF_INET : s->dial_family == 6 ? AF_INET6 : AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  hints.ai_flags = s->dial_hints;
#ifndef _WIN32
  if (s->dial_family == 0 && s->dial_hints == 0) hints.ai_flags = AI_ADDRCONFIG;
#endif
  char last_blocked[INET6_ADDRSTRLEN] = "";
  struct addrinfo *res = NULL;
  int rc = getaddrinfo(host->data, NULL, &hints, &res);
  size_t n = 0;
  for (struct addrinfo *ai = rc == 0 ? res : NULL; ai != NULL; ai = ai->ai_next) n++;
  ScrStr **ips = n > 0 ? calloc(n, sizeof *ips) : NULL;
  if (n > 0 && !ips) scr_net_oom();
  /* by family: [0] is the first answer's family, [1] the other */
  size_t count[2] = { 0, 0 };
  ScrStr **fam[2] = { NULL, NULL };
  int first = AF_UNSPEC;
  bool recorded = false;
  for (struct addrinfo *ai = rc == 0 ? res : NULL; ai != NULL; ai = ai->ai_next) {
    char ip[INET6_ADDRSTRLEN];
    const char *out = NULL;
    if (ai->ai_family == AF_INET) {
      out = inet_ntop(AF_INET, &((struct sockaddr_in *)ai->ai_addr)->sin_addr, ip, sizeof ip);
    } else if (ai->ai_family == AF_INET6) {
      out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)ai->ai_addr)->sin6_addr, ip, sizeof ip);
    }
    if (out == NULL) continue;
    if (scr_net_sock_ip_blocked(s, ip, ai->ai_family == AF_INET6 ? 6 : 4)) {
      /* connect({ blockList }): a blocked answer is never dialed — the
       * last one is the error when none is left */
      snprintf(last_blocked, sizeof last_blocked, "%s", ip);
      continue;
    }
    /* Node's 'lookup' sees every answer under autoSelectFamily, one (the
     * resolver's first) without it — the same single address dialed
     * below. */
    if (scr_net_lookup_ops != NULL && (s->autosel || !recorded)) {
      scr_net_lookup_ops->record(s, host->data, host->len, ip, ai->ai_family == AF_INET6 ? 6 : 4,
                                 NULL);
      recorded = true;
    }
    if (first == AF_UNSPEC) first = ai->ai_family;
    size_t f = ai->ai_family == first ? 0 : 1;
    if (fam[f] == NULL) {
      fam[f] = calloc(n, sizeof *fam[f]);
      if (!fam[f]) scr_net_oom();
    }
    size_t len = strlen(ip);
    bool seen = false;
    for (size_t i = 0; i < count[f] && !seen; i++)
      seen = fam[f][i]->len == len && memcmp(fam[f][i]->data, ip, len) == 0;
    if (!seen) fam[f][count[f]++] = scr_str_new(ip, len);
  }
  if (res) freeaddrinfo(res);
  size_t total = 0;
  for (size_t i = 0; i < count[0] || i < count[1]; i++) {
    if (i < count[0]) ips[total++] = fam[0][i];
    if (i < count[1]) ips[total++] = fam[1][i];
  }
  free(fam[0]);
  free(fam[1]);
  if (!s->autosel && total > 1) {
    /* autoSelectFamily off: Node's plain lookup answers one address (the
     * resolver's first), so only that one is dialed */
    for (size_t i = 1; i < total; i++) scr_str_release(ips[i]);
    total = 1;
  }
  if (total == 0 && last_blocked[0] != '\0') {
    char msg[160];
    snprintf(msg, sizeof msg, "IP(%s) is blocked by net.BlockList", last_blocked);
    free(ips);
    scr_str_release(host);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->pending_code = "ERR_IP_BLOCKED";
    s->had_error = true;
    s->emit_close = true;
    s->connecting = false;
    scr_net_work_add(s);
    return;
  }
  if (total == 0) {
    bool notfound = rc == 0 || rc == EAI_NONAME
#ifdef EAI_NODATA
                    || rc == EAI_NODATA
#endif
        ;
    const char *code = notfound ? "ENOTFOUND" : rc == EAI_AGAIN ? "EAI_AGAIN" : "EAI_FAIL";
    char msg[320];
    snprintf(msg, sizeof msg, "getaddrinfo %s %.*s", code,
             (int)(host->len < 255 ? host->len : 255), host->data);
    if (scr_net_lookup_ops != NULL) scr_net_lookup_ops->record(s, host->data, host->len, NULL, 0, msg);
    free(ips);
    scr_str_release(host);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
    s->emit_close = true;
    s->connecting = false;
    scr_net_work_add(s);
    return;
  }
  scr_str_release(host);
  s->dial_ips = ips;
  s->dial_n = total;
  s->dial_i = 0;
  scr_net_sock_dial_next(s);
}

/* The dial itself (peer_ip/peer_port already set): the sockaddr arms,
 * socket(), and the nonblocking connect(). Shared by the immediate dial
 * (scr_net_connect) and the DEFERRED one (the http agent's maxSockets
 * queue — the socket exists, buffers writes, and dials when a slot
 * frees). */
static void scr_net_sock_dial_peer(ScrNetSocket *s) {
  if (scr_net_dc_client_socket(s) && (s->wr_done || s->rd_eof || s->close_emitted)) return;
  if (s->dial_hook != NULL) {
    s->dial_hook(s);
    return;
  }
  if (s->dial_host != NULL) {
    scr_net_sock_dial_host(s);
    return;
  }
  const char *h = s->peer_ip;
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
  }
  if (!sa) {
    /* not an IP literal and not resolved: Node's shape for a failed
     * lookup is ENOTFOUND; deliver it deferred. */
    char msg[160];
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
    s->emit_close = true;
    s->connecting = false;
    scr_net_work_add(s);
    return;
  }
  int family = sa->sa_family == AF_INET6 ? 6 : 4;
  s->attempt_family = family;
  snprintf(s->attempt_ip, sizeof s->attempt_ip, "%s", h);
  if (scr_net_sock_ip_blocked(s, h, family)) {
    char msg[160];
    snprintf(msg, sizeof msg, "IP(%s) is blocked by net.BlockList", h);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->pending_code = "ERR_IP_BLOCKED";
    s->had_error = true;
    s->emit_close = true;
    s->connecting = false;
    scr_net_work_add(s);
    return;
  }
  scr_net_attempt_queue(s, SCR_NET_ATTEMPT, h, family, NULL);
  int fd;
  if (s->adopt_fd >= 0) {
    fd = s->adopt_fd;
    s->adopt_fd = -1;
  } else {
    fd = socket(sa->sa_family, SOCK_STREAM, 0);
    if (fd < 0) {
      fputs("scriptc: socket() failed\n", stderr);
      abort();
    }
    scr_net_nonblock(fd);
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  }
  char bind_err[128];
  if (scr_net_sock_bind_local(s, fd, family, bind_err, sizeof bind_err) != 0) {
    /* Node's 'error' then 'close': the failed socket settles like any
     * other dial failure (a registered socket left without emit_close
     * would never close, retaining it and its listeners). */
    s->pending_err = scr_str_new(bind_err, strlen(bind_err));
    s->had_error = true;
    s->connecting = false;
    s->closed_before_connect = true;
    s->emit_close = true;
    close(fd);
    scr_net_work_add(s);
    return;
  }
  s->fd = fd;
  scr_net_sock_touch(s); /* a timeout set before connect() starts now */
  int rc = connect(fd, sa, salen);
  if (rc == 0) {
    /* Immediate success (loopback can): still async — the write filter
     * fires at once and connect_done delivers 'connect' from dispatch. */
    s->connecting = true;
    scr_net_sock_update_write(s);
  } else if (errno == EINPROGRESS) {
    s->connecting = true;
    scr_net_sock_update_write(s);
  } else {
    char msg[128];
    snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(errno), s->peer_ip,
             s->peer_port);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
    s->connecting = false;
    s->closed_before_connect = true;
    scr_net_sock_close_fd(s);
  }
}

/* lookupAndConnect's validateStringWithoutNullBytes(host, 'options.host'):
 * a host with a null byte throws ERR_INVALID_ARG_VALUE before any lookup.
 * False with the exception pending. */
bool scr_net_host_chk(const ScrStr *host /*borrowed, nullable*/) {
  if (host == NULL || memchr(host->data, '\0', host->len) == NULL) return true;
  ScrStr *shown = scr_str_inspect_quoted(host, true);
  ScrJsonBuf msg;
  scr_jb_init(&msg);
  scr_jb_puts(&msg, "The property 'options.host' must be a string without null bytes. Received ");
  scr_jb_put_str(&msg, shown);
  scr_str_release(shown);
  ScrStr *text = scr_jb_finish(&msg);
  scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(text);
  return false;
}

/* lookupAndListen's address argument is handed to dns.lookup, whose own
 * validation speaks of "hostname": a non-string is ERR_INVALID_ARG_TYPE,
 * a null byte ERR_INVALID_ARG_VALUE. False with the exception pending. */
static bool scr_net_listen_hostname_chk(const ScrDyn *host) {
  if (host->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("hostname", "of type string", host);
    return false;
  }
  if (memchr(host->v.str->data, '\0', host->v.str->len) == NULL) return true;
  ScrStr *shown = scr_str_inspect_quoted(host->v.str, true);
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The argument 'hostname' must be a string without null bytes. Received ");
  scr_jb_put_str(&b, shown);
  scr_str_release(shown);
  ScrStr *text = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(text);
  return false;
}

/* The dial's core: `attempt_ms` is the autoSelectFamilyAttemptTimeout the
 * connect options carried, negative for the process-wide default. */
static ScrNetSocket *scr_net_connect_with_attempt(double port, ScrStr *host /*borrowed, nullable*/,
                                                  ScrClosure *cb /*moves, nullable*/,
                                                  double attempt_ms) {
  ScrNetSocket *s = scr_net_sock_new();
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->peer_port = (int)port;
  if (attempt_ms > 0) s->attempt_ms = attempt_ms;
  scr_net_sock_set_peer(s, host);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
  return s;
}

bool scr_net_validate_port_dyn(const ScrDyn *v, const char *name, double *out);

ScrNetSocket *scr_net_connect(double port, ScrStr *host /*borrowed, nullable*/,
                               ScrClosure *cb /*moves, nullable*/) {
  /* Node's normalizeArgs runs validatePort before anything opens */
  ScrDyn num;
  memset(&num, 0, sizeof num);
  num.kind = SCR_DYN_NUM;
  num.v.num = port;
  double checked = 0;
  if (!scr_net_validate_port_dyn(&num, "Port", &checked)) {
    scr_closure_release(cb);
    return NULL;
  }
  return scr_net_connect_with_attempt(checked, host, cb, -1);
}

/* socket.connect(port[, host][, connectListener]): an idle socket starts
 * the dial net.connect's port form performs. The port and host run the
 * same validation ladder first; a socket already dialing or connected is
 * left as it is (Node re-dials a live socket and corrupts it — that shape
 * is not modelled). */
static void scr_net_sock_dial_unix(ScrNetSocket *s);
void scr_net_missing_args(void);
bool scr_net_validate_port_dyn(const ScrDyn *v, const char *name, double *out);

/* socket.connect(): Node's ERR_MISSING_ARGS at the call site (the
 * receiver evaluates first, as Node's method call does). */
void scr_net_sock_connect_missing(ScrNetSocket *s) {
  (void)s;
  scr_net_missing_args();
}

/* socket.connect(string, ...): Node's port-or-path argument. A string that
 * reads as a port (a non-empty numeric string in range) is the TCP port,
 * with validatePort's synchronous ERR_SOCKET_BAD_PORT for the empty,
 * whitespace and out-of-range forms; anything else is a Unix socket path,
 * exactly isPipeName's rule. `extra1` is the middle argument of a
 * three-argument call and `slot` the callback-slot value when its static
 * type is not a function: for the port form a string in either position is
 * the destination host (Node keeps it — dropping it would dial the local
 * default instead), and a slot whose run-time value is a function is
 * registered as the connect listener. A socket that is already dialing,
 * connected or closed ignores the call, as the port form does. */
void scr_net_sock_connect_path(ScrNetSocket *s, const ScrDyn *target /*borrowed*/,
                               const ScrDyn *extra1 /*borrowed, nullable*/,
                               const ScrDyn *slot /*borrowed, nullable*/,
                               ScrClosure *cb /*moves, nullable*/) {
  const bool pipe = scr_net_dyn_pipe_name(target);
  double port = 0;
  if (!pipe && !scr_net_validate_port_dyn(target, "Port", &port)) {
    scr_closure_release(cb);
    return;
  }
  if (s->fd >= 0 || s->connecting || s->wr_done || s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  /* Node's string-port form keeps a string second argument (or the middle
   * argument of a three-argument call) as the destination host; a
   * non-string value is ignored, and no host means the local default. The
   * host validates BEFORE the connect listener is registered: a rejection
   * must not leave a closure in the socket's list. Node validates the host
   * like the port form's — an embedded NUL is ERR_INVALID_ARG_VALUE before
   * anything dials (resolution would stop at the NUL while length-aware
   * checks see the whole string). */
  ScrStr *host = NULL;
  if (!pipe) {
    if (extra1 != NULL && extra1->kind == SCR_DYN_STR) host = extra1->v.str;
    else if (slot != NULL && slot->kind == SCR_DYN_STR) host = slot->v.str;
    if (!scr_net_host_chk(host)) {
      scr_closure_release(cb);
      return;
    }
  }
  if (cb == NULL && slot != NULL && slot->kind == SCR_DYN_FUNC) {
    cb = scr_dyn_listener_closure0(slot);
  }
  if (cb != NULL) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  if (pipe) {
    s->unix_path = scr_str_retain(target->v.str);
    s->dial_hook = &scr_net_sock_dial_unix;
  } else {
    s->peer_port = (int)port;
    scr_net_sock_set_peer(s, host);
  }
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
}

void scr_net_sock_connect_port(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/,
                               ScrClosure *cb /*moves, nullable*/) {
  ScrDyn num;
  memset(&num, 0, sizeof num);
  num.kind = SCR_DYN_NUM;
  num.v.num = port;
  double checked = 0;
  if (!scr_net_validate_port_dyn(&num, "Port", &checked) || !scr_net_host_chk(host)) {
    scr_closure_release(cb);
    return;
  }
  if (s->fd >= 0 || s->connecting || s->wr_done || s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  if (cb != NULL) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->peer_port = (int)checked;
  scr_net_sock_set_peer(s, host);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
}

/* ── the connect option-bag validation ladders (checked-dynamic lane) ──
 * Node-order validation over dyn option values with Node's exact typed
 * errors; the honest tail (connect for the validated forms, the
 * compiler-rendered fence for bags with unmodeled keys) runs only after
 * every validation passes. */

/* Node tests the connect options' budget with `!= null`, so an undefined
 * or a null (the lowering's dyn spelling of either) means "absent" and the
 * process-wide default stands. */
static bool scr_net_attempt_absent(const ScrDyn *t) {
  return t == NULL || t->kind == SCR_DYN_UNDEF || t->kind == SCR_DYN_NULL;
}

static bool scr_net_attempt_timeout_chk(const ScrDyn *t, const char *name) {
  if (t->kind != SCR_DYN_NUM) {
    scr_dyn_prop_type_fail(name, "of type number", t);
    return false;
  }
  char recv[48], msg[192];
  if (!(isfinite(t->v.num) && trunc(t->v.num) == t->v.num)) {
    scr_num_received(t->v.num, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be an integer. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (t->v.num < 1 || t->v.num > 2147483647.0) {
    scr_num_received(t->v.num, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be >= 1 && <= 2147483647. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

/* connect({ ..., autoSelectFamilyAttemptTimeout }): the budget validates
 * (validateInt32 from 1, Node's exact texts, then Node's sub-10ms floor)
 * and arms the dial's per-attempt deadline. NULL with the throw pending. */
ScrNetSocket *scr_net_connect_attempt(double port, ScrStr *host, const ScrDyn *t) {
  double ms = -1;
  if (!scr_net_attempt_absent(t)) {
    if (!scr_net_attempt_timeout_chk(t, "options.autoSelectFamilyAttemptTimeout")) return NULL;
    ms = t->v.num < 10 ? 10 : t->v.num; /* Node's clamp below 10ms */
  }
  if (!scr_net_host_chk(host)) return NULL;
  return scr_net_connect_with_attempt(port, host, NULL, ms);
}

/* net.connect/createConnection from compiled code: the host check, then
 * the dial. NULL with the exception pending when the host is rejected. */
ScrNetSocket *scr_net_connect_checked(double port, ScrStr *host /*borrowed, nullable*/,
                                       ScrClosure *cb /*moves, nullable*/) {
  if (!scr_net_host_chk(host)) {
    scr_closure_release(cb);
    return NULL;
  }
  return scr_net_connect(port, host, cb);
}

/* net.connect/createConnection(path[, connectListener]) and the `path`
 * option from compiled code: a client of the Unix socket at `path`
 * (borrowed). For a positional string (`pipe_name_rule`), Node's isPipeName
 * applies first: a string that reads as a non-negative number is a port on
 * localhost. `cb` (moves, nullable) is the connect listener. */
ScrNetSocket *scr_net_connect_path_checked(ScrStr *path, bool pipe_name_rule, ScrClosure *cb) {
  double port = pipe_name_rule ? scr_string_to_number(path) : -1;
  if (port >= 0) {
    /* Node's Socket.prototype.connect validates the string as a port, not
     * the number it reads as: the empty and whitespace-only strings, a
     * fraction and an out-of-range value throw ERR_SOCKET_BAD_PORT before
     * any socket exists, where Number() alone would dial port 0. */
    /* scr_dyn_new_str retains the borrowed path for the dyn value, which
     * the release below drops: a retain here would outlive the call. */
    ScrDyn *value = scr_dyn_new_str(path);
    const bool ok = scr_net_validate_port_dyn(value, "Port", &port);
    scr_dyn_release(value);
    if (!ok) {
      scr_closure_release(cb);
      return NULL;
    }
    ScrStr *host = scr_str_new("localhost", 9);
    ScrNetSocket *s = scr_net_connect_checked(port, host, cb);
    scr_str_release(host);
    return s;
  }
  ScrNetSocket *s = scr_net_connect_path(path, false);
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  return s;
}

static bool scr_net_dyn_truthy(const ScrDyn *v) {
  switch (v->kind) {
  case SCR_DYN_UNDEF:
  case SCR_DYN_NULL: return false;
  case SCR_DYN_BOOL: return v->v.b;
  case SCR_DYN_NUM: return v->v.num == v->v.num && v->v.num != 0;
  case SCR_DYN_STR: return v->v.str->len > 0;
  default: return true;
  }
}

/* ── Node's connect option ladder over runtime values ───────────────────
 *
 * net.connect/createConnection over values the compiler cannot type: a
 * runtime option bag (a JS source, a computed key) or a dynamic positional
 * argument. Node's normalizeArgs reads the positionals, the Socket
 * constructor validates its options, the module's connect() applies
 * `options.timeout`, and Socket.prototype.connect validates the rest
 * before the dial — in that order, with Node's exact errors. Every option
 * this slice models is applied; the ones it does not (an onread interface,
 * a caller-supplied lookup at run time) end in the compiler-rendered fence
 * after their validation, never in a silent drop. */

bool scr_net_dyn_pipe_name(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_STR) return false;
  double n = scr_string_to_number(v->v.str);
  return !(n >= 0);
}

void scr_net_missing_args(void) {
  static const char msg[] =
      "The \"options\" or \"port\" or \"path\" argument must be specified";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_MISSING_ARGS");
}

/* validatePort: a number, or a non-empty trimmed numeric string, whose
 * value is a 32-bit integer below 65536. 1 with *out set; 0 with
 * ERR_SOCKET_BAD_PORT pending (the received tail is the value as given). */
bool scr_net_validate_port_dyn(const ScrDyn *v, const char *name, double *out) {
  double n = 0;
  bool ok = false;
  if (v->kind == SCR_DYN_NUM) {
    n = v->v.num;
    ok = n >= 0 && n <= 65535 && trunc(n) == n;
  } else if (v->kind == SCR_DYN_STR) {
    ScrStr *trimmed = scr_str_trim(v->v.str);
    n = scr_string_to_number(v->v.str);
    ok = trimmed->len > 0 && n >= 0 && n <= 65535 && trunc(n) == n;
    scr_str_release(trimmed);
  }
  if (ok) {
    *out = n;
    return true;
  }
  char detail[64], msg[192];
  const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
  int len = snprintf(msg, sizeof msg, "%s should be >= 0 and < 65536. Received %s.", name, d);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, len < 0 ? 0 : (size_t)len, "ERR_SOCKET_BAD_PORT");
  return false;
}

/* ERR_OUT_OF_RANGE over a runtime value ("The value of \"msecs\" is out
 * of range. It must be a non-negative finite number. Received -1"). */
static void scr_net_throw_out_of_range(const char *name, const char *why, const ScrDyn *v) {
  char recv[64], msg[224];
  const char *r;
  if (v->kind == SCR_DYN_NUM) {
    scr_num_received(v->v.num, recv);
    r = recv;
  } else {
    r = scr_dyn_inspect_lite(v, recv, sizeof recv);
  }
  int len = snprintf(msg, sizeof msg,
                     "The value of \"%s\" is out of range. It must be %s. Received %s", name, why,
                     r);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, len < 0 ? 0 : (size_t)len, "ERR_OUT_OF_RANGE");
}

/* validateNumber(name, value): a number, else ERR_INVALID_ARG_TYPE. */
static bool scr_net_validate_number_dyn(const ScrDyn *v, const char *name) {
  if (v->kind == SCR_DYN_NUM) return true;
  if (strchr(name, '.') != NULL) scr_dyn_prop_type_fail(name, "of type number", v);
  else scr_dyn_arg_type_fail(name, "of type number", v);
  return false;
}

/* validateInt32(name, value, min, max): number, integer, in range. */
static bool scr_net_validate_int32_dyn(const ScrDyn *v, const char *name, double min, double max) {
  if (!scr_net_validate_number_dyn(v, name)) return false;
  if (!isfinite(v->v.num) || trunc(v->v.num) != v->v.num) {
    scr_net_throw_out_of_range(name, "an integer", v);
    return false;
  }
  if (v->v.num < min || v->v.num > max) {
    char why[64];
    snprintf(why, sizeof why, ">= %.0f && <= %.0f", min, max);
    scr_net_throw_out_of_range(name, why, v);
    return false;
  }
  return true;
}

/* validateAbortSignal(name, signal): undefined or an object carrying
 * `aborted` (Node's `'aborted' in signal`). */
static bool scr_net_validate_abort_signal(const ScrDyn *v, const char *name) {
  if (v == NULL || v->kind == SCR_DYN_UNDEF) return true;
  if (v->kind == SCR_DYN_OBJ && scr_dyn_obj_get(v, "aborted", 7) != NULL) return true;
  if (v->kind == SCR_DYN_HANDLE &&
      (v->v.handle.tag == SCR_DYNH_ABORT_SIGNAL || v->v.handle.tag == SCR_DYNH_EVENT_TARGET))
    return true;
  scr_dyn_arg_type_fail(name, "an instance of AbortSignal", v);
  return false;
}

/* util.inspect's rendering for ERR_INVALID_ARG_VALUE's Received tail
 * ("{ port: false }", "{}", "{ path: '' }"), and for util.format('%s')'s
 * object form in ERR_INVALID_IP_ADDRESS. `max_depth` mirrors inspect's
 * depth option: values at or below it are expanded, deeper ones print as
 * their constructor name ("[Object]", "[Array]"). */
static void scr_net_inspect_into(const ScrDyn *v, ScrJsonBuf *b, int depth, int max_depth);

/* inspect's length test counts characters, not bytes. */
static size_t scr_net_display_len(const char *s, size_t n) {
  size_t chars = 0;
  for (size_t i = 0; i < n; i++)
    if (((unsigned char)s[i] & 0xc0) != 0x80) chars++;
  return chars;
}

/* One array element as inspect renders it, read without running program
 * code: the dense item, an own property in the array's spill table (a far
 * index write or a defined accessor), or a hole. */
typedef struct {
  bool present;        /* an own data element (value below, borrowed) */
  bool accessor;       /* an own accessor element */
  bool getter, setter; /* an accessor's halves */
  const ScrDyn *value;
} ScrNetInspectElem;

/* The array's own element at `index`: the dense prefix, the spill table a
 * far index write or a defined accessor lives in, or a hole. Never reads
 * the prototype and never runs a getter. */
static ScrNetInspectElem scr_net_inspect_elem(const ScrDyn *v, size_t index) {
  ScrNetInspectElem e;
  memset(&e, 0, sizeof e);
  if (scr_dyn_arr_has_index(v, index)) {
    e.present = true;
    e.value = v->v.arr.items[index];
    return e;
  }
  const ScrDyn *props = v->v.arr.properties;
  if (props == NULL) return e;
  char key[32];
  int len = snprintf(key, sizeof key, "%zu", index);
  size_t at = scr_dyn_obj_index_of(props, key, (size_t)len);
  if (at == SIZE_MAX) return e;
  ScrDynProp prop = scr_dyn_obj_prop_at(props, at);
  if (prop.accessor) {
    e.accessor = true;
    e.getter = prop.getter != NULL;
    e.setter = prop.setter != NULL;
    return e;
  }
  e.present = true;
  e.value = prop.value;
  return e;
}

/* The array's logical length, which a sparse array's far writes and length
 * assignments push past its dense prefix. Read through the checked-dynamic
 * property read rather than the scr_dyn_arr_length macro: that macro answers
 * a different field under SCR_JS_OBJECT_MODEL, a build this unit never gets,
 * and the read answers the right field for the build the program links. */
static double scr_net_inspect_array_length(const ScrDyn *v) {
  ScrDyn *length = scr_dyn_obj_read(v, "length", 6);
  double n = length != NULL && length->kind == SCR_DYN_NUM ? length->v.num : 0;
  scr_dyn_release(length);
  return n;
}

static int scr_net_inspect_index_cmp(const void *a, const void *b) {
  size_t x = *(const size_t *)a, y = *(const size_t *)b;
  return x < y ? -1 : x > y ? 1 : 0;
}

/* The canonical array index `key` spells (0…2^32-2, no leading zero), the
 * rule an index write applies. */
static bool scr_net_inspect_index_key(const char *key, size_t len, size_t *out) {
  if (len == 0 || len > 10) return false;
  if (len > 1 && key[0] == '0') return false;
  unsigned long long value = 0;
  for (size_t i = 0; i < len; i++) {
    if (key[i] < '0' || key[i] > '9') return false;
    value = value * 10 + (unsigned long long)(key[i] - '0');
  }
  if (value > 4294967294ull) return false; /* 2^32 - 2 */
  *out = (size_t)value;
  return true;
}

/* The array's own indices above its dense prefix (a far write or a defined
 * accessor stores them in the spill table), ascending. malloc'd; released
 * by the caller. Walking these instead of every index keeps a sparse array's
 * hole runs one entry each: an array whose length was assigned near the
 * 2^32 limit has billions of holes and a handful of own elements. */
static size_t *scr_net_inspect_sparse_indexes(const ScrDyn *v, size_t *count) {
  *count = 0;
  const ScrDyn *props = v->v.arr.properties;
  if (props == NULL) return NULL;
  size_t entries = scr_dyn_obj_count(props);
  size_t *out = NULL, cap = 0;
  for (size_t i = 0; i < entries; i++) {
    size_t key_len;
    const char *key = scr_dyn_obj_key_at(props, i, &key_len);
    size_t index;
    if (!scr_net_inspect_index_key(key, key_len, &index)) continue;
    if (index < v->v.arr.len) continue; /* the dense prefix answers it */
    if (*count == cap) {
      cap = cap != 0 ? cap * 2 : 8;
      size_t *grown = realloc(out, cap * sizeof *out);
      if (grown == NULL) {
        free(out);
        scr_trap("scriptc: out of memory\n");
      }
      out = grown;
    }
    out[(*count)++] = index;
  }
  if (*count > 1) qsort(out, *count, sizeof *out, scr_net_inspect_index_cmp);
  return out;
}

/* The array's entries, "1, 2" and "<N empty items>" for its holes. Elements
 * come from the array's own storage only (see scr_net_inspect_elem), so
 * rendering a validation error never runs a program's getter and never
 * touches memory a getter's owner may release. */
static void scr_net_inspect_array(const ScrDyn *v, double n, ScrJsonBuf *b, int depth,
                                  int max_depth, const char *sep) {
  size_t sparse_n = 0;
  size_t *sparse = scr_net_inspect_sparse_indexes(v, &sparse_n);
  size_t sparse_at = 0;
  size_t dense = v->v.arr.len;
  size_t length = n > 0 ? (size_t)n : 0;
  size_t at = 0;
  bool first = true;
  while (at < length) {
    if (!first) scr_jb_puts(b, sep);
    first = false;
    if (at < dense && scr_dyn_arr_has_index(v, at)) {
      scr_net_inspect_into(v->v.arr.items[at], b, depth + 1, max_depth);
      at++;
      continue;
    }
    while (sparse_at < sparse_n && sparse[sparse_at] < at) sparse_at++;
    if (sparse_at < sparse_n && sparse[sparse_at] == at) {
      ScrNetInspectElem e = scr_net_inspect_elem(v, at);
      if (e.accessor) {
        scr_jb_puts(b, e.getter && e.setter ? "[Getter/Setter]"
                          : e.getter        ? "[Getter]"
                          : e.setter        ? "[Setter]"
                                            : "undefined");
      } else {
        scr_net_inspect_into(e.present ? e.value : scr_dyn_undefined(), b, depth + 1, max_depth);
      }
      sparse_at++;
      at++;
      continue;
    }
    /* a run of holes: to the next own index, or to the array's end */
    size_t next = sparse_at < sparse_n ? sparse[sparse_at] : length;
    for (size_t scan = at + 1; scan < dense && scan < next; scan++) {
      if (scr_dyn_arr_has_index(v, scan)) {
        next = scan;
        break;
      }
    }
    if (next > length) next = length;
    size_t run = next > at ? next - at : 1;
    char text[48];
    int len = run == 1 ? snprintf(text, sizeof text, "<1 empty item>")
                       : snprintf(text, sizeof text, "<%zu empty items>", run);
    scr_jb_write(b, text, len < 0 ? 0 : (size_t)len);
    at += run;
  }
  free(sparse);
}

/* A container's entries — "k: v, k2: v2" — with `sep` between them, so
 * one-line and broken layouts share the entry code. Arrays render through
 * scr_net_inspect_array. */
static void scr_net_inspect_body(const ScrDyn *v, ScrDyn *keys, double n, ScrJsonBuf *b,
                                 int depth, int max_depth, const char *sep) {
  for (double i = 0; i < n; i++) {
    if (i > 0) scr_jb_puts(b, sep);
    ScrDyn *key = scr_dyn_arr_at(keys, i);
    if (key->kind == SCR_DYN_STR) {
      bool ident = key->v.str->len > 0;
      for (size_t c = 0; c < key->v.str->len && ident; c++) {
        unsigned char ch = (unsigned char)key->v.str->data[c];
        ident = ch == '_' || ch == '$' || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                (c > 0 && ch >= '0' && ch <= '9');
      }
      if (ident) {
        scr_jb_write(b, key->v.str->data, key->v.str->len);
      } else {
        ScrStr *q = scr_str_inspect_quoted(key->v.str, false);
        scr_jb_write(b, q->data, q->len);
        scr_str_release(q);
      }
      scr_jb_puts(b, ": ");
      const ScrDyn *val = scr_dyn_obj_get(v, key->v.str->data, key->v.str->len);
      scr_net_inspect_into(val != NULL ? val : scr_dyn_undefined(), b, depth + 1, max_depth);
    }
    scr_dyn_release(key);
  }
}

static void scr_net_inspect_into(const ScrDyn *v, ScrJsonBuf *b, int depth, int max_depth) {
  switch (v->kind) {
  case SCR_DYN_NULL: scr_jb_puts(b, "null"); return;
  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); return;
  case SCR_DYN_BOOL: scr_jb_puts(b, v->v.b ? "true" : "false"); return;
  case SCR_DYN_NUM: {
    char num[48];
    scr_f64_to_str(v->v.num, num);
    scr_jb_puts(b, num);
    return;
  }
  case SCR_DYN_STR: {
    ScrStr *q = scr_str_inspect_quoted(v->v.str, false);
    scr_jb_write(b, q->data, q->len);
    scr_str_release(q);
    return;
  }
  case SCR_DYN_ARR:
  case SCR_DYN_OBJ: {
    bool arr = v->kind == SCR_DYN_ARR;
    if (depth >= max_depth) {
      scr_jb_puts(b, arr ? "[Array]" : "[Object]");
      return;
    }
    /* The container is held for the whole traversal. A nested value is a
     * borrowed member of its parent, and the recursive render below reads
     * only own storage, but holding it keeps the invariant local: no
     * rendering step can leave this frame with a released container. */
    scr_dyn_retain((ScrDyn *)v);
    ScrDyn *keys = arr ? NULL : scr_dyn_obj_keys(v);
    double n = arr ? scr_net_inspect_array_length(v) : (keys ? scr_dyn_arr_len(keys) : 0);
    if (!arr && depth == 0 && n > 0) {
      /* util.inspect keeps a container on one line while that line fits
       * breakLength (80 by default, less the room it reserves), and an
       * object whose single-line form reaches 72 characters breaks, one
       * entry per line. Node prints ERR_INVALID_ARG_VALUE's Received tail
       * with inspect, so the break is part of the message. */
      ScrJsonBuf line;
      scr_jb_init(&line);
      scr_jb_puts(&line, "{ ");
      scr_net_inspect_body(v, keys, n, &line, depth, max_depth, ", ");
      scr_jb_puts(&line, " }");
      ScrStr *flat = scr_jb_finish(&line);
      if (scr_net_display_len(flat->data, flat->len) >= 72) {
        scr_jb_puts(b, "{\n  ");
        scr_net_inspect_body(v, keys, n, b, depth, max_depth, ",\n  ");
        scr_jb_puts(b, "\n}");
      } else {
        scr_jb_write(b, flat->data, flat->len);
      }
      scr_str_release(flat);
      scr_dyn_release(keys);
      scr_dyn_release((ScrDyn *)v);
      return;
    }
    scr_jb_putc(b, arr ? '[' : '{');
    if (n > 0) scr_jb_putc(b, ' ');
    if (arr) {
      scr_net_inspect_array(v, n, b, depth, max_depth, ", ");
    } else {
      scr_net_inspect_body(v, keys, n, b, depth, max_depth, ", ");
    }
    if (n > 0) scr_jb_putc(b, ' ');
    scr_jb_putc(b, arr ? ']' : '}');
    scr_dyn_release(keys);
    scr_dyn_release((ScrDyn *)v);
    return;
  }
  default: scr_jb_puts(b, "[object]"); return;
  }
}

/* ERR_INVALID_ARG_VALUE's Received tail: inspect the value and, as
 * errors.js does, keep the first 128 UTF-16 code units of that rendering
 * and append "..." when it runs longer. The cut is part of the message, so
 * an object broken one property per line can lose the properties after the
 * first when a path makes the lines long. */
static void scr_net_received_tail_into(const ScrDyn *v, ScrJsonBuf *b, int max_depth) {
  ScrJsonBuf tail;
  scr_jb_init(&tail);
  scr_net_inspect_into(v, &tail, 0, max_depth);
  ScrStr *text = scr_jb_finish(&tail);
  if (scr_str_utf16_len(text) > 128) {
    ScrStr *head = scr_str_slice(text, 0, 128);
    ScrStr *dots = scr_str_new("...", 3);
    ScrStr *cut = scr_str_concat(head, dots);
    scr_str_release(head);
    scr_str_release(dots);
    scr_str_release(text);
    text = cut;
  }
  scr_jb_write(b, text->data, text->len);
  scr_str_release(text);
}

/* ERR_INVALID_ARG_VALUE over a runtime option bag. */
static void scr_net_throw_arg_value(const char *name, const ScrDyn *v, const char *reason) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The ");
  scr_jb_puts(&b, strchr(name, '.') != NULL ? "property '" : "argument '");
  scr_jb_puts(&b, name);
  scr_jb_puts(&b, "' ");
  scr_jb_puts(&b, reason != NULL ? reason : "is invalid");
  scr_jb_puts(&b, ". Received ");
  scr_net_received_tail_into(v, &b, 2); /* inspect()'s default depth */
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(msg);
}

/* isIP over a value: its family, or 0. */
static int scr_net_is_ip_dyn(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_STR) return 0;
  struct in_addr a4;
  struct in6_addr a6;
  if (v->v.str->len == 0) return 0;
  if (inet_pton(AF_INET, v->v.str->data, &a4) == 1) return 4;
  if (inet_pton(AF_INET6, v->v.str->data, &a6) == 1) return 6;
  return 0;
}

/* ERR_INVALID_IP_ADDRESS over the value as given. The message is
 * util.format('%s', value): a string goes in raw, anything else renders
 * through inspect at the depth %s uses ("Invalid IP address: {}"). */
static void scr_net_invalid_ip(const ScrDyn *v) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Invalid IP address: ");
  if (v->kind == SCR_DYN_STR) {
    scr_jb_write(&b, v->v.str->data, v->v.str->len);
  } else {
    scr_net_inspect_into(v, &b, 0, 1);
  }
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_IP_ADDRESS");
  scr_str_release(msg);
}

/* Node's guessHandleType spelling for the fd audit: the libuv handle
 * types createHandle accepts are TCP (a socket) and PIPE; every other
 * descriptor is ERR_INVALID_FD_TYPE("Unsupported fd type: FILE"). */
static const char *scr_net_fd_type(int fd) {
#ifdef _WIN32
  /* uv_guess_handle's Windows arm asks GetFileType for the handle family:
   * a socket and a named pipe both ride FILE_TYPE_PIPE (which is why
   * Node's createHandle takes the PIPE path for a socket here), a
   * console answers FILE_TYPE_CHAR unless GetConsoleMode refuses it, and
   * a disk file answers FILE_TYPE_DISK. This runtime's int fd carries a
   * SOCKET, so the handle is the value itself; a CRT descriptor (an
   * fs.open fd) is no such handle, and resolves through _get_osfhandle
   * the way libuv's uv__get_osfhandle does. A negative or closed fd
   * answers UNKNOWN, as uv_guess_handle does. */
  HANDLE h;
  DWORD mode;
  intptr_t crt;
  if (fd < 0) return "UNKNOWN";
  h = (HANDLE)(intptr_t)fd;
  if (GetFileType(h) == FILE_TYPE_UNKNOWN) {
    crt = _get_osfhandle(fd);
    if (crt == -1) return "UNKNOWN";
    h = (HANDLE)crt;
  }
  switch (GetFileType(h)) {
  case FILE_TYPE_CHAR: return GetConsoleMode(h, &mode) ? "TTY" : "FILE";
  case FILE_TYPE_PIPE: return "PIPE";
  case FILE_TYPE_DISK: return "FILE";
  default: return "UNKNOWN";
  }
#else
  struct stat st;
  if (fstat(fd, &st) != 0) return "UNKNOWN";
  if (S_ISSOCK(st.st_mode)) return "TCP";
  if (S_ISFIFO(st.st_mode)) return "PIPE";
  if (S_ISDIR(st.st_mode)) return "DIR";
  if (S_ISCHR(st.st_mode)) return isatty(fd) ? "TTY" : "FILE";
  return "FILE";
#endif
}

static void scr_net_throw_fd_type(const char *type) {
  char msg[96];
  int len = snprintf(msg, sizeof msg, "Unsupported fd type: %s", type);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, len < 0 ? 0 : (size_t)len, "ERR_INVALID_FD_TYPE");
}

/* connect({ fd }): Node's createHandle ladder over the option — an int32,
 * then a descriptor the socket layer can adopt. 1 with *out set; 0 with an
 * exception pending. */
static bool scr_net_fd_check_dyn(const ScrDyn *v, int *out) {
  if (!scr_net_validate_int32_dyn(v, "fd", 0, 2147483647)) return false;
  int fd = (int)v->v.num;
  const char *type = scr_net_fd_type(fd);
  if (strcmp(type, "TCP") != 0 && strcmp(type, "PIPE") != 0) {
    scr_net_throw_fd_type(type);
    return false;
  }
  *out = fd;
  return true;
}

/* connect({ signal }): Node's stream-level addAbortSignal — an aborted
 * signal destroys the socket with AbortError at the next tick, a live one
 * registers the listener through events.addAbortListener (`add_abort`,
 * NULL when the program never links the events unit). */
static void scr_net_sock_abort_now(ScrNetSocket *s) {
  if (s->close_emitted || s->had_error) return;
  /* an idle socket's abort is deferred like the dialing socket's; the sweep
   * delivers ABORT_ERR to a listener attached before it fires, and skips the
   * event when there is none (Node's observable behavior for an idle socket) */
  s->err_optional = s->fd < 0 && !s->connecting;
  static const char text[] = "The operation was aborted";
  if (s->pending_err == NULL) s->pending_err = scr_str_new(text, sizeof text - 1);
  s->pending_code = "ABORT_ERR";
  s->pending_name = "AbortError";
  s->had_error = true;
  if (s->connecting) s->closed_before_connect = true;
  s->connecting = false;
  scr_net_attempt_cancel(s);
  scr_net_sock_destroy(s);
}

static ScrDyn *scr_net_sock_abort_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrNetSocket *s = scr_box_get_ref(clo->caps[0]); /* +1 */
  if (s != NULL) {
    scr_net_sock_abort_now(s);
    scr_net_sock_release(s);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Arms a connect() abort signal. Node's validateAbortSignal is duck-typed
 * (an object with an `aborted` member passes), while addAbortListener needs
 * a real AbortSignal; a value the first lets through and the second rejects
 * leaves Node's ERR_INVALID_ARG_TYPE pending, and false here says nothing
 * may be opened for it. */
static bool scr_net_sock_arm_abort(ScrNetSocket *s, const ScrDyn *signal,
                                   ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *)) {
  if (signal->kind == SCR_DYN_UNDEF) return true;
  bool aborted = false;
  const ScrDyn *a = scr_dyn_obj_get(signal, "aborted", 7);
  if (a != NULL) aborted = scr_net_dyn_truthy(a);
  ScrClosure *listener = scr_closure_new(scr_net_sock_abort_thunk, 1);
  listener->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(listener->caps[0], scr_net_sock_retain(s));
  ScrDyn *fn = scr_dyn_new_func(listener, scr_net_sock_abort_thunk, 0, "()", "onAbort");
  bool armed = true;
  if (aborted) {
    /* process.nextTick(onAbort): the destroy lands after the connect call */
    ScrClosure *job = scr_closure_new(scr_net_sock_abort_thunk, 1);
    job->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
    scr_box_set_ref(job->caps[0], scr_net_sock_retain(s));
    scr_next_tick(job);
  } else if (add_abort != NULL) {
    s->abort_dispose = add_abort((ScrDyn *)signal, fn);
    if (s->abort_dispose == NULL) {
      /* Node's validateAbortSignal is duck-typed (`'aborted' in signal`), and
       * its listener install calls signal.addEventListener: a value that only
       * looks like a signal fails with that TypeError. The install's own
       * error is replaced by it, and nothing is opened for the value. */
      if (scr_dyn_obj_get(signal, "aborted", 7) != NULL) {
        scr_exc_clear();
        scr_throw_error_msg(SCR_ERR_TYPE, "signal.addEventListener is not a function", 41);
      }
      armed = false;
    }
  }
  scr_dyn_release(fn);
  return armed;
}

/* new net.Socket([options]): an unconnected socket handle (+1, or NULL
 * with an exception pending). Node reads allowHalfOpen, signal and the
 * stream-side members here; this surface models allowHalfOpen and signal
 * (an abort destroys the socket, as Node's addAbortSignal does), while the
 * descriptor form (a number argument or options.fd) and the readable/
 * writable sides answer the lowering fence by name. A non-object argument
 * that is not a number is ignored, as Node's constructor ignores it. */
ScrNetSocket *scr_net_sock_construct(const ScrDyn *options,
                                     ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *),
                                     const ScrStr *fence) {
  ScrNetSocket *s = scr_net_sock_new();
  const ScrDyn *opts = options;
  ScrDyn *made = NULL;
  if (opts != NULL && opts->kind == SCR_DYN_TYPED_REF) {
    made = scr_dyn_typed_ref_materialize(opts);
    if (scr_exc_pending()) {
      scr_dyn_release(made);
      scr_net_sock_release(s);
      return NULL;
    }
    opts = made;
  }
  if (opts != NULL && opts->kind == SCR_DYN_NUM) {
    /* new net.Socket(fd): Node's descriptor shorthand */
    scr_throw_lowering_fence(fence);
    scr_dyn_release(made);
    scr_net_sock_release(s);
    return NULL;
  }
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    const ScrDyn *v = scr_dyn_obj_get(opts, "fd", 2);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      scr_throw_lowering_fence(fence);
      scr_dyn_release(made);
      scr_net_sock_release(s);
      return NULL;
    }
    v = scr_dyn_obj_get(opts, "readable", 8);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      scr_throw_lowering_fence(fence);
      scr_dyn_release(made);
      scr_net_sock_release(s);
      return NULL;
    }
    v = scr_dyn_obj_get(opts, "writable", 8);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      scr_throw_lowering_fence(fence);
      scr_dyn_release(made);
      scr_net_sock_release(s);
      return NULL;
    }
    v = scr_dyn_obj_get(opts, "allowHalfOpen", 13);
    if (v != NULL && scr_net_dyn_truthy(v)) s->allow_half_open = true;
    v = scr_dyn_obj_get(opts, "signal", 6);
    if (v != NULL && v->kind != SCR_DYN_UNDEF && v->kind != SCR_DYN_NULL) {
      if (!scr_net_sock_arm_abort(s, v, add_abort)) {
        scr_dyn_release(made);
        scr_net_sock_release(s);
        return NULL;
      }
    }
  }
  scr_dyn_release(made);
  return s;
}

/* net.connect/createConnection over dynamic arguments (the checked-
 * dynamic lane): the positional values as Node's normalizeArgs reads
 * them, with a statically function-typed connect listener peeled off by
 * the lowering. A last argument that only turns out to be a function at
 * run time becomes the listener here, as normalizeArgs would read it.
 * The result is +1, or NULL with an exception pending. */
static ScrNetSocket *scr_net_connect_path_armed(ScrStr *path, const ScrDyn *signal,
                                                ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *));

ScrNetSocket *scr_net_connect_dyn(const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2,
                                  ScrClosure *cb /*moves, nullable*/,
                                  ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *),
                                  const ScrStr *fence) {
  if (a0 == NULL) a0 = scr_dyn_undefined();
  if (a1 == NULL) a1 = scr_dyn_undefined();
  if (a2 == NULL) a2 = scr_dyn_undefined();
  if (cb == NULL) {
    /* normalizeArgs's `cb = args[args.length - 1]` over the arguments
     * that are present (an explicit undefined is present but not a
     * function, so the answer is the same either way) */
    const ScrDyn *last =
        a2->kind != SCR_DYN_UNDEF ? a2 : a1->kind != SCR_DYN_UNDEF ? a1 : a0;
    if (last->kind == SCR_DYN_FUNC) cb = scr_dyn_listener_closure0(last);
  }
  const ScrDyn *opts = NULL;
  ScrDyn *made = NULL; /* a checked value's materialized bag (+1) */
  /* the owned result of the blockList Get: released on every exit, and
   * initialized here because a materialization failure below jumps to fail */
  ScrDyn *block_owned = NULL;
  const ScrDyn *block_list = NULL;
  const ScrDyn *port = NULL;
  const ScrDyn *host = NULL;
  const ScrDyn *path = NULL;
  /* normalizeArgs: `typeof arg0 === "object" && arg0 !== null` is the
   * options bag — a plain object, an array, a view, a promise or a native
   * handle all answer "object", and only a plain object carries port, host
   * and path. A named typed record crosses as a capsule, whose properties
   * only its materialized view carries: the source declared a record, so
   * the ladder reads that view and its rendering has the fields. A
   * pipe-name string is the path, everything else is the port (with a
   * string second argument as the host). connect() and connect(undefined)
   * reach the same missing-argument error, so an absent argument is its
   * undefined value. */
  bool opts_keys = false;
  switch (a0->kind) {
  case SCR_DYN_OBJ:
    opts = a0;
    opts_keys = true;
    break;
  case SCR_DYN_TYPED_REF:
    made = scr_dyn_typed_ref_materialize(a0);
    if (scr_exc_pending()) goto fail; /* an unreadable record: its own error wins */
    opts = made;
    opts_keys = true;
    break;
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_PROMISE:
  case SCR_DYN_PROXY:
  case SCR_DYN_HANDLE:
    opts = a0;
    break;
  default:
    if (scr_net_dyn_pipe_name(a0)) {
      path = a0;
    } else {
      port = a0;
      if (a1->kind == SCR_DYN_STR) host = a1;
    }
    break;
  }
  if (opts_keys) {
    /* Node reads options.blockList with Get, so a getter-provided list is
     * honoured. Read it before any other option value is borrowed: the
     * getter may replace those properties and free what an earlier borrow
     * pointed at. A getter that throws stops the connect here, before a
     * socket exists. */
    block_owned = scr_dyn_obj_read(opts, "blockList", 9);
    if (scr_exc_pending()) goto fail;
    if (block_owned != NULL && block_owned->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(block_owned);
      block_owned = NULL;
    }
    if (block_owned != NULL && scr_net_dyn_truthy(block_owned)) {
      if (!scr_net_is_block_list(block_owned)) {
        scr_dyn_prop_type_fail("options.blockList", "an net.BlockList", block_owned);
        goto fail;
      }
      block_list = block_owned;
    } else if (block_owned != NULL) {
      scr_dyn_release(block_owned);
      block_owned = NULL;
    }
    port = scr_dyn_obj_get(opts, "port", 4);
    host = scr_dyn_obj_get(opts, "host", 4);
    path = scr_dyn_obj_get(opts, "path", 4);
  }

  /* the Socket constructor's ladder */
  static const char *const om[] = { "objectMode", "readableObjectMode", "writableObjectMode" };
  bool keepalive = false, ka_given = false;
  bool allow_half_open = false;
  double ka_delay = 0;
  double tos = 0;
  bool tos_given = false;
  int adopt_fd = -1;
  const ScrDyn *signal = NULL;
  if (opts_keys) {
    for (size_t i = 0; i < 3; i++) {
      const ScrDyn *v = scr_dyn_obj_get(opts, om[i], strlen(om[i]));
      if (v != NULL && scr_net_dyn_truthy(v)) {
        char name[48];
        snprintf(name, sizeof name, "options.%s", om[i]);
        scr_dyn_arg_value_fail(name, "is not supported", v);
        goto fail;
      }
    }
    const ScrDyn *v = scr_dyn_obj_get(opts, "keepAliveInitialDelay",
                                     strlen("keepAliveInitialDelay"));
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      if (!scr_net_validate_number_dyn(v, "options.keepAliveInitialDelay")) goto fail;
      ka_delay = v->v.num < 0 ? 0 : v->v.num;
      ka_given = true;
    }
    v = scr_dyn_obj_get(opts, "handle", 6);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      /* an adopted handle (net.BoundSocket or a native wrap) is not
       * modeled by this entry: the fence reports it after validation */
      scr_throw_lowering_fence(fence);
      goto fail;
    }
    v = scr_dyn_obj_get(opts, "fd", 2);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      if (!scr_net_fd_check_dyn(v, &adopt_fd)) goto fail;
    }
    v = scr_dyn_obj_get(opts, "onread", 6);
    if (v != NULL && v->kind == SCR_DYN_OBJ) {
      const ScrDyn *buf = scr_dyn_obj_get(v, "buffer", 6);
      const ScrDyn *cbf = scr_dyn_obj_get(v, "callback", 8);
      if (buf != NULL && cbf != NULL && cbf->kind == SCR_DYN_FUNC) {
        /* the custom read interface: an unmodeled transport shape */
        scr_throw_lowering_fence(fence);
        goto fail;
      }
    }
    v = scr_dyn_obj_get(opts, "allowHalfOpen", 13);
    if (v != NULL && scr_net_dyn_truthy(v)) allow_half_open = true;
    v = scr_dyn_obj_get(opts, "noDelay", 7);
    (void)v; /* TCP_NODELAY stays the runtime's default: a documented divergence */
    v = scr_dyn_obj_get(opts, "keepAlive", 9);
    if (v != NULL && scr_net_dyn_truthy(v)) keepalive = true;
    v = scr_dyn_obj_get(opts, "typeOfService", 13);
    if (v != NULL && v->kind != SCR_DYN_UNDEF) {
      if (!scr_net_validate_int32_dyn(v, "options.typeOfService", 0, 255)) goto fail;
      tos = v->v.num;
      tos_given = true;
    }
    /* `if (options.signal)` is the gate: a falsy signal is never a signal */
    signal = scr_dyn_obj_get(opts, "signal", 6);
    if (signal != NULL && scr_net_dyn_truthy(signal)) {
      if (!scr_net_validate_abort_signal(signal, "signal")) goto fail;
    } else {
      signal = NULL;
    }
  }

  /* net.connect's own `if (options.timeout) socket.setTimeout(...)` */
  double timeout_ms = 0;
  if (opts_keys) {
    const ScrDyn *t = scr_dyn_obj_get(opts, "timeout", 7);
    if (t != NULL && scr_net_dyn_truthy(t)) {
      if (t->kind != SCR_DYN_NUM) {
        scr_dyn_arg_type_fail("msecs", "of type number", t);
        goto fail;
      }
      if (!(isfinite(t->v.num) && t->v.num >= 0)) {
        scr_net_throw_out_of_range("msecs", "a non-negative finite number", t);
        goto fail;
      }
      timeout_ms = t->v.num > 2147483647.0 ? 2147483647.0 : t->v.num;
    }
  }

  /* Socket.prototype.connect: `port === undefined && path == null` */
  bool port_undef = port == NULL || port->kind == SCR_DYN_UNDEF;
  bool path_nullish = path == NULL || path->kind == SCR_DYN_NULL || path->kind == SCR_DYN_UNDEF;
  if (port_undef && path_nullish) {
    scr_net_missing_args();
    goto fail;
  }
  if (path != NULL && !path_nullish && scr_net_dyn_truthy(path)) {
    /* the pipe branch: `!!path` decides, and the path must be a string */
    if (path->kind != SCR_DYN_STR) {
      scr_dyn_prop_type_fail("options.path", "of type string", path);
      goto fail;
    }
    ScrNetSocket *ps = scr_net_connect_path_armed(path->v.str, signal, add_abort);
    if (ps == NULL) {
      /* the signal install threw: the socket was never dialed or registered */
      scr_dyn_release(block_owned);
      scr_dyn_release(made);
      if (cb != NULL) scr_closure_release(cb);
      return NULL;
    }
    if (timeout_ms > 0) ps->timeout_ms = timeout_ms;
    /* the Socket constructor's members reach a pipe connection too:
     * allowHalfOpen keeps the write half open after the peer's FIN */
    ps->allow_half_open = allow_half_open;
    if (cb != NULL) scr_net_ls_add(&ps->conn_ls, cb, NULL, true);
    scr_dyn_release(block_owned);
    scr_dyn_release(made);
    return ps;
  }

  /* lookupAndConnect opens with `const host = options.host || 'localhost'`
   * and validates that resolved value before reading anything else: a
   * truthy non-string host is a type error, and the null-byte check only
   * ever concerns a host that was actually given. */
  ScrStr *host_str = NULL;
  if (host != NULL && scr_net_dyn_truthy(host)) {
    if (host->kind != SCR_DYN_STR) {
      scr_dyn_prop_type_fail("options.host", "of type string", host);
      goto fail;
    }
    host_str = host->v.str;
  }
  if (!scr_net_host_chk(host_str)) goto fail;
  char local_ip[64] = "";
  bool local_set = false;
  int local_port = 0;
  if (opts_keys) {
    const ScrDyn *la = scr_dyn_obj_get(opts, "localAddress", 12);
    if (la != NULL && scr_net_dyn_truthy(la)) {
      if (scr_net_is_ip_dyn(la) == 0) {
        scr_net_invalid_ip(la);
        goto fail;
      }
      snprintf(local_ip, sizeof local_ip, "%.*s",
               (int)(la->v.str->len < 63 ? la->v.str->len : 63), la->v.str->data);
      local_set = true;
    }
    const ScrDyn *lp = scr_dyn_obj_get(opts, "localPort", 9);
    if (lp != NULL && scr_net_dyn_truthy(lp)) {
      if (!scr_net_validate_number_dyn(lp, "options.localPort")) goto fail;
      local_port = (int)lp->v.num;
    }
  }
  double port_num = 0;
  if (!port_undef) {
    if (port->kind != SCR_DYN_NUM && port->kind != SCR_DYN_STR) {
      scr_dyn_prop_type_fail("options.port", "one of type number or string", port);
      goto fail;
    }
    if (!scr_net_validate_port_dyn(port, "Port", &port_num)) goto fail;
  }
  bool auto_sel = scr_net_get_default_autosel();
  double attempt_ms = -1;
  int family = 0;
  int ai_hints = 0;
  bool lookup_dyn = false;
  if (opts_keys) {
    const ScrDyn *asf = scr_dyn_obj_get(opts, "autoSelectFamily", 16);
    if (asf != NULL && asf->kind != SCR_DYN_UNDEF && asf->kind != SCR_DYN_NULL) {
      if (asf->kind != SCR_DYN_BOOL) {
        scr_dyn_prop_type_fail("options.autoSelectFamily", "of type boolean", asf);
        goto fail;
      }
      auto_sel = asf->v.b;
    }
    const ScrDyn *att = scr_dyn_obj_get(opts, "autoSelectFamilyAttemptTimeout", 30);
    if (att != NULL && att->kind != SCR_DYN_UNDEF && att->kind != SCR_DYN_NULL) {
      if (!scr_net_attempt_timeout_chk(att, "options.autoSelectFamilyAttemptTimeout")) goto fail;
      attempt_ms = att->v.num < 10 ? 10 : att->v.num;
    }
    /* an IP-literal host dials directly: family/hints/lookup stay unread,
     * as Node's isIP shortcut does. The resolved host is options.host ||
     * 'localhost', so an absent host is looked up and its dns options are
     * validated. */
    if (host_str == NULL || scr_net_is_ip_dyn(host) == 0) {
      const ScrDyn *lk = scr_dyn_obj_get(opts, "lookup", 6);
      if (lk != NULL && lk->kind != SCR_DYN_UNDEF && lk->kind != SCR_DYN_NULL) {
        if (lk->kind != SCR_DYN_FUNC) {
          scr_dyn_prop_type_fail("options.lookup", "of type function", lk);
          goto fail;
        }
        lookup_dyn = true; /* validated; the runtime function stays fenced */
      }
      const ScrDyn *fam = scr_dyn_obj_get(opts, "family", 6);
      if (fam != NULL && fam->kind != SCR_DYN_UNDEF && fam->kind != SCR_DYN_NULL) {
        if (fam->kind == SCR_DYN_STR && fam->v.str->len == 4 &&
            memcmp(fam->v.str->data, "IPv4", 4) == 0) {
          family = 4;
        } else if (fam->kind == SCR_DYN_STR && fam->v.str->len == 4 &&
                   memcmp(fam->v.str->data, "IPv6", 4) == 0) {
          family = 6;
        } else if (fam->kind == SCR_DYN_NUM && (fam->v.num == 0 || fam->v.num == 4 ||
                                                fam->v.num == 6)) {
          family = (int)fam->v.num;
        } else {
          scr_dyn_arg_value_fail("options.family", "must be one of: 0, 4, 6", fam);
          goto fail;
        }
      }
      const ScrDyn *hints = scr_dyn_obj_get(opts, "hints", 5);
      if (hints != NULL && hints->kind != SCR_DYN_UNDEF && hints->kind != SCR_DYN_NULL) {
        if (hints->kind != SCR_DYN_NUM) {
          scr_dyn_prop_type_fail("options.hints", "of type number", hints);
          goto fail;
        }
        uint32_t h = (uint32_t)(int64_t)hints->v.num;
        if ((h & ~(uint32_t)(AI_ADDRCONFIG | AI_V4MAPPED | AI_ALL)) != 0) {
          ScrDyn *shown = scr_dyn_new_num((double)h);
          scr_dyn_arg_value_fail("hints", "is invalid", shown);
          scr_dyn_release(shown);
          goto fail;
        }
        ai_hints = (int)h;
      }
    }
  }
  if (lookup_dyn) {
    /* every validation passed; a caller-supplied resolver at run time is
     * the honest tail of this entry */
    scr_throw_lowering_fence(fence);
    goto fail;
  }

  ScrNetSocket *s = scr_net_sock_new();
  s->allow_half_open = allow_half_open;
  s->peer_port = (int)port_num;
  scr_net_sock_set_peer(s, host_str);
  if (local_set) {
    snprintf(s->local_ip, sizeof s->local_ip, "%s", local_ip);
    s->local_set = true;
  }
  s->local_port = local_port;
  s->dial_family = family;
  s->dial_hints = ai_hints;
  s->autosel = auto_sel && !local_set && family != 4 && family != 6;
  if (attempt_ms > 0) s->attempt_ms = attempt_ms;
  s->timeout_ms = timeout_ms;
  if (block_list != NULL) {
    s->block_list = scr_dyn_retain((ScrDyn *)block_list);
    scr_dyn_release(block_owned); /* the socket holds its own reference */
    block_owned = NULL;
    block_list = NULL;
  }
  s->adopt_fd = adopt_fd;
  if (tos_given) {
    ScrNetSocket *kept = scr_net_sock_set_tos(s, tos);
    scr_net_sock_release(kept);
  }
  if (keepalive || ka_given) scr_net_sock_set_keepalive(s, keepalive, ka_delay);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  if (signal != NULL && !scr_net_sock_arm_abort(s, signal, add_abort)) {
    /* The signal install threw: nothing was opened, and the caller catches
     * the exception instead of receiving a dialing socket. */
    scr_net_sock_release(s);
    scr_dyn_release(made);
    if (cb != NULL) scr_closure_release(cb);
    return NULL;
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
  if (cb != NULL) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  scr_dyn_release(made);
  return s;

fail:
  scr_dyn_release(block_owned);
  scr_dyn_release(made);
  if (cb != NULL) scr_closure_release(cb);
  return NULL;
}

/* The port of listen(arg[, ...]) for a checked-dynamic first argument, as
 * Node's Server.prototype.listen normalizes it: a function (listen(cb)),
 * undefined and null bind an ephemeral port (0); a number, or a string
 * whose Number() is >= 0, passes validatePort and answers its integer.
 * Other values take forms that have no lowering here (an options object, a
 * pipe path, and the ERR_INVALID_ARG_VALUE kinds) and throw the
 * compiler-rendered fence. */
/* Node's validatePort over listen's port value: 1 with *out set for a
 * function, undefined or null (0) or a valid port; 0 with ERR_SOCKET_BAD_PORT
 * pending for a bad port; -1 for a value that is no port form here (an
 * options object, a pipe path, and the ERR_INVALID_ARG_VALUE kinds). */
static int scr_net_listen_port_check(const ScrDyn *v, double *out) {
  *out = 0;
  if (v == NULL || v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL ||
      v->kind == SCR_DYN_FUNC)
    return 1;
  double n;
  bool ok;
  if (v->kind == SCR_DYN_NUM) {
    n = v->v.num;
    ok = n >= 0 && n <= 65535 && trunc(n) == n;
  } else if (v->kind == SCR_DYN_STR) {
    ScrStr *ps = scr_str_retain(v->v.str);
    n = scr_string_to_number(ps);
    if (!(n >= 0)) { /* Node's isPipeName: a path */
      scr_str_release(ps);
      return -1;
    }
    ScrStr *trimmed = scr_str_trim(ps);
    ok = trimmed->len > 0 && n <= 65535 && trunc(n) == n;
    scr_str_release(trimmed);
    scr_str_release(ps);
  } else {
    return -1;
  }
  if (!ok) {
    char detail[64], msg[160];
    const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
    int len = snprintf(msg, sizeof msg,
                       "options.port should be >= 0 and < 65536. Received %s.", d);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, len < 0 ? 0 : (size_t)len,
                             "ERR_SOCKET_BAD_PORT");
    return 0;
  }
  *out = n;
  return 1;
}

double scr_net_listen_port_dyn(const ScrDyn *v, const ScrStr *fence) {
  double port;
  if (scr_net_listen_port_check(v, &port) < 0) scr_throw_lowering_fence(fence);
  return port;
}

/* listen({ signal }): Node's addServerAbortSignalOption — the signal is
 * validated first ('options.signal'), an aborted one closes the server at
 * the next tick, a live one registers a close listener through
 * events.addAbortListener (`add_abort`, NULL when the program never links
 * the event-target unit) whose disposable drops at 'close'. False with
 * the exception pending. */
static ScrDyn *scr_net_server_abort_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrNetServer *s = scr_box_get_ref(clo->caps[0]); /* +1 */
  if (s != NULL) {
    /* Node's emitCloseNT: `if (!self._handle) return; self.close()` */
    if (s->listening) scr_net_server_close_direct(s, NULL);
    scr_net_server_release(s);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrClosure *scr_net_server_abort_job(ScrNetServer *s) {
  ScrClosure *job = scr_closure_new((void *)&scr_net_server_abort_thunk, 1);
  job->caps[0] = scr_box_new_obj(&scr_net_server_retain_v, &scr_net_server_release_v, NULL);
  scr_box_set_ref(job->caps[0], scr_net_server_retain(s));
  return job;
}

static bool scr_net_server_arm_abort(ScrNetServer *s, const ScrDyn *signal,
                                     ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *)) {
  if (signal == NULL || signal->kind == SCR_DYN_UNDEF) return true;
  if (!scr_net_validate_abort_signal(signal, "options.signal")) return false;
  bool aborted = false;
  const ScrDyn *a = scr_dyn_obj_get(signal, "aborted", 7);
  if (a != NULL) aborted = scr_net_dyn_truthy(a);
  if (aborted) {
    scr_next_tick(scr_net_server_abort_job(s));
    return true;
  }
  if (add_abort == NULL) return true;
  ScrClosure *listener = scr_net_server_abort_job(s);
  ScrDyn *fn = scr_dyn_new_func(listener, scr_net_server_abort_thunk, 0, "()", "onAbort");
  s->abort_dispose = add_abort((ScrDyn *)signal, fn);
  scr_dyn_release(fn);
  if (s->abort_dispose == NULL) {
    /* The duck-typed check let the value through; the install's member call
     * is what Node fails on, so its error carries that message instead and
     * the listen does not go on. */
    if (scr_dyn_obj_get(signal, "aborted", 7) != NULL) {
      scr_exc_clear();
      scr_throw_error_msg(SCR_ERR_TYPE, "signal.addEventListener is not a function", 41);
    }
    return false;
  }
  return true;
}

/* Node's toNumber: Number(x) when it is >= 0, else false (0 here). */
static double scr_net_dyn_to_number(const ScrDyn *v, bool present) {
  if (!present || v == NULL) return 0;
  double n = scr_dyn_number_coerce(v);
  return n >= 0 ? n : 0;
}

static int scr_net_to_int32(double n) {
  if (!isfinite(n)) return 0;
  double t = fmod(trunc(n), 4294967296.0);
  if (t < 0) t += 4294967296.0;
  return (int)(t >= 2147483648.0 ? t - 4294967296.0 : t);
}

/* The resolved backlog: Node's `options.backlog || backlogFromArgs`, then
 * listenOnServerFD's `backlog ||= 511`. */
static int scr_net_dyn_backlog(const ScrDyn *opt, double from_args) {
  if (opt != NULL && scr_net_dyn_truthy(opt))
    return scr_net_to_int32(scr_dyn_number_coerce(opt));
  return from_args != 0 ? scr_net_to_int32(from_args) : 511;
}

/* The option values a dynamic listen bag answers. Coercing the backlog,
 * arming the signal's listener and other reentrant steps run program code,
 * and a hook may remove a property from the bag, which releases the value a
 * later ladder step reads. Each value is held from the read until the
 * ladder is done, which is what Node's own reads are: its locals keep the
 * values a deleted property no longer reaches. */
typedef struct {
  ScrDyn *signal, *fd, *port, *host, *path, *backlog, *reuse, *ipv6, *exclusive;
} ScrNetListenBag;

static void scr_net_listen_bag_drop(ScrNetListenBag *o) {
  scr_dyn_release(o->signal);
  scr_dyn_release(o->fd);
  scr_dyn_release(o->port);
  scr_dyn_release(o->host);
  scr_dyn_release(o->path);
  scr_dyn_release(o->backlog);
  scr_dyn_release(o->reuse);
  scr_dyn_release(o->ipv6);
  scr_dyn_release(o->exclusive);
  memset(o, 0, sizeof *o);
}

static bool scr_net_listen_in(const ScrDyn *bag, const char *key, size_t key_len) {
  ScrStr *name = scr_str_new(key, key_len);
  bool has = scr_dyn_has_key(bag, name);
  scr_str_release(name);
  return has;
}

static bool scr_net_listen_bag_hold(ScrNetListenBag *o, const ScrDyn *bag) {
  memset(o, 0, sizeof *o);
  struct { ScrDyn **slot; const char *key; size_t len; } fields[] = {
    { &o->signal, "signal", 6 }, { &o->fd, "fd", 2 }, { &o->port, "port", 4 },
    { &o->host, "host", 4 }, { &o->backlog, "backlog", 7 }, { &o->reuse, "reusePort", 9 },
    { &o->ipv6, "ipv6Only", 8 }, { &o->exclusive, "exclusive", 9 },
  };
  for (size_t i = 0; i < sizeof fields / sizeof fields[0]; i++) {
    *fields[i].slot = scr_dyn_option_read(bag, fields[i].key, fields[i].len);
    if (scr_exc_pending()) { scr_net_listen_bag_drop(o); return false; }
  }
  return true;
}

/* Server.prototype.listen over dynamic arguments. normalizeArgs reads the
 * positionals (the lowering peels the trailing callback), the already-
 * listening check and the callback registration come first, then the
 * option bag's handle, signal, fd, port and path in Node's order. The
 * typed listen entries keep their fast paths; this one follows a bag the
 * compiler cannot type. `fence` reports the parts still unmodeled (an
 * adopted TCP handle, a caller lookup) after their validation. */
void scr_net_listen_dyn(ScrNetServer *s, const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2,
                        double argc, ScrClosure *cb /*moves, nullable*/,
                        ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *), const ScrStr *fence) {
  if (a0 == NULL) a0 = scr_dyn_undefined();
  if (a1 == NULL) a1 = scr_dyn_undefined();
  if (a2 == NULL) a2 = scr_dyn_undefined();
  /* normalizeArgs: the last argument is the callback when it is a
   * function. The lowering peels a statically function-typed one into
   * `cb`; a value that is a function only at run time arrives in its
   * positional slot and becomes the listener here. */
  if (cb == NULL && argc >= 1 && argc <= 3) {
    const ScrDyn *last = argc == 3 ? a2 : argc == 2 ? a1 : a0;
    if (last->kind == SCR_DYN_FUNC) cb = scr_dyn_listener_closure0(last);
  }
  /* normalizeArgs: `typeof arg0 === "object" && arg0 !== null` is the bag —
   * a plain object, an array, a view, a promise or a native handle all
   * answer "object", and only a plain object carries the keys the ladder
   * reads. A pipe-name string is the path, anything else the port with a
   * string second argument as the host. */
  ScrDyn *made = NULL;
  const ScrDyn *bag = NULL;
  bool bag_keys = false;
  switch (a0->kind) {
  case SCR_DYN_OBJ:
    bag = a0;
    bag_keys = true;
    break;
  case SCR_DYN_TYPED_REF:
    /* a named typed record crosses as a capsule; its materialized view is
     * the bag Node's `in` and property reads would see */
    made = scr_dyn_typed_ref_materialize(a0);
    if (scr_exc_pending()) {
      scr_dyn_release(made);
      return;
    }
    bag = made;
    bag_keys = true;
    break;
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_PROMISE:
  case SCR_DYN_PROXY:
  case SCR_DYN_HANDLE:
    bag = a0;
    break;
  default:
    if (scr_net_dyn_pipe_name(a0)) {
      made = scr_dyn_new_obj();
      scr_dyn_obj_set(made, "path", 4, scr_dyn_retain((ScrDyn *)a0));
    } else {
      made = scr_dyn_new_obj();
      scr_dyn_obj_set(made, "port", 4, scr_dyn_retain((ScrDyn *)a0));
      if (a1->kind == SCR_DYN_STR) scr_dyn_obj_set(made, "host", 4, scr_dyn_retain((ScrDyn *)a1));
    }
    bag = made;
    bag_keys = true;
    break;
  }

  /* Node's backlogFromArgs: `toNumber(args[1]) || toNumber(args[2])` */
  double backlog_from_args = scr_net_dyn_to_number(a1, true);
  if (backlog_from_args == 0 && !scr_exc_pending())
    backlog_from_args = scr_net_dyn_to_number(a2, true);
  if (scr_exc_pending()) {
    scr_dyn_release(made);
    if (cb) scr_closure_release(cb);
    return;
  }

  /* the adopted bound socket: `options instanceof BoundSocket` */
  bool direct_bound =
      a0->kind == SCR_DYN_HANDLE && a0->v.handle.tag == SCR_DYNH_NET_BOUND_SOCKET;

  if (s->listening) {
    scr_dyn_release(made);
    scr_net_listen_again(cb);
    return;
  }
  scr_net_dc_listen_start(s, bag);
  if (direct_bound) {
    /* the positional value is the handle itself; the caller keeps it alive */
    scr_dyn_release(made);
    scr_net_listen_bound_cb(s, a0, cb);
    return;
  }
  /* the callback registers before any validation, as in Node */
  if (!scr_net_listen_add_cb(s, cb)) {
    scr_dyn_release(made);
    return;
  }

  /* `options.handle instanceof BoundSocket` — read only now, after the
   * callback's 'newListener' hooks: Node's Server.prototype.listen runs
   * `once('listening', cb)` first and selects the handle afterwards, so a
   * hook that removes or replaces the property decides what is adopted
   * (and the runtime never holds a pointer the hook has released). */
  ScrDyn *handle = bag_keys ? scr_dyn_option_read(bag, "handle", 6) : NULL;
  if (scr_exc_pending()) {
    scr_dyn_release(handle);
    scr_dyn_release(made);
    return;
  }
  if (handle != NULL && handle->kind == SCR_DYN_HANDLE &&
      handle->v.handle.tag == SCR_DYNH_NET_BOUND_SOCKET) {
    scr_net_server_listen_bound_adopt_dyn(s, handle);
    scr_dyn_release(handle);
    scr_dyn_release(made);
    return;
  }

  if (!bag_keys) {
    /* an object of another kind — an array, a view, a promise, a proxy — has
     * no `port` or `path` of its own, so Node's `in` checks are both false
     * and the ladder ends in ERR_INVALID_ARG_VALUE. A live net.Server or
     * net.Socket instead carries a `_handle` Node adopts, which the dynamic
     * lane does not model: fence that case rather than report the wrong
     * error. */
    if (a0->kind == SCR_DYN_HANDLE) {
      bool live = (a0->v.handle.tag == SCR_DYNH_NET_SERVER &&
                   ((const ScrNetServer *)a0->v.handle.ptr)->fd >= 0) ||
                  (a0->v.handle.tag == SCR_DYNH_NET_SOCKET &&
                   ((const ScrNetSocket *)a0->v.handle.ptr)->fd >= 0);
      if (live) {
        scr_dyn_release(made);
        scr_throw_lowering_fence(fence);
        return;
      }
    }
    scr_net_throw_arg_value("options", bag, "must have the property \"port\" or \"path\"");
    scr_dyn_release(made);
    return;
  }

  /* `options = options._handle || options.handle || options` — an adopted
   * handle object drives the rest of the ladder: not modeled, fenced */
  ScrDyn *inner = scr_dyn_option_read(bag, "_handle", 7);
  if (scr_exc_pending()) {
    scr_dyn_release(inner);
    scr_dyn_release(handle);
    scr_dyn_release(made);
    return;
  }
  bool inner_truthy = inner != NULL && scr_net_dyn_truthy(inner);
  if (!inner_truthy && handle != NULL) inner_truthy = scr_net_dyn_truthy(handle);
  scr_dyn_release(inner);
  scr_dyn_release(handle);
  if (inner_truthy) {
    scr_dyn_release(made);
    scr_throw_lowering_fence(fence);
    return;
  }

  /* The bag's option values, held across the steps below that run program
   * code (the backlog conversion, the signal's listener). */
  ScrNetListenBag o;
  if (!scr_net_listen_bag_hold(&o, bag)) {
    scr_dyn_release(made);
    return;
  }
  bool reuse_port = o.reuse != NULL && o.reuse->kind == SCR_DYN_BOOL && o.reuse->v.b;
  bool ipv6_only = o.ipv6 != NULL && o.ipv6->kind == SCR_DYN_BOOL && o.ipv6->v.b;
  s->exclusive = o.exclusive != NULL && scr_net_dyn_truthy(o.exclusive);
  int backlog = scr_net_dyn_backlog(o.backlog, backlog_from_args);
  if (scr_exc_pending()) {
    scr_net_listen_bag_drop(&o);
    scr_dyn_release(made);
    return;
  }

  /* addServerAbortSignalOption */
  if (!scr_net_server_arm_abort(s, o.signal, add_abort)) {
    scr_net_listen_bag_drop(&o);
    scr_dyn_release(made);
    return;
  }

  /* (handle, ...) by descriptor: a non-negative number adopts it */
  if (o.fd != NULL && o.fd->kind == SCR_DYN_NUM && o.fd->v.num >= 0) {
    double fdv = o.fd->v.num;
    bool usable = trunc(fdv) == fdv && fdv <= 2147483647 &&
                  strcmp(scr_net_fd_type((int)fdv), "TCP") == 0;
    if (!usable) {
      /* Node's createServerHandle: not an fd it can listen on — the
       * deferred EINVAL, no address in the message */
      char msg[64];
      int len = snprintf(msg, sizeof msg, "listen %s: %s", scr_net_errname(EINVAL),
                         scr_net_uv_reason(EINVAL));
      if (!s->pending_err) s->pending_err = scr_str_new(msg, len < 0 ? 0 : (size_t)len);
      scr_net_dc_listen_error(s, s->pending_err);
      scr_net_server_register(s);
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    int fd = (int)fdv;
    if (listen(fd, backlog) != 0) {
      int err = scr_net_fd_uv_errno(errno);
      char msg[96];
      int len = snprintf(msg, sizeof msg, "listen %s: %s", scr_net_errname(err),
                         scr_net_uv_reason(err));
      if (!s->pending_err) s->pending_err = scr_str_new(msg, len < 0 ? 0 : (size_t)len);
      scr_net_dc_listen_error(s, s->pending_err);
      scr_net_server_register(s);
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    struct sockaddr_storage bound_sa;
    socklen_t blen = sizeof bound_sa;
    memset(&bound_sa, 0, sizeof bound_sa);
    if (getsockname(fd, (struct sockaddr *)&bound_sa, &blen) == 0) {
      s->port = bound_sa.ss_family == AF_INET6
                    ? ntohs(((struct sockaddr_in6 *)&bound_sa)->sin6_port)
                    : ntohs(((struct sockaddr_in *)&bound_sa)->sin_port);
      s->bound_v6 = bound_sa.ss_family == AF_INET6;
    }
    scr_net_server_capture_listen(s);
    s->fd = fd;
    s->listening = true;
    s->emit_listening = true;
    scr_net_watch_read(fd, s, true);
    scr_net_server_register(s);
    scr_net_dc_listen_end(s);
    scr_net_listen_bag_drop(&o);
    scr_dyn_release(made);
    return;
  }

  /* listen(), listen(null), listen(cb) and options whose port is null or
   * an explicit undefined: bind an arbitrary port */
  const ScrDyn *o_port = o.port;
  bool port_unset = a0->kind == SCR_DYN_FUNC ||
                    (o_port != NULL && (o_port->kind == SCR_DYN_NULL ||
                                        (o_port->kind == SCR_DYN_UNDEF &&
                                         scr_net_listen_in(bag, "port", 4))));
  if (port_unset) {
    scr_dyn_obj_set((ScrDyn *)bag, "port", 4, scr_dyn_new_num(0));
    o_port = scr_dyn_obj_get(bag, "port", 4);
  }

  if (o_port != NULL && (o_port->kind == SCR_DYN_NUM || o_port->kind == SCR_DYN_STR)) {
    double port = 0;
    if (!scr_net_validate_port_dyn(o_port, "options.port", &port)) {
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    ScrStr *host = NULL;
    if (o.host != NULL && o.host->kind != SCR_DYN_UNDEF && o.host->kind != SCR_DYN_NULL &&
        scr_net_dyn_truthy(o.host)) {
      if (!scr_net_listen_hostname_chk(o.host)) {
        scr_net_listen_bag_drop(&o);
        scr_dyn_release(made);
        return;
      }
      host = o.host->v.str;
    }
    if (host != NULL) {
      scr_net_listen_opts_impl(s, port, host, ipv6_only, reuse_port, backlog, NULL, false);
    } else {
      scr_net_listen_any(s, port, reuse_port, ipv6_only, backlog, NULL, false);
    }
    scr_net_listen_bag_drop(&o);
    scr_dyn_release(made);
    return;
  }

  o.path = scr_dyn_option_read(bag, "path", 4);
  if (scr_exc_pending()) { scr_net_listen_bag_drop(&o); scr_dyn_release(made); return; }
  /* (path[, backlog][, cb]) or options.path: a Unix socket / Windows pipe */
  if (o.path != NULL && o.path->kind == SCR_DYN_STR && scr_net_dyn_pipe_name(o.path)) {
    ScrDyn *readable = scr_dyn_option_read(bag, "readableAll", 11);
    if (scr_exc_pending()) {
      scr_dyn_release(readable);
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    ScrDyn *writable = scr_dyn_option_read(bag, "writableAll", 11);
    if (scr_exc_pending()) {
      scr_dyn_release(readable);
      scr_dyn_release(writable);
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    /* Node's abstract-socket check reads the options as truthy; its fchmod
     * arm reads them as strictly true. */
    bool readable_set = readable != NULL && scr_net_dyn_truthy(readable);
    bool writable_set = writable != NULL && scr_net_dyn_truthy(writable);
    bool ra = readable != NULL && readable->kind == SCR_DYN_BOOL && readable->v.b;
    bool wa = writable != NULL && writable->kind == SCR_DYN_BOOL && writable->v.b;
    scr_dyn_release(readable);
    scr_dyn_release(writable);
    if (o.path->v.str->data[0] == '\0' && (readable_set || writable_set)) {
      scr_net_throw_arg_value("options", bag,
                              "can not set readableAll or writableAllt to true when path is "
                              "abstract unix socket");
      scr_net_listen_bag_drop(&o);
      scr_dyn_release(made);
      return;
    }
    int mode_err = scr_net_listen_path_impl(s, o.path->v.str, backlog, NULL, ra, wa, false);
    scr_net_listen_bag_drop(&o);
    scr_dyn_release(made);
#ifndef _WIN32
    /* A chmod that failed after the bind is thrown, not deferred; the release
     * above runs first so the exception does not strand the option bag. Only
     * the Unix listen path chmods, so the Windows one never answers it. */
    if (mode_err != 0) scr_net_throw_pipe_chmod(mode_err);
#else
    (void)mode_err;
#endif
    return;
  }

  /* the tail: no usable port or path — Node's two ERR_INVALID_ARG_VALUE forms */
  if (!scr_net_listen_in(bag, "port", 4) && !scr_net_listen_in(bag, "path", 4)) {
    scr_net_throw_arg_value("options", bag, "must have the property \"port\" or \"path\"");
  } else {
    scr_net_throw_arg_value("options", bag, NULL);
  }
  scr_net_listen_bag_drop(&o);
  scr_dyn_release(made);
}

/* A dial the caller starts LATER (the http agent's maxSockets queue):
 * the socket exists, registers, and buffers writes as "connecting" —
 * scr_net_sock_dial_start runs the actual dial when a slot frees. */
ScrNetSocket *scr_net_connect_deferred(double port, ScrStr *host /*borrowed, nullable*/) {
  ScrNetSocket *s = scr_net_sock_new();
  s->peer_port = (int)port;
  scr_net_sock_set_peer(s, host);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true; /* logically connecting while the dial waits */
  s->dial_deferred = true;
  scr_net_sock_register(s);
  return s;
}

/* Moves a deferred socket's buffered (never sent) bytes onto `to`, which
 * sends them in order after its own: an http agent request that waited
 * for a slot takes a pooled socket instead of dialing. */
void scr_net_sock_move_writes(ScrNetSocket *from, ScrNetSocket *to) {
  if (from->wlen > from->whead) scr_net_sock_write_native(to, from->wbuf + from->whead, from->wlen - from->whead);
  scr_net_sock_wq_clear(from);
}

bool scr_net_sock_dial_pending(ScrNetSocket *s) { return s->dial_deferred; }

/* Whether the peer has closed its side already: the FIN may sit in the kernel
 * unread (a pooled keep-alive socket whose I/O has not run yet), so a plain
 * socket is peeked. A TLS socket answers from its own EOF bookkeeping only.
 * Every socket this file owns is non-blocking (FIONBIO / O_NONBLOCK at
 * creation), so a bare MSG_PEEK never waits: Winsock has no MSG_DONTWAIT and
 * answers WSAEWOULDBLOCK for the no-data case. */
bool scr_net_sock_peer_closed(ScrNetSocket *s) {
  if (s == NULL) return true;
  if (s->rd_eof || s->close_emitted || s->emit_close) return true;
  if (s->fd < 0 || s->connecting || s->tops != NULL) return false;
  char c;
#ifdef _WIN32
  int n = recv((SOCKET)s->fd, &c, 1, MSG_PEEK);
  if (n < 0) {
    int e = (int)WSAGetLastError();
    return e != WSAEWOULDBLOCK && e != WSAEINTR;
  }
#else
  ssize_t n = recv(s->fd, &c, 1, MSG_PEEK | MSG_DONTWAIT);
  if (n < 0) return errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR;
#endif
  return n == 0; /* an orderly FIN is queued; pending data means the peer is open */
}

void scr_net_sock_dial_start(ScrNetSocket *s) {
  if (!s->dial_deferred || s->close_emitted || s->emit_close || s->fd >= 0) return;
  s->dial_deferred = false;
  scr_net_sock_dial_peer(s);
}

/* ── Unix domain sockets ───────────────────────────────────────────────
 *
 * listen(path) and the http client's socketPath option. Node (libuv)
 * reports these failures with the path where a TCP error names
 * host:port: "connect ENOENT /run/x.sock", "listen EADDRINUSE: address
 * already in use /run/x.sock". Windows has no Unix-socket support here
 * (Node maps paths to named pipes there), so both forms fail with ENOTSUP. */

static const char *scr_net_unix_errname(int err) {
  switch (err) {
  case ENOENT: return "ENOENT";
  case ENOTDIR: return "ENOTDIR";
  case ENAMETOOLONG: return "ENAMETOOLONG";
  case EAGAIN: return "EAGAIN";
  case EPROTOTYPE: return "EPROTOTYPE";
  case EPERM: return "EPERM";
  default: return scr_net_errname(err);
  }
}

static const char *scr_net_unix_reason(int err) {
  switch (err) {
  case EADDRINUSE: return "address already in use";
  case EACCES: return "permission denied";
  case EPERM: return "operation not permitted";
  case ENOENT: return "no such file or directory";
  case ENOTDIR: return "not a directory";
  case ENAMETOOLONG: return "name too long";
  case EINVAL: return "invalid argument";
  default: return "operation not supported";
  }
}

/* Fills a sockaddr_un from `len` bytes of `name`; false (with errno set) when
 * the name is not one address can carry. Node (libuv) accepts a path that
 * fills sun_path exactly — no NUL terminator — and reports anything longer,
 * and an embedded NUL, as EINVAL for both listen and connect. The address goes
 * to bind()/connect() with its size, so the kernel reads exactly the bytes the
 * name holds and needs no terminator. Every use that needs the name as a C
 * string reads the NUL-terminated buffer it came from instead of sun_path,
 * which a maximum-length name fills to its last byte. */
#ifndef _WIN32
static bool scr_net_unix_addr_bytes(const char *name, size_t len, struct sockaddr_un *sa) {
  memset(sa, 0, sizeof *sa);
#if defined(__APPLE__)
  sa->sun_len = (unsigned char)sizeof *sa;
#endif
  sa->sun_family = AF_UNIX;
  if (len > sizeof sa->sun_path || memchr(name, '\0', len) != NULL) {
    errno = EINVAL;
    return false;
  }
  memcpy(sa->sun_path, name, len);
  return true;
}

static bool scr_net_unix_addr(const ScrStr *path, struct sockaddr_un *sa) {
  return scr_net_unix_addr_bytes(path->data, path->len, sa);
}

/* Node's readableAll/writableAll listen options: libuv chmods the bound
 * socket file to the requested bits (0444, 0222, or 0666), and a listen
 * that sets neither keeps the mode bind() created. */
static mode_t scr_net_unix_mode(bool readable_all, bool writable_all) {
  mode_t mode = 0;
  if (readable_all) mode |= 0444;
  if (writable_all) mode |= 0222;
  return mode;
}

/* SCRIPTC_NET_STAGE_DELAY_MS: a test-only window between creating the
 * staging directory and opening it, so a race test can replace the entry the
 * way another user sharing the directory could. No effect when unset. */
static void scr_net_stage_delay(void) {
  const char *value = getenv("SCRIPTC_NET_STAGE_DELAY_MS");
  if (value == NULL) return;
  int ms = atoi(value);
  if (ms > 0) (void)usleep((useconds_t)ms * 1000);
}

/* The staging directory's name: a prefix and six drawn characters, the shape
 * mkdtemp(3) gives, created by mkdirat(2) inside the destination directory the
 * descriptor pins. The array holds that name and its terminator. */
#define SCR_NET_UNIX_STAGE_PREFIX ".scriptc-sock-"
#define SCR_NET_UNIX_STAGE SCR_NET_UNIX_STAGE_PREFIX "XXXXXX"
#define SCR_NET_UNIX_STAGE_DRAW (sizeof SCR_NET_UNIX_STAGE - sizeof SCR_NET_UNIX_STAGE_PREFIX)

/* The name the staged socket carries inside that directory, and the Linux
 * spelling of that name through the descriptor that pins the directory, short
 * for any destination. */
#define SCR_NET_UNIX_STAGE_SOCK "s"
#define SCR_NET_UNIX_STAGE_PROC "/proc/self/fd/%d/" SCR_NET_UNIX_STAGE_SOCK

/* Publishes the staged socket — SCR_NET_UNIX_STAGE_SOCK under
 * `stage_dirfd` — as `base` under `dest_dirfd`, replacing nothing: a name
 * already at the destination, a symlink included, is EEXIST and left exactly
 * as it was. Both names resolve from the open directory descriptors, so
 * neither the destination's ancestors nor the staging entry is looked up
 * again. RENAME_NOREPLACE on Linux and RENAME_EXCL on macOS do the rename;
 * where neither exists linkat() refuses an existing destination just the
 * same, and leaves the staged name for the caller to remove. The caller owns
 * that cleanup, and this function never removes the destination. */
static int scr_net_unix_publish(int stage_dirfd, int dest_dirfd, const char *base) {
#if defined(__linux__) && defined(SYS_renameat2)
  if (syscall(SYS_renameat2, stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, dest_dirfd, base,
              RENAME_NOREPLACE) == 0)
    return 0;
  /* An older kernel answers ENOSYS, a filesystem without rename flags EINVAL
   * or EOPNOTSUPP, and a sandbox that filters the call EPERM: each falls
   * through to the hard link, whose EEXIST is the same refusal. */
  if (errno != EINVAL && errno != ENOSYS && errno != EPERM && errno != ENOTSUP) return -1;
#endif
#if defined(__APPLE__)
  if (renameatx_np(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, dest_dirfd, base, RENAME_EXCL) == 0)
    return 0;
  if (errno != EINVAL && errno != ENOSYS && errno != ENOTSUP) return -1;
#endif
  return linkat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, dest_dirfd, base, 0);
}

/* Draws a fresh staging directory name and creates it under `dirfd` with
 * mkdirat(2), never through a path: the destination directory the descriptor
 * pins is the only directory this attempt may create in. A name already taken
 * is drawn again, as mkdtemp(3) does. The 0700 is filtered by the process
 * umask; scr_net_unix_listen_mode restores it through the descriptor it opens.
 * Answers 0, or -1 with errno. */
static int scr_net_unix_stage_make(int dirfd, char *name /* sizeof SCR_NET_UNIX_STAGE */) {
  static const char alphabet[] = "abcdefghijklmnopqrstuvwxyz0123456789";
  unsigned char draw[SCR_NET_UNIX_STAGE_DRAW]; /* the six X's */
  memcpy(name, SCR_NET_UNIX_STAGE_PREFIX, sizeof SCR_NET_UNIX_STAGE_PREFIX - 1);
  for (int attempt = 0; attempt < 100; attempt++) {
    arc4random_buf(draw, sizeof draw);
    for (size_t i = 0; i < sizeof draw; i++)
      name[sizeof SCR_NET_UNIX_STAGE_PREFIX - 1 + i] = alphabet[draw[i] % (sizeof alphabet - 1)];
    name[sizeof SCR_NET_UNIX_STAGE - 1] = '\0';
    if (mkdirat(dirfd, name, 0700) == 0) {
      scr_net_stage_delay();
      return 0;
    }
    if (errno != EEXIST) return -1;
  }
  errno = EEXIST;
  return -1;
}

/* The sticky bit, which <sys/stat.h> leaves to the feature macros: the mode
 * /tmp is created with, where an entry may be renamed or removed by its own
 * owner and the directory's owner alone. */
#define SCR_NET_UNIX_STICKY 01000

/* Whether the entries of the directory `dir` describes belong to this user
 * alone: it grants no group or other write permission, or it carries the
 * sticky bit, under which an entry this user created cannot be renamed,
 * replaced or removed by another user. Only under that condition do a name's
 * lookup, its comparison with a held descriptor and its removal run without
 * another user placing a different entry at the name between them. The
 * directory's owner, root, and another process running as this user are
 * outside what a mode check can exclude. */
static bool scr_net_unix_dir_exclusive(const struct stat *dir) {
  return (dir->st_mode & (S_IWGRP | S_IWOTH)) == 0 || (dir->st_mode & SCR_NET_UNIX_STICKY) != 0;
}

/* Removes the staging directory by the name it was created under, only in a
 * destination directory whose entries this user alone can change
 * (scr_net_unix_dir_exclusive) and only while that name still answers with the
 * directory `stage_dirfd` holds: the comparison and the removal are separate
 * steps, so a name another user could retake between them is left alone
 * instead of removing a directory this attempt did not create. The socket
 * inside the directory is removed through the descriptor before this. */
static void scr_net_unix_stage_remove(int dirfd, const char *name, int stage_dirfd,
                                      bool exclusive) {
  if (!exclusive) return;
  struct stat named, held;
  if (fstat(stage_dirfd, &held) != 0) return;
  if (fstatat(dirfd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) return;
  if (named.st_dev != held.st_dev || named.st_ino != held.st_ino) return;
  (void)unlinkat(dirfd, name, AT_REMOVEDIR);
}

/* Binds `fd` to the staged socket name inside `stage_dirfd`. bind(2) takes a
 * pathname and has no *at form, so the name resolves from the descriptor that
 * pins the directory instead of through a path that would name the
 * destination's directory again: Linux goes through /proc/self/fd, Darwin sets
 * the calling thread's working directory, FreeBSD calls bindat(2). A Linux
 * without /proc cannot resolve that name, so the bind fails there instead of
 * falling back to a pathname; a platform with no descriptor-relative spelling
 * answers ENOTSUP. Either way the listen fails closed rather than bind a name
 * a second resolution could place outside the staging directory. */
static int scr_net_unix_bind_staged(int fd, int stage_dirfd) {
  struct sockaddr_un sa;
#if defined(__linux__)
  char path[sizeof "/proc/self/fd/" + 3 * sizeof(int) + sizeof "/" SCR_NET_UNIX_STAGE_SOCK];
  int len = snprintf(path, sizeof path, SCR_NET_UNIX_STAGE_PROC, stage_dirfd);
  if (len <= 0 || (size_t)len >= sizeof path ||
      !scr_net_unix_addr_bytes(path, (size_t)len, &sa)) {
    errno = ENAMETOOLONG;
    return -1;
  }
  return bind(fd, (struct sockaddr *)&sa, sizeof sa);
#elif defined(__APPLE__)
  if (pthread_fchdir_np == NULL) {
    errno = ENOTSUP;
    return -1;
  }
  if (pthread_fchdir_np(stage_dirfd) != 0) return -1;
  int rc;
  if (!scr_net_unix_addr_bytes(SCR_NET_UNIX_STAGE_SOCK, sizeof SCR_NET_UNIX_STAGE_SOCK - 1,
                               &sa)) {
    rc = -1;
  } else {
    rc = bind(fd, (struct sockaddr *)&sa, sizeof sa);
  }
  int saved = errno;
  (void)pthread_fchdir_np(-1);
  errno = saved;
  return rc;
#elif defined(__FreeBSD__)
  if (!scr_net_unix_addr_bytes(SCR_NET_UNIX_STAGE_SOCK, sizeof SCR_NET_UNIX_STAGE_SOCK - 1,
                               &sa)) {
    errno = EINVAL;
    return -1;
  }
  return bindat(stage_dirfd, fd, (struct sockaddr *)&sa, sizeof sa);
#else
  (void)fd;
  (void)stage_dirfd;
  errno = ENOTSUP;
  return -1;
#endif
}

/* Applies the mode to the staged socket without following a link at its name:
 * the staging directory is created private and verified, so no other user can
 * add one, and this keeps a same-user replacement of that directory from
 * redirecting the mode change. Linux tries fchmodat2 with AT_SYMLINK_NOFOLLOW
 * (older kernels fall back to verifying the entry is a socket first); macOS
 * and FreeBSD pass AT_SYMLINK_NOFOLLOW to fchmodat directly after verifying the
 * entry is a socket, and fail closed without falling back to a link-following
 * chmod. Unsupported platforms fail closed with ENOTSUP. */
static int scr_net_unix_chmod_staged(int stage_dirfd, mode_t mode) {
#if defined(__linux__)
#ifndef __NR_fchmodat2
#define __NR_fchmodat2 452
#endif
  if (syscall(__NR_fchmodat2, stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, mode,
              AT_SYMLINK_NOFOLLOW) == 0)
    return 0;
  if (errno != ENOSYS && errno != EINVAL && errno != EOPNOTSUPP) return -1;
  struct stat st;
  if (fstatat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, &st, AT_SYMLINK_NOFOLLOW) != 0) return -1;
  if (!S_ISSOCK(st.st_mode)) {
    errno = EINVAL;
    return -1;
  }
  return fchmodat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, mode, 0);
#elif defined(__APPLE__) || defined(__FreeBSD__)
  struct stat st;
  if (fstatat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, &st, AT_SYMLINK_NOFOLLOW) != 0) return -1;
  if (!S_ISSOCK(st.st_mode)) {
    errno = EINVAL;
    return -1;
  }
  return fchmodat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, mode, AT_SYMLINK_NOFOLLOW);
#else
  (void)stage_dirfd;
  (void)mode;
  errno = ENOTSUP;
  return -1;
#endif
}

/* Binds, listens, and gives `mode` to the Unix socket at `path`.
 *
 * A chmod by pathname on a socket bound at the destination reads that name
 * again, and the name can be replaced with a symlink between bind() and the
 * chmod, which the chmod would then follow. So the socket is bound in a
 * private staging directory beside the destination, chmod'ed there, and
 * published with a rename that neither follows nor replaces whatever already
 * holds the name (scr_net_unix_publish). The staging directory itself is
 * mkdirat-created and then chmod'ed to 0700 through its descriptor, so a
 * restrictive umask cannot leave it unwritable for the bind. A name already at
 * the destination is EADDRINUSE, as bind() reports it, and is left untouched.
 *
 * Every step resolves relative to two open directory descriptors — the
 * destination's directory and the staging directory — so no staged name is
 * read as a path: the staging directory is created by mkdirat(2) in the
 * destination directory, the socket is bound through the descriptor-relative
 * name scr_net_unix_bind_staged gives it, and the mode change and the
 * publication both run under stage_dirfd. Replacing the staging entry or a
 * directory above the destination cannot redirect the bind, the mode change
 * or the publication. The staging directory is opened once and accepted only
 * when it is the private directory this attempt made: a directory this user
 * owns with no group or other access, whose name still answers with the
 * inode the descriptor holds. A directory that private is the only property
 * the steps below need — every one of them resolves from the descriptor, so a
 * private directory of this user is as safe to bind in and publish from as
 * the particular inode mkdirat(2) returned, which no check can tell apart from
 * it against another process running as the same user.
 *
 * Cleanup follows the same rule: the staged socket's name is removed only
 * once bind(2) created it, so a bind that failed leaves an entry this attempt
 * did not make untouched, and the staging directory's own name is removed
 * only from a destination directory whose entries this user alone can change
 * (scr_net_unix_dir_exclusive). Where another user could retake that name
 * between its comparison and its removal, the empty directory is left behind
 * rather than risk removing one this attempt did not create.
 *
 * The destination may fill sun_path exactly: it never enters an address
 * itself.
 *
 * Answers the listening fd. A failure answers -1 with *err_out set to the
 * failing step's errno and *chmod_failed marking the mode step, the one
 * failure Node throws from listen() as 'uv_pipe_chmod' instead of deferring
 * as a 'listen' error. Everything the attempt created is removed either way,
 * except a staging name it can no longer prove is its own. */
/* A name ending in '/' names no socket. The staged listen never binds the
 * destination, so this read-only probe answers what that bind() would; the
 * outcome is the errno (0 when the name does not end in '/'), and a name that
 * is not there keeps the lookup's ENOENT, which the caller reports as EACCES.
 * Linux's bind() looks the entry up without its trailing slashes and without
 * following a symlink there, refusing any entry (a directory, a file, or a
 * symlink, dangling included) with EADDRINUSE, so lstat reads the stripped
 * name. Darwin's bind() keeps the slash and follows it: a symlink resolves to
 * its target, a non-directory before the slash is ENOTDIR, and an entry the
 * lookup reaches is EADDRINUSE, so stat reads the name as given.
 * The buffer holds every byte the address validator accepts — a destination
 * that fills sun_path exactly, with no room in sun_path for a terminator —
 * plus that terminator. */
static int scr_net_unix_trailing_slash_errno(const ScrStr *path) {
  if (path->len == 0 || path->data[path->len - 1] != '/') return 0;
  size_t len = path->len;
#if !defined(__APPLE__)
  while (len > 1 && path->data[len - 1] == '/') len--;
#endif
  char name[sizeof ((struct sockaddr_un *)0)->sun_path + 1];
  memcpy(name, path->data, len);
  name[len] = '\0';
  struct stat st;
#if defined(__APPLE__)
  return stat(name, &st) == 0 ? EADDRINUSE : errno;
#else
  return lstat(name, &st) == 0 ? EADDRINUSE : errno;
#endif
}

static int scr_net_unix_listen_mode(const ScrStr *path, int backlog, mode_t mode, int *err_out,
                                    bool *chmod_failed) {
  *chmod_failed = false;
  size_t sun_len = sizeof ((struct sockaddr_un *)0)->sun_path;
  /* The destination's final name and the directory holding it, slash
   * included: the staged socket is a sibling of the destination. */
  size_t cut = path->len;
  while (cut > 0 && path->data[cut - 1] != '/') cut--;
  if (cut == path->len) {
    /* A trailing slash names no file, and nothing below binds this name at
     * the destination, so the probe answers what that bind() would: an entry
     * there is EADDRINUSE and a missing name keeps its lookup error. */
    *err_out = scr_net_unix_trailing_slash_errno(path);
    return -1;
  }
  size_t dir_len = cut > 0 ? cut : 2; /* "./" when the name has no directory */
  if (dir_len > sun_len) {
    *err_out = ENAMETOOLONG;
    return -1;
  }
  /* The destination directory, held open for the whole attempt. */
  char dir_path[sizeof ((struct sockaddr_un *)0)->sun_path + 1];
  if (cut > 0) {
    memcpy(dir_path, path->data, cut);
  } else {
    dir_path[0] = '.';
    dir_path[1] = '/';
  }
  dir_path[dir_len] = '\0';
  int dirfd = open(dir_path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
#if defined(__linux__) && defined(O_PATH)
  /* A directory that grants write and execute but not read still takes a
   * bind() and a rename; O_PATH opens it without asking for read, and every
   * *at() call below accepts such a descriptor as its directory. */
  if (dirfd < 0 && (errno == EACCES || errno == EPERM))
    dirfd = open(dir_path, O_PATH | O_DIRECTORY | O_CLOEXEC);
#endif
  if (dirfd < 0) {
    *err_out = errno;
    return -1;
  }
  /* Whether the staging name can be removed again afterwards: only while this
   * user alone can change an entry of the destination directory. */
  bool dest_exclusive = false;
  {
    struct stat st;
    if (fstat(dirfd, &st) == 0) dest_exclusive = scr_net_unix_dir_exclusive(&st);
  }
  /* The socket descriptor comes before anything is created on disk, so a
   * failure here leaves nothing behind. */
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  scr_net_nonblock(fd);
  char stage_name[sizeof SCR_NET_UNIX_STAGE];
  int stage_dirfd = -1;
  int err = 0;
  bool stage_ours = false; /* the staging name answers with this attempt's private directory */
  bool bound = false;      /* bind(2) created the staged socket name */
  if (scr_net_unix_stage_make(dirfd, stage_name) != 0) {
    err = errno;
    goto fail;
  }
  /* The one read of the name the draw made: it must answer with the directory
   * the draw created, and everything after this resolves from stage_dirfd. */
  stage_dirfd = openat(dirfd, stage_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (stage_dirfd < 0) {
    err = errno;
    goto fail;
  }
  {
    struct stat held, named;
    if (fstat(stage_dirfd, &held) != 0) {
      err = errno;
      goto fail;
    }
    if (!S_ISDIR(held.st_mode) || held.st_uid != geteuid() || (held.st_mode & 0077) != 0) {
      /* Another directory answers to that name, or one another user may write
       * to: nothing under it is this attempt's to change or publish. */
      err = EACCES;
      goto fail;
    }
    if (fstatat(dirfd, stage_name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
      err = errno;
      goto fail;
    }
    if (named.st_dev != held.st_dev || named.st_ino != held.st_ino) {
      /* The name no longer answers with the directory the descriptor holds, so
       * neither is this attempt's to use or to remove. */
      err = EACCES;
      goto fail;
    }
  }
  stage_ours = true;
  /* mkdirat(2) filters the 0700 through the process umask, so a restrictive
   * one can leave the stage without its owner's write bit: umask 0200 creates
   * it 0500, which still passes the privacy check above and opens, but makes
   * the bind() inside it fail with EACCES. The descriptor now pins the private
   * directory this attempt made, so restore the mode the draw asked for
   * through it before anything is created in it, and check the result rather
   * than trust the call. */
  if (fchmod(stage_dirfd, (mode_t)0700) != 0) {
    err = errno;
    goto fail;
  }
  {
    struct stat staged;
    if (fstat(stage_dirfd, &staged) != 0) {
      err = errno;
      goto fail;
    }
    if ((staged.st_mode & 07777) != 0700) {
      err = EPERM;
      goto fail;
    }
  }
  if (scr_net_unix_bind_staged(fd, stage_dirfd) != 0) {
    err = errno;
    goto fail;
  }
  bound = true;
  if (listen(fd, backlog) != 0) {
    err = errno;
    goto fail;
  }
  /* The mode change resolves the staged name inside the directory the
   * descriptor pins, and never follows a link at it: the destination's name
   * is never read for it. */
  if (scr_net_unix_chmod_staged(stage_dirfd, mode) != 0) {
    /* Node chmods after it listens and throws this one from listen(); the
     * caller throws it as 'uv_pipe_chmod' (scr_net_throw_pipe_chmod). */
    err = errno;
    *chmod_failed = true;
    goto fail;
  }
  if (scr_net_unix_publish(stage_dirfd, dirfd, path->data + cut) != 0) {
    /* Publication is where a taken destination name surfaces, as bind()
     * reports it. */
    err = errno == EEXIST ? EADDRINUSE : errno;
    goto fail;
  }
  /* Published: the destination belongs to this socket, and cleanup touches
   * the staging names only — a rename moved the socket's name away, a hard
   * link left a second one for it. Both names belong to this attempt: bind(2)
   * created the staged one and the destination directory alone decides
   * whether its own name can be removed (scr_net_unix_stage_remove). */
  (void)unlinkat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, 0);
  scr_net_unix_stage_remove(dirfd, stage_name, stage_dirfd, dest_exclusive);
  (void)close(stage_dirfd);
  (void)close(dirfd);
  return fd;
fail:
  (void)close(fd);
  if (stage_ours) {
    /* The staged socket is removed only once bind(2) created it: a bind that
     * failed leaves an entry this attempt did not make where the staged name
     * would be. Both removals resolve through a descriptor, and the staging
     * directory's own name is removed only while no other user can retake it
     * (scr_net_unix_stage_remove). */
    if (bound) (void)unlinkat(stage_dirfd, SCR_NET_UNIX_STAGE_SOCK, 0);
    scr_net_unix_stage_remove(dirfd, stage_name, stage_dirfd, dest_exclusive);
  }
  if (stage_dirfd >= 0) (void)close(stage_dirfd);
  (void)close(dirfd);
  *err_out = err;
  return -1;
}

/* Node throws this one instead of reporting a deferred bind-style 'listen'
 * error: net.js reads the handle's fchmod result after setupListenHandle has
 * bound and listened, and on failure closes the handle and throws
 * ErrnoException(err, 'uv_pipe_chmod') — the message "<syscall> <CODE>",
 * with errno, code and syscall own properties and no path. The close removes
 * the socket file the bind created, as libuv's pipe close does.
 *
 * The code is libuv's name for the errno itself, read from the map's own
 * rows by value: a chmod the filesystem refuses with EIO, EROFS or EACCES
 * reports that errno's code, not the unknown one a socket-only table would
 * fall back to. On POSIX a libuv errno is the negative errno, one the map
 * does not name keeps that negative value, and its code is Node's
 * "Unknown system error <errno>" placeholder. */
static void scr_net_throw_pipe_chmod(int err) {
  int uv_errno = err > 0 ? -err : err;
  char unnamed[48];
  const char *name = NULL;
  for (size_t i = 0; i < sizeof scr_uv_errors / sizeof scr_uv_errors[0]; i++) {
    if (scr_uv_errors[i].value == uv_errno) {
      name = scr_uv_errors[i].name;
      break;
    }
  }
  if (name == NULL) {
    snprintf(unnamed, sizeof unnamed, "Unknown system error %d", uv_errno);
    name = unnamed;
  }
  char text[64];
  int n = snprintf(text, sizeof text, "uv_pipe_chmod %s", name);
  ScrStr *message = scr_str_new(text, n < 0 ? 0 : (size_t)n);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  scr_error_set_code(error, name);
  error->system_errno = (double)uv_errno;
  error->system_call = scr_str_new("uv_pipe_chmod", 13);
  error->errno_order = true;
  scr_throw_obj(error, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}
#endif

/* The dial_hook of a Unix-socket client: a nonblocking connect that
 * completes through the same write-readiness path as TCP. A local
 * connect usually settles at once; its failure is the deferred 'error'. */
static void scr_net_sock_dial_unix(ScrNetSocket *s) {
  int err = ENOTSUP;
#ifndef _WIN32
  struct sockaddr_un sa;
  if (scr_net_unix_addr(s->unix_path, &sa)) {
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) {
      fputs("scriptc: socket() failed\n", stderr);
      abort();
    }
    scr_net_nonblock(fd);
    s->fd = fd;
    scr_net_sock_touch(s); /* a timeout set before connect() starts now */
    if (connect(fd, (struct sockaddr *)&sa, sizeof sa) == 0 || errno == EINPROGRESS) {
      s->connecting = true;
      scr_net_sock_update_write(s);
      return;
    }
  }
  err = errno;
#endif
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "connect ");
  scr_jb_puts(&b, scr_net_unix_errname(err));
  scr_jb_putc(&b, ' ');
  scr_jb_write(&b, s->unix_path->data, s->unix_path->len);
  s->pending_err = scr_jb_finish(&b);
  s->had_error = true;
  s->connecting = false;
  scr_net_sock_close_fd(s);
}

/* A client socket for the Unix socket at `path` (borrowed). `deferred`
 * creates it the way scr_net_connect_deferred does: registered and
 * buffering, dialed by scr_net_sock_dial_start. +1. */
/* The Unix-socket connect with the abort signal armed before the dial: a
 * signal the listener install rejects leaves nothing open and answers NULL
 * with the exception pending. */
static ScrNetSocket *scr_net_connect_path_armed(ScrStr *path, const ScrDyn *signal,
                                                ScrDyn *(*add_abort)(ScrDyn *, ScrDyn *)) {
  ScrNetSocket *s = scr_net_sock_new();
  s->unix_path = scr_str_retain(path);
  s->dial_hook = &scr_net_sock_dial_unix;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  if (signal != NULL && !scr_net_sock_arm_abort(s, signal, add_abort)) {
    scr_net_sock_release(s);
    return NULL;
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
  return s;
}

ScrNetSocket *scr_net_connect_path(ScrStr *path, bool deferred) {
  ScrNetSocket *s = scr_net_sock_new();
  s->unix_path = scr_str_retain(path);
  s->dial_hook = &scr_net_sock_dial_unix;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  if (deferred) {
    s->connecting = true;
    s->dial_deferred = true;
  } else {
    scr_net_sock_dial_peer(s);
  }
  scr_net_sock_register(s);
  return s;
}

/* server.address() in programs that listen on a path (the compiler links
 * these only there): the Unix-socket path a listening server answers in
 * place of the AddressInfo record (+1, "" for a TCP server), and the check
 * a record-typed address() read makes first. */
ScrStr *scr_net_server_unix_path(ScrNetServer *s) {
  return s->listening && s->unix_path != NULL ? scr_str_retain(s->unix_path) : scr_str_new("", 0);
}

void scr_net_server_address_check(ScrNetServer *s) {
  if (!s->listening || s->unix_path == NULL) return;
  static const char msg[] =
      "server.address() of a server listening on a Unix socket is the socket path string; "
      "type the result as string | AddressInfo | null (Node's declaration) to read it";
  scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
}

/* server.listen(path[, cb]): binds a Unix socket now; a failure is the
 * deferred 'error', success the deferred 'listening', as for a port.
 * `readable_all`/`writable_all` are Node's options of those names. Answers 0
 * when it reported the outcome itself, or the errno of a chmod that failed
 * after a successful bind — Node closes the handle and throws that one from
 * listen() instead of deferring it as a 'listen' error. */
static int scr_net_listen_path_impl(ScrNetServer *s, ScrStr *path /*borrowed*/, int backlog,
                                    ScrClosure *cb /*moves, nullable*/, bool readable_all,
                                    bool writable_all, bool dc) {
#ifdef _WIN32
  (void)readable_all; /* the Windows listen path binds a pipe, which has no mode to set */
  (void)writable_all;
#endif
  /* Node's isPipeName: a string that reads as a non-negative number is a port */
  double port = scr_string_to_number(path);
  if (s->listening) {
    scr_net_listen_again(cb);
    return 0;
  }
  if (dc) scr_net_dc_listen_start_path(s, path, port >= 0);
  if (port >= 0) {
    if (!scr_net_listen_add_cb(s, cb)) return 0;
    if (s->close_emitted) return 0;
    scr_net_listen_any_impl(s, port, false, false, backlog);
    return 0;
  }
  if (!scr_net_listen_add_cb(s, cb)) return 0;
  scr_net_server_capture_listen(s);
  if (s->close_emitted) return 0;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  int err = ENOTSUP;
#ifndef _WIN32
  struct sockaddr_un sa;
  if (scr_net_unix_addr(path, &sa)) {
    mode_t mode = scr_net_unix_mode(readable_all, writable_all);
    int fd;
    if (mode != 0) {
      /* Node's readableAll/writableAll: the socket is bound, put in listening
       * state and chmod'ed inside a private staging directory, every step
       * after it resolved from directory descriptors, and published at the
       * destination name. The mode change therefore never reads the
       * destination, nor anything a symlink there points at: see
       * scr_net_unix_listen_mode. The helper removes everything it created on
       * failure. */
      bool chmod_failed = false;
      fd = scr_net_unix_listen_mode(path, backlog, mode, &err, &chmod_failed);
      if (fd < 0 && chmod_failed) return err; /* thrown as 'uv_pipe_chmod' */
    } else {
      /* No option asks for a mode, so nothing reads the name after bind() and
       * the socket binds at the destination itself, which makes every
       * failure — a name ending in '/' included — the bind's own answer.
       * bind() creates the socket file, which splits these failures in two: a
       * failed bind removed nothing and leaves nothing behind, while a failed
       * listen() closes the descriptor and removes the file the bind created
       * (libuv's pipe close does the same). Each arm reads the failing call's
       * errno before close and unlink can overwrite it. */
      fd = socket(AF_UNIX, SOCK_STREAM, 0);
      if (fd < 0) {
        fputs("scriptc: socket() failed\n", stderr);
        abort();
      }
      scr_net_nonblock(fd);
      if (bind(fd, (struct sockaddr *)&sa, sizeof sa) != 0) {
        err = errno;
        close(fd);
        fd = -1;
      } else if (listen(fd, backlog) != 0) {
        err = errno;
        close(fd);
        (void)unlink(path->data);
        fd = -1;
      }
    }
    if (fd >= 0) {
      s->fd = fd;
      s->listening = true;
      s->emit_listening = true;
      scr_str_release(s->unix_path);
      s->unix_path = scr_str_retain(path);
      scr_net_watch_read(fd, s, true);
      scr_net_server_register(s);
      scr_net_dc_listen_end(s);
      return 0;
    }
  } else {
    err = errno;
  }
#endif
  /* libuv's uv_pipe_bind reports ENOENT as EACCES, as Windows does */
  if (err == ENOENT) err = EACCES;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "listen ");
  scr_jb_puts(&b, scr_net_unix_errname(err));
  scr_jb_puts(&b, ": ");
  scr_jb_puts(&b, scr_net_unix_reason(err));
  scr_jb_putc(&b, ' ');
  scr_jb_write(&b, path->data, path->len);
  if (!s->pending_err) s->pending_err = scr_jb_finish(&b);
  else scr_str_release(scr_jb_finish(&b));
  scr_net_dc_listen_error(s, s->pending_err);
  scr_net_server_register(s); /* the sweep delivers the failure */
  return 0;
}

void scr_net_listen_path(ScrNetServer *s, ScrStr *path /*borrowed*/,
                         ScrClosure *cb /*moves, nullable*/) {
  /* Neither option is set here, so the chmod cannot fail. */
  (void)scr_net_listen_path_impl(s, path, 511, cb, false, false, true);
}

/* ── the caller-lookup dial (net.connect with a lookup option) ─────────
 *
 * portless's createLoopbackConnection: connect({ host, port,
 * autoSelectFamily: true, lookup }) — the runtime invokes the caller's
 * resolver exactly as Node does (lookup(hostname, options, callback))
 * and dials its answered addresses IN ORDER: each connect failure closes
 * the fd and tries the next; the last failure's message is the socket's
 * 'error' (Node's AggregateError under autoSelectFamily is a documented
 * divergence). The answer callback is a runtime-minted closure over the
 * boxed socket whose fn is an emitter-synthesized per-shape thunk (the
 * SNI-answer pattern); late, repeated, or dead-socket answers are
 * ignored. */

/* ── the happy-eyeballs attempt events ───────────────────────────────
 * Node emits 'connectionAttempt' before every connect attempt and
 * 'connectionAttemptFailed' when one fails; 'connectionAttemptTimeout'
 * fires from the per-attempt deadline that starts the next address while
 * the previous one is still pending. This runtime dials inside the
 * caller's stack, so the records queue on the socket and the sweep
 * delivers them (after the 'lookup' records, before the dial's 'error') —
 * a listener attached right after connect() still sees them. */

static void scr_net_attempt_ev_free(ScrNetAttemptEv *ev) {
  scr_str_release(ev->ip);
  scr_str_release(ev->err);
  free(ev);
}

/* Queues one event; `err` is the failure message (NULL for the others). */
static void scr_net_attempt_queue(ScrNetSocket *s, int which, const char *ip, int family,
                                  const char *err) {
  ScrNetAttemptEv *ev = calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->which = which;
  ev->ip = scr_str_new(ip, strlen(ip));
  ev->port = s->peer_port;
  ev->family = family;
  if (err != NULL) ev->err = scr_str_new(err, strlen(err));
  ScrNetAttemptEv **tail = &s->attempt_evs;
  while (*tail != NULL) tail = &(*tail)->next;
  *tail = ev;
  scr_net_work_add(s);
}

/* Delivers the queued attempt events in dial order. */
static void scr_net_attempt_fire(ScrNetSocket *s) {
  while (s->attempt_evs != NULL && !scr_exc_pending()) {
    ScrNetAttemptEv *ev = s->attempt_evs;
    s->attempt_evs = ev->next;
    ScrNetLs *ls = ev->which == SCR_NET_ATTEMPT      ? &s->attempt_ls
                   : ev->which == SCR_NET_ATTEMPT_FAILED ? &s->attempt_fail_ls
                                                         : &s->attempt_timeout_ls;
    if (ls->n > 0) {
      ScrDyn *args[4];
      args[0] = scr_dyn_new_str(ev->ip);
      args[1] = scr_dyn_new_num((double)ev->port);
      args[2] = scr_dyn_new_num((double)ev->family);
      size_t nargs = 3;
      if (ev->which == SCR_NET_ATTEMPT_FAILED) {
        ScrError *e = ev->err != NULL ? scr_system_error_from_message(ev->err) : NULL;
        if (e == NULL) e = scr_error_new(SCR_ERR_ERROR, ev->ip);
        args[3] = scr_dyn_from_error(e);
        scr_error_release(e);
        nargs = 4;
      }
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(ls, &snap);
      scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) {
          ScrDyn *fn = scr_dyn_listener_fn(snap[i].cb);
          scr_dyn_release(scr_dyn_call(fn, args, nargs, "listener"));
          scr_dyn_release(fn);
        }
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      for (size_t i = 0; i < nargs; i++) scr_dyn_release(args[i]);
    }
    scr_net_attempt_ev_free(ev);
  }
}

/* The per-attempt deadline (armed while addresses remain). */
static void scr_net_attempt_cancel(ScrNetSocket *s) {
  if (!s->attempt_armed) return;
  s->attempt_armed = false;
  if (scr_net_poller != NULL) scrp_timer_cancel(scr_net_poller, &s->attempt_timer);
}

static void scr_net_attempt_arm(ScrNetSocket *s) {
  if (scr_net_poller == NULL || s->fd < 0) return;
  scr_net_attempt_cancel(s);
  /* the process-wide budget as set (the connect option's <10 floor is
   * applied where the option is validated) */
  double ms = s->attempt_ms > 0 ? s->attempt_ms : 250;
  (void)scrp_timer_arm(scr_net_poller, &s->attempt_timer, ms, &s->attempt_timer);
  s->attempt_armed = true;
}

static void scr_net_sock_dial_next(ScrNetSocket *s);

/* The deadline elapsed: Node records ETIMEDOUT for this attempt, emits
 * 'connectionAttemptTimeout', drops the pending handle and dials the next
 * address. */
static void scr_net_attempt_timed_out(ScrNetSocket *s) {
  s->attempt_armed = false;
  if (!s->connecting || s->fd < 0) return;
  char msg[128];
  snprintf(msg, sizeof msg, "connect ETIMEDOUT %s:%d", s->peer_ip, s->peer_port);
  scr_net_attempt_queue(s, SCR_NET_ATTEMPT_TIMEOUT, s->peer_ip, s->attempt_family, NULL);
  scr_str_release(s->dial_err);
  s->dial_err = scr_str_new(msg, strlen(msg));
  s->dial_err_code = NULL;
  scr_net_close_fd_raw(s->fd);
  s->fd = -1;
  s->read_armed = s->write_armed = false;
  s->connecting = false;
  scr_net_sock_dial_next(s);
}

/* Dials one IP now. Success (established or in progress) answers true;
 * failure records the message (LAST-wins — the retry chain's contract),
 * closes any fd, and answers false without emitting. */
/* connect({ localAddress, localPort }): Node's internalConnect binds the
 * local address before the socket joins the peer. 0 = bound or nothing to
 * bind; -1 = the bind failed, and err carries Node's
 * ExceptionWithHostPort shape ("bind EADDRNOTAVAIL 192.0.2.1:1234"). */
static int scr_net_sock_bind_local(ScrNetSocket *s, int fd, int family, char *err, size_t errcap) {
  if (!s->local_set && s->local_port == 0) return 0;
  const char *addr = s->local_set ? s->local_ip : (family == 6 ? "::" : "0.0.0.0");
  int rc;
  if (family == 6) {
    struct sockaddr_in6 b;
    memset(&b, 0, sizeof b);
    b.sin6_family = AF_INET6;
    b.sin6_port = htons((uint16_t)s->local_port);
    if (inet_pton(AF_INET6, addr, &b.sin6_addr) != 1) {
      if (s->local_port != 0) snprintf(err, errcap, "bind EINVAL %s:%d", addr, s->local_port);
      else snprintf(err, errcap, "bind EINVAL %s", addr);
      return -1;
    }
    rc = bind(fd, (struct sockaddr *)&b, sizeof b);
  } else {
    struct sockaddr_in b;
    memset(&b, 0, sizeof b);
    b.sin_family = AF_INET;
    b.sin_port = htons((uint16_t)s->local_port);
    if (inet_pton(AF_INET, addr, &b.sin_addr) != 1) {
      if (s->local_port != 0) snprintf(err, errcap, "bind EINVAL %s:%d", addr, s->local_port);
      else snprintf(err, errcap, "bind EINVAL %s", addr);
      return -1;
    }
    rc = bind(fd, (struct sockaddr *)&b, sizeof b);
  }
  if (rc != 0) {
    /* Node's ExceptionWithHostPort text names the endpoint, and omits
     * the port when the request left it at 0 ("bind EADDRNOTAVAIL
     * 192.0.2.1", not "192.0.2.1:0"). */
    if (s->local_port != 0) snprintf(err, errcap, "bind %s %s:%d", scr_net_errname(errno), addr, s->local_port);
    else snprintf(err, errcap, "bind %s %s", scr_net_errname(errno), addr);
    return -1;
  }
  return 0;
}

static bool scr_net_sock_dial_ip(ScrNetSocket *s, const ScrStr *ip) {
  char h[64];
  snprintf(h, sizeof h, "%.*s", (int)(ip->len < 63 ? ip->len : 63), ip->data);
  snprintf(s->peer_ip, sizeof s->peer_ip, "%s", h);
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
  }
  char msg[160];
  if (!sa) {
    /* a non-IP answer: the lookup was supposed to resolve — Node's
     * lookup-failure shape */
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_new(msg, strlen(msg));
    s->dial_err_code = NULL;
    return false;
  }
  int family = sa->sa_family == AF_INET6 ? 6 : 4;
  scr_net_attempt_queue(s, SCR_NET_ATTEMPT, h, family, NULL);
  snprintf(s->attempt_ip, sizeof s->attempt_ip, "%s", h);
  s->attempt_family = family;
  if (s->attempted != NULL) {
    char addr[96];
    int len = snprintf(addr, sizeof addr, "%s:%d", h, s->peer_port);
    ScrStr *text = scr_str_new(addr, len < 0 ? 0 : (size_t)len);
    scr_dyn_arr_push(s->attempted, scr_dyn_new_str(text));
    scr_str_release(text);
  }
  int fd;
  if (s->adopt_fd >= 0) {
    /* connect({ fd }): the descriptor Node's createHandle adopted */
    fd = s->adopt_fd;
    s->adopt_fd = -1;
  } else {
    fd = socket(sa->sa_family, SOCK_STREAM, 0);
    if (fd < 0) {
      fputs("scriptc: socket() failed\n", stderr);
      abort();
    }
    scr_net_nonblock(fd);
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  }
  char bind_err[128];
  if (scr_net_sock_bind_local(s, fd, family, bind_err, sizeof bind_err) != 0) {
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_new(bind_err, strlen(bind_err));
    s->dial_err_code = NULL;
    close(fd);
    return false;
  }
  int rc = connect(fd, sa, salen);
  if (rc == 0 || errno == EINPROGRESS) {
    s->fd = fd;
    s->connecting = true;
    scr_net_sock_touch(s); /* a timeout set before connect() starts now */
    scr_net_sock_update_write(s);
    if (s->dial_i < s->dial_n) scr_net_attempt_arm(s);
    else scr_net_attempt_cancel(s);
    return true;
  }
  snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(errno), s->peer_ip, s->peer_port);
  scr_str_release(s->dial_err);
  s->dial_err = scr_str_new(msg, strlen(msg));
  s->dial_err_code = NULL;
  close(fd);
  scr_net_attempt_queue(s, SCR_NET_ATTEMPT_FAILED, h, family, msg);
  return false;
}

/* Dials the next answered addresses until one starts; exhaustion flags
 * the deferred 'error' + 'close' (the last dial's message stands). */
static void scr_net_sock_dial_next(ScrNetSocket *s) {
  /* Node's autoSelectFamilyAttemptedAddresses: present (an empty list the
   * dials append to) once the family autoselection algorithm tries more
   * than one address. */
  if (s->attempted == NULL && s->dial_n > 1) s->attempted = scr_dyn_new_arr();
  while (s->dial_i < s->dial_n) {
    const ScrStr *ip = s->dial_ips[s->dial_i++];
    if (scr_net_sock_dial_ip(s, ip)) return;
  }
  /* exhausted: the last failure surfaces now */
  scr_net_attempt_cancel(s);
  if (s->dial_err != NULL && s->pending_err == NULL) {
    s->pending_err = s->dial_err;
    s->dial_err = NULL;
    s->pending_code = s->dial_err_code;
    s->dial_err_code = NULL;
  }
  s->connecting = false;
  s->had_error = true;
  s->emit_close = true;
  scr_net_work_add(s);
}

/* The connect options' per-attempt budget: Node's validateInt32-from-1
 * ladder and its sub-10ms clamp, answered as -1 for the process-wide
 * default (an absent option, or the lowering's undefined stand-in).
 * False with the exception pending. */
static bool scr_net_lookup_budget(const ScrDyn *attempt, double *out) {
  *out = -1;
  if (scr_net_attempt_absent(attempt)) return true;
  if (!scr_net_attempt_timeout_chk(attempt, "options.autoSelectFamilyAttemptTimeout"))
    return false;
  *out = attempt->v.num < 10 ? 10 : attempt->v.num;
  return true;
}

ScrNetSocket *scr_net_connect_lookup(double port, ScrStr *host /*borrowed*/,
                                      ScrClosure *lookup /*moves*/, void *answer_fn,
                                      const ScrDyn *attempt /*borrowed, nullable*/) {
  double budget;
  if (!scr_net_host_chk(host) || !scr_net_lookup_budget(attempt, &budget)) {
    scr_closure_release(lookup);
    return NULL;
  }
  ScrNetSocket *s = scr_net_sock_new();
  if (budget > 0) s->attempt_ms = budget;
  s->peer_port = (int)port;
  snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s",
           (int)(host->len < 63 ? host->len : 63), host->data);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true; /* logically connecting while the lookup decides */
  s->lookup_wait = true;
  scr_net_sock_register(s);
  if (scr_net_dc_client_socket(s) && (s->wr_done || s->rd_eof || s->close_emitted)) {
    scr_closure_release(lookup);
    return s;
  }
  ScrClosure *ans = scr_closure_new(answer_fn, 1);
  ScrBox *box = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(box, scr_net_sock_retain(s));
  ans->caps[0] = box;
  /* the lookup owns its +1 params per the universal convention; options
   * crosses as the dyn undefined (Node passes its option bag — the
   * lowered resolver shape types it `unknown` and portless ignores it) */
  ((void (*)(ScrClosure *, ScrStr *, ScrDyn *, ScrClosure *))lookup->fn)(
      lookup, scr_str_retain(host), scr_dyn_undefined(), ans);
  scr_closure_release(lookup);
  /* a synchronous throw inside the lookup left the exception pending —
   * the emitter's may-throw check unwinds past this return */
  return s;
}

/* The callback a checked-dynamic lookup function receives (Node's own
 * shape, `(err, address, family)`): with `all: true` the address is a list
 * of { address, family } records, otherwise one address string. caps[0]
 * boxes the socket, as for the typed answer closure. */
static ScrDyn *scr_net_lookup_dyn_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  const ScrDyn *err = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *addr = argc > 1 ? args[1] : scr_dyn_undefined();
  ScrStr *msg = NULL;
  ScrArr *ips = NULL;
  bool failed = scr_dyn_truthy(err);
  if (failed) {
    const ScrDyn *m = err->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(err, "message", 7) : NULL;
    msg = m != NULL && m->kind == SCR_DYN_STR ? scr_str_retain(m->v.str) : scr_dyn_string_coerce_js(err);
  } else {
    ScrDyn *view = addr->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(addr) : NULL;
    const ScrDyn *list = view != NULL ? view : addr;
    ips = scr_arr_new(SCR_ELEM_STR, 0);
    if (list->kind == SCR_DYN_STR) {
      scr_arr_push_ref(ips, scr_str_retain(list->v.str));
    } else if (list->kind == SCR_DYN_ARR) {
      for (size_t i = 0; i < list->v.arr.len; i++) {
        const ScrDyn *entry = list->v.arr.items[i];
        ScrDyn *ev = entry->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(entry) : NULL;
        const ScrDyn *rec = ev != NULL ? ev : entry;
        const ScrDyn *a = rec->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(rec, "address", 7) : NULL;
        if (a != NULL && a->kind == SCR_DYN_STR) scr_arr_push_ref(ips, scr_str_retain(a->v.str));
        scr_dyn_release(ev);
      }
    }
    scr_dyn_release(view);
  }
  scr_net_lookup_answer(clo, failed, msg, ips);
  scr_str_release(msg);
  if (ips != NULL) scr_arr_release(ips);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* net.connect({ host, port, lookup }) with a lookup of Node's own type
 * (`(hostname, options, callback)` whose callback takes a string or an
 * address list), held as a checked-dynamic function: the runtime calls it
 * as Node's autoSelectFamily dial does, with { hints, all: true }, and dials
 * the answered addresses in order. NULL with the exception pending. */
ScrNetSocket *scr_net_connect_lookup_dyn(double port, ScrStr *host /*borrowed*/,
                                          const ScrDyn *lookup /*borrowed*/,
                                          const ScrDyn *attempt /*borrowed, nullable*/) {
  double budget;
  if (!scr_net_host_chk(host) || !scr_net_lookup_budget(attempt, &budget)) return NULL;
  ScrNetSocket *s = scr_net_sock_new();
  if (budget > 0) s->attempt_ms = budget;
  s->peer_port = (int)port;
  snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s",
           (int)(host->len < 63 ? host->len : 63), host->data);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true;
  s->lookup_wait = true;
  scr_net_sock_register(s);
  if (scr_net_dc_client_socket(s) && (s->wr_done || s->rd_eof || s->close_emitted)) return s;
  ScrClosure *ans = scr_closure_new((void *)&scr_net_lookup_dyn_thunk, 1);
  ScrBox *box = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(box, scr_net_sock_retain(s));
  ans->caps[0] = box;
  ScrDyn *callback = scr_dyn_new_func(ans, &scr_net_lookup_dyn_thunk, 3, "(err, address, family)", "callback");
  ScrDyn *options = scr_dyn_new_obj();
#ifndef _WIN32
  scr_dyn_obj_set(options, "hints", 5, scr_dyn_new_num((double)AI_ADDRCONFIG));
#endif
  scr_dyn_obj_set(options, "all", 3, scr_dyn_new_bool(true));
  ScrDyn *name = scr_dyn_new_str(host);
  ScrDyn *args[3] = { name, options, callback };
  scr_dyn_release(scr_dyn_call(lookup, args, 3, "lookup"));
  scr_dyn_release(name);
  scr_dyn_release(options);
  scr_dyn_release(callback);
  return s;
}

/* The answer closure's runtime half (its fn is the emitted per-shape
 * thunk; caps[0] boxes the socket). msg/ips are borrowed (nullable). */
void scr_net_lookup_answer(ScrClosure *self, bool has_err, ScrStr *msg /*borrowed, nullable*/,
                            ScrArr *ips /*borrowed, nullable*/) {
  ScrNetSocket *s = (ScrNetSocket *)scr_box_get_ref(self->caps[0]);
  if (s == NULL) return;
  if (!s->lookup_wait || s->close_emitted || s->fd >= 0) {
    scr_net_sock_release(s);
    return; /* late/repeated/dead-socket answers: the first decided */
  }
  s->lookup_wait = false;
  size_t n = ips != NULL ? (size_t)scr_arr_len(ips) : 0;
  if (has_err || n == 0) {
    /* lookup failure: the deferred 'error' (Node defers these too); an
     * EMPTY answer wears getaddrinfo's shape */
    if (msg != NULL && msg->len > 0) {
      scr_str_release(s->pending_err);
      s->pending_err = scr_str_retain(msg);
    } else if (s->pending_err == NULL) {
      char fb[160];
      snprintf(fb, sizeof fb, "getaddrinfo ENOTFOUND %s", s->peer_ip);
      s->pending_err = scr_str_new(fb, strlen(fb));
    }
    s->connecting = false;
    s->had_error = true;
    s->emit_close = true;
    scr_net_work_add(s);
    scr_net_sock_release(s);
    return;
  }
  s->dial_ips = malloc(n * sizeof *s->dial_ips);
  if (!s->dial_ips) scr_net_oom();
  for (size_t i = 0; i < n; i++) s->dial_ips[i] = (ScrStr *)scr_arr_get_ref(ips, (double)i);
  s->dial_n = n;
  s->dial_i = 0;
  scr_net_sock_dial_next(s);
  scr_net_sock_release(s);
}

/* ── the socket surface ──────────────────────────────────────────────── */

bool scr_net_sock_write_str(ScrNetSocket *s, ScrStr *data /*borrowed*/) {
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  bool ok = scr_net_sock_user_write(s, bytes, data->len);
  scr_str_utf8_end(owned);
  return ok;
}

bool scr_net_sock_write_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  return scr_net_sock_user_write(s, (const char *)data->data,
                                 (data->len * scr_bytes_elem_size(data->elem)));
}

/* socket.writableLength: Node's state.length, the length of every write
 * not yet completely sent. */
double scr_net_sock_writable_length(ScrNetSocket *s) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  return (double)w->wpending;
}

/* socket.writableNeedDrain: a write answered false and 'drain' has not
 * fired, on a socket whose write half is open (including one still
 * waiting to dial). */
bool scr_net_sock_writable_need_drain(ScrNetSocket *s) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  return w->need_drain && scr_net_sock_write_open(w);
}

/* on('drain') / once('drain'). */
void scr_net_sock_on_drain(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->drain_ls, cb, NULL, once);
}

void scr_net_sock_end(ScrNetSocket *s) {
  if (s->adopted_by != NULL) {
    scr_net_sock_end(s->adopted_by);
    return;
  }
  if ((s->fd < 0 && !s->linked) || s->wr_ending) return;
  s->wr_ending = true;
  scr_als_ctx_release(s->end_ctx);
  s->end_ctx = scr_als_capture();
  scr_net_sock_maybe_finish_write(s);
  if (s->rd_eof && s->wr_done) scr_net_sock_close_fd(s);
}

void scr_net_sock_end_str(ScrNetSocket *s, ScrStr *data /*borrowed*/) {
  scr_net_sock_write_str(s, data);
  scr_net_sock_end(s);
}

void scr_net_sock_end_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  scr_net_sock_write_bytes(s, data);
  scr_net_sock_end(s);
}

/* socket.write(data, encoding): Node encodes the string like Buffer.from's
 * (its encoding ladder; an unknown name throws ERR_UNKNOWN_ENCODING
 * catchably), then the bytes take the ordinary write path. */
bool scr_net_sock_write_encoded(ScrNetSocket *s, ScrStr *data /*borrowed*/,
                                ScrStr *enc /*borrowed*/) {
  ScrBytes *b = scr_bytes_from_str_checked(data, enc); /* +1, or NULL with the exception pending */
  if (b == NULL) return false;
  bool ok = scr_net_sock_write_bytes(s, b);
  scr_bytes_release(b);
  return ok;
}

/* socket.end(data, encoding): the same encoding ladder, then the end. */
void scr_net_sock_end_encoded(ScrNetSocket *s, ScrStr *data /*borrowed*/,
                              ScrStr *enc /*borrowed*/) {
  ScrBytes *b = scr_bytes_from_str_checked(data, enc);
  if (b == NULL) return;
  scr_net_sock_end_bytes(s, b);
  scr_bytes_release(b);
}

/* The encoding beside a Buffer chunk: Writable validates it ("Buffer.isEncoding,
 * plus the exact 'buffer' spelling") and then ignores it. An unknown name
 * throws Node's ERR_UNKNOWN_ENCODING catchably. */
static bool scr_net_write_encoding_ok(const ScrStr *enc) {
  if (enc->len == 0) return true; /* an empty name reads as utf8 */
  if (enc->len == 6 && memcmp(enc->data, "buffer", 6) == 0) return true;
  if (scr_bytes_is_encoding(enc)) return true;
  /* unknown: Node's ERR_UNKNOWN_ENCODING (the throw is pending) */
  ScrStr *norm = scr_bytes_normalize_encoding(enc);
  if (norm != NULL) scr_str_release(norm);
  return false;
}

/* socket.write(data, encoding) with a Buffer chunk: validated, ignored. */
bool scr_net_sock_write_bytes_encoded(ScrNetSocket *s, ScrBytes *data /*borrowed*/,
                                      ScrStr *enc /*borrowed*/) {
  if (!scr_net_write_encoding_ok(enc)) return false;
  return scr_net_sock_write_bytes(s, data);
}

/* socket.end(data, encoding) with a Buffer chunk. */
void scr_net_sock_end_bytes_encoded(ScrNetSocket *s, ScrBytes *data /*borrowed*/,
                                    ScrStr *enc /*borrowed*/) {
  if (!scr_net_write_encoding_ok(enc)) return;
  scr_net_sock_end_bytes(s, data);
}

/* socket.pause(): reads stay off — the kernel buffer (and TCP flow
 * control) holds arrived bytes. Delivery restarts on
 * resume(), always from the poller/sweep, never this stack. Answers the
 * socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_pause(ScrNetSocket *s) {
  s->user_paused = true;
  if (s->tops != NULL && s->tops->flow != NULL) s->tops->flow(s->tctx, true);
  scr_net_sock_update_read(s);
  return scr_net_sock_retain(s);
}

/* Stops (hold) or restarts reads for a protocol consumer that has
 * buffered as much as it accepts, as Node's readStop when push() returns
 * false. Separate from pause()/resume(), which stay the user's. */
void scr_net_sock_hold(ScrNetSocket *s, bool hold) {
  if (s->hold == hold) return;
  s->hold = hold;
  scr_net_sock_update_read(s);
}

/* socket.resume(): flowing mode — a consumer even with no 'data'
 * listener (arrived bytes discard, so 'end' can be reached, Node's
 * resumed-but-unconsumed stream). Buffered bytes deliver from the next
 * sweep (flags_pending sees the flowing consumer), not this stack.
 * Answers the socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_resume(ScrNetSocket *s) {
  s->user_paused = false;
  s->flowing = true;
  /* a linked socket has no descriptor readiness to wake it: the buffered
   * plaintext and the inner stream's queue deliver from a fresh pass */
  if (s->linked) scr_net_sock_link_schedule(s);
  if (s->tops != NULL && s->tops->flow != NULL) s->tops->flow(s->tctx, false);
  scr_net_sock_update_read(s);
  return scr_net_sock_retain(s);
}

/* socket.setNoDelay(enable): TCP_NODELAY on the live fd (client dials
 * already set it — Node's default there is off, a documented divergence
 * in the dial path; this call makes the state explicit either way).
 * Answers the socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_set_nodelay(ScrNetSocket *s, bool enable) {
  if (s->fd >= 0) {
    int v = enable ? 1 : 0;
    setsockopt(s->fd, IPPROTO_TCP, TCP_NODELAY, &v, sizeof v);
  }
  return scr_net_sock_retain(s);
}

/* socket.setNoDelay(enable) with the argument as the program wrote it:
 * Node's `Boolean(enable === undefined ? true : enable)` — a missing or
 * undefined argument means true. ToBoolean never runs program code, so
 * there is no pending-exception case. */
ScrNetSocket *scr_net_sock_set_nodelay_dyn(ScrNetSocket *s, const ScrDyn *enable) {
  bool on = enable == NULL || enable->kind == SCR_DYN_UNDEF || scr_dyn_truthy(enable);
  return scr_net_sock_set_nodelay(s, on);
}

/* socket.setKeepAlive(enable, delay): caches the state (Node's
 * kSetKeepAlive*) and applies it to a live descriptor; called before the
 * handle exists, afterConnect applies it. The delay is truncated to whole
 * seconds (~~), so a sub-second delay leaves TCP_KEEPIDLE alone. */
void scr_net_sock_set_keepalive(ScrNetSocket *s, bool enable, double delay_ms) {
  s->ka_set = true;
  s->ka_enable = enable;
  double seconds = delay_ms > 0 && isfinite(delay_ms) ? trunc(delay_ms / 1000.0) : 0;
  s->ka_delay_s = seconds < 1 ? 0 : seconds > 2147483647.0 ? 2147483647 : (int)seconds;
  scr_net_keepalive_apply(s);
}

/* setKeepAlive's interval/count knobs: TCP_KEEPINTVL and TCP_KEEPCNT where
 * the platform has them (best-effort, like Node's libuv call). Seconds,
 * already truncated by the caller; 0 leaves the kernel's value alone. */
static void scr_net_keepalive_tuning(ScrNetSocket *s, int interval_s, int count) {
  if (s->fd < 0) return;
#if defined(TCP_KEEPINTVL)
  if (interval_s > 0)
    setsockopt(s->fd, IPPROTO_TCP, TCP_KEEPINTVL, &interval_s, sizeof interval_s);
#endif
#if defined(TCP_KEEPCNT)
  if (count > 0) setsockopt(s->fd, IPPROTO_TCP, TCP_KEEPCNT, &count, sizeof count);
#endif
}

/* setKeepAlive's cached state on a live descriptor: SO_KEEPALIVE, the
 * initial delay as TCP_KEEPIDLE when the program named a positive one, and
 * the interval/count knobs. A call before the handle exists takes effect
 * here from afterConnect, as Node's does. */
static void scr_net_keepalive_apply(ScrNetSocket *s) {
  if (s->fd < 0) return;
  int value = s->ka_enable ? 1 : 0;
  setsockopt(s->fd, SOL_SOCKET, SO_KEEPALIVE, &value, sizeof value);
  if (!s->ka_enable) return;
  if (s->ka_delay_s > 0) {
#if defined(TCP_KEEPIDLE)
    setsockopt(s->fd, IPPROTO_TCP, TCP_KEEPIDLE, &s->ka_delay_s, sizeof s->ka_delay_s);
#elif defined(TCP_KEEPALIVE)
    setsockopt(s->fd, IPPROTO_TCP, TCP_KEEPALIVE, &s->ka_delay_s, sizeof s->ka_delay_s);
#endif
  }
  scr_net_keepalive_tuning(s, s->ka_interval_s, s->ka_count);
}

/* ~~(ms / 1000) over a value ToNumber may have made NaN or infinite:
 * truncate toward zero, answer 0 for the non-finite cases (as ~~ does). */
static int scr_net_keepalive_seconds(double ms) {
  if (!isfinite(ms)) return 0;
  double s = trunc(ms / 1000.0);
  if (!(s > 0)) return 0;
  return s > 2147483647.0 ? 2147483647 : (int)s;
}

/* The count knob: passed through as a number, and ignored by the tuning
 * call unless it is a positive finite one, as libuv does. */
static int scr_net_keepalive_count(double n) {
  if (!isfinite(n) || !(n > 0)) return 0;
  return n > 2147483647.0 ? 2147483647 : (int)n;
}

/* socket.setKeepAlive(options): Node's object form — enable =
 * Boolean(options.enable), initialDelay/interval in milliseconds truncated
 * to whole seconds (~~), count passed through. The value checks are the
 * property reads of a plain object, so a missing property is undefined and
 * the coercions above apply. False with the exception pending when a
 * value's ToNumber throws (Node's ~~ runs the same hooks). */
bool scr_net_sock_set_keepalive_opts(ScrNetSocket *s, const ScrDyn *options /*borrowed*/) {
  /* A named typed record crosses as a capsule: its properties live in the
   * materialized view, which is what Node's reads would find. */
  ScrDyn *view =
      options->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(options) : NULL;
  if (options->kind == SCR_DYN_TYPED_REF && scr_exc_pending()) {
    scr_dyn_release(view);
    return false;
  }
  const ScrDyn *bag = view != NULL ? view : options;
  ScrDyn *enable = scr_dyn_obj_get(bag, "enable", 6);
  ScrDyn *delay = scr_dyn_obj_get(bag, "initialDelay", 12);
  ScrDyn *interval = scr_dyn_obj_get(bag, "interval", 8);
  ScrDyn *count = scr_dyn_obj_get(bag, "count", 5);
  /* Node's function reads all four properties before any ToNumber runs.
   * The coercions below call the values' hooks, which may remove a sibling
   * property from the bag and release the value a later step reads, so each
   * read is held until the call is done. */
  ScrDyn **held[] = { &enable, &delay, &interval, &count };
  for (size_t i = 0; i < sizeof held / sizeof held[0]; i++)
    if (*held[i] != NULL) scr_dyn_retain(*held[i]);
  bool on = enable != NULL && scr_dyn_truthy(enable);
  double delay_ms = 0, interval_ms = 0, count_n = 0;
  bool ok = true;
  if (delay != NULL && !scr_dyn_number_coerce_js(delay, &delay_ms)) ok = false;
  bool has_interval = interval != NULL && interval->kind != SCR_DYN_UNDEF;
  if (ok && has_interval && !scr_dyn_number_coerce_js(interval, &interval_ms)) ok = false;
  bool has_count = count != NULL && count->kind != SCR_DYN_UNDEF;
  if (ok && has_count && !scr_dyn_number_coerce_js(count, &count_n)) ok = false;
  if (ok) {
    /* Node keeps the last values on the socket (undefined interval/count
     * included) and applies the whole set, here and again at afterConnect. */
    s->ka_interval_s = has_interval ? scr_net_keepalive_seconds(interval_ms) : 0;
    s->ka_count = has_count ? scr_net_keepalive_count(count_n) : 0;
    int delay_s = scr_net_keepalive_seconds(delay_ms);
    scr_net_sock_set_keepalive(s, on, (double)delay_s * 1000.0);
  }
  for (size_t i = 0; i < sizeof held / sizeof held[0]; i++)
    if (*held[i] != NULL) scr_dyn_release(*held[i]);
  scr_dyn_release(view);
  return ok;
}

/* socket.setKeepAlive([enable][, initialDelay][, interval][, count]) as the
 * program calls it (Node's positional form, and the object form when the
 * first argument is an object). Boolean(enable); initialDelay and interval
 * are milliseconds truncated to whole seconds (~~) with interval applied
 * only when it is not undefined; count is passed through raw. The ToNumber
 * coercions run the value's hooks, so NULL with the exception pending is
 * the answer when one throws. Answers the socket (+1), Node's chaining. */
ScrNetSocket *scr_net_sock_set_keepalive_args_ret(ScrNetSocket *s, const ScrDyn *enable,
                                                   const ScrDyn *delay, const ScrDyn *interval,
                                                   const ScrDyn *count) {
  /* Node's object form: `enable !== null && typeof enable === 'object'` —
   * arrays and handles take this path too, their unnamed members reading as
   * undefined. */
  if (enable != NULL && enable->kind != SCR_DYN_NULL && scr_dyn_is_object(enable)) {
    if (!scr_net_sock_set_keepalive_opts(s, enable)) return NULL;
    return scr_net_sock_retain(s);
  }
  bool on = enable != NULL && enable->kind != SCR_DYN_UNDEF && scr_dyn_truthy(enable);
  double delay_ms = 0;
  if (delay != NULL && delay->kind != SCR_DYN_UNDEF &&
      !scr_dyn_number_coerce_js(delay, &delay_ms))
    return NULL;
  bool has_interval = interval != NULL && interval->kind != SCR_DYN_UNDEF;
  double interval_ms = 0;
  if (has_interval && !scr_dyn_number_coerce_js(interval, &interval_ms)) return NULL;
  bool has_count = count != NULL && count->kind != SCR_DYN_UNDEF;
  double count_n = 0;
  if (has_count && !scr_dyn_number_coerce_js(count, &count_n)) return NULL;
  s->ka_interval_s = has_interval ? scr_net_keepalive_seconds(interval_ms) : 0;
  s->ka_count = has_count ? scr_net_keepalive_count(count_n) : 0;
  int delay_s = scr_net_keepalive_seconds(delay_ms);
  scr_net_sock_set_keepalive(s, on, (double)delay_s * 1000.0);
  return scr_net_sock_retain(s);
}

/* The socket's address family from getsockname (IP_TOS vs IPV6_TCLASS);
 * AF_INET when the descriptor has no name yet. */
static int scr_net_sock_family(ScrNetSocket *s) {
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (s->fd >= 0 && getsockname(s->fd, (struct sockaddr *)&ss, &len) == 0)
    return ss.ss_family;
  return AF_INET;
}

/* Node's ErrnoException from a socket-option call: "<syscall> <CODE>"
 * with code, errno and syscall (the dgram unit's helper). */
static void scr_net_throw_errno(int err, const char *syscall) {
  char text[96];
  int n = snprintf(text, sizeof text, "%s %s", syscall, scr_net_errname(err));
  ScrStr *msg = scr_str_new(text, n < 0 ? 0 : (size_t)n);
  ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
  scr_str_release(msg);
  scr_error_set_code(e, scr_net_errname(err));
  e->system_errno = (double)err;
  e->system_call = scr_str_new(syscall, strlen(syscall));
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

/* socket.setTypeOfService(tos): IP_TOS / IPV6_TCLASS on the live
 * descriptor, cached so a later getTypeOfService (and the connect that has
 * no handle yet) answers it. A failing setsockopt throws Node's
 * ErrnoException; Windows is best-effort, as Node documents. */
ScrNetSocket *scr_net_sock_set_tos(ScrNetSocket *s, double tos) {
  bool changed = !s->tos_set || s->tos != tos;
  s->tos_set = true;
  s->tos = tos;
  /* Node's `if (tos !== this[kSetTOS])` guard: an unchanged value makes no
   * syscall (so it cannot fail a second time). */
  if (s->fd < 0 || !changed) return scr_net_sock_retain(s);
  int value = (int)tos;
  int family = scr_net_sock_family(s);
#if !defined(_WIN32)
  if (setsockopt(s->fd, family == AF_INET6 ? IPPROTO_IPV6 : IPPROTO_IP,
                 family == AF_INET6 ? IPV6_TCLASS : IP_TOS, &value, sizeof value) != 0) {
    scr_net_throw_errno(errno, "setTypeOfService");
    return scr_net_sock_retain(s);
  }
#else
  void *opt = (void *)&value;
  if (family == AF_INET6)
    setsockopt(s->fd, IPPROTO_IPV6, IPV6_TCLASS, opt, sizeof value);
  else
    setsockopt(s->fd, IPPROTO_IP, IP_TOS, opt, sizeof value);
#endif
  return scr_net_sock_retain(s);
}

/* socket.getTypeOfService(): the kernel's value while a descriptor exists
 * (a failing getsockopt throws Node's ErrnoException), the cached one
 * before that, 0 when neither. */
double scr_net_sock_get_tos(ScrNetSocket *s) {
  if (s->fd < 0) return s->tos_set ? s->tos : 0;
  int family = scr_net_sock_family(s);
  int value = 0;
  socklen_t len = sizeof value;
  int rc = family == AF_INET6
               ? getsockopt(s->fd, IPPROTO_IPV6, IPV6_TCLASS, (void *)&value, &len)
               : getsockopt(s->fd, IPPROTO_IP, IP_TOS, (void *)&value, &len);
  if (rc != 0) {
    int err = errno;
#if defined(_WIN32)
    return s->tos_set ? s->tos : 0; /* Node's Windows fallback */
#else
    scr_net_throw_errno(err, "getTypeOfService");
    return 0;
#endif
  }
  return (double)value;
}

/* Node's afterConnect re-applies a TOS set before the handle existed. The
 * value was already bounded by setTypeOfService's validation, and Windows
 * is best-effort (Node ignores the error there), so the call leaves no
 * error to report. */
static void scr_net_sock_apply_tos(ScrNetSocket *s) {
  if (!s->tos_set || s->fd < 0) return;
  int value = (int)s->tos;
  int family = scr_net_sock_family(s);
  int rc = family == AF_INET6
               ? setsockopt(s->fd, IPPROTO_IPV6, IPV6_TCLASS, &value, sizeof value)
               : setsockopt(s->fd, IPPROTO_IP, IP_TOS, &value, sizeof value);
  (void)rc;
}

/* socket.bufferSize: Node's `this._handle ? this.writableLength : undefined`. */
ScrDyn *scr_net_sock_buffer_size(ScrNetSocket *s) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  if (w->fd < 0) return scr_dyn_retain(scr_dyn_undefined());
  return scr_dyn_new_num(scr_net_sock_writable_length(w));
}

/* socket.autoSelectFamilyAttemptedAddresses: the addresses a multi-address
 * dial has tried, undefined until such a dial starts (Node assigns the
 * array only on the multiple-address path). */
ScrDyn *scr_net_sock_attempted_addresses(ScrNetSocket *s) {
  return scr_dyn_retain(s->attempted != NULL ? s->attempted : scr_dyn_undefined());
}

/* end(callback) with a dyn callback: once 'finish', called without
 * arguments. */
void scr_net_sock_on_finish_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/) {
  scr_net_sock_on_finish(s, scr_dyn_listener_closure0(listener));
}

/* socket.destroySoon(): end the write half now, destroy once the FIN is
 * actually out (buffered bytes flush first — Node's 'finish'-then-destroy). */
void scr_net_sock_destroy_soon(ScrNetSocket *s) {
  if (s->fd < 0) return;
  if (s->wr_done) {
    scr_net_sock_close_fd(s);
    return;
  }
  s->destroy_on_finish = true;
  s->wr_ending = true;
  scr_net_sock_maybe_finish_write(s);
}

/* end(callback): fires once the FIN went out ('finish'), from the sweep. */
void scr_net_sock_on_finish(ScrNetSocket *s, ScrClosure *cb /*moves*/) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->finish_ls, cb, NULL, true);
  if (s->wr_done) {
    s->finish_pending = true; /* already finished: next sweep */
    scr_net_work_add(s);
  }
}

/* The context the socket's events run in from now on (borrowed): an HTTP
 * agent hands a pooled socket to another request. */
void scr_net_sock_set_context(ScrNetSocket *s, ScrAlsCtx *ctx) {
  ScrAlsCtx *next = scr_als_ctx_retain(ctx);
  scr_als_ctx_release(s->als);
  s->als = next;
}

/* A write callback runs in the write() call's AsyncLocalStorage context
 * (Node's write request): with a store active, the list holds a closure
 * that enters it around the callback. caps[0] is the callback, caps[1]
 * the context. */
static void *scr_net_ctx_retain_v(void *c) { return scr_als_ctx_retain(c); }
static void scr_net_ctx_release_v(void *c) { scr_als_ctx_release(c); }

static void scr_net_ctx_fire0(ScrClosure *self) {
  ScrClosure *cb = scr_box_get_ref(self->caps[0]);
  ScrAlsCtx *ctx = scr_box_get_ref(self->caps[1]);
  ScrAlsCtx *prev = scr_als_dispatch_enter(ctx);
  ((void (*)(ScrClosure *))cb->fn)(cb);
  scr_als_dispatch_leave(prev);
  scr_als_ctx_release(ctx);
  scr_closure_release(cb);
}

static void scr_net_dyn_fire_arg(ScrClosure *cb, const ScrDyn *arg);

static void scr_net_ctx_fire_arg(ScrClosure *self, const ScrDyn *arg) {
  ScrClosure *cb = scr_box_get_ref(self->caps[0]);
  ScrAlsCtx *ctx = scr_box_get_ref(self->caps[1]);
  ScrAlsCtx *prev = scr_als_dispatch_enter(ctx);
  scr_net_dyn_fire_arg(cb, arg);
  scr_als_dispatch_leave(prev);
  scr_als_ctx_release(ctx);
  scr_closure_release(cb);
}

/* Adds a write callback (moves) with its firing adapter (NULL: a
 * zero-argument closure; scr_net_dyn_fire_arg: a dyn listener). */
static __attribute__((noinline)) ScrClosure *scr_net_bind_write_cb(ScrClosure *cb /*moves*/, void **fn,
                                                                    ScrAlsCtx *active) {
  ScrClosure *bound = scr_closure_new(*fn == NULL ? (void *)scr_net_ctx_fire0 : NULL, 2);
  bound->caps[0] = scr_box_new(SCR_BOX_FUNC);
  scr_box_set_ref(bound->caps[0], cb);
  bound->caps[1] = scr_box_new_obj(scr_net_ctx_retain_v, scr_net_ctx_release_v, NULL);
  scr_box_set_ref(bound->caps[1], scr_als_ctx_retain(active));
  if (*fn != NULL) *fn = (void *)&scr_net_ctx_fire_arg;
  return bound;
}

static void scr_net_sock_add_write_cb(ScrNetSocket *s, ScrClosure *cb, void *fn) {
  ScrAlsCtx *active = *SCR_ALS_SLOT();
  if (active != NULL) cb = scr_net_bind_write_cb(cb, &fn, active);
  scr_net_ls_add(&s->wcb_ls, cb, fn, true);
  scr_net_work_add(s);
}

/* write(chunk, callback): fires when the write buffer drains (this
 * surface's flush moment), from the sweep. */
void scr_net_sock_on_write_flush(ScrNetSocket *s, ScrClosure *cb /*moves*/) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  if (w->write_err_code != NULL) {
    scr_next_tick(cb); /* the rejected write's callback */
    return;
  }
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_add_write_cb(s, cb, NULL);
}

double scr_net_sock_bytes_written(ScrNetSocket *s) { return (double)s->bytes_written; }

/* The prefix of bytes_written the kernel has taken (see the field). */
double scr_net_sock_bytes_flushed(ScrNetSocket *s) { return (double)s->bytes_flushed; }

/* socket.readable: true until the read half is done (peer FIN / destroy). */
bool scr_net_sock_readable(ScrNetSocket *s) {
  if (s->adopted_by != NULL) return scr_net_sock_readable(s->adopted_by);
  /* true until the read half ends or the socket closes; an idle, connecting
   * or constructed socket is still readable, as Node's stream flag says */
  return !s->rd_eof && !s->close_emitted;
}

/* socket.setTimeout(ms): ms > 0 arms the idle timer NOW (Node starts the
 * clock at the call — connecting time counts), ms <= 0 disables.
 *
 * An internal caller that runs the period on the runtime's timer loop
 * (HTTP/2 on Darwin, where the kqueue idle timer does not wake the loop)
 * passes the negated value: socket.timeout still answers the configured
 * value and the socket's own idle timer stays disarmed. The program-facing
 * setTimeout paths reject negative values, so the form is not reachable
 * from a program. */
void scr_net_sock_set_timeout(ScrNetSocket *s, double ms) {
  s->timeout_ever = true;
  if (ms < 0) {
    s->timeout_ms = -ms;
    s->timeout_external = true;
    scr_net_sock_timer_cancel(s);
    return;
  }
  s->timeout_external = false;
  if (ms > 0) {
    /* the value is kept even without a descriptor: a socket configured
     * before connect() keeps its deadline, which the dial arms as soon as
     * the connection starts (so connecting time counts too) */
    s->timeout_ms = ms;
    if (s->fd >= 0) scr_net_sock_timer_arm(s);
    else scr_net_sock_timer_cancel(s);
  } else {
    s->timeout_ms = 0;
    scr_net_sock_timer_cancel(s);
  }
}

/* socket.allowHalfOpen: the constructor's stream option (false unless
 * new net.Socket({ allowHalfOpen: true })). */
bool scr_net_sock_allow_half_open(ScrNetSocket *s) {
  if (s->adopted_by != NULL) return scr_net_sock_allow_half_open(s->adopted_by);
  return s->allow_half_open;
}

/* socket.timeout: the idle timeout setTimeout set — undefined until one
 * was set, 0 once disabled (Node's readout property). +1. */
ScrDyn *scr_net_sock_timeout_get(ScrNetSocket *s) {
  if (s->adopted_by != NULL) return scr_net_sock_timeout_get(s->adopted_by);
  if (!s->timeout_ever) return scr_dyn_undefined();
  return scr_dyn_new_num(s->timeout_ms);
}

void scr_net_sock_on_timeout(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->timeout_ls, cb, NULL, once);
}

/* socket.remoteAddress: the peer's address (+1), cached at first read
 * (Node's _getpeername cache: a value read while connected survives
 * destroy), or NULL — the undefined arm — for a never-read socket after
 * close. A dual-stack accept of an IPv4 peer reads "::ffff:a.b.c.d",
 * like Node. */
/* socket.encrypted: true iff the socket carries a TLS transport (Node
 * types `encrypted: true` on TLSSocket from construction; plain sockets
 * answer the undefined arm — the emitter maps false to it). */
bool scr_net_sock_encrypted(ScrNetSocket *s) { return s->tops != NULL; }

ScrStr *scr_net_sock_remote_address(ScrNetSocket *s) {
  if (s->remote_cache) return scr_str_retain(s->remote_cache);
  /* Node's _getpeername answers {} while connecting */
  if (s->fd < 0 || scr_net_sock_connecting(s)) return NULL;
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (getpeername(s->fd, (struct sockaddr *)&ss, &len) != 0) return NULL;
  char buf[INET6_ADDRSTRLEN];
  const char *out = NULL;
  if (ss.ss_family == AF_INET) {
    out = inet_ntop(AF_INET, &((struct sockaddr_in *)&ss)->sin_addr, buf, sizeof buf);
  } else if (ss.ss_family == AF_INET6) {
    out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&ss)->sin6_addr, buf, sizeof buf);
  }
  if (!out) return NULL;
  s->remote_cache = scr_str_new(out, strlen(out));
  s->remote_v6_cache = ss.ss_family == AF_INET6;
  s->remote_port_cache = ntohs(ss.ss_family == AF_INET6 ? ((struct sockaddr_in6 *)&ss)->sin6_port
                                                         : ((struct sockaddr_in *)&ss)->sin_port);
  return scr_str_retain(s->remote_cache);
}

/* socket.remotePort / remoteFamily: the same cached peer read as
 * remoteAddress; NaN / NULL answer undefined. */
double scr_net_sock_remote_port(ScrNetSocket *s) {
  scr_str_release(scr_net_sock_remote_address(s));
  return s->remote_cache ? (double)s->remote_port_cache : NAN;
}

ScrStr *scr_net_sock_remote_family(ScrNetSocket *s) {
  scr_str_release(scr_net_sock_remote_address(s));
  if (!s->remote_cache) return NULL;
  return s->remote_v6_cache ? scr_str_new("IPv6", 4) : scr_str_new("IPv4", 4);
}

ScrStr *scr_net_sock_servername(ScrNetSocket *s) {
  if (s->tops == NULL || s->tops->servername == NULL) return NULL;
  return s->tops->servername(s->tctx);
}

/* socket.localAddress / localPort / localFamily: read from the open
 * socket (undefined while connecting and after close, as in Node). */
static bool scr_net_sock_local(ScrNetSocket *s, char *addr, size_t cap, int *port, bool *v6) {
  if (s->adopted_by != NULL) return scr_net_sock_local(s->adopted_by, addr, cap, port, v6);
  if (s->fd < 0 || s->connecting || s->dial_deferred || s->lookup_wait) return false;
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (getsockname(s->fd, (struct sockaddr *)&ss, &len) != 0) return false;
  if (ss.ss_family == AF_INET) {
    if (!inet_ntop(AF_INET, &((struct sockaddr_in *)&ss)->sin_addr, addr, (socklen_t)cap)) return false;
    *port = ntohs(((struct sockaddr_in *)&ss)->sin_port);
    *v6 = false;
    return true;
  }
  if (ss.ss_family == AF_INET6) {
    if (!inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&ss)->sin6_addr, addr, (socklen_t)cap)) return false;
    *port = ntohs(((struct sockaddr_in6 *)&ss)->sin6_port);
    *v6 = true;
    return true;
  }
  return false;
}

ScrStr *scr_net_sock_local_address(ScrNetSocket *s) {
  char addr[INET6_ADDRSTRLEN];
  int port;
  bool v6;
  return scr_net_sock_local(s, addr, sizeof addr, &port, &v6) ? scr_str_new(addr, strlen(addr)) : NULL;
}

double scr_net_sock_local_port(ScrNetSocket *s) {
  char addr[INET6_ADDRSTRLEN];
  int port;
  bool v6;
  return scr_net_sock_local(s, addr, sizeof addr, &port, &v6) ? (double)port : NAN;
}

ScrStr *scr_net_sock_local_family(ScrNetSocket *s) {
  char addr[INET6_ADDRSTRLEN];
  int port;
  bool v6;
  if (!scr_net_sock_local(s, addr, sizeof addr, &port, &v6)) return NULL;
  return v6 ? scr_str_new("IPv6", 4) : scr_str_new("IPv4", 4);
}

/* socket.address(): { address, family, port } while the socket has a
 * local address, {} while it connects or once it is destroyed, as Node's
 * _getsockname answers. +1. */
ScrDyn *scr_net_sock_address(ScrNetSocket *s) {
  ScrDyn *out = scr_dyn_new_obj();
  char addr[INET6_ADDRSTRLEN];
  int port;
  bool v6;
  if (s->connecting || !scr_net_sock_local(s, addr, sizeof addr, &port, &v6)) return out;
  ScrStr *a = scr_str_new(addr, strlen(addr));
  scr_dyn_obj_set(out, "address", 7, scr_dyn_new_str(a));
  scr_str_release(a);
  ScrStr *f = v6 ? scr_str_new("IPv6", 4) : scr_str_new("IPv4", 4);
  scr_dyn_obj_set(out, "family", 6, scr_dyn_new_str(f));
  scr_str_release(f);
  scr_dyn_obj_set(out, "port", 4, scr_dyn_new_num((double)port));
  return out;
}

/* socket.resetAndDestroy(): the connection closes with an RST instead of
 * a FIN (SO_LINGER with a zero timeout, then close), like Node's TCP
 * reset; 'close' reports hadError false. A connecting socket resets once
 * it connects: Node registers the reset as a once('connect') listener,
 * so it runs at that place among the 'connect' listeners. A destroyed
 * socket is left as it is, and a TLS socket throws Node's
 * ERR_INVALID_HANDLE_TYPE. +1: chaining. */
static void scr_net_sock_reset_now(ScrNetSocket *s) {
  if (s->fd >= 0) {
    struct linger l;
    l.l_onoff = 1;
    l.l_linger = 0;
    setsockopt(s->fd, SOL_SOCKET, SO_LINGER, (const void *)&l, sizeof l);
  }
  scr_net_sock_destroy(s);
}

static void scr_net_sock_reset_on_connect(ScrClosure *self) {
  ScrNetSocket *s = scr_box_get_ref(self->caps[0]);
  scr_net_sock_reset_now(s);
  scr_net_sock_release(s);
}

ScrNetSocket *scr_net_sock_reset_and_destroy(ScrNetSocket *s) {
  if (scr_net_sock_destroyed(s)) return scr_net_sock_retain(s);
  if (s->tops != NULL) {
    static const char msg[] = "This handle type cannot be sent";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_HANDLE_TYPE");
    return scr_net_sock_retain(s);
  }
  if (s->connecting) {
    ScrClosure *cb = scr_closure_new((void *)&scr_net_sock_reset_on_connect, 1);
    cb->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
    scr_box_set_ref(cb->caps[0], scr_net_sock_retain(s));
    scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  } else {
    scr_net_sock_reset_now(s);
  }
  return scr_net_sock_retain(s);
}


/* ── net.SocketAddress and net.BlockList ──────────────────────────────────
 * Both are native checked-dynamic handles. SocketAddress follows
 * lib/internal/socketaddress.js (the option checks in Node's order, then
 * the address parse, which fails as ERR_INVALID_ADDRESS); BlockList
 * follows lib/internal/blocklist.js over Node's C++ rules: an address
 * matches an address rule when it compares the same, a range when it lies
 * between the ends, and a subnet by prefix. Across families an IPv4
 * address compares as its IPv4-mapped IPv6 form (::ffff:a.b.c.d), as
 * Node's SocketAddress::compare and is_in_network do. */

typedef struct {
  int family;           /* 4 or 6 */
  unsigned char b[16];  /* network order; IPv4 uses the first 4 bytes */
} ScrNetIp;

typedef struct ScrNetSockAddr {
  size_t rc;
  ScrNetIp ip;
  double port;
  double flowlabel;
} ScrNetSockAddr;

static void *scr_net_sockaddr_retain(void *p) {
  ScrNetSockAddr *a = p;
  a->rc++;
  return a;
}

static void scr_net_sockaddr_release(void *p) {
  ScrNetSockAddr *a = p;
  if (a != NULL && --a->rc == 0) free(a);
}

static void scr_net_addr_install(void);
static void scr_net_bound_install(void);

/* uv_ip4_addr / uv_ip6_addr: the IPv6 form may carry a %scope, which the
 * address keeps out of its text, as uv_ip6_name prints it. */
static bool scr_net_ip_parse(const ScrStr *text, int family, ScrNetIp *out) {
  char buf[INET6_ADDRSTRLEN + 64];
  if (text->len >= sizeof buf || memchr(text->data, '\0', text->len) != NULL) return false;
  memcpy(buf, text->data, text->len);
  buf[text->len] = '\0';
  memset(out, 0, sizeof *out);
  out->family = family;
  if (family == 4) return inet_pton(AF_INET, buf, out->b) == 1;
  char *pct = strchr(buf, '%');
  if (pct != NULL) *pct = '\0';
  return inet_pton(AF_INET6, buf, out->b) == 1;
}

static ScrStr *scr_net_ip_text(const ScrNetIp *ip) {
  char buf[INET6_ADDRSTRLEN];
  if (!inet_ntop(ip->family == 4 ? AF_INET : AF_INET6, ip->b, buf, sizeof buf)) buf[0] = '\0';
  return scr_str_new(buf, strlen(buf));
}

static ScrDyn *scr_net_sockaddr_box(const ScrNetIp *ip, double port, double flowlabel) {
  scr_net_addr_install();
  ScrNetSockAddr *a = malloc(sizeof *a);
  if (!a) scr_net_oom();
  a->rc = 1;
  a->ip = *ip;
  a->port = port;
  a->flowlabel = flowlabel;
  ScrDyn *box = scr_dyn_new_handle(a, SCR_DYNH_NET_SOCKET_ADDRESS);
  scr_net_sockaddr_release(a);
  return box;
}

static const ScrNetSockAddr *scr_net_sockaddr_of(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_HANDLE || v->v.handle.tag != SCR_DYNH_NET_SOCKET_ADDRESS) return NULL;
  return (const ScrNetSockAddr *)v->v.handle.ptr;
}

static ScrDyn *scr_net_dyn_str(const char *s) {
  ScrStr *str = scr_str_new(s, strlen(s));
  ScrDyn *d = scr_dyn_new_str(str);
  scr_str_release(str);
  return d;
}

/* { address, port, family, flowlabel }: toJSON() and the inspect view. */
static ScrDyn *scr_net_sockaddr_detail(const ScrNetSockAddr *a) {
  ScrDyn *out = scr_dyn_new_obj();
  ScrStr *text = scr_net_ip_text(&a->ip);
  scr_dyn_obj_set(out, "address", 7, scr_dyn_new_str(text));
  scr_str_release(text);
  scr_dyn_obj_set(out, "port", 4, scr_dyn_new_num(a->port));
  scr_dyn_obj_set(out, "family", 6, scr_net_dyn_str(a->ip.family == 4 ? "ipv4" : "ipv6"));
  scr_dyn_obj_set(out, "flowlabel", 9, scr_dyn_new_num(a->flowlabel));
  return out;
}

/* The inspect text of a SocketAddress, as ERR_INVALID_ARG_VALUE's
 * "Received" renders it. */
static int scr_net_sockaddr_inspect_text(const ScrNetSockAddr *a, char *out, size_t cap) {
  char ip[INET6_ADDRSTRLEN];
  if (!inet_ntop(a->ip.family == 4 ? AF_INET : AF_INET6, a->ip.b, ip, sizeof ip)) ip[0] = '\0';
  char port[48], flow[48];
  scr_num_received(a->port, port);
  scr_num_received(a->flowlabel, flow);
  return snprintf(out, cap, "SocketAddress { address: '%s', port: %s, family: '%s', flowlabel: %s }", ip,
                  port, a->ip.family == 4 ? "ipv4" : "ipv6", flow);
}

static bool scr_net_is_plain_object(const ScrDyn *v) {
  return v->kind == SCR_DYN_OBJ;
}

/* ERR_OUT_OF_RANGE: The value of "<name>" is out of range. It must be <range>. Received <n> */
static void scr_net_out_of_range(const char *name, const char *range, double got) {
  char rec[48], msg[256];
  scr_num_received(got, rec);
  int n = snprintf(msg, sizeof msg, "The value of \"%s\" is out of range. It must be %s. Received %s", name,
                   range, rec);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, n < 0 ? 0 : (size_t)n, "ERR_OUT_OF_RANGE");
}

static void scr_net_invalid_address(void) {
  static const char msg[] = "Invalid socket address";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_INVALID_ADDRESS");
}

/* Node's validatePort over an option bag's port (SocketAddress's and
 * BoundSocket's): a number in range, or a string whose Number() is one
 * (surrounding whitespace is fine, an empty string is not). Anything else
 * is ERR_SOCKET_BAD_PORT with the value's specific-type tail. */
static bool scr_net_validate_port(const ScrDyn *port, const char *name, double *out) {
  double n = 0;
  bool ok = false;
  if (port->kind == SCR_DYN_NUM) {
    n = port->v.num;
    ok = true;
  } else if (port->kind == SCR_DYN_STR) {
    ScrStr *ps = scr_str_retain(port->v.str);
    ScrStr *trimmed = scr_str_trim(ps);
    ok = trimmed->len > 0;
    scr_str_release(trimmed);
    n = scr_string_to_number(ps);
    scr_str_release(ps);
  }
  ok = ok && n == n && n >= 0 && n <= 4294967295.0 && trunc(n) == n && n <= 65535;
  if (!ok) {
    char detail[64], msg[192];
    const char *d = scr_dyn_specific_type(port, detail, sizeof detail);
    int len = snprintf(msg, sizeof msg, "%s should be >= 0 and < 65536. Received %s.", name, d);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, len < 0 ? 0 : (size_t)len, "ERR_SOCKET_BAD_PORT");
    return false;
  }
  *out = n;
  return true;
}

/* new SocketAddress(options): validateObject, the destructuring defaults
 * (the address default reads the family as given), the family switch
 * after toLowerCase(), validateString(address), validatePort(port) and
 * validateUint32(flowlabel), then the address parse. NULL with the
 * exception pending on failure. */
static ScrDyn *scr_net_sockaddr_from_options(const ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_UNDEF) options = NULL;
  else if (!scr_net_is_plain_object(options)) {
    scr_dyn_arg_type_fail("options", "of type object", options);
    return NULL;
  }
  const ScrDyn *family = options ? scr_dyn_obj_get(options, "family", 6) : NULL;
  const ScrDyn *address = options ? scr_dyn_obj_get(options, "address", 7) : NULL;
  const ScrDyn *port = options ? scr_dyn_obj_get(options, "port", 4) : NULL;
  const ScrDyn *flowlabel = options ? scr_dyn_obj_get(options, "flowlabel", 9) : NULL;
  if (family != NULL && family->kind == SCR_DYN_UNDEF) family = NULL;
  if (address != NULL && address->kind == SCR_DYN_UNDEF) address = NULL;
  if (port != NULL && port->kind == SCR_DYN_UNDEF) port = NULL;
  if (flowlabel != NULL && flowlabel->kind == SCR_DYN_UNDEF) flowlabel = NULL;
  bool raw_ipv4 = family == NULL ||
                  (family->kind == SCR_DYN_STR && family->v.str->len == 4 &&
                   memcmp(family->v.str->data, "ipv4", 4) == 0);
  int fam = 0;
  if (family == NULL) {
    fam = 4;
  } else if (family->kind == SCR_DYN_STR && family->v.str->len == 4) {
    char lower[4];
    for (size_t i = 0; i < 4; i++) {
      unsigned char c = (unsigned char)family->v.str->data[i];
      lower[i] = (char)(c >= 'A' && c <= 'Z' ? c + 32 : c);
    }
    if (memcmp(lower, "ipv4", 4) == 0) fam = 4;
    else if (memcmp(lower, "ipv6", 4) == 0) fam = 6;
  }
  if (fam == 0) {
    scr_dyn_arg_value_fail("options.family", NULL, family);
    return NULL;
  }
  if (address != NULL && address->kind != SCR_DYN_STR) {
    scr_dyn_prop_type_fail("options.address", "of type string", address);
    return NULL;
  }
  double port_num = 0;
  if (port != NULL && !scr_net_validate_port(port, "options.port", &port_num)) return NULL;
  double flow = 0;
  if (flowlabel != NULL) {
    if (flowlabel->kind != SCR_DYN_NUM) {
      scr_dyn_prop_type_fail("options.flowlabel", "of type number", flowlabel);
      return NULL;
    }
    flow = flowlabel->v.num;
    if (!(isfinite(flow) && trunc(flow) == flow)) {
      scr_net_out_of_range("options.flowlabel", "an integer", flow);
      return NULL;
    }
    if (flow < 0 || flow > 4294967295.0) {
      scr_net_out_of_range("options.flowlabel", ">= 0 && <= 4294967295", flow);
      return NULL;
    }
  }
  ScrNetIp ip;
  bool parsed;
  if (address != NULL) {
    parsed = scr_net_ip_parse(address->v.str, fam, &ip);
  } else {
    ScrStr *def = raw_ipv4 ? scr_str_new("127.0.0.1", 9) : scr_str_new("::", 2);
    parsed = scr_net_ip_parse(def, fam, &ip);
    scr_str_release(def);
  }
  if (!parsed) {
    scr_net_invalid_address();
    return NULL;
  }
  /* `port | 0` and `flowlabel | 0` (the binding reads the flow label
   * back as unsigned) */
  return scr_net_sockaddr_box(&ip, (double)(int32_t)(uint32_t)port_num, flow);
}

/* new net.SocketAddress([options]) — args is the argument array. +1. */
ScrDyn *scr_net_socket_address_new(const ScrDyn *args) {
  const ScrDyn *options =
      args->kind == SCR_DYN_ARR && args->v.arr.len > 0 && scr_dyn_arr_has_index(args, 0) ? args->v.arr.items[0] : NULL;
  ScrDyn *out = scr_net_sockaddr_from_options(options);
  return out != NULL ? out : scr_dyn_retain(scr_dyn_undefined());
}

/* SocketAddress.parse(input): URL.parse(`http://${input}`)'s hostname and
 * port; a bracketed hostname is an IPv6 address. Any failure answers
 * undefined. +1. */
ScrDyn *scr_net_socket_address_parse(const ScrDyn *input) {
  if (input->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("input", "of type string", input);
    return NULL;
  }
  ScrStr *prefix = scr_str_new("http://", 7);
  ScrStr *url_text = scr_str_concat(prefix, input->v.str);
  scr_str_release(prefix);
  ScrDyn *result = NULL;
  if (scr_url_can_parse(url_text)) {
    ScrUrl *url = scr_url_new(url_text);
    ScrStr *host = scr_url_hostname(url);
    ScrStr *port = scr_url_port(url);
    double port_num = port->len > 0 ? scr_string_to_number(port) : 0;
    ScrDyn *options = scr_dyn_new_obj();
    bool v6 = host->len >= 2 && host->data[0] == '[' && host->data[host->len - 1] == ']';
    ScrStr *addr = v6 ? scr_str_new(host->data + 1, host->len - 2) : scr_str_retain(host);
    scr_dyn_obj_set(options, "address", 7, scr_dyn_new_str(addr));
    scr_str_release(addr);
    scr_dyn_obj_set(options, "port", 4, scr_dyn_new_num((double)(int32_t)(uint32_t)port_num));
    if (v6) scr_dyn_obj_set(options, "family", 6, scr_net_dyn_str("ipv6"));
    result = scr_net_sockaddr_from_options(options);
    if (result == NULL) scr_exc_clear();
    scr_dyn_release(options);
    scr_str_release(port);
    scr_str_release(host);
    scr_url_release(url);
  }
  scr_str_release(url_text);
  return result != NULL ? result : scr_dyn_retain(scr_dyn_undefined());
}

bool scr_net_is_socket_address(const ScrDyn *v) { return scr_net_sockaddr_of(v) != NULL; }

static ScrDyn *scr_net_sockaddr_get(void *h, const char *key, size_t len) {
  const ScrNetSockAddr *a = h;
  if (len == 7 && memcmp(key, "address", 7) == 0) {
    ScrStr *text = scr_net_ip_text(&a->ip);
    ScrDyn *d = scr_dyn_new_str(text);
    scr_str_release(text);
    return d;
  }
  if (len == 4 && memcmp(key, "port", 4) == 0) return scr_dyn_new_num(a->port);
  if (len == 6 && memcmp(key, "family", 6) == 0) return scr_net_dyn_str(a->ip.family == 4 ? "ipv4" : "ipv6");
  if (len == 9 && memcmp(key, "flowlabel", 9) == 0) return scr_dyn_new_num(a->flowlabel);
  return NULL;
}

/* The getters have no setters (strict-mode TypeError). */
static bool scr_net_getter_only_set(const char *cls, const char *const *names, const char *key, size_t len) {
  for (size_t i = 0; names[i] != NULL; i++) {
    if (strlen(names[i]) == len && memcmp(names[i], key, len) == 0) {
      char msg[160];
      int n = snprintf(msg, sizeof msg, "Cannot set property %.*s of #<%s> which has only a getter", (int)len,
                       key, cls);
      scr_throw_error_msg(SCR_ERR_TYPE, msg, n < 0 ? 0 : (size_t)n);
      return true;
    }
  }
  return false;
}

static bool scr_net_sockaddr_set(void *h, const char *key, size_t len, const ScrDyn *value) {
  (void)h;
  (void)value;
  static const char *const names[] = { "address", "port", "family", "flowlabel", NULL };
  return scr_net_getter_only_set("SocketAddress", names, key, len);
}

static void scr_net_not_a_function(const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, n < 0 ? 0 : (size_t)n);
}

static ScrDyn *scr_net_sockaddr_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                                       size_t argc, const char *what) {
  (void)self;
  (void)args;
  (void)argc;
  if (strcmp(method, "toJSON") == 0) return scr_net_sockaddr_detail((const ScrNetSockAddr *)h);
  scr_net_not_a_function(what);
  return NULL;
}

static ScrDyn *scr_net_sockaddr_inspect_view(void *h) {
  return scr_net_sockaddr_detail((const ScrNetSockAddr *)h);
}

static const unsigned char scr_net_v4_mapped[12] = { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff };

/* SocketAddress::compare: -1, 0 or 1, or 2 when the two cannot compare
 * (an IPv6 address that is not IPv4-mapped against an IPv4 one). */
static int scr_net_ip_compare(const ScrNetIp *a, const ScrNetIp *b) {
  if (a->family == b->family) {
    int c = memcmp(a->b, b->b, a->family == 4 ? 4 : 16);
    return c < 0 ? -1 : c > 0 ? 1 : 0;
  }
  const ScrNetIp *v4 = a->family == 4 ? a : b;
  const ScrNetIp *v6 = a->family == 4 ? b : a;
  if (memcmp(v6->b, scr_net_v4_mapped, 12) != 0) return 2;
  int c = memcmp(v4->b, v6->b + 12, 4);
  c = c < 0 ? -1 : c > 0 ? 1 : 0;
  return a->family == 4 ? c : -c;
}

static bool scr_net_prefix_match(const unsigned char *a, const unsigned char *net, int prefix) {
  int full = prefix / 8, rest = prefix % 8;
  if (memcmp(a, net, (size_t)full) != 0) return false;
  if (rest == 0) return true;
  unsigned char mask = (unsigned char)(0xff << (8 - rest));
  return (a[full] & mask) == (net[full] & mask);
}

/* SocketAddress::is_in_network. */
static bool scr_net_ip_in_subnet(const ScrNetIp *a, const ScrNetIp *net, int prefix) {
  if (a->family == net->family) return scr_net_prefix_match(a->b, net->b, prefix);
  if (prefix == 0) return true;
  if (a->family == 4) {
    if (prefix > 128) return false;
    unsigned char mapped[16];
    memcpy(mapped, scr_net_v4_mapped, 12);
    memcpy(mapped + 12, a->b, 4);
    return scr_net_prefix_match(mapped, net->b, prefix);
  }
  if (prefix > 32 || memcmp(a->b, scr_net_v4_mapped, 12) != 0) return false;
  return scr_net_prefix_match(a->b + 12, net->b, prefix);
}

enum { SCR_NET_RULE_ADDRESS, SCR_NET_RULE_SUBNET, SCR_NET_RULE_RANGE };

typedef struct {
  int kind;
  ScrNetIp a; /* the address, the subnet's network or the range start */
  ScrNetIp b; /* the range end */
  int prefix;
  size_t seq;
} ScrNetBlockRule;

typedef struct ScrNetBlockList {
  size_t rc;
  ScrNetBlockRule *rules;
  size_t n, cap, seq;
} ScrNetBlockList;

static void *scr_net_blocklist_retain(void *p) {
  ScrNetBlockList *l = p;
  l->rc++;
  return l;
}

static void scr_net_blocklist_release(void *p) {
  ScrNetBlockList *l = p;
  if (l == NULL || --l->rc != 0) return;
  free(l->rules);
  free(l);
}

ScrDyn *scr_net_block_list_new(const ScrDyn *args) {
  (void)args;
  scr_net_addr_install();
  ScrNetBlockList *l = calloc(1, sizeof *l);
  if (!l) scr_net_oom();
  l->rc = 1;
  ScrDyn *box = scr_dyn_new_handle(l, SCR_DYNH_NET_BLOCK_LIST);
  scr_net_blocklist_release(l);
  return box;
}

bool scr_net_is_block_list(const ScrDyn *v) {
  return v != NULL && v->kind == SCR_DYN_HANDLE && v->v.handle.tag == SCR_DYNH_NET_BLOCK_LIST;
}

static void scr_net_blocklist_push(ScrNetBlockList *l, const ScrNetBlockRule *rule) {
  if (l->n == l->cap) {
    l->cap = l->cap ? l->cap * 2 : 8;
    l->rules = realloc(l->rules, l->cap * sizeof *l->rules);
    if (!l->rules) scr_net_oom();
  }
  l->rules[l->n] = *rule;
  l->rules[l->n].seq = l->seq++;
  l->n++;
}

/* Node lists IPv4 address rules, then IPv6 ones, then subnets, then
 * ranges, each group newest first. */
static int scr_net_rule_group(const ScrNetBlockRule *r) {
  if (r->kind == SCR_NET_RULE_ADDRESS) return r->a.family == 4 ? 0 : 1;
  return r->kind == SCR_NET_RULE_SUBNET ? 2 : 3;
}

static int scr_net_rule_order(const void *x, const void *y) {
  const ScrNetBlockRule *a = *(const ScrNetBlockRule *const *)x;
  const ScrNetBlockRule *b = *(const ScrNetBlockRule *const *)y;
  int ga = scr_net_rule_group(a), gb = scr_net_rule_group(b);
  if (ga != gb) return ga < gb ? -1 : 1;
  return a->seq > b->seq ? -1 : a->seq < b->seq ? 1 : 0;
}

static ScrStr *scr_net_rule_text(const ScrNetBlockRule *r) {
  char a[INET6_ADDRSTRLEN], b[INET6_ADDRSTRLEN], out[160];
  if (!inet_ntop(r->a.family == 4 ? AF_INET : AF_INET6, r->a.b, a, sizeof a)) a[0] = '\0';
  const char *fam = r->a.family == 4 ? "IPv4" : "IPv6";
  int n;
  if (r->kind == SCR_NET_RULE_ADDRESS) {
    n = snprintf(out, sizeof out, "Address: %s %s", fam, a);
  } else if (r->kind == SCR_NET_RULE_SUBNET) {
    n = snprintf(out, sizeof out, "Subnet: %s %s/%d", fam, a, r->prefix);
  } else {
    if (!inet_ntop(r->b.family == 4 ? AF_INET : AF_INET6, r->b.b, b, sizeof b)) b[0] = '\0';
    n = snprintf(out, sizeof out, "Range: %s %s-%s", fam, a, b);
  }
  return scr_str_new(out, n < 0 ? 0 : (size_t)n);
}

static ScrDyn *scr_net_blocklist_rules(const ScrNetBlockList *l) {
  ScrDyn *out = scr_dyn_new_arr();
  if (l->n == 0) return out;
  const ScrNetBlockRule **order = malloc(l->n * sizeof *order);
  if (!order) scr_net_oom();
  for (size_t i = 0; i < l->n; i++) order[i] = &l->rules[i];
  qsort(order, l->n, sizeof *order, scr_net_rule_order);
  for (size_t i = 0; i < l->n; i++) {
    ScrStr *text = scr_net_rule_text(order[i]);
    scr_dyn_arr_push(out, scr_dyn_new_str(text));
    scr_str_release(text);
  }
  free(order);
  return out;
}

static bool scr_net_blocklist_check_ip(const ScrNetBlockList *l, const ScrNetIp *ip) {
  for (size_t i = 0; i < l->n; i++) {
    const ScrNetBlockRule *r = &l->rules[i];
    if (r->kind == SCR_NET_RULE_ADDRESS && scr_net_ip_compare(ip, &r->a) == 0) return true;
    if (r->kind == SCR_NET_RULE_SUBNET && scr_net_ip_in_subnet(ip, &r->a, r->prefix)) return true;
    if (r->kind == SCR_NET_RULE_RANGE) {
      int lo = scr_net_ip_compare(ip, &r->a), hi = scr_net_ip_compare(ip, &r->b);
      if ((lo == 0 || lo == 1) && (hi == 0 || hi == -1)) return true;
    }
  }
  return false;
}

/* connect({ blockList }): Node's `self.blockList?.check(address,
 * 'ipv4'|'ipv6')` at the dial, before the connect is attempted. */
static bool scr_net_sock_ip_blocked(ScrNetSocket *s, const char *ip, int family) {
  if (s->block_list == NULL) return false;
  const ScrNetBlockList *l = (const ScrNetBlockList *)s->block_list->v.handle.ptr;
  if (l == NULL) return false;
  ScrStr *text = scr_str_new(ip, strlen(ip));
  ScrNetIp parsed;
  bool blocked = scr_net_ip_parse(text, family, &parsed) && scr_net_blocklist_check_ip(l, &parsed);
  scr_str_release(text);
  return blocked;
}

/* Whether `ip` (family 4 or 6) is blocked by `list`, a net.BlockList
 * handle — the dgram send/receive filters read it. A non-list blocks
 * nothing. */
bool scr_net_block_list_blocks(const ScrDyn *list, const char *ip, int family) {
  if (!scr_net_is_block_list(list)) return false;
  const ScrNetBlockList *l = (const ScrNetBlockList *)list->v.handle.ptr;
  if (l == NULL) return false;
  ScrStr *text = scr_str_new(ip, strlen(ip));
  ScrNetIp parsed;
  bool blocked = scr_net_ip_parse(text, family, &parsed) && scr_net_blocklist_check_ip(l, &parsed);
  scr_str_release(text);
  return blocked;
}


static void scr_net_blocklist_remove(ScrNetBlockList *l, const ScrNetBlockRule *rule);
static bool scr_net_blocklist_has_address(const ScrNetBlockList *l, const ScrNetIp *ip);
static bool scr_net_subnet_prefix(const ScrDyn *prefix, int family, int *out);
static bool scr_net_parse_cidr(const ScrDyn *cidr, ScrDyn **address, double *prefix, const char **family);

/* The `family` argument: validateString, then the SocketAddress family
 * switch. */
static const ScrDyn *scr_net_family_arg(ScrDyn *const *args, size_t argc, size_t i) {
  if (i < argc && args[i]->kind != SCR_DYN_UNDEF) return args[i];
  return NULL;
}

/* A rule's address argument: a SocketAddress as is, or validateString
 * and `new SocketAddress({ address, family })`. false with the exception
 * pending. */
static bool scr_net_rule_address(ScrDyn *const *args, size_t argc, size_t i, const char *name,
                                 const ScrDyn *family, ScrNetIp *out, const ScrNetSockAddr **sa) {
  const ScrDyn *v = i < argc ? args[i] : scr_dyn_undefined();
  const ScrNetSockAddr *given = scr_net_sockaddr_of(v);
  if (given != NULL) {
    *out = given->ip;
    if (sa != NULL) *sa = given;
    return true;
  }
  if (v->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail(name, "of type string", v);
    return false;
  }
  if (family != NULL && family->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("family", "of type string", family);
    return false;
  }
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "address", 7, scr_dyn_retain((ScrDyn *)v));
  if (family != NULL) scr_dyn_obj_set(options, "family", 6, scr_dyn_retain((ScrDyn *)family));
  ScrDyn *made = scr_net_sockaddr_from_options(options);
  scr_dyn_release(options);
  if (made == NULL) return false;
  *out = scr_net_sockaddr_of(made)->ip;
  scr_dyn_release(made);
  if (sa != NULL) *sa = NULL;
  return true;
}

static void scr_net_blocklist_add_address(ScrNetBlockList *l, ScrDyn *const *args, size_t argc,
                                          bool remove) {
  ScrNetBlockRule rule = { .kind = SCR_NET_RULE_ADDRESS };
  if (!scr_net_rule_address(args, argc, 0, "address", scr_net_family_arg(args, argc, 1), &rule.a, NULL))
    return;
  if (remove) {
    scr_net_blocklist_remove(l, &rule);
    return;
  }
  if (scr_net_blocklist_has_address(l, &rule.a)) return; /* already listed: the rule keeps its place */
  scr_net_blocklist_push(l, &rule);
}

static void scr_net_blocklist_add_range(ScrNetBlockList *l, ScrDyn *const *args, size_t argc,
                                        bool remove) {
  ScrNetBlockRule rule = { .kind = SCR_NET_RULE_RANGE };
  const ScrDyn *family = scr_net_family_arg(args, argc, 2);
  const ScrNetSockAddr *start_sa = NULL;
  if (!scr_net_rule_address(args, argc, 0, "start", family, &rule.a, &start_sa)) return;
  if (!scr_net_rule_address(args, argc, 1, "end", family, &rule.b, NULL)) return;
  if (remove) {
    scr_net_blocklist_remove(l, &rule);
    return;
  }
  if (scr_net_ip_compare(&rule.a, &rule.b) == 1) {
    /* ERR_INVALID_ARG_VALUE('start', start, 'must come before end'),
     * with `start` the SocketAddress the call built or was given */
    ScrNetSockAddr shown = { .rc = 1, .ip = rule.a, .port = 0, .flowlabel = 0 };
    if (start_sa != NULL) shown = *start_sa;
    char insp[192], msg[320];
    scr_net_sockaddr_inspect_text(&shown, insp, sizeof insp);
    int n = snprintf(msg, sizeof msg, "The argument 'start' must come before end. Received %s", insp);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, n < 0 ? 0 : (size_t)n, "ERR_INVALID_ARG_VALUE");
    return;
  }
  scr_net_blocklist_push(l, &rule);
}

static void scr_net_blocklist_subnet(ScrNetBlockList *l, ScrDyn *const *args, size_t argc, bool remove) {
  ScrNetBlockRule rule = { .kind = SCR_NET_RULE_SUBNET };
  if (!scr_net_rule_address(args, argc, 0, "network", scr_net_family_arg(args, argc, 2), &rule.a, NULL))
    return;
  if (!scr_net_subnet_prefix(1 < argc ? args[1] : scr_dyn_undefined(), rule.a.family, &rule.prefix)) return;
  if (remove) scr_net_blocklist_remove(l, &rule);
  else scr_net_blocklist_push(l, &rule);
}

/* addCIDR / removeCIDR: parseCIDR, then addSubnet(address, prefix, family). */
static void scr_net_blocklist_cidr(ScrNetBlockList *l, const ScrDyn *cidr, bool remove) {
  ScrDyn *address = NULL;
  double prefix = 0;
  const char *family = NULL;
  if (!scr_net_parse_cidr(cidr, &address, &prefix, &family)) return;
  ScrDyn *sub[3] = { address, scr_dyn_new_num(prefix), scr_net_dyn_str(family) };
  scr_net_blocklist_subnet(l, sub, 3, remove);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(sub[i]);
}

/* addAddresses(addresses[, family]) and addCIDRs(cidrs): every entry is
 * validated and parsed before any rule is added. */
static void scr_net_blocklist_add_addresses(ScrNetBlockList *l, ScrDyn *const *args, size_t argc) {
  const ScrDyn *list = argc > 0 ? args[0] : scr_dyn_undefined();
  if (list->kind != SCR_DYN_ARR) {
    scr_dyn_arg_type_fail("addresses", "an instance of Array", list);
    return;
  }
  const ScrDyn *family = scr_net_family_arg(args, argc, 1);
  if (family != NULL && family->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("family", "of type string", family);
    return;
  }
  size_t n = list->v.arr.len;
  ScrNetIp *ips = malloc((n ? n : 1) * sizeof *ips);
  if (!ips) scr_net_oom();
  for (size_t i = 0; i < n; i++) {
    ScrDyn *item = scr_dyn_arr_has_index(list, i) ? list->v.arr.items[i] : (ScrDyn *)scr_dyn_undefined();
    if (scr_net_sockaddr_of(item) == NULL && item->kind != SCR_DYN_STR) {
      char name[48];
      snprintf(name, sizeof name, "addresses[%zu]", i);
      scr_dyn_arg_type_fail(name, "of type string", item);
      free(ips);
      return;
    }
    ScrDyn *one[2] = { item, (ScrDyn *)(family != NULL ? family : scr_dyn_undefined()) };
    if (!scr_net_rule_address(one, 2, 0, "address", family, &ips[i], NULL)) {
      free(ips);
      return;
    }
  }
  for (size_t i = 0; i < n; i++) {
    if (scr_net_blocklist_has_address(l, &ips[i])) continue;
    ScrNetBlockRule rule = { .kind = SCR_NET_RULE_ADDRESS, .a = ips[i] };
    scr_net_blocklist_push(l, &rule);
  }
  free(ips);
}

static void scr_net_blocklist_add_cidrs(ScrNetBlockList *l, ScrDyn *const *args, size_t argc) {
  const ScrDyn *list = argc > 0 ? args[0] : scr_dyn_undefined();
  if (list->kind != SCR_DYN_ARR) {
    scr_dyn_arg_type_fail("cidrs", "an instance of Array", list);
    return;
  }
  size_t n = list->v.arr.len;
  for (size_t i = 0; i < n; i++) {
    const ScrDyn *item = scr_dyn_arr_has_index(list, i) ? list->v.arr.items[i] : scr_dyn_undefined();
    if (item->kind != SCR_DYN_STR) {
      char name[48];
      snprintf(name, sizeof name, "cidrs[%zu]", i);
      scr_dyn_arg_type_fail(name, "of type string", item);
      return;
    }
    ScrDyn *address = NULL;
    double prefix = 0;
    const char *family = NULL;
    if (!scr_net_parse_cidr(item, &address, &prefix, &family)) return;
    scr_dyn_release(address);
  }
  for (size_t i = 0; i < n && !scr_exc_pending(); i++) scr_net_blocklist_cidr(l, list->v.arr.items[i], false);
}

/* check(address[, family]): a SocketAddress applies as is; a string is
 * parsed with inet_pton in the family's form (any family other than
 * "ipv4", in any case, means IPv6), and one that does not parse answers
 * false, as Node's checkString does. */
static ScrDyn *scr_net_blocklist_check(const ScrNetBlockList *l, ScrDyn *const *args, size_t argc) {
  const ScrDyn *v = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrNetSockAddr *given = scr_net_sockaddr_of(v);
  if (given != NULL) return scr_dyn_new_bool(scr_net_blocklist_check_ip(l, &given->ip));
  const ScrDyn *family = scr_net_family_arg(args, argc, 1);
  if (v->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("address", "of type string", v);
    return NULL;
  }
  if (family != NULL && family->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("family", "of type string", family);
    return NULL;
  }
  bool v4 = family == NULL;
  if (family != NULL && family->v.str->len == 4) {
    char lower[4];
    for (size_t i = 0; i < 4; i++) {
      unsigned char c = (unsigned char)family->v.str->data[i];
      lower[i] = (char)(c >= 'A' && c <= 'Z' ? c + 32 : c);
    }
    v4 = memcmp(lower, "ipv4", 4) == 0;
  }
  char buf[INET6_ADDRSTRLEN + 8];
  const ScrStr *text = v->v.str;
  if (text->len >= sizeof buf || memchr(text->data, '\0', text->len) != NULL) return scr_dyn_new_bool(false);
  memcpy(buf, text->data, text->len);
  buf[text->len] = '\0';
  ScrNetIp ip;
  memset(&ip, 0, sizeof ip);
  ip.family = v4 ? 4 : 6;
  if (inet_pton(v4 ? AF_INET : AF_INET6, buf, ip.b) != 1) return scr_dyn_new_bool(false);
  return scr_dyn_new_bool(scr_net_blocklist_check_ip(l, &ip));
}

/* The remove* calls drop every rule equal to the one given. */
static void scr_net_blocklist_remove(ScrNetBlockList *l, const ScrNetBlockRule *rule) {
  size_t w = 0;
  for (size_t i = 0; i < l->n; i++) {
    const ScrNetBlockRule *r = &l->rules[i];
    bool same = r->kind == rule->kind && r->a.family == rule->a.family &&
                memcmp(r->a.b, rule->a.b, 16) == 0 &&
                (rule->kind != SCR_NET_RULE_SUBNET || r->prefix == rule->prefix) &&
                (rule->kind != SCR_NET_RULE_RANGE ||
                 (r->b.family == rule->b.family && memcmp(r->b.b, rule->b.b, 16) == 0));
    if (!same) l->rules[w++] = *r;
  }
  l->n = w;
}

static bool scr_net_blocklist_has_address(const ScrNetBlockList *l, const ScrNetIp *ip) {
  for (size_t i = 0; i < l->n; i++) {
    const ScrNetBlockRule *r = &l->rules[i];
    if (r->kind == SCR_NET_RULE_ADDRESS && r->a.family == ip->family && memcmp(r->a.b, ip->b, 16) == 0)
      return true;
  }
  return false;
}

/* validateInt32(prefix, 'prefix', 0, max) for the network's family. */
static bool scr_net_subnet_prefix(const ScrDyn *prefix, int family, int *out) {
  if (prefix->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("prefix", "of type number", prefix);
    return false;
  }
  double p = prefix->v.num;
  if (!(isfinite(p) && trunc(p) == p)) {
    scr_net_out_of_range("prefix", "an integer", p);
    return false;
  }
  if (p < 0 || p > (family == 4 ? 32 : 128)) {
    scr_net_out_of_range("prefix", family == 4 ? ">= 0 && <= 32" : ">= 0 && <= 128", p);
    return false;
  }
  *out = (int)p;
  return true;
}

/* parseCIDR(cidr): the text before the last '/', and a prefix that reads
 * back as the same decimal integer; a ':' makes it IPv6. */
static bool scr_net_parse_cidr(const ScrDyn *cidr, ScrDyn **address, double *prefix, const char **family) {
  if (cidr->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("cidr", "of type string", cidr);
    return false;
  }
  const ScrStr *text = cidr->v.str;
  size_t slash = text->len;
  for (size_t i = text->len; i > 0; i--) {
    if (text->data[i - 1] == '/') {
      slash = i - 1;
      break;
    }
  }
  if (slash == text->len) {
    scr_dyn_arg_value_fail("cidr", "must contain a prefix length (e.g. \"10.0.0.0/8\")", cidr);
    return false;
  }
  const char *digits = text->data + slash + 1;
  size_t ndigits = text->len - slash - 1;
  /* NumberParseInt(prefixStr, 10) and `${prefix}` === prefixStr: an
   * optional '-' and decimal digits with no leading zero (except "0") */
  bool neg = ndigits > 0 && digits[0] == '-';
  size_t start = neg ? 1 : 0;
  bool ok = ndigits > start && ndigits - start <= 9;
  for (size_t i = start; ok && i < ndigits; i++) ok = digits[i] >= '0' && digits[i] <= '9';
  if (ok && ndigits - start > 1 && digits[start] == '0') ok = false;
  if (ok && neg && ndigits - start == 1 && digits[start] == '0') ok = false; /* "-0" reads back as "0" */
  if (!ok) {
    scr_dyn_arg_value_fail("cidr", "prefix length must be a valid integer", cidr);
    return false;
  }
  double value = 0;
  for (size_t i = start; i < ndigits; i++) value = value * 10 + (digits[i] - '0');
  *prefix = neg ? -value : value;
  ScrStr *addr = scr_str_new(text->data, slash);
  *family = memchr(addr->data, ':', addr->len) != NULL ? "ipv6" : "ipv4";
  *address = scr_dyn_new_str(addr);
  scr_str_release(addr);
  return true;
}

/* fromJSON(data): a JSON string or an array of rule strings, each added
 * with addSubnet, addAddress or addRange; other strings are ignored. */
static void scr_net_blocklist_from_json(ScrNetBlockList *l, ScrDyn *const *args, size_t argc);

static ScrDyn *scr_net_blocklist_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                                        size_t argc, const char *what) {
  (void)self;
  ScrNetBlockList *l = h;
  const ScrDyn *first = argc > 0 ? args[0] : scr_dyn_undefined();
  if (strcmp(method, "addAddress") == 0) scr_net_blocklist_add_address(l, args, argc, false);
  else if (strcmp(method, "addAddresses") == 0) scr_net_blocklist_add_addresses(l, args, argc);
  else if (strcmp(method, "addRange") == 0) scr_net_blocklist_add_range(l, args, argc, false);
  else if (strcmp(method, "addSubnet") == 0) scr_net_blocklist_subnet(l, args, argc, false);
  else if (strcmp(method, "addCIDR") == 0) scr_net_blocklist_cidr(l, first, false);
  else if (strcmp(method, "addCIDRs") == 0) scr_net_blocklist_add_cidrs(l, args, argc);
  else if (strcmp(method, "removeAddress") == 0) scr_net_blocklist_add_address(l, args, argc, true);
  else if (strcmp(method, "removeRange") == 0) scr_net_blocklist_add_range(l, args, argc, true);
  else if (strcmp(method, "removeSubnet") == 0) scr_net_blocklist_subnet(l, args, argc, true);
  else if (strcmp(method, "removeCIDR") == 0) scr_net_blocklist_cidr(l, first, true);
  else if (strcmp(method, "clear") == 0) l->n = 0;
  else if (strcmp(method, "check") == 0) return scr_net_blocklist_check(l, args, argc);
  else if (strcmp(method, "toJSON") == 0) return scr_net_blocklist_rules(l);
  else if (strcmp(method, "fromJSON") == 0) scr_net_blocklist_from_json(l, args, argc);
  else {
    scr_net_not_a_function(what);
    return NULL;
  }
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_net_blocklist_get(void *h, const char *key, size_t len) {
  if (len == 5 && memcmp(key, "rules", 5) == 0) return scr_net_blocklist_rules((const ScrNetBlockList *)h);
  if (len == 4 && memcmp(key, "size", 4) == 0) return scr_dyn_new_num((double)((const ScrNetBlockList *)h)->n);
  return NULL;
}

static bool scr_net_blocklist_set(void *h, const char *key, size_t len, const ScrDyn *value) {
  (void)h;
  (void)value;
  static const char *const names[] = { "rules", "size", NULL };
  return scr_net_getter_only_set("BlockList", names, key, len);
}

static ScrDyn *scr_net_blocklist_inspect_view(void *h) {
  ScrDyn *out = scr_dyn_new_obj();
  scr_dyn_obj_set(out, "rules", 5, scr_net_blocklist_rules((const ScrNetBlockList *)h));
  return out;
}

static const ScrDynHandleOps scr_net_sockaddr_ops = {
    .cls = "SocketAddress",
    .retain = scr_net_sockaddr_retain,
    .release = scr_net_sockaddr_release,
    .invoke = scr_net_sockaddr_invoke,
    .get = scr_net_sockaddr_get,
    .set = scr_net_sockaddr_set,
    .inspect_view = scr_net_sockaddr_inspect_view,
};

static const ScrDynHandleOps scr_net_blocklist_ops = {
    .cls = "BlockList",
    .retain = scr_net_blocklist_retain,
    .release = scr_net_blocklist_release,
    .invoke = scr_net_blocklist_invoke,
    .get = scr_net_blocklist_get,
    .set = scr_net_blocklist_set,
    .inspect_view = scr_net_blocklist_inspect_view,
};

static void scr_net_addr_install(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_dyn_handle_install(SCR_DYNH_NET_SOCKET_ADDRESS, &scr_net_sockaddr_ops);
  scr_dyn_handle_install(SCR_DYNH_NET_BLOCK_LIST, &scr_net_blocklist_ops);
}

/* ── net.BoundSocket ──────────────────────────────────────────────────────
 * A role-neutral wrapper over a descriptor bound at construction: a TCP
 * bind (port, host, ipv6Only, reusePort) or a Unix-socket path, neither
 * listening nor connected until exactly one Server adopts it. Follows
 * lib/internal/net.js BoundSocket: the same validation order and texts,
 * bind(2) failures thrown synchronously, the getsockname read (so an
 * EADDRINUSE conflict throws here rather than at listen), and the
 * ownership rules of address(), fd(), close() and [Symbol.dispose]. */

typedef struct ScrNetBoundSocket {
  size_t rc;
  int fd;              /* -1 once closed, or once a server adopted it */
  bool is_pipe;
  bool abstract_path;  /* a Linux abstract-namespace path: nothing to unlink */
  int family;          /* 4 or 6 (TCP) */
  ScrStr *path;        /* the bound Unix-socket path (is_pipe) */
  ScrStr *ip;          /* the canonical bound address (TCP) */
  double port;
  ScrDyn *address;     /* the cached { address, family, port } record */
} ScrNetBoundSocket;

static void *scr_net_bound_retain(void *p) {
  ScrNetBoundSocket *b = p;
  b->rc++;
  return p;
}

static void scr_net_bound_release(void *p) {
  ScrNetBoundSocket *b = p;
  if (b == NULL || --b->rc != 0) return;
  scr_str_release(b->path);
  scr_str_release(b->ip);
  scr_dyn_release(b->address);
  free(b);
}

static ScrNetBoundSocket *scr_net_bound_of(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_HANDLE || v->v.handle.tag != SCR_DYNH_NET_BOUND_SOCKET) return NULL;
  return (ScrNetBoundSocket *)v->v.handle.ptr;
}

bool scr_net_is_bound_socket(const ScrDyn *v) { return scr_net_bound_of(v) != NULL; }

/* ERR_SOCKET_HANDLE_ADOPTED: address(), fd() and close() before the
 * ownership transfer, and every one of them after it. */
static void scr_net_bound_adopted(void) {
  static const char msg[] = "The bound socket has already been adopted by a server or socket";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_SOCKET_HANDLE_ADOPTED");
}

/* Node's ExceptionWithHostPort(err, 'bind', host, port): the message
 * names the requested endpoint ("bind EADDRINUSE 127.0.0.1:4000", the
 * port omitted when 0), and the error carries the code, errno, syscall
 * and address the text names. A pipe bind has no endpoint of its own. */
static void scr_net_bound_throw_bind(int err, const char *host, double port) {
  char text[192];
  int n;
  if (host != NULL && port > 0)
    n = snprintf(text, sizeof text, "bind %s %s:%d", scr_net_errname(err), host, (int)port);
  else if (host != NULL)
    n = snprintf(text, sizeof text, "bind %s %s", scr_net_errname(err), host);
  else
    n = snprintf(text, sizeof text, "bind %s", scr_net_errname(err));
  size_t len = n < 0 ? 0 : (size_t)n;
  ScrStr *msg = scr_str_new(text, len);
  ScrError *e = scr_net_system_error(msg);
  scr_str_release(msg);
  if (e != NULL) {
    scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
    return;
  }
  scr_throw_error_msg_code(SCR_ERR_ERROR, text, len, scr_net_errname(err));
}

/* The ERR_INVALID_ARG_VALUE for a path bound with any TCP option: Node
 * prints the options object with util.inspect, so the "Received" tail is
 * a shallow one-level rendering of it. */
static void scr_net_bound_mutual_exclusion(const ScrDyn *options) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The argument 'options' path is mutually exclusive with host, port, ipv6Only, "
                  "and reusePort. Received ");
  scr_net_received_tail_into(options, &b, 2); /* util.inspect's rendering, line breaks included */
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(msg);
}

static const ScrDyn *scr_net_bound_opt(const ScrDyn *options, const char *key, size_t len) {
  return options == NULL ? NULL : scr_dyn_obj_get(options, key, len);
}

/* A bound TCP socket: validatePort, the boolean options, then the host
 * (a numeric IP literal; a name is refused rather than resolved). */
static ScrDyn *scr_net_bound_new_tcp(const ScrDyn *options) {
  const ScrDyn *pv = scr_net_bound_opt(options, "port", 4);
  if (pv != NULL && (pv->kind == SCR_DYN_UNDEF || pv->kind == SCR_DYN_NULL)) pv = NULL;
  double port = 0;
  if (pv != NULL && !scr_net_validate_port(pv, "options.port", &port)) return NULL;
  const ScrDyn *v = scr_net_bound_opt(options, "ipv6Only", 8);
  bool ipv6_only = false;
  if (v != NULL && v->kind != SCR_DYN_UNDEF && v->kind != SCR_DYN_NULL) {
    if (v->kind != SCR_DYN_BOOL) {
      scr_dyn_prop_type_fail("options.ipv6Only", "of type boolean", v);
      return NULL;
    }
    ipv6_only = v->v.b;
  }
  v = scr_net_bound_opt(options, "reusePort", 9);
  bool reuse_port = false;
  if (v != NULL && v->kind != SCR_DYN_UNDEF && v->kind != SCR_DYN_NULL) {
    if (v->kind != SCR_DYN_BOOL) {
      scr_dyn_prop_type_fail("options.reusePort", "of type boolean", v);
      return NULL;
    }
    reuse_port = v->v.b;
  }
  const ScrDyn *hostv = scr_net_bound_opt(options, "host", 4);
  bool host_given = hostv != NULL && hostv->kind != SCR_DYN_UNDEF && hostv->kind != SCR_DYN_NULL;
  if (host_given && hostv->kind != SCR_DYN_STR) {
    scr_dyn_prop_type_fail("options.host", "of type string", hostv);
    return NULL;
  }
  char host[INET6_ADDRSTRLEN + 64];
  ScrNetIp ip;
  int family;
  if (!host_given) {
    family = ipv6_only ? 6 : 4;
    const char *def = family == 6 ? "::" : "0.0.0.0";
    snprintf(host, sizeof host, "%s", def);
    memset(&ip, 0, sizeof ip);
    ip.family = family;
    inet_pton(family == 6 ? AF_INET6 : AF_INET, def, ip.b);
  } else {
    const ScrStr *h = hostv->v.str;
    if (h->len >= sizeof host || memchr(h->data, '\0', h->len) != NULL) {
      scr_dyn_arg_value_fail("options.host",
                             "must be a numeric IP address; net.BoundSocket does not perform DNS "
                             "resolution",
                             hostv);
      return NULL;
    }
    memcpy(host, h->data, h->len);
    host[h->len] = '\0';
    if (scr_net_ip_parse(h, 4, &ip)) {
      family = 4;
    } else if (scr_net_ip_parse(h, 6, &ip)) {
      family = 6;
    } else {
      scr_dyn_arg_value_fail("options.host",
                             "must be a numeric IP address; net.BoundSocket does not perform DNS "
                             "resolution",
                             hostv);
      return NULL;
    }
  }
  int fd = socket(family == 6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  if (family == 6) {
    int only = ipv6_only ? 1 : 0;
    setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
  }
  scr_net_listen_reuseaddr(fd);
  int err = 0;
  if (reuse_port && scr_net_listen_reuseport(fd) != 0) err = errno;
  if (err == 0) {
    scr_net_nonblock(fd);
    struct sockaddr_in a4;
    struct sockaddr_in6 a6;
    struct sockaddr *sa;
    socklen_t salen;
    if (family == 4) {
      memset(&a4, 0, sizeof a4);
      a4.sin_family = AF_INET;
      memcpy(&a4.sin_addr, ip.b, 4);
      a4.sin_port = htons((uint16_t)port);
      sa = (struct sockaddr *)&a4;
      salen = sizeof a4;
    } else {
      memset(&a6, 0, sizeof a6);
      a6.sin6_family = AF_INET6;
      memcpy(&a6.sin6_addr, ip.b, 16);
      a6.sin6_port = htons((uint16_t)port);
      sa = (struct sockaddr *)&a6;
      salen = sizeof a6;
    }
    if (bind(fd, sa, salen) != 0) err = errno;
  }
  struct sockaddr_storage bound;
  socklen_t blen = sizeof bound;
  if (err == 0 && getsockname(fd, (struct sockaddr *)&bound, &blen) != 0) err = errno;
  if (err != 0) {
    scr_net_close_fd_raw(fd);
    scr_net_bound_throw_bind(err, host, port);
    return NULL;
  }
  char text[INET6_ADDRSTRLEN];
  double bound_port;
  if (family == 4) {
    const struct sockaddr_in *b4 = (const struct sockaddr_in *)&bound;
    inet_ntop(AF_INET, &b4->sin_addr, text, sizeof text);
    bound_port = ntohs(b4->sin_port);
  } else {
    const struct sockaddr_in6 *b6 = (const struct sockaddr_in6 *)&bound;
    inet_ntop(AF_INET6, &b6->sin6_addr, text, sizeof text);
    bound_port = ntohs(b6->sin6_port);
  }
  ScrNetBoundSocket *b = calloc(1, sizeof *b);
  if (!b) scr_net_oom();
  b->rc = 1;
  b->fd = fd;
  b->family = family;
  b->ip = scr_str_new(text, strlen(text));
  b->port = bound_port;
  scr_net_bound_install();
  ScrDyn *record = scr_dyn_new_obj();
  scr_dyn_obj_set(record, "address", 7, scr_dyn_new_str(b->ip));
  scr_dyn_obj_set(record, "family", 6, scr_net_dyn_str(family == 6 ? "IPv6" : "IPv4"));
  scr_dyn_obj_set(record, "port", 4, scr_dyn_new_num(bound_port));
  b->address = record;
  ScrDyn *box = scr_dyn_new_handle(b, SCR_DYNH_NET_BOUND_SOCKET);
  scr_net_bound_release(b);
  return box;
}

/* A bound Unix-domain socket: { path } only, mutually exclusive with the
 * TCP options, a leading '\0' the Linux abstract namespace. */
static ScrDyn *scr_net_bound_new_pipe(const ScrDyn *options, const ScrDyn *path) {
  const ScrDyn *host = scr_net_bound_opt(options, "host", 4);
  const ScrDyn *port = scr_net_bound_opt(options, "port", 4);
  const ScrDyn *ipv6 = scr_net_bound_opt(options, "ipv6Only", 8);
  const ScrDyn *reuse = scr_net_bound_opt(options, "reusePort", 9);
  if ((host != NULL && host->kind != SCR_DYN_UNDEF) ||
      (port != NULL && port->kind != SCR_DYN_UNDEF) ||
      (ipv6 != NULL && ipv6->kind != SCR_DYN_UNDEF) ||
      (reuse != NULL && reuse->kind != SCR_DYN_UNDEF)) {
    scr_net_bound_mutual_exclusion(options);
    return NULL;
  }
  if (path->kind != SCR_DYN_STR) {
    scr_dyn_prop_type_fail("options.path", "of type string", path);
    return NULL;
  }
  const ScrStr *p = path->v.str;
  bool abstract = p->len > 0 && p->data[0] == '\0';
#if !defined(__linux__)
  if (abstract) {
    scr_dyn_arg_value_fail("options.path", "abstract socket paths are only supported on Linux", path);
    return NULL;
  }
#endif
  int fd = -1;
  int err = 0;
  size_t skip = abstract ? 1 : 0;
  if (p->len > skip && memchr(p->data + skip, '\0', p->len - skip) != NULL) err = EINVAL;
#ifndef _WIN32
  /* uv_pipe_bind's answers: a path longer than sun_path is EINVAL rather
   * than the kernel's ENAMETOOLONG, and an empty name is EINVAL on darwin
   * (bind(2) there says EACCES). Linux binds an empty name to an unnamed
   * socket and Node accepts it, so there the bind below stays in charge. */
  else if (p->len > sizeof(((struct sockaddr_un *)0)->sun_path)) err = EINVAL;
#if !defined(__linux__)
  else if (p->len == 0) err = EINVAL;
#endif
  else {
    struct sockaddr_un sa;
    memset(&sa, 0, sizeof sa);
    sa.sun_family = AF_UNIX;
    if (p->len > 0) memcpy(sa.sun_path, p->data, p->len);
    socklen_t salen = abstract ? (socklen_t)(sizeof sa - sizeof sa.sun_path + p->len)
                               : (socklen_t)sizeof sa;
    fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) {
      fputs("scriptc: socket() failed\n", stderr);
      abort();
    }
    scr_net_nonblock(fd);
    if (bind(fd, (struct sockaddr *)&sa, salen) != 0) {
      err = errno;
      scr_net_close_fd_raw(fd);
      fd = -1;
    }
  }
#else
  else err = ENOTSUP;
#endif
  if (err != 0) {
    /* libuv's uv_pipe_bind reports ENOENT as EACCES, as Windows does */
    if (err == ENOENT) err = EACCES;
    scr_net_bound_throw_bind(err, NULL, 0);
    return NULL;
  }
  ScrNetBoundSocket *b = calloc(1, sizeof *b);
  if (!b) scr_net_oom();
  b->rc = 1;
  b->fd = fd;
  b->is_pipe = true;
  b->abstract_path = abstract;
  b->path = scr_str_retain((ScrStr *)p);
  scr_net_bound_install();
  ScrDyn *box = scr_dyn_new_handle(b, SCR_DYNH_NET_BOUND_SOCKET);
  scr_net_bound_release(b);
  return box;
}

/* new net.BoundSocket([options]) — args is the argument array. +1. */
ScrDyn *scr_net_bound_socket_new(const ScrDyn *args) {
  const ScrDyn *options =
      args->kind == SCR_DYN_ARR && args->v.arr.len > 0 && scr_dyn_arr_has_index(args, 0) ? args->v.arr.items[0] : NULL;
  if (options != NULL && options->kind == SCR_DYN_UNDEF) options = NULL;
  /* A named typed record crosses as a capsule, whose properties only its
   * materialized view carries: the constructor reads that view, and the
   * rendering in an error names the fields. */
  ScrDyn *view = NULL;
  if (options != NULL && options->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize(options);
    if (scr_exc_pending()) {
      scr_dyn_release(view);
      return NULL;
    }
    options = view;
  }
  if (options != NULL && options->kind != SCR_DYN_OBJ) {
    scr_dyn_release(view);
    scr_dyn_arg_type_fail("options", "of type object", options);
    return NULL;
  }
  ScrDyn *out = NULL;
  if (options != NULL) {
    const ScrDyn *path = scr_dyn_obj_get(options, "path", 4);
    if (path != NULL && path->kind != SCR_DYN_UNDEF) {
      out = scr_net_bound_new_pipe(options, path);
      scr_dyn_release(view);
      return out;
    }
  }
  out = scr_net_bound_new_tcp(options);
  scr_dyn_release(view);
  return out;
}

/* The [Symbol.dispose] method as a function value (+1), cached per
 * thread: a no-op once the handle was closed or adopted. */
static SCR_TL ScrDyn *scr_net_bound_dispose_value;

static ScrDyn *scr_net_bound_dispose_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *self = scr_dyn_this_get();
  ScrDyn *out = NULL;
  ScrNetBoundSocket *b = scr_net_bound_of(self);
  if (b != NULL) {
    if (b->fd >= 0) {
      scr_net_close_fd_raw(b->fd);
      b->fd = -1;
#ifndef _WIN32
      if (b->is_pipe && !b->abstract_path) unlink(b->path->data);
#endif
    }
    out = scr_dyn_retain(scr_dyn_undefined());
  } else {
    scr_net_not_a_function("[Symbol.dispose]");
  }
  scr_dyn_release(self);
  return out;
}

static void scr_net_bound_teardown(void) {
  scr_dyn_release(scr_net_bound_dispose_value);
  scr_net_bound_dispose_value = NULL;
}

static ScrDyn *scr_net_bound_symbol_get(void *h, const ScrDyn *key) {
  (void)h;
  if (!scr_dyn_is_dispose_symbol(key)) return NULL;
  if (scr_net_bound_dispose_value == NULL) {
    ScrClosure *clo = scr_closure_new(NULL, 0);
    scr_net_bound_dispose_value =
        scr_dyn_new_func(clo, scr_net_bound_dispose_call, 0, "", "[Symbol.dispose]");
    scr_atexit(scr_net_bound_teardown);
  }
  return scr_dyn_retain(scr_net_bound_dispose_value);
}

static ScrDyn *scr_net_bound_get(void *h, const char *key, size_t len) {
  ScrNetBoundSocket *b = h;
  if (len == 6 && memcmp(key, "isPipe", 6) == 0) return scr_dyn_new_bool(b->is_pipe);
  return NULL;
}

static bool scr_net_bound_set(void *h, const char *key, size_t len, const ScrDyn *value) {
  (void)h;
  (void)value;
  static const char *const names[] = { "isPipe", NULL };
  return scr_net_getter_only_set("BoundSocket", names, key, len);
}

static ScrDyn *scr_net_bound_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                                    size_t argc, const char *what) {
  (void)self;
  (void)args;
  (void)argc;
  ScrNetBoundSocket *b = h;
  if (strcmp(method, "address") == 0) {
    if (b->fd < 0) {
      scr_net_bound_adopted();
      return NULL;
    }
    if (b->is_pipe) {
      ScrDyn *d = scr_dyn_new_str(b->path);
      return d;
    }
    return scr_dyn_retain(b->address);
  }
  if (strcmp(method, "fd") == 0) {
    if (b->fd < 0) {
      scr_net_bound_adopted();
      return NULL;
    }
    return scr_dyn_new_num((double)b->fd);
  }
  if (strcmp(method, "close") == 0) {
    if (b->fd < 0) {
      scr_net_bound_adopted();
      return NULL;
    }
    scr_net_close_fd_raw(b->fd);
    b->fd = -1;
#ifndef _WIN32
    if (b->is_pipe && !b->abstract_path) unlink(b->path->data);
#endif
    return scr_dyn_retain(scr_dyn_undefined());
  }
  scr_net_not_a_function(what);
  return NULL;
}

static ScrDyn *scr_net_bound_inspect_view(void *h) {
  (void)h;
  return scr_dyn_new_obj();
}

static const ScrDynHandleMethod scr_net_bound_methods[] = {
    { "address", 0, false, NULL },
    { "fd", 0, false, NULL },
    { "close", 0, false, NULL },
    { NULL, 0, false, NULL },
};

static const ScrDynHandleOps scr_net_bound_ops = {
    .cls = "BoundSocket",
    .retain = scr_net_bound_retain,
    .release = scr_net_bound_release,
    .invoke = scr_net_bound_invoke,
    .get = scr_net_bound_get,
    .set = scr_net_bound_set,
    .inspect_view = scr_net_bound_inspect_view,
    .json_empty_object = true,
    .inspect_view_empty = true,
    .symbol_get = scr_net_bound_symbol_get,
    .methods = scr_net_bound_methods,
};

static void scr_net_bound_install(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_dyn_handle_install(SCR_DYNH_NET_BOUND_SOCKET, &scr_net_bound_ops);
}

/* Adopts `b`, which the caller holds a reference to; the listen callback is
 * already in the 'listening' list, and this releases the caller's reference
 * on every path. The socket is held this way because the handle that named
 * it can be released while adoption runs (a 'newListener' hook that removes
 * the property it was read from), and the descriptor transfer and the bound
 * endpoint reads below must see the socket the handle named. */
static void scr_net_server_listen_bound_adopt(ScrNetServer *s, ScrNetBoundSocket *b) {
  scr_net_server_capture_listen(s);
  if (s->close_emitted) {
    scr_net_bound_release(b);
    return;
  }
  if (b->fd < 0) {
    scr_net_bound_adopted();
    scr_net_bound_release(b);
    return;
  }
  int fd = b->fd;
  b->fd = -1; /* ownership transfers to the server */
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  if (listen(fd, 511) != 0) {
    int err = errno;
    scr_net_close_fd_raw(fd);
    char msg[160];
    int n = snprintf(msg, sizeof msg, "listen %s", scr_net_errname(err));
    if (!s->pending_err) s->pending_err = scr_str_new(msg, n < 0 ? 0 : (size_t)n);
    scr_net_server_register(s); /* the sweep delivers the failure */
    scr_net_bound_release(b);
    return;
  }
  s->fd = fd;
  s->listening = true;
  s->emit_listening = true;
  s->adopted = true;
  if (b->is_pipe) {
    scr_str_release(s->unix_path);
    s->unix_path = scr_str_retain(b->path);
  } else {
    s->port = (int)b->port;
    s->bound_v6 = b->family == 6;
    scr_str_release(s->bound_host);
    s->bound_host = scr_str_retain(b->ip);
  }
  scr_net_watch_read(fd, s, true);
  scr_net_server_register(s);
  scr_net_bound_release(b);
}

/* The same adoption over a checked-dynamic handle, which the adoption holds
 * by its own reference while it runs. */
static void scr_net_server_listen_bound_adopt_dyn(ScrNetServer *s, const ScrDyn *boundv) {
  ScrNetBoundSocket *b = scr_net_bound_of(boundv);
  if (b == NULL) return;
  scr_net_server_listen_bound_adopt(s, scr_net_bound_retain(b));
}

/* server.listen(boundSocket[, cb]): adopt the descriptor the bound socket
 * holds. Node's order: an already-listening server throws
 * ERR_SERVER_ALREADY_LISTEN before the callback joins 'listening', and a
 * consumed bound handle throws ERR_SOCKET_HANDLE_ADOPTED. Both errors are
 * catchable here (compiled callers check for the exception). The handle
 * arrives as a value the caller keeps alive; the dynamic listen path reads
 * an options bag's handle again after this registration instead (Node
 * reads `options.handle` after `once('listening')`). */
static void scr_net_server_listen_bound_impl(ScrNetServer *s, const ScrDyn *boundv,
                                             ScrClosure *cb /*moves, nullable*/) {
  if (s->listening) {
    static const char msg[] = "Listen method has been called more than once without closing.";
    if (cb) scr_closure_release(cb);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_SERVER_ALREADY_LISTEN");
    return;
  }
  ScrNetBoundSocket *b = scr_net_bound_of(boundv);
  if (b == NULL) {
    if (cb) scr_closure_release(cb);
    scr_dyn_arg_type_fail("handle", "an instance of BoundSocket", boundv);
    return;
  }
  /* Hold the native socket across the callback registration: its
   * 'newListener' hooks can release the value that named it. */
  scr_net_bound_retain(b);
  if (!scr_net_listen_add_cb(s, cb)) {
    scr_net_bound_release(b);
    return;
  }
  scr_net_server_listen_bound_adopt(s, b);
}

void scr_net_listen_bound(ScrNetServer *s, const ScrDyn *bound) {
  scr_net_server_listen_bound_impl(s, bound, NULL);
}

void scr_net_listen_bound_cb(ScrNetServer *s, const ScrDyn *bound, ScrClosure *cb /*moves, nullable*/) {
  scr_net_server_listen_bound_impl(s, bound, cb);
}

/* The JSON forms of the handles (scr_json.c calls toJSON through invoke). */

/* fromJSON's patterns (lib/internal/blocklist.js #parseIPInfo), matched
 * at the leftmost position as the regular expressions are: a dotted quad
 * of 1-3 digit groups for IPv4, and 1-45 of [0-9a-fA-F:.] for IPv6, whose
 * patterns also ignore case. */
static size_t scr_net_match_quad(const char *s, size_t n) {
  size_t i = 0;
  for (int part = 0; part < 4; part++) {
    if (part > 0) {
      if (i >= n || s[i] != '.') return 0;
      i++;
    }
    size_t d = 0;
    while (i < n && d < 3 && s[i] >= '0' && s[i] <= '9') i++, d++;
    if (d == 0) return 0;
  }
  return i;
}

static size_t scr_net_match_v6(const char *s, size_t n) {
  size_t i = 0;
  while (i < n && i < 45 &&
         ((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f') || (s[i] >= 'A' && s[i] <= 'F') ||
          s[i] == ':' || s[i] == '.'))
    i++;
  return i;
}

static size_t scr_net_match_digits(const char *s, size_t n, size_t max) {
  size_t i = 0;
  while (i < n && i < max && s[i] >= '0' && s[i] <= '9') i++;
  return i;
}

static bool scr_net_lit_at(const char *s, size_t n, const char *lit, bool fold) {
  size_t m = strlen(lit);
  if (m > n) return false;
  for (size_t i = 0; i < m; i++) {
    unsigned char a = (unsigned char)s[i], b = (unsigned char)lit[i];
    if (fold) {
      if (a >= 'A' && a <= 'Z') a += 32;
      if (b >= 'A' && b <= 'Z') b += 32;
    }
    if (a != b) return false;
  }
  return true;
}

/* One pattern: `<lit><ip>`, `<lit><ip>/<digits>` or `<lit><ip>-<ip>`.
 * Fills the captured spans; false when no position matches. */
typedef struct {
  const char *a;
  size_t alen;
  const char *b;
  size_t blen;
} ScrNetCapture;

static bool scr_net_match_rule(const ScrStr *item, const char *lit, bool v6, char tail, size_t tail_max,
                               ScrNetCapture *cap) {
  const char *s = item->data;
  size_t n = item->len, m = strlen(lit);
  for (size_t at = 0; at + m <= n; at++) {
    if (!scr_net_lit_at(s + at, n - at, lit, v6)) continue;
    size_t i = at + m;
    size_t a = v6 ? scr_net_match_v6(s + i, n - i) : scr_net_match_quad(s + i, n - i);
    if (a == 0) continue;
    cap->a = s + i;
    cap->alen = a;
    if (tail == 0) return true;
    i += a;
    if (i >= n || s[i] != tail) continue;
    i++;
    size_t b = tail == '/' ? scr_net_match_digits(s + i, n - i, tail_max)
               : v6        ? scr_net_match_v6(s + i, n - i)
                           : scr_net_match_quad(s + i, n - i);
    if (b == 0) continue;
    cap->b = s + i;
    cap->blen = b;
    return true;
  }
  return false;
}

static bool scr_net_str_has(const ScrStr *s, const char *needle) {
  size_t m = strlen(needle);
  for (size_t i = 0; i + m <= s->len; i++)
    if (memcmp(s->data + i, needle, m) == 0) return true;
  return false;
}

static ScrDyn *scr_net_span_dyn(const char *p, size_t n) {
  ScrStr *s = scr_str_new(p, n);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* Runs one parsed rule through the add* entry point, as #parseIPInfo
 * calls this.addSubnet / addAddress / addRange. */
static void scr_net_from_json_item(ScrNetBlockList *l, const ScrStr *item) {
  ScrNetCapture c;
  for (int pass = 0; pass < 2; pass++) {
    bool v6 = pass == 1;
    if (!scr_net_str_has(item, v6 ? "IPv6" : "IPv4")) continue;
    ScrDyn *family = scr_net_dyn_str(v6 ? "ipv6" : "ipv4");
    ScrDyn *args[3] = { NULL, NULL, family };
    bool done = true;
    if (scr_net_match_rule(item, v6 ? "Subnet: IPv6 " : "Subnet: IPv4 ", v6, '/', v6 ? 3 : 2, &c)) {
      args[0] = scr_net_span_dyn(c.a, c.alen);
      double prefix = 0;
      for (size_t i = 0; i < c.blen; i++) prefix = prefix * 10 + (c.b[i] - '0');
      args[1] = scr_dyn_new_num(prefix);
      scr_net_blocklist_subnet(l, args, 3, false);
    } else if (scr_net_match_rule(item, v6 ? "Address: IPv6 " : "Address: IPv4 ", v6, 0, 0, &c)) {
      args[0] = scr_net_span_dyn(c.a, c.alen);
      args[1] = family;
      scr_net_blocklist_add_address(l, args, 2, false);
      args[1] = NULL;
    } else if (scr_net_match_rule(item, v6 ? "Range: IPv6 " : "Range: IPv4 ", v6, '-', 0, &c)) {
      args[0] = scr_net_span_dyn(c.a, c.alen);
      args[1] = scr_net_span_dyn(c.b, c.blen);
      scr_net_blocklist_add_range(l, args, 3, false);
    } else {
      done = false;
    }
    scr_dyn_release(args[0]);
    scr_dyn_release(args[1]);
    scr_dyn_release(family);
    if (done) return;
  }
}

static bool scr_net_all_strings(const ScrDyn *v) {
  for (size_t i = 0; i < v->v.arr.len; i++) {
    const ScrDyn *item = scr_dyn_arr_has_index(v, i) ? v->v.arr.items[i] : scr_dyn_undefined();
    if (item->kind != SCR_DYN_STR) return false;
  }
  return true;
}

static void scr_net_blocklist_from_json(ScrNetBlockList *l, ScrDyn *const *args, size_t argc) {
  const ScrDyn *data = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *parsed = NULL;
  if (data->kind == SCR_DYN_STR) {
    parsed = scr_json_parse(data->v.str);
    if (parsed == NULL || scr_exc_pending()) {
      scr_dyn_release(parsed);
      return;
    }
    data = parsed;
  }
  if (data->kind != SCR_DYN_ARR || !scr_net_all_strings(data)) {
    scr_dyn_arg_type_fail("data", "of type string or string[]", data);
    scr_dyn_release(parsed);
    return;
  }
  for (size_t i = 0; i < data->v.arr.len && !scr_exc_pending(); i++)
    scr_net_from_json_item(l, data->v.arr.items[i]->v.str);
  scr_dyn_release(parsed);
}

/* BlockList.PRIVATE_RANGES: one frozen array of Node's CIDR strings,
 * released at exit. +1. */
static SCR_TL ScrDyn *scr_net_private_ranges;

static void scr_net_private_ranges_cleanup(void) {
  ScrDyn *ranges = scr_net_private_ranges;
  scr_net_private_ranges = NULL;
  scr_dyn_release(ranges);
}

ScrDyn *scr_net_block_list_private_ranges(void) {
  ScrDyn *ranges = scr_net_private_ranges;
  if (ranges == NULL) {
    static const char *const cidrs[] = { "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
                                         "::1/128", "169.254.0.0/16", "fe80::/10", "fc00::/7" };
    ScrDyn *arr = scr_dyn_new_arr();
    for (size_t i = 0; i < sizeof cidrs / sizeof cidrs[0]; i++) scr_dyn_arr_push(arr, scr_net_dyn_str(cidrs[i]));
    ranges = scr_dyn_freeze_data(arr); /* +1 on the same array */
    scr_dyn_release(arr);
    scr_net_private_ranges = ranges;
    scr_atexit(scr_net_private_ranges_cleanup);
  }
  return scr_dyn_retain(ranges);
}

/* The address fields as dyn values (+1): remotePort (0), remoteFamily
 * (1), localAddress (2), localPort (3) and localFamily (4), each
 * undefined when unknown. */
ScrDyn *scr_net_sock_addr_field(ScrNetSocket *s, double field) {
  int f = (int)field;
  if (f == 0 || f == 3) {
    double port = f == 0 ? scr_net_sock_remote_port(s) : scr_net_sock_local_port(s);
    return isnan(port) ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_num(port);
  }
  ScrStr *v = f == 1 ? scr_net_sock_remote_family(s)
              : f == 2 ? scr_net_sock_local_address(s)
                       : scr_net_sock_local_family(s);
  if (v == NULL) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *d = scr_dyn_new_str(v);
  scr_str_release(v);
  return d;
}

double scr_net_sock_bytes_read(ScrNetSocket *s) { return (double)s->bytes_read; }

/* socket.connecting: a dial in progress (deferred, looking up, or
 * awaiting the TCP handshake or the proxy tunnel). */
bool scr_net_sock_connecting(ScrNetSocket *s) {
  return s->fd >= 0 ? s->connecting || s->tunnel != NULL : (s->dial_deferred || s->lookup_wait);
}

/* socket.pending: no open handle yet (or anymore), or still connecting. */
bool scr_net_sock_pending(ScrNetSocket *s) { return s->fd < 0 || scr_net_sock_connecting(s); }

/* socket.readyState, Node's getter: opening while connecting, then by
 * which halves are still readable and writable. +1. */
ScrStr *scr_net_sock_ready_state(ScrNetSocket *s) {
  const char *state;
  if (scr_net_sock_connecting(s)) state = "opening";
  else {
    bool r = scr_net_sock_readable(s), w = scr_net_sock_writable(s);
    state = r && w ? "open" : r ? "readOnly" : w ? "writeOnly" : "closed";
  }
  return scr_str_new(state, strlen(state));
}

void scr_net_sock_on_ready(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->ready_ls, cb, NULL, once);
}

/* close(hadError) and write(chunk, cb(err)) listeners as dyn functions,
 * called with the hadError boolean and null. */
void scr_net_sock_on_close_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/, bool once) {
  if (s->close_emitted) return;
  scr_net_ls_add(&s->close_ls, scr_dyn_listener_closure_fn(listener, (void *)&scr_net_dyn_fire_arg),
                 (void *)&scr_net_dyn_fire_arg, once);
}

/* Whether a socket still owns a live TCP descriptor that has read nothing,
 * written nothing, buffered nothing and carries no encoding — Node's
 * assertTransferableSocket in lib/net.js, which also refuses a TLS socket
 * because its handle is a TLSWrap rather than a TCP. */
static bool scr_net_sock_transferable(ScrNetSocket *s) {
  if (s->tops != NULL) return false;
  if (s->fd < 0 && s->adopted_by == NULL) return false;
  if (s->connecting || scr_net_sock_destroyed(s)) return false;
  if (s->unix_path != NULL) return false;
  if (s->server != NULL && s->server->unix_path != NULL) return false;
  return s->bytes_read == 0 && s->bytes_written == 0 && s->rlen == s->rhead &&
         scr_net_sock_writable_length(s) == 0 && s->encoding == NULL;
}

/* The class name of a listed node:net handle as Node's duplicate-entry
 * message spells it ("TLSSocket" for a TLS-wrapped socket), or NULL for
 * every other value; *refused reports a state Node's transfer guard
 * refuses, whose message names *state_cls. */
const char *scr_net_transfer_name(const ScrDyn *value, bool *refused, const char **state_cls) {
  *refused = false;
  if (value == NULL || value->kind != SCR_DYN_HANDLE) return NULL;
  switch (value->v.handle.tag) {
  case SCR_DYNH_NET_SOCKET: {
    ScrNetSocket *s = value->v.handle.ptr;
    *state_cls = "Socket";
    *refused = !scr_net_sock_transferable(s);
    return s->tops != NULL ? "TLSSocket" : "Socket";
  }
  case SCR_DYNH_NET_SERVER: {
    const ScrNetServer *s = value->v.handle.ptr;
    *state_cls = "Server";
    *refused = !(s->fd >= 0 && s->listening && s->unix_path == NULL);
    return "Server";
  }
  case SCR_DYNH_NET_BOUND_SOCKET: {
    const ScrNetBoundSocket *b = value->v.handle.ptr;
    *state_cls = "BoundSocket";
    *refused = !(b->fd >= 0 && !b->is_pipe);
    return "BoundSocket";
  }
  default:
    return NULL;
  }
}

/* ── 'lookup' ─────────────────────────────────────────────────────────── */

typedef struct ScrNetLookupEv {
  struct ScrNetLookupEv *next;
  ScrStr *host;
  ScrStr *ip;      /* NULL with err_msg */
  int family;
  ScrStr *err_msg; /* "getaddrinfo ENOTFOUND host" */
} ScrNetLookupEv;

static void scr_net_lookup_record(ScrNetSocket *s, const char *host, size_t host_len,
                                  const char *ip, int family, const char *err_msg) {
  ScrNetLookupEv *ev = calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->host = scr_str_new(host, host_len);
  ev->ip = ip != NULL ? scr_str_new(ip, strlen(ip)) : NULL;
  ev->family = family;
  ev->err_msg = err_msg != NULL ? scr_str_new(err_msg, strlen(err_msg)) : NULL;
  ScrNetLookupEv **link = &s->lookup_evs;
  while (*link) link = &(*link)->next;
  *link = ev;
}

static void scr_net_lookup_ev_free(ScrNetLookupEv *ev) {
  scr_str_release(ev->host);
  scr_str_release(ev->ip);
  scr_str_release(ev->err_msg);
  free(ev);
}

static void scr_net_lookup_free(ScrNetSocket *s) {
  while (s->lookup_evs) {
    ScrNetLookupEv *ev = s->lookup_evs;
    s->lookup_evs = ev->next;
    scr_net_lookup_ev_free(ev);
  }
}

/* Node emits ('lookup', err, address, family, host) from the resolver's
 * answer, before it dials: here the resolutions recorded at the dial reach
 * the listeners just before 'connect' (or the lookup's 'error'). */
static void scr_net_lookup_flush(ScrNetSocket *s) {
  while (s->lookup_evs && !scr_exc_pending()) {
    ScrNetLookupEv *ev = s->lookup_evs;
    s->lookup_evs = ev->next;
    if (s->lookup_ls.n > 0) {
      ScrDyn *args[4];
      if (ev->err_msg != NULL) {
        ScrError *e = scr_error_new(SCR_ERR_ERROR, ev->err_msg);
        const char *code = strchr(ev->err_msg->data, ' ');
        if (code != NULL) {
          char buf[32];
          size_t n = strcspn(code + 1, " ");
          if (n < sizeof buf) {
            memcpy(buf, code + 1, n);
            buf[n] = '\0';
            scr_error_set_code(e, buf);
          }
        }
        args[0] = scr_dyn_from_error(e);
        scr_error_release(e);
        args[1] = scr_dyn_retain(scr_dyn_undefined());
        args[2] = scr_dyn_retain(scr_dyn_undefined());
      } else {
        args[0] = scr_dyn_new_null();
        args[1] = scr_dyn_new_str(ev->ip);
        args[2] = scr_dyn_new_num((double)ev->family);
      }
      args[3] = scr_dyn_new_str(ev->host);
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&s->lookup_ls, &snap);
      scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) {
          ScrDyn *fn = scr_dyn_listener_fn(snap[i].cb);
          scr_dyn_release(scr_dyn_call(fn, args, 4, "listener"));
          scr_dyn_release(fn);
        }
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      for (size_t i = 0; i < 4; i++) scr_dyn_release(args[i]);
    }
    scr_net_lookup_ev_free(ev);
  }
}

static const ScrNetLookupOps scr_net_lookup_ops_impl = {
  &scr_net_lookup_record,
  &scr_net_lookup_flush,
  &scr_net_lookup_free,
};

/* The C main of a program with a 'lookup' listener installs the lookup
 * records before any socket dials. */
void scr_net_lookup_install(void) { scr_net_lookup_ops = &scr_net_lookup_ops_impl; }

/* socket.on/once('lookup', listener) with a dyn function listener. The
 * socket resolved when net.connect ran, before the listener was added; it
 * delivers its recorded answers at the connect, like Node's asynchronous
 * lookup. */
void scr_net_sock_on_lookup(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/, bool once) {
  if (s->close_emitted) return;
  scr_net_ls_add(&s->lookup_ls, scr_dyn_listener_closure_fn(listener, (void *)&scr_net_dyn_fire_arg),
                 (void *)&scr_net_dyn_fire_arg, once);
}

/* socket.on/once('connectionAttempt' | 'connectionAttemptFailed' |
 * 'connectionAttemptTimeout', listener): the listener sees
 * (ip, port, addressType[, error]) from the dial's recorded attempts. The
 * closure's fire entry stays unset: scr_net_attempt_fire calls every
 * listener itself. */
void scr_net_sock_on_attempt(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/,
                             double which, bool once) {
  if (s->close_emitted) return;
  ScrNetLs *ls = which == SCR_NET_ATTEMPT_FAILED      ? &s->attempt_fail_ls
                 : which == SCR_NET_ATTEMPT_TIMEOUT   ? &s->attempt_timeout_ls
                                                      : &s->attempt_ls;
  scr_net_ls_add(ls, scr_dyn_listener_closure_fn(listener, NULL), NULL, once);
}

/* server.close((err) => ...): the callback runs at 'close' with undefined,
 * or with Node's ERR_SERVER_NOT_RUNNING when the server was not listening. */
static void scr_net_close_not_running_fire(ScrClosure *cb) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  static const char msg[] = "Server is not running.";
  ScrStr *text = scr_str_new(msg, sizeof msg - 1);
  ScrError *e = scr_error_new(SCR_ERR_ERROR, text);
  scr_str_release(text);
  scr_error_set_code(e, "ERR_SERVER_NOT_RUNNING");
  ScrDyn *err = scr_dyn_from_error(e);
  scr_error_release(e);
  scr_dyn_release(scr_dyn_call(fn, &err, 1, "listener"));
  scr_dyn_release(err);
  scr_dyn_release(fn);
}

void scr_net_server_close_dyn(ScrNetServer *s, const ScrDyn *listener /*borrowed*/) {
  ScrClosure *cb = scr_dyn_listener_closure_fn(
      listener, s->listening ? (void *)&scr_dyn_listener_fire0 : (void *)&scr_net_close_not_running_fire);
  scr_net_server_close(s, cb);
}

/* The rejected write's callback: callback(error) on the next tick. */
static void scr_net_write_err_fire(ScrClosure *self) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(self->caps[0]);
  ScrDyn *err = (ScrDyn *)scr_box_get_ref(self->caps[1]);
  ScrDyn *args[1] = { err };
  scr_dyn_release(scr_dyn_call(fn, args, 1, "callback"));
  scr_dyn_release(err);
  scr_dyn_release(fn);
}

void scr_net_sock_on_write_flush_dyn(ScrNetSocket *s, const ScrDyn *listener /*borrowed*/) {
  ScrNetSocket *w = s->adopted_by != NULL ? s->adopted_by : s;
  if (w->write_err_code != NULL) {
    ScrStr *msg = scr_str_new(w->write_err_msg, strlen(w->write_err_msg));
    ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
    scr_str_release(msg);
    scr_error_set_code(e, w->write_err_code);
    ScrClosure *clo = scr_dyn_listener_closure_fn(listener, (void *)&scr_net_write_err_fire);
    ScrClosure *job = scr_closure_new((void *)&scr_net_write_err_fire, 2);
    job->caps[0] = scr_box_retain(clo->caps[0]);
    job->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(job->caps[1], scr_dyn_from_error(e));
    scr_error_release(e);
    scr_closure_release(clo);
    scr_next_tick(job);
    return;
  }
  if (s->close_emitted) return;
  scr_net_sock_add_write_cb(s, scr_dyn_listener_closure_fn(listener, (void *)&scr_net_dyn_fire_arg),
                            (void *)&scr_net_dyn_fire_arg);
}

/* socket.setTimeout(ms[, callback]) as the program calls it: Node's
 * msecs check (a non-negative finite number), then the timer; a callback
 * becomes a once('timeout') listener, and with 0 it is removed. */
static bool scr_net_timeout_msecs_valid(double ms) {
  if (isfinite(ms) && ms >= 0) return true;
  char recv[48], msg[160];
  scr_num_received(ms, recv);
  int len = snprintf(msg, sizeof msg,
                     "The value of \"msecs\" is out of range. It must be a non-negative finite number. "
                     "Received %s",
                     recv);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
  return false;
}

void scr_net_sock_set_timeout_checked(ScrNetSocket *s, double ms) {
  if (!scr_net_timeout_msecs_valid(ms)) return;
  scr_net_sock_set_timeout(s, ms);
}

void scr_net_sock_set_timeout_cb(ScrNetSocket *s, double ms, ScrClosure *cb /*moves*/) {
  if (!scr_net_timeout_msecs_valid(ms)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_set_timeout(s, ms);
  if (ms == 0) {
    scr_net_ls_remove_fn(&s->timeout_ls, cb);
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_on_timeout(s, cb, true);
}

/* The literal tests themselves are inline in scr_net.h, so the dgram unit's
 * dns literal checks share them without linking this unit. */
static ScrStr *scr_net_ip_input(const ScrDyn *input) {
  return input->kind == SCR_DYN_STR ? scr_str_retain(input->v.str) : scr_dyn_string_coerce_js(input);
}

double scr_net_is_ip(const ScrDyn *input) {
  ScrStr *t = scr_net_ip_input(input);
  if (!t) return 0;
  double r = scr_net_ip_text_family(t->data, t->len);
  scr_str_release(t);
  return r;
}

bool scr_net_is_ipv4(const ScrDyn *input) { return scr_net_is_ip(input) == 4; }
bool scr_net_is_ipv6(const ScrDyn *input) { return scr_net_is_ip(input) == 6; }

void scr_net_sock_destroy(ScrNetSocket *s) {
  if (s->adopted_by != NULL) {
    scr_net_sock_destroy(s->adopted_by);
    return;
  }
  if (s->fd < 0 && !s->in_registry) {
    /* an idle socket (no descriptor, nothing registered): Node still
     * destroys it — destroyed turns true and 'close' fires once */
    s->rd_eof = true;
    s->wr_done = true;
    if (!s->close_emitted && !s->emit_close) {
      s->emit_close = true;
      scr_net_sock_register(s);
      scr_net_work_add(s);
    }
    return;
  }
  if (s->connecting) s->closed_before_connect = true;
  s->rd_eof = true;
  s->wr_done = true;
  scr_net_sock_close_fd(s); /* 'close' fires at the next sweep */
}

/* ── the paused-mode surface (the demux path: once('readable') +
 * read(1) + unshift) ─────────────────────────────────────────────────── */

/* Append arrived bytes to the receive buffer (paused-mode reads). */
static void scr_net_sock_append_rbuf(ScrNetSocket *s, const char *data, size_t len) {
  if (len == 0) return;
  if (s->rhead > 0) {
    memmove(s->rbuf, s->rbuf + s->rhead, s->rlen - s->rhead);
    s->rlen -= s->rhead;
    s->rhead = 0;
  }
  if (s->rlen + len > s->rcap) {
    size_t cap = s->rcap ? s->rcap : 4096;
    while (cap < s->rlen + len) cap *= 2;
    s->rbuf = realloc(s->rbuf, cap);
    if (!s->rbuf) scr_net_oom();
    s->rcap = cap;
  }
  memcpy(s->rbuf + s->rlen, data, len);
  s->rlen += len;
}

void scr_net_sock_on_readable(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || s->rd_eof) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->readable_ls, cb, NULL, once);
  scr_net_sock_update_read(s);
}

/* socket.read(n): n > 0 answers exactly n buffered bytes or NULL (Node's
 * less-than-n-buffered answer); n <= 0 (the read() form) drains the
 * whole buffer, NULL when empty. Always +1. */
ScrBytes *scr_net_sock_read_bytes(ScrNetSocket *s, double n) {
  size_t avail = s->rlen - s->rhead;
  size_t want = n > 0 ? (size_t)n : avail;
  if (avail == 0 || want == 0 || want > avail) return NULL;
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)want);
  out->is_buffer = true; /* socket.read() answers a Buffer */
  size_t took = scr_net_sock_take_buffered(s, (char *)out->data, want);
  (void)took;
  return out;
}

/* socket.unshift(buf): the bytes re-enter the FRONT of the receive
 * buffer — every consumer (data listeners, an http parser, a TLS bio)
 * sees them before anything still in the kernel. */
void scr_net_sock_unshift_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  if (data->len == 0) return;
  scr_net_work_add(s);
  size_t avail = s->rlen - s->rhead;
  if (s->rhead >= data->len) {
    /* room at the front (the read(1)-then-unshift shape: the byte slots
     * straight back where it came from) */
    s->rhead -= data->len;
    memcpy(s->rbuf + s->rhead, data->data, data->len);
    return;
  }
  size_t total = data->len + avail;
  char *fresh = malloc(total > 0 ? total : 1);
  if (!fresh) scr_net_oom();
  memcpy(fresh, data->data, data->len);
  if (avail > 0) memcpy(fresh + data->len, s->rbuf + s->rhead, avail);
  free(s->rbuf);
  s->rbuf = fresh;
  s->rhead = 0;
  s->rlen = total;
  s->rcap = total > 0 ? total : 1;
}

/* server.emit('connection', socket): route an accepted socket into
 * ANOTHER server — the demux pattern (portless's first-byte TLS peek).
 * The target's protocol layer claims the socket (the http parser, or
 * the TLS transport whose deferred 'connection' fires post-handshake);
 * the socket's owning server stays the accepting one, exactly Node's
 * connection accounting. */
void scr_net_server_emit_connection(ScrNetServer *srv, ScrNetSocket *sock) {
  if (srv->close_emitted) return;
  /* Node's TLSSocket records the server it belongs to (`server: this`), so
   * a handshake this server rejects reports 'tlsClientError' on it, exactly
   * as an accepted connection does. The socket is not this server's counted
   * connection, so the owner backref stays separate from `server`. */
  scr_net_sock_set_owner_server(sock, srv);
  if (srv->native_conn) {
    srv->native_conn(srv->native_ctx, sock);
    if (scr_exc_pending()) return;
  }
  if (srv->defer_conn) {
    /* the handshake's 'secureConnection' listeners and the createServer
     * handler wait for establishment */
    if (sock->conn_pending) scr_net_server_release(sock->conn_pending);
    sock->conn_pending = scr_net_server_retain(srv);
    sock->conn_pending_secure = true;
  }
  /* Node dispatches the 'connection' event itself: the listeners see the
   * raw socket before the transport's handshake starts, on a plain and a
   * TLS server alike. */
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&srv->conn_ls, &snap);
  scr_dyn_this_push(srv, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(sock));
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* The accepting server of a server-side socket (BORROWED; NULL on client
 * sockets) — the protocol layer binds it as the ambient receiver when
 * firing server-level events ('request': Node's this === server). */
ScrNetServer *scr_net_sock_server(ScrNetSocket *s) { return s->server; }

/* Binds a socket to the server it belongs to (Node's TLSSocket `server`):
 * a socket handed over by emit('connection') then reports its handshake
 * failures on that server too. */
void scr_net_sock_set_owner_server(ScrNetSocket *s, ScrNetServer *srv) {
  if (s == NULL || s->owner_server == srv) return;
  if (srv != NULL) scr_net_server_retain(srv);
  scr_net_server_release(s->owner_server);
  s->owner_server = srv;
}

ScrNetServer *scr_net_sock_owner_server(ScrNetSocket *s) {
  return s == NULL ? NULL : s->owner_server;
}

/* socket.setEncoding(enc): Node's Readable.setEncoding with a new
 * StringDecoder — any Buffer encoding name in any ASCII case; an unknown
 * name throws ERR_UNKNOWN_ENCODING. 'data' then delivers the decoded
 * strings, and a partial sequence held at EOF is the last 'data'. */
void scr_net_sock_set_encoding(ScrNetSocket *s, ScrStr *enc /*borrowed*/) {
  /* A connection of an HTTP server feeds its parser: Node replaces the
   * socket's setEncoding with a function that throws, and leaves it in
   * place when the connection is upgraded. */
  if (s->http_server_conn) {
    static const char msg[] = "Changing the socket encoding is not allowed per RFC7230 Section 3.";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_HTTP_SOCKET_ENCODING");
    return;
  }
  /* Node's normalizeEncoding answers utf8 for the empty name */
  ScrStr *canonical = enc->len == 0 ? scr_str_new("utf8", 4) : scr_bytes_normalize_encoding(enc);
  if (canonical == NULL) return; /* ERR_UNKNOWN_ENCODING pending */
  scr_str_release(s->encoding);
  s->encoding = canonical;
  s->dec_pending = 0;
}

/* setEncoding([encoding]) for an untyped argument: a missing or undefined
 * encoding means utf8 (StringDecoder's default), a string goes through the
 * decoder's table, and any other value is Node's argument TypeError. */
void scr_net_sock_set_encoding_dyn(ScrNetSocket *s, const ScrDyn *enc /*borrowed*/) {
  if (enc == NULL || enc->kind == SCR_DYN_UNDEF) {
    ScrStr *utf8 = scr_str_new("utf8", 4);
    scr_net_sock_set_encoding(s, utf8);
    scr_str_release(utf8);
    return;
  }
  if (enc->kind == SCR_DYN_STR) {
    scr_net_sock_set_encoding(s, enc->v.str);
    return;
  }
  scr_dyn_arg_type_fail("encoding", "of type string", enc);
}

/* pipe(dst): every arrived chunk forwards to dst; src EOF end()s dst
 * (Node's default). Also arms the read side — a pipe is a consumer. */
void scr_net_sock_pipe(ScrNetSocket *src, ScrNetSocket *dst) {
  if (src->pipe_dst) scr_net_sock_release(src->pipe_dst);
  src->pipe_dst = scr_net_sock_retain(dst);
  scr_net_sock_update_read(src);
}

void scr_net_sock_on_data(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetDataFn fn,
                           bool once) {
  if (s->close_emitted || s->rd_eof) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->data_ls, cb, (void *)fn, once);
  scr_net_sock_update_read(s);
}

void scr_net_sock_on_end(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || s->rd_eof) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->end_ls, cb, NULL, once);
}

void scr_net_sock_on_close(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->close_ls, cb, NULL, once);
}

/* Takes one specific close registration back: a listener that must not
 * outlive its purpose (the deferred-close watch) leaves the socket's list
 * when its deferral resolves, instead of accumulating until the socket
 * closes. */
void scr_net_sock_off_close(ScrNetSocket *s, ScrClosure *cb /*borrowed*/) {
  if (s == NULL || s->close_emitted) return;
  scr_net_ls_remove_last(&s->close_ls, cb);
}

void scr_net_sock_on_error(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn,
                            bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->err_ls, cb, (void *)fn, once);
}

void scr_net_sock_on_connect(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  /* a socket that took over another's connection never emits 'connect' */
  if (s->close_emitted || s->adopted_from != NULL) {
    scr_closure_release(cb);
    return;
  }
  if (!s->connecting && s->fd >= 0 && s->tunnel == NULL) {
    /* already connected: Node fires a late once('connect')… never — the
     * event is past. Release, like listeners after 'exit'. An idle socket
     * (no descriptor yet, not dialing) keeps the listener: connect() starts
     * the dial later, as Node's does. */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->conn_ls, cb, NULL, once);
}

/* The runtime-provided data adapters (the child/stdin thunk pattern). */
void scr_net_data_thunk0(ScrClosure *cb, ScrBytes *chunk) {
  (void)chunk;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk) {
  /* the listener owns its +1 param per the universal convention */
  ((void (*)(ScrClosure *, ScrBytes *))cb->fn)(cb, scr_bytes_retain(chunk));
}

/* The checked-dynamic data listener (a dynCheck-adapted (dyn) => void
 * closure): the chunk boxes BUFFER-flavored — Node hands Buffers to
 * 'data', so toString()/string coercion decode utf8 (the stream lane's
 * box-by-tag stance). The adapter owns its +1 dyn param. */
void scr_net_data_thunk_dyn(ScrClosure *cb, ScrBytes *chunk) {
  ScrDyn *d = scr_dyn_new_chunk(chunk);
  ((void (*)(ScrClosure *, ScrDyn *))cb->fn)(cb, d);
}

/* The string-TYPED data listener ((chunk: string) => void — the
 * setEncoding('utf8') shape): the chunk decodes as UTF-8 (WHATWG
 * replacement, Buffer.toString's algorithm) into the string the
 * annotation promises. Without setEncoding Node would hand a Buffer —
 * a string-typed listener there mistypes its own input, and the decode
 * is the honest reading of the annotation. */
void scr_net_data_thunk_str(ScrClosure *cb, ScrBytes *chunk) {
  if (scr_net_chunk_text != NULL) {
    ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, scr_str_retain(scr_net_chunk_text));
    return;
  }
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrStr *text = scr_bytes_to_str(chunk, enc);
  scr_str_release(enc);
  ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, text);
}

/* The connection-handler adapters: the socket arrives +1 from the firing
 * site; the zero-param shape releases it. */
void scr_net_conn_thunk0(ScrClosure *cb, ScrNetSocket *sock) {
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_conn_thunk_sock(ScrClosure *cb, ScrNetSocket *sock) {
  ((void (*)(ScrClosure *, ScrNetSocket *))cb->fn)(cb, sock);
}

/* ── the protocol-layer hooks (scr_http.c) ───────────────────────────── */

void scr_net_server_set_native_conn(ScrNetServer *s, ScrNetNativeConnFn fn, void *ctx,
                                     void (*ctx_free)(void *)) {
  s->native_conn = fn;
  s->native_ctx = ctx;
  s->native_ctx_free = ctx_free;
}

void scr_net_server_set_native_settle(ScrNetServer *s, void (*fn)(void *)) {
  s->native_settle = fn;
}

void scr_net_server_set_proto_settle(ScrNetServer *s, void (*fn)(void *)) {
  s->proto_settle = fn;
}

void scr_net_server_set_proto_close(ScrNetServer *s, void (*fn)(void *)) {
  s->proto_close = fn;
}

bool scr_net_server_settled(ScrNetServer *s) { return s->close_emitted; }

void scr_net_server_set_http_ctx(ScrNetServer *s, void *ctx) { s->http_ctx = ctx; }
void *scr_net_server_get_http_ctx(ScrNetServer *s) { return s->http_ctx; }

void scr_net_sock_set_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data,
                                     ScrNetNativeEventFn eof, ScrNetNativeEventFn closed,
                                     void *ctx, void (*ctx_free)(void *)) {
  s->native_data = data;
  s->native_eof = eof;
  s->native_closed = closed;
  s->native_idle = NULL;
  s->native_ctx = ctx;
  s->native_ctx_free = ctx_free;
  s->native_reader_ctx = ctx;
  scr_net_sock_update_read(s);
}

void scr_net_sock_set_native_reader_keep_ctx(ScrNetSocket *s, ScrNetNativeDataFn data,
                                              ScrNetNativeEventFn eof,
                                              ScrNetNativeEventFn closed, void *reader_ctx) {
  s->native_data = data;
  s->native_eof = eof;
  s->native_closed = closed;
  s->native_idle = NULL;
  s->native_reader_ctx = reader_ctx;
  scr_net_sock_update_read(s);
}

/* A protocol takeover: the stepped-aside reader's context (the HTTP parser
 * behind an upgrade/CONNECT handover keeps its connection until socket
 * death) is retired to the socket rather than released here — the takeover
 * happens inside that reader's own read callback, so freeing it now would be
 * a use-after-free. The socket releases retired contexts when it dies (and
 * at exit). */
void scr_net_sock_adopt_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data,
                                      ScrNetNativeEventFn eof, ScrNetNativeEventFn closed,
                                      void *ctx, void (*ctx_free)(void *)) {
  if (s->native_ctx_free != NULL && s->native_ctx != NULL) {
    if (s->nretired == s->retired_cap) {
      s->retired_cap = s->retired_cap ? s->retired_cap * 2 : 2;
      s->retired = realloc(s->retired, s->retired_cap * sizeof *s->retired);
      if (!s->retired) scr_net_oom();
    }
    s->retired[s->nretired].ctx = s->native_ctx;
    s->retired[s->nretired].free_fn = s->native_ctx_free;
    s->nretired++;
  }
  scr_net_sock_set_native_reader(s, data, eof, closed, ctx, ctx_free);
}

void scr_net_sock_set_native_idle_checker(ScrNetSocket *s, bool (*fn)(void *)) {
  s->native_idle = fn;
  s->http_server_conn = true; /* stays set after an upgrade, as Node's setEncoding override does */
}

/* The upgrade handover: clear the native reader's FN POINTERS but keep
 * the ctx (still freed at socket death as registered) — the protocol
 * parser steps aside mid-call and 'data'/pipe consumers take the raw
 * stream from the next byte on. */
void scr_net_sock_clear_native_reader(ScrNetSocket *s) {
  s->native_data = NULL;
  s->native_eof = NULL;
  s->native_closed = NULL;
  s->native_idle = NULL; /* upgraded and CONNECT sockets are outside HTTP close sweeps */
  s->native_http_timeout = NULL;
  s->native_write_progress = NULL;
  s->native_reader_ctx = NULL;
  scr_net_sock_update_read(s);
}

/* socket.destroyed — true once the fd is gone (destroy() or full close),
 * Node's flag for "this stream is done". */
bool scr_net_sock_destroyed(ScrNetSocket *s) {
  if (s->adopted_by != NULL) return scr_net_sock_destroyed(s->adopted_by);
  /* an idle constructed socket (no descriptor yet, nothing closed) is not
   * destroyed, as Node's stream flag says */
  return s->fd < 0 && (s->emit_close || s->close_emitted);
}

void scr_net_sock_set_h2_bound(ScrNetSocket *s) {
  if (s != NULL) s->h2_bound = true;
}

bool scr_net_sock_h2_bound(ScrNetSocket *s) { return s != NULL && s->h2_bound; }

/* socket.writable — Node's stream flag: the write half is open (no end()
 * yet, no FIN sent, fd alive). Connecting sockets answer true — writes
 * queue, exactly Node. */
bool scr_net_sock_writable(ScrNetSocket *s) {
  if (s->adopted_by != NULL) return scr_net_sock_writable(s->adopted_by);
  /* true until end() or the socket closes; an idle, connecting or
   * constructed socket can still be written, as Node's stream flag says */
  return !s->wr_ending && !s->wr_done && !s->close_emitted && !scr_net_sock_destroyed(s);
}

bool scr_net_sock_established(ScrNetSocket *s) {
  return (s->fd >= 0 || s->linked) && !s->connecting && s->tunnel == NULL &&
         (!s->tops || s->t_est);
}

/* The protocol layer's timeout/error hooks (scr_http.c's client and the
 * server parser's error swallowing). */
void scr_net_sock_set_native_events(ScrNetSocket *s, ScrNetNativeEventFn timeout,
                                     ScrNetNativeErrFn err) {
  s->native_timeout = timeout;
  s->native_err = err;
}

/* The write buffer moved: `fn` runs once per flush, after the syscalls,
 * with the socket's native context. */
void scr_net_sock_set_native_write_progress(ScrNetSocket *s, ScrNetNativeEventFn fn) {
  s->native_write_progress = fn;
}

void scr_net_sock_set_native_http_timeout(ScrNetSocket *s, ScrNetNativeTimeoutHandledFn fn) {
  s->native_http_timeout = fn;
}

/* Client connect completion for the protocol layer (the h2 session's
 * 'connect' moment) — fires before the socket's own conn_ls. */
void scr_net_sock_set_native_established(ScrNetSocket *s, ScrNetNativeEventFn fn) {
  s->native_established = fn;
}

/* Raw bytes from the protocol layer (head/framing text). */
void scr_net_sock_write_native(ScrNetSocket *s, const char *buf, size_t n) {
  scr_net_sock_write_raw(s, buf, n);
}

/* ── the transport hooks (scr_tls.c) ─────────────────────────────────── */

void scr_net_sock_set_tunnel_ex(ScrNetSocket *s, const char *request, size_t len,
                                ScrNetTunnelMsgFn msg_fn, void *ctx) {
  /* a deferred socket has no descriptor yet but is connecting: its CONNECT
   * exchange runs when the dial starts (connect_done pumps the tunnel) */
  if (!s->connecting || s->tunnel != NULL) return;
  ScrNetTunnel *t = calloc(1, sizeof *t);
  if (!t) scr_net_oom();
  t->out = malloc(len);
  if (!t->out) scr_net_oom();
  memcpy(t->out, request, len);
  t->out_len = len;
  t->msg_fn = msg_fn;
  t->msg_ctx = ctx;
  s->tunnel = t;
}

void scr_net_sock_set_tunnel(ScrNetSocket *s, const char *request, size_t len) {
  scr_net_sock_set_tunnel_ex(s, request, len, NULL, NULL);
}

void scr_net_sock_set_transport(ScrNetSocket *s, const ScrNetTransportOps *ops, void *tctx) {
  s->tops = ops;
  s->tctx = tctx;
  s->t_est = false;
  scr_net_sock_update_read(s); /* the handshake is a consumer */
  scr_net_sock_update_write(s);
}

/* A fresh socket takes over raw's open connection: the fd, the bytes it
 * buffered either way and the peer identity. raw keeps its listeners and
 * its server's accounting but does no I/O of its own; end() and destroy()
 * on it act on the new socket, and its 'close' fires just before the new
 * socket's. Bytes raw had not sent yet go out first. +1; the caller sets
 * the transport, then starts it with scr_net_sock_adopt_start. NULL when
 * raw has no open, idle connection to give (connecting, closed, already
 * wrapped, or carrying a transport). */
ScrNetSocket *scr_net_sock_adopt(ScrNetSocket *raw) {
  if (raw->fd < 0 || scr_net_sock_connecting(raw) || raw->adopted_by != NULL || raw->tops != NULL)
    return NULL;
  ScrNetSocket *t = scr_net_sock_new();
  scr_str_release(scr_net_sock_remote_address(raw)); /* cache the peer while the fd is raw's */
  if (raw->remote_cache) {
    t->remote_cache = scr_str_retain(raw->remote_cache);
    t->remote_port_cache = raw->remote_port_cache;
    t->remote_v6_cache = raw->remote_v6_cache;
  }
  memcpy(t->peer_ip, raw->peer_ip, sizeof t->peer_ip);
  t->peer_port = raw->peer_port;
  t->unrefd = raw->unrefd;
  t->rd_eof = raw->rd_eof;
  scr_net_sock_timer_cancel(raw);
  if (raw->read_armed) scr_net_watch_read(raw->fd, raw, false);
  if (raw->write_armed) scr_net_watch_write(raw->fd, raw, false);
  raw->read_armed = raw->write_armed = false;
  t->fd = raw->fd;
  raw->fd = -1;
  if (raw->rlen > raw->rhead) scr_net_sock_append_rbuf(t, raw->rbuf + raw->rhead, raw->rlen - raw->rhead);
  raw->rhead = raw->rlen = 0;
  while (raw->wlen > raw->whead) {
    ssize_t sent = scr_net_send(t->fd, raw->wbuf + raw->whead, raw->wlen - raw->whead);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) break; /* EAGAIN, or an error the transport will meet */
    raw->whead += (size_t)sent;
  }
  if (raw->wlen > raw->whead) {
    ScrNetTunnel *tun = calloc(1, sizeof *tun);
    if (!tun) scr_net_oom();
    tun->out_len = raw->wlen - raw->whead;
    tun->out = malloc(tun->out_len);
    if (!tun->out) scr_net_oom();
    memcpy(tun->out, raw->wbuf + raw->whead, tun->out_len);
    tun->send_only = true;
    t->tunnel = tun;
  }
  scr_net_sock_wq_clear(raw);
  scr_net_work_add(raw); /* its write callbacks see the buffer gone */
  raw->adopted_by = scr_net_sock_retain(t);
  t->adopted_from = scr_net_sock_retain(raw);
  scr_net_sock_register(t);
  return t;
}

/* Starts an adopted socket once its transport is set: the unsent bytes
 * drain first, then the handshake runs (over any bytes raw had already
 * read). */
void scr_net_sock_adopt_start(ScrNetSocket *t) {
  if (t->tunnel != NULL) {
    scr_net_sock_update_write(t);
    return;
  }
  /* the handshake starts from the poller (the socket is writable), never
   * the constructing stack — Node's start is asynchronous too */
  scr_net_sock_transport_want_write(t);
}

int scr_net_sock_fd(ScrNetSocket *s) { return s->fd; }

/* The host a client socket was told to dial (Node's socket._host). +1;
 * NULL on server sockets. */
ScrStr *scr_net_sock_dial_name(ScrNetSocket *s) {
  /* an idle socket never dialed (tls.connect's adoption probe reads this
   * before the socket is checked): no name to answer */
  return s != NULL && s->host_name != NULL ? scr_str_retain(s->host_name) : NULL;
}

/* Drain up to n bytes of the receive buffer (peeked/unshifted bytes) —
 * consumers call this BEFORE the fd so re-queued bytes keep their
 * position in the stream. */
size_t scr_net_sock_take_buffered(ScrNetSocket *s, char *buf, size_t n) {
  size_t avail = s->rlen - s->rhead;
  if (avail == 0) return 0;
  size_t take = n < avail ? n : avail;
  memcpy(buf, s->rbuf + s->rhead, take);
  s->rhead += take;
  if (s->rhead == s->rlen) s->rhead = s->rlen = 0;
  return take;
}

void scr_net_sock_transport_want_write(ScrNetSocket *s) {
  s->t_want_write = true;
  scr_net_sock_update_write(s);
}

/* The transport context, guarded by ops identity — the SNI answer path
 * re-finds its engine from the boxed socket, which may have died (or
 * been re-routed) between the callback and the answer. */
void *scr_net_sock_transport_ctx_for(ScrNetSocket *s, const ScrNetTransportOps *ops) {
  return s->tops == ops ? s->tctx : NULL;
}

/* Re-drive a parked handshake (the asynchronous SNI answer arrived; no
 * fd readiness is coming — the client is waiting for the ServerHello). */
void scr_net_sock_transport_resume(ScrNetSocket *s) { scr_net_sock_transport_pump(s); }

/* Replay raw bytes at the FRONT of the receive buffer (the SNI
 * pre-parse handing the consumed ClientHello back to the TLS bio) —
 * unshift's shape over a raw span. */
void scr_net_sock_replay(ScrNetSocket *s, const char *data, size_t len) {
  if (len == 0) return;
  scr_net_work_add(s);
  size_t avail = s->rlen - s->rhead;
  if (s->rhead >= len) {
    s->rhead -= len;
    memcpy(s->rbuf + s->rhead, data, len);
    return;
  }
  size_t total = len + avail;
  char *fresh = malloc(total);
  if (!fresh) scr_net_oom();
  memcpy(fresh, data, len);
  if (avail > 0) memcpy(fresh + len, s->rbuf + s->rhead, avail);
  free(s->rbuf);
  s->rbuf = fresh;
  s->rhead = 0;
  s->rlen = total;
  s->rcap = total;
}

/* The peer closed before the handshake finished, on a socket whose
 * stream the program already holds (new tls.TLSSocket): 'end', then
 * 'close' without an error, as Node reports it. */
void scr_net_sock_transport_eof(ScrNetSocket *s) {
  scr_net_sock_eof(s);
  if (s->fd >= 0) scr_net_sock_close_fd(s);
}

/* A listener for the handshake's completion once TCP is up (a socket
 * tls.connect({ socket }) took over is up from the start): it registers
 * until the transport establishes. */
void scr_net_sock_on_established(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || (s->fd < 0 && !s->linked) || s->tops == NULL || s->t_est) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->conn_ls, cb, NULL, once);
}

/* A transport failure that carries its own error object (tls.connect's
 * checkServerIdentity returned it): the socket emits that error with the
 * object's message and code. `err` moves. */
void scr_net_sock_transport_error_obj(ScrNetSocket *s, ScrDyn *err /*moves*/) {
  if (s->pending_err) {
    scr_dyn_release(err);
    return;
  }
  ScrDyn *mv = scr_dyn_obj_read(err, "message", 7);
  ScrStr *text = mv != NULL && mv->kind == SCR_DYN_STR
                     ? scr_str_retain(mv->v.str)
                     : scr_str_new("certificate identity check failed", 36);
  scr_dyn_release(mv);
  s->pending_err = text;
  s->had_error = true;
  s->pending_err_obj = err; /* moves */
  scr_net_sock_close_fd(s);
}

/* scr_net_sock_transport_error with the error's code given (static
 * storage), for messages whose text does not name it. */
void scr_net_sock_transport_error_code(ScrNetSocket *s, const char *msg, const char *code) {
  if (!s->pending_err) s->pending_code = code;
  scr_net_sock_transport_error(s, msg);
}

void scr_net_sock_transport_report(ScrNetSocket *s, const char *msg, const char *code) {
  if (s->pending_err) return;
  s->pending_err = scr_str_new(msg, strlen(msg));
  s->pending_code = code;
  scr_net_work_add(s);
}

void scr_net_sock_transport_ended(ScrNetSocket *s) {
  s->rd_eof = true;
  s->fin_seen = true;
  scr_net_fire0_this(&s->end_ls, s, SCR_DYNH_NET_SOCKET);
}

void scr_net_sock_transport_error(ScrNetSocket *s, const char *msg) {
  if (msg != NULL) {
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
  }
  scr_net_sock_close_fd(s); /* the sweep delivers 'error' (if any) then 'close' */
}

void scr_net_server_defer_connections(ScrNetServer *s) { s->defer_conn = true; }

/* Whether this server speaks TLS: the handshake-complete event is the
 * marker (tls.createServer/tls.Server and https set it; a plain net
 * server and http2's secure server do not). */
bool scr_net_server_is_tls(const ScrNetServer *s) { return s->defer_conn; }

void scr_net_server_get_native_conn(ScrNetServer *s, ScrNetNativeConnFn *fn, void **ctx,
                                     void (**ctx_free)(void *)) {
  *fn = s->native_conn;
  *ctx = s->native_ctx;
  *ctx_free = s->native_ctx_free;
}

/* ── the sweep: deferred emits ───────────────────────────────────────── */

/* The protocol layer's deferred-emit hook (scr_http.c: response/request
 * 'close' events and the client teardown queue fire from the sweep, one
 * pass after the work that flagged them — Node's later-than-the-handler
 * emits). Registered once by scr_http install-time code. */
enum { SCR_NET_PROTO_SLOTS = 4 };
static SCR_TL bool (*scr_net_proto_pendings[SCR_NET_PROTO_SLOTS])(void);
static SCR_TL void (*scr_net_proto_sweeps[SCR_NET_PROTO_SLOTS])(void);
static SCR_TL size_t scr_net_proto_n = 0;

/* ADDITIVE registration (each protocol unit — scr_http.c, scr_http2.c —
 * claims a slot at its install; both can co-link in one binary). */
void scr_net_set_proto_sweep(bool (*pending)(void), void (*sweep)(void)) {
  if (scr_net_proto_n == SCR_NET_PROTO_SLOTS) abort();
  scr_net_proto_pendings[scr_net_proto_n] = pending;
  scr_net_proto_sweeps[scr_net_proto_n] = sweep;
  scr_net_proto_n++;
}

static bool scr_net_proto_pending(void) {
  for (size_t i = 0; i < scr_net_proto_n; i++) {
    if (scr_net_proto_pendings[i]()) return true;
  }
  return false;
}

static void scr_net_proto_sweep(void) {
  for (size_t i = 0; i < scr_net_proto_n; i++) {
    scr_net_proto_sweeps[i]();
    if (scr_exc_pending()) return;
  }
}

/* Deferred work the sweep has for one socket. `due` answers for the
 * dispatch loop (a pass with only 'finish' flags and no listeners does not
 * need another turn); otherwise the answer is whether a sweep visit has
 * anything to do. */
static bool scr_net_sock_has_work(ScrNetSocket *s, bool due) {
  if (s->pending_err || (s->emit_close && !s->close_emitted)) return true;
  /* recorded 'lookup'/'connectionAttempt' events wait for the sweep */
  if (s->lookup_evs != NULL || s->attempt_evs != NULL) return true;
  if (s->link_kick) return true;
  if (s->finish_pending && (!due || s->finish_ls.n > 0)) return true;
  if (s->wcb_ls.n > 0 && (s->wlen == s->whead || s->fd < 0) && !s->wcb_deferred) return true;
  /* bytes already out of the kernel with a consumer waiting — decrypted
   * plaintext inside a transport, or unshifted bytes in the receive
   * buffer: the poller can't re-signal them, the sweep must deliver */
  bool consumers = (s->data_ls.n > 0 || s->pipe_dst || s->native_data || s->flowing) &&
                   !s->user_paused && !s->hold;
  if (consumers && (s->fd >= 0 || s->linked)) {
    if (s->tops && s->t_est && s->tops->pending && s->tops->pending(s->tctx)) return true;
    if (!s->tops && s->rlen > s->rhead) return true;
  }
  return false;
}

#ifdef SCR_RC_AUDIT
/* The queue's invariant: a registered socket outside it has no work. */
static void scr_net_work_audit(void) {
  for (ScrNetSocket *s = scr_net_socks; s; s = s->next) {
    if (s->work_slot == 0 && s != scr_net_sweep_cur && scr_net_sock_has_work(s, false)) {
      fprintf(stderr, "scr_net: a socket with deferred work is outside the work queue\n");
      abort();
    }
  }
}
#endif

static bool scr_net_flags_pending(void) {
  if (scr_net_proto_pending()) return true;
#ifdef SCR_RC_AUDIT
  scr_net_work_audit();
#endif
  for (size_t i = 0; i < scr_net_work_n; i++) {
    if (scr_net_sock_has_work(scr_net_work[i], true)) return true;
  }
  for (ScrNetServer *s = scr_net_servers; s; s = s->next) {
    if (s->pending_err || s->emit_listening) return true;
    if (s->closing && s->nconns == 0 && !s->close_emitted) return true;
  }
  return false;
}

/* Settles a server whose 'close' is due: fires the close callbacks and
 * listeners, drops every listener list (the cycle story), and leaves the
 * registry. Shared by the server sweep and the socket settle below —
 * Node emits a DRAINED server's 'close' before the dying socket's own
 * 'close', so the socket settle calls this mid-flight. */
static void scr_net_server_settle(ScrNetServer *srv) {
  srv->close_emitted = true;
  scr_net_fire0_this(&srv->close_ls, srv, SCR_DYNH_NET_SERVER);
  scr_net_ls_drop(&srv->conn_ls);
  scr_net_ls_drop(&srv->secure_conn_ls);
  scr_net_ls_drop(&srv->err_ls);
  scr_net_ls_drop(&srv->close_ls);
  scr_net_ls_drop(&srv->listening_cbs);
  scr_net_ls_drop(&srv->timeout_ls);
  scr_net_ls_drop(&srv->client_error_ls);
  scr_net_ls_drop(&srv->inert_ls);
  scr_net_ls_drop(&srv->new_listener_ls);
  scr_net_ls_drop(&srv->drop_ls);
  /* listen({ signal }): the registration detaches at the close — readline's
   * and http's story. Left in place, the server, its dispose closure and
   * the abort listener reach each other in a cycle the audit reports. */
  if (srv->abort_dispose != NULL) {
    ScrDyn *dispose = srv->abort_dispose;
    srv->abort_dispose = NULL;
    ScrDyn *r = scr_dyn_call(dispose, NULL, 0, "dispose");
    if (r) scr_dyn_release(r);
    scr_dyn_release(dispose);
  }
  if (srv->proto_settle && srv->http_ctx) srv->proto_settle(srv->http_ctx);
  if (srv->native_settle && srv->native_ctx) srv->native_settle(srv->native_ctx);
  scr_net_server_unregister(srv);
}

/* Fires a closed socket's 'close' and settles it: its server's count
 * drains, the protocol layer hears it, listeners drop and it leaves the
 * registry. A socket that took over another's connection settles that one
 * first, so the wrapped socket's 'close' comes just before its own. False
 * with an exception pending. */
/* The 'close' pass with the queued-write answers in registration order:
 * Node's _writeGeneric installs a once 'close' listener per write queued
 * while connecting, so the answer runs where that write happened relative
 * to the application's own close listeners (a listener registered before
 * the write sees 'close' first; one registered after it sees the answer
 * first). The position recorded at the first such write is the insertion
 * point; a socket that established before closing answers from the flush
 * path instead, and closed_before_connect is false. */
static void scr_net_sock_fire_close(ScrNetSocket *sock) {
  ScrNetL *snap = NULL;
  size_t n = scr_net_ls_snapshot(&sock->close_ls, &snap);
  size_t at = sock->wcb_close_armed && sock->wcb_close_at < n ? sock->wcb_close_at : n;
  bool answered = false;
  ScrDyn *had_error = scr_dyn_new_bool(sock->had_error);
  scr_dyn_this_push(sock, SCR_DYNH_NET_SOCKET);
  for (size_t i = 0; i <= n; i++) {
    if (!answered && i == at) {
      answered = true;
      if (sock->closed_before_connect && sock->wcb_ls.n > 0) {
        static const char text[] = "Socket closed before the connection was established";
        ScrStr *msg = scr_str_new(text, sizeof text - 1);
        ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
        scr_str_release(msg);
        scr_error_set_code(e, "ERR_SOCKET_CLOSED_BEFORE_CONNECTION");
        ScrDyn *error = scr_dyn_from_error(e);
        scr_error_release(e);
        scr_net_fire_arg_this(&sock->wcb_ls, error, sock, SCR_DYNH_NET_SOCKET);
        scr_dyn_release(error);
      }
    }
    if (i == n) break;
    if (!scr_exc_pending()) {
      if (snap[i].fn != NULL) ((ScrNetArgFn)snap[i].fn)(snap[i].cb, had_error);
      else ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  scr_dyn_release(had_error);
  free(snap);
}

static bool scr_net_sock_settle(ScrNetSocket *sock) {
  ScrNetSocket *raw = sock->adopted_from;
  if (raw != NULL) {
    sock->adopted_from = NULL;
    if (raw->adopted_by == sock) {
      raw->adopted_by = NULL;
      scr_net_sock_release(sock);
    }
    bool ok = raw->close_emitted || scr_net_sock_settle(raw);
    scr_net_sock_release(raw);
    if (!ok) return false;
  }
  sock->close_emitted = true;
  sock->emit_close = false;
  /* connect({ signal }): Node disposes the abort registration at 'close'.
   * The disposable must be CALLED — releasing it only drops the closure's
   * own references, while the signal keeps the listener (and through it
   * this socket) registered for the signal's lifetime, a cycle the audit
   * reports when the signal outlives the socket. */
  if (sock->abort_dispose != NULL) {
    ScrDyn *dispose = sock->abort_dispose;
    sock->abort_dispose = NULL;
    ScrDyn *r = scr_dyn_call(dispose, NULL, 0, "dispose");
    if (r) scr_dyn_release(r);
    scr_dyn_release(dispose);
  }
  /* The owning server's count drains FIRST, and a now-drained closing
   * server settles before this socket's own 'close' fires — Node's
   * observed order (differential: the net-echo fixture). */
  if (sock->server) {
    ScrNetServer *srv = sock->server;
    sock->server = NULL;
    srv->nconns--;
    if (srv->closing && srv->nconns == 0 && !srv->close_emitted) {
      scr_net_server_settle(srv);
    }
    scr_net_server_release(srv);
    if (scr_exc_pending()) return false;
  }
  if (sock->owner_server) {
    scr_net_server_release(sock->owner_server);
    sock->owner_server = NULL;
  }
  if (sock->native_closed) {
    sock->native_closed(sock->native_reader_ctx != NULL ? sock->native_reader_ctx : sock->native_ctx);
    if (scr_exc_pending()) return false;
  }
  scr_net_sock_fire_close(sock);
  /* the transport settles first: a listener its last events add (a TLS
   * server's 'tlsClientError') drops with the rest */
  if (sock->tops && sock->tops->settle) sock->tops->settle(sock->tctx);
  /* settle: listeners drop (cycle story) */
  scr_net_ls_drop(&sock->data_ls);
  scr_net_ls_drop(&sock->end_ls);
  scr_net_ls_drop(&sock->close_ls);
  scr_net_ls_drop(&sock->err_ls);
  scr_net_ls_drop(&sock->conn_ls);
  scr_net_ls_drop(&sock->timeout_ls);
  scr_net_ls_drop(&sock->readable_ls);
  scr_net_ls_drop(&sock->drain_ls);
  scr_net_ls_drop(&sock->finish_ls);
  scr_net_ls_drop(&sock->wcb_ls);
  scr_net_ls_drop(&sock->ready_ls);
  scr_net_ls_drop(&sock->lookup_ls);
  /* the attempt events cannot fire once the socket is closed, and a
   * listener that captures this socket would keep the closed socket (and
   * everything it holds) reachable through the untraced handle: drop them
   * with the other lists. */
  scr_net_ls_drop(&sock->attempt_ls);
  scr_net_ls_drop(&sock->attempt_fail_ls);
  scr_net_ls_drop(&sock->attempt_timeout_ls);
  if (sock->pipe_dst) {
    scr_net_sock_release(sock->pipe_dst);
    sock->pipe_dst = NULL;
  }
  if (sock->conn_pending) {
    scr_net_server_release(sock->conn_pending);
    sock->conn_pending = NULL;
  }
  /* A settled socket dispatches no further listener, so the AsyncLocalStorage
   * snapshots it captured with it are dead weight — and keeping them can
   * form a cycle the collector cannot see: a Set (or Map key) holding the
   * socket, stored in a store reached through the socket's own snapshot
   * (Set -> socket -> snapshot -> store -> Set). Drop them with the
   * listeners. */
  scr_als_ctx_release(sock->als);
  sock->als = NULL;
  scr_als_ctx_release(sock->end_ctx);
  sock->end_ctx = NULL;
  scr_net_sock_unregister(sock);
  return !scr_exc_pending();
}

/* One socket's deferred work, in the order the sweep has always run it;
 * false with an exception pending. */
static bool scr_net_sweep_sock(ScrNetSocket *sock) {
  if (sock->link_kick) {
    /* a linked socket's handshake starts, and its engine steps, off the
     * registering stack (Node starts a wrapped socket asynchronously) */
    sock->link_kick = false;
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    scr_net_sock_link_service(sock);
    scr_als_dispatch_leave(prev);
    if (scr_exc_pending()) return false;
  }
  if ((sock->fd >= 0 || sock->linked ||
       (!sock->rd_eof && !sock->tops && sock->rlen > sock->rhead)) &&
      !sock->user_paused && !sock->hold &&
      (sock->data_ls.n > 0 || sock->pipe_dst || sock->native_data || sock->flowing) &&
      ((sock->tops && sock->t_est && sock->tops->pending && sock->tops->pending(sock->tctx)) ||
       (!sock->tops && sock->rlen > sock->rhead))) {
    /* deliver bytes the kernel can't re-signal (see scr_net_sock_has_work) */
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    if (sock->fd >= 0 || sock->linked) {
      scr_net_sock_read(sock);
    } else {
      while (!sock->user_paused && !sock->hold && sock->rlen > sock->rhead) {
        char buf[65536];
        size_t take = scr_net_sock_take_buffered(sock, buf, sizeof buf);
        if (!scr_net_sock_deliver(sock, buf, take)) break;
      }
    }
    scr_als_dispatch_leave(prev);
    if (scr_exc_pending()) return false;
  }
  if (!sock->closed_before_connect && sock->wcb_ls.n > 0 && (sock->wlen == sock->whead || sock->fd < 0)) {
    /* write(chunk, cb): the buffer drained (this surface's flush
     * moment) — the callbacks fire off the sweep, never the writing
     * stack. A dead socket fires them too (the buffered bytes are
     * gone either way; Node errors them — documented divergence,
     * the no-backpressure stance). */
    ScrDyn *no_error = scr_dyn_new_null();
    scr_net_fire_arg_this(&sock->wcb_ls, no_error, sock, SCR_DYNH_NET_SOCKET);
    scr_dyn_release(no_error);
    if (scr_exc_pending()) return false;
    /* callbacks queued by a callback wait for the next tick */
    if (sock->wcb_ls.n > 0) scr_net_sock_defer_wcb(sock);
  }
  if (sock->finish_pending) {
    sock->finish_pending = false;
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->end_ctx);
    scr_net_fire0_this(&sock->finish_ls, sock, SCR_DYNH_NET_SOCKET);
    scr_als_dispatch_leave(prev);
    if (scr_exc_pending()) return false;
  }
  if (sock->lookup_evs != NULL) {
    /* the resolutions recorded at the dial reach their listeners before
     * the attempt events and before 'connect'/the dial's 'error' (Node
     * emits 'lookup' first) */
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    scr_net_lookup_ops->flush(sock);
    scr_als_dispatch_leave(prev);
    if (scr_exc_pending()) return false;
  }
  if (sock->attempt_evs != NULL) {
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    scr_net_attempt_fire(sock);
    scr_als_dispatch_leave(prev);
    if (scr_exc_pending()) return false;
  }
  if (sock->pending_err) {
    ScrStr *msg = sock->pending_err;
    sock->pending_err = NULL;
      /* the protocol layer gets first claim (the http conn/client owns
     * the error story: 'error' on the req, or Node's server-side
     * teardown without an event); unconsumed errors fall through to the socket's own
     * listeners — and the unhandled-'error' exit */
    bool consumed = false;
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    if (sock->native_err) consumed = sock->native_err(sock->native_ctx, msg);
    if (!consumed && !scr_exc_pending() && sock->err_optional && sock->err_ls.n == 0) {
      /* an idle socket's abort with no listener: no 'error' event, only the
       * 'close' the destroy scheduled */
    } else if (!consumed && !scr_exc_pending()) {
      ScrError *coded = NULL;
      ScrError *saved = scr_event_error_payload;
      if (sock->pending_name != NULL && strcmp(sock->pending_name, "AbortError") == 0) {
        /* connect({ signal }) aborted: Node's AbortError, not an Error */
        coded = scr_error_abort(NULL);
      } else if (sock->pending_err_obj != NULL) {
        /* the failure carries its own error object (a custom verifier's
         * Error): its message is the text, its code the error code */
        coded = scr_error_new(SCR_ERR_ERROR, msg);
        ScrDyn *cv = scr_dyn_obj_read(sock->pending_err_obj, "code", 4);
        if (cv != NULL && cv->kind == SCR_DYN_STR) coded->code = scr_str_retain(cv->v.str);
        scr_dyn_release(cv);
      } else if (sock->pending_code != NULL) {
        coded = scr_error_new(SCR_ERR_ERROR, msg);
        coded->code = scr_str_new(sock->pending_code, strlen(sock->pending_code));
      } else {
        coded = scr_net_system_error(msg);
      }
      if (coded != NULL) scr_event_error_payload = coded;
      scr_net_fire_err_this(&sock->err_ls, msg, sock, SCR_DYNH_NET_SOCKET);
      scr_event_error_payload = saved;
      if (coded != NULL) scr_error_release(coded);
    }
    scr_als_dispatch_leave(prev);
    sock->err_optional = false;
    sock->pending_code = NULL;
    sock->pending_name = NULL;
    scr_dyn_release(sock->pending_err_obj);
    sock->pending_err_obj = NULL;
    scr_str_release(msg);
    if (scr_exc_pending()) return false;
  }
  if (sock->emit_close && !sock->close_emitted && sock->fd < 0) {
    ScrAlsCtx *prev = scr_als_dispatch_enter(sock->als);
    bool settled = scr_net_sock_settle(sock);
    scr_als_dispatch_leave(prev);
    if (!settled) return false;
  }
  return true;
}

/* Sockets first (a dying connection may drain its server), servers after.
 * Every fire checks for a pending exception and bails — the loop surfaces
 * it as an uncaught throw. */
static void scr_net_sweep(void) {
  scr_net_proto_sweep();
  if (scr_exc_pending()) return;
  scr_net_sweeping = true;
  bool ok = true;
  while (ok && scr_net_work_n > 0) {
    ScrNetSocket *sock = scr_net_work_pop();
    scr_net_sweep_pos = sock->reg_seq;
    scr_net_sweep_cur = sock;
    scr_net_sock_retain(sock); /* callbacks may drop every other ref */
    ok = scr_net_sweep_sock(sock);
    scr_net_sweep_cur = NULL;
    /* work the visit left (or its callbacks made) waits for the next
     * sweep */
    if (scr_net_sock_has_work(sock, false)) scr_net_work_add(sock);
    scr_net_sock_release(sock);
  }
  scr_net_sweeping = false;
  for (size_t i = 0; i < scr_net_work_later_n; i++) {
    ScrNetSocket *s = scr_net_work_later[i];
    s->work_slot = 0;
    scr_net_work_add(s);
  }
  scr_net_work_later_n = 0;
  if (!ok) return;
  ScrNetServer *srv = scr_net_servers;
  while (srv) {
    ScrNetServer *next = srv->next;
    scr_net_server_retain(srv);
    if (srv->emit_listening) {
      srv->emit_listening = false;
      ScrAlsCtx *prev = scr_als_dispatch_enter(srv->listen_ctx);
      scr_net_fire0_this(&srv->listening_cbs, srv, SCR_DYNH_NET_SERVER);
      scr_als_dispatch_leave(prev);
      if (scr_exc_pending()) {
        scr_net_server_release(srv);
        return;
      }
    }
    if (srv->pending_err) {
      ScrStr *msg = srv->pending_err;
      srv->pending_err = NULL;
      ScrAlsCtx *prev = scr_als_dispatch_enter(srv->listen_ctx);
      ScrError *system = srv->listen_err;
      srv->listen_err = NULL;
      if (system == NULL) system = scr_net_system_error(msg);
      ScrError *saved = scr_event_error_payload;
      if (system != NULL) scr_event_error_payload = system;
      scr_net_fire_err_this(&srv->err_ls, msg, srv, SCR_DYNH_NET_SERVER);
      scr_event_error_payload = saved;
      if (system != NULL) scr_error_release(system);
      scr_als_dispatch_leave(prev);
      scr_str_release(msg);
      /* A failed listen SETTLES the handle: listeners drop (an error
       * listener capturing its own server would otherwise cycle forever —
       * the RC audit caught exactly that) and it leaves the registry. A
       * later listen() starts fresh; pre-failure listeners are gone,
       * where Node's would survive (SEMANTICS.md divergence 48). */
      if (!srv->listening && !srv->closing) {
        scr_net_ls_drop(&srv->conn_ls);
        scr_net_ls_drop(&srv->secure_conn_ls);
        scr_net_ls_drop(&srv->err_ls);
        scr_net_ls_drop(&srv->close_ls);
        scr_net_ls_drop(&srv->listening_cbs);
        scr_net_ls_drop(&srv->timeout_ls);
        scr_net_ls_drop(&srv->new_listener_ls);
        scr_net_ls_drop(&srv->inert_ls);
        /* the protocol and native contexts own listeners too: settle them as
         * a close does, so a listener capturing the server cannot keep it
         * alive through them after the failed listen */
        if (srv->proto_settle && srv->http_ctx) srv->proto_settle(srv->http_ctx);
        if (srv->native_settle && srv->native_ctx) srv->native_settle(srv->native_ctx);
        scr_net_server_unregister(srv);
      }
      if (scr_exc_pending()) {
        scr_net_server_release(srv);
        return;
      }
    }
    scr_net_server_release(srv);
    srv = next;
  }
  /* Drained closing servers settle in close-REQUEST order (close_seq),
   * not registry order — Node emits 'close' in the order close() was
   * called when several drain in one turn. */
  for (;;) {
    ScrNetServer *due = NULL;
    for (ScrNetServer *it = scr_net_servers; it; it = it->next) {
      if (it->closing && it->nconns == 0 && !it->close_emitted &&
          (due == NULL || it->close_seq < due->close_seq)) {
        due = it;
      }
    }
    if (due == NULL) return;
    scr_net_server_retain(due);
    ScrAlsCtx *prev = scr_als_dispatch_enter(due->close_ctx);
    scr_net_server_settle(due);
    scr_als_dispatch_leave(prev);
    scr_net_server_release(due);
    if (scr_exc_pending()) return;
  }
}

/* ── the loop hooks (scr_async.c) ────────────────────────────────────── */

/* Whether a socket keeps the loop alive, as libuv's active TCP handle
 * does: a ref'd socket that is connecting, reading or writing, or that has
 * events still to deliver. A connected socket whose reads are off (pause(),
 * or a full read-ahead buffer) and that has nothing to write does not, so a
 * program whose only open handle is such a socket exits, as under Node. */
static bool scr_net_sock_keeps_alive(ScrNetSocket *s) {
  if (s->unrefd) return false;
  if (s->fd < 0 || s->connecting || s->lookup_wait || scr_net_sock_has_work(s, true)) return true;
  return s->read_armed || s->write_armed || s->wlen > s->whead || (s->wr_ending && !s->wr_done);
}

/* Loop liveness: a ref'd server, an active socket, or pending protocol
 * work. */
static bool scr_net_pending(void) {
  for (ScrNetServer *srv = scr_net_servers; srv; srv = srv->next)
    if (!srv->unrefd) return true;
  for (ScrNetSocket *sock = scr_net_socks; sock; sock = sock->next) {
    if (scr_net_sock_keeps_alive(sock)) return true;
  }
  return scr_net_proto_pending();
}

/* Any handle, ref'd or not: the loop polls the net fd while it runs. */
static bool scr_net_io(void) { return scr_net_servers != NULL || scr_net_socks != NULL; }

/* socket.ref() / socket.unref() and the server pair: whether the handle
 * keeps the event loop alive (Node's default is ref'd). */
void scr_net_sock_set_ref(ScrNetSocket *s, bool ref) { s->unrefd = !ref; }
void scr_net_server_set_ref(ScrNetServer *s, bool ref) { s->unrefd = !ref; }
bool scr_net_sock_has_ref(ScrNetSocket *s) { return !s->unrefd; }

static int scr_net_pollfd(void) {
  return scr_net_poller != NULL ? scrp_poller_fd(scr_net_poller) : -1;
}

bool scr_loop_io_take(void);
bool scr_loop_io_more(void);
void scr_loop_io_reopen(void);

/* One poller event of a socket; false with an exception pending. */
static bool scr_net_sock_event(ScrNetSocket *s, unsigned events) {
  scr_net_work_add(s);
  if (events & SCRP_TIMER) {
    /* the idle period elapsed: 'timeout' fires once (one-shot — the
     * next activity re-arms); the socket stays open, like Node */
    s->timeout_armed = false;
    if (s->native_timeout) {
      s->native_timeout(s->native_ctx);
      if (scr_exc_pending()) return false;
    }
    if (s->server && s->server->http_timeout_surface &&
        s->native_http_timeout) {
      ScrNetServer *srv = scr_net_server_retain(s->server);
      bool handled = s->native_http_timeout(s->native_ctx);
      if (scr_exc_pending()) {
        scr_net_server_release(srv);
        return false;
      }
      bool server_handled = srv->timeout_ls.n > 0;
      if (server_handled) {
        ScrNetL *snap;
        size_t count = scr_net_ls_snapshot(&srv->timeout_ls, &snap);
        scr_dyn_this_push(srv, SCR_DYNH_NET_SERVER);
        for (size_t j = 0; j < count; j++) {
          if (!scr_exc_pending()) ((ScrNetConnFn)snap[j].fn)(snap[j].cb, scr_net_sock_retain(s));
          scr_closure_release(snap[j].cb);
        }
        scr_dyn_this_pop();
        free(snap);
      }
      if (!handled && !server_handled && !scr_exc_pending())
        scr_net_sock_destroy(s); /* Node's unhandled server timeout */
      scr_net_server_release(srv);
      if (scr_exc_pending()) return false;
    }
    scr_net_fire0_this(&s->timeout_ls, s, SCR_DYNH_NET_SOCKET);
    if (scr_exc_pending()) return false;
    if (s->fd < 0) return true;
  }
  /* kqueue delivers one direction per event (today's exact order);
   * epoll may coalesce both into one — writes first (connect
   * completion, flushes), then reads, re-checking the fd a write
   * failure may have closed. */
  if (events & SCRP_WRITABLE) {
    if (s->connecting) scr_net_sock_connect_done(s);
    else if (s->tunnel != NULL) scr_net_sock_tunnel_pump(s);
    else if (s->tops && !s->t_est) {
      s->t_want_write = false;
      scr_net_sock_transport_pump(s);
      if (!scr_exc_pending() && s->fd >= 0) scr_net_sock_update_write(s);
    } else {
      s->t_want_write = false;
      if (s->tops && s->tops->drain) s->tops->drain(s->tctx);
      scr_net_sock_flush(s);
    }
  }
  if ((events & SCRP_READABLE) && !scr_exc_pending() && s->fd >= 0) {
    if (s->h2_bound && s->native_data == NULL && s->native_eof != NULL) {
      ScrNetNativeEventFn cb = s->native_eof;
      void *ctx = s->native_reader_ctx != NULL ? s->native_reader_ctx : s->native_ctx;
      s->native_eof = NULL;
      cb(ctx);
    } else if (s->tunnel != NULL) scr_net_sock_tunnel_pump(s);
    else if (s->tops && !s->t_est) scr_net_sock_transport_pump(s);
    else scr_net_sock_read(s);
  }
  return true;
}

static void scr_net_dispatch(void) {
  if (!scr_net_servers && !scr_net_socks &&
      !scr_net_proto_pending()) {
    return;
  }
  /* One poller drain per loop iteration (scr_loop_io_take); a full batch
   * keeps draining within the phase's batch budget (scr_loop_io_more), like
   * libuv's poll phase. Deferred emits (the sweep) still run on every
   * call. */
  bool may_drain = scr_loop_io_take();
  for (;;) {
    scr_net_sweep();
    if (scr_exc_pending()) return;
    if (scr_net_poller == NULL) return;
    ScrPollerEvent evs[64];
    int n = 0;
    if (may_drain) {
      n = scrp_drain(scr_net_poller, evs, 64);
      may_drain = n == 64 && scr_loop_io_more();
    }
    for (int i = 0; i < n; i++) {
      void *udata = evs[i].udata;
      if (!udata) continue;
      int kind = *(int *)udata;
      if (kind == SCR_NET_K_SERVER) {
        /* 'connection' runs in the context of the listen() call. */
        ScrNetServer *srv = (ScrNetServer *)udata;
        ScrAlsCtx *prev = scr_als_dispatch_enter(srv->listen_ctx);
        scr_net_server_accept(srv);
        scr_als_dispatch_leave(prev);
      } else if (kind == SCR_NET_K_ATTEMPT) {
        /* the happy-eyeballs attempt deadline (an embedded key, so a
         * cancelled timer's late delivery is dropped here) */
        ScrNetAttemptTimer *timer = (ScrNetAttemptTimer *)udata;
        ScrNetSocket *s = timer->s;
        if (!s->attempt_armed) continue;
        ScrAlsCtx *prev = scr_als_dispatch_enter(s->als);
        scr_net_attempt_timed_out(s);
        scr_als_dispatch_leave(prev);
        if (scr_exc_pending()) return;
      } else if (kind == SCR_NET_K_SOCKET) {
        ScrNetSocket *s = (ScrNetSocket *)udata;
        /* A callback earlier in this batch may have closed this fd
         * (destroy inside a data listener) — its remaining events are
         * stale; the handle itself stays alive until the sweep. */
        if (s->fd < 0) continue;
        /* The socket's events run in its AsyncLocalStorage context. */
        ScrAlsCtx *prev = scr_als_dispatch_enter(s->als);
        bool ok = scr_net_sock_event(s, evs[i].events);
        scr_als_dispatch_leave(prev);
        if (!ok) return;
      }
      if (scr_exc_pending()) return;
    }
    if (!scr_net_flags_pending() && !may_drain) return;
    if (scr_loop_has_ready()) {
      /* microtasks interleave first; a full batch's rest drains on the
       * next call, still within this poll phase */
      if (may_drain) scr_loop_io_reopen();
      return;
    }
  }
}

/* Exit-time registry cleanup (the events-unit precedent): handles a
 * program legitimately leaves live at exit — a server running until
 * SIGTERM, sockets the peer never closed — release their listeners and
 * registry references so the RC audit sees a clean heap. */
static void scr_net_cleanup_atexit(void) {
  while (scr_net_socks) {
    ScrNetSocket *s = scr_net_socks;
    scr_net_ls_drop(&s->data_ls);
    scr_net_ls_drop(&s->end_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->timeout_ls);
    scr_net_ls_drop(&s->readable_ls);
    scr_net_ls_drop(&s->drain_ls);
    scr_net_ls_drop(&s->lookup_ls);
    scr_net_ls_drop(&s->attempt_ls);
    scr_net_ls_drop(&s->attempt_fail_ls);
    scr_net_ls_drop(&s->attempt_timeout_ls);
    /* Tear down the protocol layer's parser NOW: an in-flight http
     * exchange (a handler that threw before res.end()) holds req/res,
     * and the res holds this socket back — a cycle the lean untraced
     * handles cannot collect, visible only to the RC audit. No reads
     * follow at exit, so the parser hooks unhook first and the ctx
     * frees (scr_http_conn_free drops the in-flight pair; its close
     * emits are discarded at exit — the http unit's exiting flag). */
    if (s->native_ctx_free) {
      void (*ctx_free)(void *) = s->native_ctx_free;
      void *ctx = s->native_ctx;
      s->native_ctx_free = NULL;
      s->native_ctx = NULL;
      s->native_data = NULL;
      s->native_eof = NULL;
      s->native_closed = NULL;
      s->native_timeout = NULL;
      s->native_http_timeout = NULL;
  s->native_write_progress = NULL;
      s->native_established = NULL;
      s->native_err = NULL;
      ctx_free(ctx);
    }
    for (size_t i = 0; i < s->nretired; i++) s->retired[i].free_fn(s->retired[i].ctx);
    free(s->retired);
    s->retired = NULL;
    s->nretired = s->retired_cap = 0;
    if (s->pipe_dst) {
      scr_net_sock_release(s->pipe_dst);
      s->pipe_dst = NULL;
    }
    if (s->conn_pending) {
      scr_net_server_release(s->conn_pending);
      s->conn_pending = NULL;
    }
    if (s->server) {
      s->server->nconns--;
      scr_net_server_release(s->server);
      s->server = NULL;
    }
    /* a wrapped socket and the socket that took it over hold each other */
    if (s->adopted_by) {
      ScrNetSocket *t = s->adopted_by;
      s->adopted_by = NULL;
      scr_net_sock_release(t);
    }
    if (s->adopted_from) {
      ScrNetSocket *raw = s->adopted_from;
      s->adopted_from = NULL;
      scr_net_sock_release(raw);
    }
    scr_net_sock_unregister(s);
  }
  while (scr_net_servers) {
    ScrNetServer *s = scr_net_servers;
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->secure_conn_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->listening_cbs);
    scr_net_ls_drop(&s->new_listener_ls);
    scr_closure_release(s->close_override);
    s->close_override = NULL;
    scr_net_server_unregister(s);
  }
  free(scr_net_work);
  free(scr_net_work_later);
  scr_net_work = scr_net_work_later = NULL;
  scr_net_work_n = scr_net_work_cap = scr_net_work_later_n = scr_net_work_later_cap = 0;
}

void scr_net_install(void) {
  static SCR_TL bool installed = false;
  if (installed) return;
  installed = true;
  scr_atexit(scr_net_cleanup_atexit);
  scr_loop_set_net(&scr_net_pending, &scr_net_dispatch, &scr_net_pollfd);
  scr_loop_set_net_io(&scr_net_io);
}

/* ── checked-dynamic handle dispatch (SCR_DYNH_NET_SOCKET ops) ─────────
 * The socket half of the HANDLE crossing (scr_http.c hosts the req/res
 * half and the shared design comment): members dispatch onto the same
 * entry points the static lowerings use; real-but-unmodeled members meet
 * the "not supported yet" error path; unknown names answer Node's own
 * shapes ("<what> is not a function" / the undefined singleton). */

static void scr_net_dynh_unsupported(const char *member, const char *why) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'Socket.prototype.%s' on a dynamic value is not supported yet%s%s",
                   member, why ? " — " : "", why ? why : "");
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
}

/* The TLS-member hooks (scr_tls.c registers them when linked): TLSSocket
 * property reads, event names, and method names layer over the plain
 * socket dispatch without this unit naming that one's symbols. */
static SCR_TL const ScrNetDynhTlsHooks *scr_net_dynh_tls = NULL;
void scr_net_set_dynh_tls(const ScrNetDynhTlsHooks *hooks) { scr_net_dynh_tls = hooks; }

static bool scr_net_dynh_name_is(const ScrDyn *name, const char *lit) {
  size_t n = strlen(lit);
  return name->kind == SCR_DYN_STR && name->v.str->len == n &&
         memcmp(name->v.str->data, lit, n) == 0;
}

static ScrDyn *scr_net_dynh_sock_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  bool reg = false, once = false;
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) reg = true;
  else if (strcmp(method, "once") == 0) { reg = true; once = true; }
  if (reg) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_net_dynh_name_is(name, "data")) {
      scr_net_sock_on_data(s, scr_dyn_listener_closure_data(cb), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (scr_net_dynh_name_is(name, "end")) {
      scr_net_sock_on_end(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "close")) {
      /* The listener is called with hadError, as a typed one is. */
      scr_net_sock_on_close_dyn(s, cb, once);
    } else if (scr_net_dynh_name_is(name, "error")) {
      scr_net_sock_on_error(s, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_net_dynh_name_is(name, "connect")) {
      scr_net_sock_on_connect(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "lookup")) {
      /* (err, address, family, host) from the recorded resolution */
      scr_net_sock_on_lookup(s, cb, once);
    } else if (scr_net_dynh_name_is(name, "connectionAttempt")) {
      scr_net_sock_on_attempt(s, cb, SCR_NET_ATTEMPT, once);
    } else if (scr_net_dynh_name_is(name, "connectionAttemptFailed")) {
      scr_net_sock_on_attempt(s, cb, SCR_NET_ATTEMPT_FAILED, once);
    } else if (scr_net_dynh_name_is(name, "connectionAttemptTimeout")) {
      scr_net_sock_on_attempt(s, cb, SCR_NET_ATTEMPT_TIMEOUT, once);
    } else if (scr_net_dynh_name_is(name, "timeout")) {
      scr_net_sock_on_timeout(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "readable")) {
      scr_net_sock_on_readable(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "finish")) {
      /* fires once when the FIN goes out — once either way */
      scr_net_sock_on_finish(s, scr_dyn_listener_closure0(cb));
    } else if (scr_net_dynh_name_is(name, "drain")) {
      scr_net_sock_on_drain(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_tls != NULL && name->kind == SCR_DYN_STR &&
               scr_net_dynh_tls->on(s, name->v.str->data, cb, once)) {
      /* a TLS event name ('secureConnect'), handled by the TLS unit */
    } else {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "listening for '");
      if (name->kind == SCR_DYN_STR) {
        scr_jb_write(&b, name->v.str->data, name->v.str->len);
      }
      scr_jb_puts(&b, "' on a dynamic Socket is not supported yet");
      { ScrStr *refused = scr_jb_finish(&b); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (chunk->kind != SCR_DYN_STR && chunk->kind != SCR_DYN_BYTES) {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    bool ok = chunk->kind == SCR_DYN_STR ? scr_net_sock_write_str(s, chunk->v.str)
                                         : scr_net_sock_write_bytes(s, chunk->v.bytes);
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      /* write(chunk, cb): cb(null) when the buffer drains (sweep-deferred),
       * or cb(error) for a rejected write */
      scr_net_sock_on_write_flush_dyn(s, args[1]);
    }
    return scr_dyn_new_bool(ok);
  }
  if (strcmp(method, "end") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = NULL;
    if (chunk->kind == SCR_DYN_FUNC) { /* end(callback) */
      cb = chunk;
      chunk = scr_dyn_undefined();
    } else if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      cb = args[1]; /* end(chunk, callback) */
    }
    if (cb != NULL) scr_net_sock_on_finish(s, scr_dyn_listener_closure0(cb));
    if (chunk->kind == SCR_DYN_STR) scr_net_sock_end_str(s, chunk->v.str);
    else if (chunk->kind == SCR_DYN_BYTES) scr_net_sock_end_bytes(s, chunk->v.bytes);
    else if (chunk->kind == SCR_DYN_UNDEF || argc == 0) scr_net_sock_end(s);
    else {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pause") == 0) {
    scr_net_sock_release(scr_net_sock_pause(s)); /* the chaining +1; self answers */
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "resume") == 0) {
    scr_net_sock_release(scr_net_sock_resume(s));
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setNoDelay") == 0) {
    /* setNoDelay([enable]) — missing/undefined means true, Node */
    scr_net_sock_release(scr_net_sock_set_nodelay_dyn(s, argc > 0 ? args[0] : NULL));
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "destroySoon") == 0) {
    scr_net_sock_destroy_soon(s);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "destroy") == 0) {
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF) {
      scr_net_dynh_unsupported("destroy", "destroy(error) carries a payload this surface does not model");
      return NULL;
    }
    scr_net_sock_destroy(s);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF && args[1]->kind != SCR_DYN_FUNC) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    if (!scr_net_timeout_msecs_valid(ms->v.num)) return NULL;
    scr_net_sock_set_timeout(s, ms->v.num);
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      if (ms->v.num == 0) scr_net_ls_remove_fn(&s->timeout_ls, args[1]->v.fn.clo);
      else scr_net_sock_on_timeout(s, scr_dyn_listener_closure0(args[1]), true);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setKeepAlive") == 0) {
    /* setKeepAlive([enable][, initialDelay][, interval][, count]) — the
     * object form when enable is an object, the positional form
     * otherwise. */
    const ScrDyn *undef = scr_dyn_undefined();
    ScrNetSocket *out = scr_net_sock_set_keepalive_args_ret(
        s, argc > 0 ? args[0] : undef, argc > 1 ? args[1] : undef,
        argc > 2 ? args[2] : undef, argc > 3 ? args[3] : undef);
    if (out == NULL) return NULL;
    scr_net_sock_release(out);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTypeOfService") == 0) {
    const ScrDyn *tos = argc > 0 ? args[0] : scr_dyn_undefined();
    if (tos->kind != SCR_DYN_NUM || isnan(tos->v.num)) {
      scr_dyn_arg_type_fail("tos", "of type number", tos);
      return NULL;
    }
    if (floor(tos->v.num) != tos->v.num) {
      char recv[48], msg[160];
      scr_num_received(tos->v.num, recv);
      int len = snprintf(msg, sizeof msg,
                         "The value of \"tos\" is out of range. It must be an integer. Received %s",
                         recv);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
      return NULL;
    }
    if (tos->v.num < 0 || tos->v.num > 255) {
      char recv[48], msg[160];
      scr_num_received(tos->v.num, recv);
      int len = snprintf(msg, sizeof msg,
                         "The value of \"tos\" is out of range. It must be >= 0 && <= 255. Received %s",
                         recv);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
      return NULL;
    }
    scr_net_sock_release(scr_net_sock_set_tos(s, tos->v.num));
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getTypeOfService") == 0) {
    double tos = scr_net_sock_get_tos(s);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_num(tos);
  }
  if (strcmp(method, "setEncoding") == 0) {
    /* setEncoding([encoding]): a missing or undefined encoding means utf8
     * (StringDecoder's default), any other encoding name goes through the
     * decoder's table. */
    scr_net_sock_set_encoding_dyn(s, argc > 0 ? args[0] : scr_dyn_undefined());
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pipe") == 0) {
    const ScrDyn *dst = argc > 0 ? args[0] : scr_dyn_undefined();
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_net_sock_pipe(s, (ScrNetSocket *)dst->v.handle.ptr);
      return scr_dyn_retain((ScrDyn *)dst);
    }
    if (dst->kind == SCR_DYN_HANDLE) {
      /* Cross-unit destinations (a ServerResponse) accept the source
       * through their pipe_from hook — this unit cannot name theirs. */
      const ScrDynHandleOps *dops = scr_dyn_handle_ops_of(dst);
      if (dops->pipe_from && dops->pipe_from(dst->v.handle.ptr, self)) {
        return scr_dyn_retain((ScrDyn *)dst);
      }
    }
    scr_net_dynh_unsupported("pipe", "only Socket and ServerResponse destinations are modeled");
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *str = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(str);
    scr_str_release(str);
    return d;
  }
  if (strcmp(method, "ref") == 0 || strcmp(method, "unref") == 0) {
    scr_net_sock_set_ref(s, method[0] == 'r');
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "address") == 0) return scr_net_sock_address(s);
  if (strcmp(method, "resetAndDestroy") == 0) {
    scr_net_sock_release(scr_net_sock_reset_and_destroy(s));
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (scr_net_dynh_tls != NULL) {
    ScrDyn *out = NULL;
    if (scr_net_dynh_tls->invoke(s, method, args, argc, &out)) return out;
  }
  {
    static const char *const known[] = { "connect",
      "cork", "uncork", "read", "unpipe",
      "off", "removeListener", "removeAllListeners", "emit", "prependListener",
      "prependOnceListener", "listenerCount", "listeners", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(method, known[i]) == 0) {
        scr_net_dynh_unsupported(method, NULL);
        return NULL;
      }
    }
  }
  {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  return NULL;
}

/* The Socket members a property read answers as functions (`typeof
 * socket.setKeepAlive`, `const write = socket.write`): the names
 * scr_net_dynh_sock_invoke dispatches or reports as not supported yet.
 * Each name is one function value, as Node's prototype methods are, and
 * calls the member on the Socket it is called on. */
static const char *const scr_net_dynh_sock_methods[] = {
  "on", "once", "addListener", "write", "end", "pause", "resume", "setNoDelay",
  "setKeepAlive", "setTypeOfService", "getTypeOfService", "destroySoon", "destroy", "setTimeout",
  "setEncoding", "pipe", "toString",
  "ref", "unref", "address", "resetAndDestroy", "connect", "cork", "uncork", "read", "unpipe",
  "off", "removeListener", "removeAllListeners", "emit", "prependListener",
  "prependOnceListener", "listenerCount", "listeners",
};
#define SCR_NET_DYNH_SOCK_METHODS (sizeof scr_net_dynh_sock_methods / sizeof *scr_net_dynh_sock_methods)
static SCR_TL ScrDyn *scr_net_dynh_sock_method_fns[SCR_NET_DYNH_SOCK_METHODS];

static void scr_net_dynh_sock_methods_release(void) {
  for (size_t i = 0; i < SCR_NET_DYNH_SOCK_METHODS; i++) {
    scr_dyn_release(scr_net_dynh_sock_method_fns[i]);
    scr_net_dynh_sock_method_fns[i] = NULL;
  }
}

static ScrDyn *scr_net_dynh_sock_method_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  const char *method = scr_net_dynh_sock_methods[(size_t)scr_box_get_f64(clo->caps[0])];
  ScrDyn *self = scr_dyn_this_get();
  ScrDyn *result = NULL;
  if (self->kind == SCR_DYN_HANDLE && self->v.handle.tag == SCR_DYNH_NET_SOCKET)
    result = scr_net_dynh_sock_invoke(self->v.handle.ptr, self, method, args, argc, method);
  else
    scr_net_dynh_unsupported(method, "called on a value other than a Socket");
  scr_dyn_release(self);
  return result;
}

static ScrDyn *scr_net_dynh_sock_method_value(const char *key) {
  for (size_t i = 0; i < SCR_NET_DYNH_SOCK_METHODS; i++) {
    if (strcmp(key, scr_net_dynh_sock_methods[i]) != 0) continue;
    if (scr_net_dynh_sock_method_fns[i] == NULL) {
      bool first = true;
      for (size_t j = 0; j < SCR_NET_DYNH_SOCK_METHODS; j++)
        if (scr_net_dynh_sock_method_fns[j] != NULL) first = false;
      if (first) scr_atexit(scr_net_dynh_sock_methods_release);
      ScrClosure *clo = scr_closure_new(NULL, 1);
      clo->caps[0] = scr_box_new(SCR_BOX_F64);
      scr_box_set_f64(clo->caps[0], (double)i);
      scr_net_dynh_sock_method_fns[i] =
          scr_dyn_new_func(clo, &scr_net_dynh_sock_method_call, 0, "(...args)",
                           scr_net_dynh_sock_methods[i]);
    }
    return scr_dyn_retain(scr_net_dynh_sock_method_fns[i]);
  }
  return NULL;
}

static ScrDyn *scr_net_dynh_sock_get(void *h, const char *key, size_t key_len) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  (void)key_len;
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_net_sock_destroyed(s));
  if (strcmp(key, "writable") == 0) return scr_dyn_new_bool(scr_net_sock_writable(s));
  if (strcmp(key, "remoteAddress") == 0) {
    ScrStr *a = scr_net_sock_remote_address(s);
    if (!a) return NULL; /* the undefined arm, the static lane's split */
    ScrDyn *d = scr_dyn_new_str(a);
    scr_str_release(a);
    return d;
  }
  if (strcmp(key, "encrypted") == 0) {
    /* Node types `encrypted: true` on TLSSocket only; plain sockets read
     * undefined — the static lane's false→undefined mapping. */
    return scr_net_sock_encrypted(s) ? scr_dyn_new_bool(true) : NULL;
  }
  if (strcmp(key, "bytesWritten") == 0) return scr_dyn_new_num(scr_net_sock_bytes_written(s));
  if (strcmp(key, "bytesRead") == 0) return scr_dyn_new_num(scr_net_sock_bytes_read(s));
  if (strcmp(key, "connecting") == 0) return scr_dyn_new_bool(scr_net_sock_connecting(s));
  if (strcmp(key, "pending") == 0) return scr_dyn_new_bool(scr_net_sock_pending(s));
  if (strcmp(key, "readyState") == 0) {
    ScrStr *state = scr_net_sock_ready_state(s);
    ScrDyn *d = scr_dyn_new_str(state);
    scr_str_release(state);
    return d;
  }
  {
    static const char *const fields[] = { "remotePort", "remoteFamily", "localAddress", "localPort",
                                          "localFamily", NULL };
    for (size_t i = 0; fields[i]; i++) {
      if (strcmp(key, fields[i]) != 0) continue;
      ScrDyn *d = scr_net_sock_addr_field(s, (double)i);
      if (d->kind == SCR_DYN_UNDEF) {
        scr_dyn_release(d);
        return NULL;
      }
      return d;
    }
  }
  if (strcmp(key, "readable") == 0) return scr_dyn_new_bool(scr_net_sock_readable(s));
  if (strcmp(key, "allowHalfOpen") == 0) return scr_dyn_new_bool(scr_net_sock_allow_half_open(s));
  if (strcmp(key, "timeout") == 0) {
    ScrDyn *t = scr_net_sock_timeout_get(s);
    if (t->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(t);
      return NULL; /* the undefined arm */
    }
    return t;
  }
  if (strcmp(key, "writableLength") == 0) return scr_dyn_new_num(scr_net_sock_writable_length(s));
  if (strcmp(key, "bufferSize") == 0) return scr_net_sock_buffer_size(s);
  if (strcmp(key, "autoSelectFamilyAttemptedAddresses") == 0)
    return scr_net_sock_attempted_addresses(s);
  if (strcmp(key, "server") == 0) {
    /* Node's Socket constructor sets `this.server = null`; an accepted
     * socket carries the listening server instead. */
    if (s->server != NULL) return scr_dyn_new_handle(s->server, SCR_DYNH_NET_SERVER);
    return scr_dyn_new_null();
  }
  if (strcmp(key, "writableNeedDrain") == 0)
    return scr_dyn_new_bool(scr_net_sock_writable_need_drain(s));
  if (strcmp(key, "writableHighWaterMark") == 0 || strcmp(key, "readableHighWaterMark") == 0) {
    /* The stream default the socket took at construction. */
    return scr_dyn_new_num(s->hwm);
  }
  if (scr_net_dynh_tls != NULL) {
    ScrDyn *out = NULL;
    if (scr_net_dynh_tls->get(s, key, &out)) return out;
  }
  {
    static const char *const known[] = { "bufferSize", "closed", "errored", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(key, known[i]) == 0) {
        scr_net_dynh_unsupported(key, NULL);
        return NULL;
      }
    }
  }
  return scr_net_dynh_sock_method_value(key);
}

static bool scr_net_dynh_sock_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_net_dynh_sock_ops = {
  "Socket",
  &scr_net_sock_retain_v,
  &scr_net_sock_release_v,
  &scr_net_dynh_sock_invoke,
  &scr_net_dynh_sock_get,
  &scr_net_dynh_sock_set,
  NULL,
};

/* ── checked-dynamic handle dispatch (SCR_DYNH_NET_SERVER ops) ─────────
 * The server half: `let server; server = createServer(...)` puts the
 * handle into a dyn binding, and every listener body's `this` answers
 * the emitting server (the ambient receiver) — both dispatch here.
 * Members ride the same entry points the static lowerings use. HTTP
 * server events ('request') route through the hook scr_http.c registers
 * at its dyn install — this unit cannot name http entry points without
 * breaking the link gate. */

static SCR_TL bool (*scr_net_dynh_http_on)(ScrNetServer *s, const char *event, const ScrDyn *cb,
                                    bool once);
void scr_net_set_dynh_http_on(bool (*fn)(ScrNetServer *, const char *, const ScrDyn *, bool)) {
  scr_net_dynh_http_on = fn;
}

static void scr_net_dynh_srv_unsupported(const char *member, const char *why) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'Server.prototype.%s' on a dynamic value is not supported yet%s%s",
                   member, why ? " — " : "", why ? why : "");
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
}

/* The 'connection' fire for a dyn listener: box the socket by reference
 * and call through the checked-dynamic machinery (the ScrNetConnFn ABI —
 * sock arrives +1 and the adapter owns it, like the static adapters). */
static void scr_net_dynh_fire_conn(ScrClosure *cb, ScrNetSocket *sock /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dsock = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *args[1] = { dsock };
  ScrDyn *r = scr_dyn_call(fn, args, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dsock);
  scr_dyn_release(fn);
  scr_net_sock_release(sock);
}

/* server.address() — Node's { address, family, port } object, null while
 * not listening (never bound, or already closed). */
static ScrDyn *scr_net_dynh_srv_address(ScrNetServer *s) {
  if (!s->listening || s->fd < 0) return scr_dyn_new_null();
  if (s->unix_path != NULL) return scr_dyn_new_str(s->unix_path);
  ScrDyn *o = scr_dyn_new_obj();
  {
    ScrStr *a = s->bound_host ? scr_str_retain(s->bound_host)
                              : scr_str_new(s->bound_v6 ? "::" : "0.0.0.0", s->bound_v6 ? 2 : 7);
    scr_dyn_obj_set(o, "address", 7, scr_dyn_new_str(a));
    scr_str_release(a);
  }
  {
    const char *fam = s->bound_v6 ? "IPv6" : "IPv4";
    ScrStr *f = scr_str_new(fam, 4);
    scr_dyn_obj_set(o, "family", 6, scr_dyn_new_str(f));
    scr_str_release(f);
  }
  scr_dyn_obj_set(o, "port", 4, scr_dyn_new_num((double)s->port));
  return o;
}

static ScrDyn *scr_net_dynh_srv_invoke(void *h, ScrDyn *self, const char *method,
                                       ScrDyn *const *args, size_t argc, const char *what) {
  ScrNetServer *s = (ScrNetServer *)h;
  bool reg = false, once = false;
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) reg = true;
  else if (strcmp(method, "once") == 0) { reg = true; once = true; }
  if (reg) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_net_dynh_name_is(name, "listening")) {
      scr_net_server_on_listening(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "close")) {
      scr_net_server_on_close(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "error")) {
      scr_net_server_on_error(s, scr_dyn_listener_closure_err(cb),
                              (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_net_dynh_name_is(name, "connection")) {
      scr_net_server_on_connection(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_net_dynh_fire_conn),
                                   (ScrNetConnFn)&scr_net_dynh_fire_conn, once);
    } else if (scr_net_dynh_name_is(name, "drop")) {
      /* a connection past maxConnections: the local/remote address object */
      scr_net_server_on_drop(s, cb, once);
    } else if (scr_net_dynh_name_is(name, "secureConnection") && s->defer_conn) {
      /* a TLS server's handshake-complete list, which fires at
       * establishment — exactly Node's secureConnection timing; on a plain
       * server the name falls through to the fence below */
      scr_net_server_on_secure_connection(
        s, scr_dyn_listener_closure_fn(cb, (void *)&scr_net_dynh_fire_conn),
        (ScrNetConnFn)&scr_net_dynh_fire_conn, once);
    } else if (name->kind == SCR_DYN_STR && scr_net_dynh_http_on &&
               scr_net_dynh_http_on(s, name->v.str->data, cb, once)) {
      /* the http layer accepted the event ('request') */
    } else {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "listening for '");
      if (name->kind == SCR_DYN_STR) {
        scr_jb_write(&b, name->v.str->data, name->v.str->len);
      }
      scr_jb_puts(&b, "' on a dynamic Server is not supported yet");
      { ScrStr *refused = scr_jb_finish(&b); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "listen") == 0) {
    const ScrDyn *a0 = argc > 0 ? args[0] : NULL;
    const ScrDyn *a1 = argc > 1 ? args[1] : NULL;
    const ScrDyn *a2 = argc > 2 ? args[2] : NULL;
    ScrClosure *cb = argc > 0 && args[argc - 1]->kind == SCR_DYN_FUNC
                         ? scr_dyn_listener_closure0(args[argc - 1])
                         : NULL;
    static const char fence_text[] =
        "'Server.prototype.listen' on a dynamic value with an adopted handle is not supported yet [SC2020]";
    ScrStr *fence = scr_str_new(fence_text, sizeof fence_text - 1);
    scr_net_listen_dyn(s, a0, a1, a2, (double)argc, cb,
                       scr_optional_event_target != NULL
                           ? scr_optional_event_target->add_abort_listener
                           : NULL,
                       fence);
    scr_str_release(fence);
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "close") == 0) {
    const ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
    if (cb->kind == SCR_DYN_FUNC) {
      scr_net_server_close(s, scr_dyn_listener_closure0(cb));
    } else if (cb->kind == SCR_DYN_UNDEF || argc == 0) {
      scr_net_server_close(s, NULL);
    } else {
      scr_dyn_check_listener(cb, "callback");
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "address") == 0) {
    return scr_net_dynh_srv_address(s);
  }
  if (strcmp(method, "emit") == 0 && argc > 0 && scr_net_dynh_name_is(args[0], "connection")) {
    const ScrDyn *sockd = argc > 1 ? args[1] : scr_dyn_undefined();
    if (sockd->kind == SCR_DYN_HANDLE && sockd->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_net_server_emit_connection(s, (ScrNetSocket *)sockd->v.handle.ptr);
      return scr_dyn_new_bool(true);
    }
    scr_dyn_arg_type_fail("socket", "an instance of Socket", sockd);
    return NULL;
  }
  if (strcmp(method, "ref") == 0 || strcmp(method, "unref") == 0) {
    scr_net_server_set_ref((ScrNetServer *)h, method[0] == 'r');
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getConnections") == 0) {
    const ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
    if (cb->kind != SCR_DYN_FUNC) {
      scr_dyn_check_listener(cb, "callback");
      return NULL;
    }
    scr_net_server_get_connections((ScrNetServer *)h, cb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *str = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(str);
    scr_str_release(str);
    return d;
  }
  {
    static const char *const known[] = { "setTimeout",
      "off", "removeListener", "removeAllListeners", "emit", "prependListener",
      "prependOnceListener", "listenerCount", "listeners", "closeAllConnections",
      "closeIdleConnections", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(method, known[i]) == 0) {
        scr_net_dynh_srv_unsupported(method, NULL);
        return NULL;
      }
    }
  }
  {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  return NULL;
}

static int scr_net_dynh_srv_timeout_field(const char *key) {
  if (strcmp(key, "timeout") == 0) return 0;
  if (strcmp(key, "keepAliveTimeout") == 0) return 1;
  if (strcmp(key, "headersTimeout") == 0) return 2;
  if (strcmp(key, "requestTimeout") == 0) return 3;
  if (strcmp(key, "keepAliveTimeoutBuffer") == 0) return 4;
  return -1;
}

static ScrDyn *scr_net_dynh_srv_get(void *h, const char *key, size_t key_len) {
  ScrNetServer *s = (ScrNetServer *)h;
  (void)key_len;
  if (strcmp(key, "listening") == 0) return scr_dyn_new_bool(s->listening);
  int timeout_field = scr_net_dynh_srv_timeout_field(key);
  if (timeout_field >= 0 && s->http_timeout_surface) {
    if (s->http_timeout_dyn[timeout_field] != NULL) {
      return scr_dyn_retain(s->http_timeout_dyn[timeout_field]);
    }
    return scr_dyn_new_num(scr_net_server_timeout_get(s, (double)timeout_field));
  }
  {
    if (strcmp(key, "maxConnections") == 0) return s->max_conns_set ? scr_dyn_new_num(s->max_conns) : NULL;
    if (strcmp(key, "dropMaxConnection") == 0)
      return s->drop_max_connection != NULL ? scr_dyn_retain(s->drop_max_connection) : NULL;
    if (s->http_timeout_surface && strcmp(key, "maxHeadersCount") == 0)
      return s->max_headers_count != NULL ? scr_dyn_retain(s->max_headers_count)
                                          : scr_dyn_new_null();
    if (s->http_timeout_surface && strcmp(key, "maxRequestsPerSocket") == 0)
      return s->max_requests_per_socket != NULL ? scr_dyn_retain(s->max_requests_per_socket)
                                                : scr_dyn_new_num(0);
    static const char *const known[] = { "connections", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(key, known[i]) == 0) {
        scr_net_dynh_srv_unsupported(key, NULL);
        return NULL;
      }
    }
  }
  return NULL;
}

static bool scr_net_dynh_srv_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrNetServer *s = (ScrNetServer *)h;
  (void)key_len;
  int timeout_field = scr_net_dynh_srv_timeout_field(key);
  if (timeout_field >= 0 && s->http_timeout_surface) {
    if (value->kind == SCR_DYN_NUM) {
      scr_net_server_timeout_set(s, (double)timeout_field, value->v.num);
    } else {
      scr_dyn_release(s->http_timeout_dyn[timeout_field]);
      s->http_timeout_dyn[timeout_field] = scr_dyn_retain((ScrDyn *)value);
    }
    return true;
  }
  if (strcmp(key, "maxConnections") == 0) {
    scr_net_server_max_connections_set(s, value);
    return true;
  }
  if (strcmp(key, "dropMaxConnection") == 0) {
    scr_net_server_drop_max_connection_set(s, value);
    return true;
  }
  if (s->http_timeout_surface && strcmp(key, "maxHeadersCount") == 0) {
    scr_net_server_max_headers_count_set(s, value);
    return true;
  }
  if (s->http_timeout_surface && strcmp(key, "maxRequestsPerSocket") == 0) {
    scr_net_server_max_requests_per_socket_set(s, value);
    return true;
  }
  return false;
}

static const ScrDynHandleOps scr_net_dynh_srv_ops = {
  .cls = "Server",
  .retain = &scr_net_server_retain_v,
  .release = &scr_net_server_release_v,
  .invoke = &scr_net_dynh_srv_invoke,
  .get = &scr_net_dynh_srv_get,
  .set = &scr_net_dynh_srv_set,
};

void scr_net_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_NET_SOCKET, &scr_net_dynh_sock_ops);
  scr_dyn_handle_install(SCR_DYNH_NET_SERVER, &scr_net_dynh_srv_ops);
}

/* Checked-dynamic chunks into a TYPED socket (an untyped JS payload
 * flowing into socket.write/end — the static lowering's dyn-data arm):
 * STR/BYTES dispatch onto the typed entries; undefined/null end()s plain
 * (Node accepts them); anything else throws Node's ERR_INVALID_ARG_TYPE
 * chunk TypeError. Both borrowed. */
bool scr_net_sock_write_dynv(ScrNetSocket *s, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) return scr_net_sock_write_str(s, d->v.str);
  if (d->kind == SCR_DYN_BYTES) return scr_net_sock_write_bytes(s, d->v.bytes);
  scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
  return false;
}

void scr_net_sock_end_dynv(ScrNetSocket *s, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_net_sock_end_str(s, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_net_sock_end_bytes(s, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_net_sock_end(s);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}
