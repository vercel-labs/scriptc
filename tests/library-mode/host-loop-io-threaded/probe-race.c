#define _GNU_SOURCE
/* Owner-registration vs last-owner pool join: several thread-instanced
 * instances start and stop repeatedly, so one thread's final shutdown can
 * race another thread's loop_init and first job submission. */
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern int32_t hio_loop_init(void);
extern int32_t hio_loop_step(double budget_ms);
extern int32_t hio_loop_next_deadline(double *out_ms);
extern int32_t hio_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hio_loop_shutdown(void);
extern void hio_one(const char *path, size_t len);

enum { RACE_THREADS = 6, RACE_ROUNDS = 120 };

static int drive(void) {
  for (int i = 0; i < 20000; i++) {
    int32_t st = hio_loop_step(-1);
    if (st < 0) return st;
    size_t nfds = 0;
    int32_t raw[4];
    if (hio_loop_poll_fds(raw, 4, &nfds) < 0) return -20;
    double dl = -1;
    if (hio_loop_next_deadline(&dl) < 0) return -21;
    if (st == 0 && dl < 0 && nfds == 0) return 0;
    struct pollfd pfds[4];
    size_t n = nfds < 4 ? nfds : 4;
    for (size_t k = 0; k < n; k++) {
      pfds[k].fd = raw[k];
      pfds[k].events = POLLIN;
      pfds[k].revents = 0;
    }
    int timeout = dl < 0 ? -1 : (dl > 2147483647.0 ? 2147483647 : (int)(dl + 0.999));
    (void)poll(pfds, n, timeout);
  }
  return -30;
}

typedef struct {
  char dir[256];
  int status;
} Ctx;

static void *worker(void *payload) {
  Ctx *ctx = payload;
  for (int round = 0; round < RACE_ROUNDS; round++) {
    if (hio_loop_init() < 0) {
      ctx->status = 1;
      return NULL;
    }
    hio_one(ctx->dir, strlen(ctx->dir));
    int st = drive();
    if (st != 0) {
      ctx->status = 2;
      return NULL;
    }
    if (hio_loop_shutdown() != 0) {
      ctx->status = 3;
      return NULL;
    }
  }
  return NULL;
}

/* The test gives each run a private TMPDIR so a planted path and the
 * probe's own directories stay inside one directory the test owns. */
static const char *probe_tmpdir(void) {
  const char *tmp = getenv("TMPDIR");
  return tmp != NULL && tmp[0] != '\0' ? tmp : "/tmp";
}

int main(void) {
  Ctx ctx[RACE_THREADS];
  pthread_t threads[RACE_THREADS];
  for (int i = 0; i < RACE_THREADS; i++) {
    memset(&ctx[i], 0, sizeof ctx[i]);
    /* A private 0700 directory per thread: a fixed name would let another
     * local user plant a symlink the worker's write follows. */
    char template[512];
    snprintf(template, sizeof template, "%s/scriptc-race-%d-XXXXXX", probe_tmpdir(), i);
    char *dir = mkdtemp(template);
    if (dir == NULL) return 1;
    snprintf(ctx[i].dir, sizeof ctx[i].dir, "%s", dir);
    if (pthread_create(&threads[i], NULL, worker, &ctx[i]) != 0) return 1;
  }
  int ok = 1;
  for (int i = 0; i < RACE_THREADS; i++) {
    pthread_join(threads[i], NULL);
    if (ctx[i].status != 0) ok = 0;
    rmdir(ctx[i].dir);
  }
  for (int i = 0; i < RACE_THREADS; i++) printf("t%d:%d\n", i, ctx[i].status);
  printf("%s\n", ok ? "done" : "FAILED");
  return ok ? 0 : 1;
}
