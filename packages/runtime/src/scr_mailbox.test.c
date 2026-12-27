#undef NDEBUG
#include "scr_mailbox.h"
#include <assert.h>
#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>
#include <time.h>

enum { PRODUCERS = 4, EVENTS = 4096 };
typedef struct {
  ScrMailbox *mailbox;
  unsigned source;
} Producer;
static atomic_uint waiting;
static atomic_bool closed;

static ScrMailEvent *make_event(unsigned source, int code) {
  ScrMailEvent *event = calloc(1, sizeof(*event));
  assert(event);
  event->source = source;
  event->code = code;
  return event;
}

static void *produce(void *data) {
  Producer *producer = data;
  for (int i = 0; i < EVENTS; i++)
    assert(scr_mailbox_post(producer->mailbox, make_event(producer->source, i)));
  scr_mailbox_release(producer->mailbox);
  return NULL;
}

static void *post_after_close(void *data) {
  ScrMailbox *mailbox = data;
  atomic_fetch_add_explicit(&waiting, 1, memory_order_release);
  while (!atomic_load_explicit(&closed, memory_order_acquire)) sched_yield();
  scr_mailbox_wait(mailbox, INFINITY);
  assert(!scr_mailbox_post(mailbox, make_event(0, 1)));
  scr_mailbox_release(mailbox);
  return NULL;
}

static void *post_later(void *data) {
  struct timespec delay = {0, 20 * 1000 * 1000};
  nanosleep(&delay, NULL);
  assert(scr_mailbox_post((ScrMailbox *)data, make_event(0, 42)));
  scr_mailbox_release((ScrMailbox *)data);
  return NULL;
}

int main(void) {
  scr_init();
  ScrMailbox *mailbox = scr_mailbox_new();
  assert(mailbox && !scr_exc_pending());
  assert(!scr_mailbox_pending(mailbox));
  pthread_t threads[PRODUCERS];
  Producer producers[PRODUCERS];
  for (unsigned i = 0; i < PRODUCERS; i++) {
    producers[i] = (Producer){scr_mailbox_retain(mailbox), i};
    assert(pthread_create(&threads[i], NULL, produce, &producers[i]) == 0);
  }
  for (unsigned i = 0; i < PRODUCERS; i++) assert(pthread_join(threads[i], NULL) == 0);

  /* Filling before draining exercises coalesced wakeups and a full pipe.
   * Per-producer order must survive arbitrary cross-producer interleaving. */
  int next[PRODUCERS] = {0};
  struct pollfd ready = {scr_mailbox_pollfd(mailbox), POLLIN, 0};
  for (unsigned i = 0; i < PRODUCERS * EVENTS; i++) {
    assert(scr_mailbox_pending(mailbox));
    assert(poll(&ready, 1, 0) == 1 && (ready.revents & POLLIN));
    ScrMailEvent *event = scr_mailbox_take(mailbox);
    assert(event && event->source < PRODUCERS && event->next == NULL);
    assert(event->code == next[event->source]++);
    scr_mail_event_free(event);
  }
  assert(!scr_mailbox_pending(mailbox));
  assert(!scr_mailbox_take(mailbox));
  assert(poll(&ready, 1, 0) == 0);

  /* Closing before a waiter starts sleeping must also wake it. Drop the
   * creator's reference while producers retain the mailbox independently. */
  for (unsigned i = 0; i < PRODUCERS; i++)
    assert(pthread_create(&threads[i], NULL, post_after_close, scr_mailbox_retain(mailbox)) == 0);
  while (atomic_load_explicit(&waiting, memory_order_acquire) != PRODUCERS) sched_yield();
  scr_mailbox_close(mailbox);
  scr_mailbox_release(mailbox);
  atomic_store_explicit(&closed, true, memory_order_release);
  for (unsigned i = 0; i < PRODUCERS; i++) assert(pthread_join(threads[i], NULL) == 0);
  /* A worker's inbox has no pipe until its loop polls descriptors. Once the loop asks for the
   * descriptor, a post must wake it instead of waiting for a poll timeout. */
  ScrMailbox *polled = scr_mailbox_new_thread();
  assert(polled && !scr_exc_pending());
  int polled_fd = scr_mailbox_pollfd(polled);
  assert(polled_fd >= 0);
  pthread_t poster;
  assert(pthread_create(&poster, NULL, post_later, scr_mailbox_retain(polled)) == 0);
  struct pollfd wake = {polled_fd, POLLIN, 0};
  assert(poll(&wake, 1, 2000) == 1 && (wake.revents & POLLIN));
  ScrMailEvent *late = scr_mailbox_take(polled);
  assert(late && late->code == 42);
  scr_mail_event_free(late);
  assert(pthread_join(poster, NULL) == 0);
  assert(poll(&wake, 1, 0) == 0);
  scr_mailbox_release(polled);

  /* A waiter whose poll set holds a socket and its mailbox wakes for a message, as a worker's
   * loop does when it has pending socket I/O. */
  ScrMailbox *with_socket = scr_mailbox_new_thread();
  int socket_pair[2];
  assert(socketpair(AF_UNIX, SOCK_STREAM, 0, socket_pair) == 0);
  int socket_mailbox_fd = scr_mailbox_pollfd(with_socket);
  assert(socket_mailbox_fd >= 0);
  pthread_t socket_poster;
  assert(pthread_create(&socket_poster, NULL, post_later, scr_mailbox_retain(with_socket)) == 0);
  struct pollfd both[2] = {{socket_pair[0], POLLIN, 0}, {socket_mailbox_fd, POLLIN, 0}};
  assert(poll(both, 2, 2000) == 1);
  assert((both[0].revents & POLLIN) == 0);
  assert(both[1].revents & POLLIN);
  ScrMailEvent *woken = scr_mailbox_take(with_socket);
  assert(woken && woken->code == 42);
  scr_mail_event_free(woken);
  assert(pthread_join(socket_poster, NULL) == 0);
  scr_mailbox_release(with_socket);
  assert(close(socket_pair[0]) == 0 && close(socket_pair[1]) == 0);

  /* A message queued before the loop first asks for the descriptor is not lost. */
  ScrMailbox *early = scr_mailbox_new_thread();
  assert(scr_mailbox_post(early, make_event(0, 7)));
  int early_fd = scr_mailbox_pollfd(early);
  assert(early_fd >= 0);
  struct pollfd ready2 = {early_fd, POLLIN, 0};
  assert(poll(&ready2, 1, 0) == 1 && (ready2.revents & POLLIN));
  ScrMailEvent *queued = scr_mailbox_take(early);
  assert(queued && queued->code == 7);
  scr_mail_event_free(queued);
  assert(poll(&ready2, 1, 0) == 0);
  scr_mailbox_release(early);

  scr_context_cleanup();
  puts("mailboxes preserve concurrent FIFO delivery, wakeups and close ownership");
}
