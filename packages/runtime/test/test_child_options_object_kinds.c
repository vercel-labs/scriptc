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

/* spawnSync's options through the checked-dynamic boundary, as a program whose
 * options value is `any` passes it: /bin/sh -c 'printf out'. */
static ScrSpawnRes *spawn_with_options(ScrDyn *options) {
  ScrStr *cmd = scr_str_new("/bin/sh", 7);
  ScrArr *args = scr_arr_new(SCR_ELEM_STR, 2);
  scr_arr_push_ref(args, scr_str_new("-c", 2));
  scr_arr_push_ref(args, scr_str_new("printf out", 10));
  ScrSpawnRes *res = scr_spawn_sync_dynamic(cmd, args, options);
  scr_arr_release(args);
  scr_str_release(cmd);
  return res;
}

/* The call either spawns or answers a catchable error: a null result with
 * nothing pending would reach the caller's result access as a null
 * dereference. */
static void expect_spawn_or_throw(ScrDyn *options, const char *what) {
  ScrSpawnRes *res = spawn_with_options(options);
  check(res != NULL || scr_exc_pending(), what);
  if (res != NULL) {
    check(!scr_exc_pending(), "a spawned call leaves no exception pending");
    check(scr_spawn_res_has_status(res) && scr_spawn_res_status(res) == 0,
          "the child exits 0");
    ScrStr *out = scr_spawn_res_stdout(res);
    check(out->len == 3 && memcmp(out->data, "out", 3) == 0, "the stdout pipe captures");
    scr_str_release(out);
  }
  scr_spawn_res_release(res);
}

/* A named own property on a view: the write path a program's
 * `options.stdio = "ignore"` takes. */
static void set_named(ScrDyn *view, const char *key, ScrDyn *value) {
  ScrStr *name = scr_str_new(key, strlen(key));
  scr_dyn_key_set(view, name, value); /* borrows both operands */
  scr_str_release(name);
}

/* A Buffer, boxed the way a Buffer crosses into the checked-dynamic tree.
 * Node spreads its own keys, which are its index keys and named properties;
 * none of them names an option here, so the launch runs on its defaults. */
static void buffer_options(void) {
  ScrBytes *bytes = scr_buffer_alloc(4);
  ScrDyn *options = scr_dyn_new_buffer(bytes);
  scr_bytes_release(bytes);
  expect_spawn_or_throw(options, "a Buffer as options leaves a result or an error");
  scr_dyn_release(options);
}

/* A Uint8Array is the other numeric view kind, and a DataView has no index
 * keys at all. */
static void typed_array_options(void) {
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 4);
  scr_bytes_set(bytes, 0, (double)'a');
  ScrDyn *options = scr_dyn_new_bytes(bytes);
  scr_bytes_release(bytes);
  expect_spawn_or_throw(options, "a Uint8Array as options leaves a result or an error");
  scr_dyn_release(options);
}

static void data_view_options(void) {
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 4);
  ScrBytes *view = scr_dataview_new(bytes, 0, true, 2);
  scr_bytes_release(bytes);
  ScrDyn *options = scr_dyn_new_bytes(view);
  scr_bytes_release(view);
  expect_spawn_or_throw(options, "a DataView as options leaves a result or an error");
  scr_dyn_release(options);
}

/* A named option on a view is copied like an own property, and the copy is
 * observable: `stdio: "ignore"` puts the child's stdout on /dev/null, so the
 * capture comes back empty where the same launch without it captures "out". */
static void named_option_on_a_view(ScrDyn *options, const char *what) {
  ScrStr *text = scr_str_new("ignore", 6);
  ScrDyn *ignore = scr_dyn_new_str(text);
  scr_str_release(text);
  set_named(options, "stdio", ignore);
  scr_dyn_release(ignore);
  ScrSpawnRes *res = spawn_with_options(options);
  check(res != NULL && !scr_exc_pending(), what);
  if (res != NULL) {
    ScrStr *out = scr_spawn_res_stdout(res);
    check(out->len == 0, "stdio \"ignore\" from the view's own option leaves nothing captured");
    scr_str_release(out);
  }
  scr_spawn_res_release(res);
}

static void buffer_named_option(void) {
  ScrBytes *bytes = scr_buffer_alloc(4);
  ScrDyn *options = scr_dyn_new_buffer(bytes);
  scr_bytes_release(bytes);
  named_option_on_a_view(options, "a Buffer's own stdio option is copied");
  scr_dyn_release(options);
}

static void data_view_named_option(void) {
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 4);
  ScrBytes *view = scr_dataview_new(bytes, 0, true, 2);
  scr_bytes_release(bytes);
  ScrDyn *options = scr_dyn_new_bytes(view);
  scr_bytes_release(view);
  named_option_on_a_view(options, "a DataView's own stdio option is copied");
  scr_dyn_release(options);
}

/* A promise keeps no own enumerable property in Node, so its spread is the
 * empty object. */
static void promise_options(void) {
  ScrPromise *promise = scr_promise_settled_str(scr_str_new("x", 1));
  ScrDyn *options = scr_dyn_new_promise(promise);
  scr_promise_release(promise);
  expect_spawn_or_throw(options, "a promise as options leaves a result or an error");
  scr_dyn_release(options);
}

/* A native handle keeps its state in its own unit: the options spread is
 * refused with the catchable SC2020 instead of guessed at. The box is a
 * spawn result, a handle this unit owns and every program that links the
 * child unit can make. */
static void handle_options(void) {
  ScrStr *cmd = scr_str_new("/bin/true", 9);
  ScrArr *args = scr_arr_new(SCR_ELEM_STR, 0);
  ScrSpawnRes *one = scr_spawn_sync_dynamic(cmd, args, scr_dyn_undefined());
  scr_arr_release(args);
  scr_str_release(cmd);
  check(one != NULL, "the handle's own launch runs");
  if (one == NULL) return;
  ScrDyn *options = scr_spawn_res_to_dyn(one);
  ScrSpawnRes *res = spawn_with_options(options);
  check(res == NULL, "a native handle as options leaves no result");
  check(take_error("SC2020", "spawnSync with a native handle as options has no native lowering"),
        "a native handle as options is refused with the catchable SC2020");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
  scr_spawn_res_release(one);
}

/* A plain object still reads its members: the empty spread above must not
 * have replaced the ordinary copy. */
static void plain_object_options(void) {
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *name = scr_str_new("utf8", 4);
  scr_dyn_obj_set(options, "encoding", 8, scr_dyn_new_str(name));
  scr_str_release(name);
  expect_spawn_or_throw(options, "a plain object as options leaves a result or an error");
  scr_dyn_release(options);
}

int main(void) {
  scr_init();
  buffer_options();
  typed_array_options();
  data_view_options();
  buffer_named_option();
  data_view_named_option();
  promise_options();
  handle_options();
  plain_object_options();
  printf("child options object kinds: %ld checks, %ld failed\n", total, failed);
  scr_context_cleanup();
  return failed == 0 ? 0 : 1;
}
