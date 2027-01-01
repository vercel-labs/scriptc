/* tracing channels: traceCallback finds its callback with the index rules of
 * Array.prototype.at (ToIntegerOrInfinity first, then a negative index counts
 * from the end), and the "Received" tail of the ERR_INVALID_ARG_TYPE a bad
 * argument raises renders a bigint and a long string the way Node does,
 * including a bigint wider than its decimal detail, a string's embedded NUL,
 * and the half of an astral character a 25-unit cut selects. The build runs
 * with UBSan, so a position the lookup must not cast straight to size_t
 * (NaN, an out-of-range integer, an infinity) is a regression here.
 * Prints one line per check; the runner compares the output. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;
static size_t cb_index;
static const char *case_label;

static void check(bool ok, const char *what) {
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

static ScrDyn *fn_dyn(ScrDynThunk thunk, const char *name) {
  ScrClosure *clo = scr_closure_new((void *)thunk, 0);
  return scr_dyn_new_func(clo, thunk, 0, "", name);
}

/* traceCallback's `start` event: no work. One handler is enough to take the
 * runtime's wrapped-callback path. */
static ScrDyn *on_start(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_undefined();
}

/* The traced function: hand the slot the position selected (the wrapped
 * callback) the first rest argument, so the callback reports both halves of
 * the lookup. */
static ScrDyn *traced(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  ScrDyn *value = argc >= 2 ? args[0] : scr_dyn_new_num(1);
  ScrDyn *argv[2] = {NULL, value};
  ScrDyn *r = scr_dyn_call(args[cb_index], argv, 2, "traceCallback");
  if (argc < 2) scr_dyn_release(value);
  return r;
}

/* The original callback: print the case label and the result it was given. */
static ScrDyn *report_result(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  ScrDyn *value = argc >= 2 ? args[1] : NULL;
  printf("%s: %g\n", case_label, value != NULL ? value->v.num : -1);
  return scr_dyn_undefined();
}

/* The pending ERR_INVALID_ARG_TYPE as "name code message". */
static void report_throw(const char *what) {
  ScrExcCell *cell = scr_exc_current_cell();
  ScrError *e = cell->kind == SCR_EXC_OBJ ? (ScrError *)cell->payload : NULL;
  if (e == NULL || e->name == NULL || e->message == NULL) {
    printf("%s: not an Error\n", what);
    failures++;
    if (scr_exc_pending()) scr_exc_clear();
    return;
  }
  /* By length: a message keeps the bytes of the value it describes, and a
   * rejected string can carry an embedded NUL that %s would stop at. */
  printf("%s: %s %s ", what, e->name->data, e->code != NULL ? e->code->data : "(none)");
  fwrite(e->message->data, 1, e->message->len, stdout);
  fputc('\n', stdout);
  scr_exc_clear();
}

/* A message compared byte for byte: the 25-unit cut can keep one half of an
 * astral character, which canonical WTF-8 stores as a three-byte sequence
 * no character comparison would line up. */
static void check_message(const char *what, const char *expected, size_t expected_len) {
  ScrExcCell *cell = scr_exc_current_cell();
  ScrError *e = cell->kind == SCR_EXC_OBJ ? (ScrError *)cell->payload : NULL;
  bool ok = e != NULL && e->message != NULL && e->message->len == expected_len &&
            memcmp(e->message->data, expected, expected_len) == 0;
  if (!ok) printf("%s: expected %zu bytes\n", what, expected_len);
  check(ok, what);
  if (scr_exc_pending()) scr_exc_clear();
}

/* A typed `unknown[]` crosses the checked-dynamic boundary as a typed-ref
 * capsule of a dyn array: the capsule the runtime hands a compiled caller. */
static void *capsule_retain(void *p) { return scr_dyn_retain((ScrDyn *)p); }
static void capsule_release(void *p) { scr_dyn_release((ScrDyn *)p); }
static ScrDyn *capsule_materialize(void *p) { return scr_dyn_retain((ScrDyn *)p); }

/* What the wrapped call received: how many arguments, and the first one. */
static size_t call_argc;
static double call_first;
static ScrDyn *count_args(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  call_argc = argc;
  call_first = argc > 0 && args[0] != NULL && args[0]->kind == SCR_DYN_NUM ? args[0]->v.num : -1;
  return scr_dyn_undefined();
}

/* A string boxed with no extra reference held (scr_dyn_new_str retains). */
static ScrDyn *str_dyn(const char *data, size_t len) {
  ScrStr *s = scr_str_new(data, len);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* A dyn array of `items` (each entry's +1 is consumed). */
static ScrDyn *dyn_args(ScrDyn **items, size_t n) {
  ScrDyn *args = scr_dyn_new_arr();
  for (size_t i = 0; i < n; i++) scr_dyn_arr_push(args, items[i]);
  return args;
}

int main(void) {
  ScrDyn *name = str_dyn("corpus:tc-callback", 18);
  double h = scr_dc_tracing_channel(name);
  ScrDyn *handlers = scr_dyn_new_obj();
  scr_dyn_obj_set(handlers, "start", 5, fn_dyn(on_start, "start"));
  scr_dc_tc_subscribe(h, handlers);
  check(scr_dc_tc_has_subscribers(h), "subscribed");
  scr_dyn_release(handlers);
  scr_dyn_release(name);

  ScrDyn *fn = fn_dyn(traced, "traced");
  ScrDyn *cb = fn_dyn(report_result, "callback");

  /* NaN is ToIntegerOrInfinity's 0: the single argument is the callback. */
  case_label = "NaN";
  cb_index = 0;
  ScrDyn *nan_items[1] = {scr_dyn_retain(cb)};
  ScrDyn *nan_args = dyn_args(nan_items, 1);
  ScrDyn *nan_ctx = scr_dyn_new_obj();
  ScrDyn *r = scr_dc_tc_trace_callback(h, fn, NAN, nan_ctx, NULL, nan_args);
  check(r != NULL && !scr_exc_pending(), "NaN position");
  scr_dyn_release(r);
  scr_dyn_release(nan_args);
  scr_dyn_release(nan_ctx);

  /* 1.5 truncates to 1; -1.5 and -1 count from the end of two arguments. */
  static const double positions[] = {1.5, -1.5, -1};
  static const char *const labels[] = {"1.5", "-1.5", "-1"};
  for (size_t i = 0; i < sizeof positions / sizeof positions[0]; i++) {
    case_label = labels[i];
    cb_index = 1;
    ScrDyn *items[2] = {scr_dyn_new_num(5 + (double)i), scr_dyn_retain(cb)};
    ScrDyn *args = dyn_args(items, 2);
    ScrDyn *ctx = scr_dyn_new_obj();
    r = scr_dc_tc_trace_callback(h, fn, positions[i], ctx, NULL, args);
    char what[32];
    snprintf(what, sizeof what, "%s position", labels[i]);
    check(r != NULL && !scr_exc_pending(), what);
    if (r != NULL) scr_dyn_release(r);
    scr_dyn_release(args);
    scr_dyn_release(ctx);
  }

  /* Out-of-range positions resolve to undefined, never to a wrapped index. */
  static const double outside[] = {-100, -INFINITY, INFINITY};
  static const char *const outside_labels[] = {"-100", "-Infinity", "Infinity"};
  for (size_t i = 0; i < sizeof outside / sizeof outside[0]; i++) {
    cb_index = 0;
    ScrDyn *items[1] = {scr_dyn_retain(cb)};
    ScrDyn *args = dyn_args(items, 1);
    ScrDyn *ctx = scr_dyn_new_obj();
    r = scr_dc_tc_trace_callback(h, fn, outside[i], ctx, NULL, args);
    check(r == NULL && scr_exc_pending(), "lookup missed");
    report_throw(outside_labels[i]);
    scr_dyn_release(args);
    scr_dyn_release(ctx);
  }

  scr_dyn_release(cb);
  scr_dyn_release(fn);

  /* The channel name takes a string or a symbol: a bigint names its type. */
  ScrBigInt *one = scr_bigint_from_u64(1);
  ScrDyn *bigint = scr_dyn_new_bigint(one);
  scr_bigint_release(one);
  check(isnan(scr_dc_channel(bigint)) && scr_exc_pending(), "bigint channel refused");
  report_throw("bigint channel");
  scr_dyn_release(bigint);

  /* A bigint wider than any fixed detail buffer keeps its whole decimal
   * form and its trailing n. */
  ScrStr *digits = scr_str_new("123456789012345678901234567890123456789012345678901", 51);
  ScrBigInt *wide = scr_bigint_parse(digits);
  scr_str_release(digits);
  ScrDyn *wide_bigint = scr_dyn_new_bigint(wide);
  scr_bigint_release(wide);
  check(isnan(scr_dc_channel(wide_bigint)) && scr_exc_pending(), "51-digit bigint refused");
  report_throw("51-digit bigint channel");
  scr_dyn_release(wide_bigint);

  /* Past the 256-byte detail the other shapes render into: 241 digits is
   * where the closing parenthesis used to drop, 300 where digits did. */
  static const size_t widths[] = {241, 300};
  for (size_t w = 0; w < sizeof widths / sizeof widths[0]; w++) {
    char ones[300];
    memset(ones, '1', widths[w]);
    ScrStr *text = scr_str_new(ones, widths[w]);
    ScrBigInt *big = scr_bigint_parse(text);
    scr_str_release(text);
    ScrDyn *big_dyn = scr_dyn_new_bigint(big);
    scr_bigint_release(big);
    char what[40];
    snprintf(what, sizeof what, "%zu-digit bigint channel", widths[w]);
    check(isnan(scr_dc_channel(big_dyn)) && scr_exc_pending(), "wide bigint refused");
    report_throw(what);
    scr_dyn_release(big_dyn);
  }

  /* A plain object is an instance of Object: its prototype chain names no
   * class, and no Symbol.toStringTag lookup is made for it. */
  ScrDyn *plain = scr_dyn_new_obj();
  ScrDyn *plain_channel = str_dyn("corpus:plain", 12);
  scr_dc_subscribe(plain_channel, plain);
  report_throw("plain object subscription");
  scr_dyn_release(plain_channel);
  scr_dyn_release(plain);

  /* A long subscription is quoted and cut to 25 UTF-16 units plus "..."; the
   * cut lands on a character boundary, and 28 units still print whole. */
  ScrDyn *channel_name = str_dyn("corpus:long", 11);
  char ascii[40], utf8[60], fit[28];
  for (size_t i = 0; i < sizeof ascii; i++) ascii[i] = 'x';
  for (size_t i = 0; i < 30; i++) {
    utf8[i * 2] = (char)0xC3;
    utf8[i * 2 + 1] = (char)0xA9;
  }
  for (size_t i = 0; i < sizeof fit; i++) fit[i] = 'y';
  ScrDyn *ascii_str = str_dyn(ascii, sizeof ascii);
  ScrDyn *utf8_str = str_dyn(utf8, sizeof utf8);
  ScrDyn *fit_str = str_dyn(fit, sizeof fit);
  scr_dc_subscribe(channel_name, ascii_str);
  report_throw("long ascii subscription");
  scr_dc_subscribe(channel_name, utf8_str);
  report_throw("long utf8 subscription");
  scr_dc_subscribe(channel_name, fit_str);
  report_throw("28-unit subscription");
  scr_dyn_release(ascii_str);
  scr_dyn_release(utf8_str);
  scr_dyn_release(fit_str);

  /* A rejected string keeps its bytes: an embedded NUL is part of the
   * message, and the 25-unit cut that lands inside an astral character
   * keeps the half it selected, as slice() leaves it. */
  ScrDyn *nul_str = str_dyn("a\0b", 3);
  scr_dc_subscribe(channel_name, nul_str);
  report_throw("NUL subscription");
  scr_dyn_release(nul_str);

  char split[24 + 4 + 10];
  memset(split, 'a', 24);
  split[24] = (char)0xF0;
  split[25] = (char)0x9F;
  split[26] = (char)0x98;
  split[27] = (char)0x80; /* U+1F600, units 25 and 26 */
  memset(split + 28, 'b', 10);
  ScrDyn *split_str = str_dyn(split, sizeof split);
  static const char split_message[] =
      "The \"subscription\" argument must be of type function. Received type string "
      "('aaaaaaaaaaaaaaaaaaaaaaaa\xED\xA0\xBD...')";
  scr_dc_subscribe(channel_name, split_str);
  check_message("split astral subscription", split_message, sizeof split_message - 1);
  scr_dyn_release(split_str);

  /* The same cut in a string past the short-count threshold (64 bytes),
   * whose length the rendering never counts to the end. */
  char long_split[24 + 4 + 200];
  memcpy(long_split, split, 28);
  memset(long_split + 28, 'b', 200);
  ScrDyn *long_split_str = str_dyn(long_split, sizeof long_split);
  scr_dc_subscribe(channel_name, long_split_str);
  check_message("long split astral subscription", split_message, sizeof split_message - 1);
  scr_dyn_release(long_split_str);

  /* An astral character as units 27 and 28 still fits whole; one more unit
   * and the value is cut to its first 25. */
  char edge[27 + 4];
  memset(edge, 'c', 27);
  memcpy(edge + 27, "\xF0\x9F\x98\x80", 4);
  ScrDyn *fit_astral = str_dyn(edge + 1, 30);
  static const char fit_message[] =
      "The \"subscription\" argument must be of type function. Received type string "
      "('cccccccccccccccccccccccccc\xF0\x9F\x98\x80')";
  scr_dc_subscribe(channel_name, fit_astral);
  check_message("28-unit astral subscription", fit_message, sizeof fit_message - 1);
  scr_dyn_release(fit_astral);
  ScrDyn *over_astral = str_dyn(edge, 31);
  static const char over_message[] =
      "The \"subscription\" argument must be of type function. Received type string "
      "('ccccccccccccccccccccccccc...')";
  scr_dc_subscribe(channel_name, over_astral);
  check_message("29-unit astral subscription", over_message, sizeof over_message - 1);
  scr_dyn_release(over_astral);

  /* A long non-ASCII value: only its 25-unit prefix is rendered. */
  size_t big_len = (size_t)1 << 20;
  char *big_text = malloc(big_len);
  for (size_t i = 0; i < big_len; i += 2) {
    big_text[i] = (char)0xC3;
    big_text[i + 1] = (char)0xA9;
  }
  ScrDyn *big_str = str_dyn(big_text, big_len);
  free(big_text);
  static const char big_message[] =
      "The \"subscription\" argument must be of type function. Received type string "
      "('\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9"
      "\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9"
      "\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9...')";
  scr_dc_subscribe(channel_name, big_str);
  check_message("1 MiB utf8 subscription", big_message, sizeof big_message - 1);
  scr_dyn_release(big_str);
  scr_dyn_release(channel_name);

  /* An array that crosses as a typed-ref capsule is the call's argument
   * vector: its elements reach the callback instead of counting as none. */
  {
    ScrDyn *arr = scr_dyn_new_arr();
    scr_dyn_arr_push(arr, scr_dyn_new_num(7));
    scr_dyn_arr_push(arr, str_dyn("x", 1));
    ScrDyn *capsule = scr_dyn_new_typed_ref(arr, capsule_retain, capsule_release, "array:unknown",
                                           13, capsule_materialize, NULL);
    ScrDyn *plain_name = str_dyn("test:typed-args", 15);
    double plain = scr_dc_channel(plain_name);
    ScrDyn *fn = fn_dyn(count_args, "countArgs");
    ScrDyn *ctx = scr_dyn_new_obj();
    ScrDyn *r = scr_dc_chan_run_stores(plain, ctx, fn, NULL, capsule);
    if (r != NULL) scr_dyn_release(r);
    printf("typed arguments: %zu %g\n", call_argc, call_first);
    check(call_argc == 2 && call_first == 7, "typed arguments");
    scr_dyn_release(ctx);
    scr_dyn_release(fn);
    scr_dyn_release(plain_name);
    scr_dyn_release(capsule);
    scr_dyn_release(arr);
  }

  if (failures == 0) printf("diagnostics channel argument checks passed\n");
  return failures == 0 ? 0 : 1;
}
