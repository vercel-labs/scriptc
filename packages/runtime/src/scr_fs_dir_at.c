/* scriptc runtime — directory-descriptor relative filesystem operations.
 *
 * The node:fs surface reaches a path by name, and a name can be swapped for a
 * link between the check that approved it and the call that uses it. These
 * entry points take the descriptor instead: once a directory is opened
 * without following a link at its own name, every child is opened, listed and
 * typed relative to that descriptor with O_NOFOLLOW, so nothing below it is
 * resolved through the path again.
 *
 * Windows has no openat, so the entry points there answer with Node's ENOSYS
 * error shape and the caller falls back to the path it used before. */

/* O_DIRECTORY, O_NOFOLLOW, openat and fstatat are POSIX.1-2008 extensions a
 * glibc host hides behind _GNU_SOURCE, which every header below must see. */
#ifndef _WIN32
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#endif

#include "scr_fs_dir_at.h"

#ifndef _WIN32

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* One component's name, as a string: never empty, never a directory walk, and
 * never carrying a separator. openat resolves a name with a slash component by
 * component, so "../outside" or "sub/../../x" leaves the directory the
 * descriptor names, which is what taking the descriptor was meant to prevent. */
static bool scr_fs_dir_name_ok(const ScrStr *name, const char *what) {
  if (!scr_fs_path_ok(name, what)) return false;
  const char *text = name->data;
  for (size_t i = 0; i < name->len; i++) {
    if (text[i] != '/') continue;
    static const char message[] =
        "The \"path\" argument must name one entry of the directory, without a separator";
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_INVALID_ARG_VALUE");
    return false;
  }
  if (name->len == 0 || (name->len == 1 && text[0] == '.') ||
      (name->len == 2 && text[0] == '.' && text[1] == '.')) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, "The \"path\" argument must name one entry, not \"\" , \".\" or \"..\"", 74, "ERR_INVALID_ARG_VALUE");
    return false;
  }
  return true;
}

double scr_fs_dir_open_nofollow(ScrStr *path) {
  if (!scr_fs_path_ok(path, "path")) return 0;
  int fd = open(path->data, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) {
    scr_fs_throw_errno_exception(errno, "open", path);
    return 0;
  }
  return (double)fd;
}

double scr_fs_dir_open_child(double dirfd, ScrStr *name, double flags, double mode) {
  if (!scr_fs_dir_name_ok(name, "path")) return 0;
  double parsed_flags;
  if (!scr_fs_flags_number_valid(flags, &parsed_flags)) return 0;
  double parsed_mode;
  if (!scr_fs_mode_number_valid(mode, "mode", &parsed_mode)) return 0;
  if (!(dirfd >= 0) || dirfd != (double)(int)dirfd) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, "The \"dir\" argument must be an open directory descriptor", 53, "ERR_INVALID_ARG_VALUE");
    return 0;
  }
  int fd = openat((int)dirfd, name->data, (int)parsed_flags | O_NOFOLLOW | O_CLOEXEC,
                  (mode_t)parsed_mode);
  if (fd < 0) {
    scr_fs_throw_errno_exception(errno, "open", name);
    return 0;
  }
  return (double)fd;
}

ScrArr *scr_fs_dir_names(double dirfd) {
  if (!(dirfd >= 0) || dirfd != (double)(int)dirfd) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, "The \"dir\" argument must be an open directory descriptor", 53, "ERR_INVALID_ARG_VALUE");
    return NULL;
  }
  /* fdopendir owns the descriptor it is given, so it gets a duplicate and the
   * caller keeps the one it verified. */
  int fd = dup((int)dirfd);
  if (fd < 0) {
    scr_throw_error_msg_code(SCR_ERR_ERROR, "The directory could not be read", 28, "EBADF");
    return NULL;
  }
  DIR *dir = fdopendir(fd);
  if (dir == NULL) {
    int error = errno;
    close(fd);
    scr_throw_error_msg_code(SCR_ERR_ERROR, "The directory could not be read", 31, "EBADF");
    (void)error;
    return NULL;
  }
  ScrArr *names = scr_arr_new(SCR_ELEM_STR, 0);
  struct dirent *entry;
  while ((entry = readdir(dir)) != NULL) {
    const char *text = entry->d_name;
    if (text[0] == '.' && (text[1] == 0 || (text[1] == '.' && text[2] == 0))) continue;
    ScrStr *name = scr_str_new(text, strlen(text));
    scr_arr_push_ref(names, name);
  }
  closedir(dir);
  return names;
}

double scr_fs_dir_child_kind(double dirfd, ScrStr *name) {
  if (!scr_fs_dir_name_ok(name, "path")) return 0;
  if (!(dirfd >= 0) || dirfd != (double)(int)dirfd) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, "The \"dir\" argument must be an open directory descriptor", 53, "ERR_INVALID_ARG_VALUE");
    return 0;
  }
  struct stat info;
  if (fstatat((int)dirfd, name->data, &info, AT_SYMLINK_NOFOLLOW) != 0) {
    scr_fs_throw_errno_exception(errno, "stat", name);
    return 0;
  }
  if (S_ISLNK(info.st_mode)) return 3;
  if (S_ISDIR(info.st_mode)) return 2;
  if (S_ISREG(info.st_mode)) return 1;
  return 0;
}

#else

double scr_fs_dir_open_nofollow(ScrStr *path) {
  (void)path;
  scr_throw_error_msg_code(SCR_ERR_ERROR, "A directory descriptor is not available on this platform", 53, "ENOSYS");
  return 0;
}

double scr_fs_dir_open_child(double dirfd, ScrStr *name, double flags, double mode) {
  (void)dirfd;
  (void)name;
  (void)flags;
  (void)mode;
  scr_throw_error_msg_code(SCR_ERR_ERROR, "A directory descriptor is not available on this platform", 53, "ENOSYS");
  return 0;
}

ScrArr *scr_fs_dir_names(double dirfd) {
  (void)dirfd;
  scr_throw_error_msg_code(SCR_ERR_ERROR, "A directory descriptor is not available on this platform", 53, "ENOSYS");
  return NULL;
}

double scr_fs_dir_child_kind(double dirfd, ScrStr *name) {
  (void)dirfd;
  (void)name;
  scr_throw_error_msg_code(SCR_ERR_ERROR, "A directory descriptor is not available on this platform", 53, "ENOSYS");
  return 0;
}

#endif
