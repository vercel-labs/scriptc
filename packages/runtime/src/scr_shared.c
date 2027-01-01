/* Shared storage is neutral: only its backing allocation and synchronization
 * cross contexts. ScrBytes wrappers and their reference counts remain local.
 * Every access to shared bytes is atomic: Atomics operations as sequentially
 * consistent instructions, other element and bulk accesses as relaxed ones
 * (scr_shared_load, scr_shared_store). No lock orders them. */
#include "scr_runtime.h"
#include "scr_numeric.h"
#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(_WIN32) || defined(__wasi__) || defined(__wasm__)
#define SCR_SHARED_MMAP 0
#else
#include <sys/mman.h>
#define SCR_SHARED_MMAP 1
#endif
#if !defined(_WIN32) && !defined(__wasi__) && !defined(__wasm__)
/* The Atomics.waitAsync wake pipe. */
#include <fcntl.h>
#include <unistd.h>
#endif
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_THREAD_INSTANCES))
#ifdef _WIN32
#include <windows.h>
#else
#include <pthread.h>
#include <time.h>
#endif
#endif

struct ScrSharedBytes {
  atomic_size_t references;
  size_t length;
  uint8_t *data;
  size_t mapped; /* bytes the data holds in a mapping of its own; 0 from the allocator */
  size_t held; /* the owner's count, moved to the shared bytes (scr_array_buffers_share) */
  bool external; /* aliases foreign memory; release never frees data */
};

/* A shared buffer of SCR_SHARED_MAP_AFTER bytes or more gets a mapping of its
 * own rather than allocator storage. A program that creates its shared
 * buffers before it starts threads (a type checker's result tables, say)
 * otherwise grows the brk heap past the point where scr_sa_large_note raises
 * the process's malloc thresholds, and every thread's arena then keeps
 * megabytes the default policy returns. A mapping never moves the heap.
 * Its pages are resident once written, as a block's are, and come back in
 * one call at release. */
#define SCR_SHARED_MAP_AFTER ((size_t)1 << 20)

/* `capacity` bytes of zeroed storage for a shared buffer, and the bytes it
 * holds in a mapping of its own (0 from the allocator, and everywhere there
 * is no mmap). NULL when the storage cannot be allocated. */
static uint8_t *scr_shared_storage(size_t capacity, size_t *mapped) {
  size_t bytes = capacity ? capacity : 1;
  *mapped = 0;
#if SCR_SHARED_MMAP
  if (capacity < SCR_SHARED_MAP_AFTER) return calloc(bytes, 1);
  void *data = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (data == MAP_FAILED) return NULL;
  *mapped = bytes;
  return data;
#else
  return calloc(bytes, 1);
#endif
}

void scr_shared_load(void *dst, const void *src, size_t n) {
  uint8_t *out = dst;
  const uint8_t *in = src;
  for (; n && ((uintptr_t)in & 7); n--) *out++ = __atomic_load_n(in++, __ATOMIC_RELAXED);
  for (; n >= 8; n -= 8, in += 8, out += 8) {
    uint64_t word = __atomic_load_n((const uint64_t *)(const void *)in, __ATOMIC_RELAXED);
    memcpy(out, &word, 8);
  }
  for (; n; n--) *out++ = __atomic_load_n(in++, __ATOMIC_RELAXED);
}

void scr_shared_store(void *dst, const void *src, size_t n) {
  uint8_t *out = dst;
  const uint8_t *in = src;
  for (; n && ((uintptr_t)out & 7); n--) __atomic_store_n(out++, *in++, __ATOMIC_RELAXED);
  for (; n >= 8; n -= 8, in += 8, out += 8) {
    uint64_t word;
    memcpy(&word, in, 8);
    __atomic_store_n((uint64_t *)(void *)out, word, __ATOMIC_RELAXED);
  }
  for (; n; n--) __atomic_store_n(out++, *in++, __ATOMIC_RELAXED);
}

ScrSharedBytes *scr_shared_retain(ScrSharedBytes *storage) {
  atomic_fetch_add_explicit(&storage->references, 1, memory_order_relaxed);
  return storage;
}

/* Set by the Node-API unit when an external shared buffer registers its
 * deleter; the store calls it once, when its last reference is released. */
void (*scr_napi_shared_dispose_hook)(ScrSharedBytes *storage) = NULL;

void scr_shared_release(ScrSharedBytes *storage) {
  if (!storage || atomic_fetch_sub_explicit(&storage->references, 1, memory_order_acq_rel) != 1) return;
  if (scr_napi_shared_dispose_hook) scr_napi_shared_dispose_hook(storage);
  scr_array_buffers_sub(true, storage->held);
  if (!storage->external) {
#if SCR_SHARED_MMAP
    if (storage->mapped) munmap(storage->data, storage->mapped);
    else free(storage->data);
#else
    free(storage->data);
#endif
  }
  free(storage);
}

static void scr_bytes_make_shared_with(ScrBytes *bytes, size_t mapped) {
  if (bytes->backing || bytes->shared || bytes->external) scr_trap("scriptc: invalid shared storage owner\n");
  ScrSharedBytes *storage = malloc(sizeof(*storage));
  if (!storage) scr_trap("scriptc: out of memory\n");
  atomic_init(&storage->references, 1);
  storage->length = bytes->len * scr_bytes_elem_size(bytes->elem);
  storage->data = bytes->data;
  storage->mapped = mapped;
  storage->held = scr_bytes_held(bytes);
  storage->external = false;
  scr_array_buffers_share(storage->held);
  scr_bytes_set_held(bytes, 0);
  bytes->shared = storage;
}

ScrBytes *scr_bytes_new_external_shared(void *data, size_t length) {
  ScrBytes *owner = scr_bytes_from_external(data, length);
  ScrSharedBytes *storage = malloc(sizeof(*storage));
  if (!storage) scr_trap("scriptc: out of memory\n");
  atomic_init(&storage->references, 1);
  storage->length = length;
  storage->data = owner->data;
  storage->mapped = 0;
  storage->held = 0;
  storage->external = owner->external;
  owner->external = false;
  owner->shared = storage;
  return owner;
}

void scr_bytes_make_shared(ScrBytes *bytes) { scr_bytes_make_shared_with(bytes, 0); }

/* The owner of a shared buffer of `bytes` bytes over `capacity` bytes of
 * storage this allocates (scr_shared_storage); NULL when the storage cannot
 * be allocated. */
ScrBytes *scr_bytes_new_shared(size_t bytes, size_t capacity) {
  size_t mapped = 0;
  uint8_t *data = scr_shared_storage(capacity, &mapped);
  if (!data) return NULL;
  ScrBytes *owner = scr_bytes_take_data(data, capacity);
  owner->len = bytes; /* the reserved bytes past the length read 0 */
  scr_bytes_make_shared_with(owner, mapped);
  return owner;
}

ScrBytes *scr_shared_wrap(ScrSharedBytes *storage) {
  ScrBytes *bytes = scr_bytes_from_external(storage->data, storage->length);
  bytes->external = false;
  bytes->shared = scr_shared_retain(storage);
  return bytes;
}

void scr_bytes_read(const ScrBytes *bytes, size_t offset, void *out, size_t length) {
  if (!length) return;
  if (bytes->shared) scr_shared_load(out, bytes->data + offset, length);
  else memcpy(out, bytes->data + offset, length);
}

void scr_bytes_write(ScrBytes *bytes, size_t offset, const void *data, size_t length) {
  if (!length) return;
  if (bytes->shared) scr_shared_store(bytes->data + offset, data, length);
  else memcpy(bytes->data + offset, data, length);
}

ScrStr *scr_bytes_string(const ScrBytes *bytes, size_t offset, size_t length) {
  if (!bytes->shared) return scr_str_new((const char *)bytes->data + offset, length);
  char *copy = malloc(length ? length : 1);
  if (!copy) scr_trap("scriptc: out of memory\n");
  scr_shared_load(copy, bytes->data + offset, length);
  ScrStr *text = scr_str_new(copy, length);
  free(copy);
  return text;
}

ScrBytes *scr_bytes_snapshot(const ScrBytes *bytes) {
  if (!bytes || !bytes->shared) return NULL;
  ScrBytes *copy = scr_bytes_copy(bytes);
  copy->is_buffer = bytes->is_buffer;
  copy->is_data_view = bytes->is_data_view;
  return copy;
}

void scr_bytes_snapshot_release(ScrBytes **bytes) { scr_bytes_release(*bytes); }

ScrBytes *scr_bytes_local_copy(ScrBytes *bytes) {
  ScrBytes *copy = scr_bytes_snapshot(bytes);
  return copy ? copy : scr_bytes_retain(bytes);
}

void scr_bytes_require_unshared(const ScrBytes *bytes) {
  if (!bytes->shared) return;
  static const char message[] = "Shared byte storage cannot expose an unmanaged native pointer";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
}

static bool scr_atomics_index(ScrBytes *bytes, double index, bool waitable, size_t *out) {
  bool integer = bytes->elem == SCR_BYTES_I8 || bytes->elem == SCR_BYTES_U8 ||
    bytes->elem == SCR_BYTES_I16 || bytes->elem == SCR_BYTES_U16 ||
    bytes->elem == SCR_BYTES_I32 || bytes->elem == SCR_BYTES_U32;
  if (bytes->is_data_view || !integer || (waitable && bytes->elem != SCR_BYTES_I32)) {
    static const char message[] = "The typed array is not an integer typed array of the required kind";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return false;
  }
  double normalized = isnan(index) ? 0 : trunc(index);
  if (!(normalized >= 0) || normalized >= (double)bytes->len) {
    static const char message[] = "Invalid atomic access index";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return false;
  }
  *out = (size_t)normalized;
  return true;
}

/* Atomics operations are single atomic instructions on the element, with
 * sequentially consistent ordering (ECMA-262 Atomics), and take no lock.
 * Operands arrive as the element type's ToUint32 residue; unsigned
 * arithmetic wraps at the element width. Each returns the element's
 * previous bits. */
#define SCR_ATOMICS_RMW(type)                                                                     \
  static type scr_atomics_rmw_##type(type *p, int operation, type operand, type replacement) {   \
    switch (operation) {                                                                          \
    case 0: return __atomic_load_n(p, __ATOMIC_SEQ_CST);                                          \
    case 2: return __atomic_exchange_n(p, operand, __ATOMIC_SEQ_CST);                             \
    case 3: {                                                                                     \
      type expected = operand;                                                                    \
      /* A failed exchange leaves the current value in expected. */                               \
      __atomic_compare_exchange_n(p, &expected, replacement, false, __ATOMIC_SEQ_CST,             \
                                  __ATOMIC_SEQ_CST);                                              \
      return expected;                                                                            \
    }                                                                                             \
    case 4: return __atomic_fetch_add(p, operand, __ATOMIC_SEQ_CST);                              \
    case 5: return __atomic_fetch_sub(p, operand, __ATOMIC_SEQ_CST);                              \
    case 6: return __atomic_fetch_and(p, operand, __ATOMIC_SEQ_CST);                              \
    case 7: return __atomic_fetch_or(p, operand, __ATOMIC_SEQ_CST);                               \
    case 8: return __atomic_fetch_xor(p, operand, __ATOMIC_SEQ_CST);                              \
    }                                                                                             \
    scr_trap("scriptc: invalid atomic operation\n");                                              \
  }
SCR_ATOMICS_RMW(uint8_t)
SCR_ATOMICS_RMW(uint16_t)
SCR_ATOMICS_RMW(uint32_t)

/* Operations: load, store, exchange, compareExchange, add, sub, and, or, xor. */
double scr_atomics_op(ScrBytes *bytes, double index, double value, double replacement, double operation) {
  size_t i;
  if (!scr_atomics_index(bytes, index, false, &i)) return 0;
  int op = (int)operation;
  uint32_t operand = scr_numeric_to_u32(value), swap = scr_numeric_to_u32(replacement);
  uint8_t *p = bytes->data + i * scr_bytes_elem_size(bytes->elem);
  uint32_t previous = 0;
  switch (scr_bytes_elem_size(bytes->elem)) {
  case 1:
    if (op == 1) __atomic_store_n(p, (uint8_t)operand, __ATOMIC_SEQ_CST);
    else previous = scr_atomics_rmw_uint8_t(p, op, (uint8_t)operand, (uint8_t)swap);
    break;
  case 2:
    if (op == 1) __atomic_store_n((uint16_t *)p, (uint16_t)operand, __ATOMIC_SEQ_CST);
    else previous = scr_atomics_rmw_uint16_t((uint16_t *)p, op, (uint16_t)operand, (uint16_t)swap);
    break;
  default:
    if (op == 1) __atomic_store_n((uint32_t *)p, operand, __ATOMIC_SEQ_CST);
    else previous = scr_atomics_rmw_uint32_t((uint32_t *)p, op, operand, swap);
    break;
  }
  /* store answers ToIntegerOrInfinity of the value, not the stored element
   * (NaN and both zeros, including a truncated -0.5, are +0). */
  if (op == 1) {
    double whole = trunc(value);
    return isnan(whole) || whole == 0 ? 0 : whole;
  }
  switch (bytes->elem) {
  case SCR_BYTES_I8: return (double)(int8_t)previous;
  case SCR_BYTES_I16: return (double)(int16_t)previous;
  case SCR_BYTES_I32: return (double)(int32_t)previous;
  default: return (double)previous;
  }
}

/* Waiters queue per bucket, chosen by storage and byte offset. A bucket's
 * lock orders a wait's value check and registration against notify for the
 * same location; other Atomics operations never take it. Blocking waiters
 * live on their waiting fiber's stack until they are released; an async
 * waiter (`async`) is heap-owned by the bucket until the thread that
 * registered it settles it from that thread's event loop. */
typedef struct ScrAtomicWaiter {
  ScrSharedBytes *storage;
  size_t offset;
  bool notified;
  struct ScrAtomicWaiter *next;
  /** Atomics.waitAsync: settles `promise` instead of parking a fiber. */
  bool async;
  /** scr_now_ms() deadline for an async waiter; INFINITY for none. */
  double deadline;
  ScrPromise *promise;
  /** The thread whose event loop settles an async waiter; another
   * thread's notify only wakes that loop. */
  uint64_t owner;
  /** That thread's wake-pipe write end, or -1. */
  int wake_fd;
} ScrAtomicWaiter;

#define SCR_WAIT_BUCKETS 64
#if defined(SCR_WORKERS) || (defined(SCR_LIB) && defined(SCR_THREAD_INSTANCES))
#define SCR_WAIT_THREADS 1
#endif

typedef struct ScrWaitBucket {
#ifdef SCR_WAIT_THREADS
#ifdef _WIN32
  SRWLOCK lock;
  CONDITION_VARIABLE condition;
#else
  pthread_mutex_t lock;
  pthread_cond_t condition;
#endif
#endif
  ScrAtomicWaiter *waiters;
} ScrWaitBucket;

static ScrWaitBucket scr_wait_buckets[SCR_WAIT_BUCKETS];
#if !defined(SCR_LIB)
/* Async waiters the current thread's event loop has left to settle. The
 * bucket list is shared (worker threads notify through the same buckets),
 * so each entry names its owner thread and only that thread's loop settles
 * it: scriptc's reference counts and exceptions are thread-confined. */
static SCR_TL size_t scr_wait_async_owned;

/* The thread that registered an async waiter. Its own thread-local counter
 * is an identity that needs no runtime accessor: a plain executable has one
 * thread, a worker thread has its own copy, and each library instance has
 * its own block of them. */
static uint64_t scr_wait_async_owner(void) {
  return (uint64_t)(uintptr_t)&scr_wait_async_owned;
}
#endif

__attribute__((weak)) const ScrWaitAsyncHooks *scr_wait_async_hooks = NULL;
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32)
static pthread_once_t scr_wait_once = PTHREAD_ONCE_INIT;
static void scr_wait_init(void) {
  for (size_t b = 0; b < SCR_WAIT_BUCKETS; b++) {
    pthread_mutex_init(&scr_wait_buckets[b].lock, NULL);
    pthread_cond_init(&scr_wait_buckets[b].condition, NULL);
  }
}
#endif

static void scr_wait_bucket_lock(ScrWaitBucket *bucket) {
#ifdef SCR_WAIT_THREADS
#ifdef _WIN32
  AcquireSRWLockExclusive(&bucket->lock);
#else
  pthread_once(&scr_wait_once, scr_wait_init);
  pthread_mutex_lock(&bucket->lock);
#endif
#else
  (void)bucket;
#endif
}

static void scr_wait_bucket_unlock(ScrWaitBucket *bucket) {
#ifdef SCR_WAIT_THREADS
#ifdef _WIN32
  ReleaseSRWLockExclusive(&bucket->lock);
#else
  pthread_mutex_unlock(&bucket->lock);
#endif
#else
  (void)bucket;
#endif
}

/* Locked bucket for a location (SRWLOCK and CONDITION_VARIABLE are valid
 * when zero-initialized). */
static ScrWaitBucket *scr_wait_lock(ScrSharedBytes *storage, size_t offset) {
  uintptr_t key = (uintptr_t)storage ^ (uintptr_t)(offset / 4) * 0x9E3779B1u;
  ScrWaitBucket *bucket = &scr_wait_buckets[(key ^ (key >> 7)) % SCR_WAIT_BUCKETS];
  scr_wait_bucket_lock(bucket);
  return bucket;
}

static void scr_wait_unlock(ScrWaitBucket *bucket) { scr_wait_bucket_unlock(bucket); }

/* Sleep up to ms with the bucket locked; returns with it locked. */
static void scr_atomics_pause(ScrWaitBucket *bucket, double ms) {
#ifdef SCR_WAIT_THREADS
#ifdef _WIN32
  SleepConditionVariableSRW(&bucket->condition, &bucket->lock, (DWORD)ceil(ms), 0);
#else
  struct timespec until;
  clock_gettime(CLOCK_REALTIME, &until);
  until.tv_nsec += (long)(ms * 1000000.0);
  until.tv_sec += until.tv_nsec / 1000000000;
  until.tv_nsec %= 1000000000;
  pthread_cond_timedwait(&bucket->condition, &bucket->lock, &until);
#endif
#else
  (void)bucket;
  struct timespec duration = {(time_t)(ms / 1000), (long)(fmod(ms, 1000) * 1000000)};
  nanosleep(&duration, NULL);
#endif
}

ScrStr *scr_atomics_wait(ScrBytes *bytes, double index, double expected, double timeout) {
  size_t i;
  if (!scr_atomics_index(bytes, index, true, &i)) return NULL;
  if (!bytes->shared) {
    static const char message[] = "[object Int32Array] is not a shared typed array.";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return NULL;
  }
  int32_t compare;
  uint32_t bits = scr_numeric_to_u32(expected);
  memcpy(&compare, &bits, sizeof compare);
  size_t offset = (size_t)(bytes->data - bytes->shared->data) + i * 4;
  int32_t *cell = (int32_t *)(bytes->data + i * 4);
  ScrWaitBucket *bucket = scr_wait_lock(bytes->shared, offset);
  /* Under the bucket lock, a notify for this location cannot fall between
   * this check and the registration below. */
  if (__atomic_load_n(cell, __ATOMIC_SEQ_CST) != compare) {
    scr_wait_unlock(bucket);
    return scr_str_new("not-equal", 9);
  }
  double duration = isnan(timeout) ? INFINITY : fmax(timeout, 0);
  double end = scr_perf_now() + duration;
  ScrAtomicWaiter waiter = {bytes->shared, offset, false, NULL};
  ScrAtomicWaiter **tail = &bucket->waiters;
  while (*tail) tail = &(*tail)->next;
  *tail = &waiter;
  bool stopped = false;
  while (!waiter.notified) {
    double remaining = end - scr_perf_now();
    if (!(remaining > 0)) break;
    /* A bounded wait gives cooperative termination a safe cancellation point. */
    scr_atomics_pause(bucket, fmin(remaining, 10));
#ifdef SCR_WORKERS
    scr_wait_unlock(bucket);
    stopped = scr_context_checkpoint();
    bucket = scr_wait_lock(bytes->shared, offset);
    if (stopped) break;
#endif
  }
  ScrAtomicWaiter **slot = &bucket->waiters;
  while (*slot != &waiter) slot = &(*slot)->next;
  *slot = waiter.next;
  scr_wait_unlock(bucket);
  return stopped ? NULL : scr_str_new(waiter.notified ? "ok" : "timed-out", waiter.notified ? 2 : 9);
}

double scr_atomics_notify(ScrBytes *bytes, double index, double count) {
  size_t i;
  if (!scr_atomics_index(bytes, index, true, &i)) return 0;
  if (!bytes->shared) return 0;
  double limit = isnan(count) ? 0 : fmax(trunc(count), 0);
  size_t offset = (size_t)(bytes->data - bytes->shared->data) + i * 4;
  double notified = 0;
  ScrWaitBucket *bucket = scr_wait_lock(bytes->shared, offset);
  /* Waiters are woken in the order they arrived (ECMA-262 WaiterList). */
  for (ScrAtomicWaiter *waiter = bucket->waiters; waiter && notified < limit; waiter = waiter->next) {
    if (waiter->storage == bytes->shared && waiter->offset == offset && !waiter->notified) {
      waiter->notified = true;
      notified++;
      /* A blocking waiter is parked on this bucket's condition; an async
       * one is settled by its owner thread's loop, which must be woken. */
      if (waiter->async) scr_wait_async_wake(waiter->wake_fd);
    }
  }
#ifdef SCR_WAIT_THREADS
#ifdef _WIN32
  if (notified) WakeAllConditionVariable(&bucket->condition);
#else
  if (notified) pthread_cond_broadcast(&bucket->condition);
#endif
#endif
  scr_wait_unlock(bucket);
  return notified;
}

/* ── Atomics.waitAsync ───────────────────────────────────────────────
 * Lowered as two calls: scr_atomics_wait_async reports the outcome (2 =
 * pending, 1 = timed-out immediately, 0 = not equal) and scr_atomics_wait_
 * async_promise hands the waiting promise over. Nothing runs between them.
 * The registered waiter is spliced into its bucket's WaiterList, so notify
 * counts it in arrival order beside blocking waits on the same location.
 * The script thread settles it from the event-loop turn (settle), and a
 * notify from a worker thread wakes that loop through the wake pipe. */
#define SCR_WAIT_ASYNC_PENDING 2
#define SCR_WAIT_ASYNC_TIMED_OUT 1
#define SCR_WAIT_ASYNC_NOT_EQUAL 0

#if !defined(SCR_LIB)
static SCR_TL ScrPromise *scr_wait_async_promise_slot;

/* Each thread with async waiters owns one wake pipe; a notify writes to the
 * waiting thread's write end. The pipe exists only while the thread has a
 * waiter: it is closed when the last one settles and when the thread's loop
 * tears down, so a process that runs many short-lived workers does not leak
 * a pair of descriptors per worker. */
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
static SCR_TL int scr_wait_async_wake_fds[2] = {-1, -1};
#endif

static void scr_wait_async_wake_open(void) {
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  if (scr_wait_async_wake_fds[0] >= 0) return;
  int fds[2];
  if (pipe(fds) != 0) return;
  for (int i = 0; i < 2; i++) {
    (void)fcntl(fds[i], F_SETFD, FD_CLOEXEC);
    (void)fcntl(fds[i], F_SETFL, fcntl(fds[i], F_GETFL) | O_NONBLOCK);
  }
  scr_wait_async_wake_fds[0] = fds[0];
  scr_wait_async_wake_fds[1] = fds[1];
#endif
}

/* Close this thread's wake pipe. Safe once the thread has no waiter left:
 * every notify reaches the pipe through a waiter it found in a bucket list
 * under that bucket's lock, and settlement removes this thread's waiters
 * under the same locks before closing. */
static void scr_wait_async_wake_close(void) {
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  if (scr_wait_async_wake_fds[0] >= 0) (void)close(scr_wait_async_wake_fds[0]);
  if (scr_wait_async_wake_fds[1] >= 0) (void)close(scr_wait_async_wake_fds[1]);
  scr_wait_async_wake_fds[0] = -1;
  scr_wait_async_wake_fds[1] = -1;
#endif
}

/* Wake the loop that owns a waiter: a notify may have come from another
 * thread. */
void scr_wait_async_wake(int wake_fd) {
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  if (wake_fd >= 0) {
    char byte = 1;
    (void)write(wake_fd, &byte, 1);
  }
#else
  (void)wake_fd;
#endif
}

int scr_atomics_waitasync_pollfd(void) {
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  return scr_wait_async_owned == 0 ? -1 : scr_wait_async_wake_fds[0];
#else
  return -1;
#endif
}

bool scr_atomics_waitasync_pending(void) { return scr_wait_async_owned != 0; }

/* The earliest deadline among this thread's pending async waiters, or
 * INFINITY when there is none. */
double scr_atomics_waitasync_deadline(void) {
  if (scr_wait_async_owned == 0) return INFINITY;
  uint64_t owner = scr_wait_async_owner();
  double earliest = INFINITY;
  for (size_t b = 0; b < SCR_WAIT_BUCKETS; b++) {
    ScrWaitBucket *bucket = &scr_wait_buckets[b];
    scr_wait_bucket_lock(bucket);
    for (ScrAtomicWaiter *waiter = bucket->waiters; waiter; waiter = waiter->next) {
      if (waiter->async && waiter->owner == owner && waiter->deadline < earliest)
        earliest = waiter->deadline;
    }
    scr_wait_bucket_unlock(bucket);
  }
  return earliest;
}

#else
/* A library target links no promise unit and no event loop, so no
 * asynchronous waiter can exist here. */
void scr_wait_async_wake(int wake_fd) { (void)wake_fd; }
int scr_atomics_waitasync_pollfd(void) { return -1; }
bool scr_atomics_waitasync_pending(void) { return false; }
double scr_atomics_waitasync_deadline(void) { return INFINITY; }
#endif

static void scr_wait_async_refuse(void) {
  static const char message[] =
    "Atomics.waitAsync with a pending wait is not supported by this library target";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
}

double scr_atomics_wait_async(ScrBytes *bytes, double index, double expected, double timeout) {
#if !defined(SCR_LIB)
  /* A handoff the lowering never took (a build without the second call)
   * would otherwise keep its reference for the life of the program. */
  if (scr_wait_async_promise_slot) {
    scr_wait_async_hooks->release(scr_wait_async_promise_slot);
    scr_wait_async_promise_slot = NULL;
  }
#endif
  /* Node's order: the typed array kind, then shared storage, then the
   * index (V8 checks the receiver and its buffer before the index). */
  if (bytes->is_data_view || bytes->elem != SCR_BYTES_I32) {
    static const char message[] = "The typed array is not an integer typed array of the required kind";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return -1;
  }
  if (!bytes->shared) {
    static const char message[] = "[object Int32Array] is not a shared typed array.";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return -1;
  }
  double normalized = isnan(index) ? 0 : trunc(index);
  size_t i;
  if (!(normalized >= 0) || normalized >= (double)bytes->len) {
    static const char message[] = "Invalid atomic access index";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return -1;
  }
  i = (size_t)normalized;
  uint32_t bits = scr_numeric_to_u32(expected);
  int32_t compare;
  memcpy(&compare, &bits, sizeof compare);
  double duration = isnan(timeout) ? INFINITY : fmax(timeout, 0);
  int32_t *cell = (int32_t *)(bytes->data + i * 4);
  if (__atomic_load_n(cell, __ATOMIC_SEQ_CST) != compare) return SCR_WAIT_ASYNC_NOT_EQUAL;
  /* Node answers a zero timeout without a promise. Node's ToNumber on an
   * omitted timeout is undefined, which is NaN: an unbounded wait. */
  if (!(duration > 0)) return SCR_WAIT_ASYNC_TIMED_OUT;
#if defined(SCR_LIB)
  /* The pending arm needs the promise unit and the event loop the settle
   * hook runs from; a library target links neither. */
  scr_wait_async_refuse();
  return -1;
#else
  if (scr_wait_async_hooks == NULL) {
    scr_wait_async_refuse();
    return -1;
  }
  const ScrWaitAsyncHooks *hooks = scr_wait_async_hooks;
  size_t offset = (size_t)(bytes->data - bytes->shared->data) + i * 4;
  /* Node creates the result promise before it registers the waiter, and
   * creation runs the async_hooks PROMISE init callbacks, which are program
   * code. Two consequences this ordering preserves: no lock is held while a
   * hook runs (a hook may use Atomics on this very location, or block), and
   * a hook's Atomics.notify finds no waiter yet — it returns 0 and the wait
   * still expires, exactly as in Node. */
  ScrPromise *promise = hooks->create();
  if (scr_exc_pending()) {
    /* An init hook threw: the caller never receives the promise, so nothing
     * registers and the exception surfaces through the call's pending check. */
    hooks->release(promise);
    return -1;
  }
  ScrWaitBucket *bucket = scr_wait_lock(bytes->shared, offset);
  /* The promise's creation ran program code (the init hooks) above, and a
   * notifier may have stored the cell and called Atomics.notify in that
   * window; that notify found no waiter and is gone. Re-read the cell under
   * the same lock notify takes: a changed value answers not-equal (Node's
   * check at registration), while a notify from here on finds the waiter we
   * append below. Pure code under the lock — the promise is released after
   * unlocking because its destroy hooks are program code too. */
  if (__atomic_load_n(cell, __ATOMIC_SEQ_CST) != compare) {
    scr_wait_unlock(bucket);
    hooks->release(promise);
    return SCR_WAIT_ASYNC_NOT_EQUAL;
  }
  scr_wait_async_wake_open();
  ScrAtomicWaiter *waiter = scr_mem_calloc(sizeof *waiter);
  if (!waiter) scr_trap("scriptc: out of memory\n");
  waiter->storage = scr_shared_retain(bytes->shared);
  waiter->offset = offset;
  waiter->async = true;
  waiter->promise = promise;
  waiter->deadline = duration == INFINITY ? INFINITY : hooks->now_ms() + duration;
  waiter->owner = scr_wait_async_owner();
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  waiter->wake_fd = scr_wait_async_wake_fds[1];
#else
  waiter->wake_fd = -1;
#endif
  ScrAtomicWaiter **tail = &bucket->waiters;
  while (*tail) tail = &(*tail)->next;
  *tail = waiter;
  scr_wait_async_owned++;
  scr_wait_unlock(bucket);
  /* The waiter keeps its own reference and the result record takes a second
   * one, because the program may discard the record while the wait is still
   * pending. */
  scr_wait_async_promise_slot = hooks->retain(promise);
  return SCR_WAIT_ASYNC_PENDING;
#endif
}

#if !defined(SCR_LIB)
/* The promise the pending scr_atomics_wait_async registered (+1 moved into
 * the caller's record). */
ScrPromise *scr_atomics_wait_async_promise(void) {
  ScrPromise *promise = scr_wait_async_promise_slot;
  scr_wait_async_promise_slot = NULL;
  return promise;
}

/* Resolve one settled waiter on the script thread and release what it
 * kept. The string is a fresh payload; the promise's own reference is
 * dropped after the fulfillment queued its reactions. */
static void scr_wait_async_finish(ScrAtomicWaiter *waiter, bool notified) {
  scr_wait_async_hooks->fulfill(waiter->promise, notified);
  scr_wait_async_hooks->release(waiter->promise);
  scr_shared_release(waiter->storage);
  scr_mem_free(waiter);
}

/* Settle the async waiters a notify woke or a deadline passed. Called by a
 * thread's event loop each turn, before its microtask drain; only the
 * waiters that thread registered are touched. */
void scr_atomics_waitasync_settle(void) {
  if (scr_wait_async_owned == 0) {
    return;
  }
#if defined(SCR_WAIT_THREADS) && !defined(_WIN32) && !defined(__wasi__)
  if (scr_wait_async_wake_fds[0] >= 0) {
    char drained[64];
    while (read(scr_wait_async_wake_fds[0], drained, sizeof drained) > 0) {
    }
  }
#endif
  uint64_t owner = scr_wait_async_owner();
  double now = scr_wait_async_hooks->now_ms();
  for (size_t b = 0; b < SCR_WAIT_BUCKETS; b++) {
    ScrWaitBucket *bucket = &scr_wait_buckets[b];
    /* Finished waiters settle in WaiterList order, the order notify woke
     * them (and Node resolves their promises): append, never prepend, or
     * several waiters on one cell resolve their reactions in reverse. */
    ScrAtomicWaiter *finished = NULL;
    ScrAtomicWaiter **finishedTail = &finished;
    scr_wait_bucket_lock(bucket);
    ScrAtomicWaiter **slot = &bucket->waiters;
    while (*slot) {
      ScrAtomicWaiter *waiter = *slot;
      if (waiter->async && waiter->owner == owner &&
          (waiter->notified || waiter->deadline <= now)) {
        ScrAtomicWaiter *next = waiter->next;
        *slot = next;
        *finishedTail = waiter;
        finishedTail = &waiter->next;
        scr_wait_async_owned--;
      } else {
        slot = &waiter->next;
      }
    }
    *finishedTail = NULL;
    scr_wait_bucket_unlock(bucket);
    while (finished) {
      ScrAtomicWaiter *next = finished->next;
      scr_wait_async_finish(finished, finished->notified);
      finished = next;
    }
  }
  /* No waiter of this thread is left in any bucket: the next notify can no
   * longer reach this pipe, so it can close (and the next waitAsync opens a
   * fresh one). */
  if (scr_wait_async_owned == 0) scr_wait_async_wake_close();
}

/* Drop this thread's pending async waiters without settling their promises
 * (Node lets a process exit with a pending Atomics.waitAsync promise). */
void scr_atomics_waitasync_teardown(void) {
  if (scr_wait_async_owned == 0) {
    scr_wait_async_wake_close();
    return;
  }
  uint64_t owner = scr_wait_async_owner();
  for (size_t b = 0; b < SCR_WAIT_BUCKETS; b++) {
    ScrWaitBucket *bucket = &scr_wait_buckets[b];
    ScrAtomicWaiter *dropped = NULL;
    scr_wait_bucket_lock(bucket);
    ScrAtomicWaiter **slot = &bucket->waiters;
    while (*slot) {
      ScrAtomicWaiter *waiter = *slot;
      if (waiter->async && waiter->owner == owner) {
        *slot = waiter->next;
        waiter->next = dropped;
        dropped = waiter;
        scr_wait_async_owned--;
      } else {
        slot = &waiter->next;
      }
    }
    scr_wait_bucket_unlock(bucket);
    while (dropped) {
      ScrAtomicWaiter *next = dropped->next;
      scr_wait_async_hooks->release(dropped->promise);
      scr_shared_release(dropped->storage);
      scr_mem_free(dropped);
      dropped = next;
    }
  }
  scr_wait_async_wake_close();
}
#else
ScrPromise *scr_atomics_wait_async_promise(void) { return NULL; }
void scr_atomics_waitasync_settle(void) {}
void scr_atomics_waitasync_teardown(void) {}
#endif

/* V8's text for a value in the TypeErrors below: a typed array as
 * [object Int8Array] and so on, an array as [object Array], an ArrayBuffer
 * or other native object as #<Class>, an object as #<Constructor>, and
 * other values as String() gives them (undefined and null by name). */
static ScrStr *scr_atomics_value_text(const ScrDyn *value) {
  char text[64];
  int n;
  if (value->kind == SCR_DYN_BYTES) {
    if (value->v.bytes->is_data_view) n = snprintf(text, sizeof text, "#<DataView>");
    else n = snprintf(text, sizeof text, "[object %s]", scr_bytes_elem_name(value->v.bytes->elem));
  } else if (value->kind == SCR_DYN_ARR) {
    n = snprintf(text, sizeof text, "[object Array]");
  } else if (value->kind == SCR_DYN_HANDLE) {
    n = snprintf(text, sizeof text, "#<%s>", scr_dyn_handle_ops_of(value)->cls);
  } else if (value->kind == SCR_DYN_OBJ) {
    const char *name = scr_dyn_class_name(value);
    n = snprintf(text, sizeof text, "#<%s>", name ? name : "Object");
  } else if (value->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_class_name(value)) {
    const ScrStr *name = scr_dyn_typed_ref_class_name(value);
    n = snprintf(text, sizeof text, "#<%.*s>", (int)name->len, (const char *)name->data);
  } else if (value->kind == SCR_DYN_UNDEF) {
    n = snprintf(text, sizeof text, "undefined");
  } else if (value->kind == SCR_DYN_NULL) {
    n = snprintf(text, sizeof text, "null");
  } else {
    return scr_dyn_to_string(value, NULL);
  }
  return scr_str_new(text, n < (int)sizeof text ? (size_t)n : sizeof text - 1);
}

/* The integer typed array an untyped Atomics argument holds, or NULL with
 * Node's TypeError pending. `waitable` requires an Int32Array, as wait and
 * notify do. */
static ScrBytes *scr_atomics_dyn_array(const ScrDyn *value, bool waitable) {
  if (value->kind == SCR_DYN_BYTES && !value->v.bytes->is_data_view) {
    ScrBytesElem elem = value->v.bytes->elem;
    bool integer = elem == SCR_BYTES_I8 || elem == SCR_BYTES_U8 || elem == SCR_BYTES_I16 ||
      elem == SCR_BYTES_U16 || elem == SCR_BYTES_I32 || elem == SCR_BYTES_U32;
    if (waitable ? elem == SCR_BYTES_I32 : integer) return value->v.bytes;
  }
  ScrStr *shown = scr_atomics_value_text(value);
  if (!shown) return NULL;
  const char *tail = waitable ? " is not an int32 or BigInt64 typed array." : " is not an integer typed array.";
  ScrStr *parts[2] = {shown, scr_str_new(tail, strlen(tail))};
  ScrStr *message = scr_str_concat_parts(parts, 2);
  scr_str_release(parts[0]);
  scr_str_release(parts[1]);
  scr_throw_error(SCR_ERR_TYPE, message);
  return NULL;
}

double scr_atomics_op_dyn(const ScrDyn *array, double index, double value, double replacement, double operation) {
  ScrBytes *bytes = scr_atomics_dyn_array(array, false);
  return bytes ? scr_atomics_op(bytes, index, value, replacement, operation) : 0;
}

ScrStr *scr_atomics_wait_dyn(const ScrDyn *array, double index, double expected, double timeout) {
  ScrBytes *bytes = scr_atomics_dyn_array(array, true);
  return bytes ? scr_atomics_wait(bytes, index, expected, timeout) : NULL;
}

double scr_atomics_wait_async_dyn(const ScrDyn *array, double index, double expected, double timeout) {
  ScrBytes *bytes = scr_atomics_dyn_array(array, true);
  return bytes ? scr_atomics_wait_async(bytes, index, expected, timeout) : -1;
}

double scr_atomics_notify_dyn(const ScrDyn *array, double index, double count) {
  ScrBytes *bytes = scr_atomics_dyn_array(array, true);
  return bytes ? scr_atomics_notify(bytes, index, count) : 0;
}
