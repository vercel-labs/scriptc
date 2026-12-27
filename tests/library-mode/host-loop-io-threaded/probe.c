#define _GNU_SOURCE
/* Two embedder threads, each with its own thread-instanced loop. Thread B is
 * mid-operation when Thread A shuts down; A must drain only its own work and
 * must not join the shared pool out from under B. */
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
extern void hio_io(const char *path, size_t len);
extern void hio_big_read(const char *path, size_t len);

typedef struct {
  char dir[256];
  int shutdown_early;
  int status;
} Ctx;

static int drive(void) {
  for (int i = 0; i < 200000; i++) {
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

static void *worker(void *payload) {
  Ctx *ctx = payload;
  if (hio_loop_init() < 0) {
    ctx->status = 1;
    return NULL;
  }
  hio_io(ctx->dir, strlen(ctx->dir));
  if (drive() != 0) {
    ctx->status = 2;
    return NULL;
  }
  if (ctx->shutdown_early) {
    if (hio_loop_shutdown() != 0) ctx->status = 3;
    return NULL;
  }
  hio_big_read(ctx->dir, strlen(ctx->dir));
  if (drive() != 0) ctx->status = 4;
  if (hio_loop_shutdown() != 0) ctx->status = 5;
  return NULL;
}

/* The test gives each run a private TMPDIR so a planted path and the
 * probe's own directories stay inside one directory the test owns. */
static const char *probe_tmpdir(void) {
  const char *tmp = getenv("TMPDIR");
  return tmp != NULL && tmp[0] != '\0' ? tmp : "/tmp";
}

int main(void) {
  Ctx a, b;
  memset(&a, 0, sizeof a);
  memset(&b, 0, sizeof b);
  /* mkdtemp creates a private 0700 directory per run: a fixed name under
   * the temporary directory lets another local user plant a symlink that
   * this probe's writes would follow. */
  char a_template[512];
  char b_template[512];
  snprintf(a_template, sizeof a_template, "%s/scriptc-ht-a-XXXXXX", probe_tmpdir());
  snprintf(b_template, sizeof b_template, "%s/scriptc-ht-b-XXXXXX", probe_tmpdir());
  char *a_dir = mkdtemp(a_template);
  char *b_dir = mkdtemp(b_template);
  if (a_dir == NULL || b_dir == NULL) return 1;
  snprintf(a.dir, sizeof a.dir, "%s", a_dir);
  snprintf(b.dir, sizeof b.dir, "%s", b_dir);
  a.shutdown_early = 1; /* A finishes early and shuts its instance down */
  pthread_t ta, tb;
  pthread_create(&tb, NULL, worker, &b); /* B starts first and stays busy */
  usleep(2000);
  pthread_create(&ta, NULL, worker, &a);
  pthread_join(ta, NULL);
  pthread_join(tb, NULL);
  int ok = a.status == 0 && b.status == 0;
  /* B's instance completed its big read; its directory is empty again. */
  printf("a:%d\nb:%d\n%s\n", a.status, b.status, ok ? "done" : "FAILED");
  rmdir(a.dir);
  rmdir(b.dir);
  return ok ? 0 : 1;
}
