/* scriptc runtime — file descriptors and fs.promises FileHandle
 * (scr_file_handle.c). Included by scr_runtime.h, which says where new
 * declarations go. */
#ifndef SCR_FILE_HANDLE_H
#define SCR_FILE_HANDLE_H

#include "scr_lib.h"

/* fs.openSync(path, flags, mode) → the raw fd as f64 (Node's string flag
 * grammar; unknown flags throw Node's ERR_INVALID_ARG_VALUE TypeError
 * text, an out-of-range mode throws ERR_OUT_OF_RANGE, open(2) failures
 * the Node fs error shape), and fs.closeSync(fd) (failure throws the
 * path-less "EBADF: bad file descriptor, close"). The pair behind spawn's
 * fd-stdio form. The two-argument form is what program objects built
 * before the mode argument call; it passes Node's 0o666 default. */
double scr_fs_open(ScrStr *path, ScrStr *flags);
/* stringToFlags' string arm (the documented flag grammar; anything else
 * throws Node's ERR_INVALID_ARG_VALUE) and open(2) itself over the parsed
 * flags. */
bool scr_fs_flag_string(const ScrStr *flags, int *out);
double scr_fs_open_flags(ScrStr *path, int of, double mode);
double scr_fs_open_mode(ScrStr *path, ScrStr *flags, double mode);
/* The octal-string creation mode: parseFileMode's string arm, then the
 * same open(2). */
double scr_fs_open_str_mode(ScrStr *path, ScrStr *flags, ScrStr *mode);
double scr_fs_open_numeric(ScrStr *path, double flags, double mode);
/* The same flags as the frontend's platform-independent mask, mapped to the
 * target's own open(2) bits here; the creation mode is already parsed. */
double scr_fs_open_mask(ScrStr *path, double flags, double mode);
/* Engine callers supply the target OS's flags, rather than the frontend's
 * portable constant mask. Argument validation happens before this seam. */
double scr_fs_open_native(ScrStr *path, double flags, double mode);
ScrFileHandle *scr_file_handle_open(ScrStr *path, ScrStr *flags, double mode);
/* A read-only open that answers a FIFO without waiting for a writer: the
 * caller stats and closes the descriptor instead of reading it. */
ScrFileHandle *scr_file_handle_open_read_only_nonblocking(ScrStr *path);
ScrFileHandle *scr_file_handle_retain(ScrFileHandle *h);
void scr_file_handle_release(ScrFileHandle *h);
void *scr_file_handle_retain_v(void *p);
void scr_file_handle_release_v(void *p);
double scr_file_handle_fd(ScrFileHandle *h);
void scr_file_handle_close(ScrFileHandle *h);
/* The streams over a handle (scr_fs_stream_fh.c): Node's kRef, the
 * stream close's kUnref + close() (answers the descriptor to close, or -1
 * while other references remain; a waiting close() resolves), and the
 * 'close' listeners close() runs. */
typedef struct ScrFileHandleHook ScrFileHandleHook;
void scr_file_handle_ref(ScrFileHandle *h);
int scr_file_handle_stream_unref(ScrFileHandle *h);

/* readableWebStream's lock: a handle can open one stream, and its later calls
 * answer Node's "The FileHandle is locked" instead of splitting the file
 * between competing streams. */
bool scr_file_handle_is_locked(const ScrFileHandle *h);
void scr_file_handle_lock(ScrFileHandle *h);
ScrFileHandleHook *scr_file_handle_on_close(ScrFileHandle *h, void (*fn)(void *ctx), void *ctx);
void scr_file_handle_off_close(ScrFileHandle *h, ScrFileHandleHook *hook);
/* FileHandle.createReadStream / createWriteStream(options): +1 runtime
 * streams over the handle (scr_fs_stream_fh.c, linked with the stream
 * surface); NULL with the exception pending. Borrows both. */
typedef struct ScrStream ScrStream;
ScrStream *scr_file_handle_read_stream(ScrFileHandle *h, ScrDyn *options);
/* FileHandle.readableWebStream([options]): the handle's content as Node's
 * type: "bytes" web stream (scr_fs_web_stream.c). A closed handle throws
 * Node's ERR_INVALID_STATE; `options.autoClose` closes the handle when the
 * stream is cancelled or finishes. +1 checked-dynamic stream, or NULL with
 * the exception pending. */
ScrDyn *scr_file_handle_readable_web_stream(ScrFileHandle *h, ScrDyn *options);
ScrStream *scr_file_handle_write_stream(ScrFileHandle *h, ScrDyn *options);
/* fs.openAsBlob(path[, options]): Node's Blob over the file's bytes
 * (scr_fs_blob.c) — the open and fstat happen here, so their errors throw
 * at the call, and every read of the Blob re-checks the file's size and
 * modification time. +1 promise of the Blob, or NULL with the exception
 * pending. */
ScrDyn *scr_fs_open_as_blob(ScrDyn *path, ScrDyn *options);
ScrPromise *scr_file_handle_sync_promise(ScrFileHandle *h);
ScrPromise *scr_file_handle_datasync_promise(ScrFileHandle *h);
ScrPromise *scr_file_handle_truncate_promise(ScrFileHandle *h, double length);
ScrPromise *scr_file_handle_chmod_promise(ScrFileHandle *h, double mode);
/* FileHandle.chown(uid, gid): fchown(2) on the handle; the ids are checked
 * by the fs chown ladder before the descriptor. */
ScrPromise *scr_file_handle_chown_promise(ScrFileHandle *h, double uid, double gid);
double scr_file_handle_readv(ScrFileHandle *h, ScrArr *buffers, double position);
double scr_file_handle_writev(ScrFileHandle *h, ScrArr *buffers, double position);
double scr_file_handle_read(ScrFileHandle *h, ScrBytes *buf, double offset,
                            double length, double position, bool length_default);
double scr_file_handle_write_bytes(ScrFileHandle *h, ScrBytes *buf,
                                   double offset, double length,
                                   double position, bool length_default);
double scr_file_handle_write_str(ScrFileHandle *h, ScrStr *data,
                                 double position, ScrStr *encoding);
ScrStr *scr_file_handle_read_file(ScrFileHandle *h);
ScrBytes *scr_file_handle_read_file_bytes(ScrFileHandle *h);
void scr_file_handle_write_file(ScrFileHandle *h, ScrStr *data);
void scr_file_handle_write_file_bytes(ScrFileHandle *h, ScrBytes *data);
ScrStats *scr_file_handle_stat(ScrFileHandle *h);
/* position == -1 reads from and advances the descriptor's current offset;
 * nonnegative positions leave that offset unchanged (pread/ReadFile seam). */
double scr_fs_read_sync(double fd, ScrBytes *buf, double offset, double length,
                        double position);
/* getValidatedFd: an integer in [0, 2147483647]; false with Node's
 * ERR_OUT_OF_RANGE pending otherwise. The checked-dynamic fd ladders reuse
 * it for the descriptor they read out of a dyn value. */
bool scr_fs_fd_valid(double fd);
/* Node's read ladder stats the descriptor before it reads: true when it is
 * open, else false with the failed fstat thrown. */
bool scr_fs_fd_readable(double fd);
/* isFd over an untyped fs path (`value === (value | 0)`): the descriptor, or
 * false with Node's getValidatedPath error thrown for a number that is not a
 * 32-bit integer. Borrows both. */
bool scr_fs_dyn_descriptor(const ScrDyn *value, const ScrStr *name, double *fd);
/* fs.readSync's offset check; false with ERR_OUT_OF_RANGE pending. */
bool scr_fs_read_offset_chk(double offset);
/* scr_fs_read_sync after its offset and position checks, with an exact
 * position (-1 for the current offset). */
double scr_fs_read_sync_at(double fd, ScrBytes *buf, double offset, double length,
                           int64_t position);
/* writeSync's classic Buffer window and utf8 string forms. position -1 (or
 * any other non-safe/nonnegative-integer value) writes at and advances the
 * current descriptor offset; safe nonnegative positions leave it unchanged. */
double scr_fs_write_sync(double fd, ScrBytes *buf, double offset, double length,
                         double position);
double scr_fs_write_str_sync(double fd, ScrStr *data, double position,
                             ScrStr *encoding);
/* writeSync's string arm validation before the descriptor: validateEncoding's
 * hex parity check. False with ERR_INVALID_ARG_VALUE pending. */
bool scr_fs_write_str_encoding_ok(ScrStr *data, ScrStr *encoding);
double scr_fs_readv_sync(double fd, ScrArr *buffers, double position);
double scr_fs_writev_sync(double fd, ScrArr *buffers, double position);
/* Unlike scalar readSync's zero-length fast path, a nonempty vector of
 * empty views still tests the descriptor and positioned-read capability. */
double scr_fs_read_zero(double fd, double position);
void scr_fs_close(double fd);

#endif /* SCR_FILE_HANDLE_H */
