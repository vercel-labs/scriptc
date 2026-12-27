/* White-box poller dispatch: a copied batch can name a key that owns
 * nothing any more. The dns queries free their keys from inside a drain
 * (scr_dnsq_finish), and the drain order is not a guard by itself — epoll
 * appends expired timers after the socket events, but kqueue copies the
 * kernel's order, where a timeout that exhausts a query can arrive before
 * that query's readiness. The dispatch must therefore read only keys the
 * socket registry holds, in either order.
 *
 * The batch below is handed to the dispatch directly. Its first event names
 * an unmapped page — the memory a freed key leaves behind — so reading a
 * socket field from it faults; the second names a registered socket that is
 * closed (fd -1), which the fd check drops. Reading live sockets is what the
 * dgram and dns corpus programs exercise. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

#if defined(_WIN32)
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#endif

#include "scr_platform.h"

/* The dispatch's drain: the test owns the whole batch. */
static ScrPollerEvent scr_dgram_test_batch[2];
static int scr_dgram_test_batch_len;
static int scr_dgram_test_drain(ScrPoller *p, ScrPollerEvent *out, int max);

#define scrp_drain scr_dgram_test_drain
#include "scr_dgram.c"

/* The dgram unit's block-list checks call into scr_net.c's matcher; this
 * white-box binary links neither the net unit nor its dependencies, and the
 * cases below install no block list, so the two entry points are stubs. */
/* The dgram unit's block-list checks call scr_net.c's matcher; this
 * white-box binary links neither the net unit nor its dependencies, and the
 * cases here install no block list. */
bool scr_net_is_block_list(const ScrDyn *value) {
  (void)value;
  return false;
}

bool scr_net_block_list_blocks(const ScrDyn *list, const char *ip, int family) {
  (void)list;
  (void)ip;
  (void)family;
  return false;
}

static int scr_dgram_test_drain(ScrPoller *p, ScrPollerEvent *out, int max) {
  (void)p;
  int n = scr_dgram_test_batch_len < max ? scr_dgram_test_batch_len : max;
  memcpy(out, scr_dgram_test_batch, (size_t)n * sizeof *out);
  scr_dgram_test_batch_len = 0;
  return n;
}

/* bind({ fd }): the adopted descriptor's socket is bound with the poller up
 * (its read watch is armed against it) and Node's once('listening') callback
 * runs; a non-datagram descriptor is refused instead. */
static int scr_dgram_test_listened;
static void scr_dgram_test_on_listening(ScrClosure *cb) {
  (void)cb;
  scr_dgram_test_listened = 1;
}
/* The resolver's hooks, stubbed: an in-flight query reports pending without
 * any deliverable work. */
static bool scr_dgram_test_dnsq_in_flight;
static bool scr_dgram_test_dnsq_pending(void) { return scr_dgram_test_dnsq_in_flight; }
static bool scr_dgram_test_dnsq_owns(void *udata) {
  (void)udata;
  return false;
}
static void scr_dgram_test_dnsq_event(void *udata, unsigned events) {
  (void)udata;
  (void)events;
}
static void scr_dgram_test_dnsq_cleanup(void) {}

/* One page that faults on any read: what a freed poll key leaves behind. */
static void *faulting_page(void) {
#if defined(_WIN32)
  void *page = VirtualAlloc(NULL, 4096, MEM_RESERVE | MEM_COMMIT, PAGE_NOACCESS);
  assert(page != NULL);
  return page;
#else
  long size = sysconf(_SC_PAGESIZE);
  assert(size > 0);
  void *page = mmap(NULL, (size_t)size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  assert(page != MAP_FAILED);
  return page;
#endif
}

int main(void) {
  /* A registered socket keeps the dispatch past its "nothing registered"
   * exit and is the second event's key. */
  ScrDgramSocket *live = calloc(1, sizeof *live);
  assert(live != NULL);
  live->fd = -1;
  scr_dgram_register(live);
  assert(scr_dgram_poller_init());

  scr_dgram_test_batch[0].udata = faulting_page();
  scr_dgram_test_batch[0].events = SCRP_READABLE;
  scr_dgram_test_batch[1].udata = live;
  scr_dgram_test_batch[1].events = SCRP_READABLE;
  scr_dgram_test_batch_len = 2;
  scr_dgram_dispatch();


  /* bind({ fd }): an adopted datagram descriptor leaves the socket bound,
   * with the poller up (the read watch arms against it) and the callback
   * run as Node's once('listening'). */
  {
    int udp = (int)socket(AF_INET, SOCK_DGRAM, 0);
    assert(udp >= 0);
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    assert(bind(udp, (struct sockaddr *)&addr, sizeof addr) == 0);

    ScrDgramSocket *adopted = scr_dgram_create(false, false, false, false, 0, 0);
    assert(adopted != NULL);
    /* A message listener makes the read watch wanted, as Node's binding one
     * does; its firing is not part of this white-box case. */
    scr_dgram_ls_add(&adopted->msg_ls,
                     scr_closure_new((void *)&scr_dgram_test_on_listening, 0),
                     (void *)&scr_dgram_test_on_listening, false);
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "fd", 2, scr_dyn_new_num((double)udp));
    scr_dgram_bind_opts(adopted,
                        opts, scr_closure_new((void *)&scr_dgram_test_on_listening, 0));
    scr_dyn_release(opts);
    assert(!scr_exc_pending());
    assert(adopted->bound);
    assert(adopted->fd == udp);
    assert(scr_dgram_poller != NULL);
    assert(adopted->read_armed);
    scr_dgram_sweep();
    assert(scr_dgram_test_listened == 1);
    scr_dgram_close(adopted, NULL);
    scr_dgram_sweep();
    scr_dgram_release(adopted);
  }

#ifndef _WIN32
  /* A descriptor that is not a datagram socket is refused with Node's
   * name for its kind. */
  {
    int file = open("/dev/null", O_RDONLY);
    assert(file >= 0);
    ScrDgramSocket *refused = scr_dgram_create(false, false, false, false, 0, 0);
    ScrDyn *opts = scr_dyn_new_obj();
    scr_dyn_obj_set(opts, "fd", 2, scr_dyn_new_num((double)file));
    scr_dgram_bind_opts(refused, opts, NULL);
    scr_dyn_release(opts);
    assert(scr_exc_pending());
    scr_exc_clear();
    assert(!refused->bound);
    close(file);
    scr_dgram_release(refused);
  }
#endif
  /* The wake predicate covers deliverable work only: a query still in
   * flight waits on the poller's own keys and must not arm the wake timer,
   * while a deferred emit must. */
  {
    static const ScrDnsqHooks hooks = {scr_dgram_test_dnsq_pending, scr_dgram_test_dnsq_owns,
                                       scr_dgram_test_dnsq_event, scr_dgram_test_dnsq_cleanup};
    scr_dgram_test_dnsq_in_flight = true;
    scr_dnsq_hooks = &hooks;
    assert(!scr_dgram_wake_due());
    ScrDgramSocket *quiet = scr_dgram_create(false, false, false, false, 0, 0);
    quiet->emit_connect = true;
    scr_dgram_register(quiet);
    assert(scr_dgram_wake_due());
    scr_dgram_unregister(quiet);
    scr_dgram_release(quiet);
    scr_dnsq_hooks = NULL;
    scr_dgram_test_dnsq_in_flight = false;
    printf("the wake predicate covers deliverable work only\n");
  }

#ifndef _WIN32
  /* The unix-dgram addon's connect() address is a strncpy of the name into
   * sun_path: at most sizeof(sun_path) - 1 bytes, stopping at the first NUL.
   * A longer name, or one carrying a NUL, therefore dials the shorter name
   * its first bytes spell. Each case below binds a live socket at that
   * shorter name and expects the datagram to arrive there. */
  {
    enum { SCR_DGRAM_TEST_MAX = sizeof(((struct sockaddr_un *)0)->sun_path) };
    char dir[] = "/tmp/scriptc-dgram-path-XXXXXX";
    assert(mkdtemp(dir) != NULL);
    char full[SCR_DGRAM_TEST_MAX + 4];
    int base = snprintf(full, sizeof full, "%s/", dir);
    assert(base > 0 && (size_t)base < SCR_DGRAM_TEST_MAX);
    size_t max_len = (size_t)SCR_DGRAM_TEST_MAX - 1; /* the addon's width */
    memset(full + base, 's', max_len - (size_t)base);
    full[max_len] = '\0';

    int listener = (int)socket(AF_UNIX, SOCK_DGRAM, 0);
    assert(listener >= 0);
    struct sockaddr_un bound;
    memset(&bound, 0, sizeof bound);
    bound.sun_family = AF_UNIX;
    memcpy(bound.sun_path, full, max_len);
    assert(bind(listener, (struct sockaddr *)&bound, sizeof bound) == 0);

    ScrBytes *payload = scr_bytes_from_data((const uint8_t *)"boundary", 8);
    char got[16];

    /* The full-width name itself. */
    ScrStr *max_name = scr_str_new(full, max_len);
    int fd = (int)scr_dgram_unix_socket();
    assert(fd >= 0);
    assert(scr_dgram_unix_connect((double)fd, max_name) == 0);
    assert(scr_dgram_unix_send((double)fd, payload) == 0);
    assert(recv(listener, got, sizeof got, 0) == 8);
    assert(memcmp(got, "boundary", 8) == 0);
    assert(scr_dgram_unix_close((double)fd) == 0);
    scr_str_release(max_name);

    /* One and two bytes past it keep only the first sun_path - 1 bytes, the
     * addon's truncation, so the same socket receives them. */
    for (size_t extra = 1; extra <= 2; extra++) {
      memcpy(full + max_len, "xy", extra);
      ScrStr *long_name = scr_str_new(full, max_len + extra);
      int long_fd = (int)scr_dgram_unix_socket();
      assert(long_fd >= 0);
      assert(scr_dgram_unix_connect((double)long_fd, long_name) == 0);
      assert(scr_dgram_unix_send((double)long_fd, payload) == 0);
      assert(recv(listener, got, sizeof got, 0) == 8);
      assert(memcmp(got, "boundary", 8) == 0);
      assert(scr_dgram_unix_close((double)long_fd) == 0);
      scr_str_release(long_name);
    }
    full[max_len] = '\0'; /* the loop wrote past the full-width name */

    /* A truncated name nothing listens at is the addon's ENOENT, not a
     * refusal of the longer name it was given. */
    char other[SCR_DGRAM_TEST_MAX + 2];
    int other_base = snprintf(other, sizeof other, "%s/", dir);
    assert(other_base > 0 && (size_t)other_base < max_len);
    memset(other + other_base, 't', max_len - (size_t)other_base);
    other[max_len] = 'x';
    ScrStr *other_name = scr_str_new(other, max_len + 1);
    int other_fd = (int)scr_dgram_unix_socket();
    assert(other_fd >= 0);
    assert(scr_dgram_unix_connect((double)other_fd, other_name) == -(double)ENOENT);
    assert(scr_dgram_unix_close((double)other_fd) == 0);
    scr_str_release(other_name);

    /* A live name, then a NUL and more bytes: the addon stops at the NUL, so
     * the datagram reaches the live socket. */
    char prefix[64];
    int prefix_len = snprintf(prefix, sizeof prefix, "%s/n", dir);
    assert(prefix_len > 0 && (size_t)prefix_len < max_len);
    int live = (int)socket(AF_UNIX, SOCK_DGRAM, 0);
    assert(live >= 0);
    struct sockaddr_un live_bound;
    memset(&live_bound, 0, sizeof live_bound);
    live_bound.sun_family = AF_UNIX;
    memcpy(live_bound.sun_path, prefix, (size_t)prefix_len);
    assert(bind(live, (struct sockaddr *)&live_bound, sizeof live_bound) == 0);
    char nul_name[SCR_DGRAM_TEST_MAX + 2];
    memcpy(nul_name, prefix, (size_t)prefix_len);
    nul_name[prefix_len] = '\0';
    memset(nul_name + prefix_len + 1, 'z', 4);
    ScrStr *nul_str = scr_str_new(nul_name, (size_t)prefix_len + 5);
    int nul_fd = (int)scr_dgram_unix_socket();
    assert(nul_fd >= 0);
    assert(scr_dgram_unix_connect((double)nul_fd, nul_str) == 0);
    assert(scr_dgram_unix_send((double)nul_fd, payload) == 0);
    assert(recv(live, got, sizeof got, 0) == 8);
    assert(memcmp(got, "boundary", 8) == 0);
    assert(scr_dgram_unix_close((double)nul_fd) == 0);
    scr_str_release(nul_str);

    close(live);
    close(listener);
    scr_bytes_release(payload);
    assert(unlink(full) == 0);
    assert(unlink(prefix) == 0);
    assert(rmdir(dir) == 0);
    printf("the unix datagram dial truncates and NUL-stops the name as the addon does\n");
  }
#endif

  scr_dgram_unregister(live); /* the registry reference was the last one */
  printf("a key no socket owns is not read as a socket\n");
  printf("bind({ fd }) adopts the descriptor with the poller up\n");
  return 0;
}
