/* fs.openAsBlob(path[, options]) — Node's Blob over a file's bytes
 * (scr_fs_blob.c — linked only when the program uses it). Node opens and
 * fstats the file when the call is made, so its errors throw
 * synchronously, and answers a promise of a Blob whose size is that stat's
 * size. The bytes are not read then: every read of the Blob checks that the
 * file still has the size and modification time the call saw, and reads its
 * range. A file that changed, disappeared or cannot be read rejects the
 * read with Node's NotReadableError ("The blob could not be read"), which
 * is what Node's blob reader does when the fstat it takes at each read
 * differs from the one at creation.
 *
 * The descriptor is the one the creation open took, held for the Blob's
 * life. Node closes it after the creation stat and re-opens the path with a
 * blocking open at the first read; for a FIFO with no writer that open parks
 * the event loop forever (a FIFO's stat size is 0, and Node 24.22.1 hangs
 * when its bytes are requested). Reading through the held descriptor — taken
 * with a non-blocking open — completes instead: the 0-byte Blob reports no
 * bytes and the loop keeps running. */
#include "scr_runtime.h"

#ifndef _WIN32
#include <fcntl.h>
#endif

typedef struct ScrFsBlob {
  /* First: the Blob unit shares this struct as the Blob's source (rc, the
   * hooks and this pointer are what it reads), and frees the allocation. */
  ScrBlobSource source;
  /* The resolved path's bytes, NUL-terminated and malloc-owned. A message
   * payload carries the source to another thread, which may drop the last
   * reference, so the record holds no ScrStr: a string's release updates the
   * releasing thread's audit count and weak caches. Each read builds its own
   * string on the reading thread. */
  char *path;
  size_t path_len;
  size_t size;
  uint64_t mtime_ns;
  uint64_t ctime_ns;
  /* The file the Blob reads is the one the creation open took: the
   * descriptor is held, and every read checks that the path still names
   * that file (its device and inode), so a path swapped under a Blob
   * cannot change the bytes it answers. */
  ScrFileHandle *handle; /* +1, the descriptor the creation open took */
  double dev, ino;
} ScrFsBlob;

/* `options.type` as a JavaScript property read — an accessor runs, an
 * inherited member counts, and a compiled record or proxy answers through
 * its own path (+1, or NULL with the getter's exception pending). */
static ScrDyn *scr_fs_blob_type_value(const ScrDyn *options) {
  static const char key[] = "type";
  ScrStr *name = scr_str_new(key, 4);
  ScrDyn *value;
  if (options->kind == SCR_DYN_TYPED_REF) {
    value = scr_dyn_typed_ref_key_get(options, name);
    if (value == NULL && !scr_exc_pending()) {
      /* A record capsule answers through the view it materializes; one
       * without the member is the default options (the caller then uses the
       * empty type). */
      ScrDyn *view = scr_dyn_typed_ref_materialize(options);
      if (view != NULL) {
        value = scr_dyn_obj_read(view, key, 4);
        scr_dyn_release(view);
      }
    }
  } else if (options->kind == SCR_DYN_PROXY) {
    value = scr_dyn_proxy_get(options, name);
  } else if (options->kind == SCR_DYN_OBJ) {
    value = scr_dyn_obj_read(options, key, 4);
  } else {
    value = scr_dyn_retain(scr_dyn_undefined());
  }
  scr_str_release(name);
  return value;
}

/* openAsBlob's options.type: Node's `options.type || ''` then
 * validateString, so a falsy member is the empty type and a truthy
 * non-string is validateString's TypeError. A rejected value is a property,
 * which is how Node's ERR_INVALID_ARG_TYPE renders an option-bag member, and
 * its "Received ..." tail is the value's own: the number, string, bigint or
 * symbol form, or the class an object, array or function is an instance
 * of. */
static ScrStr *scr_fs_blob_type(const ScrDyn *options) {
  ScrDyn *value = scr_fs_blob_type_value(options); /* +1, or NULL */
  if (value == NULL) {
    /* A getter's exception propagates; a capsule with no such member is the
     * default options. */
    if (scr_exc_pending()) return NULL;
    return scr_str_new("", 0);
  }
  if (value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL || !scr_dyn_truthy(value)) {
    scr_dyn_release(value);
    return scr_str_new("", 0);
  }
  if (value->kind != SCR_DYN_STR) {
    /* validateString(options.type, 'options.type'): ERR_INVALID_ARG_TYPE
     * naming the property, with the rejected value's Received tail. */
    scr_dyn_prop_type_fail("options.type", "of type string", value);
    scr_dyn_release(value);
    return NULL;
  }
  /* The type reaches Content-Type on a fetch body: Node's openAsBlob keeps
   * the caller's string verbatim, including non-ASCII characters and tabs
   * (case is preserved: MIME parameters can be case-sensitive). */
  ScrStr *out = scr_blob_type_as_given(value->v.str);
  scr_dyn_release(value);
  return out;
}

/* Node's validateObject(options, "options"): options must have typeof
 * "object" and Array.isArray(options) must be false, so null, a function, an
 * array and the primitives are rejected. A proxy answers for its target (a
 * proxy over an array or a callable is no options record), and a typed
 * reference capsule answers for the value it holds. Classification only: the
 * rejected value's Received tail is rendered from the value the call was
 * given (scr_fs_blob_options_type_fail), not from the unwrapped target. The
 * fs web-stream unit's validateObject pair is the same one: both guards
 * classify a value the way Node's does at the call they protect. */
static bool scr_fs_blob_options_is_object(const ScrDyn *options) {
  const ScrDyn *value = options;
  while (value != NULL && value->kind == SCR_DYN_PROXY)
    value = scr_dyn_proxy_target(value, "IsArray");
  if (value == NULL) return false;
  switch (value->kind) {
    case SCR_DYN_OBJ:
    case SCR_DYN_BYTES:
    case SCR_DYN_PROMISE:
    case SCR_DYN_HANDLE:
      return true;
    case SCR_DYN_TYPED_REF:
      return scr_dyn_ref_typeof_is(value, "object") && !scr_dyn_ref_is_array(value);
    default:
      /* null, undefined, arrays, functions, and the primitives. */
      return false;
  }
}

/* Raises the rejected options argument's ERR_INVALID_ARG_TYPE. A callable
 * (an ordinary function or a proxy over one) is rendered as Node's
 * determineSpecificType does, `function ${value.name}`: `name` is read
 * through the value itself, so an accessor or a proxy's get trap runs, and
 * the result is interpolated with ToString, so a symbol or a throwing
 * coercion hook throws. Either exception surfaces in place of the argument
 * error, and the exception is pending when this returns. Every other
 * rejected value is named directly: an array and a primitive have no program
 * code the Received tail could run. */
static void scr_fs_blob_options_type_fail(const ScrDyn *options) {
  if (scr_exc_pending()) return;
  const ScrDyn *target = options;
  while (target != NULL && target->kind == SCR_DYN_PROXY)
    target = scr_dyn_proxy_target(target, "IsArray");
  if (target == NULL) return;
  if (target->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("options", "of type object", target);
    return;
  }
  ScrDyn *name = scr_dyn_option_read(options, "name", 4); /* +1, or NULL */
  if (name == NULL) return;                              /* the getter or trap threw */
  ScrStr *text = scr_dyn_string_coerce(name);             /* +1, or NULL */
  scr_dyn_release(name);
  if (text == NULL) return; /* ToString threw */
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The \"options\" argument must be of type object. Received function ");
  scr_jb_put_str(&b, text);
  scr_str_release(text);
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_TYPE");
  scr_str_release(msg);
}

/* The stat's modification time in nanoseconds (the fraction Node's blob
 * reader compares along with the size). */
static uint64_t scr_fs_blob_mtime_ns(ScrStats *st) {
  ScrBigInt *ns = scr_stats_big_mtime_ns(st);
  uint64_t value = scr_bigint_to_u64(ns);
  scr_bigint_release(ns);
  return value;
}

/* The change time in nanoseconds. A file's owner can restore the
 * modification time it changed, but writing the contents and restoring the
 * mtime both move ctime forward and userspace cannot set it back, so the
 * pair detects a same-length rewrite of a file whose mtime was restored. */
static uint64_t scr_fs_blob_ctime_ns(ScrStats *st) {
  ScrBigInt *ns = scr_stats_big_ctime_ns(st);
  uint64_t value = scr_bigint_to_u64(ns);
  scr_bigint_release(ns);
  return value;
}

/* Keep the Blob's descriptor out of spawned children: a POSIX launch
 * inherits every descriptor without close-on-exec, and the Blob's bytes may
 * lie outside a slice or in a file no longer reachable by pathname. */
static void scr_fs_blob_close_on_exec(ScrFileHandle *h) {
#ifndef _WIN32
  int fd = (int)scr_file_handle_fd(h);
  if (fd < 0) return;
  int flags = fcntl(fd, F_GETFD);
  if (flags >= 0) (void)fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
#else
  (void)h;
#endif
}

/* ScrBlobSource.read: the file's [off, off + len) bytes, read from the
 * descriptor the creation open took (never from a path opened afterwards).
 * Every read takes the held file's stat (it must still have the size and
 * modification time the Blob was created with) and checks that the path
 * still names the same file (its device and inode). A NULL destination asks
 * only whether the range can still be read, so a caller can validate a
 * window before it allocates that much output. */
static bool scr_fs_blob_read(void *ctx, size_t off, size_t len, uint8_t *dst) {
  ScrFsBlob *b = ctx;
  int error = 0;
  if (b->handle == NULL) return false;
  bool ok = true;
  ScrStats *st = scr_stats_of_fd((int)scr_file_handle_fd(b->handle), &error);
  if (st == NULL) {
    ok = false;
  } else {
    if ((size_t)scr_stats_size(st) != b->size || scr_fs_blob_mtime_ns(st) != b->mtime_ns ||
        scr_fs_blob_ctime_ns(st) != b->ctime_ns)
      ok = false;
    scr_stats_release(st);
  }
  if (ok) {
    /* The path must still name the file the descriptor holds: a symlink
     * swapped to another file, or one removed, is not this Blob's file. */
    int path_error = 0;
    ScrStr *path = scr_str_new(b->path, b->path_len);
    ScrStats *path_st = scr_stats_poll_path(path, &path_error);
    scr_str_release(path);
    if (path_st == NULL || scr_stats_dev(path_st) != b->dev || scr_stats_ino(path_st) != b->ino) {
      ok = false;
    }
    if (path_st != NULL) scr_stats_release(path_st);
  }
  if (ok && len && dst != NULL) {
    ScrBytes *buf = scr_bytes_new(SCR_BYTES_U8, (double)len);
    double got = scr_file_handle_read(b->handle, buf, 0, (double)len, (double)off, false);
    if (scr_exc_pending()) {
      scr_exc_clear();
      ok = false;
    } else if (got != (double)len) {
      ok = false; /* a short read: the file no longer holds this range */
    } else {
      memcpy(dst, buf->data, len);
    }
    scr_bytes_release(buf);
  }
  return ok;
}

/* The Blob frees the source record itself (this struct's first member is
 * it), so the hook only drops what the context owns. */
static void scr_fs_blob_source_release(void *ctx) {
  ScrFsBlob *b = ctx;
  /* An exception may already be propagating (a validator that threw after
   * reading the Blob, say): keep it across the close and put it back, so the
   * destructor does not swallow it. */
  ScrCaught *pending = scr_exc_pending() ? scr_exc_take() : NULL;
  if (b->handle != NULL) {
    scr_file_handle_close(b->handle);
    if (scr_exc_pending()) scr_exc_clear();
    scr_file_handle_release(b->handle);
  }
  free(b->path);
  if (pending != NULL) {
    scr_rethrow(pending);
    scr_caught_release(pending);
  }
}

/* fs.openAsBlob(path[, options]) → a promise of the Blob (+1). The open
 * and stat happen here, synchronously, as Node's do (its errors throw at
 * the call), and the bytes are read per read (scr_fs_blob_read). */
ScrDyn *scr_fs_open_as_blob(ScrDyn *path, ScrDyn *options) {
  if (options != NULL && options->kind != SCR_DYN_UNDEF) {
    if (!scr_fs_blob_options_is_object(options)) {
      scr_fs_blob_options_type_fail(options);
      return NULL;
    }
  }
  ScrStr *type = NULL;
  if (options != NULL && options->kind != SCR_DYN_UNDEF) {
    type = scr_fs_blob_type(options);
  } else {
    type = scr_str_new("", 0);
  }
  if (type == NULL) return NULL;
  ScrStr *resolved = scr_fs_validated_path(path, "path");
  if (resolved == NULL) {
    scr_str_release(type);
    return NULL;
  }
  /* The creation stat opens the path without blocking and KEEPS the
   * descriptor: the Blob's reads use it instead of re-opening the path, so
   * a FIFO cannot park the loop on its first read. */
  ScrFileHandle *h = scr_file_handle_open_read_only_nonblocking(resolved);
  if (h != NULL) scr_fs_blob_close_on_exec(h);
  if (h == NULL) {
    scr_str_release(type);
    scr_str_release(resolved);
    return NULL;
  }
  int error = 0;
  ScrStats *st = scr_stats_of_fd((int)scr_file_handle_fd(h), &error);
  if (st == NULL) {
    scr_file_handle_close(h);
    scr_file_handle_release(h);
    scr_str_release(type);
    scr_fs_throw_errno_exception(error, "fstat", resolved);
    scr_str_release(resolved);
    return NULL;
  }
  ScrFsBlob *file = calloc(1, sizeof *file);
  if (file == NULL) scr_trap("scriptc: out of memory\n");
  atomic_init(&file->source.rc, 1);
  file->source.ctx = file;
  file->source.read = scr_fs_blob_read;
  file->source.release = scr_fs_blob_source_release;
  file->path = malloc(resolved->len + 1);
  if (file->path == NULL) scr_trap("scriptc: out of memory\n");
  memcpy(file->path, resolved->data, resolved->len);
  file->path[resolved->len] = '\0';
  file->path_len = resolved->len;
  scr_str_release(resolved); /* on the creating thread */
  file->size = (size_t)scr_stats_size(st);
  file->mtime_ns = scr_fs_blob_mtime_ns(st);
  file->ctime_ns = scr_fs_blob_ctime_ns(st);
  file->dev = scr_stats_dev(st);
  file->ino = scr_stats_ino(st);
  file->handle = h; /* the creation descriptor, held for the Blob's life */
  scr_stats_release(st);
  ScrDyn *blob = scr_blob_from_source(&file->source, (double)file->size, type);
  scr_str_release(type);
  if (blob == NULL) return NULL;
  ScrPromise *p = scr_promise_new();
  /* fulfill_ref takes the value's reference (scr_fetch_response_text does
   * not release after it either). */
  scr_promise_fulfill_ref(p, blob, &scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  return (ScrDyn *)p;
}
