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

static void stdio_extra_descriptor_refused(void) {
  ScrDyn *stdio = scr_dyn_new_arr();
  scr_dyn_arr_push(stdio, text("ignore"));
  scr_dyn_arr_push(stdio, text("pipe"));
  scr_dyn_arr_push(stdio, text("pipe"));
  scr_dyn_arr_push(stdio, text("pipe"));
  ScrDyn *options = options_with_stdio(stdio);
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "an extra descriptor leaves no result");
  check(take_error("SC2020",
                   "spawnSync with an additional stdio descriptor has no native lowering"),
        "an extra descriptor is refused");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void stdio_descriptor_number_refused(void) {
  ScrDyn *stdio = scr_dyn_new_arr();
  scr_dyn_arr_push(stdio, text("ignore"));
  scr_dyn_arr_push(stdio, scr_dyn_new_num(1));
  scr_dyn_arr_push(stdio, text("pipe"));
  ScrDyn *options = options_with_stdio(stdio);
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a descriptor number leaves no result");
  check(take_error("SC2020",
                   "spawnSync with a stdio descriptor number has no native lowering"),
        "a descriptor number is refused");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

static void maxbuffer_refused(void) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "maxBuffer", 9, scr_dyn_new_num(16));
  ScrSpawnRes *res = spawn_printf(options);
  check(res == NULL, "a maxBuffer leaves no result");
  check(take_error("SC2020", "spawnSync with a maxBuffer option has no native lowering"),
        "a valid maxBuffer is refused");
  scr_spawn_res_release(res);
  scr_dyn_release(options);
}

int main(void) {
  scr_init();
  stdio_element_getter_throws();
  stdio_array_still_spawns();
  stdio_extra_descriptor_refused();
  stdio_descriptor_number_refused();
  maxbuffer_refused();
  printf("child stdio element getter: %ld checks, %ld failed\n", total, failed);
  scr_context_cleanup();
  return failed == 0 ? 0 : 1;
}
