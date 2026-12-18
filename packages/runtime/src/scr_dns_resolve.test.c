/* dns.Resolver (and dns/promises' Resolver) validates timeout, tries and
 * maxTimeout off a fresh `{ ...options }` copy each, in that order. Every own
 * enumerable accessor runs once per copy in the object's own key order: three
 * times when all three validators pass, fewer when one copies or validates and
 * throws. A throw from an accessor or a validator is the constructor's answer;
 * a member that exists only on the prototype, or an own member that is not
 * enumerable, is never read at all. A proxy has no spread path in the runtime
 * and contributes no members, and a primitive (a string included) is never
 * copied.
 *
 * The fixture drives the constructor entry point a compiled program uses
 * (scr_dns_resolver_new) for both Resolver classes and reports what the call
 * returned, which getters ran and in what order, and the error it carried. */
#include "scr_runtime.h"
#include "scr_dyn_proxy_ops.h"

#include <stdio.h>
#include <string.h>

static int failures;

enum { K_TIMEOUT, K_TRIES, K_MAX_TIMEOUT, K_OTHER, K_COUNT };

static const char *const keys[K_COUNT] = {"timeout", "tries", "maxTimeout", "other"};
static int reads[K_COUNT];
static bool throws[K_COUNT];
static double answers[K_COUNT];
static bool changes_later[K_COUNT];
static double later_answers[K_COUNT];
static char order[512];

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

static ScrDyn *member_answer(int member) {
  reads[member]++;
  if (order[0] != 0) strncat(order, ",", sizeof order - strlen(order) - 1);
  strncat(order, keys[member], sizeof order - strlen(order) - 1);
  if (throws[member]) {
    static const char message[] = "to-boom";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  double answer = changes_later[member] && reads[member] >= 2 ? later_answers[member]
                                                              : answers[member];
  return scr_dyn_new_num(answer);
}

static ScrDyn *timeout_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(K_TIMEOUT);
}

static ScrDyn *tries_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(K_TRIES);
}

static ScrDyn *max_timeout_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(K_MAX_TIMEOUT);
}

static ScrDyn *other_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_answer(K_OTHER);
}

static const ScrDynThunk getters[K_COUNT] = {timeout_getter, tries_getter, max_timeout_getter,
                                             other_getter};

static void reset_counters(void) {
  memset(reads, 0, sizeof reads);
  memset(throws, 0, sizeof throws);
  memset(changes_later, 0, sizeof changes_later);
  order[0] = 0;
  answers[K_TIMEOUT] = 50;
  answers[K_TRIES] = 2;
  answers[K_MAX_TIMEOUT] = 5000;
  answers[K_OTHER] = 0;
  later_answers[K_TIMEOUT] = 0;
  later_answers[K_TRIES] = 0;
  later_answers[K_MAX_TIMEOUT] = 0;
  later_answers[K_OTHER] = 0;
}

/* A record whose listed members are accessors, inserted in that order. */
static ScrDyn *object_with_getters(const int *inserted, size_t count) {
  reset_counters();
  ScrDyn *object = scr_dyn_new_obj();
  for (size_t i = 0; i < count; i++) {
    int member = inserted[i];
    scr_dyn_obj_set_accessor(object, keys[member], strlen(keys[member]),
                             function_value(getters[member], keys[member]), NULL);
  }
  return object;
}

/* What the constructor answered: the handle, or the exception it threw. */
typedef struct {
  bool threw;
  bool handle;
  char code[64];
  char message[256];
} Outcome;

static void copy_member(ScrDyn *error, const char *name, char *out, size_t cap) {
  out[0] = 0;
  ScrDyn *value = scr_dyn_obj_read(error, name, strlen(name));
  if (value != NULL && value->kind == SCR_DYN_STR && value->v.str->len < cap) {
    memcpy(out, value->v.str->data, value->v.str->len);
    out[value->v.str->len] = 0;
  } else {
    snprintf(out, cap, "-");
  }
  scr_dyn_release(value);
}

static Outcome construct(ScrDyn *options, bool promises) {
  Outcome out = {false, false, "-", "-"};
  ScrDyn *handle = scr_dns_resolver_new(options, promises);
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    out.threw = true;
    if (error != NULL && error->kind == SCR_DYN_OBJ) {
      copy_member(error, "code", out.code, sizeof out.code);
      copy_member(error, "message", out.message, sizeof out.message);
    }
    scr_dyn_release(error);
    scr_caught_release(caught);
  } else {
    out.handle = handle != NULL && handle->kind == SCR_DYN_HANDLE;
  }
  scr_dyn_release(handle);
  return out;
}

/* `unit` joined by commas `times` times on one line. */
static void repeated(char *out, size_t cap, const char *unit, int times) {
  out[0] = 0;
  for (int i = 0; i < times; i++) {
    if (i != 0) strncat(out, ",", cap - strlen(out) - 1);
    strncat(out, unit, cap - strlen(out) - 1);
  }
}

static bool reads_are(int timeout, int tries, int max_timeout, int other) {
  return reads[K_TIMEOUT] == timeout && reads[K_TRIES] == tries &&
         reads[K_MAX_TIMEOUT] == max_timeout && reads[K_OTHER] == other;
}

/* One case: the outcome, the read counts and order, and the pass/fail
 * verdict. */
static void report(const char *label, Outcome got, bool ok) {
  if (!ok) failures++;
  printf("%s threw=%d handle=%d code=%s message=%s order=%s reads=timeout=%d,tries=%d,"
         "maxTimeout=%d,other=%d %s\n",
         label, got.threw ? 1 : 0, got.handle ? 1 : 0, got.code, got.message, order,
         reads[K_TIMEOUT], reads[K_TRIES], reads[K_MAX_TIMEOUT], reads[K_OTHER],
         ok ? "ok" : "FAILED");
}

/* All three validators pass, each off its own copy: every own accessor runs
 * three times, in the object's own key order each time, including unrelated
 * keys. */
static void own_key_order_case(bool promises) {
  static const int inserted[K_COUNT] = {K_MAX_TIMEOUT, K_TRIES, K_TIMEOUT, K_OTHER};
  ScrDyn *options = object_with_getters(inserted, K_COUNT);
  Outcome got = construct(options, promises);
  scr_dyn_release(options);
  char want_order[512];
  repeated(want_order, sizeof want_order, "maxTimeout,tries,timeout,other", 3);
  report(promises ? "promises own-key order" : "own-key order", got,
         !got.threw && got.handle && reads_are(3, 3, 3, 3) &&
             strcmp(order, want_order) == 0);
}

/* A throw from an accessor the first copy reaches is the constructor's answer,
 * and the members after it are never read. */
static void throwing_getter_case(bool promises) {
  static const int inserted[2] = {K_OTHER, K_TIMEOUT};
  ScrDyn *options = object_with_getters(inserted, 2);
  throws[K_OTHER] = true;
  Outcome got = construct(options, promises);
  scr_dyn_release(options);
  report(promises ? "promises unrelated getter throws" : "unrelated getter throws", got,
         got.threw && strcmp(got.message, "to-boom") == 0 && reads_are(0, 0, 0, 1) &&
             strcmp(order, "other") == 0);
}

/* A validator that rejects stops the constructor before the next copy, so the
 * accessors after it run only for the copies already taken. */
static void getter_value_case(const char *label, int member, double answer, int copies,
                              bool promises, const char *want_message) {
  static const int inserted[3] = {K_TIMEOUT, K_TRIES, K_MAX_TIMEOUT};
  ScrDyn *options = object_with_getters(inserted, 3);
  answers[member] = answer;
  Outcome got = construct(options, promises);
  scr_dyn_release(options);
  char want_order[512];
  repeated(want_order, sizeof want_order, "timeout,tries,maxTimeout", copies);
  report(label, got,
         got.threw && strcmp(got.code, "ERR_OUT_OF_RANGE") == 0 &&
             strcmp(got.message, want_message) == 0 && reads_are(copies, copies, copies, 0) &&
             strcmp(order, want_order) == 0);
}

/* An accessor whose second read answers a different value: the validator sees
 * the value from the second copy, not the first, so a getter that answers 2
 * and then 0 is rejected after exactly two reads. */
static void changing_read_case(bool promises) {
  static const int inserted[1] = {K_TRIES};
  ScrDyn *options = object_with_getters(inserted, 1);
  changes_later[K_TRIES] = true;
  later_answers[K_TRIES] = 0;
  Outcome got = construct(options, promises);
  scr_dyn_release(options);
  report(promises ? "promises tries getter second read" : "tries getter second read", got,
         got.threw && strcmp(got.code, "ERR_OUT_OF_RANGE") == 0 &&
             strcmp(got.message,
                    "The value of \"options.tries\" is out of range. It must be >= 1 && <= "
                    "2147483647. Received 0") == 0 &&
             reads_are(0, 2, 0, 0) && strcmp(order, "tries,tries") == 0);
}

/* A member that exists only on the prototype is ignored, and its accessor is
 * never run. */
static void inherited_only_case(void) {
  reset_counters();
  throws[K_MAX_TIMEOUT] = true;
  ScrDyn *prototype = scr_dyn_new_obj();
  scr_dyn_obj_set(prototype, "tries", 5, scr_dyn_new_num(0));
  scr_dyn_obj_set_accessor(prototype, keys[K_MAX_TIMEOUT], strlen(keys[K_MAX_TIMEOUT]),
                           function_value(getters[K_MAX_TIMEOUT], keys[K_MAX_TIMEOUT]), NULL);
  ScrDyn *options = scr_dyn_obj_create(prototype);
  scr_dyn_release(prototype);
  Outcome got = construct(options, false);
  scr_dyn_release(options);
  report("inherited only", got, !got.threw && got.handle && reads_are(0, 0, 0, 0) && order[0] == 0);
}

/* A non-enumerable accessor is outside every copy and never runs. */
static void non_enumerable_case(void) {
  reset_counters();
  answers[K_TRIES] = 0;
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(options, keys[K_TRIES], strlen(keys[K_TRIES]),
                           function_value(getters[K_TRIES], keys[K_TRIES]), NULL);
  size_t index = scr_dyn_obj_index_of(options, keys[K_TRIES], strlen(keys[K_TRIES]));
  scr_dyn_obj_set_attrs_at(options, index, false, false, true);
  Outcome got = construct(options, false);
  scr_dyn_release(options);
  report("non-enumerable accessor", got,
         !got.threw && got.handle && reads_are(0, 0, 0, 0) && order[0] == 0);
}

/* Plain data members, no options at all, and a falsy primitive keep the
 * constructor's defaults. */
static void data_member_case(void) {
  reset_counters();
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "timeout", 7, scr_dyn_new_num(1000));
  scr_dyn_obj_set(options, "tries", 5, scr_dyn_new_num(2));
  scr_dyn_obj_set(options, "maxTimeout", 10, scr_dyn_new_num(5000));
  Outcome got = construct(options, false);
  scr_dyn_release(options);
  report("data members", got, !got.threw && got.handle && order[0] == 0);
}

static void absent_options_case(void) {
  reset_counters();
  Outcome none = construct(NULL, false);
  ScrDyn *primitive = scr_dyn_new_num(5);
  Outcome number = construct(primitive, false);
  scr_dyn_release(primitive);
  report("no options", none, !none.threw && none.handle && order[0] == 0);
  report("number options", number, !number.threw && number.handle && order[0] == 0);
}

/* A handle value (another Resolver) contributes its own enumerable members
 * and nothing else: the constructor still answers a resolver. */
static void handle_options_case(void) {
  reset_counters();
  ScrDyn *first = scr_dns_resolver_new(NULL, false);
  Outcome got = construct(first, false);
  scr_dyn_release(first);
  report("handle options", got, !got.threw && got.handle && order[0] == 0);
}

/* A string's own members are its index keys, none of which an option
 * validator reads and none of which runs code, so a string keeps the
 * defaults and is never copied: with the reference-count audit the
 * constructor allocates no more dyn nodes for it than for no options. */
static void string_options_case(bool promises) {
  reset_counters();
  char text[4096];
  memset(text, 't', sizeof text);
  ScrStr *s = scr_str_new(text, sizeof text);
  ScrDyn *options = scr_dyn_new_str(s);
  scr_str_release(s);
  bool same_allocs = true;
#ifdef SCR_RC_AUDIT
  long before_none = scr_dyn_alloc_count();
  Outcome none = construct(NULL, promises);
  long none_allocs = scr_dyn_alloc_count() - before_none;
  long before_string = scr_dyn_alloc_count();
  Outcome got = construct(options, promises);
  long string_allocs = scr_dyn_alloc_count() - before_string;
  same_allocs = none.handle && string_allocs == none_allocs;
#else
  Outcome got = construct(options, promises);
#endif
  scr_dyn_release(options);
  report(promises ? "promises string options" : "string options", got,
         !got.threw && got.handle && order[0] == 0 && same_allocs);
}

/* A transparent proxy has no own members to spread; Node accepts it, so the
 * constructor answers a resolver with the defaults. */
static void proxy_options_case(bool promises) {
  reset_counters();
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = scr_dyn_new_obj();
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  scr_dyn_release(target);
  scr_dyn_release(handler);
  Outcome got = construct(proxy, promises);
  scr_dyn_release(proxy);
  report(promises ? "promises proxy options" : "proxy options", got,
         !got.threw && got.handle && order[0] == 0);
}

int main(void) {
  /* main() emits this when the dns unit is linked; it registers the two
   * Resolver handle classes the constructor boxes its result in. */
  scr_dns_resolve_install();
  /* main() also emits the proxy table's install when the program can create
   * a proxy (scr_dyn_proxy_ops.h); the transparent proxy case below needs it
   * as much as a compiled program does. */
  scr_dyn_proxy_install();
  own_key_order_case(false);
  own_key_order_case(true);
  throwing_getter_case(false);
  throwing_getter_case(true);
  getter_value_case("tries getter zero", K_TRIES, 0, 2, false,
                    "The value of \"options.tries\" is out of range. It must be >= 1 && <= "
                    "2147483647. Received 0");
  getter_value_case("promises tries getter zero", K_TRIES, 0, 2, true,
                    "The value of \"options.tries\" is out of range. It must be >= 1 && <= "
                    "2147483647. Received 0");
  getter_value_case("maxTimeout getter negative", K_MAX_TIMEOUT, -1, 3, false,
                    "The value of \"options.maxTimeout\" is out of range. It must be >= 0 && <= "
                    "4294967295. Received -1");
  changing_read_case(false);
  changing_read_case(true);
  inherited_only_case();
  non_enumerable_case();
  data_member_case();
  absent_options_case();
  handle_options_case();
  string_options_case(false);
  string_options_case(true);
  proxy_options_case(false);
  proxy_options_case(true);

  if (failures != 0) {
    fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  printf("dns Resolver option getter checks passed\n");
  return 0;
}
