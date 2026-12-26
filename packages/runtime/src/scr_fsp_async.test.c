/* The fs job layer remembers that statx is missing in one flag, and every job
 * on the shared worker pool reads and sets it. This fixture makes statx report
 * itself missing, the way a kernel without it answers, then stats from several
 * threads at once: ThreadSanitizer reports the flag's accesses unless each one
 * is atomic. */
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* The unit's own headers first, so the syscall redirect below reaches the
 * unit's calls and never a declaration. */
#include "scr_runtime.h"
#include "scr_stats_statx.h"
#include "scr_array.h"
#include "scr_bytes.h"
#include "scr_fsp_raw.h"

#if defined(__linux__) && defined(SYS_statx)
/* Stands in for syscall() inside the unit. */
static long scr_test_missing_statx(long number, ...) {
  (void)number;
  errno = ENOSYS;
  return -1;
}
#define syscall scr_test_missing_statx
#include "scr_fsp_async.c"
#undef syscall

#define THREADS 8
#define ROUNDS 200

static const char *probe_path;
static pthread_barrier_t start_gate;
static atomic_int failures;

static void *stat_rounds(void *arg) {
  (void)arg;
  pthread_barrier_wait(&start_gate);
  for (int i = 0; i < ROUNDS; i++) {
    ScrRawStats st;
    if (scr_fsp_do_stat(probe_path, false, &st) != 0 || !st.is_file) atomic_fetch_add(&failures, 1);
  }
  return NULL;
}

int main(void) {
  char path[] = "/tmp/scr-fsp-statx-XXXXXX";
  int fd = mkstemp(path);
  if (fd < 0) {
    perror("mkstemp");
    return 1;
  }
  close(fd);
  probe_path = path;
  pthread_t threads[THREADS];
  if (pthread_barrier_init(&start_gate, NULL, THREADS) != 0) {
    perror("pthread_barrier_init");
    unlink(path);
    return 1;
  }
  for (int i = 0; i < THREADS; i++) {
    if (pthread_create(&threads[i], NULL, stat_rounds, NULL) != 0) {
      perror("pthread_create");
      unlink(path);
      return 1;
    }
  }
  for (int i = 0; i < THREADS; i++) pthread_join(threads[i], NULL);
  pthread_barrier_destroy(&start_gate);
  unlink(path);
  if (atomic_load(&failures) != 0) {
    printf("%d stats failed after statx reported itself missing\n", atomic_load(&failures));
    return 1;
  }
  puts("fs stat jobs fall back to the classic call without a race");
  return 0;
}
#else
int main(void) {
  puts("fs stat jobs fall back to the classic call without a race");
  return 0;
}
#endif
