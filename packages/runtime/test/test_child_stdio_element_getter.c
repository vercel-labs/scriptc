#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrDyn *text(const char *value) {
  ScrStr *string = scr_str_new(value, strlen(value));
  ScrDyn *dyn = scr_dyn_new_str(string);
  scr_str_release(string);
  return dyn;
}

static ScrDyn *function_value(ScrDynThunk thunk) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", "stdio");
}

/* The pending exception's code and message, cleared; want_code NULL means
 * Node leaves `code` absent, as it does for a plain Error. */
static bool take_error(const char *want_code, const char *want_message) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrError *error = caught->payload;
  bool ok = error->message->len == strlen(want_message) &&
            memcmp(error->message->data, want_message, error->message->len) == 0;
  if (want_code == NULL) {
    ok = ok && error->code == NULL;
  } else {
    ok = ok && error->code != NULL && error->code->len == strlen(want_code) &&
         memcmp(error->code->data, want_code, error->code->len) == 0;
  }
  if (!ok) {
    fprintf(stderr, "  got [%s] \"%.*s\" want [%s] \"%s\"\n",
            error->code != NULL ? error->code->data : "", (int)error->message->len,
            error->message->data, want_code != NULL ? want_code : "no code",
            want_message);
  }
  scr_caught_release(caught);
  return ok;
}

static int stdio_reads;

static ScrDyn *throwing_stdio_element(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  stdio_reads++;
  static const char message[] = "stdio getter";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* ["pipe", <hole>, "pipe"], with an accessor at index 1. The hole makes the
 * read fall through to the array's own property table, where the accessor
 * lives. */
static ScrDyn *stdio_with_element_getter(bool throwing) {
  ScrDyn *stdio = scr_dyn_new_arr();
  scr_dyn_arr_push(stdio, text("pipe"));
  scr_dyn_arr_push_hole(stdio);
  scr_dyn_arr_push(stdio, text("pipe"));
  if (throwing) {
    if (stdio->v.arr.properties == NULL) stdio->v.arr.properties = scr_dyn_new_obj();
    scr_dyn_obj_set_accessor(stdio->v.arr.properties, "1", 1,
                             function_value(throwing_stdio_element), NULL);
  }
  return stdio;
}

static int fd_reads;

/* The first read answers a descriptor number and the second read Node makes
 * of the same member throws. */
static ScrDyn *fd_read_twice(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  fd_reads++;
  if (fd_reads == 1) return scr_dyn_new_num(1);
  static const char message[] = "second fd read";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrArr *argv(void) {
  ScrArr *args = scr_arr_new(SCR_ELEM_STR, 2);
  scr_arr_push_ref(args, scr_str_new("-c", 2));
  scr_arr_push_ref(args, scr_str_new("printf out", 10));
  return args;
}

static ScrDyn *options_with_stdio(ScrDyn *stdio) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "stdio", 5, stdio);
  return options;
}

/* A stdio array of `count` stream names, then `last` when it is not NULL. */
static ScrDyn *stdio_array(const char *const *names, size_t count, ScrDyn *last) {
  ScrDyn *stdio = scr_dyn_new_arr();
  for (size_t i = 0; i < count; i++) scr_dyn_arr_push(stdio, text(names[i]));
  if (last != NULL) scr_dyn_arr_push(stdio, last);
  return stdio;
}

static ScrSpawnRes *spawn_printf(ScrDyn *options) {
  ScrStr *cmd = scr_str_new("/bin/sh", 7);
  ScrArr *args = argv();
  ScrSpawnRes *res = scr_spawn_sync_dynamic(cmd, args, options);
  scr_arr_release(args);
  scr_str_release(cmd);
  return res;
}

static void stdio_element_getter_throws(void) {
  ScrDyn *options = options_with_stdio(stdio_with_element_getter(true));
  stdio_reads = 0;
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a throwing stdio element leaves no result");
  check(stdio_reads == 1, "the stdio element's getter ran once");
  check(take_error(NULL, "stdio getter"), "the stdio element's error propagates");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_array_still_spawns(void) {
  ScrDyn *options = options_with_stdio(stdio_with_element_getter(false));
  ScrSpawnRes *res = spawn_printf(options);
  check(res != NULL && !scr_exc_pending(), "a valid stdio array spawns");
  if (res != NULL) {
    check(scr_spawn_res_has_status(res) && scr_spawn_res_status(res) == 0,
          "the child exits 0");
    ScrStr *out = scr_spawn_res_stdout(res);
    check(out->len == 3 && memcmp(out->data, "out", 3) == 0, "the stdout pipe captures");
    scr_str_release(out);
  }
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_ipc_entry_refused(void) {
  static const char *const names[] = {"ignore", "pipe", "pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 3, text("ipc")));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an ipc entry leaves no result");
  check(take_error("ERR_IPC_SYNC_FORK", "IPC cannot be used with synchronous forks"),
        "an ipc stdio entry keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_ipc_stdin_slot_refused(void) {
  ScrDyn *stdio = scr_dyn_new_arr();
  scr_dyn_arr_push(stdio, text("ipc"));
  scr_dyn_arr_push(stdio, text("pipe"));
  scr_dyn_arr_push(stdio, text("pipe"));
  ScrDyn *options = options_with_stdio(stdio);
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an ipc stdin slot leaves no result");
  check(take_error("ERR_IPC_SYNC_FORK", "IPC cannot be used with synchronous forks"),
        "an ipc stdin slot keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_boolean_extra_entry_refused(void) {
  static const char *const names[] = {"ignore", "pipe", "pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 3, scr_dyn_new_bool(true)));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a boolean extra entry leaves no result");
  check(take_error("ERR_INVALID_ARG_VALUE", "The argument 'stdio' is invalid. Received true"),
        "a boolean extra entry keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_extra_descriptor_refused(void) {
  static const char *const names[] = {"ignore", "pipe", "pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 3, text("pipe")));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an extra descriptor leaves no result");
  check(take_error("SC2020",
                   "spawnSync with an additional stdio descriptor has no native lowering"),
        "an extra descriptor is refused");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

/* An extra descriptor the tier cannot place comes before the entry Node
 * rejects, so Node's own error is the one the call raises. */
static void stdio_ipc_after_extra_descriptor_refused(void) {
  static const char *const names[] = {"pipe", "pipe", "pipe", "ignore"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 4, text("ipc")));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an ipc entry past an extra descriptor leaves no result");
  check(take_error("ERR_IPC_SYNC_FORK", "IPC cannot be used with synchronous forks"),
        "ipc past an extra descriptor keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_boolean_after_extra_descriptor_refused(void) {
  static const char *const names[] = {"pipe", "pipe", "pipe", "ignore"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 4, scr_dyn_new_bool(true)));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a boolean past an extra descriptor leaves no result");
  check(take_error("ERR_INVALID_ARG_VALUE", "The argument 'stdio' is invalid. Received true"),
        "a boolean past an extra descriptor keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

/* An object no fd and no handle matches is Node's ERR_INVALID_ARG_VALUE, not
 * a stream the sync forms share an fd with. */
static void stdio_empty_object_entry_refused(void) {
  static const char *const names[] = {"pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 1, scr_dyn_new_obj()));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an empty object entry leaves no result");
  check(take_error("ERR_INVALID_ARG_VALUE", "The argument 'stdio' is invalid. Received {}"),
        "an empty object entry keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_empty_array_entry_refused(void) {
  static const char *const names[] = {"pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 1, scr_dyn_new_arr()));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an empty array entry leaves no result");
  check(take_error("ERR_INVALID_ARG_VALUE", "The argument 'stdio' is invalid. Received []"),
        "an empty array entry keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_falsy_shortcut_pipes(ScrDyn *stdio, const char *what) {
  ScrDyn *options = options_with_stdio(stdio);
  ScrSpawnRes *res = spawn_printf(options);
  check(res != NULL && !scr_exc_pending(), what);
  if (res != NULL) {
    check(scr_spawn_res_has_status(res) && scr_spawn_res_status(res) == 0,
          "the falsy shortcut's child exits 0");
    ScrStr *out = scr_spawn_res_stdout(res);
    check(out->len == 3 && memcmp(out->data, "out", 3) == 0,
          "a falsy shortcut captures stdout through a pipe");
    scr_str_release(out);
  }
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_falsy_shortcuts_spawn(void) {
  stdio_falsy_shortcut_pipes(scr_dyn_new_bool(false), "a false stdio shortcut spawns");
  stdio_falsy_shortcut_pipes(scr_dyn_new_num(0), "a zero stdio shortcut spawns");
  stdio_falsy_shortcut_pipes(text(""), "an empty string stdio shortcut spawns");
}

static void stdio_negative_shortcut_refused(void) {
  ScrDyn *options = options_with_stdio(scr_dyn_new_num(-1));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a negative stdio shortcut leaves no result");
  check(take_error("ERR_INVALID_ARG_VALUE", "The argument 'stdio' is invalid. Received -1"),
        "a negative stdio shortcut keeps Node's error");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_fd_read_twice_propagates(void) {
  ScrDyn *entry = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(entry, "fd", 2, function_value(fd_read_twice), NULL);
  static const char *const names[] = {"ignore", "pipe", "pipe"};
  ScrDyn *options = options_with_stdio(stdio_array(names, 3, entry));
  fd_reads = 0;
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a throwing second fd read leaves no result");
  check(fd_reads == 2, "the fd accessor ran twice");
  check(take_error(NULL, "second fd read"), "the second fd read's error propagates");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static ScrDyn *ignored_stdin_input(const char *encoding) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "stdio", 5, text("ignore"));
  scr_dyn_obj_set(options, "input", 5, text("x"));
  scr_dyn_obj_set(options, "encoding", 8, text(encoding));
  return options;
}

static void ignored_stdin_input_encoding_refused(void) {
  ScrDyn *options = ignored_stdin_input("buffer");
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an ignored stdin with a bad input encoding leaves no result");
  check(take_error("ERR_UNKNOWN_ENCODING", "Unknown encoding: buffer"),
        "the input encoding is checked before the spawn");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void ignored_stdin_input_spawns(void) {
  ScrDyn *options = ignored_stdin_input("utf8");
  ScrSpawnRes *res = spawn_printf(options);
  check(res != NULL && !scr_exc_pending(), "an ignored stdin with a valid encoding spawns");
  if (res != NULL) {
    check(scr_spawn_res_has_status(res) && scr_spawn_res_status(res) == 0,
          "the child exits 0 with its stdin ignored");
  }
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

int main(void) {
  scr_init();
  stdio_element_getter_throws();
  stdio_array_still_spawns();
  stdio_ipc_entry_refused();
  stdio_ipc_stdin_slot_refused();
  stdio_boolean_extra_entry_refused();
  stdio_extra_descriptor_refused();
  stdio_ipc_after_extra_descriptor_refused();
  stdio_boolean_after_extra_descriptor_refused();
  stdio_empty_object_entry_refused();
  stdio_empty_array_entry_refused();
  stdio_falsy_shortcuts_spawn();
  stdio_negative_shortcut_refused();
  stdio_fd_read_twice_propagates();
  ignored_stdin_input_encoding_refused();
  ignored_stdin_input_spawns();
  printf("child stdio element getter: %ld checks, %ld failed\n", total, failed);
  scr_context_cleanup();
  return failed == 0 ? 0 : 1;
}
