/* fs.rm's options are read and validated before anything is removed: a
 * getter that throws, or a member that fails validation, is the whole answer,
 * and the file keeps its bytes.
 *
 * Node's rm runs validateRmdirOptions: undefined or a function (the callback
 * in the options position) means the defaults, and anything else must be an
 * object. The object's own enumerable members are copied once, in the
 * record's own key order (`{ ...defaults, ...options }`), and the copy is
 * validated: recursive, retryDelay, maxRetries, then force. A getter runs once,
 * during the copy, and a throw there stops the copy before the next member is
 * read.
 *
 * The fixture drives the callback entry point a compiled program uses
 * (scr_fs_callback_call), runs each deferred completion on the event loop, and
 * reports what the callback saw and what the file system kept. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define ORIGINAL "ORIGINAL"

static int failures;

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

static ScrDyn *throw_getter_error(void) {
  static const char message[] = "option getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* One shared getter: `reads_before_throw` successful answers of `getter_text`,
 * then a caught error. Zero throws on the first read. */
static const char *getter_text = "utf8";
static int getter_reads;
static int getter_reads_before_throw;

static ScrDyn *option_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_reads++;
  if (getter_reads <= getter_reads_before_throw) return text_value(getter_text);
  return throw_getter_error();
}

/* An options record whose `first` and `second` accessors both run the shared
 * getter. Accessors are inserted in that order, so the record's own key order
 * is the order the members are copied in. */
static ScrDyn *object_with_getters(const char *first, const char *second, int reads_before_throw) {
  ScrDyn *object = scr_dyn_new_obj();
  getter_reads = 0;
  getter_reads_before_throw = reads_before_throw;
  scr_dyn_obj_set_accessor(object, first, strlen(first), function_value(option_getter, first),
                           NULL);
  if (second != NULL)
    scr_dyn_obj_set_accessor(object, second, strlen(second), function_value(option_getter, second),
                             NULL);
  return object;
}

static ScrDyn *object_with_getter(const char *key, int reads_before_throw) {
  return object_with_getters(key, NULL, reads_before_throw);
}

/* A getter that answers one scripted string on every read. */
static const char *script_text;
static int script_reads;

static ScrDyn *script_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  script_reads++;
  return text_value(script_text);
}

static ScrDyn *object_with_script_getter(const char *key, const char *text) {
  script_text = text;
  script_reads = 0;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(object, key, strlen(key), function_value(script_getter, key), NULL);
  return object;
}

/* Two literal getters with their own counters, for rm's `force` and
 * `recursive`, so the first validation Node runs names its own property and
 * its own value. */
static const char *literal_a_text;
static const char *literal_b_text;
static int literal_a_reads;
static int literal_b_reads;

static ScrDyn *literal_getter_a(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  literal_a_reads++;
  return text_value(literal_a_text);
}

static ScrDyn *literal_getter_b(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  literal_b_reads++;
  return text_value(literal_b_text);
}

static ScrDyn *rm_distinct_getters(const char *force, const char *recursive) {
  literal_a_text = force;
  literal_b_text = recursive;
  literal_a_reads = 0;
  literal_b_reads = 0;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(object, "force", 5, function_value(literal_getter_a, "force"), NULL);
  scr_dyn_obj_set_accessor(object, "recursive", 9, function_value(literal_getter_b, "recursive"),
                           NULL);
  return object;
}

/* One distinct getter per rm member, each with its own counter. Every read
 * appends the member's name to a shared log, so the log is the exact order
 * the members were read in. A member marked to throw throws on its read; the
 * others answer a valid value. */
enum { MEMBER_RECURSIVE, MEMBER_FORCE, MEMBER_MAX_RETRIES, MEMBER_RETRY_DELAY, MEMBER_COUNT };
static const char *const member_names[MEMBER_COUNT] = {"recursive", "force", "maxRetries",
                                                       "retryDelay"};
static int member_reads[MEMBER_COUNT];
static bool member_throws[MEMBER_COUNT];
static char read_log[128];

static ScrDyn *member_answer(int member) {
  member_reads[member]++;
  if (read_log[0] != 0) strncat(read_log, ",", sizeof read_log - strlen(read_log) - 1);
  strncat(read_log, member_names[member], sizeof read_log - strlen(read_log) - 1);
  if (member_throws[member]) return throw_getter_error();
  switch (member) {
    case MEMBER_RECURSIVE: return scr_dyn_new_bool(false);
    case MEMBER_FORCE: return scr_dyn_new_bool(true);
    case MEMBER_MAX_RETRIES: return scr_dyn_new_num(0);
    default: return scr_dyn_new_num(10);
  }
}

static ScrDyn *recursive_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(MEMBER_RECURSIVE);
}

static ScrDyn *force_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(MEMBER_FORCE);
}

static ScrDyn *max_retries_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(MEMBER_MAX_RETRIES);
}

static ScrDyn *retry_delay_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(MEMBER_RETRY_DELAY);
}

static const ScrDynThunk member_thunks[MEMBER_COUNT] = {recursive_getter, force_getter,
                                                        max_retries_getter, retry_delay_getter};

/* A record with the given members inserted in `order`, each behind its own
 * getter; `throwing` names the member whose getter throws, or -1. */
static ScrDyn *object_with_member_getters(const int *order, int count, int throwing) {
  memset(member_reads, 0, sizeof member_reads);
  memset(member_throws, 0, sizeof member_throws);
  read_log[0] = 0;
  if (throwing >= 0) member_throws[throwing] = true;
  ScrDyn *object = scr_dyn_new_obj();
  for (int i = 0; i < count; i++) {
    const char *name = member_names[order[i]];
    scr_dyn_obj_set_accessor(object, name, strlen(name),
                             function_value(member_thunks[order[i]], name), NULL);
  }
  return object;
}

/* What the completion saw: whether the callback ran, and its error's message. */
static int callback_runs;
static char callback_error[128];

static ScrDyn *record_callback(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  callback_runs++;
  if (argc > 0 && args[0] != NULL && args[0]->kind != SCR_DYN_NULL &&
      args[0]->kind != SCR_DYN_UNDEF) {
    ScrDyn *message = scr_dyn_obj_read(args[0], "message", 7);
    if (message != NULL && message->kind == SCR_DYN_STR &&
        message->v.str->len < sizeof callback_error) {
      memcpy(callback_error, message->v.str->data, message->v.str->len);
      callback_error[message->v.str->len] = 0;
    }
    scr_dyn_release(message);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *callback_value(void) { return function_value(record_callback, "callback"); }

/* The call's delivery: a synchronous throw (no completion runs) or the one
 * completion the loop ran, with the message either carried. */
typedef struct {
  bool threw;
  int callbacks;
  char error[128];
} Delivery;

static void delivery_error(Delivery *out, ScrDyn *error) {
  if (error != NULL && error->kind == SCR_DYN_STR) {
    if (error->v.str->len < sizeof out->error) {
      memcpy(out->error, error->v.str->data, error->v.str->len);
      out->error[error->v.str->len] = 0;
    }
  } else if (error != NULL) {
    ScrDyn *message = scr_dyn_obj_read(error, "message", 7);
    if (message != NULL && message->kind == SCR_DYN_STR &&
        message->v.str->len < sizeof out->error) {
      memcpy(out->error, message->v.str->data, message->v.str->len);
      out->error[message->v.str->len] = 0;
    }
    scr_dyn_release(message);
  }
}

/* Takes a pending exception into `out`, if there is one. */
static bool take_exception(Delivery *out) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  out->threw = true;
  delivery_error(out, error);
  scr_dyn_release(error);
  scr_caught_release(caught);
  return true;
}

static void reset(void) {
  callback_runs = 0;
  callback_error[0] = 0;
}

static Delivery call(const char *member, ScrDyn **items, size_t count) {
  Delivery out = {false, 0, "-"};
  ScrDyn *args = scr_dyn_new_arr();
  for (size_t i = 0; i < count; i++) scr_dyn_arr_push(args, scr_dyn_retain(items[i]));
  ScrStr *name = scr_str_new(member, strlen(member));
  ScrDyn *answer = scr_fs_callback_call(name, args);
  scr_str_release(name);
  scr_dyn_release(args);
  scr_dyn_release(answer);
  if (take_exception(&out)) return out;
  scr_loop_run(scr_promise_settled_void());
  out.callbacks = callback_runs;
  if (callback_runs > 0 && callback_error[0] != 0) {
    memcpy(out.error, callback_error, sizeof out.error);
  }
  return out;
}

static ScrDyn *path_value(const char *path) { return text_value(path); }

static void write_text(const char *path, const char *text) {
  FILE *file = fopen(path, "wb");
  fputs(text, file);
  fclose(file);
}

static bool file_is(const char *path, const char *want) {
  FILE *file = fopen(path, "rb");
  if (file == NULL) return false;
  char buffer[128];
  size_t n = fread(buffer, 1, sizeof buffer, file);
  fclose(file);
  return n == strlen(want) && memcmp(buffer, want, n) == 0;
}

static const char *contents_of(const char *path) {
  if (access(path, F_OK) != 0) return "removed";
  if (file_is(path, ORIGINAL)) return "kept";
  return "other";
}

static const char *delivery_name(Delivery got) {
  return got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none";
}

/* One case's verdict: the shared getter's read count, the delivery (a
 * synchronous throw or exactly one callback run) with its message, and what
 * the path holds. */
static void check(const char *label, int expected_reads, const char *expected_delivery,
                  int expected_callbacks, const char *expected_error,
                  const char *expected_contents, const char *path, Delivery got) {
  const char *delivery = delivery_name(got);
  const char *contents = contents_of(path);
  bool ok = getter_reads == expected_reads && strcmp(delivery, expected_delivery) == 0 &&
            got.callbacks == expected_callbacks && strcmp(got.error, expected_error) == 0 &&
            strcmp(contents, expected_contents) == 0;
  if (!ok) failures++;
  printf("%s reads=%d delivery=%s callback=%d error=%s contents=%s %s\n", label, getter_reads,
         delivery, got.callbacks, got.error, contents, ok ? "ok" : "FAILED");
}

/* fs.rm copies the enumerable members before it validates them: `force`
 * comes before `recursive` in the record, so the copy reads it first and the
 * throwing getter stops the call before the other member is read. */
static void rm_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_getters("force", "recursive", 0),
                      callback_value()};
  Delivery got = call("rm", items, 3);
  check("rm snapshot order", 1, "threw", 0, "option getter threw", "kept", path, got);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* fs.rm with a recursive getter that throws on the first read. */
static void rm_recursive_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_getter("recursive", 0), callback_value()};
  Delivery got = call("rm", items, 3);
  check("rm recursive", 1, "threw", 0, "option getter threw", "kept", path, got);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* fs.rm with `force: 'yes'`: Node's validateBoolean rejects the truthy
 * non-boolean synchronously, before the path is removed. */
static void rm_force_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_script_getter("force", "yes"),
                      callback_value()};
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options.force\" property must be of type boolean. Received type string ('yes')";
  bool ok = got.threw && got.callbacks == 0 && script_reads == 1 && strcmp(got.error, want) == 0 &&
            file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm force non-boolean reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         script_reads, delivery_name(got), got.callbacks, got.error, contents_of(path),
         ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* Both rm booleans invalid, each behind a different getter: Node validates
 * recursive first, so its error names options.recursive and the value its
 * own getter answered. */
static void rm_order_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), rm_distinct_getters("yes", "no"), callback_value()};
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options.recursive\" property must be of type boolean. Received type string ('no')";
  bool ok = got.threw && got.callbacks == 0 && literal_a_reads == 1 && literal_b_reads == 1 &&
            strcmp(got.error, want) == 0 && file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm validation order force-reads=%d recursive-reads=%d delivery=%s callback=%d "
         "error=%s contents=%s %s\n",
         literal_a_reads, literal_b_reads, delivery_name(got), got.callbacks, got.error,
         contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* validateRmdirOptions rejects a non-object options value before its spread.
 * A string in that position throws ERR_INVALID_ARG_TYPE synchronously and the
 * file is left untouched. */
static void rm_string_options_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  getter_reads = 0;
  ScrDyn *items[3] = {path_value(path), path_value("utf8"), callback_value()};
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options\" argument must be of type object. Received type string ('utf8')";
  bool ok = got.threw && got.callbacks == 0 && strcmp(got.error, want) == 0 &&
            file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm string options reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         getter_reads, delivery_name(got), got.callbacks, got.error, contents_of(path),
         ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* The removal guard: an option read has already thrown, and the retrying
 * removal runs with that exception pending. It must not unlink the file. */
static void rm_guard_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *options = object_with_getter("force", 0);
  ScrDyn *force = scr_fs_option_get(options, "force"); /* throws */
  scr_dyn_release(force);
  scr_dyn_release(options);
  ScrStr *target = scr_str_new(path, strlen(path));
  scr_fs_rm_opts_retry(target, false, true, 0, 100);
  scr_str_release(target);
  Delivery got = {false, 0, "-"};
  take_exception(&got);
  check("rm guard", 1, "threw", 0, "option getter threw", "kept", path, got);
}

/* fs.rm with one member behind a getter that throws on the first read: the
 * copy stops there, the call throws, and the file is never removed. */
static void rm_member_case(const char *path, const char *member, const char *label) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_getter(member, 0), callback_value()};
  Delivery got = call("rm", items, 3);
  check(label, 1, "threw", 0, "option getter threw", "kept", path, got);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* fs.rm with a plain data options record (or none at all). `options` NULL is
 * the two-argument form, fs.rm(path, cb). With no expected error the request
 * runs and the callback sees no error; otherwise the call throws and the file
 * is kept. */
static void rm_removes_case(const char *path, const char *label, ScrDyn *options,
                            const char *expected_error) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), options != NULL ? options : callback_value(),
                      options != NULL ? callback_value() : NULL};
  size_t count = options != NULL ? 3 : 2;
  Delivery got = call("rm", items, count);
  bool removes = expected_error == NULL;
  const char *want = removes ? "-" : expected_error;
  const char *contents = contents_of(path);
  bool ok = (removes ? !got.threw && got.callbacks == 1 : got.threw && got.callbacks == 0) &&
            strcmp(got.error, want) == 0 &&
            strcmp(contents, removes ? "removed" : "kept") == 0;
  if (!ok) failures++;
  printf("%s delivery=%s callback=%d error=%s contents=%s %s\n", label, delivery_name(got),
         got.callbacks, got.error, contents, ok ? "ok" : "FAILED");
  for (size_t i = 0; i < count; i++) scr_dyn_release(items[i]);
}

static ScrDyn *rm_data_options(bool set_undefined_force, double max_retries) {
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "force", 5,
                  set_undefined_force ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_bool(true));
  scr_dyn_obj_set(object, "recursive", 9, scr_dyn_new_bool(false));
  scr_dyn_obj_set(object, "maxRetries", 10, scr_dyn_new_num(max_retries));
  scr_dyn_obj_set(object, "retryDelay", 10, scr_dyn_new_num(10));
  return object;
}

/* Every rm member behind its own getter and counter, inserted in an order
 * unlike the validation order. The copy reads each member exactly once, in the
 * record's own key order, and the valid answers let the removal run. */
static void rm_own_key_order_case(const char *path) {
  static const int order[MEMBER_COUNT] = {MEMBER_MAX_RETRIES, MEMBER_FORCE, MEMBER_RETRY_DELAY,
                                          MEMBER_RECURSIVE};
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_member_getters(order, MEMBER_COUNT, -1),
                      callback_value()};
  Delivery got = call("rm", items, 3);
  const char *contents = contents_of(path);
  bool ok = !got.threw && got.callbacks == 1 && strcmp(got.error, "-") == 0 &&
            strcmp(read_log, "maxRetries,force,retryDelay,recursive") == 0 &&
            member_reads[MEMBER_RECURSIVE] == 1 && member_reads[MEMBER_FORCE] == 1 &&
            member_reads[MEMBER_MAX_RETRIES] == 1 && member_reads[MEMBER_RETRY_DELAY] == 1 &&
            strcmp(contents, "removed") == 0;
  if (!ok) failures++;
  printf("rm own-key order log=%s recursive-reads=%d force-reads=%d maxRetries-reads=%d "
         "retryDelay-reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         read_log, member_reads[MEMBER_RECURSIVE], member_reads[MEMBER_FORCE],
         member_reads[MEMBER_MAX_RETRIES], member_reads[MEMBER_RETRY_DELAY], delivery_name(got),
         got.callbacks, got.error, contents, ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* The same distinct getters with the second member throwing: the members
 * before it are read once, the ones after it are never read, and the file is
 * kept. */
static void rm_own_key_throw_case(const char *path) {
  static const int order[MEMBER_COUNT] = {MEMBER_RETRY_DELAY, MEMBER_FORCE, MEMBER_RECURSIVE,
                                          MEMBER_MAX_RETRIES};
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = {path_value(path), object_with_member_getters(order, MEMBER_COUNT, MEMBER_FORCE),
                      callback_value()};
  Delivery got = call("rm", items, 3);
  const char *contents = contents_of(path);
  bool ok = got.threw && got.callbacks == 0 && strcmp(got.error, "option getter threw") == 0 &&
            strcmp(read_log, "retryDelay,force") == 0 && member_reads[MEMBER_RETRY_DELAY] == 1 &&
            member_reads[MEMBER_FORCE] == 1 && member_reads[MEMBER_RECURSIVE] == 0 &&
            member_reads[MEMBER_MAX_RETRIES] == 0 && strcmp(contents, "kept") == 0;
  if (!ok) failures++;
  printf("rm own-key throw log=%s recursive-reads=%d force-reads=%d maxRetries-reads=%d "
         "retryDelay-reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         read_log, member_reads[MEMBER_RECURSIVE], member_reads[MEMBER_FORCE],
         member_reads[MEMBER_MAX_RETRIES], member_reads[MEMBER_RETRY_DELAY], delivery_name(got),
         got.callbacks, got.error, contents, ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: %s <dir>\n", argv[0]);
    return 2;
  }
  char file[4096];
  snprintf(file, sizeof file, "%s/rm.txt", argv[1]);

  rm_case(file);
  rm_recursive_case(file);
  rm_force_case(file);
  rm_order_case(file);
  rm_string_options_case(file);

  rm_guard_case(file);
  rm_member_case(file, "recursive", "rm recursive getter");
  rm_member_case(file, "force", "rm force getter");
  rm_member_case(file, "maxRetries", "rm maxRetries getter");
  rm_member_case(file, "retryDelay", "rm retryDelay getter");
  rm_removes_case(file, "rm valid options", rm_data_options(false, 0), NULL);
  rm_removes_case(file, "rm without options", NULL, NULL);
  rm_own_key_order_case(file);
  rm_own_key_throw_case(file);
  rm_removes_case(file, "rm maxRetries range", rm_data_options(false, -1),
                  "The value of \"options.maxRetries\" is out of range. It must be >= 0 && <= "
                  "4294967295. Received -1");
  rm_removes_case(file, "rm undefined force", rm_data_options(true, 0),
                  "The \"options.force\" property must be of type boolean. Received undefined");

  if (failures != 0) {
    fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  printf("fs rm option getter abort checks passed\n");
  return 0;
}
