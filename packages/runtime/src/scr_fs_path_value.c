/* fs — an untyped path argument of a synchronous fs function (JavaScript
 * sources: dyn.validateFsPath).
 *
 * A separate runtime unit, selected only by programs that pass an untyped
 * value as such a path, so no other executable changes: a function added to
 * a unit other programs link renumbers the constant-pool labels of that
 * unit's later functions, which the linker carries into their symbol
 * tables. */
#include "scr_runtime.h"

#include <errno.h>
#include <stdio.h>

/* Node's getValidatedPath checks the converted path for a null byte in the
 * same step as the type check, under the parameter's name. A path is handed
 * to the system as a C string, so an embedded null would name a different
 * file. Takes the path (+1) or NULL. Borrows `value` and `name`. */
static ScrStr *scr_fs_path_null_checked(ScrStr *path, const ScrDyn *value, ScrStr *name) {
  if (path && memchr(path->data, 0, path->len)) {
    scr_fs_invalid_named_path(value, path, name->data);
    scr_str_release(path);
    return NULL;
  }
  return path;
}

/* getValidatedPath(value, name): the path (+1) of a string, a URL or a
 * Uint8Array, or NULL with Node's ERR_INVALID_ARG_TYPE or
 * ERR_INVALID_ARG_VALUE pending under `name`. readFileSync, writeFileSync
 * and appendFileSync (`descriptor`) first ask whether the value is a file
 * descriptor (`value === (value | 0)`), which converts it to a number: a
 * symbol throws there, a BigInt throws the mixing TypeError, and an object's
 * own conversion runs. A number takes the descriptor entries instead, so one
 * that reaches here is not a descriptor to Node: it is a path, rejected by
 * type. A string path becomes well-formed UTF-8, as V8 encodes a lone
 * surrogate, while a byte path keeps its bytes. Borrows both. */
ScrStr *scr_value_fs_path(const ScrDyn *value, ScrStr *name, bool descriptor) {
  if (value->kind == SCR_DYN_STR) {
    ScrStr *path = scr_fs_path_null_checked(scr_str_retain(value->v.str), value, name);
    if (!path) return NULL;
    ScrStr *text = scr_str_to_well_formed(path);
    scr_str_release(path);
    return text;
  }
  if (scr_dyn_native_url_is(value))
    return scr_fs_path_null_checked(scr_url_to_path(value->v.handle.ptr), value, name);
  if (value->kind == SCR_DYN_BYTES && value->v.bytes->elem == SCR_BYTES_U8 &&
      !value->v.bytes->is_data_view) {
    /* A Uint8Array's bytes are the path (a DataView is not a Uint8Array to
     * Node's check, so it takes the type error below). Node hands the bytes
     * to the system as they are, and so does this conversion: the bytes
     * name the file even when they are not UTF-8 text. */
    ScrStr *path = scr_bytes_string(value->v.bytes, 0, value->v.bytes->len);
    return scr_fs_path_null_checked(path, value, name);
  }
  if (descriptor) {
    if (value->kind == SCR_DYN_BIGINT) {
      static const char message[] = "Cannot mix BigInt and other types, use explicit conversions";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    double ignored;
    if (!scr_dyn_number_coerce_js(value, &ignored)) return NULL;
  }
  scr_dyn_arg_type_fail(name->data, "of type string or an instance of Buffer or URL", value);
  return NULL;
}

/* readFileSync over an untyped descriptor with no options: Node's range check,
 * the stat and then the read of the caller's descriptor, which stays open.
 * Borrows both. */
ScrBytes *scr_value_fs_read_fd_bytes(const ScrDyn *value, ScrStr *name) {
  double fd;
  if (!scr_fs_dyn_descriptor(value, name, &fd)) return NULL;
  if (!scr_fs_fd_valid(fd)) return NULL;
  if (!scr_fs_fd_readable(fd)) return NULL;
  return scr_fs_read_fd_bytes(fd);
}

/* Whether the write's data carries no bytes, which Node writes without
 * touching the descriptor. Borrows `data`. */
static bool scr_fs_dyn_data_empty(const ScrDyn *data) {
  if (data->kind == SCR_DYN_STR) return data->v.str->len == 0;
  if (data->kind == SCR_DYN_BYTES) return data->v.bytes->len == 0;
  return false;
}

/* writeFileSync and appendFileSync over an untyped descriptor: Node checks
 * the data before it looks at the descriptor, and neither opens the path nor
 * range-checks the descriptor, so the write reports the OS error ("EBADF:
 * bad file descriptor, write") and empty data writes nothing. The shared
 * write loop range-checks the descriptor for writeSync's sake, so a negative
 * one takes Node's own answer here. Borrows all three. */
void scr_value_fs_write_fd(const ScrDyn *value, const ScrDyn *data, ScrStr *name) {
  if (data->kind != SCR_DYN_STR && data->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail("data",
                          "of type string or an instance of Buffer, TypedArray, or DataView", data);
    return;
  }
  double fd;
  if (!scr_fs_dyn_descriptor(value, name, &fd)) return;
  if (fd < 0) {
    if (!scr_fs_dyn_data_empty(data)) scr_fs_throw(EBADF, "write", NULL);
    return;
  }
  scr_fs_write_file_fd_data(fd, data);
}

/* writeFileSync and appendFileSync over an untyped descriptor with an options
 * argument: the descriptor forms read the record's encoding, and one that
 * changes the bytes has no lowering yet. Borrows all four. */
void scr_value_fs_write_fd_options(const ScrDyn *value, const ScrDyn *data,
                                   const ScrDyn *options, ScrStr *member) {
  (void)value;
  (void)data;
  (void)options;
  char message[192];
  int length = snprintf(message, sizeof message,
                        "%.*s over a file descriptor passed through an untyped value with an "
                        "options argument is not supported yet",
                        (int)member->len, member->data);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, length > 0 ? (size_t)length : 0, "SC2020");
}

/* getValidatedPath as a value, for the fs.promises functions: the path
 * string, or the error the conversion would throw. Node validates inside
 * the async function, so the error rejects the returned promise instead of
 * throwing from the call, and the caller checks the result's type. The
 * validator checks the type and the null byte together, in argument order,
 * so a null-byte source error precedes a later destination's type error.
 * Borrows both. */
ScrDyn *scr_value_fs_path_value(const ScrDyn *value, ScrStr *name) {
  ScrStr *path = scr_value_fs_path(value, name, false);
  if (path) {
    ScrDyn *out = scr_dyn_new_str(path);
    scr_str_release(path);
    return out;
  }
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  return error;
}
