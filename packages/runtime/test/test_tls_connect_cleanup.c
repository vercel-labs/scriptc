/* Unit tests for the TLS option walks' ownership contract (scr_tls.c),
 * built with ASan + -DSCR_RC_AUDIT by tls-connect-cleanup.test.ts.
 *
 * Every failing tls.connect / tls.createServer / tls.createSecureContext
 * call retains option resources first — the client certificate, key,
 * session, ALPN protocol list, CRL, callback and identity verifier — and
 * then throws. Each check creates its options inside the iteration, drops
 * them and then requires the live counts of byte buffers, dyn values, net
 * sockets, secure contexts and closures to be back at the baseline taken
 * before the options existed, so a missed release on any exit shows up as a
 * surviving object even where ASan's leak check would only report it at
 * exit. The ALPN list itself is a plain string allocation the counters do
 * not count; ASan's leak check covers it. The error checks pin the refusal
 * each call answers. */
#include "../src/scr_tls.c"

#include <stdio.h>
#include <string.h>

/* A compiled program provides the handle own-property hook table at link
 * time (scr_dyn.h); this unit links the runtime without a program, and the
 * paths under test never reach it. */
const ScrDynHandlePropsHooks *scr_dyn_handle_props_hooks = NULL;

/* The closure live count exists in the SCR_RC_AUDIT build this unit is
 * compiled with (scr_closure.c); scr_console.c declares it the same way. */
long scr_closure_live_count(void);

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrDyn *str(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *buf(size_t len) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  b->is_buffer = true;
  memset(b->data, 0x5a, len);
  ScrDyn *d = scr_dyn_new_buffer(b);
  scr_bytes_release(b);
  return d;
}

/* A fixture file's bytes as a dyn string: the walks parse the certificate and
 * key before they dial or adopt, so the cases below need material that parses.
 * Answers NULL when the file does not open. */
static ScrDyn *fixture(const char *path, size_t cap, char *into) {
  FILE *f = fopen(path, "rb");
  if (f == NULL) return NULL;
  size_t n = fread(into, 1, cap - 1, f);
  fclose(f);
  into[n] = 0;
  ScrStr *s = scr_str_new(into, n);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *noop_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *fn(void) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), noop_thunk, 1, "native:test", "verifier");
}

static ScrDyn *arr_of_strings(const char *a, const char *b) {
  ScrDyn *arr = scr_dyn_new_arr();
  scr_dyn_arr_push(arr, str(a));
  scr_dyn_arr_push(arr, str(b));
  return arr;
}

static bool contains(const char *hay, size_t hay_len, const char *needle) {
  size_t n = strlen(needle);
  if (n == 0) return true;
  for (size_t i = 0; i + n <= hay_len; i++)
    if (memcmp(hay + i, needle, n) == 0) return true;
  return false;
}

/* The pending exception's code (and, when `want_substr` is given, whether
 * its message contains it), cleared. */
static bool take_error(const char *want_code, const char *want_substr) {
  if (!scr_exc_pending()) {
    fprintf(stderr, "  no exception pending, want %s\n", want_code);
    return false;
  }
  ScrCaught *caught = scr_exc_take();
  ScrError *error = caught->payload;
  bool ok = true;
  char code[64] = "(none)";
  if (error->code) snprintf(code, sizeof code, "%.*s", (int)error->code->len, error->code->data);
  if (strcmp(code, want_code) != 0) {
    fprintf(stderr, "  got code %s want %s\n", code, want_code);
    ok = false;
  }
  if (ok && want_substr != NULL &&
      !contains(error->message->data, error->message->len, want_substr)) {
    fprintf(stderr, "  message \"%.*s\" lacks %s\n", (int)error->message->len, error->message->data,
            want_substr);
    ok = false;
  }
  scr_caught_release(caught);
  return ok;
}

typedef struct {
  long bytes, dyn, net, secure_ctx, closures;
} Live;

static Live live(void) {
  Live l;
  l.bytes = scr_bytes_live_count();
  l.dyn = scr_dyn_live_count();
  l.net = scr_net_live_count();
  l.secure_ctx = scr_secure_ctx_live_count();
  l.closures = scr_closure_live_count();
  return l;
}

static bool same_live(Live a, Live b) {
  if (a.bytes == b.bytes && a.dyn == b.dyn && a.net == b.net && a.secure_ctx == b.secure_ctx &&
      a.closures == b.closures)
    return true;
  fprintf(stderr,
          "  live bytes %ld->%ld dyn %ld->%ld net %ld->%ld ctx %ld->%ld closures %ld->%ld\n",
          b.bytes, a.bytes, b.dyn, a.dyn, b.net, a.net, b.secure_ctx, a.secure_ctx, b.closures,
          a.closures);
  return false;
}

/* options = { cert, session, ALPNProtocols } with no key: the walk retains
 * the certificate and the session and converts the ALPN list, then refuses
 * the empty protocol, so every one of them must be released on that exit,
 * and the moved callback with them. A certificate with no key is a client
 * identity the handshake simply sends nothing from (Node's own reading), so
 * it reaches the ALPN refusal instead of a certificate-pair one. The
 * counters count the option objects that are allocated here, not the ALPN
 * char list; ASan's leak check covers that one. */
static void empty_alpn_is_released(void) {
  Live base = live();
  for (int i = 0; i < 32; i++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "cert", 4, str("-----BEGIN CERTIFICATE----- client"));
    scr_dyn_obj_set(opts, "session", 7, buf(8));
    scr_dyn_obj_set(opts, "ALPNProtocols", 13, arr_of_strings("h2", ""));
    ScrNetSocket *s = scr_tls_connect_dyn(443, NULL, opts, scr_closure_new(NULL, 0));
    scr_dyn_release(opts);
    check(s == NULL, "an empty ALPN protocol answers no socket");
    check(take_error("ERR_INVALID_ARG_VALUE", "protocols[1]"),
          "an empty ALPN protocol throws its value refusal");
    check(same_live(live(), base), "the ALPN refusal releases every option it retained");
  }
}

/* options = { cert, key, session } with a port the dial refuses: the walk
 * retains the certificate, key and session and builds the client context from
 * them (Node builds it before it validates the port), then the dial's port
 * validation throws before any socket exists and takes the moved callback with
 * it. The exit must release the walk's own retains and the context, and must
 * not touch the callback a second time. */
static void invalid_port_is_released(const char *cert_path, const char *key_path) {
  static char cert[8192], key[8192];
  ScrDyn *cert_dyn = fixture(cert_path, sizeof cert, cert);
  ScrDyn *key_dyn = fixture(key_path, sizeof key, key);
  check(cert_dyn != NULL && key_dyn != NULL, "the certificate fixtures open");
  if (cert_dyn == NULL || key_dyn == NULL) return;
  Live base = live();
  for (int i = 0; i < 32; i++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "cert", 4, scr_dyn_retain(cert_dyn));
    scr_dyn_obj_set(opts, "key", 3, scr_dyn_retain(key_dyn));
    scr_dyn_obj_set(opts, "session", 7, buf(8));
    ScrNetSocket *s = scr_tls_connect_dyn(70000, NULL, opts, scr_closure_new(NULL, 0));
    scr_dyn_release(opts);
    check(s == NULL, "an out-of-range port answers no socket");
    check(take_error("ERR_SOCKET_BAD_PORT", "Port"), "an out-of-range port throws its range refusal");
    check(same_live(live(), base), "the refused dial releases the option walk and the callback");
  }
  scr_dyn_release(key_dyn);
  scr_dyn_release(cert_dyn);
}

/* options = { socket: <unconnected net.Socket>, cert, key, crl, session,
 * ALPNProtocols, checkServerIdentity }: the wrap of a socket that cannot be
 * adopted fails after the context was built from the pair and the walk
 * retained the CRL and the identity verifier (and the certificate, key,
 * session and ALPN list), and all of them must be released, together with the
 * moved callback. */
static void socket_wrap_failure_is_released(const char *crl_path, const char *cert_path,
                                            const char *key_path) {
  static char crl[8192], cert[8192], key[8192];
  FILE *f = fopen(crl_path, "rb");
  check(f != NULL, "the CRL fixture opens");
  if (f == NULL) return;
  size_t n = fread(crl, 1, sizeof crl - 1, f);
  fclose(f);
  crl[n] = 0;
  ScrDyn *cert_dyn = fixture(cert_path, sizeof cert, cert);
  ScrDyn *key_dyn = fixture(key_path, sizeof key, key);
  check(cert_dyn != NULL && key_dyn != NULL, "the certificate fixtures open");
  if (cert_dyn == NULL || key_dyn == NULL) return;

  ScrStr *plain_fence = scr_str_new("new net.Socket", 14);
  Live base = live();
  for (int i = 0; i < 32; i++) {
    ScrDyn *opts = scr_dyn_new_obj();
    ScrNetSocket *raw = scr_net_sock_construct(NULL, NULL, plain_fence);
    check(raw != NULL, "an unconnected net.Socket is constructed");
    scr_dyn_obj_set(opts, "socket", 6, scr_dyn_new_handle(raw, SCR_DYNH_NET_SOCKET));
    scr_net_sock_release(raw);
    scr_dyn_obj_set(opts, "cert", 4, scr_dyn_retain(cert_dyn));
    scr_dyn_obj_set(opts, "key", 3, scr_dyn_retain(key_dyn));
    scr_dyn_obj_set(opts, "crl", 3, str(crl));
    scr_dyn_obj_set(opts, "session", 7, buf(8));
    scr_dyn_obj_set(opts, "ALPNProtocols", 13, arr_of_strings("h2", "http/1.1"));
    scr_dyn_obj_set(opts, "checkServerIdentity", 19, fn());
    ScrNetSocket *s = scr_tls_connect_dyn(443, NULL, opts, scr_closure_new(NULL, 0));
    scr_dyn_release(opts);
    check(s == NULL, "wrapping an unconnected socket answers no socket");
    check(take_error("SC2020", "not connected"), "wrapping an unconnected socket throws its refusal");
    check(same_live(live(), base), "the socket wrap exit releases every retained option and callback");
  }
  scr_str_release(plain_fence);
  scr_dyn_release(key_dyn);
  scr_dyn_release(cert_dyn);
}

/* tls.createSecureContext({ cert, key, ca, ciphers }): the typed walk
 * refuses the cipher selector after the pem walk retained the pair. */
static void secure_context_failure_is_released(void) {
  Live base = live();
  for (int i = 0; i < 32; i++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "cert", 4, str("-----BEGIN CERTIFICATE----- client"));
    scr_dyn_obj_set(opts, "key", 3, str("-----BEGIN PRIVATE KEY----- client"));
    scr_dyn_obj_set(opts, "ca", 2, str("-----BEGIN CERTIFICATE----- ca"));
    scr_dyn_obj_set(opts, "ciphers", 7, str("BOGUS-CIPHER"));
    ScrSecureCtx *c = scr_tls_create_secure_context_dyn(opts);
    scr_dyn_release(opts);
    check(c == NULL, "createSecureContext with an unsupported cipher selector answers no context");
    check(take_error("SC2020", "ciphers"), "createSecureContext throws the ciphers refusal");
    check(same_live(live(), base), "createSecureContext releases the refused options");
  }
}

/* tls.createServer({ cert, key, ALPNProtocols: ["h2", ""] }): ALPN is
 * converted after the pem walk retained the pair, and refuses the empty
 * protocol. */
static void create_server_failure_is_released(void) {
  Live base = live();
  for (int i = 0; i < 32; i++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "cert", 4, str("-----BEGIN CERTIFICATE----- server"));
    scr_dyn_obj_set(opts, "key", 3, str("-----BEGIN PRIVATE KEY----- server"));
    ScrDyn *protocols = scr_dyn_new_arr();
    scr_dyn_arr_push(protocols, str("h2"));
    scr_dyn_arr_push(protocols, str(""));
    scr_dyn_obj_set(opts, "ALPNProtocols", 13, protocols);
    ScrNetServer *s = scr_tls_create_server_dyn(opts, NULL, NULL);
    scr_dyn_release(opts);
    check(s == NULL, "createServer with an empty ALPN protocol answers no server");
    check(take_error("ERR_INVALID_ARG_VALUE", "protocols[1]"),
          "createServer throws the empty-protocol refusal");
    check(same_live(live(), base), "createServer releases the refused certificate pair and ALPN");
  }
}

static void encrypted_key_errors_are_caught(const char *encrypted_key_path, const char *cert_path) {
  static char encrypted_key[8192], cert[8192];
  ScrDyn *key_dyn = fixture(encrypted_key_path, sizeof encrypted_key, encrypted_key);
  ScrDyn *cert_dyn = fixture(cert_path, sizeof cert, cert);
  check(key_dyn != NULL && cert_dyn != NULL, "the encrypted key and certificate fixtures open");
  if (key_dyn == NULL || cert_dyn == NULL) return;
  static const struct {
    const char *passphrase, *code, *message;
  } cases[] = {
    {"wrong", "ERR_OSSL_BAD_DECRYPT", "bad decrypt"},
    {"wrong-112", "ERR_OSSL_UNSUPPORTED", "unsupported"},
    {NULL, "ERR_OSSL_BAD_DECRYPT", "bad decrypt"},
  };
  Live base = live();
  for (size_t i = 0; i < sizeof cases / sizeof *cases; i++) {
    for (int k = 0; k < 4; k++) {
      ScrDyn *opts = scr_dyn_new_obj();
      scr_dyn_obj_set(opts, "key", 3, scr_dyn_retain(key_dyn));
      if (cases[i].passphrase != NULL)
        scr_dyn_obj_set(opts, "passphrase", 10, str(cases[i].passphrase));
      ScrSecureCtx *c = scr_tls_create_secure_context_dyn(opts);
      scr_dyn_release(opts);
      check(c == NULL, "an undecryptable key answers no context");
      check(take_error(cases[i].code, cases[i].message), "the key's decode error is thrown");
      check(same_live(live(), base), "the decode error releases the key it retained");
    }
  }
  for (int k = 0; k < 4; k++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "cert", 4, scr_dyn_retain(cert_dyn));
    scr_dyn_obj_set(opts, "key", 3, scr_dyn_retain(key_dyn));
    scr_dyn_obj_set(opts, "passphrase", 10, str("wrong-112"));
    ScrNetServer *s = scr_tls_create_server_dyn(opts, NULL, NULL);
    scr_dyn_release(opts);
    check(s == NULL, "a server whose key does not decrypt answers no server");
    check(take_error("ERR_OSSL_UNSUPPORTED", "unsupported"), "the server throws the key's decode error");
    check(same_live(live(), base), "the server's decode error releases the key it retained");
  }
  for (int k = 0; k < 4; k++) {
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "key", 3, scr_dyn_retain(key_dyn));
    scr_dyn_obj_set(opts, "passphrase", 10, str("wrong-112"));
    ScrNetSocket *s = scr_tls_connect_dyn(70000, NULL, opts, scr_closure_new(NULL, 0));
    scr_dyn_release(opts);
    check(s == NULL, "a client whose key does not decrypt answers no socket");
    check(take_error("ERR_OSSL_UNSUPPORTED", "unsupported"), "the client throws the key's decode error");
    check(same_live(live(), base), "the client's decode error releases the key and the callback");
  }
  scr_dyn_release(cert_dyn);
  scr_dyn_release(key_dyn);
}

int main(int argc, char **argv) {
  if (argc < 5) {
    fprintf(stderr, "usage: %s <crl.pem> <cert.pem> <key.pem> <encrypted-key.pem>\n", argv[0]);
    return 2;
  }
  /* main() in a program installs the units' dyn dispatch tables; the test
   * links the runtime itself, so it does the net unit's. */
  scr_net_install();
  scr_net_dyn_install();
  /* Warm up the lazy runtime tables once per path so the baseline compares
   * only the option allocations under test. */
  {
    ScrDyn *warm = scr_dyn_new_obj();
    scr_dyn_obj_set(warm, "cert", 4, str("x"));
    ScrDyn *protocols = scr_dyn_new_arr();
    scr_dyn_arr_push(protocols, str("h2"));
    scr_dyn_arr_push(protocols, str(""));
    scr_dyn_obj_set(warm, "ALPNProtocols", 13, protocols);
    ScrNetSocket *s = scr_tls_connect_dyn(443, NULL, warm, NULL);
    scr_dyn_release(warm);
    if (s != NULL) check(false, "warm-up call answers no socket");
    if (!take_error("ERR_INVALID_ARG_VALUE", "protocols[1]"))
      check(false, "warm-up call throws the ALPN refusal");
  }
  {
    ScrDyn *warm = scr_dyn_new_obj();
    ScrNetSocket *s = scr_tls_connect_dyn(70000, NULL, warm, NULL);
    scr_dyn_release(warm);
    if (s != NULL) check(false, "warm-up dial answers no socket");
    if (!take_error("ERR_SOCKET_BAD_PORT", "Port")) check(false, "warm-up dial throws its range refusal");
  }
  empty_alpn_is_released();
  invalid_port_is_released(argv[2], argv[3]);
  socket_wrap_failure_is_released(argv[1], argv[2], argv[3]);
  secure_context_failure_is_released();
  create_server_failure_is_released();
  encrypted_key_errors_are_caught(argv[4], argv[2]);
  printf("%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
