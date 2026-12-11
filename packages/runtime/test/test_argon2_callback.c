/* The crypto.argon2 callback gate (scr_argon2.c), built by
 * argon2-callback.test.ts with -DSCR_ARGON2_TEST_HOOKS so the unit counts
 * every entry into the derivation. The test asserts that a callback which is
 * not a function is refused before the hash runs, that Node's algorithm and
 * parameter checks still win over that callback error, and pins the exact
 * Node v24.23.0 code and message of each failure. */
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

int main(void) {
  scr_init();
  sync_derives();
  callback_refused_before_hashing();
  parameters_win_over_callback();
  algorithm_wins_over_callback();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
