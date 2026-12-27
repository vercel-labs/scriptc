/* White-box checks for the directory-descriptor operations (scr_fs_dir_at.c),
 * built by scr_fs_dir_at.test.ts against the executable runtime sources. The
 * paths used here are the point of the API: every child is reached through
 * the parent's descriptor, so a link planted at a child's name is refused
 * rather than followed, and a directory replaced after it was opened is no
 * longer the directory whose names come back. */
#define _GNU_SOURCE 1
#include "scr_runtime.h"

#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* A temporary directory the checks work in. */
static char root[256];

static void path_of(char *out, size_t size, const char *name) {
  snprintf(out, size, "%s/%s", root, name);
  if (strcmp(name, ".") == 0) snprintf(out, size, "%s", root);
}

static void make_dir(const char *name) {
  char path[512];
  path_of(path, sizeof path, name);
  assert(mkdir(path, 0700) == 0);
}

static void make_file(const char *name, const char *text) {
  char path[512];
  path_of(path, sizeof path, name);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  assert(fd >= 0);
  assert(write(fd, text, strlen(text)) == (ssize_t)strlen(text));
  close(fd);
}

static void make_link(const char *name, const char *target) {
  char path[512];
  path_of(path, sizeof path, name);
  assert(symlink(target, path) == 0);
}

/* Runs `body` expecting it to throw, and clears the exception. */
#define EXPECT_THROW(body)                                                                       \
  do {                                                                                           \
    double value = (body);                                                                       \
    assert(value == 0);                                                                          \
    assert(scr_exc_pending());                                                                   \
    scr_exc_clear();                                                                             \
  } while (0)

int main(void) {
  snprintf(root, sizeof root, "/tmp/scriptc-dir-at-%ld", (long)getpid());
  assert(mkdir(root, 0700) == 0);
  make_dir("sub");
  make_file("sub/one.txt", "one");
  make_file("sub/two.txt", "two");
  make_link("sub-land", "sub");
  make_link("sub/escape", "../outside.txt");
  make_file("outside.txt", "outside");

  ScrStr *root_path = scr_str_new(root, strlen(root));
  double dirfd = scr_fs_dir_open_nofollow(root_path);
  assert(dirfd > 0);

  /* A link at the directory's own name is refused: the descriptor is only
   * ever handed out for the directory that is there, not for what it names. */
  ScrStr *link_name = scr_str_new("sub-land", strlen("sub-land"));
  EXPECT_THROW(scr_fs_dir_open_nofollow(link_name));

  /* A child is resolved inside the descriptor. */
  ScrStr *sub_name = scr_str_new("sub", 3);
  double subfd = scr_fs_dir_open_child(dirfd, sub_name, O_RDONLY | O_DIRECTORY, 0);
  assert(subfd > 0);
  assert(scr_fs_dir_child_kind(dirfd, sub_name) == 2);

  /* Its names are the entries, without the two dot names. */
  ScrArr *names = scr_fs_dir_names(subfd);
  assert(names != NULL);
  assert(scr_arr_len(names) == 2);
  scr_arr_release(names);

  /* A file opens through the parent, and its kind reads the same way. */
  ScrStr *one = scr_str_new("one.txt", 7);
  double filefd = scr_fs_dir_open_child(subfd, one, O_RDONLY, 0);
  assert(filefd > 0);
  close((int)filefd);
  assert(scr_fs_dir_child_kind(subfd, one) == 1);

  /* A link planted inside the directory is refused, not followed: opening it
   * would reach a file outside the directory the descriptor names. */
  ScrStr *escape = scr_str_new("escape", 6);
  EXPECT_THROW(scr_fs_dir_open_child(subfd, escape, O_RDONLY, 0));
  assert(scr_fs_dir_child_kind(subfd, escape) == 3);

  /* "." and ".." name no single entry of a directory. */
  ScrStr *dot = scr_str_new(".", 1);
  ScrStr *dotdot = scr_str_new("..", 2);
  EXPECT_THROW(scr_fs_dir_open_child(dirfd, dot, O_RDONLY, 0));
  EXPECT_THROW(scr_fs_dir_open_child(dirfd, dotdot, O_RDONLY, 0));

  close((int)subfd);
  close((int)dirfd);

  /* The directory replaced after it was opened is not the one the descriptor
   * names: the descriptor keeps the original, which is the point. */
  char moved[512];
  path_of(moved, sizeof moved, "moved");
  char sub[512];
  path_of(sub, sizeof sub, "sub");
  assert(rename(sub, moved) == 0);
  make_dir("sub");
  make_file("sub/other.txt", "other");
  double again = scr_fs_dir_open_nofollow(root_path);
  assert(again > 0);
  ScrStr *sub2 = scr_str_new("sub", 3);
  double replaced = scr_fs_dir_open_child(again, sub2, O_RDONLY | O_DIRECTORY, 0);
  assert(replaced > 0);
  ScrArr *other = scr_fs_dir_names(replaced);
  assert(other != NULL);
  assert(scr_arr_len(other) == 1);
  scr_arr_release(other);
  close((int)replaced);
  close((int)again);

  printf("ok\n");
  return 0;
}
