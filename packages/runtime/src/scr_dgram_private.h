/* scriptc runtime — the dgram socket's layout, shared by scr_dgram.c and
 * the checked-dynamic unit scr_dgram_dyn.c (runtime-internal; not part of
 * scr_runtime.h). */
#ifndef SCR_DGRAM_PRIVATE_H
#define SCR_DGRAM_PRIVATE_H

#include "scr_runtime.h"

/* ── listener lists (the scr_net.c snapshot discipline, restated so this
 * unit links without scr_net.c) ─────────────────────────────────────── */

typedef struct {
  ScrClosure *cb;
  void *fn;
  bool once;
} ScrDgramL;

typedef struct {
  ScrDgramL *ls;
  size_t n, cap;
} ScrDgramLs;

/* ── the handle ──────────────────────────────────────────────────────── */

struct ScrDgramSocket {
  size_t rc;
  int fd; /* -1 until bound/connected, -1 again once closed */
  bool v6; /* udp6: every sockaddr this socket makes is sockaddr_in6 */
  bool reuse_addr;
  bool reuse_port;
  bool bind_exclusive;
  bool implicit_listen;
  bool ipv6_only;
  /* Constructor recv/send buffer sizes (createSocket options), applied
   * when the descriptor starts receiving, as Node's startReceiving does;
   * 0 means the option was absent. */
  double init_recv_size;
  double init_send_size;
  bool bound;
  bool binding;
  bool connected;
  bool connecting;

  /* connectSync made the association: Node's connect state is CONNECTED
   * before the 'connect' emission, so disconnect() already works. */
  bool connected_sync;
  bool closing;       /* close() called; 'close' fires at the next sweep */
  bool close_emitted; /* settled: off the registry, listeners dropped */
  bool unrefed;       /* waives loop liveness, Node's unref */
  bool read_armed;
  bool emit_listening;
  bool emit_connect;
  ScrStr *pending_err; /* deferred bind/connect/send failure */
  /* the program's own error object for that failure, when the resolver
   * handed one back (+1): it is delivered as-is, Node's identity */
  ScrError *pending_err_obj;
  /* pending_err's code when its message does not name one (static
   * storage; NULL = the code the message maps to) */
  const char *pending_code;
  /* The options' net.BlockList filters (retained handles; NULL when the
   * option was absent): sendBlockList gates outgoing destinations,
   * receiveBlockList drops incoming sources. */
  ScrDyn *send_block_list, *recv_block_list;
  /* options.signal: the events.addAbortListener disposable (+1), released
   * at 'close' — the listener closes the socket when the signal aborts. */
  ScrDyn *abort_dispose;
  /* createSocket({ lookup }): Node's custom resolver, called as
   * lookup(address, family, callback(err, ip)) from bind, connect and the
   * unconnected sends; the operation continues from the answer (+1,
   * NULL = the literal resolver). */
  ScrDyn *lookup;
  bool lookup_ready; /* the continuation's re-entry guard */
  ScrDgramLs msg_ls, err_ls, listening_ls, close_ls, conn_ls;
  struct ScrDgramWait *wait_head, *wait_tail;
  ScrClosure *wait_listener;
  ScrClosure *bind_listener;
  bool in_registry;
  struct ScrDgramSocket *next;
};

/* Re-evaluates the socket's read arming after its 'message' listeners
 * changed (scr_dgram.c). */
void scr_dgram_rearm(ScrDgramSocket *s);
void scr_dgram_throw(const char *msg);

#endif /* SCR_DGRAM_PRIVATE_H */
