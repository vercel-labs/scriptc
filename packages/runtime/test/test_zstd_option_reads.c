/* zstd's option ladder reads `params`, `dictionary`, `pledgedSrcSize` and
 * `rejectGarbageAfterEnd` like any other JavaScript object: a getter runs
 * with the option object as receiver, a member inherited from the prototype
 * answers, a Proxy's get trap answers, and Object.keys of `opts.params`
 * visits only its enumerable keys. Every failure below prints Node's code
 * and message for the one-shot call.
 *
 * lib/zlib.js Zstd() reads `opts?.params` once for its truthiness check and
 * once as Object.keys' argument, so a throwing getter on `params` propagates
 * from the first read, and `opts.params` is read again for each key's value.
 * It also reads options in a fixed order: `pledgedSrcSize`, then
 * `rejectGarbageAfterEnd` while `handle.init`'s arguments are evaluated, and
 * only then does the binding validate the pledge; the dictionary's bytes are
 * read last, so a getter that mutates the buffer is observed.
 * The fixture runs the whole one-shot path (mode 10, ZSTD_COMPRESS) so a
 * read that the old own-property-only path skipped shows up as a divergence.
 */
#include "scr_runtime.h"
#include "scr_dyn_proxy_ops.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;

/* One line per case: what the case observed. */
static void check(const char *label, const char *detail, int ok) {
  if (!ok) failures++;
  printf("%s %s %s\n", label, ok ? "ok" : "FAILED", detail);
}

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

/* ── running one one-shot compression ──────────────────────────────── */

typedef struct {
  bool produced;
  char code[48];
  char message[192];
} Outcome;

/* Reads an own string member of `error` into `out`. */
static void read_member(const ScrDyn *error, const char *key, char *out, size_t size) {
  ScrDyn *value = scr_dyn_obj_read(error, key, strlen(key));
  if (value != NULL && value->kind == SCR_DYN_STR && value->v.str->len < size) {
    memcpy(out, value->v.str->data, value->v.str->len);
    out[value->v.str->len] = 0;
  }
  scr_dyn_release(value);
}

/* Compresses `data` with `opts` and records a produced buffer, or the
 * pending exception's code and message. Borrows both. */
static void compress(ScrDyn *data, ScrDyn *opts, Outcome *out) {
  memset(out, 0, sizeof *out);
  ScrBytes *result = scr_zlib_sync_opts_dyn(10.0, data, opts);
  if (result != NULL) {
    out->produced = true;
    scr_bytes_release(result);
    return;
  }
  if (!scr_exc_pending()) {
    snprintf(out->code, sizeof out->code, "no-exception");
    return;
  }
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  if (error != NULL) {
    read_member(error, "code", out->code, sizeof out->code);
    read_member(error, "message", out->message, sizeof out->message);
    scr_dyn_release(error);
  }
  scr_caught_release(caught);
}

/* ── the option getters ─────────────────────────────────────────────── */

static ScrDyn *params_throw(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  static const char message[] = "boom-params";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *dictionary_throw(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  static const char message[] = "boom-dictionary";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* ── the proxy's get trap ───────────────────────────────────────────── */

static int params_reads;

/* Reflect.get(target, key, receiver) for the string keys Node passes; it
 * records every `params` read the ladder performs. */
static ScrDyn *proxy_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  if (argc < 2 || args[1]->kind != SCR_DYN_STR) return scr_dyn_retain(scr_dyn_undefined());
  ScrStr *key = args[1]->v.str;
  if (key->len == 6 && memcmp(key->data, "params", 6) == 0) params_reads++;
  return scr_dyn_obj_read(args[0], key->data, key->len);
}

/* ── cases ─────────────────────────────────────────────────────────── */

/* An inherited pledgedSrcSize is read: 5 does not match the 2 input bytes,
 * and the engine reports the source-size error. */
static void inherited_pledged_case(ScrDyn *data) {
  ScrDyn *proto = scr_dyn_new_obj();
  scr_dyn_obj_set(proto, "pledgedSrcSize", 14, scr_dyn_new_num(5));
  ScrDyn *bag = scr_dyn_new_obj();
  ScrDyn *set = scr_dyn_set_prototype(bag, proto);
  scr_dyn_release(set);
  scr_dyn_release(proto);
  Outcome out;
  compress(data, bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d code=%s message=%s", out.produced,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("inherited-pledged", detail,
        !out.produced && strcmp(out.code, "ZSTD_error_srcSize_wrong") == 0 &&
            strcmp(out.message, "Src size is incorrect") == 0);
  scr_dyn_release(bag);
}

/* A throwing getter on params runs and its exception reaches the caller. */
static void params_getter_case(ScrDyn *data) {
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(bag, "params", 6, function_value(params_throw, "params"), NULL);
  Outcome out;
  compress(data, bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d code=%s message=%s", out.produced,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("params-getter", detail, !out.produced && strcmp(out.message, "boom-params") == 0);
  scr_dyn_release(bag);
}

/* A throwing getter on dictionary runs and its exception reaches the caller. */
static void dictionary_getter_case(ScrDyn *data) {
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(bag, "dictionary", 10, function_value(dictionary_throw, "dictionary"),
                           NULL);
  Outcome out;
  compress(data, bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d code=%s message=%s", out.produced,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("dictionary-getter", detail, !out.produced && strcmp(out.message, "boom-dictionary") == 0);
  scr_dyn_release(bag);
}

/* ── the pledge and reject reads ────────────────────────────────────── */

static int reject_reads;

static ScrDyn *reject_counting_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  reject_reads++;
  return scr_dyn_new_bool(false);
}

/* Node reads rejectGarbageAfterEnd while evaluating handle.init's arguments,
 * after pledgedSrcSize but before the binding validates it: the getter runs
 * even though the pledge is not a number. */
static void pledge_before_reject_case(ScrDyn *data) {
  reject_reads = 0;
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set(bag, "pledgedSrcSize", 14, text_value("hello"));
  scr_dyn_obj_set_accessor(bag, "rejectGarbageAfterEnd", 21,
                           function_value(reject_counting_get, "get rejectGarbageAfterEnd"), NULL);
  Outcome out;
  compress(data, bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "reads=%d produced=%d code=%s message=%s", reject_reads,
           out.produced, out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("pledge-before-reject", detail,
        reject_reads == 1 && !out.produced && strcmp(out.code, "ERR_INVALID_ARG_TYPE") == 0 &&
            strcmp(out.message, "pledgedSrcSize must be a number") == 0);
  scr_dyn_release(bag);
}

/* The dictionary the getters below mutate, and the frames those mutations
 * must produce. */
static ScrBytes *mutated_dictionary;

static void mutate_dictionary(void) {
  if (mutated_dictionary != NULL)
    memset(mutated_dictionary->data, 'A', mutated_dictionary->len);
}

static ScrDyn *pledged_mutating_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  mutate_dictionary();
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *reject_mutating_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  mutate_dictionary();
  return scr_dyn_new_bool(false);
}

/* The dictionary bytes are a live view until handle.init reads them last, so
 * a getter that mutates the buffer changes the dictionary the codec sees. */
static void dictionary_mutation_case(ScrDyn *input, bool via_reject) {
  static const char dict_text[] = "some data to compress with a dictionary";
  size_t const dict_len = sizeof dict_text - 1;
  ScrBytes *original_bytes = scr_bytes_from_data((const uint8_t *)dict_text, dict_len);
  ScrDyn *original = scr_dyn_new_bytes(original_bytes);
  scr_bytes_release(original_bytes);
  ScrDyn *original_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(original_bag, "dictionary", 10, original);
  ScrBytes *original_frame = scr_zlib_sync_opts_dyn(10.0, input, original_bag);
  scr_dyn_release(original_bag);

  uint8_t *mutated = malloc(dict_len);
  memset(mutated, 'A', dict_len);
  ScrBytes *mutated_bytes = scr_bytes_from_data(mutated, dict_len);
  free(mutated);
  ScrDyn *mutated_value = scr_dyn_new_bytes(mutated_bytes);
  scr_bytes_release(mutated_bytes);
  ScrDyn *mutated_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(mutated_bag, "dictionary", 10, mutated_value);
  ScrBytes *mutated_frame = scr_zlib_sync_opts_dyn(10.0, input, mutated_bag);
  scr_dyn_release(mutated_bag);

  ScrBytes *held = scr_bytes_from_data((const uint8_t *)dict_text, dict_len);
  ScrDyn *dictionary = scr_dyn_new_bytes(held);
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set(bag, "dictionary", 10, dictionary);
  if (via_reject)
    scr_dyn_obj_set_accessor(bag, "rejectGarbageAfterEnd", 21,
                             function_value(reject_mutating_get, "get rejectGarbageAfterEnd"), NULL);
  else
    scr_dyn_obj_set_accessor(bag, "pledgedSrcSize", 14,
                             function_value(pledged_mutating_get, "get pledgedSrcSize"), NULL);
  mutated_dictionary = held;
  ScrBytes *observed = scr_zlib_sync_opts_dyn(10.0, input, bag);
  mutated_dictionary = NULL;
  scr_dyn_release(bag);

  bool changed = original_frame != NULL && mutated_frame != NULL &&
                 !(original_frame->len == mutated_frame->len &&
                   memcmp(original_frame->data, mutated_frame->data, original_frame->len) == 0);
  bool matched = observed != NULL && mutated_frame != NULL && observed->len == mutated_frame->len &&
                 memcmp(observed->data, mutated_frame->data, observed->len) == 0;
  char detail[256];
  snprintf(detail, sizeof detail, "original=%zu mutated=%zu observed=%zu changed=%d matched=%d",
           original_frame ? original_frame->len : 0, mutated_frame ? mutated_frame->len : 0,
           observed ? observed->len : 0, changed, matched);
  check(via_reject ? "dictionary-mutation-reject" : "dictionary-mutation-pledged", detail,
        changed && matched);
  scr_bytes_release(observed);
  scr_bytes_release(mutated_frame);
  scr_bytes_release(original_frame);
  scr_bytes_release(held);
}

/* A Proxy options object answers every read through its get trap, including
 * the `params` reads the ladder performs, and the compression succeeds. */
static void proxy_case(ScrDyn *data) {
  params_reads = 0;
  ScrDyn *params = scr_dyn_new_obj();
  scr_dyn_obj_set(params, "100", 3, scr_dyn_new_num(1));
  ScrDyn *target = scr_dyn_new_obj();
  scr_dyn_obj_set(target, "params", 6, params);
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "get", 3, function_value(proxy_get, "get"));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  Outcome out;
  compress(data, proxy, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d params-read=%d", out.produced, params_reads);
  /* The truthiness check, the Object.keys argument and the per-key value:
   * each is a separate read of opts.params through the trap. */
  check("proxy", detail, out.produced && params_reads >= 3);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
}

/* The trap's params answer drives the parameter checks: an invalid key the
 * proxy returns is reported, so the reads reached the target's value. */
static void proxy_invalid_param_case(ScrDyn *data) {
  params_reads = 0;
  ScrDyn *params = scr_dyn_new_obj();
  scr_dyn_obj_set(params, "99999", 5, scr_dyn_new_num(1));
  ScrDyn *target = scr_dyn_new_obj();
  scr_dyn_obj_set(target, "params", 6, params);
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "get", 3, function_value(proxy_get, "get"));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  Outcome out;
  compress(data, proxy, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d code=%s message=%s", out.produced,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("proxy-invalid-param", detail,
        !out.produced && strcmp(out.code, "ERR_ZSTD_INVALID_PARAM") == 0 &&
            strcmp(out.message, "99999 is not a valid zstd parameter") == 0);
  scr_dyn_release(proxy);
  scr_dyn_release(handler);
  scr_dyn_release(target);
}

/* A non-enumerable key on options.params is not in Object.keys, so it is
 * not a parameter and does not reach the invalid-parameter check. */
static void non_enumerable_param_case(ScrDyn *data) {
  ScrDyn *params = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  ScrDyn *key = text_value("notAParam");
  ScrDyn *defined = scr_dyn_define_property(params, key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set(bag, "params", 6, params);
  Outcome out;
  compress(data, bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "produced=%d code=%s", out.produced,
           out.code[0] ? out.code : "-");
  check("non-enumerable-param", detail, out.produced);
  scr_dyn_release(bag);
}

int main(void) {
  scr_dyn_proxy_install();
  scr_zstd_install();
  ScrDyn *data = text_value("hi");
  inherited_pledged_case(data);
  params_getter_case(data);
  dictionary_getter_case(data);
  pledge_before_reject_case(data);
  proxy_case(data);
  proxy_invalid_param_case(data);
  non_enumerable_param_case(data);
  scr_dyn_release(data);
  ScrDyn *repeated = text_value(
      "some data to compress with a dictionary, repeated: some data to compress with a dictionary");
  dictionary_mutation_case(repeated, false);
  dictionary_mutation_case(repeated, true);
  scr_dyn_release(repeated);
  if (failures != 0) {
    printf("%d case(s) failed\n", failures);
    return 1;
  }
  printf("zstd option read checks passed\n");
  return 0;
}
