/* The Utf8Stream constructor's numeric options are validated the way Node's
 * validateUint32 validates them, not cast: minLength, maxLength and
 * periodicFlush accept only a uint32, a falsy answer takes the default 0, and
 * a non-number is ERR_INVALID_ARG_TYPE with the property wording.
 *
 * A negative, fractional, NaN or infinite answer used to be cast straight to
 * size_t with no error at all: -1 became SIZE_MAX, the high-water mark (#hwm)
 * with it, and the cast itself was undefined behavior under
 * float-cast-overflow.
 *
 * Node derives #hwm as Math.max(minLength || 0, 16387) and validates it before
 * minLength itself, so a minLength above uint32's range is reported under
 * options.hwm. Math.max converts its arguments with ToNumber, so a truthy
 * non-number that does not convert to a number makes #hwm NaN and is also
 * reported under options.hwm, ahead of minLength's own property type check.
 *
 * Each case builds { dest: "/dev/null", sync: true, <member>: <value> } and
 * reports what the constructor did: the thrown error's name, code and message,
 * or the member the constructed stream kept. A mixed case adds a throwing
 * `mode` getter: Node destructures every member before it validates one, so
 * that error wins over an invalid number and the getter runs once. A further
 * case puts accessors on the members Node destructures but this constructor
 * does not apply (maxWrite, retryEAGAIN, maxWriteRetries, fs): they run once,
 * in Node's order, before minLength is coerced, so a minLength object's
 * valueOf never runs. The fs answer is also type-checked as an object
 * before that coercion, so a null, array or string fs throws first. Every
 * expected line is what Node v24.24.0 answers for the same options. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static int failures;

static ScrDyn *number(double value) { return scr_dyn_new_num(value); }

static ScrDyn *text(const char *value) {
  ScrStr *s = scr_str_new(value, strlen(value));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* One string member of the thrown error, or "-". */
static void member_text(const ScrDyn *error, const char *key, char *out, size_t cap) {
  snprintf(out, cap, "-");
  if (error == NULL) return;
  ScrDyn *v = scr_dyn_obj_read(error, key, strlen(key));
  if (v != NULL && v->kind == SCR_DYN_STR && v->v.str->len < cap) {
    memcpy(out, v->v.str->data, v->v.str->len);
    out[v->v.str->len] = 0;
  }
  scr_dyn_release(v);
}

/* The case's value as the line's label. */
static void label(const ScrDyn *v, char *out, size_t cap) {
  if (v->kind == SCR_DYN_NUM) {
    if (isnan(v->v.num)) {
      snprintf(out, cap, "NaN");
    } else if (isinf(v->v.num)) {
      snprintf(out, cap, "%sInfinity", v->v.num < 0 ? "-" : "");
    } else {
      snprintf(out, cap, "%.17g", v->v.num);
    }
  } else if (v->kind == SCR_DYN_STR) {
    snprintf(out, cap, "\"%.*s\"", (int)v->v.str->len, v->v.str->data);
  } else if (v->kind == SCR_DYN_NULL) {
    snprintf(out, cap, "null");
  } else if (v->kind == SCR_DYN_BOOL) {
    snprintf(out, cap, v->v.b ? "true" : "false");
  } else {
    snprintf(out, cap, "?");
  }
}

/* The error class Node's throwers use: a range error is a RangeError, the
 * property type check is a TypeError, and a getter's own error keeps its
 * class. The fixture compares the class as well as the code, so a wrong
 * runtime error class cannot pass. */
static const char *class_for_code(const char *code) {
  if (strcmp(code, "ERR_OUT_OF_RANGE") == 0) return "RangeError";
  if (strcmp(code, "ERR_INVALID_ARG_TYPE") == 0) return "TypeError";
  return "Error";
}

/* want_delivery is "threw" (with the class, code and message the error must
 * carry) or "constructed" (with the value the member must answer). */
static void run_case(const char *name, ScrDyn *value, const char *want_delivery, const char *want_code,
                     const char *want_message, double want_value) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "dest", 4, text("/dev/null"));
  scr_dyn_obj_set(options, "sync", 4, scr_dyn_new_bool(true));
  scr_dyn_obj_set(options, name, strlen(name), scr_dyn_retain(value));
  ScrDyn *stream = scr_fs_utf8_stream_new(options);
  char delivery[16] = "no-error", error_name[24] = "-", code[40] = "-", message[192] = "-";
  double kept = NAN;
  if (stream == NULL) {
    if (scr_exc_pending()) {
      ScrCaught *caught = scr_exc_take();
      ScrDyn *error = scr_caught_to_dyn(caught);
      snprintf(delivery, sizeof delivery, "threw");
      member_text(error, "name", error_name, sizeof error_name);
      member_text(error, "code", code, sizeof code);
      member_text(error, "message", message, sizeof message);
      scr_dyn_release(error);
      scr_caught_release(caught);
    }
  } else {
    snprintf(delivery, sizeof delivery, "constructed");
    ScrDyn *v = scr_dyn_obj_read(stream, name, strlen(name));
    if (v != NULL && v->kind == SCR_DYN_NUM) kept = v->v.num;
    scr_dyn_release(v);
    scr_dyn_release(stream);
  }
  bool threw = strcmp(want_delivery, "threw") == 0;
  bool ok = strcmp(delivery, want_delivery) == 0 &&
            (threw ? strcmp(error_name, class_for_code(want_code)) == 0 &&
                         strcmp(code, want_code) == 0 && strcmp(message, want_message) == 0
                   : kept == want_value);
  if (!ok) failures++;
  char shown[48];
  label(value, shown, sizeof shown);
  if (strcmp(delivery, "threw") == 0) {
    printf("%s=%s %s %s %s %s %s\n", name, shown, delivery, error_name, code, message,
           ok ? "ok" : "FAILED");
  } else {
    printf("%s=%s %s %s=%.17g %s\n", name, shown, delivery, name, kept, ok ? "ok" : "FAILED");
  }
  scr_dyn_release(options);
  scr_dyn_release(value);
}

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

/* options.mode's getter: it throws on its only call and counts the calls. */
static int mode_getter_calls;

static ScrDyn *throwing_mode(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  mode_getter_calls++;
  static const char message[] = "mode getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* { dest: "/dev/null", sync: true, <name>: <value>, get mode() { throw } }.
 * Node destructures every member before it validates one, so the getter's
 * error is the whole answer even though <value> is not a uint32, and the
 * getter runs once. */
static void run_getter_case(const char *name, ScrDyn *value) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "dest", 4, text("/dev/null"));
  scr_dyn_obj_set(options, "sync", 4, scr_dyn_new_bool(true));
  scr_dyn_obj_set(options, name, strlen(name), scr_dyn_retain(value));
  scr_dyn_obj_set_accessor(options, "mode", 4, function_value(throwing_mode, "mode"), NULL);
  mode_getter_calls = 0;
  ScrDyn *stream = scr_fs_utf8_stream_new(options);
  char delivery[16] = "no-error", error_name[24] = "-", code[40] = "-", message[192] = "-";
  if (stream == NULL) {
    if (scr_exc_pending()) {
      ScrCaught *caught = scr_exc_take();
      ScrDyn *error = scr_caught_to_dyn(caught);
      snprintf(delivery, sizeof delivery, "threw");
      member_text(error, "name", error_name, sizeof error_name);
      member_text(error, "code", code, sizeof code);
      member_text(error, "message", message, sizeof message);
      scr_dyn_release(error);
      scr_caught_release(caught);
    }
  } else {
    snprintf(delivery, sizeof delivery, "constructed");
    scr_dyn_release(stream);
  }
  bool ok = strcmp(delivery, "threw") == 0 && strcmp(error_name, "Error") == 0 &&
            strcmp(code, "-") == 0 && strcmp(message, "mode getter threw") == 0 &&
            mode_getter_calls == 1;
  if (!ok) failures++;
  char shown[48];
  label(value, shown, sizeof shown);
  printf("%s=%s+modeGetter %s %s %s %s calls=%d %s\n", name, shown, delivery, error_name, code,
         message, mode_getter_calls, ok ? "ok" : "FAILED");
  scr_dyn_release(options);
  scr_dyn_release(value);
}

/* Getters on the members Node destructures but this constructor does not
 * apply: maxWrite, retryEAGAIN, maxWriteRetries and fs. Node reads all of
 * them, in that order, before #hwm's Math.max coerces minLength, so their
 * getters run once and a minLength object's valueOf never does. */
static int fs_getter_calls;
static int value_of_calls;
static char read_order[8];
static size_t read_order_len;

static ScrDyn *record_read(char tag) {
  if (read_order_len + 1 < sizeof read_order) read_order[read_order_len++] = tag;
  read_order[read_order_len] = 0;
  return scr_dyn_undefined();
}

static ScrDyn *reading_max_write(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return record_read('W');
}

static ScrDyn *reading_retry_eagain(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return record_read('R');
}

static ScrDyn *reading_max_write_retries(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return record_read('T');
}

static ScrDyn *throwing_fs(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record_read('F');
  fs_getter_calls++;
  static const char message[] = "fs getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *counting_value_of(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  value_of_calls++;
  return scr_dyn_new_num(NAN);
}

/* { dest: "/dev/null", sync: true, minLength: { valueOf } , get maxWrite,
 * get retryEAGAIN, get maxWriteRetries, get fs }. Node destructures the four
 * skipped members before it coerces minLength, so the fs getter's error is the
 * whole answer: it ran once, the three getters before it ran in Node's order,
 * and minLength's valueOf never ran. */
static void run_skipped_option_case(void) {
  ScrDyn *min_length = scr_dyn_new_obj();
  scr_dyn_obj_set(min_length, "valueOf", 7, function_value(counting_value_of, "valueOf"));
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "dest", 4, text("/dev/null"));
  scr_dyn_obj_set(options, "sync", 4, scr_dyn_new_bool(true));
  scr_dyn_obj_set(options, "minLength", 9, min_length);
  scr_dyn_obj_set_accessor(options, "maxWrite", 8, function_value(reading_max_write, "maxWrite"),
                           NULL);
  scr_dyn_obj_set_accessor(options, "retryEAGAIN", 11,
                           function_value(reading_retry_eagain, "retryEAGAIN"), NULL);
  scr_dyn_obj_set_accessor(options, "maxWriteRetries", 15,
                           function_value(reading_max_write_retries, "maxWriteRetries"), NULL);
  scr_dyn_obj_set_accessor(options, "fs", 2, function_value(throwing_fs, "fs"), NULL);
  fs_getter_calls = 0;
  value_of_calls = 0;
  read_order_len = 0;
  read_order[0] = 0;
  ScrDyn *stream = scr_fs_utf8_stream_new(options);
  char delivery[16] = "no-error", error_name[24] = "-", code[40] = "-", message[192] = "-";
  if (stream == NULL) {
    if (scr_exc_pending()) {
      ScrCaught *caught = scr_exc_take();
      ScrDyn *error = scr_caught_to_dyn(caught);
      snprintf(delivery, sizeof delivery, "threw");
      member_text(error, "name", error_name, sizeof error_name);
      member_text(error, "code", code, sizeof code);
      member_text(error, "message", message, sizeof message);
      scr_dyn_release(error);
      scr_caught_release(caught);
    }
  } else {
    snprintf(delivery, sizeof delivery, "constructed");
    scr_dyn_release(stream);
  }
  bool ok = strcmp(delivery, "threw") == 0 && strcmp(error_name, "Error") == 0 &&
            strcmp(code, "-") == 0 && strcmp(message, "fs getter threw") == 0 &&
            fs_getter_calls == 1 && value_of_calls == 0 && strcmp(read_order, "WRTF") == 0;
  if (!ok) failures++;
  printf("skippedOptions+fsGetter %s %s %s %s fs=%d valueOf=%d order=%s %s\n", delivery,
         error_name, code, message, fs_getter_calls, value_of_calls,
         read_order_len ? read_order : "-", ok ? "ok" : "FAILED");
  scr_dyn_release(options);
}

/* { dest: "/dev/null", sync: true, fs: <value>, minLength: { valueOf } }.
 * Node validates options.fs as an object before #hwm's Math.max coerces
 * minLength, so a rejected fs is the whole answer and valueOf never runs; an
 * accepted fs lets the coercion run once and report the NaN #hwm. */
static void run_fs_case(const char *shown, ScrDyn *fs, const char *want_code,
                        const char *want_message, int want_value_of_calls) {
  ScrDyn *min_length = scr_dyn_new_obj();
  scr_dyn_obj_set(min_length, "valueOf", 7, function_value(counting_value_of, "valueOf"));
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "dest", 4, text("/dev/null"));
  scr_dyn_obj_set(options, "sync", 4, scr_dyn_new_bool(true));
  scr_dyn_obj_set(options, "fs", 2, fs);
  scr_dyn_obj_set(options, "minLength", 9, min_length);
  value_of_calls = 0;
  ScrDyn *stream = scr_fs_utf8_stream_new(options);
  char delivery[16] = "no-error", error_name[24] = "-", code[40] = "-", message[192] = "-";
  if (stream == NULL) {
    if (scr_exc_pending()) {
      ScrCaught *caught = scr_exc_take();
      ScrDyn *error = scr_caught_to_dyn(caught);
      snprintf(delivery, sizeof delivery, "threw");
      member_text(error, "name", error_name, sizeof error_name);
      member_text(error, "code", code, sizeof code);
      member_text(error, "message", message, sizeof message);
      scr_dyn_release(error);
      scr_caught_release(caught);
    }
  } else {
    snprintf(delivery, sizeof delivery, "constructed");
    scr_dyn_release(stream);
  }
  bool ok = strcmp(delivery, "threw") == 0 && strcmp(error_name, class_for_code(want_code)) == 0 &&
            strcmp(code, want_code) == 0 && strcmp(message, want_message) == 0 &&
            value_of_calls == want_value_of_calls;
  if (!ok) failures++;
  printf("fs=%s+minLengthValueOf %s %s %s %s valueOf=%d %s\n", shown, delivery, error_name, code,
         message, value_of_calls, ok ? "ok" : "FAILED");
  scr_dyn_release(options);
}

int main(void) {
  const char *integer = "ERR_OUT_OF_RANGE";

  run_case("minLength", number(-1.0), "threw", integer,
           "The value of \"options.minLength\" is out of range. It must be >= 0 && <= 4294967295. "
           "Received -1",
           0);
  run_case("minLength", number(1.5), "threw", integer,
           "The value of \"options.minLength\" is out of range. It must be an integer. Received 1.5",
           0);
  run_case("minLength", number(4294967296.0), "threw", integer,
           "The value of \"options.hwm\" is out of range. It must be >= 0 && <= 4294967295. Received "
           "4294967296",
           0);
  run_case("minLength", number(INFINITY), "threw", integer,
           "The value of \"options.hwm\" is out of range. It must be an integer. Received Infinity", 0);
  /* A falsy answer takes the default instead of reaching the cast. */
  run_case("minLength", number(NAN), "constructed", "", "", 0);
  run_case("minLength", scr_dyn_new_null(), "constructed", "", "", 0);
  run_case("minLength", number(16383.0), "constructed", "", "", 16383);
  /* A truthy non-number reaches Math.max, whose conversion of "abc" is NaN:
   * the derived #hwm is rejected before options.minLength's type check. "5"
   * converts to 16387, so that check is the one that answers. */
  run_case("minLength", text("abc"), "threw", integer,
           "The value of \"options.hwm\" is out of range. It must be an integer. Received NaN", 0);
  run_case("minLength", text("5"), "threw", "ERR_INVALID_ARG_TYPE",
           "The \"options.minLength\" property must be of type number. Received type string ('5')",
           0);

  run_case("maxLength", number(-1.0), "threw", integer,
           "The value of \"options.maxLength\" is out of range. It must be >= 0 && <= 4294967295. "
           "Received -1",
           0);
  run_case("maxLength", number(1.5), "threw", integer,
           "The value of \"options.maxLength\" is out of range. It must be an integer. Received 1.5",
           0);
  run_case("maxLength", number(4294967296.0), "threw", integer,
           "The value of \"options.maxLength\" is out of range. It must be >= 0 && <= 4294967295. "
           "Received 4294967296",
           0);
  run_case("maxLength", number(INFINITY), "threw", integer,
           "The value of \"options.maxLength\" is out of range. It must be an integer. Received "
           "Infinity",
           0);
  run_case("maxLength", text("abc"), "threw", "ERR_INVALID_ARG_TYPE",
           "The \"options.maxLength\" property must be of type number. Received type string ('abc')",
           0);
  run_case("maxLength", number(NAN), "constructed", "", "", 0);

  run_case("periodicFlush", number(-1.0), "threw", integer,
           "The value of \"options.periodicFlush\" is out of range. It must be >= 0 && <= "
           "4294967295. Received -1",
           0);
  run_case("periodicFlush", number(1.5), "threw", integer,
           "The value of \"options.periodicFlush\" is out of range. It must be an integer. Received "
           "1.5",
           0);
  run_case("periodicFlush", text("abc"), "threw", "ERR_INVALID_ARG_TYPE",
           "The \"options.periodicFlush\" property must be of type number. Received type string "
           "('abc')",
           0);
  run_case("periodicFlush", scr_dyn_new_bool(false), "constructed", "", "", 0);
  run_case("periodicFlush", number(NAN), "constructed", "", "", 0);

  /* A getter that throws later in destructuring order wins over an answer the
   * numeric option would reject, and it is read exactly once. */
  run_getter_case("minLength", number(1.5));
  run_getter_case("minLength", text("abc"));
  run_getter_case("maxLength", number(1.5));
  run_getter_case("periodicFlush", number(1.5));
  /* The members Node destructures but this constructor does not apply are
   * still read, in Node's order and before minLength is coerced. */
  run_skipped_option_case();
  /* options.fs is type-checked before minLength is coerced. */
  run_fs_case("null", scr_dyn_new_null(), "ERR_INVALID_ARG_TYPE",
              "The \"options.fs\" property must be of type object. Received null", 0);
  run_fs_case("[]", scr_dyn_new_arr(), "ERR_INVALID_ARG_TYPE",
              "The \"options.fs\" property must be of type object. Received an instance of Array",
              0);
  run_fs_case("\"x\"", text("x"), "ERR_INVALID_ARG_TYPE",
              "The \"options.fs\" property must be of type object. Received type string ('x')", 0);
  run_fs_case("{}", scr_dyn_new_obj(), "ERR_OUT_OF_RANGE",
              "The value of \"options.hwm\" is out of range. It must be an integer. Received NaN",
              1);

  printf("utf8 stream option bounds: %s\n", failures == 0 ? "ok" : "FAILED");
  return failures == 0 ? 0 : 1;
}
