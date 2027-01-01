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
/* The statx view of libuv's stat results, shared with scr_lib.c. */
#include "scr_stats_statx.h"

#if !defined(SCR_LIB) || defined(SCR_HOST_LOOP)
/* The unit is compiled only for programs/archives that select it. */

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
/* nanosleep, which the rm retry ladder waits with, is declared here on every
 * target: on wasi, time.h is the only header that declares it. */
#include <time.h>

#if defined(_WIN32)
#include <direct.h>
#include <fcntl.h>
#include <io.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <windows.h>
#include <winioctl.h>
#include <wchar.h>
#include "scr_win_stats.h"
#else
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
#if defined(__linux__)
#include <linux/fs.h>
#include <sys/ioctl.h>
#endif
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
enum {
  SCR_FSP_ERRNO = 0,
  SCR_FSP_ERR_EISDIR = 2,
  SCR_FSP_ERR_SUPPRESSED = 3,
  SCR_FSP_ERR_FILE_TOO_LARGE = 4,
};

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
  long max_retries;
  int retry_delay_ms;
  /* Plain C outputs: */
  int err;
  const char *err_syscall;
  uint8_t err_kind;
  char *err_path;
  uint64_t too_large_size;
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
static WCHAR *scr_fsp_win_wide(const char *path, size_t len);
static int scr_fsp_raw_open(const char *path, int flags, int mode) {
  WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
  if (wide == NULL) return -1;
  int fd = _wopen(wide, flags | _O_BINARY, mode);
  int e = errno;
  free(wide);
  errno = e;
  return fd;
}
#define scr_fsp_close _close

/* UTF-8 → NUL-terminated wide path for the W APIs. NULL leaves errno set. */
static WCHAR *scr_fsp_win_wide(const char *path, size_t len) {
  if (len > INT_MAX) {
    errno = ENAMETOOLONG;
    return NULL;
  }
  int n = len > 0 ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, (int)len, NULL, 0) : 0;
  if (len > 0 && n == 0) {
    errno = EINVAL;
    return NULL;
  }
  WCHAR *wide = malloc(((size_t)n + 1) * sizeof *wide);
  if (wide == NULL) {
    errno = ENOMEM;
    return NULL;
  }
  if (n > 0)
    (void)MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, (int)len, wide, n);
  wide[n] = L'\0';
  return wide;
}

/* Wide text → a fresh UTF-8 byte string (readdir entry names). */
static char *scr_fsp_win_utf8(const WCHAR *text, int len, size_t *out_len) {
  int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, len, NULL, 0, NULL, NULL);
  if (n <= 0) {
    errno = EINVAL;
    return NULL;
  }
  char *bytes = malloc((size_t)n + 1);
  if (bytes == NULL) {
    errno = ENOMEM;
    return NULL;
  }
  if (WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, len, bytes, n, NULL, NULL) != n) {
    free(bytes);
    errno = EINVAL;
    return NULL;
  }
  bytes[n] = '\0';
  if (out_len != NULL) *out_len = (size_t)n;
  return bytes;
}

/* The reachable fs subset of libuv's uv_translate_sys_error table. */
static int scr_fsp_win_errno(DWORD error) {
  switch (error) {
    case ERROR_ALREADY_EXISTS:
    case ERROR_FILE_EXISTS:
      return EEXIST;
    case ERROR_LOCK_VIOLATION:
    case ERROR_PIPE_BUSY:
    case ERROR_SHARING_VIOLATION:
      return EBUSY;
    case ERROR_INVALID_FUNCTION:
      return EISDIR;
    case ERROR_INSUFFICIENT_BUFFER:
    case ERROR_INVALID_DATA:
    case ERROR_INVALID_PARAMETER:
      return EINVAL;
    case ERROR_BUFFER_OVERFLOW:
    case ERROR_FILENAME_EXCED_RANGE:
      return ENAMETOOLONG;
    case ERROR_NOT_ENOUGH_MEMORY:
    case ERROR_OUTOFMEMORY:
      return ENOMEM;
    case ERROR_CANNOT_MAKE:
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL:
      return ENOSPC;
    case ERROR_DIR_NOT_EMPTY:
      return ENOTEMPTY;
    case ERROR_ACCESS_DENIED:
    case ERROR_PRIVILEGE_NOT_HELD:
      return EPERM;
    case ERROR_WRITE_PROTECT:
      return EROFS;
    case ERROR_NOT_SAME_DEVICE:
      return EXDEV;
    case ERROR_BAD_PATHNAME:
    case ERROR_DIRECTORY:
    case ERROR_FILE_NOT_FOUND:
    case ERROR_INVALID_DRIVE:
    case ERROR_INVALID_NAME:
    case ERROR_PATH_NOT_FOUND:
      return ENOENT;
    default:
      return EIO;
  }
}

/* Removes a symlink/junction itself, never its target. Returns 1 when the
 * path was a link and is gone, 0 when it is an ordinary entry, -1 with
 * errno set on failure. The sync rm walk uses the same guard
 * (scr_fs_win_remove_link); duplicating it here keeps default runtime
 * objects untouched. A mount point is treated as a link too: traversal
 * would cross into a different volume, which is never what a tree delete
 * may do. */
static int scr_fsp_win_remove_link(const char *path, size_t len) {
  WCHAR *wide = scr_fsp_win_wide(path, len);
  if (wide == NULL) return -1;
  DWORD attributes = GetFileAttributesW(wide);
  if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
    free(wide);
    return 0;
  }
  HANDLE h = CreateFileW(wide, FILE_READ_ATTRIBUTES,
                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                         OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                         NULL);
  if (h == INVALID_HANDLE_VALUE) {
    errno = scr_fsp_win_errno(GetLastError());
    free(wide);
    return -1;
  }
  FILE_ATTRIBUTE_TAG_INFO tagged;
  if (!GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tagged, sizeof tagged)) {
    DWORD error = GetLastError();
    CloseHandle(h);
    free(wide);
    errno = scr_fsp_win_errno(error);
    return -1;
  }
  CloseHandle(h);
  BOOL ok = (attributes & FILE_ATTRIBUTE_DIRECTORY) ? RemoveDirectoryW(wide) : DeleteFileW(wide);
  DWORD error = ok ? 0 : GetLastError();
  free(wide);
  if (!ok) {
    errno = scr_fsp_win_errno(error);
    return -1;
  }
  return 1;
}

/* Whether two paths name the same file (volume serial + file index), so a
 * CopyFileW sharing violation on a self-copy is a success as in libuv. */
static bool scr_fsp_win_same_file(const WCHAR *a, const WCHAR *b) {
  BY_HANDLE_FILE_INFORMATION first, second;
  HANDLE h = CreateFileW(a, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                         OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (h == INVALID_HANDLE_VALUE) return false;
  BOOL ok = GetFileInformationByHandle(h, &first);
  CloseHandle(h);
  if (!ok) return false;
  h = CreateFileW(b, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                  FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (h == INVALID_HANDLE_VALUE) return false;
  ok = GetFileInformationByHandle(h, &second);
  CloseHandle(h);
  if (!ok) return false;
  return first.dwVolumeSerialNumber == second.dwVolumeSerialNumber &&
         first.nFileIndexHigh == second.nFileIndexHigh &&
         first.nFileIndexLow == second.nFileIndexLow;
}
#else
static int scr_fsp_raw_open(const char *path, int flags, int mode) {
  return open(path, flags | O_CLOEXEC, (mode_t)mode);
}
#define scr_fsp_close close
#endif

#ifndef EFBIG
#define EFBIG 27
#endif

/* Node's fs.readFile / fs.promises.readFile ceiling (kIoMaxLength = 2 GiB - 1,
 * which also stays strictly below wasm32's 32-bit size_t wrap boundary). */
#define SCR_FSP_MAX_READ_BYTES ((size_t)0x7fffffffu)

/* Next buffer capacity for a growing read buffer, capped at `max_cap` without
 * wrapping `size_t`. Returns 0 when `cap` is already at or above `max_cap` (or
 * `max_cap` is 0), so callers never pass 0 to realloc. */
static size_t scr_fsp_next_read_cap(size_t cap, size_t max_cap) {
  if (max_cap == 0 || cap >= max_cap) return 0;
  if (cap == 0) return max_cap < 65536 ? max_cap : 65536;
  if (cap > max_cap / 2) return max_cap;
  return cap * 2;
}

static int scr_fsp_read_all_bounded(const char *path, size_t max_bytes, uint8_t **out,
                                    size_t *out_len, bool *out_too_large, uint64_t *out_size) {
  if (out_too_large != NULL) *out_too_large = false;
  if (out_size != NULL) *out_size = 0;
  int fd = scr_fsp_raw_open(path, O_RDONLY, 0);
  if (fd < 0) return errno == 0 ? EIO : errno;
  /* Regular files whose reported size already exceeds the ceiling reject
   * immediately without allocating the buffer. */
#if defined(_WIN32)
  struct __stat64 st;
  if (_fstat64(fd, &st) == 0 && (st.st_mode & _S_IFREG) != 0 && st.st_size > 0 &&
      (uint64_t)st.st_size > (uint64_t)max_bytes) {
    scr_fsp_close(fd);
    if (out_too_large != NULL) *out_too_large = true;
    if (out_size != NULL) *out_size = (uint64_t)st.st_size;
    return EFBIG;
  }
#else
  struct stat st;
  if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0 &&
      (uint64_t)st.st_size > (uint64_t)max_bytes) {
    scr_fsp_close(fd);
    if (out_too_large != NULL) *out_too_large = true;
    if (out_size != NULL) *out_size = (uint64_t)st.st_size;
    return EFBIG;
  }
#endif
  size_t cap = max_bytes == 0 ? 1 : (max_bytes < 65536 ? max_bytes : 65536);
  size_t len = 0;
  uint8_t *buf = malloc(cap);
  if (buf == NULL) {
    scr_fsp_close(fd);
    return ENOMEM;
  }
  for (;;) {
    if (len == max_bytes) {
      /* At the ceiling: probe one byte to distinguish an exact-limit EOF from
       * a file that exceeds the limit (without calling realloc). */
      uint8_t extra;
#if defined(_WIN32)
      int probe = _read(fd, &extra, 1);
#else
      ssize_t probe = read(fd, &extra, 1);
#endif
      if (probe < 0) {
        int e = errno;
        if (e == EINTR) continue;
        free(buf);
        scr_fsp_close(fd);
        return e;
      }
      if (probe == 0) break;
      free(buf);
      scr_fsp_close(fd);
      if (out_too_large != NULL) *out_too_large = true;
      if (out_size != NULL) *out_size = (uint64_t)len + 1;
      return EFBIG;
    }
    if (len == cap) {
      size_t next_cap = scr_fsp_next_read_cap(cap, max_bytes);
      if (next_cap == 0) {
        free(buf);
        scr_fsp_close(fd);
        if (out_too_large != NULL) *out_too_large = true;
        if (out_size != NULL) *out_size = (uint64_t)len + 1;
        return EFBIG;
      }
      uint8_t *grown = realloc(buf, next_cap);
      if (grown == NULL) {
        free(buf);
        scr_fsp_close(fd);
        return ENOMEM;
      }
      buf = grown;
      cap = next_cap;
    }
    size_t chunk = cap - len;
    if (chunk > 512 * 1024) chunk = 512 * 1024;
#if defined(_WIN32)
    int n = _read(fd, buf + len, (unsigned)chunk);
#else
    ssize_t n = read(fd, buf + len, chunk);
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

static int scr_fsp_read_all(const char *path, uint8_t **out, size_t *out_len, bool *out_too_large,
                            uint64_t *out_size) {
  return scr_fsp_read_all_bounded(path, SCR_FSP_MAX_READ_BYTES, out, out_len, out_too_large,
                                  out_size);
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
  /* close() reports a write that failed after the last write() returned:
   * ENOSPC on a delayed-allocation filesystem, a writeback error on NFS. A
   * writeFile that dropped it would resolve while its bytes never reached the
   * disk (Node rejects here), so the close result is the call's result. */
  if (scr_fsp_close(fd) != 0) return errno == 0 ? EIO : errno;
  return 0;
}

#if defined(_WIN32)
/* Whether a reparse point is a link Node's lstat reports as a symlink.
 * Mount-point tags also cover mounted volumes; only junction payloads are
 * links, exactly as the sync lstat classifies them. */
static bool scr_fsp_win_link_tag(HANDLE h, DWORD tag) {
  if (tag == IO_REPARSE_TAG_SYMLINK || tag == IO_REPARSE_TAG_APPEXECLINK ||
      tag == (DWORD)0xA000001D)
    return true;
  if (tag != IO_REPARSE_TAG_MOUNT_POINT) return false;
  /* The mount-point payload: a fixed header, then the substitute path. */
  typedef struct {
    ULONG tag;
    USHORT data_len;
    USHORT reserved;
    union {
      struct {
        USHORT substitute_offset;
        USHORT substitute_len;
        USHORT print_offset;
        USHORT print_len;
        WCHAR path[1];
      } mount;
      unsigned char bytes[1];
    } body;
  } ScrFspReparseData;
  union {
    ScrFspReparseData align;
    unsigned char bytes[MAXIMUM_REPARSE_DATA_BUFFER_SIZE];
  } storage;
  DWORD used = 0;
  if (!DeviceIoControl(h, FSCTL_GET_REPARSE_POINT, NULL, 0, storage.bytes, sizeof storage.bytes,
                       &used, NULL))
    return false;
  ScrFspReparseData *data = (ScrFspReparseData *)storage.bytes;
  const size_t body = offsetof(ScrFspReparseData, body);
  const size_t path_off = offsetof(ScrFspReparseData, body.mount.path);
  if (used < body || data->data_len > used - body) return false;
  size_t off = data->body.mount.substitute_offset;
  size_t len = data->body.mount.substitute_len;
  const unsigned char *path_base = (const unsigned char *)data->body.mount.path;
  if (((off | len) & 1) != 0 || used < path_off || off > used - path_off ||
      len > used - path_off - off)
    return false;
  return scr_win_stats_mount_target_is_junction((const uint16_t *)(path_base + off),
                                                len / sizeof(uint16_t));
}

static void scr_fsp_win_filetime(int64_t ticks_in, int64_t *sec, int64_t *nsec) {
  uint64_t ticks = (uint64_t)ticks_in;
  const uint64_t unix_epoch = UINT64_C(116444736000000000);
  if (ticks <= unix_epoch) {
    *sec = 0;
    *nsec = 0;
    return;
  }
  uint64_t since = ticks - unix_epoch;
  *sec = (int64_t)(since / 10000000u);
  *nsec = (int64_t)((since % 10000000u) * 100u);
}

static int scr_fsp_do_stat(const char *path, bool no_follow, ScrRawStats *out) {
  if (no_follow) {
    WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
    if (wide == NULL) return errno == 0 ? EIO : errno;
    DWORD attributes = GetFileAttributesW(wide);
    if (attributes != INVALID_FILE_ATTRIBUTES &&
        (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
      HANDLE h = CreateFileW(wide, FILE_READ_ATTRIBUTES,
                             FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                             OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
      if (h != INVALID_HANDLE_VALUE) {
        FILE_ATTRIBUTE_TAG_INFO tagged;
        if (GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tagged, sizeof tagged) &&
            scr_fsp_win_link_tag(h, tagged.ReparseTag)) {
          BY_HANDLE_FILE_INFORMATION basic;
          if (!GetFileInformationByHandle(h, &basic)) {
            DWORD error = GetLastError();
            CloseHandle(h);
            free(wide);
            return scr_fsp_win_errno(error);
          }
          FILE_BASIC_INFO times;
          bool have_times =
            GetFileInformationByHandleEx(h, FileBasicInfo, &times, sizeof times);
          CloseHandle(h);
          free(wide);
          memset(out, 0, sizeof *out);
          out->is_symlink = true;
          out->fields[SCR_RAW_STATS_DEV] = basic.dwVolumeSerialNumber;
          out->fields[SCR_RAW_STATS_MODE] =
            0xA000u | ((basic.dwFileAttributes & FILE_ATTRIBUTE_READONLY) ? 0444u : 0666u);
          out->fields[SCR_RAW_STATS_NLINK] = basic.nNumberOfLinks;
          out->fields[SCR_RAW_STATS_BLKSIZE] = 4096;
          out->fields[SCR_RAW_STATS_INO] =
            ((uint64_t)basic.nFileIndexHigh << 32) | basic.nFileIndexLow;
          if (have_times) {
            scr_fsp_win_filetime(times.LastAccessTime.QuadPart, &out->sec[SCR_RAW_STATS_ATIME],
                                 &out->nsec[SCR_RAW_STATS_ATIME]);
            scr_fsp_win_filetime(times.LastWriteTime.QuadPart, &out->sec[SCR_RAW_STATS_MTIME],
                                 &out->nsec[SCR_RAW_STATS_MTIME]);
            scr_fsp_win_filetime(times.CreationTime.QuadPart, &out->sec[SCR_RAW_STATS_CTIME],
                                 &out->nsec[SCR_RAW_STATS_CTIME]);
            scr_fsp_win_filetime(times.CreationTime.QuadPart, &out->sec[SCR_RAW_STATS_BIRTHTIME],
                                 &out->nsec[SCR_RAW_STATS_BIRTHTIME]);
          }
          return 0;
        }
        CloseHandle(h);
      }
    }
    free(wide);
    /* A non-link reparse point (a mounted volume) and an ordinary entry
     * both take the CRT's following stat, as the sync lstat reopens. */
  }
  struct _stat64 st;
  WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
  if (wide == NULL) return errno == 0 ? EIO : errno;
  int rc = _wstat64(wide, &st);
  int stat_error = errno;
  free(wide);
  if (rc != 0) return stat_error == 0 ? EIO : stat_error;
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
#if defined(__linux__) && defined(SYS_statx)
/* Whether statx failed as unavailable, so later stats take the classic call;
 * libuv stops asking the same way. Jobs run on the shared worker pool, so
 * every thread reads and sets this one flag: relaxed accesses, since a job
 * that misses another job's store only asks the kernel again. */
static atomic_bool scr_fsp_no_statx = false;

static inline bool scr_fsp_statx_skipped(void) {
  return atomic_load_explicit(&scr_fsp_no_statx, memory_order_relaxed);
}

static inline void scr_fsp_skip_statx(void) {
  atomic_store_explicit(&scr_fsp_no_statx, true, memory_order_relaxed);
}

/* The raw-stats view of a statx result, field for field what the classic
 * call fills below: the create time is the kernel's, not the change time. */
static void scr_fsp_stat_from_statx(const ScrStatx *sx, ScrRawStats *out) {
  unsigned type = sx->mode & S_IFMT;
  memset(out, 0, sizeof *out);
  out->is_file = type == S_IFREG;
  out->is_dir = type == S_IFDIR;
  out->is_symlink = type == S_IFLNK;
  out->fields[SCR_RAW_STATS_DEV] = scr_stats_makedev(sx->dev_major, sx->dev_minor);
  out->fields[SCR_RAW_STATS_MODE] = (uint64_t)sx->mode;
  out->fields[SCR_RAW_STATS_NLINK] = (uint64_t)sx->nlink;
  out->fields[SCR_RAW_STATS_UID] = (uint64_t)sx->uid;
  out->fields[SCR_RAW_STATS_GID] = (uint64_t)sx->gid;
  out->fields[SCR_RAW_STATS_RDEV] = scr_stats_makedev(sx->rdev_major, sx->rdev_minor);
  out->fields[SCR_RAW_STATS_BLKSIZE] = (uint64_t)sx->blksize;
  out->fields[SCR_RAW_STATS_INO] = (uint64_t)sx->ino;
  out->fields[SCR_RAW_STATS_SIZE] = (uint64_t)sx->size;
  out->fields[SCR_RAW_STATS_BLOCKS] = (uint64_t)sx->blocks;
  out->sec[SCR_RAW_STATS_ATIME] = sx->atime.tv_sec;
  out->nsec[SCR_RAW_STATS_ATIME] = (int64_t)sx->atime.tv_nsec;
  out->sec[SCR_RAW_STATS_MTIME] = sx->mtime.tv_sec;
  out->nsec[SCR_RAW_STATS_MTIME] = (int64_t)sx->mtime.tv_nsec;
  out->sec[SCR_RAW_STATS_CTIME] = sx->ctime.tv_sec;
  out->nsec[SCR_RAW_STATS_CTIME] = (int64_t)sx->ctime.tv_nsec;
  out->sec[SCR_RAW_STATS_BIRTHTIME] = sx->btime.tv_sec;
  out->nsec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)sx->btime.tv_nsec;
}
#endif

static int scr_fsp_do_stat(const char *path, bool no_follow, ScrRawStats *out) {
#if defined(__linux__) && defined(SYS_statx)
  if (!scr_fsp_statx_skipped()) {
    ScrStatx sx;
    long statx_rc = syscall(SYS_statx, AT_FDCWD, path,
                            no_follow ? AT_SYMLINK_NOFOLLOW : 0,
                            SCR_STATX_BASIC_WITH_BTIME, &sx);
    if (statx_rc == 0) {
      scr_fsp_stat_from_statx(&sx, out);
      return 0;
    }
    if (errno != EINVAL && errno != EPERM && errno != ENOSYS && errno != EOPNOTSUPP)
      return errno == 0 ? EIO : errno;
    scr_fsp_skip_statx();
  }
#endif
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
  out->sec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_birthtimespec.tv_sec;
  out->nsec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_birthtimespec.tv_nsec;
#else
  out->sec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atim.tv_sec;
  out->nsec[SCR_RAW_STATS_ATIME] = (int64_t)st.st_atim.tv_nsec;
  out->sec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtim.tv_sec;
  out->nsec[SCR_RAW_STATS_MTIME] = (int64_t)st.st_mtim.tv_nsec;
  out->sec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctim.tv_sec;
  out->nsec[SCR_RAW_STATS_CTIME] = (int64_t)st.st_ctim.tv_nsec;
  /* The classic call has no creation time, so birthtime is the change
   * time, which is what the sync stat path (scr_lib.c) reports there too. */
#if defined(__FreeBSD__) || defined(__NetBSD__)
  out->sec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_birthtim.tv_sec;
  out->nsec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_birthtim.tv_nsec;
#else
  out->sec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_ctim.tv_sec;
  out->nsec[SCR_RAW_STATS_BIRTHTIME] = (int64_t)st.st_ctim.tv_nsec;
#endif
#endif
  return 0;
}
#endif

static int scr_fsp_mkdir_one(const char *path, int mode) {
#if defined(_WIN32)
  (void)mode;
  WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
  if (wide == NULL) return errno == 0 ? EIO : errno;
  int rc = _wmkdir(wide);
  int e = errno;
  free(wide);
  if (rc != 0) return e == 0 ? EIO : e;
#else
  if (mkdir(path, (mode_t)mode) != 0) return errno == 0 ? EIO : errno;
#endif
  return 0;
}

static int scr_fsp_mkdir_recursive_raw(const char *path, int mode) {
  /* Node's recursive arm reports ENOENT for the empty path; stopping here
   * also keeps the scan below (which starts past the first byte) in
   * bounds. */
  if (path[0] == '\0') return ENOENT;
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
    /* Follow a symlink here: mkdir(2) reports EEXIST for an existing link,
     * but Node's recursive form resolves when the link targets a directory
     * and still reports EEXIST when it does not. */
    if (scr_fsp_do_stat(copy, false, &st) == 0 && st.is_dir) e = 0;
  }
  free(copy);
  return e;
}

static int scr_fsp_rm_recursive(const char *path, bool force) {
#if defined(_WIN32)
  /* Remove a junction/symlink itself before stat: the CRT follows reparse
   * points, and walking through one would delete files outside the tree. */
  int link = scr_fsp_win_remove_link(path, strlen(path));
  if (link != 0) return link < 0 ? (errno == 0 ? EIO : errno) : 0;
#endif
  ScrRawStats st;
  int e = scr_fsp_do_stat(path, true, &st);
  if (e != 0) return (force && e == ENOENT) ? 0 : e;
  if (!st.is_dir) {
#if defined(_WIN32)
    WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
    if (wide == NULL) return errno == 0 ? EIO : errno;
    int rc = _wunlink(wide);
    int unlink_error = errno;
    free(wide);
    if (rc != 0) return unlink_error == 0 ? EIO : unlink_error;
#else
    if (unlink(path) != 0) return errno == 0 ? EIO : errno;
#endif
    return 0;
  }
#if defined(_WIN32)
  {
    WCHAR *base = scr_fsp_win_wide(path, strlen(path));
    if (base == NULL) return errno == 0 ? EIO : errno;
    size_t base_len = wcslen(base);
    WCHAR *pattern = malloc((base_len + 3) * sizeof *pattern);
    if (pattern == NULL) {
      free(base);
      return ENOMEM;
    }
    memcpy(pattern, base, base_len * sizeof *pattern);
    if (base_len > 0 && pattern[base_len - 1] != L'\\' && pattern[base_len - 1] != L'/')
      pattern[base_len++] = L'\\';
    pattern[base_len++] = L'*';
    pattern[base_len] = L'\0';
    free(base);
    struct _wfinddata_t data;
    intptr_t handle = _wfindfirst(pattern, &data);
    free(pattern);
    if (handle != -1) {
      do {
        if (wcscmp(data.name, L".") == 0 || wcscmp(data.name, L"..") == 0) continue;
        size_t name_len = 0;
        char *name = scr_fsp_win_utf8(data.name, (int)wcslen(data.name), &name_len);
        if (name == NULL) {
          _findclose(handle);
          return errno == 0 ? EIO : errno;
        }
        size_t child_need = strlen(path) + 1 + name_len + 1;
        char *child = malloc(child_need);
        if (child == NULL) {
          free(name);
          _findclose(handle);
          return ENOMEM;
        }
        snprintf(child, child_need, "%s/%s", path, name);
        free(name);
        int de = scr_fsp_rm_recursive(child, force);
        free(child);
        if (de != 0 && !(force && de == ENOENT)) {
          _findclose(handle);
          return de;
        }
      } while (_wfindnext(handle, &data) == 0);
      _findclose(handle);
    }
  }
  {
    WCHAR *wide = scr_fsp_win_wide(path, strlen(path));
    if (wide == NULL) return errno == 0 ? EIO : errno;
    int rc = _wrmdir(wide);
    int rmdir_error = errno;
    free(wide);
    if (rc != 0) return rmdir_error == 0 ? EIO : rmdir_error;
  }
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

#if defined(_WIN32)
static int scr_fsp_copy_raw(const char *src, const char *dest, int flags, int mode) {
  (void)mode;
  /* libuv's Windows arm has no reflink: COPYFILE_FICLONE (2) falls back to
   * CopyFileW, COPYFILE_FICLONE_FORCE (4) is ENOSYS. */
  if ((flags & 4) != 0) return ENOSYS;
  WCHAR *from = scr_fsp_win_wide(src, strlen(src));
  if (from == NULL) return errno == 0 ? EIO : errno;
  WCHAR *to = scr_fsp_win_wide(dest, strlen(dest));
  if (to == NULL) {
    int e = errno == 0 ? EIO : errno;
    free(from);
    return e;
  }
  /* CopyFileW streams the bytes in the kernel and copies the source's
   * attributes; bFailIfExists is libuv's COPYFILE_EXCL. */
  BOOL ok = CopyFileW(from, to, (flags & 1) ? TRUE : FALSE);
  int e = ok ? 0 : scr_fsp_win_errno(GetLastError());
  if (!ok && e == EBUSY && scr_fsp_win_same_file(from, to)) e = 0;
  free(from);
  free(to);
  return e;
}
#else
/* Copies `in` to `out` through a fixed 64 KiB buffer: memory stays flat for
 * any file size. Both descriptors' offsets advance. */
static int scr_fsp_copy_bytes(int in, int out) {
  char buf[65536];
  for (;;) {
    ssize_t got = read(in, buf, sizeof buf);
    if (got < 0) {
      if (errno == EINTR) continue;
      return errno;
    }
    if (got == 0) return 0;
    ssize_t at = 0;
    while (at < got) {
      ssize_t wrote = write(out, buf + at, (size_t)(got - at));
      if (wrote < 0) {
        if (errno == EINTR) continue;
        return errno;
      }
      at += wrote;
    }
  }
}

/* copyFile(src, dest): stream the source into a created-or-truncated
 * destination carrying the source's permission bits, libuv's
 * uv_fs_copyfile contract behind Node. The destination opens with the
 * source's mode and is fchmod'ed to it so an existing destination takes
 * those bits too. A self-copy succeeds without touching the file. */
static int scr_fsp_copy_raw(const char *src, const char *dest, int flags, int mode) {
  (void)mode;
  int in = open(src, O_RDONLY | O_CLOEXEC);
  if (in < 0) return errno == 0 ? EIO : errno;
  struct stat st;
  if (fstat(in, &st) != 0) {
    int e = errno == 0 ? EIO : errno;
    close(in);
    return e;
  }
  int oflags = O_WRONLY | O_CREAT | O_CLOEXEC;
#ifdef O_EXCL
  if ((flags & 1) != 0) oflags |= O_EXCL;
#endif
  int out = open(dest, oflags, st.st_mode & 07777);
  if (out < 0) {
    int e = errno == 0 ? EIO : errno;
    close(in);
    return e;
  }
  struct stat dst;
  int e = 0;
  if (fstat(out, &dst) != 0) e = errno == 0 ? EIO : errno;
  else if (st.st_dev == dst.st_dev && st.st_ino == dst.st_ino) {
    close(in);
    close(out);
    return 0;
  }
  if (!e && ftruncate(out, 0) != 0) e = errno == 0 ? EIO : errno;
  if (!e && fchmod(out, st.st_mode & 07777) != 0) e = errno == 0 ? EIO : errno;
  bool cloned = false;
  if (!e && (flags & 6) != 0) {
#if defined(__linux__) && defined(FICLONE)
    if (ioctl(out, FICLONE, in) == 0) cloned = true;
    else if ((flags & 4) != 0) e = errno == 0 ? EIO : errno;
#else
    if ((flags & 4) != 0) e = ENOSYS;
#endif
  }
  if (!e && !cloned) e = scr_fsp_copy_bytes(in, out);
  close(in);
  if (close(out) != 0 && !e) e = errno == 0 ? EIO : errno;
  return e;
}
#endif

/* libuv sorts POSIX scandir names by raw bytes before decoding; match it so
 * readdir lists the same order as canary and Node. */
static int scr_fsp_dir_entry_cmp(const void *a, const void *b) {
  return strcmp(((const ScrRawDirEntry *)a)->raw, ((const ScrRawDirEntry *)b)->raw);
}

/* fs.rm's retry set: the errors a transient holder of the entry clears, and
 * the only ones Node retries. */
static bool scr_fsp_rm_retryable(int e) {
  return e == EBUSY || e == EMFILE || e == ENFILE || e == ENOTEMPTY || e == EPERM;
}

/* One worker-thread attempt of the rm job. The whole attempt is repeated by
 * the job's retry loop, the way the sync lane's scr_fs_rm_opts_retry repeats
 * it: same errors, same linear backoff. */
static void scr_fsp_rm_attempt(ScrFspJob *job) {
  if ((job->sub_mode & 1) == 0) {
#if defined(_WIN32)
    int link = scr_fsp_win_remove_link(job->path1, job->path1_len);
    if (link != 0) {
      job->err = link < 0 ? (errno == 0 ? EIO : errno) : 0;
      job->err_syscall = "unlink";
      return;
    }
#endif
    ScrRawStats st;
    int e = scr_fsp_do_stat(job->path1, true, &st);
    job->err_syscall = "lstat";
    if (e == 0 && st.is_dir) {
      job->err = EISDIR;
      job->err_kind = SCR_FSP_ERR_EISDIR;
      job->err_syscall = "rm";
    } else if (e == ENOENT && (job->sub_mode & 2) != 0) {
      job->err = 0;
    } else {
      job->err = e;
      if (job->err == 0) {
#if defined(_WIN32)
        WCHAR *wide = scr_fsp_win_wide(job->path1, job->path1_len);
        if (wide == NULL) {
          job->err = errno == 0 ? EIO : errno;
        } else {
          int rc = _wunlink(wide);
          int unlink_error = errno;
          free(wide);
          job->err = rc == 0 ? 0 : (unlink_error == 0 ? EIO : unlink_error);
        }
#else
        job->err = unlink(job->path1) == 0 ? 0 : (errno == 0 ? EIO : errno);
#endif
        if (job->err != 0) job->err_syscall = "unlink";
      }
    }
    return;
  }
  /* Node's recursive rm also reports a missing root as an lstat failure;
   * the walk itself reports its own syscall below. */
  ScrRawStats st;
  int e = scr_fsp_do_stat(job->path1, true, &st);
  job->err_syscall = "lstat";
  if (e != 0) {
    job->err = ((job->sub_mode & 2) != 0 && e == ENOENT) ? 0 : e;
    return;
  }
  job->err = scr_fsp_rm_recursive(job->path1, (job->sub_mode & 2) != 0);
  if (job->err != 0) job->err_syscall = "rm";
}

/* The worker half: plain C only. */
static void scr_fsp_job_work(void *payload) {
  ScrFspJob *job = payload;
  switch (job->kind) {
    case SCR_FSP_READ_FILE: {
      bool too_large = false;
      uint64_t too_large_size = 0;
      job->err =
          scr_fsp_read_all(job->path1, &job->out_bytes, &job->out_len, &too_large, &too_large_size);
      if (too_large) {
        job->err_kind = SCR_FSP_ERR_FILE_TOO_LARGE;
        job->too_large_size = too_large_size;
      }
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
      /* Wide directory walk rooted at the requested path: the ANSI
       * _findfirst("*") form lists the process's working directory, and
       * UTF-8 names must survive conversion on the way in and out. */
      WCHAR *base = scr_fsp_win_wide(job->path1, job->path1_len);
      if (base == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      size_t base_len = wcslen(base);
      WCHAR *pattern = malloc((base_len + 3) * sizeof *pattern);
      if (pattern == NULL) {
        free(base);
        job->err = ENOMEM;
        break;
      }
      memcpy(pattern, base, base_len * sizeof *pattern);
      if (base_len > 0 && pattern[base_len - 1] != L'\\' && pattern[base_len - 1] != L'/')
        pattern[base_len++] = L'\\';
      pattern[base_len++] = L'*';
      pattern[base_len] = L'\0';
      free(base);
      struct _wfinddata_t data;
      intptr_t handle = _wfindfirst(pattern, &data);
      free(pattern);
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
        if (wcscmp(data.name, L".") == 0 || wcscmp(data.name, L"..") == 0) continue;
        if (job->out_count == cap) {
          if (cap > SIZE_MAX / 2 / sizeof *job->out_entries) {
            job->err = ENOMEM;
            break;
          }
          size_t next_cap = cap * 2;
          ScrRawDirEntry *grown = realloc(job->out_entries, next_cap * sizeof *grown);
          if (grown == NULL) {
            job->err = ENOMEM;
            break;
          }
          job->out_entries = grown;
          cap = next_cap;
        }
        size_t n = 0;
        char *copy = scr_fsp_win_utf8(data.name, (int)wcslen(data.name), &n);
        if (copy == NULL) {
          job->err = errno == 0 ? EIO : errno;
          break;
        }
        job->out_entries[job->out_count].raw = copy;
        job->out_entries[job->out_count].len = n;
        job->out_entries[job->out_count].kind =
            (data.attrib & _A_SUBDIR) != 0 ? (uint8_t)4 : (uint8_t)8;
        job->out_count++;
      } while (_wfindnext(handle, &data) == 0);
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
          if (cap > SIZE_MAX / 2 / sizeof *job->out_entries) {
            job->err = ENOMEM;
            break;
          }
          size_t next_cap = cap * 2;
          ScrRawDirEntry *grown = realloc(job->out_entries, next_cap * sizeof *grown);
          if (grown == NULL) {
            job->err = ENOMEM;
            break;
          }
          job->out_entries = grown;
          cap = next_cap;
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
      WCHAR *wide = scr_fsp_win_wide(job->path1, job->path1_len);
      if (wide == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      int rc = (job->sub_mode & 1) != 0 ? _wrmdir(wide) : _wunlink(wide);
      int op_error = errno;
      free(wide);
      errno = op_error;
#else
      int rc = (job->sub_mode & 1) != 0 ? rmdir(job->path1) : unlink(job->path1);
#endif
      job->err = rc == 0 ? 0 : (errno == 0 ? EIO : errno);
      job->err_syscall = (job->sub_mode & 1) != 0 ? "rmdir" : "unlink";
      break;
    }
    case SCR_FSP_RM: {
      /* Node retries a removal a transient holder blocks, waiting
       * retryDelay ms longer on each try (linear backoff). Both the retry
       * set and the ladder mirror the sync lane's scr_fs_rm_opts_retry. */
      long tries = job->max_retries > 0 ? job->max_retries : 0;
      for (long attempt = 0;; attempt++) {
        scr_fsp_rm_attempt(job);
        if (job->err == 0) break;
        if (!scr_fsp_rm_retryable(job->err) || attempt >= tries) break;
        long ms = (long)job->retry_delay_ms * (attempt + 1);
        if (ms > 0) {
          struct timespec pause;
          pause.tv_sec = ms / 1000;
          pause.tv_nsec = (ms % 1000) * 1000000L;
          nanosleep(&pause, NULL);
        }
        job->err = 0;
        job->err_kind = SCR_FSP_ERRNO;
        job->err_syscall = NULL;
      }
      break;
    }
    case SCR_FSP_RENAME: {
#if defined(_WIN32)
      WCHAR *from = scr_fsp_win_wide(job->path1, job->path1_len);
      WCHAR *to = from != NULL ? scr_fsp_win_wide(job->path2, job->path2_len) : NULL;
      if (from == NULL || to == NULL) {
        job->err = errno == 0 ? EIO : errno;
      } else {
        /* Node/libuv's win32 rename is MoveFileExW(REPLACE_EXISTING): the
         * CRT's _wrename refuses an existing destination and cannot move
         * directories between parents. Translate Win32 errors the same way
         * the sync lane's scr_fs_rename_raw does. */
        BOOL ok = MoveFileExW(from, to, MOVEFILE_REPLACE_EXISTING);
        job->err = ok ? 0 : scr_fsp_win_errno(GetLastError());
      }
      free(from);
      free(to);
#else
      job->err = rename(job->path1, job->path2) == 0 ? 0 : (errno == 0 ? EIO : errno);
#endif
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
      WCHAR *wide = scr_fsp_win_wide(job->path1, job->path1_len);
      if (wide == NULL) {
        job->err = errno == 0 ? EIO : errno;
      } else {
        int rc = _waccess(wide, (int)job->mode);
        int access_error = errno;
        free(wide);
        job->err = rc == 0 ? 0 : (access_error == 0 ? EIO : access_error);
      }
#else
      job->err = access(job->path1, (int)job->mode) == 0 ? 0 : (errno == 0 ? EIO : errno);
#endif
      job->err_syscall = "access";
      break;
    }
    case SCR_FSP_REALPATH: {
#if defined(_WIN32)
      /* Resolve through the filesystem: GetFinalPathNameByHandleW follows
       * every symlink/junction component (libuv's realpath), unlike
       * _fullpath's lexical answer. */
      WCHAR *wide = scr_fsp_win_wide(job->path1, job->path1_len);
      if (wide == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      HANDLE h = CreateFileW(wide, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                             OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
      free(wide);
      if (h == INVALID_HANDLE_VALUE) {
        job->err = scr_fsp_win_errno(GetLastError());
        break;
      }
      DWORD cap = 512;
      WCHAR *resolved = malloc((size_t)cap * sizeof *resolved);
      if (resolved == NULL) {
        CloseHandle(h);
        job->err = ENOMEM;
        break;
      }
      for (;;) {
        DWORD n = GetFinalPathNameByHandleW(h, resolved, cap, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
        if (n == 0) {
          job->err = scr_fsp_win_errno(GetLastError());
          break;
        }
        if (n < cap) break;
        WCHAR *grown = realloc(resolved, (size_t)(n + 1) * sizeof *grown);
        if (grown == NULL) {
          job->err = ENOMEM;
          break;
        }
        resolved = grown;
        cap = n + 1;
      }
      CloseHandle(h);
      if (job->err != 0) {
        free(resolved);
        break;
      }
      const WCHAR *path = resolved;
      if (path[0] == L'\\' && path[1] == L'\\' && path[2] == L'?' && path[3] == L'\\') {
        path += 4;
        /* \\?\UNC\server\share → \\server\share */
        if (path[0] == L'U' && path[1] == L'N' && path[2] == L'C' && path[3] == L'\\') {
          size_t rest = wcslen(path + 4);
          WCHAR *unc = malloc((rest + 3) * sizeof *unc);
          if (unc == NULL) {
            free(resolved);
            job->err = ENOMEM;
            break;
          }
          unc[0] = L'\\';
          unc[1] = L'\\';
          memcpy(unc + 2, path + 4, (rest + 1) * sizeof *unc);
          free(resolved);
          resolved = unc;
          path = resolved;
        }
      }
      size_t n = wcslen(path);
      char *bytes = scr_fsp_win_utf8(path, (int)n, &job->out_len);
      free(resolved);
      if (bytes == NULL) {
        job->err = errno == 0 ? EIO : errno;
        break;
      }
      job->out_bytes = (uint8_t *)bytes;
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
    if (job->err_kind == SCR_FSP_ERR_FILE_TOO_LARGE) {
      char msg[96];
      int n = snprintf(msg, sizeof msg, "File size (%llu) is greater than 2 GiB",
                       (unsigned long long)job->too_large_size);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, n > 0 ? (size_t)n : 0, "ERR_FS_FILE_TOO_LARGE");
    } else if (job->err_kind == SCR_FSP_ERR_EISDIR) {
      /* Node's rm rejects a directory used without `recursive` with a
       * SystemError (ERR_FS_EISDIR), not the plain libuv error shape. */
      ScrStr *reason = scr_str_new("is a directory", 14);
      scr_fs_throw_system_error("ERR_FS_EISDIR", "Path is a directory", EISDIR,
                                job->err_syscall != NULL ? job->err_syscall : "rm", reason,
                                job->path1_str);
      scr_str_release(reason);
    } else if ((job->kind == SCR_FSP_COPYFILE || job->kind == SCR_FSP_RENAME) &&
               job->path2_str != NULL) {
      /* Node shapes these as "op 'src' -> 'dest'". */
      scr_fs_throw2(job->err, job->err_syscall != NULL ? job->err_syscall : "open",
                    job->path1_str, job->path2_str);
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
  if (!scr_bytes_validate_off("mode", mode, 4294967295.0))
    return scr_fsp_validation_failure();
  /* Snapshot the payload before allocating the job's promise: an
   * async_hooks init callback can transfer or detach a Uint8Array while
   * that promise is created, and the raw pointer would then name freed
   * storage. */
  uint8_t *owned = malloc(len == 0 ? 1 : len);
  if (owned == NULL) scr_trap("scriptc: out of memory\n");
  if (len > 0) memcpy(owned, data, len);
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_WRITE_FILE, path, entry);
  job->in_bytes = owned;
  job->in_len = len;
  /* Omitted calls pass 0666; an explicit mode of 0 is a real mode and must
   * not fall back to the default. Only NaN (an already-thrown option
   * getter) takes the default. */
  job->mode = mode == mode ? (uint32_t)mode : 0666u;
  job->oflags = O_WRONLY | O_CREAT | (append ? O_APPEND : O_TRUNC);
  if (exclusive != 0) job->oflags |= O_EXCL;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_submit(job);
  return p;
}

/* A JavaScript string writes its USVString bytes: a lone surrogate becomes
 * U+FFFD, as Node's UTF-8 encoder does, rather than WTF-8/CESU-8. */
static ScrPromise *scr_fsp_write_str(ScrStr *path, ScrStr *data, double mode, double exclusive,
                                     bool append, const char *entry) {
  char *owned = NULL;
  const char *bytes = scr_str_utf8(data, &owned);
  ScrPromise *p = scr_fsp_write_common(path, (const uint8_t *)bytes, data->len, mode, exclusive,
                                       append, entry);
  scr_str_utf8_end(owned);
  return p;
}

ScrPromise *scr_fsp_async_write_file(ScrStr *path, ScrStr *data) {
  return scr_fsp_write_str(path, data, 0666, 0, false, "writeFile");
}

ScrPromise *scr_fsp_async_write_file_mode(ScrStr *path, ScrStr *data, double mode) {
  return scr_fsp_write_str(path, data, mode, 0, false, "writeFile");
}

ScrPromise *scr_fsp_async_write_file_flags(ScrStr *path, ScrStr *data, double mode, double exclusive) {
  return scr_fsp_write_str(path, data, mode, exclusive, false, "writeFile");
}

ScrPromise *scr_fsp_async_write_file_bytes(ScrStr *path, ScrBytes *data) {
  return scr_fsp_write_common(path, data->data, data->len, 0666, 0, false, "writeFile");
}

ScrPromise *scr_fsp_async_write_file_flags_bytes(ScrStr *path, ScrBytes *data, double mode,
                                           double exclusive) {
  return scr_fsp_write_common(path, data->data, data->len, mode, exclusive, false, "writeFile");
}

ScrPromise *scr_fsp_async_append_file(ScrStr *path, ScrStr *data) {
  return scr_fsp_write_str(path, data, 0666, 0, true, "appendFile");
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
  /* Node validates options.mode as a 32-bit unsigned integer before it
   * touches the filesystem, the same ladder the sync lane runs, so a
   * negative, fractional or NaN mode rejects instead of creating a
   * directory. */
  double parsed;
  if (!scr_fs_mode_number_valid(mode, "options.mode", &parsed))
    return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_MKDIR, path, "mkdir");
  job->mode = (uint32_t)parsed;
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

static ScrPromise *scr_fsp_rm_common(ScrStr *path, bool recursive, bool force, double retries,
                                     double delay) {
  /* The path is checked before the retry options: Node reports a null-byte
   * path as ERR_INVALID_ARG_VALUE even when maxRetries is invalid (corpus
   * 6930). Then the same ladder and ERR_OUT_OF_RANGE shapes as fs.rmSync
   * (retryDelay first, then maxRetries), before any filesystem work. */
  if (!scr_fs_path_ok(path, "path")) return scr_fsp_validation_failure();
  if (!scr_bytes_validate_off("options.retryDelay", delay, 2147483647.0) ||
      !scr_bytes_validate_off("options.maxRetries", retries, 4294967295.0))
    return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_RM, path, "rm");
  job->sub_mode = (uint8_t)((recursive ? 1 : 0) | (force ? 2 : 0));
  job->max_retries = retries > 0 ? (long)retries : 0;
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

/* Node's copyFile/access mode conversion: truncate toward zero, then
 * require [0, 7]. Non-finite values take the short ERR_OUT_OF_RANGE text. */
static bool scr_fsp_mode_bits(double mode, uint32_t *out) {
  if (!isfinite(mode)) {
    static const char text[] = "mode is out of range";
    scr_throw_error_msg_code(SCR_ERR_RANGE, text, sizeof text - 1, "ERR_OUT_OF_RANGE");
    return false;
  }
  double truncated = trunc(mode);
  if (truncated < 0 || truncated > 7) {
    static const char text[] = "mode is out of range: >= 0 && <= 7";
    scr_throw_error_msg_code(SCR_ERR_RANGE, text, sizeof text - 1, "ERR_OUT_OF_RANGE");
    return false;
  }
  *out = (uint32_t)truncated;
  return true;
}

static ScrPromise *scr_fsp_copy_common(ScrStr *src, ScrStr *dest, double mode) {
  uint32_t flags;
  /* Node's copyFile flag check runs before the paths and before any
   * filesystem work, after truncating a fractional value. */
  if (!scr_fsp_mode_bits(mode, &flags)) return scr_fsp_validation_failure();
  if (!scr_fs_path_ok(src, "src") || !scr_fs_path_ok(dest, "dest"))
    return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_COPYFILE, src, "copyFile");
  job->path2_str = scr_str_retain(dest);
  job->path2 = scr_fsp_copy_path(dest, &job->path2_len);
  job->mode = flags;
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
  uint32_t bits;
  /* Same GetValidFileMode check the sync lane runs before touching the
   * filesystem, so an out-of-range mode fails as Node's RangeError
   * rather than reaching access(2) and surfacing EINVAL. */
  if (!scr_fsp_mode_bits(mode, &bits)) return scr_fsp_validation_failure();
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_ACCESS, path, "access");
  job->mode = bits;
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
