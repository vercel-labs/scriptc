/* The fs/promises FileHandle slice. Kept in its own gated translation unit
 * so programs that never open a handle retain the base runtime's size class.
 * Operations settle through scr_async.c's ordinary promise helpers: a pending
 * synchronous exception becomes a rejection with the same Error payload. */
#include "scr_runtime.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
#include <io.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

#ifndef O_BINARY
#define O_BINARY 0
#endif
/* A non-blocking open is a POSIX FIFO guarantee the callers below rely on
 * (the flag has no effect on a regular file or a directory); the Windows
 * CRT, which has no O_NONBLOCK, keeps the plain flag. */
#ifndef O_NONBLOCK
#define O_NONBLOCK 0
#endif
#ifndef O_SYNC
#define O_SYNC 0
#endif
/* The descriptor a Blob keeps must not survive an exec: a child spawned
 * between the open and a later fcntl would inherit it. O_CLOEXEC (POSIX) and
 * the Windows CRT's _O_NOINHERIT are part of the open itself, so no window
 * exists; a platform with neither keeps the caller's fcntl-based close-on-
 * exec. */
#if defined(_WIN32) && defined(_O_NOINHERIT)
#define SCR_FILE_HANDLE_NOINHERIT _O_NOINHERIT
#elif defined(O_CLOEXEC)
#define SCR_FILE_HANDLE_NOINHERIT O_CLOEXEC
#else
#define SCR_FILE_HANDLE_NOINHERIT 0
#endif

/* One shared mutable descriptor slot gives aliases Node's close/fd behavior.
 * The last native reference closes a still-open descriptor; explicit close
 * reports errors through its promise wrapper instead. */
struct ScrFileHandle {
  size_t rc;
  int fd;
  /* Node's kRefs: the handle itself counts 1, every stream over it one
   * more. close() resolves once the count reaches zero. */
  size_t refs;
  bool locked; /* readableWebStream opened a stream on it */
  ScrFileHandleHook *hooks; /* 'close' listeners (the streams' close()) */
  ScrPromise *close_wait;   /* close() waiting for the streams, or NULL */
};

struct ScrFileHandleHook {
  void (*fn)(void *ctx);
  void *ctx;
  ScrFileHandleHook *next;
};

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} ScrFileHandleBuf;

static void scr_file_handle_buf_grow(ScrFileHandleBuf *b, size_t need) {
  if (need <= b->cap - b->len) return;
  if (need > SIZE_MAX - b->len) scr_trap("scriptc: out of memory\n");
  size_t want = b->len + need;
  size_t cap = b->cap ? b->cap : 64;
  while (cap < want) {
    if (cap > SIZE_MAX / 2) {
      cap = want;
      break;
    }
    cap *= 2;
  }
  char *data = realloc(b->data, cap);
  if (!data) scr_trap("scriptc: out of memory\n");
  b->data = data;
  b->cap = cap;
}

static void scr_file_handle_buf_bytes(ScrFileHandleBuf *b, const char *data,
                                      size_t len) {
  scr_file_handle_buf_grow(b, len);
  memcpy(b->data + b->len, data, len);
  b->len += len;
}

static void scr_file_handle_buf_cstr(ScrFileHandleBuf *b, const char *data) {
  scr_file_handle_buf_bytes(b, data, strlen(data));
}

static void scr_file_handle_buf_char(ScrFileHandleBuf *b, char c) {
  scr_file_handle_buf_bytes(b, &c, 1);
}

static bool scr_file_handle_has_dollar_brace(const ScrStr *value) {
  for (size_t i = 0; i + 1 < value->len; i++) {
    if (value->data[i] == '$' && value->data[i + 1] == '{') return true;
  }
  return false;
}

static char scr_file_handle_inspect_quote(const ScrStr *value) {
  if (!memchr(value->data, '\'', value->len)) return '\'';
  if (!memchr(value->data, '"', value->len)) return '"';
  if (!memchr(value->data, '`', value->len) &&
      !scr_file_handle_has_dollar_brace(value)) {
    return '`';
  }
  return '\'';
}

/* Node's ERR_INVALID_ARG_VALUE renderer runs util.inspect on the value and
 * truncates that rendered text to 128 UTF-16 units before appending "...".
 * FileHandle flags and paths use the static ScrStr representation, so this
 * scalar slice is all this translation unit needs from the optional inspect
 * runtime. */
static ScrStr *scr_file_handle_inspect(const ScrStr *value) {
  ScrFileHandleBuf b = {0};
  char quote = scr_file_handle_inspect_quote(value);
  scr_file_handle_buf_char(&b, quote);
  for (size_t i = 0; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if (c == '\\' || (c == '\'' && quote == '\'')) {
      scr_file_handle_buf_char(&b, '\\');
      scr_file_handle_buf_char(&b, (char)c);
    } else if (c == '\b') {
      scr_file_handle_buf_cstr(&b, "\\b");
    } else if (c == '\t') {
      scr_file_handle_buf_cstr(&b, "\\t");
    } else if (c == '\n') {
      scr_file_handle_buf_cstr(&b, "\\n");
    } else if (c == '\f') {
      scr_file_handle_buf_cstr(&b, "\\f");
    } else if (c == '\r') {
      scr_file_handle_buf_cstr(&b, "\\r");
    } else if (c < 0x20 || c == 0x7f) {
      char escaped[5];
      int len = snprintf(escaped, sizeof escaped, "\\x%02X", c);
      scr_file_handle_buf_bytes(&b, escaped, (size_t)len);
    } else if (c == 0xc2 && i + 1 < value->len &&
               (unsigned char)value->data[i + 1] >= 0x80 &&
               (unsigned char)value->data[i + 1] <= 0x9f) {
      char escaped[5];
      int len = snprintf(escaped, sizeof escaped, "\\x%02X",
                         (unsigned char)value->data[++i]);
      scr_file_handle_buf_bytes(&b, escaped, (size_t)len);
    } else {
      scr_file_handle_buf_char(&b, (char)c);
    }
  }
  scr_file_handle_buf_char(&b, quote);
  ScrStr *full = scr_str_new(b.data ? b.data : "", b.len);
  free(b.data);
  if (scr_str_utf16_len(full) <= 128) return full;
  ScrStr *head = scr_str_slice(full, 0, 128);
  scr_str_release(full);
  ScrFileHandleBuf truncated = {0};
  scr_file_handle_buf_bytes(&truncated, head->data, head->len);
  scr_file_handle_buf_cstr(&truncated, "...");
  scr_str_release(head);
  ScrStr *out = scr_str_new(truncated.data, truncated.len);
  free(truncated.data);
  return out;
}

static void scr_file_handle_arg_value_error(const char *prefix,
                                            const ScrStr *value) {
  ScrStr *inspected = scr_file_handle_inspect(value);
  ScrFileHandleBuf msg = {0};
  scr_file_handle_buf_cstr(&msg, prefix);
  scr_file_handle_buf_bytes(&msg, inspected->data, inspected->len);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg.data, msg.len,
                           "ERR_INVALID_ARG_VALUE");
  free(msg.data);
  scr_str_release(inspected);
}

static bool scr_file_handle_flag_eq(const ScrStr *flags, const char *want) {
  size_t len = strlen(want);
  return flags->len == len && memcmp(flags->data, want, len) == 0;
}

static void scr_file_handle_invalid_flags(const ScrStr *flags) {
  scr_file_handle_arg_value_error(
      "The argument 'flags' is invalid. Received ", flags);
}

static bool scr_file_handle_path_valid(const ScrStr *path) {
  if (!memchr(path->data, 0, path->len)) return true;
  scr_file_handle_arg_value_error(
      "The argument 'path' must be a string, Uint8Array, or URL without null bytes. Received ",
      path);
  return false;
}

static int scr_file_handle_open_flags(ScrStr *flags) {
  int of;
  if (scr_file_handle_flag_eq(flags, "r")) of = O_RDONLY;
  else if (scr_file_handle_flag_eq(flags, "rs") || scr_file_handle_flag_eq(flags, "sr")) of = O_RDONLY | O_SYNC;
  else if (scr_file_handle_flag_eq(flags, "r+")) of = O_RDWR;
  else if (scr_file_handle_flag_eq(flags, "rs+") || scr_file_handle_flag_eq(flags, "sr+")) of = O_RDWR | O_SYNC;
  else if (scr_file_handle_flag_eq(flags, "w")) of = O_TRUNC | O_CREAT | O_WRONLY;
  else if (scr_file_handle_flag_eq(flags, "wx") || scr_file_handle_flag_eq(flags, "xw")) of = O_TRUNC | O_CREAT | O_WRONLY | O_EXCL;
  else if (scr_file_handle_flag_eq(flags, "w+")) of = O_TRUNC | O_CREAT | O_RDWR;
  else if (scr_file_handle_flag_eq(flags, "wx+") || scr_file_handle_flag_eq(flags, "xw+")) of = O_TRUNC | O_CREAT | O_RDWR | O_EXCL;
  else if (scr_file_handle_flag_eq(flags, "a")) of = O_APPEND | O_CREAT | O_WRONLY;
  else if (scr_file_handle_flag_eq(flags, "ax") || scr_file_handle_flag_eq(flags, "xa")) of = O_APPEND | O_CREAT | O_WRONLY | O_EXCL;
  else if (scr_file_handle_flag_eq(flags, "as") || scr_file_handle_flag_eq(flags, "sa")) of = O_APPEND | O_CREAT | O_WRONLY | O_SYNC;
  else if (scr_file_handle_flag_eq(flags, "a+")) of = O_APPEND | O_CREAT | O_RDWR;
  else if (scr_file_handle_flag_eq(flags, "ax+") || scr_file_handle_flag_eq(flags, "xa+")) of = O_APPEND | O_CREAT | O_RDWR | O_EXCL;
  else if (scr_file_handle_flag_eq(flags, "as+") || scr_file_handle_flag_eq(flags, "sa+")) of = O_APPEND | O_CREAT | O_RDWR | O_SYNC;
  else {
    scr_file_handle_invalid_flags(flags);
    return -1;
  }
  return of;
}

static bool scr_file_handle_mode_valid(double mode) {
  char msg[160];
  char recv[48];
  scr_num_received(mode, recv);
  if (!(isfinite(mode) && trunc(mode) == mode)) {
    int len = snprintf(msg, sizeof msg,
                       "The value of \"mode\" is out of range. It must be an integer. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (mode < 0 || mode > 4294967295.0) {
    int len = snprintf(msg, sizeof msg,
                       "The value of \"mode\" is out of range. It must be >= 0 && <= 4294967295. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

ScrFileHandle *scr_file_handle_open(ScrStr *path, ScrStr *flags, double mode) {
  scr_file_handle_dyn_install();
  if (!scr_file_handle_path_valid(path)) return NULL;
  int of = scr_file_handle_open_flags(flags);
  if (of < 0) return NULL;
  if (!scr_file_handle_mode_valid(mode)) return NULL;
  int fd = open(path->data, of | O_BINARY | SCR_FILE_HANDLE_NOINHERIT, (mode_t)mode);
  if (fd < 0) {
    scr_fs_throw(errno, "open", path);
    return NULL;
  }
  ScrFileHandle *h = calloc(1, sizeof(ScrFileHandle));
  if (!h) scr_trap("scriptc: out of memory\n");
  h->rc = 1;
  h->fd = fd;
  h->refs = 1;
  return h;
}

/* A read-only open that cannot park the event loop on a FIFO's writer and
 * that a child can never inherit. fs.openAsBlob keeps this descriptor for
 * the Blob's life, so the non-blocking flag needs no clearing: opening a
 * FIFO without a writer answers at once instead of waiting, as Node's open
 * does off the event loop. A regular file, a directory and a device open the
 * same way. */
ScrFileHandle *scr_file_handle_open_read_only_nonblocking(ScrStr *path) {
  scr_file_handle_dyn_install();
  if (!scr_file_handle_path_valid(path)) return NULL;
  int fd = open(path->data, O_RDONLY | O_NONBLOCK | O_BINARY | SCR_FILE_HANDLE_NOINHERIT);
  if (fd < 0) {
    scr_fs_throw(errno, "open", path);
    return NULL;
  }
  ScrFileHandle *h = calloc(1, sizeof(ScrFileHandle));
  if (!h) scr_trap("scriptc: out of memory\n");
  h->rc = 1;
  h->fd = fd;
  h->refs = 1;
  return h;
}

ScrFileHandle *scr_file_handle_retain(ScrFileHandle *h) {
  if (h->rc != SIZE_MAX) h->rc++;
  return h;
}

void scr_file_handle_release(ScrFileHandle *h) {
  if (!h || h->rc == SIZE_MAX) return;
  if (--h->rc != 0) return;
  if (h->fd >= 0) (void)close(h->fd);
  while (h->hooks) {
    ScrFileHandleHook *next = h->hooks->next;
    free(h->hooks);
    h->hooks = next;
  }
  if (h->close_wait) scr_promise_release(h->close_wait);
  free(h);
}

void *scr_file_handle_retain_v(void *p) { return scr_file_handle_retain(p); }
void scr_file_handle_release_v(void *p) { scr_file_handle_release(p); }

double scr_file_handle_fd(ScrFileHandle *h) { return (double)h->fd; }

static bool scr_file_handle_require_open(ScrFileHandle *h) {
  if (h->fd >= 0) return true;
  static const char msg[] = "file closed";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "EBADF");
  return false;
}

void scr_file_handle_close(ScrFileHandle *h) {
  if (h->fd < 0) return; /* Node's FileHandle.close() is idempotent. */
  int fd = h->fd;
  h->fd = -1;
  scr_fs_close((double)fd);
}

/* FileHandle.close() with Node's reference count: the last reference
 * closes the descriptor; while streams hold the handle the promise waits
 * for them. Either way 'close' runs the streams' close(). */
static ScrPromise *scr_file_handle_close_refs(ScrFileHandle *h, int *detached) {
  if (h->fd < 0) return scr_promise_settled_void();
  if (h->close_wait) return scr_promise_retain(h->close_wait);
  ScrPromise *out;
  if (h->refs > 0) h->refs--;
  if (h->refs == 0) {
    if (detached) {
      *detached = h->fd; /* the stream closes it on the worker pool */
      h->fd = -1;
    } else {
      scr_file_handle_close(h);
      if (scr_exc_pending()) return NULL;
    }
    out = scr_promise_settled_void();
  } else {
    h->close_wait = scr_promise_new();
    out = scr_promise_retain(h->close_wait);
  }
  scr_file_handle_retain(h);
  for (ScrFileHandleHook *k = h->hooks; k && !scr_exc_pending();) {
    ScrFileHandleHook *next = k->next;
    k->fn(k->ctx);
    k = next;
  }
  scr_file_handle_release(h);
  return out;
}

void scr_file_handle_ref(ScrFileHandle *h) { h->refs++; }

/* kUnref then close() for a stream over the handle: answers the
 * descriptor the caller closes, or -1 while other references remain. */
int scr_file_handle_stream_unref(ScrFileHandle *h) {
  if (h->fd < 0) return -1;
  if (h->refs > 0) h->refs--;
  if (h->refs == 0) {
    int fd = h->fd;
    h->fd = -1;
    if (h->close_wait) {
      ScrPromise *w = h->close_wait;
      h->close_wait = NULL;
      scr_promise_fulfill_void(w);
      scr_promise_release(w);
    }
    return fd;
  }
  int fd = -1;
  ScrPromise *p = scr_file_handle_close_refs(h, &fd);
  if (p) scr_promise_release(p);
  return fd;
}


bool scr_file_handle_is_locked(const ScrFileHandle *h) { return h->locked; }
void scr_file_handle_lock(ScrFileHandle *h) { h->locked = true; }

ScrFileHandleHook *scr_file_handle_on_close(ScrFileHandle *h, void (*fn)(void *ctx), void *ctx) {
  ScrFileHandleHook *k = malloc(sizeof *k);
  if (!k) scr_trap("scriptc: out of memory\n");
  k->fn = fn;
  k->ctx = ctx;
  k->next = h->hooks;
  h->hooks = k;
  return k;
}

void scr_file_handle_off_close(ScrFileHandle *h, ScrFileHandleHook *hook) {
  for (ScrFileHandleHook **p = &h->hooks; *p; p = &(*p)->next) {
    if (*p == hook) {
      *p = hook->next;
      free(hook);
      return;
    }
  }
}

double scr_file_handle_read(ScrFileHandle *h, ScrBytes *buf, double offset,
                            double length, double position,
                            bool length_default) {
  if (!scr_file_handle_require_open(h)) return 0;
  if (buf->len == 0) {
    /* FileHandle.read's empty-buffer ladder differs from readSync's generic
     * window check: validate offset intrinsically first, then a zero request
     * succeeds without consulting position/the descriptor; every other
     * request rejects with Node's dedicated invalid-buffer error. Reusing a
     * zero-length read performs exactly that offset-only validation. */
    double checked = scr_fs_read_sync((double)h->fd, buf, offset, 0, position);
    if (scr_exc_pending()) return 0;
    if ((!length_default && length >= 0 && length < 1) ||
        (length_default && offset == 0)) {
      return checked;
    }
    static const char msg[] =
        "The argument 'buffer' is empty and cannot be written. Received <Buffer >";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1,
                             "ERR_INVALID_ARG_VALUE");
    return 0;
  }
  if (length_default && isfinite(offset) && trunc(offset) == offset &&
      offset >= 0 && offset <= (double)buf->len) {
    length = (double)buf->len - offset;
  }
  return scr_fs_read_sync((double)h->fd, buf, offset, length, position);
}

double scr_file_handle_write_bytes(ScrFileHandle *h, ScrBytes *buf,
                                   double offset, double length,
                                   double position, bool length_default) {
  if (!scr_file_handle_require_open(h)) return 0;
  /* Node completes an empty Buffer write before validating offset/length/
   * position or testing whether the descriptor is writable. */
  if (buf->len == 0) return 0;
  if (length_default && isfinite(offset) && trunc(offset) == offset &&
      offset >= 0 && offset <= (double)buf->len) {
    length = (double)buf->len - offset;
  }
  return scr_fs_write_sync((double)h->fd, buf, offset, length, position);
}

double scr_file_handle_write_str(ScrFileHandle *h, ScrStr *data,
                                 double position, ScrStr *encoding) {
  if (!scr_file_handle_require_open(h)) return 0;
  return scr_fs_write_str_sync((double)h->fd, data, position, encoding);
}

ScrStr *scr_file_handle_read_file(ScrFileHandle *h) {
  if (!scr_file_handle_require_open(h)) return NULL;
  if (!scr_fs_read_size_ok(h->fd, false)) return NULL;
  return scr_fs_read_fd((double)h->fd);
}

ScrBytes *scr_file_handle_read_file_bytes(ScrFileHandle *h) {
  if (!scr_file_handle_require_open(h)) return NULL;
  return scr_fs_read_fd_bytes((double)h->fd);
}

static void scr_file_handle_write_all(ScrFileHandle *h, const void *data,
                                      size_t length) {
  if (!scr_file_handle_require_open(h)) return;
  ScrBytes bytes = {.rc = SIZE_MAX, .len = length, .elem = SCR_BYTES_U8, .data = (uint8_t *)data};
  size_t at = 0;
  while (at < length) {
    double count = scr_fs_write_sync((double)h->fd, &bytes, (double)at,
                                     (double)(length - at), -1);
    if (scr_exc_pending()) return;
    if (count <= 0) {
      static const char msg[] = "EIO: i/o error, write";
      scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "EIO");
      return;
    }
    at += (size_t)count;
  }
}

void scr_file_handle_write_file(ScrFileHandle *h, ScrStr *data) {
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_file_handle_write_all(h, bytes, data->len);
  scr_str_utf8_end(owned);
}

void scr_file_handle_write_file_bytes(ScrFileHandle *h, ScrBytes *data) {
  SCR_BYTES_SNAPSHOT(data);
  scr_file_handle_write_all(h, data->data,
                            data->len * scr_bytes_elem_size(data->elem));
}

/* FileHandle.writeFile over a checked data argument: a string or any
 * Buffer/TypedArray/DataView, whose bytes are written as they are. */
/* A string written with the encoding the record named: utf8 (and the
 * absent default) copies its bytes, every other name encodes them, so the
 * checked-dynamic path writes what the statically-string path writes. */
static void scr_file_handle_write_str_encoded(ScrFileHandle *h, ScrStr *data, ScrStr *encoding) {
  if (encoding->len == 0 || scr_bytes_encoding_is_utf8(encoding)) {
    scr_file_handle_write_file(h, data);
    return;
  }
  ScrBytes *bytes = scr_bytes_from_str(data, encoding);
  if (bytes) {
    scr_file_handle_write_file_bytes(h, bytes);
    scr_bytes_release(bytes);
  }
}

static void scr_file_handle_write_file_data(ScrFileHandle *h, const ScrDyn *data,
                                            ScrStr *encoding) {
  if (data->kind == SCR_DYN_STR) {
    scr_file_handle_write_str_encoded(h, data->v.str, encoding);
    return;
  }
  if (data->kind == SCR_DYN_BYTES) {
    scr_file_handle_write_file_bytes(h, data->v.bytes);
    return;
  }
  scr_dyn_arg_type_fail("data", "of type string or an instance of Buffer, TypedArray, or DataView",
                        data);
}

ScrStats *scr_file_handle_stat(ScrFileHandle *h) {
  if (!scr_file_handle_require_open(h)) return NULL;
  int err = 0;
  ScrStats *out = scr_stats_of_fd(h->fd, &err);
  if (!out) {
    const char *name = err == EBADF ? "EBADF" : err == EIO ? "EIO" : "EUNKNOWN";
    const char *text = err == EBADF ? "bad file descriptor" :
                       err == EIO ? "i/o error" : strerror(err);
    char msg[256];
    int len = snprintf(msg, sizeof msg, "%s: %s, fstat", name, text);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)len, name);
    return NULL;
  }
  return out;
}

ScrPromise *scr_fsp_open(ScrStr *path, ScrStr *flags, double mode) {
  ScrFileHandle *h = scr_file_handle_open(path, flags, mode);
  return scr_promise_settled_ref(h, &scr_file_handle_retain_v,
                                 &scr_file_handle_release_v, NULL);
}

ScrPromise *scr_file_handle_close_promise(ScrFileHandle *h) {
  ScrPromise *p = scr_file_handle_close_refs(h, NULL);
  return p ? p : scr_promise_settled_void();
}

ScrPromise *scr_file_handle_sync_promise(ScrFileHandle *h) {
  if (scr_file_handle_require_open(h)) scr_fs_fsync((double)h->fd);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_datasync_promise(ScrFileHandle *h) {
  if (scr_file_handle_require_open(h)) scr_fs_fdatasync((double)h->fd);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_truncate_promise(ScrFileHandle *h, double length) {
  if (scr_file_handle_require_open(h)) scr_fs_ftruncate((double)h->fd, length);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_chmod_promise(ScrFileHandle *h, double mode) {
  if (scr_file_handle_require_open(h) && scr_file_handle_mode_valid(mode))
    scr_fs_fchmod((double)h->fd, mode);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_chown_promise(ScrFileHandle *h, double uid, double gid) {
  if (scr_file_handle_require_open(h)) scr_fs_fchown((double)h->fd, uid, gid);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_utimes_promise(ScrFileHandle *h, const ScrDyn *atime, const ScrDyn *mtime) {
  if (scr_file_handle_require_open(h)) {
    double access = scr_fs_timestamp_value(atime, "atime");
    if (!scr_exc_pending()) {
      double modified = scr_fs_timestamp_value(mtime, "mtime");
      if (!scr_exc_pending()) scr_fs_futimes((double)h->fd, access, modified);
    }
  }
  return scr_promise_settled_void();
}

double scr_file_handle_readv(ScrFileHandle *h, ScrArr *buffers, double position) {
  if (!scr_file_handle_require_open(h)) return 0;
  return scr_fs_readv_sync((double)h->fd, buffers, position);
}

double scr_file_handle_writev(ScrFileHandle *h, ScrArr *buffers, double position) {
  if (!scr_file_handle_require_open(h)) return 0;
  return scr_fs_writev_sync((double)h->fd, buffers, position);
}

ScrPromise *scr_file_handle_read_file_promise(ScrFileHandle *h,
                                              ScrStr *encoding) {
  /* Node checks the handle before it validates the options, then decodes
   * the bytes with the encoding the record named (utf8 by default). */
  if (!scr_file_handle_require_open(h)) return scr_promise_settled_str(NULL);
  return scr_promise_settled_str(scr_fs_read_fd_encoded_checked((double)h->fd, encoding));
}

ScrPromise *scr_file_handle_read_file_bytes_promise(ScrFileHandle *h,
                                                    ScrStr *encoding) {
  (void)encoding; /* evaluates the explicit undefined/null default in order */
  ScrBytes *data = scr_file_handle_read_file_bytes(h);
  return scr_promise_settled_ref(data, &scr_bytes_retain_v,
                                 &scr_bytes_release_v, NULL);
}

/* The write family's shared front: Node checks the handle, then validates
 * the encoding name (getOptions runs assertEncoding whatever the data
 * kind), and only then writes. The name selects the codec for string data
 * and has no effect on bytes; utf8 (and the absent default) copies the
 * string's bytes without an intermediate Buffer. */
static bool scr_file_handle_write_encoding_ok(ScrFileHandle *h, ScrStr *encoding) {
  if (!scr_file_handle_require_open(h)) return false;
  scr_fs_check_read_encoding(encoding);
  return !scr_exc_pending();
}

ScrPromise *scr_file_handle_write_file_promise(ScrFileHandle *h,
                                               ScrStr *data,
                                               ScrStr *encoding) {
  if (!scr_file_handle_write_encoding_ok(h, encoding)) return scr_promise_settled_void();
  scr_file_handle_write_str_encoded(h, data, encoding);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_write_file_bytes_promise(ScrFileHandle *h,
                                                     ScrBytes *data,
                                                     ScrStr *encoding) {
  if (!scr_file_handle_write_encoding_ok(h, encoding)) return scr_promise_settled_void();
  scr_file_handle_write_file_bytes(h, data);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_write_file_data_promise(ScrFileHandle *h,
                                                    const ScrDyn *data,
                                                    ScrStr *encoding) {
  if (!scr_file_handle_write_encoding_ok(h, encoding)) return scr_promise_settled_void();
  scr_file_handle_write_file_data(h, data, encoding);
  return scr_promise_settled_void();
}

ScrPromise *scr_file_handle_stat_promise(ScrFileHandle *h) {
  ScrStats *st = scr_file_handle_stat(h);
  return scr_promise_settled_ref(st, &scr_stats_retain_v,
                                 &scr_stats_release_v, NULL);
}

/* FileHandle.stat(options): Node reads bigint before the stat (a throwing
 * getter rejects), and the call's type names the member table. */
/* The bigint member read Node's getOptions performs before FileHandle.stat:
 * a getter runs (its throw rejects), and the value itself is not needed
 * because the call's own type names the member table. */
static void scr_fh_read_bigint(const ScrDyn *options) {
  /* undefined is the absent option; null is Node's TypeError (it reads
   * bigint off the value, so a null options throws the property-read
   * TypeError and rejects). */
  if (options == NULL || options->kind == SCR_DYN_UNDEF) return;
  ScrStr *name = scr_str_new("bigint", 6);
  ScrDyn *boxed = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrDyn *subject = (ScrDyn *)options;
  ScrDyn *value = scr_dyn_reflect_get(subject, boxed, subject);
  scr_dyn_release(boxed);
  if (value != NULL) scr_dyn_release(value);
}

ScrPromise *scr_file_handle_stat_opts_promise(ScrFileHandle *h,
                                              const ScrDyn *options) {
  /* Node validates the descriptor before the options: a closed handle
   * rejects EBADF and the bigint member is never read. */
  if (h->fd < 0) return scr_file_handle_stat_promise(h);
  scr_fh_read_bigint(options);
  /* A hostile options value (a primitive, a throwing getter) rejects the
   * promise; it must not answer a NULL the await would crash on. */
  if (scr_exc_pending()) return scr_promise_rejected_pending();
  return scr_file_handle_stat_promise(h);
}

/* Boxes a rejected promise carrying the exception the call left pending. */
static ScrDyn *scr_file_handle_dyn_reject_pending(void) {
  ScrPromise *rejected = scr_promise_rejected_pending();
  ScrDyn *out = scr_dyn_new_promise(rejected);
  scr_promise_release(rejected);
  return out;
}

/* Boxes a promise-returning member's answer for an 'unknown' receiver. A
 * pending synchronous exception becomes the promise's rejection, as a
 * statically typed call's promise wrapper settles it. */
static ScrDyn *scr_file_handle_dyn_settle(ScrPromise *p) {
  if (scr_exc_pending()) {
    if (p != NULL) scr_promise_release(p);
    return scr_file_handle_dyn_reject_pending();
  }
  if (p == NULL) return NULL;
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

/* getOptions' assertEncoding over one encoding value: a falsy value keeps
 * Node's utf8 default, a name selects the codec, and anything else is Node's
 * ERR_INVALID_ARG_VALUE. +1, or NULL with the exception pending. */
static ScrStr *scr_file_handle_dyn_encoding_value(const ScrDyn *value) {
  if (!scr_dyn_truthy(value)) return scr_str_new("utf8", 4);
  if (value->kind != SCR_DYN_STR || !scr_bytes_is_encoding(value->v.str)) {
    scr_dyn_arg_value_fail("encoding", "is invalid encoding", value);
    return NULL;
  }
  return scr_str_retain(value->v.str);
}

/* FileHandle.writeFile(data[, options])'s encoding through an untyped
 * options argument: Node reads a string options as the encoding itself, an
 * object's own `encoding` member otherwise, and utf8 when the option is
 * absent or falsy. +1, or NULL with the exception pending. */
static ScrStr *scr_file_handle_dyn_write_encoding(const ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_UNDEF ||
      options->kind == SCR_DYN_NULL)
    return scr_str_new("utf8", 4);
  if (options->kind == SCR_DYN_STR)
    return scr_file_handle_dyn_encoding_value(options);
  if (options->kind == SCR_DYN_OBJ || options->kind == SCR_DYN_ARR) {
    ScrDyn *value = scr_dyn_obj_read(options, "encoding", 8);
    if (value == NULL) return scr_str_new("utf8", 4);
    ScrStr *encoding = scr_file_handle_dyn_encoding_value(value);
    scr_dyn_release(value);
    return encoding;
  }
  scr_dyn_arg_type_fail("options", "one of type string or object", options);
  return NULL;
}

/* getOptions' validateAbortSignal(options.signal) and checkAborted: an
 * aborted signal rejects the write before the descriptor is touched, with
 * Node's AbortError carrying the signal's reason as its cause. */
static bool scr_file_handle_dyn_write_signal_ok(const ScrDyn *options) {
  if (options == NULL ||
      (options->kind != SCR_DYN_OBJ && options->kind != SCR_DYN_ARR))
    return true;
  ScrDyn *signal = scr_dyn_obj_read(options, "signal", 6);
  if (signal == NULL || signal->kind == SCR_DYN_UNDEF) {
    if (signal != NULL) scr_dyn_release(signal);
    return true;
  }
  if (signal->kind != SCR_DYN_HANDLE ||
      signal->v.handle.tag != SCR_DYNH_ABORT_SIGNAL) {
    scr_dyn_arg_type_fail("options.signal", "an instance of AbortSignal", signal);
    scr_dyn_release(signal);
    return false;
  }
  ScrStr *aborted_key = scr_str_new("aborted", 7);
  ScrDyn *aborted = scr_dyn_handle_key_get(signal, aborted_key);
  scr_str_release(aborted_key);
  bool cancelled = aborted != NULL && scr_dyn_truthy(aborted);
  scr_dyn_release(aborted);
  if (!cancelled) {
    scr_dyn_release(signal);
    return true;
  }
  ScrStr *reason_key = scr_str_new("reason", 6);
  ScrDyn *reason = scr_dyn_handle_key_get(signal, reason_key);
  scr_str_release(reason_key);
  ScrError *error = scr_error_abort(reason);
  scr_dyn_release(reason);
  scr_dyn_release(signal);
  scr_throw_obj(error, scr_error_retain_v, scr_error_release_v,
                scr_error_trace_arg());
  return false;
}

/* The checked boundary retains the shared descriptor slot. Statically
 * typed uses unwrap it before invoking the existing FileHandle surface. The
 * promise-returning members that need no buffer plumbing answer here, with
 * the same order and error shapes their statically typed entry points use;
 * the rest keep the "narrow the value" refusal. */
static ScrDyn *scr_file_handle_dyn_invoke(
    void *h, ScrDyn *self, const char *method,
    ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  (void)what;
  if (strcmp(method, "close") == 0) {
    ScrPromise *closing = scr_file_handle_close_refs(h, NULL);
    if (closing == NULL) return NULL;
    ScrPromise *p = scr_promise_settled_ref(
        scr_dyn_retain(scr_dyn_undefined()), &scr_dyn_retain_v,
        &scr_dyn_release_v, NULL);
    scr_promise_release(closing);
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  if (strcmp(method, "writeFile") == 0) {
    const ScrDyn *data =
        argc > 0 && args[0] != NULL ? args[0] : scr_dyn_undefined();
    const ScrDyn *options = argc > 1 ? args[1] : NULL;
    /* Node validates the handle, then the options and their encoding, then
     * the data, and only then the signal; every failure rejects the promise
     * instead of throwing from the call. */
    if (!scr_file_handle_require_open(h))
      return scr_file_handle_dyn_reject_pending();
    ScrStr *encoding = scr_file_handle_dyn_write_encoding(options);
    if (scr_exc_pending()) return scr_file_handle_dyn_reject_pending();
    if (data->kind != SCR_DYN_STR && data->kind != SCR_DYN_BYTES) {
      scr_dyn_arg_type_fail(
          "data",
          "of type string or an instance of Buffer, TypedArray, or DataView",
          data);
      scr_str_release(encoding);
      return scr_file_handle_dyn_reject_pending();
    }
    if (!scr_file_handle_dyn_write_signal_ok(options)) {
      scr_str_release(encoding);
      return scr_file_handle_dyn_reject_pending();
    }
    ScrPromise *p = scr_file_handle_write_file_data_promise(h, data, encoding);
    scr_str_release(encoding);
    return scr_file_handle_dyn_settle(p);
  }
  if (strcmp(method, "sync") == 0)
    return scr_file_handle_dyn_settle(scr_file_handle_sync_promise(h));
  if (strcmp(method, "datasync") == 0)
    return scr_file_handle_dyn_settle(scr_file_handle_datasync_promise(h));
  static const char msg[] =
      "FileHandle method calls through an 'unknown' value are not supported yet — narrow the value to FileHandle first";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
  return NULL;
}

static ScrDyn *scr_file_handle_dyn_get(void *h, const char *key, size_t len) {
  if (len == 2 && memcmp(key, "fd", 2) == 0) {
    return scr_dyn_new_num(scr_file_handle_fd(h));
  }
  return NULL;
}

static bool scr_file_handle_dyn_set(
    void *h, const char *key, size_t len, const ScrDyn *value) {
  (void)h;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

void scr_file_handle_dyn_install(void) {
  static const ScrDynHandleOps ops = {
    "FileHandle", &scr_file_handle_retain_v, &scr_file_handle_release_v,
    &scr_file_handle_dyn_invoke, &scr_file_handle_dyn_get,
    &scr_file_handle_dyn_set, NULL,
  };
  scr_dyn_handle_install(SCR_DYNH_FILE_HANDLE, &ops);
}
