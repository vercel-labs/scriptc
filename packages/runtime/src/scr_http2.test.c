/* White-box memory contract for an HTTP/2 session's captured
 * AsyncLocalStorage snapshot. A request-scoped store holds a Set with the
 * connection's socket in it (the socket a request added to its own store, the
 * shape tests/corpus/set-socket-als-store-cycle.ts pins for net sockets).
 * The graph is then
 *
 *   snapshot -> Set -> (socket handle) socket -> native reader ctx -> session
 *   -> snapshot
 *
 * which no collector root reaches once the store ends, so every link has to
 * release its own references at the right moment: the session's snapshot goes
 * with its final 'close' callback (after the listeners have run in it), the
 * socket's with the socket, and the store's when the request ends. A session
 * that kept its snapshot would pin the socket through the store's Set and the
 * whole cycle would outlive the closed session. The runtime tests build with
 * ASan + UBSan + the reference-count audit, and the case also asserts the
 * snapshot counters come back to their baseline, so a missed release fails
 * here even where a leak sanitizer only reports at exit.
 *
 * This TU includes scr_net.c and scr_http2.c themselves so it can settle a
 * socket and deliver the session's deferred 'close' on one stack: no loop, no
 * descriptors, no timing. */
#undef NDEBUG
#include "scr_net.c"
#include "scr_http2.c"

#include <assert.h>
#include <stdio.h>

static double scr_test_store_id;
static long scr_test_close_runs;

/* The session's 'close' listener: the store must still be visible to it (the
 * snapshot is released only after the final close callback). */
static void scr_test_on_session_close(ScrClosure *cb) {
  (void)cb;
  assert(scr_als_peek(scr_test_store_id) != NULL);
  scr_test_close_runs++;
}

/* A store value holding `sock`: a Set with the socket's dynamic handle as its
 * only entry (new Set([socket])). */
static ScrDyn *scr_test_store_value(ScrNetSocket *sock) {
  ScrDyn *handle = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *seed = scr_dyn_new_arr();
  scr_dyn_arr_push(seed, handle); /* the array takes the handle's reference */
  ScrStr *set_name = scr_str_new("Set", 3);
  ScrDyn *set = scr_dyn_collection_construct(set_name, seed);
  scr_str_release(set_name);
  scr_dyn_release(seed);
  return set;
}

int main(void) {
  /* the handle ops of the socket tag and the native collection ctors an
   * emitted main() installs for a program that builds a Set */
  scr_net_dyn_install();
  scr_dyn_ctor_collections_install();
  scr_http2_install();

  const long contexts_before = scr_als_live_contexts();
#ifdef SCR_RC_AUDIT
  const long sockets_before = scr_net_live_count();
  const long sessions_before = scr_http2_live_count();
#endif

  /* The socket the request owns; it outlives the store until the store's
   * Set lets it go. */
  ScrNetSocket *sock = scr_net_sock_construct(NULL, NULL, NULL);
  assert(sock != NULL);

  ScrDyn *value = scr_test_store_value(sock);
  assert(value != NULL && !scr_exc_pending());

  /* The request's store: the Set holding the socket lives in it. */
  scr_test_store_id = scr_als_new();
  ScrAlsCtx *outer = scr_als_enter(scr_test_store_id, value);
  scr_dyn_release(value);

  /* The session is created in the store (http2.connect() inside the request)
   * and adopts the socket as its native reader: the socket owns the session's
   * reference and the session captures the store's snapshot. */
  ScrH2Session *sess = scr_http2_perform_server_handshake(sock);
  assert(sess != NULL && !scr_exc_pending());
  assert(sess->als != NULL);
  assert(sess->sock == sock);

  ScrClosure *close_cb = scr_closure_new((void *)&scr_test_on_session_close, 0);
  scr_net_ls_add(&sess->close_ls, close_cb, NULL, false);

  /* The program drops the refs it holds; the socket's reader context and the
   * store's Set keep the rest alive. */
  scr_http2_session_release(sess);
  scr_net_sock_release(sock);

  /* The peer vanishes: the socket settles, whose native 'closed' callback
   * tears the session down and queues its 'close'; the next sweep delivers
   * it. */
  assert(scr_net_sock_settle(sock));
  assert(scr_net_sock_destroyed(sock));
  scr_net_sweep();
  assert(sess->close_emitted);
  assert(scr_test_close_runs == 1);
  /* The close callback has run; the session's snapshot is now released. */
  assert(sess->als == NULL);

  /* The request ends and the store's snapshot goes with it: the Set, the
   * socket handle, the socket and the session must all unwind here. */
  scr_als_restore(outer);

  assert(scr_als_live_contexts() == contexts_before);
#ifdef SCR_RC_AUDIT
  assert(scr_net_live_count() == sockets_before);
  assert(scr_http2_live_count() == sessions_before);
#endif

  puts("a closed session releases its snapshot after its final close callback");
  puts("1/1 cases passed");
  fflush(stdout);
  return 0;
}
