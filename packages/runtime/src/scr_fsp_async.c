/* Off-thread fs/promises: the raw-syscall job layer.
 *
 * Every admitted operation runs in three strictly separated phases over the
 * shared worker pool (scr_work_submit):
 *
 *   submit (loop thread): validate arguments (the sync helpers' throwing
 *     path), copy every path and write payload into plain malloc storage,
 *     allocate the pending promise, and enqueue the job.
 *   work (worker thread): raw OS syscalls and stdlib malloc only. It never
 *     touches an RC object, the runtime allocator, the exception cell,
 *     scr_trap, or any TLS runtime state.
 *   after/destroy (loop thread): materialize ScrStr/ScrBytes/ScrStats/ScrArr
 *     from the plain outputs, settle the promise (success or the exact
 *     Node-shaped error), and release everything.
 *
 * Linked only when the program reaches an fsp.* call (features.fspAsync), in
 * executables and host-loop libraries alike; default libraries and
 * fsp-free programs link nothing of it. */
#include "scr_runtime.h"

#if !defined(SCR_LIB) || defined(SCR_HOST_LOOP)
/* The unit is compiled only for programs/archives that select it. */

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#include <direct.h>
#include <fcntl.h>
#include <io.h>
#include <sys/stat.h>
#include <sys/types.h>
#else
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#endif

#include "scr_array.h"
#include "scr_bytes.h"
#include "scr_fsp_raw.h"

typedef enum {
  SCR_FSP_READ_FILE,
  SCR_FSP_WRITE_FILE,
  SCR_FSP_STAT,
  SCR_FSP_READDIR,
  SCR_FSP_MKDIR,
  SCR_FSP_UNLINK_RMDIR,
  SCR_FSP_RM,
  SCR_FSP_RENAME,
  SCR_FSP_COPYFILE,
  SCR_FSP_ACCESS,
  SCR_FSP_REALPATH,
} ScrFspJobKind;

enum { SCR_FSP_READ_UTF8 = 0, SCR_FSP_READ_BYTES = 1, SCR_FSP_READ_ENCODED = 2 };
enum { SCR_FSP_ERRNO = 0, SCR_FSP_ERR_EISDIR = 2, SCR_FSP_ERR_SUPPRESSED = 3 };

typedef struct ScrFspJob {
  ScrFspJobKind kind;
  /* Loop-thread-only RC handles (never read by the worker): */
  ScrPromise *promise;
  ScrStr *path1_str;
  ScrStr *path2_str;
  ScrStr *encoding_str;
  const char *entry_name; /* export name for a validation trap message */
  /* Plain C inputs: */
  char *path1;
  size_t path1_len;
  char *path2;
  size_t path2_len;
  uint8_t *in_bytes;
  size_t in_len;
  int oflags;
  uint32_t mode;
  uint8_t sub_mode;
  int max_retries;
  int retry_delay_ms;
  /* Plain C outputs: */
  int err;
  const char *err_syscall;
  uint8_t err_kind;
  char *err_path;
  uint8_t *out_bytes;
  size_t out_len;
  ScrRawStats out_stat;
  ScrRawDirEntry *out_entries;
  size_t out_count;
} ScrFspJob;

static char *scr_fsp_copy_path(const ScrStr *path, size_t *out_len) {
  char *copy = malloc(path->len + 1);
  if (copy == NULL) scr_trap("scriptc: out of memory\n");
  memcpy(copy, path->data, path->len);
  copy[path->len] = '\0';
  if (out_len != NULL) *out_len = path->len;
  return copy;
}

static ScrFspJob *scr_fsp_job_new(ScrFspJobKind kind, ScrStr *path1, const char *entry) {
  ScrFspJob *job = calloc(1, sizeof *job);
  if (job == NULL) scr_trap("scriptc: out of memory\n");
  job->kind = kind;
  job->entry_name = entry;
  job->path1_str = scr_str_retain(path1);
  job->path1 = scr_fsp_copy_path(path1, &job->path1_len);
  job->promise = scr_promise_new();
  return job;
}

#if defined(_WIN32)
static int scr_fsp_raw_open(const char *path, int flags, int mode) {
  return _open(path, flags | _O_BINARY, mode);
}
#define scr_fsp_close _close
#else
static int scr_fsp_raw_open(const char *path, int flags, int mode) {
  return open(path, flags | O_CLOEXEC, (mode_t)mode);
}
#define scr_fsp_close close
#endif

static int scr_fsp_read_all(const char *path, uint8_t **out, size_t *out_len) {
  int fd = scr_fsp_raw_open(path, O_RDONLY, 0);
  if (fd < 0) return errno == 0 ? EIO : errno;
  size_t cap = 65536, len = 0;
  uint8_t *buf = malloc(cap);
  if (buf == NULL) {
    scr_fsp_close(fd);
    return ENOMEM;
  }
  for (;;) {
    if (len == cap) {
      uint8_t *grown = realloc(buf, cap * 2);
      if (grown == NULL) {
        free(buf);
        scr_fsp_close(fd);
        return ENOMEM;
      }
      buf = grown;
      cap *= 2;
    }
#if defined(_WIN32)
    int n = _read(fd, buf + len, (unsigned)(cap - len));
#else
    ssize_t n = read(fd, buf + len, cap - len);
#endif
    if (n < 0) {
      int e = errno;
      if (e == EINTR) continue;
      free(buf);
      scr_fsp_close(fd);
      return e;
    }
    if (n == 0) break;
    len += (size_t)n;
  }
  scr_fsp_close(fd);
  *out = buf;
  *out_len = len;
  return 0;
}

static int scr_fsp_write_all(const char *path, const uint8_t *data, size_t len, int flags,
                             int mode) {
  int fd = scr_fsp_raw_open(path, flags, mode);
  if (fd < 0) return errno == 0 ? EIO : errno;
  size_t off = 0;
  while (off < len) {
#if defined(_WIN32)
    int n = _write(fd, data + off, (unsigned)(len - off));
#else
    ssize_t n = write(fd, data + off, len - off);
#endif
    if (n < 0) {
      int e = errno;
      if (e == EINTR) continue;
      scr_fsp_close(fd);
      return e;
    }
    off += (size_t)n;
  }
  scr_fsp_close(fd);
  return 0;
}

#if defined(_WIN32)
static int scr_fsp_do_stat(const char *path, bool no_follow, ScrRawStats *out) {
  struct _stat64 st;
  (void)no_follow;
  if (_stat64(path, &st) != 0) return errno == 0 ? EIO : errno;
  memset(out, 0, sizeof *out);
  out->is_file = (st.st_mode & _S_IFREG) != 0;
  out->is_dir = (st.st_mode & _S_IFDIR) != 0;
  out->fields[SCR_RAW_STATS_DEV] = (uint64_t)st.st_dev;
  out->fields[SCR_RAW_STATS_MODE] = (uint64_t)st.st_mode;
  out->fields[SCR_RAW_STATS_NLINK] = (uint64_t)st.st_nlink;
  out->fields[SCR_RAW_STATS_UID] = (uint64_t)st.st_uid;
  out->fields[SCR_RAW_STATS_GID] = (uint64_t)st.st_gid;
  out->fields[SCR_RAW_STATS_RDEV] = (uint64_t)st.st_rdev;
  out->fields[SCR_RAW_STATS_BLKSIZE] = 4096;
  out->fields[SCR_RAW_STATS_INO] = (uint64_t)st.st_ino;
  out->fields[SCR_RAW_STATS_SIZE] = (uint64_t)st.st_size;
  out->fields[SCR_RAW_STATS_BLOCKS] = 0;
  out->sec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atime;
  out->sec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtime;
  out->sec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctime;
  out->sec[SCR_RAW_STATS_BIRTHTIME] = 0;
  return 0;
}
#else
static int scr_fsp_do_stat(const char *path, bool no_follow, ScrRawStats *out) {
  struct stat st;
  int rc = no_follow ? lstat(path, &st) : stat(path, &st);
  if (rc != 0) return errno == 0 ? EIO : errno;
  memset(out, 0, sizeof *out);
  out->is_file = S_ISREG(st.st_mode);
  out->is_dir = S_ISDIR(st.st_mode);
  out->is_symlink = S_ISLNK(st.st_mode);
  out->fields[SCR_RAW_STATS_DEV] = (uint64_t)st.st_dev;
  out->fields[SCR_RAW_STATS_MODE] = (uint64_t)st.st_mode;
  out->fields[SCR_RAW_STATS_NLINK] = (uint64_t)st.st_nlink;
  out->fields[SCR_RAW_STATS_UID] = (uint64_t)st.st_uid;
  out->fields[SCR_RAW_STATS_GID] = (uint64_t)st.st_gid;
  out->fields[SCR_RAW_STATS_RDEV] = (uint64_t)st.st_rdev;
  out->fields[SCR_RAW_STATS_BLKSIZE] = (uint64_t)st.st_blksize;
  out->fields[SCR_RAW_STATS_INO] = (uint64_t)st.st_ino;
  out->fields[SCR_RAW_STATS_SIZE] = (uint64_t)st.st_size;
  out->fields[SCR_RAW_STATS_BLOCKS] = (uint64_t)st.st_blocks;
#if defined(__APPLE__)
  out->sec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atimespec.tv_sec;
  out->nsec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atimespec.tv_nsec;
  out->sec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtimespec.tv_sec;
  out->nsec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtimespec.tv_nsec;
  out->sec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctimespec.tv_sec;
  out->nsec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctimespec.tv_nsec;
#else
  out->sec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atim.tv_sec;
  out->nsec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atim.tv_nsec;
  out->sec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtim.tv_sec;
  out->nsec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtim.tv_nsec;
  out->sec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctim.tv_sec;
  out->nsec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctim.tv_nsec;
#endif
  return 0;
}
#endif

static int scr_fsp_mkdir_one(const char *path, int mode) {
#if defined(_WIN32)
  (void)mode;
  if (_mkdir(path) != 0) return errno == 0 ? EIO : errno;
#else
  if (mkdir(path, (mode_t)mode) != 0) return errno == 0 ? EIO : errno;
#endif
  return 0;
}

static int scr_fsp_mkdir_recursive_raw(const char *path, int mode) {
  char *copy = malloc(strlen(path) + 1);
  if (copy == NULL) return ENOMEM;
  strcpy(copy, path);
  for (char *p = copy + 1; *p != '\0'; p++) {
    if (*p != '/' && *p != '\\') continue;
    char saved = *p;
    *p = '\0';
    int e = scr_fsp_mkdir_one(copy, mode);
    *p = saved;
    if (e != 0 && e != EEXIST) {
      free(copy);
      return e;
    }
  }
  int e = scr_fsp_mkdir_one(copy, mode);
  if (e == EEXIST) {
    /* Node's recursive mkdir resolves when the directory already exists;
     * an existing non-directory at the path still reports EEXIST. */
    ScrRawStats st;
    if (scr_fsp_do_stat(copy, true, &st) == 0 && st.is_dir) e = 0;
  }
  free(copy);
  return e;
}

static int scr_fsp_rm_recursive(const char *path, bool force) {
  ScrRawStats st;
  int e = scr_fsp_do_stat(path, true, &st);
  if (e != 0) return (force && e == ENOENT) ? 0 : e;
  if (!st.is_dir) {
#if defined(_WIN32)
    if (_unlink(path) != 0) return errno == 0 ? EIO : errno;
#else
    if (unlink(path) != 0) return errno == 0 ? EIO : errno;
#endif
    return 0;
  }
#if defined(_WIN32)
  {
    size_t need = strlen(path) + 3;
    char *pattern = malloc(need);
    if (pattern == NULL) return ENOMEM;
    snprintf(pattern, need, "%s/*", path);
    struct _finddata_t data;
    intptr_t handle = _findfirst(pattern, &data);
    free(pattern);
    if (handle != -1) {
      do {
        if (strcmp(data.name, ".") == 0 || strcmp(data.name, "..") == 0) continue;
        size_t child_need = strlen(path) + 1 + strlen(data.name) + 1;
        char *child = malloc(child_need);
        if (child == NULL) {
          _findclose(handle);
          return ENOMEM;
        }
        snprintf(child, child_need, "%s/%s", path, data.name);
        int de = scr_fsp_rm_recursive(child, force);
        free(child);
        if (de != 0 && !(force && de == ENOENT)) {
          _findclose(handle);
          return de;
        }
      } while (_findnext(handle, &data) == 0);
      _findclose(handle);
    }
  }
  if (_rmdir(path) != 0) return errno == 0 ? EIO : errno;
#else
  DIR *dir = opendir(path);
  if (dir == NULL) return errno == 0 ? EIO : errno;
  struct dirent *entry;
  while ((entry = readdir(dir)) != NULL) {
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) continue;
    size_t need = strlen(path) + 1 + strlen(entry->d_name) + 1;
    char *child = malloc(need);
    if (child == NULL) {
      closedir(dir);
      return ENOMEM;
    }
    snprintf(child, need, "%s/%s", path, entry->d_name);
    int de = scr_fsp_rm_recursive(child, force);
    free(child);
    if (de != 0 && !(force && de == ENOENT)) {
      closedir(dir);
      return de;
    }
  }
  closedir(dir);
  if (rmdir(path) != 0) return errno == 0 ? EIO : errno;
#endif
  return 0;
}

static int scr_fsp_copy_raw(const char *src, const char *dest, int flags, int mode) {
  uint8_t *buf = NULL;
  size_t len = 0;
  int e = scr_fsp_read_all(src, &buf, &len);
  if (e != 0) return e;
  int oflags = O_WRONLY | O_CREAT | O_TRUNC;
#ifdef O_EXCL
  if ((flags & 1) != 0) oflags |= O_EXCL;
#endif
  e = scr_fsp_write_all(dest, buf, len, oflags, mode);
  free(buf);
  return e;
}

/* libuv sorts POSIX scandir names by raw bytes before decoding; match it so
 * readdir lists the same order as canary and Node. */
static int scr_fsp_dir_entry_cmp(const void *a, const void *b) {
  return strcmp(((const ScrRawDirEntry *)a)->raw, ((const ScrRawDirEntry *)b)->raw);
}

/* The worker half: plain C only. */
static void scr_fsp_job_work(void *payload) {
  ScrFspJob *job = payload;
  switch (job->kind) {
    case SCR_FSP_READ_FILE: {
      job->err = scr_fsp_read_all(job->path1, &job->out_bytes, &job->out_len);
      job->err_syscall = "open";
      break;
    }
    case SCR_FSP_WRITE_FILE: {
      job->err = scr_fsp_write_all(job->path1, job->in_bytes, job->in_len, job->oflags,
                                   (int)job->mode);
      job->err_syscall = "open";
      break;
    }
    case SCR_FSP_STAT: {
      job->err = scr_fsp_do_stat(job->path1, (job->sub_mode & 1) != 0, &job->out_stat);
      job->err_syscall = (job->sub_mode & 1) != 0 ? "lstat" : "stat";
      break;
    }
    case SCR_FSP_READDIR: {
#if defined(_WIN32)
      /* ANSI directory walk; UTF-8 names round-trip for the byte subset. */
      struct _finddata_t data;
      intptr_t handle = _findfirst("*", &data);
      if (handle == -1) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      size_t cap = 16;
      job->out_entries = calloc(cap, sizeof *job->out_entries);
      if (job->out_entries == NULL) {
        _findclose(handle);
        job->err = ENOMEM;
        break;
      }
      do {
        if (strcmp(data.name, ".") == 0 || strcmp(data.name, "..") == 0) continue;
        if (job->out_count == cap) {
          cap *= 2;
          ScrRawDirEntry *grown = realloc(job->out_entries, cap * sizeof *grown);
          if (grown == NULL) {
            job->err = ENOMEM;
            break;
          }
          job->out_entries = grown;
        }
        size_t n = strlen(data.name);
        char *copy = malloc(n + 1);
        if (copy == NULL) {
          job->err = ENOMEM;
          break;
        }
        memcpy(copy, data.name, n + 1);
        job->out_entries[job->out_count].raw = copy;
        job->out_entries[job->out_count].len = n;
        job->out_entries[job->out_count].kind =
            (data.attrib & _A_SUBDIR) != 0 ? (uint8_t)4 : (uint8_t)8;
        job->out_count++;
      } while (_findnext(handle, &data) == 0);
      _findclose(handle);
#else
      DIR *dir = opendir(job->path1);
      if (dir == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      size_t cap = 16;
      job->out_entries = calloc(cap, sizeof *job->out_entries);
      if (job->out_entries == NULL) {
        closedir(dir);
        job->err = ENOMEM;
        break;
      }
      struct dirent *entry;
      while ((entry = readdir(dir)) != NULL) {
        if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) continue;
        if (job->out_count == cap) {
          cap *= 2;
          ScrRawDirEntry *grown = realloc(job->out_entries, cap * sizeof *grown);
          if (grown == NULL) {
            job->err = ENOMEM;
            break;
          }
          job->out_entries = grown;
        }
        size_t n = strlen(entry->d_name);
        char *copy = malloc(n + 1);
        if (copy == NULL) {
          job->err = ENOMEM;
          break;
        }
        memcpy(copy, entry->d_name, n + 1);
        job->out_entries[job->out_count].raw = copy;
        job->out_entries[job->out_count].len = n;
#ifdef DT_DIR
        job->out_entries[job->out_count].kind = (uint8_t)entry->d_type;
#else
        job->out_entries[job->out_count].kind = 0;
#endif
        job->out_count++;
      }
      closedir(dir);
      job->err_syscall = "scandir";
#endif
      if (job->err == 0 && job->out_count > 1)
        qsort(job->out_entries, job->out_count, sizeof *job->out_entries,
              scr_fsp_dir_entry_cmp);
      break;
    }
    case SCR_FSP_MKDIR: {
      job->err = (job->sub_mode & 1) != 0
                     ? scr_fsp_mkdir_recursive_raw(job->path1, (int)job->mode)
                     : scr_fsp_mkdir_one(job->path1, (int)job->mode);
      job->err_syscall = "mkdir";
      break;
    }
    case SCR_FSP_UNLINK_RMDIR: {
#if defined(_WIN32)
      int rc = (job->sub_mode & 1) != 0 ? _rmdir(job->path1) : _unlink(job->path1);
#else
      int rc = (job->sub_mode & 1) != 0 ? rmdir(job->path1) : unlink(job->path1);
#endif
      job->err = rc == 0 ? 0 : (errno == 0 ? EIO : errno);
      job->err_syscall = (job->sub_mode & 1) != 0 ? "rmdir" : "unlink";
      break;
    }
    case SCR_FSP_RM: {
      if ((job->sub_mode & 1) == 0) {
        ScrRawStats st;
        int e = scr_fsp_do_stat(job->path1, true, &st);
        if (e == 0 && st.is_dir) {
          job->err = EISDIR;
          job->err_kind = SCR_FSP_ERR_EISDIR;
        } else if (e == ENOENT && (job->sub_mode & 2) != 0) {
          job->err = 0;
        } else {
          job->err = e;
          if (job->err == 0) {
#if defined(_WIN32)
            job->err = _unlink(job->path1) == 0 ? 0 : (errno == 0 ? EIO : errno);
#else
            job->err = unlink(job->path1) == 0 ? 0 : (errno == 0 ? EIO : errno);
#endif
          }
        }
      } else {
        job->err = scr_fsp_rm_recursive(job->path1, (job->sub_mode & 2) != 0);
      }
      job->err_syscall = "rm";
      break;
    }
    case SCR_FSP_RENAME: {
      job->err = rename(job->path1, job->path2) == 0 ? 0 : (errno == 0 ? EIO : errno);
      job->err_syscall = "rename";
      break;
    }
    case SCR_FSP_COPYFILE: {
      job->err = scr_fsp_copy_raw(job->path1, job->path2, (int)job->mode, 0666);
      job->err_syscall = "copyfile";
      break;
    }
    case SCR_FSP_ACCESS: {
#if defined(_WIN32)
      job->err = _access(job->path1, (int)job->mode) == 0 ? 0 : (errno == 0 ? EIO : errno);
#else
      job->err = access(job->path1, (int)job->mode) == 0 ? 0 : (errno == 0 ? EIO : errno);
#endif
      job->err_syscall = "access";
      break;
    }
    case SCR_FSP_REALPATH: {
#if defined(_WIN32)
      char buf[4096];
      if (_fullpath(buf, job->path1, sizeof buf) == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      size_t n = strlen(buf);
      job->out_bytes = malloc(n);
      if (job->out_bytes == NULL) {
        job->err = ENOMEM;
        break;
      }
      memcpy(job->out_bytes, buf, n);
      job->out_len = n;
#else
      char *resolved = realpath(job->path1, NULL);
      if (resolved == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      job->out_len = strlen(resolved);
      job->out_bytes = (uint8_t *)resolved;
#endif
      job->err_syscall = "realpath";
      break;
    }
  }
}

static void scr_fsp_job_materialize(ScrFspJob *job) {
  if (job->err != 0) {
    if (job->err_kind == SCR_FSP_ERR_SUPPRESSED) {
      scr_promise_fulfill_ref(job->promise, NULL, NULL, NULL, NULL);
      return;
    }
    if (job->err == ENOMEM) scr_trap("scriptc: out of memory\n");
    if (job->err_kind == SCR_FSP_ERR_EISDIR) {
      scr_fs_throw(EISDIR, job->err_syscall != NULL ? job->err_syscall : "rm",
                   job->path1_str);
    } else {
      scr_fs_throw(job->err, job->err_syscall != NULL ? job->err_syscall : "open",
                   job->path1_str);
    }
    scr_promise_reject_pending(job->promise);
    return;
  }
  switch (job->kind) {
    case SCR_FSP_READ_FILE:
      if (job->sub_mode == SCR_FSP_READ_BYTES) {
        ScrBytes *taken = scr_bytes_take_data(job->out_bytes, job->out_len);
        job->out_bytes = NULL;
        ScrBytes *buffer = scr_bytes_as_buffer(taken);
        scr_bytes_release(taken);
        scr_promise_fulfill_ref(job->promise, buffer, scr_bytes_retain_v, scr_bytes_release_v,
                                NULL);
      } else if (job->sub_mode == SCR_FSP_READ_ENCODED) {
        ScrBytes *bytes = scr_bytes_take_data(job->out_bytes, job->out_len);
        job->out_bytes = NULL;
        ScrStr *text = scr_bytes_to_str_checked(bytes, job->encoding_str);
        scr_bytes_release(bytes);
        if (text == NULL) {
          scr_promise_reject_pending(job->promise);
        } else {
          scr_promise_fulfill_str(job->promise, text);
        }
      } else {
        ScrStr *text = scr_str_from_utf8_lossy(job->out_bytes, job->out_len);
        scr_promise_fulfill_str(job->promise, text);
      }
      break;
    case SCR_FSP_STAT: {
      ScrStats *st = scr_stats_from_raw(&job->out_stat);
      scr_promise_fulfill_ref(job->promise, st, scr_stats_retain_v, scr_stats_release_v, NULL);
      break;
    }
    case SCR_FSP_READDIR: {
      ScrElemKind elem = job->sub_mode == SCR_FSP_READ_BYTES ? SCR_ELEM_BYTES : SCR_ELEM_STR;
      ScrArr *arr = scr_arr_new(elem, job->out_count);
      for (size_t i = 0; i < job->out_count; i++) {
        ScrRawDirEntry *entry = &job->out_entries[i];
        if (job->sub_mode == SCR_FSP_READ_UTF8) {
          scr_arr_push_ref(arr, scr_str_from_utf8_lossy((const uint8_t *)entry->raw, entry->len));
        } else if (job->sub_mode == SCR_FSP_READ_BYTES) {
          ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)entry->len);
          if (entry->len > 0) memcpy(b->data, entry->raw, entry->len);
          scr_arr_push_ref(arr, scr_bytes_as_buffer(b));
          scr_bytes_release(b);
        } else {
          ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)entry->len);
          if (entry->len > 0) memcpy(b->data, entry->raw, entry->len);
          ScrStr *text = scr_bytes_to_str_checked(b, job->encoding_str);
          scr_bytes_release(b);
          if (text == NULL) break;
          scr_arr_push_ref(arr, text);
        }
      }
      if (scr_exc_pending()) {
        scr_arr_release(arr);
        scr_promise_reject_pending(job->promise);
      } else {
        scr_promise_fulfill_ref(job->promise, arr, scr_arr_retain_v, scr_arr_release_v, NULL);
      }
      break;
    }
    case SCR_FSP_REALPATH: {
      scr_promise_fulfill_str(job->promise, scr_str_new((const char *)job->out_bytes, job->out_len));
      break;
    }
    default:
      scr_promise_fulfill_void(job->promise);
      break;
  }
}

static void scr_fsp_job_after(void *payload) {
  ScrFspJob *job = payload;
  scr_fsp_job_materialize(job);
}

static void scr_fsp_job_destroy(void *payload) {
  ScrFspJob *job = payload;
  /* Runs on normal completion and during shutdown teardown (where after
   * never ran): every retained RC handle is released here. */
  scr_promise_release(job->promise);
  scr_str_release(job->path1_str);
  scr_str_release(job->path2_str);
  scr_str_release(job->encoding_str);
  free(job->path1);
  free(job->path2);
  free(job->in_bytes);
  free(job->out_bytes);
  free(job->err_path);
  for (size_t i = 0; i < job->out_count; i++) free(job->out_entries[i].raw);
  free(job->out_entries);
  free(job);
}

/* scr_work_submit's `after` and `destroy` are separate calls; use one shim
 * so every entry shares the same pair. */
static void scr_fsp_submit(ScrFspJob *job) {
  scr_work_submit(job, scr_fsp_job_work, scr_fsp_job_after, scr_fsp_job_destroy);
}

static ScrPromise *scr_fsp_validation_failure(void) { return scr_promise_settled_void(); }

/* ── public entries ──────────────────────────────────────────────────── */

ScrPromise *scr_fsp_async_read_file(ScrStr *path) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_READ_FILE, path, "readFile");
  job->sub_mode = SCR_FSP_READ_UTF8;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_read_file_bytes(ScrStr *path) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_READ_FILE, path, "readFile");
  job->sub_mode = SCR_FSP_READ_BYTES;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_read_file_encoded(ScrStr *path, ScrStr *encoding) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_READ_FILE, path, "readFile");
  job->sub_mode = SCR_FSP_READ_ENCODED;
  job->encoding_str = scr_str_retain(encoding);
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

static ScrPromise *scr_fsp_write_common(ScrStr *path, const uint8_t *data, size_t len,
                                        double mode, double exclusive, bool append,
                                        const char *entry) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_WRITE_FILE, path, entry);
  job->in_bytes = malloc(len == 0 ? 1 : len);
  if (job->in_bytes == NULL) scr_trap("scriptc: out of memory\n");
  if (len > 0) memcpy(job->in_bytes, data, len);
  job->in_len = len;
  job->mode = mode > 0 && mode == mode ? (uint32_t)mode : 0666u;
  job->oflags = O_WRONLY | O_CREAT | (append ? O_APPEND : O_TRUNC);
  if (exclusive != 0) job->oflags |= O_EXCL;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_write_file(ScrStr *path, ScrStr *data) {
  return scr_fsp_write_common(path, (const uint8_t *)data->data, data->len, 0666, 0, false,
                              "writeFile");
}

ScrPromise *scr_fsp_async_write_file_mode(ScrStr *path, ScrStr *data, double mode) {
  return scr_fsp_write_common(path, (const uint8_t *)data->data, data->len, mode, 0, false,
                              "writeFile");
}

ScrPromise *scr_fsp_async_write_file_flags(ScrStr *path, ScrStr *data, double mode, double exclusive) {
  return scr_fsp_write_common(path, (const uint8_t *)data->data, data->len, mode, exclusive, false,
                              "writeFile");
}

ScrPromise *scr_fsp_async_write_file_bytes(ScrStr *path, ScrBytes *data) {
  return scr_fsp_write_common(path, data->data, data->len, 0666, 0, false, "writeFile");
}

ScrPromise *scr_fsp_async_write_file_flags_bytes(ScrStr *path, ScrBytes *data, double mode,
                                           double exclusive) {
  return scr_fsp_write_common(path, data->data, data->len, mode, exclusive, false, "writeFile");
}

ScrPromise *scr_fsp_async_append_file(ScrStr *path, ScrStr *data) {
  return scr_fsp_write_common(path, (const uint8_t *)data->data, data->len, 0666, 0, true,
                              "appendFile");
}

ScrPromise *scr_fsp_async_append_file_bytes(ScrStr *path, ScrBytes *data) {
  return scr_fsp_write_common(path, data->data, data->len, 0666, 0, true, "appendFile");
}

static ScrPromise *scr_fsp_stat_common(ScrStr *path, bool no_follow, const char *entry) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_STAT, path, entry);
  job->sub_mode = no_follow ? 1 : 0;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_stat(ScrStr *path) { return scr_fsp_stat_common(path, false, "stat"); }
ScrPromise *scr_fsp_async_lstat(ScrStr *path) { return scr_fsp_stat_common(path, true, "lstat"); }

static ScrPromise *scr_fsp_readdir_common(ScrStr *path, int mode, ScrStr *encoding,
                                          const char *entry) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_READDIR, path, entry);
  job->sub_mode = (uint8_t)mode;
  if (encoding != NULL) job->encoding_str = scr_str_retain(encoding);
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_readdir(ScrStr *path) {
  return scr_fsp_readdir_common(path, SCR_FSP_READ_UTF8, NULL, "readdir");
}

ScrPromise *scr_fsp_async_readdir_bytes(ScrStr *path) {
  return scr_fsp_readdir_common(path, SCR_FSP_READ_BYTES, NULL, "readdir");
}

ScrPromise *scr_fsp_async_readdir_encoded(ScrStr *path, ScrStr *encoding) {
  return scr_fsp_readdir_common(path, SCR_FSP_READ_ENCODED, encoding, "readdir");
}

static ScrPromise *scr_fsp_mkdir_common(ScrStr *path, double mode, bool recursive) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_MKDIR, path, "mkdir");
  job->mode = mode > 0 && mode == mode ? (uint32_t)mode : 0777u;
  job->sub_mode = recursive ? 1 : 0;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_mkdir(ScrStr *path) { return scr_fsp_mkdir_common(path, 0777, false); }
ScrPromise *scr_fsp_async_mkdir_mode(ScrStr *path, double mode) {
  return scr_fsp_mkdir_common(path, mode, false);
}
ScrPromise *scr_fsp_async_mkdir_recursive(ScrStr *path) { return scr_fsp_mkdir_common(path, 0777, true); }
ScrPromise *scr_fsp_async_mkdir_recursive_mode(ScrStr *path, double mode) {
  return scr_fsp_mkdir_common(path, mode, true);
}

static ScrPromise *scr_fsp_unlink_common(ScrStr *path, bool dir) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_UNLINK_RMDIR, path, dir ? "rmdir" : "unlink");
  job->sub_mode = dir ? 1 : 0;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_unlink(ScrStr *path) { return scr_fsp_unlink_common(path, false); }
ScrPromise *scr_fsp_async_rmdir(ScrStr *path) { return scr_fsp_unlink_common(path, true); }

static bool scr_fsp_retry_option_ok(double value) {
  return !isnan(value) && !isinf(value) && value >= 0 && floor(value) == value;
}

static ScrPromise *scr_fsp_rm_common(ScrStr *path, bool recursive, bool force, double retries,
                                     double delay) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  /* Node validates maxRetries/retryDelay synchronously before touching the
   * path; an invalid option must never submit work. */
  if (!scr_fsp_retry_option_ok(retries)) {
    scr_throw_error_msg(SCR_ERR_TYPE,
                        "The \"maxRetries\" option must be an integer >= 0",
                        sizeof "The \"maxRetries\" option must be an integer >= 0" - 1);
    return scr_fsp_validation_failure();
  }
  if (!scr_fsp_retry_option_ok(delay)) {
    scr_throw_error_msg(SCR_ERR_TYPE,
                        "The \"retryDelay\" option must be an integer >= 0",
                        sizeof "The \"retryDelay\" option must be an integer >= 0" - 1);
    return scr_fsp_validation_failure();
  }
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_RM, path, "rm");
  job->sub_mode = (uint8_t)((recursive ? 1 : 0) | (force ? 2 : 0));
  job->max_retries = retries > 0 ? (int)retries : 0;
  job->retry_delay_ms = delay > 0 ? (int)delay : 0;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_rm(ScrStr *path) { return scr_fsp_rm_common(path, false, false, 0, 0); }
ScrPromise *scr_fsp_async_rm_opts(ScrStr *path, bool recursive, bool force) {
  return scr_fsp_rm_common(path, recursive, force, 0, 0);
}
ScrPromise *scr_fsp_async_rm_opts_retry(ScrStr *path, bool recursive, bool force, double max_retries,
                                  double retry_delay) {
  return scr_fsp_rm_common(path, recursive, force, max_retries, retry_delay);
}

ScrPromise *scr_fsp_async_rename(ScrStr *oldpath, ScrStr *newpath) {
  if (!scr_fs_path_ok(oldpath, "oldPath") || !scr_fs_path_ok(newpath, "newPath"))
    return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_RENAME, oldpath, "rename");
  job->path2_str = scr_str_retain(newpath);
  job->path2 = scr_fsp_copy_path(newpath, &job->path2_len);
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

static ScrPromise *scr_fsp_copy_common(ScrStr *src, ScrStr *dest, double mode) {
  if (!scr_fs_path_ok(src, "src") || !scr_fs_path_ok(dest, "dest"))
    return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_COPYFILE, src, "copyFile");
  job->path2_str = scr_str_retain(dest);
  job->path2 = scr_fsp_copy_path(dest, &job->path2_len);
  job->mode = mode > 0 && mode == mode ? (uint32_t)mode : 0u;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_copyfile(ScrStr *src, ScrStr *dest) {
  return scr_fsp_copy_common(src, dest, 0);
}
ScrPromise *scr_fsp_async_copyfile_flags(ScrStr *src, ScrStr *dest, double mode) {
  return scr_fsp_copy_common(src, dest, mode);
}

ScrPromise *scr_fsp_async_access(ScrStr *path, double mode) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_ACCESS, path, "access");
  job->mode = (uint32_t)(mode == mode ? mode : 0);
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

ScrPromise *scr_fsp_async_realpath(ScrStr *path) {
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_REALPATH, path, "realpath");
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

#endif /* !SCR_LIB || SCR_HOST_LOOP */
