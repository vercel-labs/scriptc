#define _GNU_SOURCE
/* Host-loop P2 probe: the host polls the runtime's worker wake fd and drives
 * complete turns. fs/promises runs through the raw-syscall job layer; the
 * big read leaves a due timer free to fire. */
#include <math.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

extern void hio_set_panic_sink(void (*fn)(void *, const uint8_t *, size_t, uint64_t), void *ctx);
extern int32_t hio_loop_init(void);
extern int32_t hio_loop_step(double budget_ms);
extern int32_t hio_loop_next_deadline(double *out_ms);
extern int32_t hio_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
extern int32_t hio_loop_shutdown(void);
extern void hio_io(const char *path, size_t len);
extern void hio_mkdir_symlink(const char *path, size_t len);
extern void hio_big_read(const char *path, size_t len);
extern void hio_read_fifo(const char *path, size_t len);
extern void hio_errors(const char *path, size_t len);
extern void hio_fire(const char *path, size_t len);
extern void hio_rename_call(const char *path, size_t len);
extern void hio_mutate_write(const char *path, size_t len);
extern void hio_mode_zero(const char *path, size_t len);
extern void hio_surrogate_write(const char *path, size_t len);
extern void hio_empty_mkdir(void);
extern void hio_copy_modes(const char *path, size_t len);
extern void hio_copy_large(const char *path, size_t len);
extern void hio_clone_force(const char *path, size_t len);
extern void hio_drain(void);

static void sink(void *ctx, const uint8_t *msg, size_t len, uint64_t addr) {
  (void)ctx;
  (void)addr;
  printf("SINK:%.*s", (int)len, (const char *)msg);
}

static int drive(void) {
  for (int i = 0; i < 100000; i++) {
    int32_t st = hio_loop_step(-1);
    if (st < 0) return st;
    hio_drain();
    size_t nfds = 0;
    int32_t raw[8];
    if (hio_loop_poll_fds(raw, 8, &nfds) < 0) return -20;
    double dl = -1;
    if (hio_loop_next_deadline(&dl) < 0) return -21;
    if (st == 0 && dl < 0 && nfds == 0) return 0;
    struct pollfd pfds[8];
    size_t n = nfds < 8 ? nfds : 8;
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

int main(void) {
  char template[] = "/tmp/scriptc-hio-XXXXXX";
  char *dir = mkdtemp(template);
  if (dir == NULL) return 1;
  hio_set_panic_sink(sink, NULL);
  if (hio_loop_init() < 0) return 2;
  hio_io(dir, strlen(dir));
  if (drive() != 0) return 3;
  char target[512];
  char link[512];
  snprintf(target, sizeof target, "%s/target", dir);
  snprintf(link, sizeof link, "%s/link", dir);
  if (mkdir(target, 0777) != 0) return 17;
  if (symlink(target, link) != 0) return 18;
  hio_mkdir_symlink(link, strlen(link));
  if (drive() != 0) return 19;
  if (unlink(link) != 0) return 20;
  if (rmdir(target) != 0) return 21;
  hio_big_read(dir, strlen(dir));
  if (drive() != 0) return 4;
  hio_errors(dir, strlen(dir));
  if (drive() != 0) return 10;
  hio_mode_zero(dir, strlen(dir));
  if (drive() != 0) return 22;
  hio_surrogate_write(dir, strlen(dir));
  if (drive() != 0) return 29;
  hio_empty_mkdir();
  if (drive() != 0) return 23;
  hio_copy_modes(dir, strlen(dir));
  if (drive() != 0) return 24;
  hio_copy_large(dir, strlen(dir));
  if (drive() != 0) return 25;
  /* FICLONE_FORCE needs a filesystem that refuses reflinks to observe the
   * rejection. tmpfs serves that on Linux; hosts without /dev/shm (macOS)
   * skip the case instead of failing the probe. */
  char shm_template[] = "/dev/shm/scriptc-hio-clone-XXXXXX";
  char *shm = mkdtemp(shm_template);
  if (shm == NULL) {
    printf("clone-force:skip\n");
  } else {
    hio_clone_force(shm, strlen(shm));
    if (drive() != 0) return 27;
    if (rmdir(shm) != 0) return 28;
  }
  char fifo[512];
  snprintf(fifo, sizeof fifo, "%s/fifo", dir);
  if (mkfifo(fifo, 0666) != 0) return 6;
  hio_read_fifo(fifo, strlen(fifo));
  (void)hio_loop_step(-1);
  usleep(10000);
  (void)hio_loop_step(-1);
  hio_drain();
  int wfd = open(fifo, O_WRONLY | O_NOFOLLOW);
  if (wfd < 0) return 7;
  if (write(wfd, "x", 1) != 1) return 8;
  close(wfd);
  if (drive() != 0) return 9;
  unlink(fifo);
  /* Shutdown with jobs still in flight, then reopen and run again. */
  char fire_template[] = "/tmp/scriptc-hio-fire-XXXXXX";
  char *fire_dir = mkdtemp(fire_template);
  if (fire_dir == NULL) return 14;
  hio_fire(fire_dir, strlen(fire_dir));
  if (hio_loop_shutdown() != 0) return 11;
  if (hio_loop_init() < 0) return 12;
  hio_io(dir, strlen(dir));
  if (drive() != 0) return 13;
  hio_rename_call(dir, strlen(dir));
  if (drive() != 0) return 15;
  hio_mutate_write(dir, strlen(dir));
  if (drive() != 0) return 16;
  if (hio_loop_shutdown() != 0) return 5;
  (void)rmdir(dir);
  printf("done\n");
  return 0;
}
