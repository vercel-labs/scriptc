#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE 1 /* sched_getaffinity */
#endif
#include "scr_mailbox.h"

#include <errno.h>
#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#ifdef _WIN32
#include <windows.h>
#else
#include <fcntl.h>
#include <pthread.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sched.h>
#endif
#endif

/* Event kinds below this have their queued events counted (scr_mailbox_count_kind). */
#define SCR_MAILBOX_COUNTED_KINDS 16u

struct ScrMailbox {
  atomic_size_t references;
  ScrMailEvent *head;
  ScrMailEvent **tail;
  bool closed;
  size_t queued[SCR_MAILBOX_COUNTED_KINDS]; /* under the lock */
  /* head != NULL || closed, written under the lock, read without it by
   * scr_mailbox_wait's spin. */
  atomic_bool ready;
#ifdef _WIN32
  SRWLOCK lock;
  CONDITION_VARIABLE condition;
#else
  pthread_mutex_t lock;
  pthread_cond_t condition;
  /* A poller's mailbox wakes through the pipe: the event loop sleeps on the
   * descriptor with other I/O. A worker's inbox has none: its waiter sleeps
   * on the condition variable and a post broadcasts, a futex wake. */
  bool fd_wake;
  bool wake_pending;  /* a wake byte is in the pipe (under the lock) */
  int read_fd;
  int write_fd;
#endif
};

static void scr_mailbox_lock(ScrMailbox *mailbox) {
#ifdef _WIN32
  AcquireSRWLockExclusive(&mailbox->lock);
#else
  (void)pthread_mutex_lock(&mailbox->lock);
#endif
}

static void scr_mailbox_unlock(ScrMailbox *mailbox) {
#ifdef _WIN32
  ReleaseSRWLockExclusive(&mailbox->lock);
#else
  (void)pthread_mutex_unlock(&mailbox->lock);
#endif
}

/* Wakes the mailbox's waiters: a broadcast for a thread on the condition
 * variable, and at most one byte for a poller sleeping on the pipe. The byte
 * coalesces every post made while it is unread; the protected queue is
 * authoritative, so a full or absent pipe cannot lose a message. */
static void scr_mailbox_signal(ScrMailbox *mailbox, bool wake_fd) {
#ifdef _WIN32
  (void)wake_fd;
  WakeAllConditionVariable(&mailbox->condition);
#else
  if (wake_fd) {
    unsigned char byte = 1;
    ssize_t written;
    do { written = write(mailbox->write_fd, &byte, 1); } while (written < 0 && errno == EINTR);
  }
  (void)pthread_cond_broadcast(&mailbox->condition);
#endif
}

/* Reads the wake bytes a poller left, under the lock, so a post after this
 * point writes a new one. */
static void scr_mailbox_drain(ScrMailbox *mailbox) {
#ifndef _WIN32
  if (mailbox->read_fd >= 0) {
    unsigned char bytes[128];
    ssize_t count;
    do { count = read(mailbox->read_fd, bytes, sizeof bytes); }
    while (count > 0 || (count < 0 && errno == EINTR));
  }
  mailbox->wake_pending = false;
#else
  (void)mailbox;
#endif
}

#ifndef _WIN32
/* Creates the wake pipe unless it already exists; false on failure. The mailbox is not shared
 * yet in the constructor, and `scr_mailbox_pollfd` takes the lock. */
static bool scr_mailbox_open_fd(ScrMailbox *mailbox) {
  if (mailbox->read_fd >= 0) return true;
  int pipe_fd[2];
  if (pipe(pipe_fd) != 0) return false;
  if (fcntl(pipe_fd[0], F_SETFL, O_NONBLOCK) < 0 ||
      fcntl(pipe_fd[1], F_SETFL, O_NONBLOCK) < 0 ||
      fcntl(pipe_fd[0], F_SETFD, FD_CLOEXEC) < 0 ||
      fcntl(pipe_fd[1], F_SETFD, FD_CLOEXEC) < 0) {
    close(pipe_fd[0]);
    close(pipe_fd[1]);
    return false;
  }
  mailbox->read_fd = pipe_fd[0];
  mailbox->write_fd = pipe_fd[1];
  mailbox->fd_wake = true;
  return true;
}
#endif

static ScrMailbox *scr_mailbox_new_wake(bool fd_wake) {
  ScrMailbox *mailbox = calloc(1, sizeof(*mailbox));
  if (!mailbox) scr_trap("scriptc: out of memory\n");
  atomic_init(&mailbox->references, 1);
  mailbox->tail = &mailbox->head;
#ifdef _WIN32
  (void)fd_wake;
  InitializeSRWLock(&mailbox->lock);
  InitializeConditionVariable(&mailbox->condition);
#else
  mailbox->read_fd = -1;
  mailbox->write_fd = -1;
  if (fd_wake && !scr_mailbox_open_fd(mailbox)) goto failed;
  if (pthread_mutex_init(&mailbox->lock, NULL) != 0) goto failed_pipe;
  pthread_condattr_t attributes;
  if (pthread_condattr_init(&attributes) != 0) goto failed_lock;
#if !defined(__APPLE__)
  if (pthread_condattr_setclock(&attributes, CLOCK_MONOTONIC) != 0) {
    pthread_condattr_destroy(&attributes);
    goto failed_lock;
  }
#endif
  int error = pthread_cond_init(&mailbox->condition, &attributes);
  pthread_condattr_destroy(&attributes);
  if (error != 0) goto failed_lock;
#endif
  return mailbox;
#ifndef _WIN32
failed_lock:
  pthread_mutex_destroy(&mailbox->lock);
failed_pipe:
  if (mailbox->read_fd >= 0) close(mailbox->read_fd);
  if (mailbox->write_fd >= 0) close(mailbox->write_fd);
failed:
  free(mailbox);
  static const char message[] = "Could not create worker message channel";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "ERR_WORKER_INIT_FAILED");
  return NULL;
#endif
}

/* A mailbox a poller sleeps on (the event loop's): it wakes through a pipe. */
ScrMailbox *scr_mailbox_new(void) { return scr_mailbox_new_wake(true); }

/* A mailbox no poller watches yet (a worker's inbox): posts broadcast the
 * condition variable, and no pipe is created until a loop polls its
 * descriptor (`scr_mailbox_pollfd`). */
ScrMailbox *scr_mailbox_new_thread(void) { return scr_mailbox_new_wake(false); }

ScrMailbox *scr_mailbox_retain(ScrMailbox *mailbox) {
  atomic_fetch_add_explicit(&mailbox->references, 1, memory_order_relaxed);
  return mailbox;
}

void scr_mail_event_free(ScrMailEvent *event) {
  if (!event) return;
  free(event->data);
  ScrMessage *message = event->message;
  /* An event in its message's block goes with the message. */
  if (!event->in_message) free(event);
  scr_message_free(message);
}

void scr_mailbox_release(ScrMailbox *mailbox) {
  if (!mailbox || atomic_fetch_sub_explicit(&mailbox->references, 1, memory_order_acq_rel) != 1) return;
  while (mailbox->head) {
    ScrMailEvent *event = mailbox->head;
    mailbox->head = event->next;
    scr_mail_event_free(event);
  }
#ifndef _WIN32
  pthread_cond_destroy(&mailbox->condition);
  pthread_mutex_destroy(&mailbox->lock);
  if (mailbox->read_fd >= 0) close(mailbox->read_fd);
  if (mailbox->write_fd >= 0) close(mailbox->write_fd);
#endif
  free(mailbox);
}

bool scr_mailbox_post(ScrMailbox *mailbox, ScrMailEvent *event) {
  scr_mailbox_lock(mailbox);
  if (mailbox->closed) {
    scr_mailbox_unlock(mailbox);
    scr_mail_event_free(event);
    return false;
  }
  event->next = NULL;
  *mailbox->tail = event;
  mailbox->tail = &event->next;
  if (event->kind < SCR_MAILBOX_COUNTED_KINDS) mailbox->queued[event->kind]++;
  atomic_store_explicit(&mailbox->ready, true, memory_order_release);
  bool wake_fd = false;
#ifndef _WIN32
  /* One byte while one is unread: every post until the poller takes its
   * events coalesces into it. */
  if (mailbox->fd_wake && !mailbox->wake_pending) {
    mailbox->wake_pending = true;
    wake_fd = true;
  }
#endif
  scr_mailbox_unlock(mailbox);
  /* Signaled after the unlock: a woken or spinning taker then finds the
   * lock free instead of sleeping on it until this thread's signal ends.
   * The caller's reference keeps the mailbox alive. */
  scr_mailbox_signal(mailbox, wake_fd);
  return true;
}

ScrMailEvent *scr_mailbox_take(ScrMailbox *mailbox) {
  scr_mailbox_lock(mailbox);
  ScrMailEvent *event = mailbox->head;
  if (event) {
    mailbox->head = event->next;
    event->next = NULL;
    if (event->kind < SCR_MAILBOX_COUNTED_KINDS) mailbox->queued[event->kind]--;
  }
  if (!mailbox->head) {
    mailbox->tail = &mailbox->head;
    atomic_store_explicit(&mailbox->ready, mailbox->closed, memory_order_relaxed);
    scr_mailbox_drain(mailbox);
  }
  scr_mailbox_unlock(mailbox);
  return event;
}

ScrMailEvent *scr_mailbox_take_kind(ScrMailbox *mailbox, unsigned kind, uint64_t source) {
  scr_mailbox_lock(mailbox);
  ScrMailEvent **slot = &mailbox->head;
  while (*slot && ((*slot)->kind != kind || (*slot)->source != source)) slot = &(*slot)->next;
  ScrMailEvent *event = *slot;
  if (event) {
    *slot = event->next;
    if (mailbox->tail == &event->next) mailbox->tail = slot;
    event->next = NULL;
    if (event->kind < SCR_MAILBOX_COUNTED_KINDS) mailbox->queued[event->kind]--;
  }
  if (!mailbox->head) {
    mailbox->tail = &mailbox->head;
    atomic_store_explicit(&mailbox->ready, mailbox->closed, memory_order_relaxed);
    scr_mailbox_drain(mailbox);
  }
  scr_mailbox_unlock(mailbox);
  return event;
}

void scr_mailbox_close(ScrMailbox *mailbox) {
  scr_mailbox_lock(mailbox);
  mailbox->closed = true;
  atomic_store_explicit(&mailbox->ready, true, memory_order_release);
  bool wake_fd = false;
#ifndef _WIN32
  if (mailbox->fd_wake && !mailbox->wake_pending) {
    mailbox->wake_pending = true;
    wake_fd = true;
  }
#endif
  scr_mailbox_unlock(mailbox);
  scr_mailbox_signal(mailbox, wake_fd);
}

bool scr_mailbox_pending(ScrMailbox *mailbox) {
  scr_mailbox_lock(mailbox);
  bool pending = mailbox->head != NULL;
  scr_mailbox_unlock(mailbox);
  return pending;
}

unsigned scr_mailbox_head_kind(ScrMailbox *mailbox) {
  scr_mailbox_lock(mailbox);
  unsigned kind = mailbox->head ? mailbox->head->kind : 0;
  scr_mailbox_unlock(mailbox);
  return kind;
}

size_t scr_mailbox_count_kind(ScrMailbox *mailbox, unsigned kind) {
  scr_mailbox_lock(mailbox);
  size_t count = kind < SCR_MAILBOX_COUNTED_KINDS ? mailbox->queued[kind] : 0;
  scr_mailbox_unlock(mailbox);
  return count;
}

/* A taker that finds the mailbox empty spins this long before it blocks.
 * Replies between threads usually arrive within a few microseconds, and a
 * blocked taker pays a sleep and a wakeup for each one. */
#ifndef SCR_MAILBOX_SPIN_NS
#define SCR_MAILBOX_SPIN_NS 20000
#endif

static inline void scr_mailbox_relax(void) {
#if defined(__x86_64__) || defined(__i386__)
  __builtin_ia32_pause();
#elif defined(__aarch64__)
  __asm__ volatile("yield");
#endif
}

static uint64_t scr_mailbox_now_ns(void) {
#ifdef _WIN32
  static LARGE_INTEGER frequency;
  if (!frequency.QuadPart) QueryPerformanceFrequency(&frequency);
  LARGE_INTEGER count;
  QueryPerformanceCounter(&count);
  return (uint64_t)((double)count.QuadPart * 1e9 / (double)frequency.QuadPart);
#else
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (uint64_t)now.tv_sec * 1000000000u + (uint64_t)now.tv_nsec;
#endif
}

/* The number of CPUs this process may run on, read once. */
static int scr_mailbox_cpus(void) {
  static atomic_int cached;
  int cpus = atomic_load_explicit(&cached, memory_order_relaxed);
  if (cpus) return cpus;
#if defined(_WIN32)
  DWORD_PTR process, system;
  cpus = GetProcessAffinityMask(GetCurrentProcess(), &process, &system)
             ? __builtin_popcountll((unsigned long long)process)
             : 1;
#elif defined(__linux__)
  cpu_set_t set;
  cpus = sched_getaffinity(0, sizeof set, &set) == 0 ? CPU_COUNT(&set) : 1;
#else
  long online = sysconf(_SC_NPROCESSORS_ONLN);
  cpus = online > 0 ? (int)online : 1;
#endif
  if (cpus < 1) cpus = 1;
  atomic_store_explicit(&cached, cpus, memory_order_relaxed);
  return cpus;
}

/* Whether an event arrives (or the mailbox closes) within the spin, or
 * within `milliseconds` when that is shorter. A process limited to one CPU
 * never spins: the poster cannot run while the taker spins. */
static bool scr_mailbox_spin(ScrMailbox *mailbox, double milliseconds) {
  if (SCR_MAILBOX_SPIN_NS == 0 || scr_mailbox_cpus() < 2) return false;
  uint64_t spin = SCR_MAILBOX_SPIN_NS;
  if (milliseconds * 1e6 < (double)spin) spin = (uint64_t)(milliseconds * 1e6);
  uint64_t end = scr_mailbox_now_ns() + spin;
  for (;;) {
    for (int i = 0; i < 64; i++) {
      if (atomic_load_explicit(&mailbox->ready, memory_order_acquire)) return true;
      scr_mailbox_relax();
    }
    if (scr_mailbox_now_ns() >= end) return false;
  }
}

void scr_mailbox_wait(ScrMailbox *mailbox, double milliseconds) {
  if (!(milliseconds > 0)) return;
  if (scr_mailbox_spin(mailbox, milliseconds)) return;
  scr_mailbox_lock(mailbox);
  bool waiting = !mailbox->head && !mailbox->closed;
#ifdef _WIN32
  if (waiting) {
    DWORD timeout = milliseconds >= INFINITE ? INFINITE : (DWORD)ceil(milliseconds);
    (void)SleepConditionVariableSRW(&mailbox->condition, &mailbox->lock, timeout, 0);
  }
#else
  /* A thread's inbox waits on the condition variable. It used to sleep in
   * ppoll(2) on a per-mailbox pipe for the synchronous wakeup a pipe write
   * gives; every worker's inbox carried a pipe and every post a byte and a
   * read for it. The broadcast is a futex wake, with no pipe and no read. */
  if (waiting) {
    if (isinf(milliseconds)) (void)pthread_cond_wait(&mailbox->condition, &mailbox->lock);
    else {
      /* The event loop rechecks its monotonic deadlines after every wake,
       * including spurious ones. Bound conversion before casting time_t. */
      if (milliseconds > 86400000) milliseconds = 86400000;
      struct timespec timeout = {(time_t)(milliseconds / 1000),
          (long)ceil(fmod(milliseconds, 1000) * 1000000)};
      if (timeout.tv_nsec == 1000000000) { timeout.tv_sec++; timeout.tv_nsec = 0; }
#ifdef __APPLE__
      (void)pthread_cond_timedwait_relative_np(&mailbox->condition, &mailbox->lock, &timeout);
#else
      struct timespec now;
      clock_gettime(CLOCK_MONOTONIC, &now);
      timeout.tv_sec += now.tv_sec;
      timeout.tv_nsec += now.tv_nsec;
      if (timeout.tv_nsec >= 1000000000) { timeout.tv_sec++; timeout.tv_nsec -= 1000000000; }
      (void)pthread_cond_timedwait(&mailbox->condition, &mailbox->lock, &timeout);
#endif
    }
  }
#endif
  scr_mailbox_unlock(mailbox);
}

int scr_mailbox_pollfd(ScrMailbox *mailbox) {
#ifdef _WIN32
  (void)mailbox;
  return -1;
#else
  if (!mailbox->fd_wake) {
    scr_mailbox_lock(mailbox);
    bool opened = scr_mailbox_open_fd(mailbox);
    /* A message or close that arrived before the pipe existed wakes the first poll. */
    bool wake = opened && (mailbox->head != NULL || mailbox->closed) && !mailbox->wake_pending;
    if (wake) mailbox->wake_pending = true;
    scr_mailbox_unlock(mailbox);
    if (!opened) {
      static const char message[] = "Could not create worker message channel";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "ERR_WORKER_INIT_FAILED");
      return -1;
    }
    if (wake) {
      unsigned char byte = 1;
      ssize_t written;
      do { written = write(mailbox->write_fd, &byte, 1); } while (written < 0 && errno == EINTR);
    }
  }
  return mailbox->read_fd;
#endif
}

/* ── MessageChannel ──────────────────────────────────────────────────── */

typedef struct {
  ScrMailEvent *head; /* incoming events for this end, in order */
  ScrMailEvent **tail;
  size_t count;
  ScrMailbox *owner; /* the owning thread's inbox (+1), or NULL in transit */
  bool closed;       /* this end called close() */
  bool peer_closed;  /* the other end's close reached this end */
  uint64_t peer_closed_seq; /* when: notices are delivered in this order */
} ScrChannelEnd;

static atomic_uint_fast64_t scr_channel_notice_seq;

struct ScrChannel {
  atomic_size_t references;
  ScrChannelEnd end[2];
#ifdef _WIN32
  SRWLOCK lock;
#else
  pthread_mutex_t lock;
#endif
};

static void scr_channel_lock(ScrChannel *channel) {
#ifdef _WIN32
  AcquireSRWLockExclusive(&channel->lock);
#else
  (void)pthread_mutex_lock(&channel->lock);
#endif
}

static void scr_channel_unlock(ScrChannel *channel) {
#ifdef _WIN32
  ReleaseSRWLockExclusive(&channel->lock);
#else
  (void)pthread_mutex_unlock(&channel->lock);
#endif
}

ScrChannel *scr_channel_new(void) {
  ScrChannel *channel = calloc(1, sizeof(*channel));
  if (!channel) scr_trap("scriptc: out of memory\n");
  atomic_init(&channel->references, 1);
  for (int side = 0; side < 2; side++) channel->end[side].tail = &channel->end[side].head;
#ifdef _WIN32
  InitializeSRWLock(&channel->lock);
#else
  if (pthread_mutex_init(&channel->lock, NULL) != 0) scr_trap("scriptc: out of memory\n");
#endif
  return channel;
}

ScrChannel *scr_channel_retain(ScrChannel *channel) {
  atomic_fetch_add_explicit(&channel->references, 1, memory_order_relaxed);
  return channel;
}

void scr_channel_release(ScrChannel *channel) {
  if (!channel || atomic_fetch_sub_explicit(&channel->references, 1, memory_order_acq_rel) != 1)
    return;
  for (int side = 0; side < 2; side++) {
    ScrChannelEnd *end = &channel->end[side];
    while (end->head) {
      ScrMailEvent *event = end->head;
      end->head = event->next;
      scr_mail_event_free(event);
    }
    scr_mailbox_release(end->owner);
  }
#ifndef _WIN32
  pthread_mutex_destroy(&channel->lock);
#endif
  free(channel);
}

/* Wakes the owner's loop with a wake_kind event. */
static void scr_channel_wake(ScrMailbox *owner, unsigned wake_kind) {
  if (!owner) return;
  ScrMailEvent *wake = calloc(1, sizeof(*wake));
  if (!wake) scr_trap("scriptc: out of memory\n");
  wake->kind = wake_kind;
  scr_mailbox_post(owner, wake);
  scr_mailbox_release(owner);
}

void scr_channel_set_owner(ScrChannel *channel, int side, ScrMailbox *owner, unsigned wake_kind) {
  scr_channel_lock(channel);
  ScrChannelEnd *end = &channel->end[side];
  ScrMailbox *old = end->owner;
  end->owner = owner ? scr_mailbox_retain(owner) : NULL;
  ScrMailbox *wake = end->owner && (end->head || end->peer_closed) ? scr_mailbox_retain(end->owner) : NULL;
  scr_channel_unlock(channel);
  scr_mailbox_release(old);
  scr_channel_wake(wake, wake_kind);
}

/* postMessage from `side`: the message (consumed) queues on the other end
 * unless the sender's end has closed, or the receiver has finished closing
 * and its close notice reached this end. A receiver still closing keeps what
 * the other side sends, readable through receiveMessageOnPort, but once its
 * close ran nothing more queues, so the queue cannot outgrow what arrived
 * before the close. Only a message that finds the end's queue empty wakes its
 * owner: the owner's loop counts an end with queued messages as ready, so it
 * does not wait while the queue is non-empty. */
bool scr_channel_post(ScrChannel *channel, int side, ScrMessage *message, unsigned message_kind,
                      unsigned wake_kind) {
  ScrMailEvent *event = message ? scr_message_mail_event(message) : calloc(1, sizeof(*event));
  if (!event) scr_trap("scriptc: out of memory\n");
  event->kind = message_kind;
  event->message = message;
  scr_channel_lock(channel);
  ScrChannelEnd *own = &channel->end[side];
  ScrChannelEnd *peer = &channel->end[1 - side];
  if (own->closed || own->peer_closed) {
    scr_channel_unlock(channel);
    scr_mail_event_free(event);
    return false;
  }
  bool first = peer->count == 0;
  *peer->tail = event;
  peer->tail = &event->next;
  peer->count++;
  ScrMailbox *wake = first && peer->owner ? scr_mailbox_retain(peer->owner) : NULL;
  scr_channel_unlock(channel);
  scr_channel_wake(wake, wake_kind);
  return true;
}

/* close() on `side`: nothing more is posted in either direction. */
void scr_channel_close(ScrChannel *channel, int side) {
  scr_channel_lock(channel);
  channel->end[side].closed = true;
  scr_channel_unlock(channel);
}

/* The closed port's 'close' ran: the other end learns it, after its queued
 * messages. */
void scr_channel_notify_close(ScrChannel *channel, int side, unsigned wake_kind) {
  scr_channel_lock(channel);
  ScrChannelEnd *peer = &channel->end[1 - side];
  ScrMailbox *wake = NULL;
  if (!peer->peer_closed && !peer->closed) {
    peer->peer_closed = true;
    peer->peer_closed_seq = atomic_fetch_add(&scr_channel_notice_seq, 1) + 1;
    wake = peer->owner ? scr_mailbox_retain(peer->owner) : NULL;
  }
  scr_channel_unlock(channel);
  scr_channel_wake(wake, wake_kind);
}

/* The next queued message for `side`, or NULL. */
ScrMailEvent *scr_channel_take(ScrChannel *channel, int side) {
  scr_channel_lock(channel);
  ScrChannelEnd *end = &channel->end[side];
  ScrMailEvent *event = end->head;
  if (event) {
    end->head = event->next;
    if (!end->head) end->tail = &end->head;
    end->count--;
    event->next = NULL;
  }
  scr_channel_unlock(channel);
  return event;
}

size_t scr_channel_count(ScrChannel *channel, int side) {
  scr_channel_lock(channel);
  size_t count = channel->end[side].count;
  scr_channel_unlock(channel);
  return count;
}

/* The other end's close notice order (0: none). */
uint64_t scr_channel_peer_closed(ScrChannel *channel, int side) {
  scr_channel_lock(channel);
  uint64_t seq = channel->end[side].peer_closed ? channel->end[side].peer_closed_seq : 0;
  scr_channel_unlock(channel);
  return seq;
}

/* Drops the queued messages for `side` (its port closed). */
void scr_channel_drop(ScrChannel *channel, int side) {
  scr_channel_lock(channel);
  ScrChannelEnd *end = &channel->end[side];
  ScrMailEvent *head = end->head;
  end->head = NULL;
  end->tail = &end->head;
  end->count = 0;
  scr_channel_unlock(channel);
  while (head) {
    ScrMailEvent *event = head;
    head = event->next;
    scr_mail_event_free(event);
  }
}

/* ── BroadcastChannel registry ───────────────────────────────────────── */

/* Every open BroadcastChannel in the process, by name: each has a channel
 * whose end 0 queues its incoming messages. */
typedef struct ScrBroadcastEntry {
  char *name;
  size_t length;
  ScrChannel *channel; /* +1 */
  struct ScrBroadcastEntry *next;
} ScrBroadcastEntry;

static ScrBroadcastEntry *scr_broadcast_entries;
#ifdef _WIN32
static SRWLOCK scr_broadcast_lock = SRWLOCK_INIT;
#define SCR_BROADCAST_LOCK() AcquireSRWLockExclusive(&scr_broadcast_lock)
#define SCR_BROADCAST_UNLOCK() ReleaseSRWLockExclusive(&scr_broadcast_lock)
#else
static pthread_mutex_t scr_broadcast_lock = PTHREAD_MUTEX_INITIALIZER;
#define SCR_BROADCAST_LOCK() (void)pthread_mutex_lock(&scr_broadcast_lock)
#define SCR_BROADCAST_UNLOCK() (void)pthread_mutex_unlock(&scr_broadcast_lock)
#endif

void scr_broadcast_join(const char *name, size_t length, ScrChannel *channel) {
  ScrBroadcastEntry *entry = calloc(1, sizeof(*entry));
  if (!entry) scr_trap("scriptc: out of memory\n");
  entry->name = malloc(length ? length : 1);
  if (!entry->name) scr_trap("scriptc: out of memory\n");
  memcpy(entry->name, name, length);
  entry->length = length;
  entry->channel = scr_channel_retain(channel);
  SCR_BROADCAST_LOCK();
  /* registration order is delivery order to the subscribers */
  ScrBroadcastEntry **tail = &scr_broadcast_entries;
  while (*tail) tail = &(*tail)->next;
  *tail = entry;
  SCR_BROADCAST_UNLOCK();
}

void scr_broadcast_leave(ScrChannel *channel) {
  ScrBroadcastEntry *gone = NULL;
  SCR_BROADCAST_LOCK();
  for (ScrBroadcastEntry **at = &scr_broadcast_entries; *at; at = &(*at)->next) {
    if ((*at)->channel != channel) continue;
    gone = *at;
    *at = gone->next;
    break;
  }
  SCR_BROADCAST_UNLOCK();
  if (!gone) return;
  scr_channel_release(gone->channel);
  free(gone->name);
  free(gone);
}

/* The other open channels named `name` (+1 each, in registration order);
 * the caller frees the array. */
size_t scr_broadcast_peers(const char *name, size_t length, ScrChannel *self, ScrChannel ***out) {
  size_t n = 0, cap = 0;
  ScrChannel **peers = NULL;
  SCR_BROADCAST_LOCK();
  for (ScrBroadcastEntry *entry = scr_broadcast_entries; entry; entry = entry->next) {
    if (entry->channel == self || entry->length != length ||
        (length && memcmp(entry->name, name, length) != 0))
      continue;
    if (n == cap) {
      cap = cap ? cap * 2 : 4;
      ScrChannel **grown = realloc(peers, cap * sizeof *grown);
      if (!grown) scr_trap("scriptc: out of memory\n");
      peers = grown;
    }
    peers[n++] = scr_channel_retain(entry->channel);
  }
  SCR_BROADCAST_UNLOCK();
  *out = peers;
  return n;
}
