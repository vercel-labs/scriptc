/* A descriptor-relative operation names one entry of the directory it was
 * given. A name carrying a separator or walking up resolves through the path
 * again — openat("sub", "../outside") leaves the directory — so the call must
 * refuse it before the kernel sees it, and the refusal must not depend on the
 * entry existing outside. */
#define _GNU_SOURCE 1
#include "scr_runtime.h"

#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* A name as the runtime takes it: the length is part of the value. */
static ScrStr *name_of(const char *text) { return scr_str_new(text, strlen(text)); }

/* A temporary directory the checks work in. */
static char root[256];

static void path_of(char *out, size_t size, const char *name) {
  snprintf(out, size, "%s/%s", root, name);
}

static void make_file(const char *name) {
  char path[512];
  path_of(path, sizeof path, name);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  assert(fd >= 0);
  assert(write(fd, "x", 1) == 1);
  close(fd);
}

/* Runs `body` expecting the refusal: a zero answer with an exception pending. */
#define EXPECT_REFUSAL(body)                                                                     \
  do {                                                                                           \
    double value = (body);                                                                       \
    assert(value == 0);                                                                          \
    assert(scr_exc_pending());                                                                   \
    scr_exc_clear();                                                                             \
  } while (0)

int main(void) {
  snprintf(root, sizeof root, "/tmp/scriptc-dir-escape-%ld", (long)getpid());
  assert(mkdir(root, 0700) == 0);
  char sub[512];
  path_of(sub, sizeof sub, "sub");
  assert(mkdir(sub, 0700) == 0);
  /* The file a walk out of the directory would reach. */
  make_file("outside.txt");

  ScrStr *root_path = name_of(root);
  double dirfd = scr_fs_dir_open_nofollow(root_path);
  assert(dirfd > 0);
  ScrStr *sub_name = name_of("sub");
  double subfd = scr_fs_dir_open_child(dirfd, sub_name, O_RDONLY | O_DIRECTORY, 0);
  assert(subfd > 0);

  /* "../outside.txt" resolves one level up: opening it would hand the caller a
   * file outside the directory the descriptor names. */
  ScrStr *above = name_of("../outside.txt");
  EXPECT_REFUSAL(scr_fs_dir_open_child(subfd, above, O_RDONLY, 0));
  EXPECT_REFUSAL(scr_fs_dir_child_kind(subfd, above));

  /* A nested path reaches through another entry instead of naming one. */
  ScrStr *nested = name_of("x/../../outside.txt");
  EXPECT_REFUSAL(scr_fs_dir_open_child(subfd, nested, O_RDONLY, 0));
  EXPECT_REFUSAL(scr_fs_dir_child_kind(subfd, nested));

  /* The same name without the walk still opens: the check refuses the path,
   * not the entry. */
  ScrStr *inside = name_of("inside.txt");
  double filefd = scr_fs_dir_open_child(subfd, inside, O_RDWR | O_CREAT, 0600);
  assert(filefd > 0 && !scr_exc_pending());
  close((int)filefd);
  assert(scr_fs_dir_child_kind(subfd, inside) == 1);

  close((int)subfd);
  close((int)dirfd);
  printf("ok\n");
  return 0;
}
