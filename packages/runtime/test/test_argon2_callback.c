/* The crypto.argon2 callback gate (scr_argon2.c), built by
 * argon2-callback.test.ts with -DSCR_ARGON2_TEST_HOOKS so the unit counts
 * every entry into the derivation. The test asserts that a callback which is
 * not a function is refused before the hash runs, that Node's algorithm and
 * parameter checks still win over that callback error, that the parameters
 * object is read in Node's order (the four numeric members, then message and
 * nonce, then the optional byte inputs), and pins the exact Node v24.23.0
 * code and message of each failure. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern long scr_argon2_derive_hook;

static long total = 0, failed = 0;

/* The deferred crypto queue lives in the async units; every call this test
 * makes is refused first, so reaching it would mean the derivation ran and
 * the callback was scheduled. */
void scr_crypto_defer_bytes(ScrBytes *value, ScrError *error, ScrClosure *cb,
                            void (*settle)(ScrClosure *, ScrError *, ScrBytes *)) {
  (void)value;
  (void)error;
  (void)cb;
  (void)settle;
  fprintf(stderr, "FAIL: a refused call queued a derivation for the callback\n");
  abort();
}

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrDyn *str(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *buffer(size_t len, unsigned char fill) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  b->is_buffer = true;
  memset(b->data, fill, len);
  ScrDyn *d = scr_dyn_new_buffer(b);
  scr_bytes_release(b);
  return d;
}

/* One parameters object: "password" message, a 16-byte nonce, parallelism 1,
 * tagLength 32, and the memory and passes under test. The members' setters
 * take the reference they are handed. */
static ScrDyn *parameters(unsigned memory, double passes) {
  ScrDyn *p = scr_dyn_new_obj();
  scr_dyn_obj_set(p, "message", 7, str("password"));
  scr_dyn_obj_set(p, "nonce", 5, buffer(16, 1));
  scr_dyn_obj_set(p, "parallelism", 11, scr_dyn_new_num(1));
  scr_dyn_obj_set(p, "tagLength", 9, scr_dyn_new_num(32));
  scr_dyn_obj_set(p, "memory", 6, scr_dyn_new_num((double)memory));
  scr_dyn_obj_set(p, "passes", 6, scr_dyn_new_num(passes));
  return p;
}

/* The pending exception's "Name: message" and its code, cleared. */
static bool take_error(const char *want, const char *want_code) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrError *error = caught->payload;
  ScrStr *name = scr_error_default_name(error);
  char text[256];
  snprintf(text, sizeof text, "%.*s: %.*s", (int)name->len, name->data, (int)error->message->len,
           error->message->data);
  scr_str_release(name);
  bool ok = strcmp(text, want) == 0;
  if (!ok) fprintf(stderr, "  got \"%s\" want \"%s\"\n", text, want);
  char code[64] = "(none)";
  if (error->code) snprintf(code, sizeof code, "%.*s", (int)error->code->len, error->code->data);
  if (strcmp(code, want_code) != 0) {
    fprintf(stderr, "  got code %s want %s\n", code, want_code);
    ok = false;
  }
  scr_caught_release(caught);
  return ok;
}

static ScrDyn *call_args(ScrDyn *algorithm, ScrDyn *params, ScrDyn *callback) {
  ScrDyn *args = scr_dyn_new_arr();
  scr_dyn_arr_push(args, scr_dyn_retain(algorithm));
  scr_dyn_arr_push(args, scr_dyn_retain(params));
  if (callback) scr_dyn_arr_push(args, scr_dyn_retain(callback));
  return args;
}

/* The sync entry hashes the same parameters, so it proves the hook counts a
 * derivation, and its Buffer comes back intact. */
static void sync_derives(void) {
  ScrDyn *algorithm = str("argon2id"), *params = parameters(64, 1);
  ScrDyn *args = call_args(algorithm, params, NULL);
  long before = scr_argon2_derive_hook;
  ScrDyn *out = scr_crypto_argon2_sync(args);
  check(out != NULL && !scr_exc_pending(), "argon2Sync of valid parameters succeeds");
  check(scr_argon2_derive_hook == before + 1, "the sync entry reaches the derivation once");
  if (out) {
    check(out->kind == SCR_DYN_BYTES && scr_bytes_byte_len(out->v.bytes) == 32,
          "argon2Sync returns the 32-byte tag");
    scr_dyn_release(out);
  }
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
}

/* A non-function callback is refused after the argument checks and before the
 * derivation: the hook must stay where it was. The parameters are the
 * cheapest valid ones (one pass, the minimum memory), so a regression that
 * hashes first fails on the hook without a long derivation. */
static void callback_refused_before_hashing(void) {
  ScrDyn *algorithm = str("argon2id"), *params = parameters(8, 1);
  ScrDyn *callback = scr_dyn_new_num(5);
  ScrDyn *args = call_args(algorithm, params, callback);
  long before = scr_argon2_derive_hook;
  ScrDyn *out = scr_crypto_argon2_cb(args);
  check(out == NULL, "a non-function callback returns no value");
  check(scr_argon2_derive_hook == before,
        "a non-function callback is refused before the derivation");
  check(take_error(
            "TypeError: The \"callback\" argument must be of type function. Received type number (5)",
            "ERR_INVALID_ARG_TYPE"),
        "the callback error is Node's ERR_INVALID_ARG_TYPE");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  scr_dyn_release(callback);
}

/* Node validates the algorithm and the parameters before the callback, so a
 * bad parameter still reports its own error with a non-function callback. */
static void parameters_win_over_callback(void) {
  ScrDyn *algorithm = str("argon2id"), *params = parameters(4, 1);
  ScrDyn *callback = scr_dyn_new_num(5);
  ScrDyn *args = call_args(algorithm, params, callback);
  long before = scr_argon2_derive_hook;
  ScrDyn *out = scr_crypto_argon2_cb(args);
  check(out == NULL, "a bad parameter returns no value");
  check(scr_argon2_derive_hook == before, "a bad parameter never reaches the derivation");
  check(take_error("RangeError: The value of \"parameters.memory\" is out of range. It must be >= 8 "
                   "&& <= 4294967295. Received 4",
                   "ERR_OUT_OF_RANGE"),
        "the parameter error is Node's ERR_OUT_OF_RANGE");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  scr_dyn_release(callback);
}

/* The algorithm check comes first of all. */
static void algorithm_wins_over_callback(void) {
  ScrDyn *algorithm = str("argon3"), *params = parameters(1024, 1);
  ScrDyn *callback = scr_dyn_new_num(5);
  ScrDyn *args = call_args(algorithm, params, callback);
  long before = scr_argon2_derive_hook;
  ScrDyn *out = scr_crypto_argon2_cb(args);
  check(out == NULL, "a bad algorithm returns no value");
  check(scr_argon2_derive_hook == before, "a bad algorithm never reaches the derivation");
  check(take_error("TypeError: The argument 'algorithm' must be one of: 'argon2d', 'argon2i', "
                   "'argon2id'. Received 'argon3'",
                   "ERR_INVALID_ARG_VALUE"),
        "the algorithm error is Node's ERR_INVALID_ARG_VALUE");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  scr_dyn_release(callback);
}

/* ── Node's read and validation order ──────────────────────────────── */

/* The order Node reads the parameters object: the four numeric members,
 * then message and nonce, then the two optional byte inputs. */
static const char *const order_names[] = {
    "parallelism", "tagLength", "memory", "passes", "message", "nonce", "secret", "associatedData",
};
#define ORDER_COUNT (sizeof order_names / sizeof order_names[0])
static ScrDyn *order_values[ORDER_COUNT];
static char read_log[160];

/* An own accessor that appends its member name to read_log and answers the
 * value the current case installed for it. */
static ScrDyn *order_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrDyn *index = scr_box_get_ref(closure->caps[0]);
  int i = (int)index->v.num;
  scr_dyn_release(index);
  strcat(read_log, order_names[i]);
  strcat(read_log, ",");
  return scr_dyn_retain(order_values[i]);
}

static ScrDyn *make_order_getter(size_t i) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(closure->caps[0], scr_dyn_new_num((double)i));
  return scr_dyn_new_func(closure, order_getter, 0, "", order_names[i]);
}

static void add_order_getter(ScrDyn *object, size_t i) {
  scr_dyn_obj_set_accessor(object, order_names[i], strlen(order_names[i]), make_order_getter(i),
                           NULL);
}

static ScrDyn *ordered_parameters(void) {
  ScrDyn *p = scr_dyn_new_obj();
  for (size_t i = 0; i < ORDER_COUNT; i++) add_order_getter(p, i);
  return p;
}

static void install_order_values(void) {
  order_values[0] = scr_dyn_new_num(1);
  order_values[1] = scr_dyn_new_num(16);
  order_values[2] = scr_dyn_new_num(64);
  order_values[3] = scr_dyn_new_num(1);
  order_values[4] = str("password");
  order_values[5] = buffer(16, 1);
  order_values[6] = scr_dyn_undefined();
  order_values[7] = scr_dyn_undefined();
}

static void release_order_values(void) {
  for (size_t i = 0; i < ORDER_COUNT; i++) scr_dyn_release(order_values[i]);
}

/* A getter that throws its own error, as a program's `get parallelism() {
 * throw new Error("boom"); }` does. */
static ScrDyn *boom_parallelism(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  static const char message[] = "boom-par";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *boom_passes(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  static const char message[] = "boom-passes";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static void set_throwing_getter(ScrDyn *object, const char *key, ScrDynThunk thunk) {
  ScrDyn *getter =
      scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "", "throwing getter");
  scr_dyn_obj_set_accessor(object, key, strlen(key), getter, NULL);
}

/* The sync entry reads the four numeric members before and apart from
 * message and nonce, then the two optional byte inputs. */
static void sync_reads_numerics_first(void) {
  install_order_values();
  read_log[0] = '\0';
  ScrDyn *algorithm = str("argon2id"), *params = ordered_parameters();
  ScrDyn *args = call_args(algorithm, params, NULL);
  ScrDyn *out = scr_crypto_argon2_sync(args);
  check(out != NULL && !scr_exc_pending(), "argon2Sync accepts accessor parameters");
  check(strcmp(read_log,
               "parallelism,tagLength,memory,passes,message,nonce,secret,associatedData,") == 0,
        "argon2Sync reads the four numbers before message and nonce");
  if (out) scr_dyn_release(out);
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  release_order_values();
}

/* The callback entry validates the same parameters first, before the
 * callback: a valid getter order still reaches the callback check. */
static void callback_reads_numerics_first(void) {
  install_order_values();
  read_log[0] = '\0';
  ScrDyn *algorithm = str("argon2id"), *params = ordered_parameters();
  ScrDyn *args = call_args(algorithm, params, scr_dyn_new_num(5));
  ScrDyn *out = scr_crypto_argon2_cb(args);
  check(out == NULL, "a non-function callback returns no value");
  check(strcmp(read_log,
               "parallelism,tagLength,memory,passes,message,nonce,secret,associatedData,") == 0,
        "crypto.argon2 reads the four numbers before message and nonce");
  check(take_error(
            "TypeError: The \"callback\" argument must be of type function. Received type number (5)",
            "ERR_INVALID_ARG_TYPE"),
        "the callback error still follows the parameter reads");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  release_order_values();
}

/* A throwing numeric getter reports before the missing message is checked. */
static void throwing_parallelism_wins_over_missing_message(void) {
  ScrDyn *algorithm = str("argon2id"), *params = scr_dyn_new_obj();
  set_throwing_getter(params, "parallelism", boom_parallelism);
  ScrDyn *args = call_args(algorithm, params, NULL);
  ScrDyn *out = scr_crypto_argon2_sync(args);
  check(out == NULL, "a throwing getter returns no value");
  check(take_error("Error: boom-par", "(none)"),
        "a throwing parallelism getter keeps its own error");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
}

/* The fourth numeric member throws before the message read too. */
static void throwing_passes_wins_over_missing_message(void) {
  install_order_values();
  ScrDyn *algorithm = str("argon2id"), *params = scr_dyn_new_obj();
  add_order_getter(params, 0);
  add_order_getter(params, 1);
  add_order_getter(params, 2);
  set_throwing_getter(params, "passes", boom_passes);
  ScrDyn *args = call_args(algorithm, params, NULL);
  ScrDyn *out = scr_crypto_argon2_sync(args);
  check(out == NULL, "a throwing passes getter returns no value");
  check(take_error("Error: boom-passes", "(none)"),
        "a throwing passes getter keeps its own error");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
  release_order_values();
}

/* The message check wins over the numeric checks that follow it. */
static void message_wins_over_invalid_parallelism(void) {
  ScrDyn *algorithm = str("argon2id"), *params = scr_dyn_new_obj();
  scr_dyn_obj_set(params, "message", 7, scr_dyn_new_num(123));
  scr_dyn_obj_set(params, "nonce", 5, buffer(16, 1));
  scr_dyn_obj_set(params, "parallelism", 11, scr_dyn_new_num(0));
  scr_dyn_obj_set(params, "tagLength", 9, scr_dyn_new_num(16));
  scr_dyn_obj_set(params, "memory", 6, scr_dyn_new_num(64));
  scr_dyn_obj_set(params, "passes", 6, scr_dyn_new_num(1));
  ScrDyn *args = call_args(algorithm, params, NULL);
  ScrDyn *out = scr_crypto_argon2_sync(args);
  check(out == NULL, "an invalid message returns no value");
  check(take_error("TypeError: The \"parameters.message\" property must be of type string or an "
                   "instance of ArrayBuffer, Buffer, TypedArray, or DataView. Received type number "
                   "(123)",
                   "ERR_INVALID_ARG_TYPE"),
        "the message type check precedes the numeric range checks");
  scr_dyn_release(args);
  scr_dyn_release(algorithm);
  scr_dyn_release(params);
}

int main(void) {
  scr_init();
  sync_derives();
  callback_refused_before_hashing();
  parameters_win_over_callback();
  algorithm_wins_over_callback();
  sync_reads_numerics_first();
  callback_reads_numerics_first();
  throwing_parallelism_wins_over_missing_message();
  throwing_passes_wins_over_missing_message();
  message_wins_over_invalid_parallelism();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
