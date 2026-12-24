/* A filesystem request whose option getter throws must not touch the path:
 * the exception is the whole answer, and an existing file keeps its bytes.
 *
 * Node reads option members from the object it was given, and each read may
 * run a getter. The cases below answer a valid value on the reads before the
 * throwing one, so the throw lands where Node's own flow would raise it:
 *
 *   - writeFile reads options.encoding twice in getOptions and a third time
 *     only when the data is a string, for Buffer.from; a Buffer payload is
 *     written as its own bytes and never reads the encoding again. It reads
 *     options.flag right after getOptions, before the flush check and the
 *     data conversion, for a descriptor as well as a path.
 *   - appendFile reads the encoding twice, then copies the enumerable members
 *     (copyObject) before handing the copy to writeFile. Only the first read
 *     exempts 'buffer'; the second read that same answer fails assertEncoding.
 *   - rm validates that options is an object before it copies the enumerable
 *     members; the booleans accept only booleans, in Node's validation order.
 *   - readdir reads the encoding once for the 'buffer' test, again for
 *     assertEncoding, then recursive, then withFileTypes, then the encoding
 *     once more for the request, which decodes the names with that answer; on
 *     the nonrecursive path it reads withFileTypes a second time for the
 *     binding call.
 *
 * Every throw is synchronous: no completion runs. The sync-write and
 * write-stream guards get direct cases too, where an option read has already
 * thrown and the write entry point runs with that exception pending.
 *
 * The fixture drives the callback entry points a compiled program uses
 * (scr_fs_callback_call), runs each deferred completion on the event loop, and
 * reports what the callback saw and what the file system kept. */
#include "scr_runtime.h"

#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define ORIGINAL "ORIGINAL"
#define REPLACEMENT "REPLACEMENT"
#define APPENDED ORIGINAL REPLACEMENT

extern long scr_str_live_count(void); /* scr_string.c */

static int failures;

/* One getter for every case: `reads_before_throw` successful answers first,
 * then a caught error. Zero throws on the first read. */
static const char *getter_text = "utf8";
static int getter_reads;
static int getter_reads_before_throw;

/* The shared answer: `text` for the reads before the throw, then the caught
 * error the cases look for. */
static ScrDyn *getter_answer(const char *text) {
  getter_reads++;
  if (getter_reads <= getter_reads_before_throw) {
    ScrStr *answer = scr_str_new(text, strlen(text));
    ScrDyn *value = scr_dyn_new_str(answer);
    scr_str_release(answer);
    return value;
  }
  static const char message[] = "option getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *option_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return getter_answer(getter_text);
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

/* readdir's completion: how many names it carried and the first one, so a
 * case can prove which encoding the request decoded with. */
static int readdir_names_count;
static char readdir_first_name[64];

static ScrDyn *readdir_names_callback(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  callback_runs++;
  readdir_names_count = 0;
  readdir_first_name[0] = 0;
  if (argc > 1 && args[1] != NULL && args[1]->kind == SCR_DYN_ARR) {
    readdir_names_count = (int)scr_dyn_arr_len(args[1]);
    ScrDyn *first = scr_dyn_arr_at(args[1], 0);
    if (first != NULL && first->kind == SCR_DYN_STR &&
        first->v.str->len < sizeof readdir_first_name) {
      memcpy(readdir_first_name, first->v.str->data, first->v.str->len);
      readdir_first_name[first->v.str->len] = 0;
    }
    scr_dyn_release(first);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

/* A flag member that keeps answering "a": the append-copy case uses it to
 * show the original record is read no more after the copy. */
static ScrDyn *flag_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return getter_answer("a");
}

/* A getter whose successive reads answer scripted values, so a later read can
 * differ from the first without throwing, and a getter that throws on every
 * read. Distinguishable answers let an order check prove which property was
 * validated (or read) first. */
typedef enum { SCRIPT_STR, SCRIPT_NUM, SCRIPT_THROW } ScriptKind;
typedef struct {
  ScriptKind kind;
  const char *text;
  double number;
} ScriptStep;
static const ScriptStep *script_steps;
static int script_count;
static int script_index;
static int script_reads;
static int throw_getter_reads;

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

static void script_set(const ScriptStep *steps, int count) {
  script_steps = steps;
  script_count = count;
  script_index = 0;
  script_reads = 0;
}

static ScrDyn *script_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  int index = script_count > 0 ? script_index++ : 0;
  if (index >= script_count) index = script_count - 1;
  script_reads++;
  if (script_count == 0 || script_steps[index].kind == SCRIPT_THROW) {
    static const char message[] = "option getter threw";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  if (script_steps[index].kind == SCRIPT_NUM) return scr_dyn_new_num(script_steps[index].number);
  return text_value(script_steps[index].text);
}

static ScrDyn *throwing_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  throw_getter_reads++;
  static const char message[] = "option getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* Two literal getters with distinguishable answers, for an option record
 * whose members are read or validated in a contested order. */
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

/* An options record with one scripted accessor property. */
static ScrDyn *object_with_script_getter(const char *key, const ScriptStep *steps, int count) {
  script_set(steps, count);
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(object, key, strlen(key), function_value(script_getter, key), NULL);
  return object;
}

/* rm's `force` and `recursive` behind two different getters, so the first
 * validation Node runs names its own property and its own value. */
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

/* readdir's `encoding` behind a scripted getter, with a `withFileTypes`
 * getter that throws if the request reaches it. */
static ScrDyn *readdir_script_object(const ScriptStep *steps, int count) {
  script_set(steps, count);
  throw_getter_reads = 0;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(object, "encoding", 8, function_value(script_getter, "encoding"), NULL);
  scr_dyn_obj_set_accessor(object, "withFileTypes", 13,
                           function_value(throwing_getter, "withFileTypes"), NULL);
  return object;
}

/* The stateful codec regression: three accessors share one state, so the order
 * the request reads them in decides the codec the listing is decoded with.
 * `recursive` marks a flag, `withFileTypes` switches the codec to "hex" only
 * once that flag is marked, and `encoding` answers the current codec. Node
 * reads recursive before withFileTypes, so the request's final encoding read
 * answers "hex" and a file named U+00E9 (UTF-8 c3 a9) is reported as "c3a9". If
 * withFileTypes ran first it would leave the codec at "utf8" and the same file
 * would be reported as its decoded character. */
static bool codec_flag;
static const char *codec_name;
static int codec_encoding_reads;
static int codec_recursive_reads;
static int codec_with_types_reads;

static ScrDyn *codec_encoding_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  codec_encoding_reads++;
  return text_value(codec_name);
}

static ScrDyn *codec_recursive_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  codec_recursive_reads++;
  codec_flag = true;
  return scr_dyn_new_bool(false);
}

static ScrDyn *codec_with_types_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  codec_with_types_reads++;
  if (codec_flag) codec_name = "hex";
  return scr_dyn_new_bool(false);
}

static ScrDyn *codec_options(void) {
  codec_flag = false;
  codec_name = "utf8";
  codec_encoding_reads = 0;
  codec_recursive_reads = 0;
  codec_with_types_reads = 0;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(object, "encoding", 8, function_value(codec_encoding_getter, "encoding"),
                           NULL);
  scr_dyn_obj_set_accessor(object, "recursive", 9,
                           function_value(codec_recursive_getter, "recursive"), NULL);
  scr_dyn_obj_set_accessor(object, "withFileTypes", 13,
                           function_value(codec_with_types_getter, "withFileTypes"), NULL);
  return object;
}

/* An options record whose `first` and `second` accessors run the named
 * getters. Accessors are inserted in that order, so the record's own key order
 * is the order the members are read in. */
static ScrDyn *object_with_named_getters(const char *first, ScrDynThunk first_thunk,
                                         const char *second, ScrDynThunk second_thunk,
                                         int reads_before_throw) {
  ScrDyn *object = scr_dyn_new_obj();
  getter_reads = 0;
  getter_reads_before_throw = reads_before_throw;
  scr_dyn_obj_set_accessor(object, first, strlen(first), function_value(first_thunk, first), NULL);
  if (second != NULL)
    scr_dyn_obj_set_accessor(object, second, strlen(second), function_value(second_thunk, second),
                             NULL);
  return object;
}

static ScrDyn *object_with_getters(const char *first, const char *second, int reads_before_throw) {
  return object_with_named_getters(first, option_getter, second, option_getter,
                                   reads_before_throw);
}

static ScrDyn *object_with_getter(const char *key, int reads_before_throw) {
  return object_with_getters(key, NULL, reads_before_throw);
}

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

static void reset(void) {
  callback_runs = 0;
  callback_error[0] = 0;
  readdir_names_count = -1;
  readdir_first_name[0] = 0;
}

static Delivery call(const char *member, ScrDyn **items, size_t count) {
  Delivery out = { false, 0, "-" };
  ScrDyn *args = scr_dyn_new_arr();
  for (size_t i = 0; i < count; i++) scr_dyn_arr_push(args, scr_dyn_retain(items[i]));
  ScrStr *name = scr_str_new(member, strlen(member));
  ScrDyn *answer = scr_fs_callback_call(name, args);
  scr_str_release(name);
  scr_dyn_release(args);
  scr_dyn_release(answer);
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    out.threw = true;
    delivery_error(&out, error);
    scr_dyn_release(error);
    scr_caught_release(caught);
    return out;
  }
  scr_loop_run(scr_promise_settled_void());
  out.callbacks = callback_runs;
  if (callback_runs > 0 && callback_error[0] != 0) {
    memcpy(out.error, callback_error, sizeof out.error);
  }
  return out;
}

static ScrDyn *path_value(const char *path) {
  ScrStr *text = scr_str_new(path, strlen(path));
  ScrDyn *value = scr_dyn_new_str(text);
  scr_str_release(text);
  return value;
}

static ScrBytes *bytes_of(const char *text) {
  size_t len = strlen(text);
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)len);
  memcpy(bytes->data, text, len);
  return bytes;
}

static ScrDyn *buffer_value(const char *text) {
  ScrBytes *bytes = bytes_of(text);
  ScrDyn *value = scr_dyn_new_buffer(bytes);
  scr_bytes_release(bytes);
  return value;
}

/* A Uint16Array sliced view over a wider array: its raw bytes are what Node
 * writes, two per element, not one narrowed byte per element. */
static ScrDyn *wide_sliced_view_value(void) {
  ScrBytes *parent = scr_bytes_new(SCR_BYTES_U16, 4);
  scr_bytes_set(parent, 0, 0x1111);
  scr_bytes_set(parent, 1, 0x1234);
  scr_bytes_set(parent, 2, 0x5678);
  scr_bytes_set(parent, 3, 0x2222);
  ScrBytes *view = scr_bytes_subarray(parent, 1, 3);
  scr_bytes_release(parent);
  ScrDyn *value = scr_dyn_new_bytes(view);
  scr_bytes_release(view);
  return value;
}

static ScrDyn *callback_value(void) { return function_value(record_callback, "callback"); }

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

static bool file_bytes_are(const char *path, const unsigned char *want, size_t want_len) {
  FILE *file = fopen(path, "rb");
  if (file == NULL) return false;
  unsigned char buffer[128];
  size_t n = fread(buffer, 1, sizeof buffer, file);
  fclose(file);
  return n == want_len && memcmp(buffer, want, n) == 0;
}

static const char *contents_of(const char *path) {
  if (file_is(path, ORIGINAL)) return "kept";
  if (file_is(path, REPLACEMENT)) return "written";
  if (file_is(path, APPENDED)) return "appended";
  return "other";
}

/* One case's verdict: the read sequence, the delivery (a synchronous throw or
 * exactly one callback run) with its message, and the path's bytes. */
static void check(const char *label, int expected_reads, const char *expected_delivery,
                  int expected_callbacks, const char *expected_error,
                  const char *expected_contents, const char *path, Delivery got) {
  const char *delivery = got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none";
  const char *contents = contents_of(path);
  bool ok = getter_reads == expected_reads && strcmp(delivery, expected_delivery) == 0 &&
            got.callbacks == expected_callbacks && strcmp(got.error, expected_error) == 0 &&
            strcmp(contents, expected_contents) == 0;
  if (!ok) failures++;
  printf("%s reads=%d delivery=%s callback=%d error=%s contents=%s %s\n", label, getter_reads,
         delivery, got.callbacks, got.error, contents, ok ? "ok" : "FAILED");
}

/* fs.writeFile / fs.appendFile over `data`: the getter answers the reads
 * before `reads_before_throw` and throws on the one after them. */
static void write_case(const char *path, const char *member, ScrDyn *data, int reads_before_throw,
                       int expected_reads, const char *expected_delivery, int expected_callbacks,
                       const char *expected_contents) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = {path_value(path), data, object_with_getter("encoding", reads_before_throw),
                      callback_value()};
  Delivery got = call(member, items, 4);
  check(member, expected_reads, expected_delivery, expected_callbacks,
        strcmp(expected_delivery, "threw") == 0 ? "option getter threw" : "-", expected_contents,
        path, got);
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

/* fs.writeFile over a string whose flag getter throws: the flag decides
 * whether the open truncates, and the throwing read comes before it. */
static void flag_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = {path_value(path), path_value(REPLACEMENT), object_with_getter("flag", 0),
                      callback_value()};
  Delivery got = call("writeFile", items, 4);
  check("writeFile flag", 1, "threw", 0, "option getter threw", "kept", path, got);
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

/* writeFile with a descriptor still reads options.flag before the flush check
 * and the data conversion. A getter that throws there ends the call before the
 * descriptor is written. */
static void write_fd_flag_throw_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  int fd = open(path, O_RDWR);
  ScrDyn *fd_value = scr_dyn_new_num(fd);
  ScrDyn *items[4] = { fd_value, buffer_value(REPLACEMENT), object_with_getter("flag", 0),
                       callback_value() };
  Delivery got = call("writeFile", items, 4);
  check("writeFile fd flag", 1, "threw", 0, "option getter threw", "kept", path, got);
  close(fd);
  scr_dyn_release(fd_value);
  for (size_t i = 1; i < 4; i++) scr_dyn_release(items[i]);
}

/* The same descriptor surface with a flag getter that answers: it is read
 * once and the bytes go to the descriptor. */
static void write_fd_flag_value_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  int fd = open(path, O_RDWR);
  ScrDyn *fd_value = scr_dyn_new_num(fd);
  ScrDyn *items[4] = { fd_value, buffer_value(REPLACEMENT), object_with_getter("flag", 99),
                       callback_value() };
  Delivery got = call("writeFile", items, 4);
  check("writeFile fd flag value", 1, "callback", 1, "-", "written", path, got);
  close(fd);
  scr_dyn_release(fd_value);
  for (size_t i = 1; i < 4; i++) scr_dyn_release(items[i]);
}

/* appendFile copies the enumerable members once and hands the copy on, so
 * each getter runs once there: encoding twice in getOptions, then encoding and
 * flag in the copy. A later read of the original would run the flag getter a
 * fourth time (and there is none). */
static void append_copy_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = {path_value(path), buffer_value(REPLACEMENT),
                      object_with_named_getters("encoding", option_getter, "flag", flag_getter, 99),
                      callback_value()};
  Delivery got = call("appendFile", items, 4);
  check("appendFile copies options", 4, "callback", 1, "-", "appended", path, got);
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

#define INVALID_BOGUS "The argument 'encoding' is invalid encoding. Received 'bogus'"

/* A string payload's third encoding read answers a truthy non-string.
 * Buffer.from falls back to UTF-8 for it, so the write succeeds. */
static void write_third_number_case(const char *path) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_NUM, NULL, 42 },
  };
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = { path_value(path), path_value(REPLACEMENT),
                       object_with_script_getter("encoding", steps, 3), callback_value() };
  Delivery got = call("writeFile", items, 4);
  bool ok = !got.threw && got.callbacks == 1 && script_reads == 3 &&
            file_is(path, REPLACEMENT);
  if (!ok) failures++;
  printf("writeFile third encoding number reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         script_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

/* appendFile's copy carries the third read's value into writeFile, whose own
 * getOptions validates it. A changed, non-throwing read of "bogus" therefore
 * throws before a Buffer payload is converted or the path is opened. */
static void append_changed_encoding_case(const char *path) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "bogus", 0 },
  };
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = { path_value(path), buffer_value(REPLACEMENT),
                       object_with_script_getter("encoding", steps, 3), callback_value() };
  Delivery got = call("appendFile", items, 4);
  bool ok = got.threw && got.callbacks == 0 && script_reads == 3 &&
            strcmp(got.error, INVALID_BOGUS) == 0 && file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("appendFile changed encoding reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         script_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

/* Node exempts 'buffer' only on getOptions' first encoding read. A second
 * read that answers 'buffer' is not an encoding name, so assertEncoding
 * throws after two reads even for a byte payload, before copyObject runs. */
static void append_second_buffer_case(const char *path) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "buffer", 0 },
    { SCRIPT_STR, "utf8", 0 },
  };
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[4] = { path_value(path), buffer_value(REPLACEMENT),
                       object_with_script_getter("encoding", steps, 3), callback_value() };
  Delivery got = call("appendFile", items, 4);
  const char *want = "The argument 'encoding' is invalid encoding. Received 'buffer'";
  bool ok = got.threw && got.callbacks == 0 && script_reads == 2 &&
            strcmp(got.error, want) == 0 && file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("appendFile second buffer reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         script_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 4; i++) scr_dyn_release(items[i]);
}

/* A Uint16Array sliced view writes its raw bytes: two per element, exactly
 * as the view covers them. */
static void wide_view_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = { path_value(path), wide_sliced_view_value(), callback_value() };
  Delivery got = call("writeFile", items, 3);
  unsigned short words[2] = { 0x1234u, 0x5678u };
  unsigned char want[4];
  memcpy(want, words, sizeof want);
  bool bytes_ok = file_bytes_are(path, want, sizeof want);
  bool ok = !got.threw && got.callbacks == 1 && bytes_ok;
  if (!ok) failures++;
  printf("writeFile wide sliced view delivery=%s callback=%d bytes=%s %s\n",
         got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none", got.callbacks,
         bytes_ok ? "raw" : "wrong", ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* fs.rm with `force: 'yes'`: Node's validateBoolean rejects the truthy
 * non-boolean synchronously, before the path is removed. */
static void rm_force_case(const char *path) {
  static const ScriptStep steps[] = { { SCRIPT_STR, "yes", 0 } };
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = { path_value(path), object_with_script_getter("force", steps, 1),
                       callback_value() };
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options.force\" property must be of type boolean. Received type string ('yes')";
  bool ok = got.threw && got.callbacks == 0 && strcmp(got.error, want) == 0 &&
            file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm force non-boolean reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         script_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* validateRmdirOptions rejects a non-object options value before its spread.
 * A string in that position throws ERR_INVALID_ARG_TYPE synchronously and the
 * file is left untouched. */
static void rm_string_options_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = { path_value(path), path_value("utf8"), callback_value() };
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options\" argument must be of type object. Received type string ('utf8')";
  bool ok = got.threw && got.callbacks == 0 && strcmp(got.error, want) == 0 &&
            file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm string options reads=%d delivery=%s callback=%d error=%s contents=%s %s\n",
         getter_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* Both rm booleans invalid, each behind a different getter: Node validates
 * recursive first, so its error names options.recursive and the value its
 * own getter answered. */
static void rm_order_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *items[3] = { path_value(path), rm_distinct_getters("yes", "no"), callback_value() };
  Delivery got = call("rm", items, 3);
  const char *want =
      "The \"options.recursive\" property must be of type boolean. Received type string ('no')";
  bool ok = got.threw && got.callbacks == 0 && literal_a_reads == 1 && literal_b_reads == 1 &&
            strcmp(got.error, want) == 0 && file_is(path, ORIGINAL);
  if (!ok) failures++;
  printf("rm validation order force-reads=%d recursive-reads=%d delivery=%s callback=%d "
         "error=%s contents=%s %s\n",
         literal_a_reads, literal_b_reads,
         got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none", got.callbacks, got.error,
         contents_of(path), ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* readdir reads encoding once for the 'buffer' test and again for
 * assertEncoding. A getter answering utf8 then bogus fails on the second
 * read, before the withFileTypes getter runs. */
static void readdir_two_read_case(const char *directory) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "bogus", 0 },
  };
  reset();
  ScrDyn *items[3] = { path_value(directory), readdir_script_object(steps, 2),
                       callback_value() };
  Delivery got = call("readdir", items, 3);
  bool ok = got.threw && got.callbacks == 0 && script_reads == 2 && throw_getter_reads == 0 &&
            strcmp(got.error, INVALID_BOGUS) == 0;
  if (!ok) failures++;
  printf("readdir two reads reads=%d withFileTypes-reads=%d delivery=%s callback=%d error=%s %s\n",
         script_reads, throw_getter_reads,
         got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none", got.callbacks, got.error,
         ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* readdir's request reads options.encoding after assertEncoding has already
 * passed on a second answer. The third answer 'hex' is what decodes the
 * listing, so a file named A is reported as "41". */
static void readdir_third_read_case(const char *directory) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "invalid", 0 },
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "hex", 0 },
  };
  reset();
  ScrDyn *items[3] = { path_value(directory), object_with_script_getter("encoding", steps, 3),
                       function_value(readdir_names_callback, "callback") };
  Delivery got = call("readdir", items, 3);
  bool ok = !got.threw && got.callbacks == 1 && script_reads == 3 &&
            readdir_names_count == 1 && strcmp(readdir_first_name, "41") == 0;
  if (!ok) failures++;
  printf("readdir third encoding reads=%d delivery=%s callback=%d names=%d first=%s %s\n",
         script_reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, readdir_names_count, readdir_first_name, ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* A getter that throws on that third request read ends the call before the
 * directory is listed. */
static void readdir_third_throw_case(const char *directory) {
  static const ScriptStep steps[] = {
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_STR, "utf8", 0 },
    { SCRIPT_THROW, NULL, 0 },
  };
  reset();
  ScrDyn *items[3] = { path_value(directory), object_with_script_getter("encoding", steps, 3),
                       function_value(readdir_names_callback, "callback") };
  Delivery got = call("readdir", items, 3);
  bool ok = got.threw && got.callbacks == 0 && script_reads == 3 &&
            strcmp(got.error, "option getter threw") == 0;
  if (!ok) failures++;
  printf("readdir third throw reads=%d delivery=%s callback=%d error=%s %s\n", script_reads,
         got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none", got.callbacks, got.error,
         ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* The stateful codec regression: `recursive` marks the flag that lets
 * `withFileTypes` switch the codec to "hex". In Node's order the final encoding
 * read answers "hex" and the file named U+00E9 is reported as "c3a9"; with
 * withFileTypes read first the codec stays "utf8" and the name decodes to its
 * character. */
static void readdir_stateful_codec_case(const char *directory) {
  reset();
  ScrDyn *items[3] = { path_value(directory), codec_options(),
                       function_value(readdir_names_callback, "callback") };
  Delivery got = call("readdir", items, 3);
  bool ok = !got.threw && got.callbacks == 1 && readdir_names_count == 1 &&
            strcmp(readdir_first_name, "c3a9") == 0;
  if (!ok) failures++;
  printf("readdir stateful codec encoding-reads=%d recursive-reads=%d withFileTypes-reads=%d "
         "delivery=%s callback=%d names=%d first=%s %s\n",
         codec_encoding_reads, codec_recursive_reads, codec_with_types_reads,
         got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none", got.callbacks,
         readdir_names_count, readdir_first_name, ok ? "ok" : "FAILED");
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* fs.rm snapshots the enumerable members before it validates them: `force`
 * comes before `recursive` in the record, so the snapshot reads it first and
 * the throwing getter stops the call before the other member is read. */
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

/* One readdir call's live-string delta: the options record carries the
 * accessors, the call runs through the callback entry point, and the items
 * and any exception are released before the second count. The throw's own
 * allocations are not zero, so a case is judged against a control that
 * throws the same way with no encoding string in the request. */
static long readdir_delta(const char *directory, const char *first, const char *second,
                          int reads_before_throw, const char *encoding, int *reads,
                          Delivery *got) {
  reset();
  getter_text = encoding;
  ScrDyn *items[3] = {path_value(directory), object_with_getters(first, second, reads_before_throw),
                      callback_value()};
  long before = scr_str_live_count();
  *got = call("readdir", items, 3);
  long after = scr_str_live_count();
  *reads = getter_reads;
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
  getter_text = "utf8";
  return after - before;
}

/* The same measurement for a bare encoding string, whose invalid-encoding
 * throw is the control for the accessor case below. */
static long readdir_string_delta(const char *directory, const char *encoding, int *reads,
                                 Delivery *got) {
  reset();
  getter_reads = 0;
  ScrDyn *items[3] = {path_value(directory), path_value(encoding), callback_value()};
  long before = scr_str_live_count();
  *got = call("readdir", items, 3);
  long after = scr_str_live_count();
  *reads = getter_reads;
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
  return after - before;
}

/* fs.readdir with a nonempty encoding accessor before a second member whose
 * getter throws: the encoding string the request retained must be released on
 * the way out, so the case's live-string delta matches a control that throws
 * the same error without one. An invalid encoding throws before the second
 * member is read at all. */
static void readdir_case(const char *directory, const char *second, const char *encoding,
                         const char *expected_error) {
  int reads = 0;
  Delivery got;
  bool invalid = strcmp(encoding, "utf8") != 0 && strcmp(encoding, "latin1") != 0;
  long control;
  if (invalid) {
    /* Warm the error path, then measure the control: a bare encoding string
     * takes the same invalid-encoding throw with no accessor. */
    readdir_string_delta(directory, encoding, &reads, &got);
    control = readdir_string_delta(directory, encoding, &reads, &got);
  } else {
    /* A record whose only accessor throws on the first read: the same error
     * with no encoding string retained. */
    readdir_delta(directory, second, NULL, 0, "utf8", &reads, &got);
    control = readdir_delta(directory, second, NULL, 0, "utf8", &reads, &got);
  }
  /* A stable invalid answer must survive the second encoding read to reach
   * assertEncoding; the valid case throws on that read. */
  int reads_before_throw = invalid ? 99 : 1;
  readdir_delta(directory, "encoding", second, reads_before_throw, encoding, &reads, &got); /* warm */
  long delta = readdir_delta(directory, "encoding", second, reads_before_throw, encoding, &reads,
                             &got);
  bool strings_ok = delta == control;
  int expected_reads = 2;
  bool ok = got.threw && got.callbacks == 0 && strcmp(got.error, expected_error) == 0 &&
            reads == expected_reads && strings_ok;
  if (!ok) failures++;
  printf("readdir %s encoding=%s reads=%d delivery=%s callback=%d error=%s strings=%s "
         "delta=%ld control=%ld %s\n",
         second, encoding, reads, got.threw ? "threw" : got.callbacks == 1 ? "callback" : "none",
         got.callbacks, got.error, strings_ok ? "released" : "leaked", delta, control,
         ok ? "ok" : "FAILED");
}

/* The sync write guard: an option read has already thrown (the exception is
 * pending) and the write entry point still runs. The open would truncate, so
 * the guard keeps the existing bytes and leaves the exception pending. */
static void sync_write_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *options = object_with_getter("encoding", 0);
  ScrDyn *encoding = scr_fs_option_get(options, "encoding"); /* throws */
  scr_dyn_release(encoding);
  scr_dyn_release(options);
  ScrStr *target = scr_str_new(path, strlen(path));
  ScrStr *data = scr_str_new(REPLACEMENT, strlen(REPLACEMENT));
  scr_fs_write_file_flags(target, data, 0666, 0);
  scr_str_release(data);
  scr_str_release(target);
  Delivery got = { false, 0, "-" };
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    got.threw = true;
    delivery_error(&got, error);
    scr_dyn_release(error);
    scr_caught_release(caught);
  }
  check("writeFileSync guard", 1, "threw", 0, "option getter threw", "kept", path, got);
}

/* The same guard over byte data (scr_fs_write_file_flags_bytes). */
static void sync_bytes_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *options = object_with_getter("encoding", 0);
  ScrDyn *encoding = scr_fs_option_get(options, "encoding"); /* throws */
  scr_dyn_release(encoding);
  scr_dyn_release(options);
  ScrStr *target = scr_str_new(path, strlen(path));
  ScrBytes *data = bytes_of(REPLACEMENT);
  scr_fs_write_file_flags_bytes(target, data, 0666, 0);
  scr_bytes_release(data);
  scr_str_release(target);
  Delivery got = { false, 0, "-" };
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    got.threw = true;
    delivery_error(&got, error);
    scr_dyn_release(error);
    scr_caught_release(caught);
  }
  check("writeFileFlagsBytes guard", 1, "threw", 0, "option getter threw", "kept", path, got);
}

/* The write-stream guard: the flush getter throws while the stream reads its
 * options, so the construct hook is never scheduled. Running the loop must
 * leave the file alone; without the guard the deferred construct opens the
 * path with the default 'w' flags and truncates it. */
static void stream_case(const char *path) {
  write_text(path, ORIGINAL);
  reset();
  ScrDyn *options = object_with_getter("flush", 0);
  ScrDyn *target = path_value(path);
  ScrStream *stream = scr_fs_write_stream_new(target, options);
  Delivery got = { false, 0, "-" };
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    got.threw = true;
    delivery_error(&got, error);
    scr_dyn_release(error);
    scr_caught_release(caught);
  }
  if (stream != NULL) {
    /* The option read threw and the constructor still ran: the guard is
     * missing. Report it as a different delivery so the check fails. */
    scr_stream_release(stream);
    got.threw = false;
    got.callbacks = 0;
    strcpy(got.error, "stream created");
  }
  scr_loop_run(scr_promise_settled_void());
  scr_dyn_release(target);
  scr_dyn_release(options);
  check("WriteStream guard", 1, "threw", 0, "option getter threw", "kept", path, got);
}


#ifdef SCR_ASAN_CASES
/* The four ownership cases the sanitizer build proves: the cached flag value
 * must have one owner, and every early return between caching it and the
 * release point must give it back. Each drives the sync write entry the way a
 * program does — scr_fs_cb_invoke dispatches the sync members first — and the
 * options object outlives the call, so a shared owner is a use-after-free and
 * a skipped release is a leak. */

static void asan_sync_call(const char *path, const char *data, ScrDyn *options, const char *member) {
  /* The items own their references, so the caller's options object stays
   * alive for the check after the call. */
  ScrDyn *items[3] = { path_value(path), text_value(data), scr_dyn_retain(options) };
  (void)call(member, items, 3);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
}

/* A heap flag string, the options object alive after the call: two owners
 * free the same value and ASan aborts. */
static void asan_flag_owner_case(const char *path) {
  write_text(path, "original");
  reset();
  static const ScriptStep steps[] = { { SCRIPT_STR, "a", 0 }, { SCRIPT_STR, "w", 0 } };
  ScrDyn *options = object_with_script_getter("flag", steps, 2);
  asan_sync_call(path, "+more", options, "writeFileSync");
  ScrDyn *again = scr_fs_option_get(options, "flag"); /* the object still owns it */
  scr_dyn_release(again);
  scr_dyn_release(options);
}

/* The flush read throws: the call returns before the open, and the cached
 * flag value must already be back. */
static void asan_flush_bail_case(const char *path) {
  write_text(path, "original");
  reset();
  static const ScriptStep steps[] = { { SCRIPT_THROW, "", 0 } };
  ScrDyn *options = object_with_script_getter("flush", steps, 1);
  asan_sync_call(path, "+more", options, "writeFileSync");
  scr_dyn_release(options);
}

/* An int32 path is a descriptor: the call never enters the open branch, so
 * the cached value has to be released on that path too. */
static void asan_descriptor_case(const char *path) {
  write_text(path, "original");
  reset();
  static const ScriptStep steps[] = { { SCRIPT_STR, "w", 0 } };
  ScrDyn *options = object_with_script_getter("flag", steps, 1);
  ScrDyn *fd = scr_dyn_new_num(1); /* stdout: the write is harmless */
  ScrDyn *items[3] = { fd, text_value(""), scr_dyn_retain(options) };
  (void)call("writeFileSync", items, 3);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(items[i]);
  scr_dyn_release(options);
}

/* An invalid flag fails the open validation: the return the reviewer named
 * must release the cached value before it leaves. */
static void asan_invalid_flag_case(const char *path) {
  write_text(path, "original");
  reset();
  static const ScriptStep steps[] = { { SCRIPT_STR, "nope", 0 } };
  ScrDyn *options = object_with_script_getter("flag", steps, 1);
  asan_sync_call(path, "+more", options, "writeFileSync");
  scr_dyn_release(options);
}
#endif

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: %s <dir>\n", argv[0]);
    return 2;
  }
#ifdef SCR_ASAN_CASES
  {
    char asan_dir[4096];
    snprintf(asan_dir, sizeof asan_dir, "%s", argv[1]);
    char asan_path[4096];
    snprintf(asan_path, sizeof asan_path, "%s/asan-write.txt", asan_dir);
    asan_flag_owner_case(asan_path);
    asan_flush_bail_case(asan_path);
    asan_descriptor_case(asan_path);
    asan_invalid_flag_case(asan_path);
  }
#endif
  char file[4096];
  char flag_file[4096];
  char stream_file[4096];
  char hex_dir[4096];
  char hex_file[4096];
  char codec_dir[4096];
  char codec_file[4096];
  snprintf(file, sizeof file, "%s/abort.txt", argv[1]);
  snprintf(flag_file, sizeof flag_file, "%s/flag.txt", argv[1]);
  snprintf(stream_file, sizeof stream_file, "%s/stream.txt", argv[1]);
  snprintf(hex_dir, sizeof hex_dir, "%s/readdir-hex", argv[1]);
  mkdir(hex_dir, 0777);
  snprintf(hex_file, sizeof hex_file, "%s/A", hex_dir);
  write_text(hex_file, "");

  /* A file whose name is one non-ASCII character: decoding its raw bytes as
   * hex reports "c3a9", while UTF-8 reports the character itself. */
  snprintf(codec_dir, sizeof codec_dir, "%s/readdir-codec", argv[1]);
  mkdir(codec_dir, 0777);
  snprintf(codec_file, sizeof codec_file, "%s/\xc3\xa9", codec_dir);
  write_text(codec_file, "");

  /* A Buffer payload reads the encoding only in getOptions (two reads) and
   * writes its own bytes. */
  write_case(file, "writeFile", buffer_value(REPLACEMENT), 2, 2, "callback", 1, "written");
  /* A string payload reads it a third time for Buffer.from; that read throws
   * synchronously and the file keeps its bytes. */
  write_case(file, "writeFile", path_value(REPLACEMENT), 2, 3, "threw", 0, "kept");
  /* A getter that throws on the first read throws at the call. */
  write_case(file, "writeFile", path_value(REPLACEMENT), 0, 1, "threw", 0, "kept");
  /* A truthy non-string third read is not an error for Buffer.from: it
   * falls back to UTF-8 and the string is written. */
  write_third_number_case(file);
  /* appendFile copies the enumerable members before writeFile runs, so a
   * Buffer payload reaches a third read there and throws synchronously. */
  write_case(file, "appendFile", buffer_value(REPLACEMENT), 2, 3, "threw", 0, "kept");
  write_case(file, "appendFile", path_value(REPLACEMENT), 2, 3, "threw", 0, "kept");
  /* The copied encoding is validated by writeFile's own getOptions even when
   * the payload is a byte view: a changed third read that answers "bogus"
   * fails synchronously before the open. */
  append_changed_encoding_case(file);
  append_second_buffer_case(file);
  flag_case(flag_file);
  write_fd_flag_throw_case(flag_file);
  write_fd_flag_value_case(flag_file);
  append_copy_case(file);
  /* A wider sliced view writes the raw bytes it covers. */
  wide_view_case(file);
  sync_write_case(file);
  sync_bytes_case(file);
  stream_case(stream_file);

  rm_case(file);
  rm_recursive_case(file);
  rm_force_case(file);
  rm_order_case(file);
  rm_string_options_case(file);

  readdir_case(argv[1], "withFileTypes", "latin1", "option getter threw");
  readdir_case(argv[1], "recursive", "latin1", "option getter threw");
  readdir_case(argv[1], "withFileTypes", "bogus", INVALID_BOGUS);
  readdir_two_read_case(argv[1]);
  readdir_third_read_case(hex_dir);
  readdir_third_throw_case(hex_dir);
  readdir_stateful_codec_case(codec_dir);

  if (failures != 0) {
    fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  printf("fs option getter abort checks passed\n");
  return 0;
}
