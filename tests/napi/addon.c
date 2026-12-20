/* A Node-API addon fixture for the harness: symbol registration
 * (napi_register_module_v1, the Node 24 NAPI_MODULE shape), handle scopes,
 * the error info, both version queries, and escaped handles.
 *
 * The addon declares the few ABI pieces it uses instead of including Node's
 * headers, so the harness needs no node-gyp and no headers download: the
 * point of the lane is that a real addon compiled against Node's published
 * ABI links against the compiled program's exported symbols. Everything it
 * prints is deterministic so the Node oracle and the compiled program can
 * be compared byte for byte (the version line excepted: the runtime reports
 * its own Node compatibility target). */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#define NAPI_FIXTURE_CTOR __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#define NAPI_FIXTURE_CTOR __attribute__((constructor))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_escapable_handle_scope__ *napi_escapable_handle_scope;

typedef enum {
  napi_ok = 0,
  napi_invalid_arg = 1,
  napi_escape_called_twice = 12,
  napi_handle_scope_mismatch = 13,
} napi_status;

typedef struct {
  const char *error_message;
  void *engine_reserved;
  uint32_t engine_error_code;
  napi_status error_code;
} napi_extended_error_info;

typedef struct {
  uint32_t major;
  uint32_t minor;
  uint32_t patch;
  const char *release;
} napi_node_version;

extern napi_status napi_get_version(napi_env env, uint32_t *result);
extern napi_status napi_get_node_version(napi_env env, const napi_node_version **result);
extern napi_status napi_get_last_error_info(napi_env env,
                                            const napi_extended_error_info **result);
extern napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result);
extern napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope);
extern napi_status napi_open_escapable_handle_scope(napi_env env,
                                                    napi_escapable_handle_scope *result);
extern napi_status napi_close_escapable_handle_scope(napi_env env,
                                                     napi_escapable_handle_scope scope);
extern napi_status napi_escape_handle(napi_env env, napi_escapable_handle_scope scope,
                                      napi_value escapee, napi_value *result);

/* ── PR 2: primitives, strings, symbols, BigInt, Dates ─────────────── */

#if !defined(__cplusplus)
typedef uint16_t char16_t;
#endif

typedef enum {
  napi_undefined = 0,
  napi_null = 1,
  napi_boolean = 2,
  napi_number = 3,
  napi_string = 4,
  napi_symbol = 5,
  napi_object = 6,
  napi_function = 7,
  napi_external = 8,
  napi_bigint = 9,
} napi_valuetype;

typedef enum {
  napi_number_expected = 6,
  napi_string_expected = 3,
  napi_boolean_expected = 7,
  napi_bigint_expected = 17,
  napi_date_expected = 18,
} napi_value_status;

extern napi_status napi_get_undefined(napi_env env, napi_value *result);
extern napi_status napi_get_null(napi_env env, napi_value *result);
extern napi_status napi_get_global(napi_env env, napi_value *result);
extern napi_status napi_get_boolean(napi_env env, bool value, napi_value *result);
extern napi_status napi_create_double(napi_env env, double value, napi_value *result);
extern napi_status napi_create_int32(napi_env env, int32_t value, napi_value *result);
extern napi_status napi_create_uint32(napi_env env, uint32_t value, napi_value *result);
extern napi_status napi_create_int64(napi_env env, int64_t value, napi_value *result);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_create_string_utf16(napi_env env, const char16_t *str, size_t length,
                                            napi_value *result);
extern napi_status napi_create_string_latin1(napi_env env, const char *str, size_t length,
                                             napi_value *result);
extern napi_status napi_create_symbol(napi_env env, napi_value description, napi_value *result);
extern napi_status node_api_symbol_for(napi_env env, const char *utf8description, size_t length,
                                       napi_value *result);
extern napi_status napi_typeof(napi_env env, napi_value value, napi_valuetype *result);
extern napi_status napi_get_value_double(napi_env env, napi_value value, double *result);
extern napi_status napi_get_value_int32(napi_env env, napi_value value, int32_t *result);
extern napi_status napi_get_value_uint32(napi_env env, napi_value value, uint32_t *result);
extern napi_status napi_get_value_int64(napi_env env, napi_value value, int64_t *result);
extern napi_status napi_get_value_bool(napi_env env, napi_value value, bool *result);
extern napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char *buf,
                                              size_t bufsize, size_t *result);
extern napi_status napi_get_value_string_utf16(napi_env env, napi_value value, char16_t *buf,
                                               size_t bufsize, size_t *result);
extern napi_status napi_get_value_string_latin1(napi_env env, napi_value value, char *buf,
                                                size_t bufsize, size_t *result);
extern napi_status napi_create_bigint_int64(napi_env env, int64_t value, napi_value *result);
extern napi_status napi_create_bigint_uint64(napi_env env, uint64_t value, napi_value *result);
extern napi_status napi_create_bigint_words(napi_env env, int sign_bit, size_t word_count,
                                            const uint64_t *words, napi_value *result);
extern napi_status napi_get_value_bigint_int64(napi_env env, napi_value value, int64_t *result,
                                               bool *lossless);
extern napi_status napi_get_value_bigint_uint64(napi_env env, napi_value value, uint64_t *result,
                                                bool *lossless);
extern napi_status napi_get_value_bigint_words(napi_env env, napi_value value, int *sign_bit,
                                               size_t *word_count, uint64_t *words);
extern napi_status napi_create_date(napi_env env, double time, napi_value *result);
extern napi_status napi_is_date(napi_env env, napi_value value, bool *is_date);
extern napi_status napi_get_date_value(napi_env env, napi_value value, double *result);
extern napi_status napi_coerce_to_bool(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_coerce_to_number(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_coerce_to_object(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_coerce_to_string(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_strict_equals(napi_env env, napi_value lhs, napi_value rhs, bool *result);

/* ── PR 3: objects, arrays and properties ──────────────────────────── */

typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

typedef struct napi_property_descriptor {
  const char *utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  int attributes;
  void *data;
} napi_property_descriptor;

extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_create_array(napi_env env, napi_value *result);
extern napi_status napi_create_array_with_length(napi_env env, size_t length, napi_value *result);
extern napi_status napi_is_array(napi_env env, napi_value value, bool *result);
extern napi_status napi_get_array_length(napi_env env, napi_value value, uint32_t *result);
extern napi_status napi_get_prototype(napi_env env, napi_value value, napi_value *result);
extern napi_status napi_get_property_names(napi_env env, napi_value object, napi_value *result);
extern napi_status napi_get_all_property_names(napi_env env, napi_value object, int key_mode,
                                               int key_filter, int key_conversion,
                                               napi_value *result);
extern napi_status napi_set_property(napi_env env, napi_value object, napi_value key,
                                     napi_value value);
extern napi_status napi_has_property(napi_env env, napi_value object, napi_value key, bool *result);
extern napi_status napi_get_property(napi_env env, napi_value object, napi_value key,
                                     napi_value *result);
extern napi_status napi_delete_property(napi_env env, napi_value object, napi_value key,
                                        bool *result);
extern napi_status napi_has_own_property(napi_env env, napi_value object, napi_value key,
                                         bool *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value value);
extern napi_status napi_has_named_property(napi_env env, napi_value object, const char *utf8name,
                                           bool *result);
extern napi_status napi_get_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value *result);
extern napi_status napi_set_element(napi_env env, napi_value object, uint32_t index,
                                    napi_value value);
extern napi_status napi_has_element(napi_env env, napi_value object, uint32_t index, bool *result);
extern napi_status napi_get_element(napi_env env, napi_value object, uint32_t index,
                                    napi_value *result);
extern napi_status napi_delete_element(napi_env env, napi_value object, uint32_t index,
                                       bool *result);
extern napi_status napi_define_properties(napi_env env, napi_value object, size_t property_count,
                                          const napi_property_descriptor *properties);
extern napi_status napi_object_freeze(napi_env env, napi_value object);
extern napi_status napi_create_function(napi_env env, const char *utf8name, size_t length,
                                        napi_callback cb, void *data, napi_value *result);
extern napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t *argc,
                                    napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_create_error(napi_env env, napi_value code, napi_value msg,
                                     napi_value *result);
extern napi_status napi_fatal_exception(napi_env env, napi_value err);
extern napi_status napi_call_function(napi_env env, napi_value recv, napi_value func, size_t argc,
                                      const napi_value *argv, napi_value *result);
extern napi_status napi_throw_error(napi_env env, const char *code, const char *msg);
extern napi_status napi_is_exception_pending(napi_env env, bool *result);
extern napi_status napi_get_and_clear_last_exception(napi_env env, napi_value *result);

/* ── PR 4: callbacks and errors ────────────────────────────────────── */

static napi_value cb_add(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  double a = 0, b = 0;
  napi_get_value_double(env, argv[0], &a);
  napi_get_value_double(env, argv[1], &b);
  napi_value out = NULL;
  napi_create_double(env, a + b, &out);
  return out;
}

static napi_value cb_mul(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  double a = 0, b = 0;
  napi_get_value_double(env, argv[0], &a);
  napi_get_value_double(env, argv[1], &b);
  napi_value out = NULL;
  napi_create_double(env, a * b, &out);
  return out;
}

static napi_value cb_self(napi_env env, napi_callback_info info) {
  napi_value self = NULL;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  return self;
}

static napi_value cb_boom(napi_env env, napi_callback_info info) {
  (void)info;
  napi_throw_error(env, "E_BOOM", "boom message");
  return NULL;
}

static napi_value cb_catch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {NULL};
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value receiver = NULL;
  napi_get_undefined(env, &receiver);
  napi_value out = NULL;
  napi_call_function(env, receiver, argv[0], 0, NULL, &out);
  bool pending = false;
  napi_is_exception_pending(env, &pending);
  if (!pending) return out;
  napi_value error = NULL;
  napi_get_and_clear_last_exception(env, &error);
  return error;
}

/* Requests more argument slots than the call supplies: the spare slots must
 * read undefined, never a stale handle. */
static napi_value cb_pad(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4] = {NULL, NULL, NULL, NULL};
  napi_valuetype t2 = napi_undefined, t3 = napi_undefined;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_typeof(env, argv[2], &t2);
  napi_typeof(env, argv[3], &t3);
  printf("p4 pad argc=%zu types=%d/%d\n", argc, (int)t2, (int)t3);
  return NULL;
}

/* The receiver a callback sees after JavaScript's sloppy this conversion. */
static napi_value cb_this_kind(napi_env env, napi_callback_info info) {
  napi_value self = NULL;
  napi_valuetype type = napi_undefined;
  napi_value out = NULL;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  napi_typeof(env, self, &type);
  napi_create_int32(env, (int32_t)type, &out);
  return out;
}

/* Synchronous recursion deep enough to exhaust the 16-entry scope pool while
 * every parent callback is still active. */
static napi_value cb_nest(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  int32_t depth = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_get_value_int32(env, argv[0], &depth);
  if (depth <= 0) {
    napi_value zero = NULL;
    napi_create_int32(env, 0, &zero);
    return zero;
  }
  napi_value next = NULL, receiver = NULL, args[2], out = NULL;
  napi_create_int32(env, depth - 1, &next);
  napi_get_undefined(env, &receiver);
  args[0] = next;
  args[1] = argv[1];
  napi_call_function(env, receiver, argv[1], 2, args, &out);
  return out;
}

/* A fatal exception: not catchable by the JavaScript caller. */
static napi_value cb_fatal(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value code = NULL, message = NULL, error = NULL;
  napi_create_string_utf8(env, "E_FATAL", 7, &code);
  napi_create_string_utf8(env, "fatal boom", 10, &message);
  napi_create_error(env, code, message, &error);
  napi_fatal_exception(env, error);
  return NULL;
}

/* ── p10: a length-and-index loop over a compiled array ─────────────────
 *
 * The program hands an addon a compiled array, which reaches it as a live
 * capsule. Each read is one element of that array, so the loop costs one
 * element per index. A read that rebuilds the whole array for every index
 * makes the loop quadratic, and the case times out at its size. */
static napi_value cb_sum_elements(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg = NULL;
  napi_get_cb_info(env, info, &argc, &arg, NULL, NULL);
  napi_value length_value = NULL;
  int32_t length = 0;
  if (napi_get_named_property(env, arg, "length", &length_value) != napi_ok ||
      napi_get_value_int32(env, length_value, &length) != napi_ok) {
    printf("p10 length failed\n");
    fflush(stdout);
    return NULL;
  }
  double sum = 0;
  int32_t read = 0;
  for (int32_t i = 0; i < length; i++) {
    napi_value element = NULL;
    if (napi_get_element(env, arg, (uint32_t)i, &element) != napi_ok) break;
    double value = 0;
    if (napi_get_value_double(env, element, &value) != napi_ok) break;
    sum += value;
    read++;
  }
  printf("p10 sum=%.0f read=%d of %d\n", sum, (int)read, (int)length);
  fflush(stdout);
  return NULL;
}

static void install_callbacks(napi_env env, napi_value exports) {
  napi_value function = NULL;
  napi_create_function(env, "add", 3, cb_add, NULL, &function);
  napi_set_named_property(env, exports, "add", function);
  napi_create_function(env, "self", 4, cb_self, NULL, &function);
  napi_set_named_property(env, exports, "self", function);
  napi_create_function(env, "boom", 4, cb_boom, NULL, &function);
  napi_set_named_property(env, exports, "boom", function);
  napi_create_function(env, "catchIt", 7, cb_catch, NULL, &function);
  napi_set_named_property(env, exports, "catchIt", function);
  napi_create_function(env, "pad", 3, cb_pad, NULL, &function);
  napi_set_named_property(env, exports, "pad", function);
  napi_create_function(env, "thisKind", 8, cb_this_kind, NULL, &function);
  napi_set_named_property(env, exports, "thisKind", function);
  napi_create_function(env, "nest", 4, cb_nest, NULL, &function);
  napi_set_named_property(env, exports, "nest", function);
  napi_create_function(env, "sumElements", 11, cb_sum_elements, NULL, &function);
  napi_set_named_property(env, exports, "sumElements", function);
  napi_create_function(env, "fatal", 5, cb_fatal, NULL, &function);
  napi_set_named_property(env, exports, "fatal", function);
  napi_property_descriptor descriptor = {"mul", NULL, cb_mul, NULL, NULL, NULL, 6, NULL};
  napi_define_properties(env, exports, 1, &descriptor);
}
extern napi_status napi_object_seal(napi_env env, napi_value object);

static void run_object_checks(napi_env env) {
  napi_value object = NULL, array = NULL, value = NULL, key = NULL;
  napi_valuetype type = napi_undefined;
  bool b = false, b2 = false;
  uint32_t length = 0;

  napi_create_object(env, &object);
  int32_t got = 0;
  napi_create_int32(env, 1, &value);
  napi_status set = napi_set_named_property(env, object, "a", value);
  napi_get_named_property(env, object, "a", &value);
  napi_get_value_int32(env, value, &got);
  napi_has_named_property(env, object, "a", &b);
  napi_create_string_utf8(env, "a", 1, &key);
  napi_has_own_property(env, object, key, &b2);
  printf("p3 object set=%d get=%d has=%d own=%d", (int)set, (int)got, (int)b, (int)b2);
  {
    bool deleted = false;
    napi_delete_property(env, object, key, &deleted);
    napi_has_own_property(env, object, key, &b);
    printf(" delete=%d after=%d\n", (int)deleted, (int)b);
  }

  napi_create_array_with_length(env, 3, &array);
  napi_get_array_length(env, array, &length);
  napi_is_array(env, array, &b);
  napi_create_int32(env, 7, &value);
  napi_set_element(env, array, 0, value);
  napi_get_element(env, array, 0, &value);
  got = 0;
  napi_get_value_int32(env, value, &got);
  napi_has_element(env, array, 2, &b2);
  printf("p3 array len=%u is=%d first=%d hole=%d", length, (int)b, (int)got, (int)b2);
  {
    bool deleted = false;
    napi_has_element(env, array, 0, &b);
    napi_delete_element(env, array, 0, &deleted);
    napi_has_element(env, array, 0, &b2);
    printf(" had=%d del=%d gone=%d\n", (int)b, (int)deleted, (int)b2);
  }

  {
    /* An array's length through the generic property reads. */
    napi_value length_key = NULL, length_value = NULL;
    int32_t by_property = 0, by_name = 0;
    napi_create_string_utf8(env, "length", 6, &length_key);
    napi_get_property(env, array, length_key, &length_value);
    napi_get_value_int32(env, length_value, &by_property);
    napi_get_named_property(env, array, "length", &length_value);
    napi_get_value_int32(env, length_value, &by_name);
    printf("p3 length by_property=%d by_name=%d\n", (int)by_property, (int)by_name);
  }

  {
    /* A numeric key converts through ToPropertyKey. */
    napi_value numeric = NULL, key42 = NULL, value7 = NULL, got7 = NULL;
    bool has = false, deleted = false;
    double number = 0;
    napi_create_object(env, &numeric);
    napi_create_int32(env, 42, &key42);
    napi_create_int32(env, 7, &value7);
    napi_status ns = napi_set_property(env, numeric, key42, value7);
    napi_status ng = napi_get_property(env, numeric, key42, &got7);
    napi_get_value_double(env, got7, &number);
    napi_has_property(env, numeric, key42, &has);
    napi_delete_property(env, numeric, key42, &deleted);
    printf("p3 numeric set=%d get=%d value=%.0f has=%d del=%d\n", (int)ns, (int)ng, number, (int)has,
           (int)deleted);
  }

  {
    /* A refused write is a successful no-op. */
    napi_create_object(env, &object);
    napi_create_int32(env, 1, &value);
    napi_set_named_property(env, object, "k", value);
    napi_object_freeze(env, object);
    napi_create_int32(env, 2, &value);
    napi_status refused = napi_set_named_property(env, object, "k", value);
    napi_get_named_property(env, object, "k", &value);
    got = 0;
    napi_get_value_int32(env, value, &got);
    printf("p3 refused_write status=%d kept=%d\n", (int)refused, (int)got);
  }

  {
    /* A non-configurable symbol property refuses deletion; the refusal is
     * status success with false. */
    napi_value symbol = NULL, held = NULL;
    napi_property_descriptor descriptor;
    bool deleted = false, present = false;
    napi_create_object(env, &object);
    napi_create_symbol(env, NULL, &symbol);
    napi_create_int32(env, 3, &held);
    descriptor = (napi_property_descriptor){NULL, symbol, NULL, NULL, NULL, held, 0, NULL};
    napi_define_properties(env, object, 1, &descriptor);
    napi_status ds = napi_delete_property(env, object, symbol, &deleted);
    napi_has_property(env, object, symbol, &present);
    printf("p3 symbol_delete status=%d deleted=%d present=%d\n", (int)ds, (int)deleted, (int)present);
  }

  {
    napi_value names = NULL;
    napi_create_object(env, &object);
    napi_create_int32(env, 1, &value);
    napi_set_named_property(env, object, "x", value);
    napi_create_int32(env, 2, &value);
    napi_set_named_property(env, object, "y", value);
    napi_get_property_names(env, object, &names);
    napi_get_array_length(env, names, &length);
    printf("p3 names count=%u\n", length);
  }

  {
    napi_property_descriptor descriptors[2];
    napi_value names = NULL;
    napi_create_object(env, &object);
    napi_create_int32(env, 5, &value);
    descriptors[0] = (napi_property_descriptor){ "visible", NULL, NULL, NULL, NULL, value, 6, NULL };
    napi_create_int32(env, 6, &value);
    descriptors[1] = (napi_property_descriptor){ "hidden", NULL, NULL, NULL, NULL, value, 0, NULL };
    napi_status defined = napi_define_properties(env, object, 2, descriptors);
    napi_get_all_property_names(env, object, 1, 2, 1, &names);
    napi_get_array_length(env, names, &length);
    napi_get_all_property_names(env, object, 1, 0, 1, &names);
    uint32_t all = 0;
    napi_get_array_length(env, names, &all);
    printf("p3 define status=%d enumerable=%u all=%u\n", (int)defined, length, all);
  }

  {
    napi_value prototype = NULL;
    napi_create_array(env, &array);
    napi_get_prototype(env, array, &prototype);
    napi_typeof(env, prototype, &type);
    napi_get_prototype(env, object, &prototype);
    napi_valuetype object_type = napi_undefined;
    napi_typeof(env, prototype, &object_type);
    printf("p3 prototype array=%d object=%d\n", (int)type, (int)object_type);
  }

  {
    napi_create_object(env, &object);
    napi_create_int32(env, 1, &value);
    napi_set_named_property(env, object, "k", value);
    napi_object_freeze(env, object);
    napi_create_int32(env, 2, &value);
    napi_set_named_property(env, object, "k", value);
    napi_get_named_property(env, object, "k", &value);
    got = 0;
    napi_get_value_int32(env, value, &got);
    printf("p3 freeze kept=%d", (int)got);
    napi_create_object(env, &object);
    napi_create_int32(env, 1, &value);
    napi_set_named_property(env, object, "k", value);
    napi_object_seal(env, object);
    napi_create_string_utf8(env, "k", 1, &key);
    {
      bool deleted = false;
      napi_delete_property(env, object, key, &deleted);
      napi_has_own_property(env, object, key, &b);
      printf(" seal_del=%d still=%d\n", (int)deleted, (int)b);
    }
  }

  {
    napi_create_bigint_int64(env, 7, &value);
    napi_coerce_to_object(env, value, &object);
    napi_typeof(env, object, &type);
    napi_create_symbol(env, NULL, &value);
    napi_coerce_to_object(env, value, &object);
    napi_valuetype symbol_type = napi_undefined;
    napi_typeof(env, object, &symbol_type);
    printf("p3 boxed bigint=%d symbol=%d\n", (int)type, (int)symbol_type);
  }
  fflush(stdout);
}

static void run_primitive_checks(napi_env env) {
  napi_value value = NULL, other = NULL;
  napi_valuetype type = napi_undefined;
  double d = 0;
  int32_t i32 = 0;
  uint32_t u32 = 0;
  int64_t i64 = 0;
  bool b = false;
  size_t len = 0;
  char utf8[64];
  char16_t utf16[64];
  char latin1[64];

  printf("p2 types");
  napi_get_undefined(env, &value);
  napi_typeof(env, value, &type);
  printf(" undef=%d", (int)type);
  napi_get_null(env, &value);
  napi_typeof(env, value, &type);
  printf(" null=%d", (int)type);
  napi_get_boolean(env, true, &value);
  napi_typeof(env, value, &type);
  napi_get_value_bool(env, value, &b);
  printf(" bool=%d/%d", (int)type, (int)b);
  napi_get_global(env, &value);
  napi_typeof(env, value, &type);
  napi_strict_equals(env, value, value, &b);
  printf(" global=%d/%d\n", (int)type, (int)b);

  napi_create_double(env, 42.5, &value);
  napi_get_value_double(env, value, &d);
  napi_create_int32(env, -5, &other);
  napi_get_value_int32(env, other, &i32);
  napi_create_uint32(env, 4294967295u, &other);
  napi_get_value_uint32(env, other, &u32);
  napi_create_int64(env, -9007199254740991LL, &other);
  napi_get_value_int64(env, other, &i64);
  printf("p2 numbers d=%.1f i32=%d u32=%u i64=%lld\n", d, (int)i32, u32, (long long)i64);

  {
    napi_value text = NULL;
    napi_create_string_utf8(env, "x", 1, &text);
    napi_status num_of_text = napi_get_value_double(env, text, &d);
    napi_status bool_of_text = napi_get_value_bool(env, text, &b);
    printf("p2 wrong_kinds num=%d bool=%d\n", (int)num_of_text, (int)bool_of_text);
  }

  napi_create_string_utf8(env, "h\xc3\xa9llo", 6, &value);
  napi_get_value_string_utf8(env, value, utf8, sizeof utf8, &len);
  printf("p2 utf8 bytes=%zu text=%s", len, utf8);
  napi_get_value_string_utf16(env, value, utf16, 64, &len);
  printf(" units=%zu", len);
  napi_get_value_string_latin1(env, value, latin1, sizeof latin1, &len);
  printf(" latin1bytes=%zu", len);
  napi_get_value_string_utf8(env, value, utf8, 4, &len);
  printf(" trunc=%zu/%s\n", len, utf8);

  {
    const char16_t pair[3] = {0xD83D, 0xDE00, 0};
    napi_create_string_utf16(env, pair, 2, &value);
    napi_get_value_string_utf8(env, value, utf8, sizeof utf8, &len);
    printf("p2 utf16_pair bytes=%zu value=%s\n", len, utf8);
  }
  {
    const char latin[4] = {'c', 'a', 'f', (char)0xE9};
    napi_create_string_latin1(env, latin, 4, &value);
    napi_get_value_string_utf8(env, value, utf8, sizeof utf8, &len);
    printf("p2 latin1 bytes=%zu value=%s\n", len, utf8);
  }

  napi_create_symbol(env, NULL, &value);
  napi_typeof(env, value, &type);
  node_api_symbol_for(env, "fixture", 7, &other);
  napi_strict_equals(env, value, other, &b);
  napi_value same = NULL;
  node_api_symbol_for(env, "fixture", 7, &same);
  bool same_b = false;
  napi_strict_equals(env, other, same, &same_b);
  printf("p2 symbol type=%d distinct=%d interned=%d\n", (int)type, (int)b, (int)same_b);

  {
    napi_create_bigint_int64(env, -42, &value);
    bool lossless = false;
    napi_get_value_bigint_int64(env, value, &i64, &lossless);
    printf("p2 bigint_i64 value=%lld lossless=%d", (long long)i64, (int)lossless);
    napi_create_bigint_uint64(env, 18446744073709551615ULL, &value);
    uint64_t u64 = 0;
    napi_get_value_bigint_uint64(env, value, &u64, &lossless);
    printf(" u64=%llu lossless=%d", (unsigned long long)u64, (int)lossless);
    napi_get_value_bigint_int64(env, value, &i64, &lossless);
    printf(" i64ofmax=%lld lossless=%d\n", (long long)i64, (int)lossless);
  }
  {
    const uint64_t words[2] = {0x0123456789abcdefULL, 0xfedcba9876543210ULL};
    napi_value big = NULL;
    napi_create_bigint_words(env, 0, 2, words, &big);
    size_t count = 0;
    int sign = 9;
    napi_get_value_bigint_words(env, big, NULL, &count, NULL);
    uint64_t out[4] = {0, 0, 0, 0};
    size_t out_count = 4;
    napi_get_value_bigint_words(env, big, &sign, &out_count, out);
    printf("p2 bigint_words count=%zu sign=%d w0=%016llx w1=%016llx\n", count, sign,
           (unsigned long long)out[0], (unsigned long long)out[1]);
    napi_create_bigint_words(env, 1, 2, words, &big);
    out_count = 4;
    napi_get_value_bigint_words(env, big, &sign, &out_count, out);
    printf("p2 bigint_negative sign=%d w0=%016llx w1=%016llx\n", sign,
           (unsigned long long)out[0], (unsigned long long)out[1]);
  }

  {
    napi_create_date(env, 1700000000123.0, &value);
    napi_is_date(env, value, &b);
    napi_get_date_value(env, value, &d);
    printf("p2 date is=%d ms=%.0f", (int)b, d);
    napi_create_date(env, 0.0 / 0.0, &value);
    napi_get_date_value(env, value, &d);
    printf(" invalid_nan=%d\n", d != d);
  }

  {
    napi_create_double(env, 0, &value);
    napi_coerce_to_bool(env, value, &other);
    napi_get_value_bool(env, other, &b);
    printf("p2 coerce zero_bool=%d", (int)b);
    napi_create_string_utf8(env, "42", 2, &value);
    napi_coerce_to_number(env, value, &other);
    napi_get_value_double(env, other, &d);
    printf(" str_num=%.0f", d);
    napi_create_double(env, 42, &value);
    napi_coerce_to_string(env, value, &other);
    napi_get_value_string_utf8(env, other, utf8, sizeof utf8, &len);
    printf(" num_str=%s", utf8);
    napi_create_double(env, 7, &value);
    napi_coerce_to_object(env, value, &other);
    napi_typeof(env, other, &type);
    printf(" num_obj=%d\n", (int)type);
  }
  fflush(stdout);
}

/* The conversion edges Node's own APIs answer with exact values: int64 of
 * infinities, the low byte of each UTF-16 unit in Latin-1, a code-unit
 * prefix that ends on the high half of a surrogate pair, and an invalid
 * UTF-8 sequence's maximal-subpart replacement. (The statuses a throwing
 * coercion reports need the exception APIs and are covered with them.) */
static void run_edge_checks(napi_env env) {
  napi_value value = NULL;

  {
    const double numbers[5] = {1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0, 1e300, -1e300};
    printf("p2b int64");
    for (size_t i = 0; i < 5; i++) {
      int64_t out = 12345;
      napi_create_double(env, numbers[i], &value);
      napi_get_value_int64(env, value, &out);
      printf(" %lld", (long long)out);
    }
    printf("\n");
  }

  {
    char16_t text[2] = {0x0100, 0x1234};
    char buf[8];
    size_t copied = 0;
    napi_create_string_utf16(env, text, 2, &value);
    napi_get_value_string_latin1(env, value, buf, sizeof buf, &copied);
    printf("p2b latin1 copied=%zu bytes=", copied);
    for (size_t i = 0; i < copied; i++) printf("%02x", (unsigned char)buf[i]);
    printf("\n");
  }

  {
    char16_t text[3] = {0x0061, 0xD83D, 0xDE00};
    char16_t buf[3] = {0, 0, 0};
    size_t copied = 0;
    napi_create_string_utf16(env, text, 3, &value);
    napi_get_value_string_utf16(env, value, buf, 3, &copied);
    printf("p2b utf16 copied=%zu u0=%04x u1=%04x\n", copied, (unsigned)buf[0], (unsigned)buf[1]);
  }

  /* Malformed UTF-8, the shapes a maximal-subpart decoder tells apart from one
   * that consumes a whole truncated run: a truncated lead-and-continuation run,
   * a truncated run that ends in a valid character, a valid prefix followed by
   * a stray continuation, an invalid subsequence followed by a valid character,
   * an overlong form, a surrogate, a code point above U+10FFFF, an explicit
   * length that cuts a valid sequence short, and a lead byte above 0xF4,
   * which starts no sequence at all.
   * U+FFFD is 0xFFFD in the code units printed here. Node is the oracle: the
   * compiled program must print the same units, and node_api_symbol_for must
   * register the key its own string decode names. */
  {
    static const unsigned char auto_tail[] = {'a', 'b', 'c', 0xE0, 0xA0, 0};
    static const unsigned char two_byte_short[] = {0xC2, 0xA9};
    const struct {
      const char *bytes;
      size_t length;
    } cases[] = {{"\x80", 1},
                 {"\xC0\x80", 2},
                 {"\xE0\x80\x80", 3},
                 {"\xE0\xA0", 2},
                 {"\xF0\x90\x80", 3},
                 {"\xF0\x90\x41", 3},
                 {"\xE0\xA0\x41", 3},
                 {"\xE0\x41", 2},
                 {"\xED\xA0\x80", 3},
                 {"\xF4\x90\x80\x80", 4},
                 {"\xE1\x80\x41", 3},
                 {"\xF0\x9F\x41\x41", 4},
                 {"\x80\x80", 2},
                 {"\xFE\xFF", 2},
                 {"\xF0\x80\x80\x80", 4},
                 {"\xE0\xA0\x80\x80", 4},
                 {"\xE1\x80\xC2\xA9", 4},
                 {"\xF0\x9F\x92\xA9\x80\x41", 6},
                 {"\xE0\x9F\x80", 3},
                 {"\xF0\x8F\xBF\xBF", 4},
                 {"\xC1\xBF\x41", 3},
                 {(const char *)auto_tail, (size_t)-1},
                 {(const char *)two_byte_short, 1},
                 {"\xF5\x82\x84", 3},
                 {"\xF5\x82\x41", 3},
                 {"\xF5", 1},
                 {"\xF7\x82\x84", 3}};
    for (size_t c = 0; c < sizeof cases / sizeof cases[0]; c++) {
      char16_t units[8] = {0};
      size_t copied = 0;
      /* The label is the case's own bytes, so the expectations in the test
       * name inputs and adding a case never shifts them. */
      char label[2 * 16 + 1] = {0};
      size_t label_len = cases[c].length == (size_t)-1 ? strlen(cases[c].bytes) : cases[c].length;
      for (size_t i = 0; i < label_len && label_len <= 16; i++) {
        snprintf(label + 2 * i, sizeof label - 2 * i, "%02x", (unsigned)(unsigned char)cases[c].bytes[i]);
      }
      napi_create_string_utf8(env, cases[c].bytes, cases[c].length, &value);
      napi_get_value_string_utf16(env, value, units, 8, &copied);
      printf("p2b utf8[%s] units=%zu", label, copied);
      for (size_t i = 0; i < copied; i++) printf(" %04x", (unsigned)units[i]);
      /* The symbol registry key must be the string's own decode: rebuild the
       * string from the units just read, register that spelling, and compare
       * the two symbols. */
      napi_value expected = NULL;
      napi_value symbol = NULL;
      napi_value expected_symbol = NULL;
      char utf8[32];
      size_t utf8_len = 0;
      bool same = false;
      node_api_symbol_for(env, cases[c].bytes, cases[c].length, &symbol);
      napi_create_string_utf16(env, units, copied, &expected);
      napi_get_value_string_utf8(env, expected, utf8, sizeof utf8, &utf8_len);
      node_api_symbol_for(env, utf8, utf8_len, &expected_symbol);
      napi_strict_equals(env, symbol, expected_symbol, &same);
      printf(" symbol_same=%d\n", (int)same);
    }
  }

  /* A second byte outside the lead's narrowed range invalidates the lead
   * alone: E0 takes A0..BF, ED takes 80..9F and F4 takes 80..8F, so a byte
   * outside those ranges leaves each continuation byte to be replaced on its
   * own. The label differs from the table above because these cases are a
   * second set, not more of the same one. */
  {
    const struct {
      const char *bytes;
      size_t length;
    } cases[] = {{"\xE2\x82", 2},
                 {"\xE2\x28\xA1", 3},
                 {"\xF0\x9F\x98", 3},
                 {"\xED\xA0\x41", 3},
                 {"\xE0\x80\x41", 3},
                 {"\xF4\x90\x41", 3}};
    for (size_t c = 0; c < 6; c++) {
      char16_t units[8] = {0};
      size_t copied = 0;
      napi_create_string_utf8(env, cases[c].bytes, cases[c].length, &value);
      napi_get_value_string_utf16(env, value, units, 8, &copied);
      printf("p2c utf8[%zu] units=%zu", c, copied);
      for (size_t i = 0; i < copied; i++) printf(" %04x", (unsigned)units[i]);
      printf("\n");
    }
  }

  fflush(stdout);
}

/* The statuses a coercion that throws reports: Node answers the type's
 * own status with the user's exception left pending. */
static void run_exception_checks(napi_env env) {
  napi_value value = NULL, other = NULL, ignored = NULL;
  bool pending = false;
  napi_get_null(env, &value);
  napi_status null_status = napi_coerce_to_object(env, value, &other);
  napi_is_exception_pending(env, &pending);
  printf("p4 coerce_null status=%d pending=%d\n", (int)null_status, (int)pending);
  if (pending) napi_get_and_clear_last_exception(env, &ignored);
  napi_get_undefined(env, &value);
  napi_status undef_status = napi_coerce_to_object(env, value, &other);
  napi_is_exception_pending(env, &pending);
  printf("p4 coerce_undefined status=%d pending=%d\n", (int)undef_status, (int)pending);
  if (pending) napi_get_and_clear_last_exception(env, &ignored);
  napi_create_symbol(env, NULL, &value);
  napi_status number_status = napi_coerce_to_number(env, value, &other);
  napi_is_exception_pending(env, &pending);
  printf("p4 coerce_number status=%d pending=%d\n", (int)number_status, (int)pending);
  if (pending) napi_get_and_clear_last_exception(env, &ignored);
  napi_status string_status = napi_coerce_to_string(env, value, &other);
  napi_is_exception_pending(env, &pending);
  printf("p4 coerce_string status=%d pending=%d\n", (int)string_status, (int)pending);
  if (pending) napi_get_and_clear_last_exception(env, &ignored);
  fflush(stdout);
}

NAPI_FIXTURE_EXPORT int32_t node_api_module_get_api_version_v1(void);
/* The property walk's key set. The driver hands this addon `chain`, a plain
 * object two empty prototypes deep, and `tailed`, an array whose prototype is
 * not Array.prototype; every key the walk sees is added here, so both sides
 * build the same shape with the same calls.
 *
 * Node's key collection marks a key seen when it reaches the level that owns
 * it, before the filter decides whether to list it: an own hidden `shadow`
 * hides the inherited enumerable one, an index key keeps its string spelling
 * for that comparison while it is listed as a number, and symbols are
 * compared by identity. An element read sees the array's own and inherited
 * indices, and `index in array` answers the same. */
static void print_name_list(napi_env env, const char *label, napi_value names) {
  uint32_t count = 0;
  napi_get_array_length(env, names, &count);
  printf("p3 names %s count=%u [", label, count);
  for (uint32_t i = 0; i < count; i++) {
    napi_value item = NULL;
    napi_valuetype type = napi_undefined;
    napi_get_element(env, names, i, &item);
    napi_typeof(env, item, &type);
    if (i > 0) printf(",");
    if (type == napi_string) {
      char buf[64];
      size_t written = 0;
      buf[0] = '\0';
      napi_get_value_string_utf8(env, item, buf, sizeof buf, &written);
      printf("%s", buf);
    } else if (type == napi_number) {
      double number = 0;
      napi_get_value_double(env, item, &number);
      printf("#%g", number);
    } else {
      printf("@%d", (int)type);
    }
  }
  printf("]\n");
}

static void print_names(napi_env env, const char *label, napi_value object, int mode, int filter,
                        int conversion) {
  napi_value names = NULL;
  napi_status status = napi_get_all_property_names(env, object, mode, filter, conversion, &names);
  /* A failing call prints its status: the lane compares both sides, and no
   * side answers a status for these shapes. */
  if (status != napi_ok || names == NULL) {
    printf("p3 names %s status=%d\n", label, (int)status);
    return;
  }
  print_name_list(env, label, names);
}

static void run_property_walk_checks(napi_env env, napi_value exports) {
  napi_value chain = NULL, tailed = NULL, level = NULL, deepest = NULL, array_proto = NULL;
  napi_value symbol = NULL, description = NULL, value = NULL;
  napi_get_named_property(env, exports, "chain", &chain);
  napi_get_named_property(env, exports, "tailed", &tailed);
  napi_get_prototype(env, chain, &level);
  napi_get_prototype(env, level, &deepest);
  napi_get_prototype(env, tailed, &array_proto);
  napi_create_string_utf8(env, "walk", 4, &description);
  napi_create_symbol(env, description, &symbol);

  napi_create_string_utf8(env, "d", 1, &value);
  napi_set_named_property(env, deepest, "deep", value);
  /* The inherited level repeats the object's index, its symbol and the
   * spelling of its hidden key. */
  napi_create_string_utf8(env, "inherited-shadow", 16, &value);
  napi_set_named_property(env, level, "shadow", value);
  napi_create_string_utf8(env, "inherited-zero", 14, &value);
  napi_set_element(env, level, 0, value);
  napi_create_string_utf8(env, "inherited-sym", 13, &value);
  napi_set_property(env, level, symbol, value);
  napi_create_string_utf8(env, "own-a", 5, &value);
  napi_set_named_property(env, chain, "a", value);
  napi_create_string_utf8(env, "own-zero", 8, &value);
  napi_set_element(env, chain, 0, value);
  napi_create_string_utf8(env, "own-sym", 7, &value);
  napi_set_property(env, chain, symbol, value);
  {
    napi_value hidden = NULL;
    napi_property_descriptor descriptor;
    napi_create_string_utf8(env, "own-hidden", 10, &hidden);
    descriptor = (napi_property_descriptor){ "shadow", NULL, NULL, NULL, NULL, hidden, 0, NULL };
    napi_define_properties(env, chain, 1, &descriptor);
  }
  /* The array's prototype holds one index it also holds itself and one past
   * the array's own end. */
  napi_create_string_utf8(env, "proto-zero", 10, &value);
  napi_set_element(env, array_proto, 0, value);
  napi_create_string_utf8(env, "proto-two", 9, &value);
  napi_set_element(env, array_proto, 2, value);

  print_names(env, "own_all", chain, 1, 0, 0);
  print_names(env, "own_enum", chain, 1, 2, 0);
  print_names(env, "own_all_strings", chain, 1, 0, 1);
  print_names(env, "proto_enum", chain, 0, 2, 0);
  print_names(env, "proto_enum_strings", chain, 0, 2, 1);
  print_names(env, "proto_enum_symbols", chain, 0, 2 | 8, 0);
  print_names(env, "proto_enum_nostrings", chain, 0, 2 | 16, 0);
  {
    static const uint32_t indices[4] = {0, 1, 2, 3};
    for (size_t i = 0; i < 4; i++) {
      bool present = false;
      napi_has_element(env, tailed, indices[i], &present);
      printf("p3 names has %u present=%d\n", indices[i], (int)present);
    }
  }
  {
    napi_value element = NULL;
    napi_valuetype type = napi_undefined;
    napi_get_element(env, tailed, 2, &element);
    napi_typeof(env, element, &type);
    printf("p3 names element 2 type=%d\n", (int)type);
  }
  print_names(env, "array_proto_enum", tailed, 0, 2, 0);
  {
    /* A wide object's names: the walk marks every key it meets, so the
     * prototype level costs one lookup per key instead of a rescan of the
     * output. The closer level's keys come first, the shadowed name is
     * skipped, and the prototype's own name comes last. */
    napi_value wide = NULL, names = NULL, first = NULL, last = NULL;
    char first_text[16] = "";
    char last_text[16] = "";
    size_t written = 0;
    uint32_t count = 0, own = 0;
    napi_get_named_property(env, exports, "wide", &wide);
    napi_get_all_property_names(env, wide, 0, 2, 1, &names);
    napi_get_array_length(env, names, &count);
    napi_get_element(env, names, 0, &first);
    napi_get_value_string_utf8(env, first, first_text, sizeof first_text, &written);
    napi_get_element(env, names, count - 1, &last);
    napi_get_value_string_utf8(env, last, last_text, sizeof last_text, &written);
    napi_get_all_property_names(env, wide, 1, 0, 1, &names);
    napi_get_array_length(env, names, &own);
    printf("p3 wide_names count=%u first=%s last=%s own=%u\n", count, first_text, last_text, own);
  }
}

typedef struct napi_async_work__ *p8_async_work;
typedef struct napi_async_context__ *p8_async_ctx;
typedef struct napi_callback_scope__ *p8_cb_scope;
typedef struct napi_threadsafe_function__ *p8_tsfn;
typedef void (*p8_exec_cb)(napi_env env, void *data);
typedef void (*p8_comp_cb)(napi_env env, napi_status status, void *data);
typedef void (*p8_call_js_cb)(napi_env env, napi_value js_cb, void *ctx, void *data);
typedef void (*p8_finalize_cb)(napi_env env, void *data, void *hint);

extern napi_status napi_async_init(napi_env env, napi_value res, napi_value name,
                                   p8_async_ctx *result);
extern napi_status napi_async_destroy(napi_env env, p8_async_ctx ctx);
extern napi_status napi_open_callback_scope(napi_env env, napi_value res, p8_async_ctx ctx,
                                            p8_cb_scope *result);
extern napi_status napi_close_callback_scope(napi_env env, p8_cb_scope scope);
extern napi_status napi_make_callback(napi_env env, p8_async_ctx ctx, napi_value recv,
                                      napi_value func, size_t argc, const napi_value *argv,
                                      napi_value *result);
extern napi_status napi_create_async_work(napi_env env, napi_value res, napi_value name,
                                          p8_exec_cb execute, p8_comp_cb complete, void *data,
                                          p8_async_work *result);
extern napi_status napi_delete_async_work(napi_env env, p8_async_work work);
extern napi_status napi_queue_async_work(napi_env env, p8_async_work work);
extern napi_status napi_create_threadsafe_function(
    napi_env env, napi_value func, napi_value res, napi_value name, size_t max_q, size_t threads,
    void *fin_data, p8_finalize_cb fin_cb, void *ctx, p8_call_js_cb call_js, p8_tsfn *result);
extern napi_status napi_get_threadsafe_function_context(p8_tsfn func, void **result);
extern napi_status napi_call_threadsafe_function(p8_tsfn func, void *data, int mode);
extern napi_status napi_acquire_threadsafe_function(p8_tsfn func);
extern napi_status napi_release_threadsafe_function(p8_tsfn func, int mode);
extern napi_status napi_ref_threadsafe_function(napi_env env, p8_tsfn func);
extern napi_status napi_unref_threadsafe_function(napi_env env, p8_tsfn func);

typedef struct {
  p8_async_work work;
  p8_tsfn tsfn;
  int input;
  int output;
} P8Job;

static void p8_tsfn_call_js(napi_env env, napi_value js_cb, void *ctx, void *data) {
  (void)env;
  (void)js_cb;
  int *ctx_val = (int *)ctx;
  int val = (int)(intptr_t)data;
  printf("p8 tsfn_js ctx=%d val=%d\n", *ctx_val, val);
  fflush(stdout);
}

static void p8_tsfn_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p8 tsfn_fin\n");
  fflush(stdout);
}

static void p8_work_execute(napi_env env, void *data) {
  (void)env;
  P8Job *job = (P8Job *)data;
  job->output = job->input * 3;
}

static void p8_work_complete(napi_env env, napi_status status, void *data) {
  P8Job *job = (P8Job *)data;
  printf("p8 work status=%d out=%d\n", (int)status, job->output);
  fflush(stdout);
  napi_call_threadsafe_function(job->tsfn, (void *)(intptr_t)77, 1);
  napi_release_threadsafe_function(job->tsfn, 0);
  napi_delete_async_work(env, job->work);
  free(job);
}

static napi_value p8_echo(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg = NULL;
  napi_get_cb_info(env, info, &argc, &arg, NULL, NULL);
  return arg;
}

static napi_value p7_ctor(napi_env env, napi_callback_info info) {
  extern napi_status napi_get_new_target(napi_env env, napi_callback_info cbinfo,
                                         napi_value *result);
  napi_value nt = NULL, self = NULL, arg = NULL;
  size_t argc = 1;
  napi_get_cb_info(env, info, &argc, &arg, &self, NULL);
  napi_get_new_target(env, info, &nt);
  napi_value flag = NULL;
  napi_get_boolean(env, nt != NULL, &flag);
  napi_set_named_property(env, self, "hasNewTarget", flag);
  if (argc >= 1) napi_set_named_property(env, self, "v", arg);
  return self;
}

static napi_value p7_get_v(napi_env env, napi_callback_info info) {
  napi_value self = NULL, v = NULL;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  napi_get_named_property(env, self, "v", &v);
  return v;
}

static void p7_cleanup_noop(void *arg) { (void)arg; }
static void p7_ext_str_fin(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  if (hint != NULL) (*(int *)hint)++;
}

static void p5_noop_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 8; }

/* A marker the loader tests read: this runs only when the shared object is
 * opened, so its absence proves a load stopped before the platform loader. */
NAPI_FIXTURE_CTOR static void addon_fixture_opened(void) {
  printf("addon opened\n");
  fflush(stdout);
}

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  uint32_t api = 0;
  napi_status api_status = napi_get_version(env, &api);
  const napi_node_version *node = NULL;
  napi_status node_status = napi_get_node_version(env, &node);
  printf("versions status=%d/%d napi=%u node=%u.%u.%u release=%s\n", (int)api_status,
         (int)node_status, api, node ? node->major : 0, node ? node->minor : 0,
         node ? node->patch : 0, node && node->release ? node->release : "(null)");

  napi_handle_scope scope = NULL;
  printf("handle_scope open=%d close=%d\n", (int)napi_open_handle_scope(env, &scope),
         (int)napi_close_handle_scope(env, scope));

  napi_escapable_handle_scope escapable = NULL;
  napi_value escaped = NULL;
  napi_status open_status = napi_open_escapable_handle_scope(env, &escapable);
  napi_status escape_status = napi_escape_handle(env, escapable, exports, &escaped);
  napi_status twice_status = napi_escape_handle(env, escapable, exports, &escaped);
  napi_status close_status = napi_close_escapable_handle_scope(env, escapable);
  printf("escapable open=%d escape=%d twice=%d close=%d\n", (int)open_status,
         (int)escape_status, (int)twice_status, (int)close_status);

  /* A failing entry records its status and message for the next query. */
  napi_status bad = napi_get_version(env, NULL);
  const napi_extended_error_info *info = NULL;
  napi_status info_status = napi_get_last_error_info(env, &info);
  printf("last_error status=%d/%d code=%d message=%s\n", (int)bad, (int)info_status,
         info ? (int)info->error_code : -1,
         info && info->error_message ? info->error_message : "(null)");

  /* Node invokes napi_register_module_v1 with the throwing module.filename
   * getter's V8 exception still pending on the isolate; any NAPI_PREAMBLE call
   * in the checks below would catch and clear it before process.dlopen can
   * rethrow it. In filename mode, return here so the oracle propagates that
   * error (the compiled runtime never opens the shared object at all). */
  const char *mode = getenv("NAPI_MODE");
  if (mode != NULL && strcmp(mode, "filename") == 0) {
    fflush(stdout);
    return exports;
  }

  run_primitive_checks(env);
  run_edge_checks(env);
  run_object_checks(env);
  run_property_walk_checks(env, exports);

  {
    /* A sealed receiver still runs its prototype's accessor setter. */
    napi_value sealed = NULL, value = NULL, read_value = NULL;
    int32_t got = -1;
    napi_get_named_property(env, exports, "sealed", &sealed);
    napi_create_int32(env, 5, &value);
    napi_status st = napi_set_named_property(env, sealed, "hook", value);
    napi_get_named_property(env, sealed, "hook", &read_value);
    napi_get_value_int32(env, read_value, &got);
    printf("p3 sealed_setter status=%d got=%d\n", (int)st, (int)got);
  }

  {
    /* A write to an inherited read-only property is a successful no-op. */
    napi_value probe = NULL, value = NULL, read_value = NULL;
    int32_t got = -1;
    napi_get_named_property(env, exports, "probe", &probe);
    napi_create_int32(env, 7, &value);
    napi_status st = napi_set_named_property(env, probe, "ro", value);
    napi_get_named_property(env, probe, "ro", &read_value);
    napi_get_value_int32(env, read_value, &got);
    printf("p3 inherited_ro status=%d got=%d\n", (int)st, (int)got);
  }

  {
    /* The driver gives exports one own and one inherited enumerable key;
     * property names are for-in's keys. */
    napi_value names = NULL;
    uint32_t count = 0;
    napi_get_property_names(env, exports, &names);
    napi_get_array_length(env, names, &count);
    printf("p3 exports_names count=%u\n", count);
  }

  {
    /* All property names with prototypes on: the inherited array's indices
     * count, and reaching Object.prototype ends the walk without throwing. */
    napi_value names = NULL;
    uint32_t count = 0;
    napi_get_all_property_names(env, exports, 0, 2, 1, &names);
    napi_get_array_length(env, names, &count);
    printf("p3 all_names count=%u\n", count);
  }

  {
    /* A write to a getter-only own accessor is a successful no-op that keeps
     * the getter's answer. The driver defines the accessor before dlopen:
     * napi_define_properties takes a data property here. */
    napi_value five = NULL, read_value = NULL;
    int32_t got = -1;
    napi_create_int32(env, 5, &five);
    napi_status write = napi_set_named_property(env, exports, "only_get", five);
    napi_get_named_property(env, exports, "only_get", &read_value);
    napi_get_value_int32(env, read_value, &got);
    printf("p3 getter_only status=%d got=%d\n", (int)write, (int)got);
  }

  {
    /* Adding a name to a frozen object is a successful no-op. */
    napi_value object = NULL, value = NULL;
    bool present = false;
    napi_create_object(env, &object);
    napi_object_freeze(env, object);
    napi_create_int32(env, 1, &value);
    napi_status added = napi_set_named_property(env, object, "fresh", value);
    napi_has_named_property(env, object, "fresh", &present);
    printf("p3 frozen_add status=%d present=%d\n", (int)added, (int)present);
  }

  {
    /* A configurable symbol property on an array deletes, and the read after
     * it is undefined: the entry lives on the array's own symbol table, not on
     * its named-property table. */
    napi_value array = NULL, symbol = NULL, held = NULL, back = NULL;
    bool deleted = false, present = false;
    napi_valuetype type = napi_undefined;
    napi_create_array(env, &array);
    napi_create_symbol(env, NULL, &symbol);
    napi_create_int32(env, 1, &held);
    napi_set_property(env, array, symbol, held);
    napi_status ds = napi_delete_property(env, array, symbol, &deleted);
    napi_has_property(env, array, symbol, &present);
    napi_get_property(env, array, symbol, &back);
    napi_typeof(env, back, &type);
    printf("p3 symbol_array status=%d deleted=%d present=%d back=%d\n", (int)ds, (int)deleted,
           (int)present, (int)type);
  }

  {
    /* A non-configurable symbol property on an array keeps its entry: the
     * delete reports false and raises nothing. */
    napi_value array = NULL, symbol = NULL, held = NULL;
    napi_property_descriptor fixed = {NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL};
    bool deleted = true, present = false;
    napi_create_array(env, &array);
    napi_create_symbol(env, NULL, &symbol);
    napi_create_int32(env, 2, &held);
    fixed.name = symbol;
    fixed.value = held;
    napi_define_properties(env, array, 1, &fixed);
    napi_status ds = napi_delete_property(env, array, symbol, &deleted);
    napi_has_property(env, array, symbol, &present);
    printf("p3 symbol_array_fixed status=%d deleted=%d present=%d\n", (int)ds, (int)deleted,
           (int)present);
  }

  {
    /* A symbol property whose value is undefined is still present. */
    napi_value object = NULL, symbol = NULL, undef = NULL;
    bool present = false;
    napi_create_object(env, &object);
    napi_create_symbol(env, NULL, &symbol);
    napi_get_undefined(env, &undef);
    napi_set_property(env, object, symbol, undef);
    napi_has_property(env, object, symbol, &present);
    printf("p3 symbol_undefined present=%d\n", (int)present);
  }

  {
    /* The driver defines an accessor on module.exports before dlopen; this
     * write, during init, runs its setter. A write that releases the setter
     * before invoking it crashes here under ASan. */
    napi_value five = NULL;
    napi_create_int32(env, 5, &five);
    napi_status written = napi_set_named_property(env, exports, "acc", five);
    printf("p3 exports_accessor status=%d\n", (int)written);
  }

  run_exception_checks(env);
  install_callbacks(env, exports);

  /* ── PR 5: references, externals, wraps, finalizers and type tags ─── */
  {
    typedef struct napi_ref__ *napi_ref;
    typedef void (*napi_finalize)(napi_env env, void *finalize_data, void *finalize_hint);
    typedef struct {
      uint64_t lower;
      uint64_t upper;
    } napi_type_tag;
    extern napi_status napi_create_reference(napi_env env, napi_value value,
                                             uint32_t initial_refcount, napi_ref *result);
    extern napi_status napi_delete_reference(napi_env env, napi_ref ref);
    extern napi_status napi_reference_ref(napi_env env, napi_ref ref, uint32_t *result);
    extern napi_status napi_reference_unref(napi_env env, napi_ref ref, uint32_t *result);
    extern napi_status napi_get_reference_value(napi_env env, napi_ref ref, napi_value *result);
    extern napi_status napi_create_external(napi_env env, void *data, napi_finalize finalize_cb,
                                            void *finalize_hint, napi_value *result);
    extern napi_status napi_get_value_external(napi_env env, napi_value value, void **result);
    extern napi_status napi_wrap(napi_env env, napi_value js_object, void *native_object,
                                 napi_finalize finalize_cb, void *finalize_hint, napi_ref *result);
    extern napi_status napi_unwrap(napi_env env, napi_value js_object, void **result);
    extern napi_status napi_remove_wrap(napi_env env, napi_value js_object, void **result);
    extern napi_status napi_add_finalizer(napi_env env, napi_value js_object, void *finalize_data,
                                          napi_finalize finalize_cb, void *finalize_hint,
                                          napi_ref *result);
    extern napi_status napi_type_tag_object(napi_env env, napi_value value,
                                            const napi_type_tag *type_tag);
    extern napi_status napi_check_object_type_tag(napi_env env, napi_value value,
                                                  const napi_type_tag *type_tag, bool *result);

    /* External value: typeof == napi_external, round-trip payload pointer. */
    int ext_payload = 99;
    napi_value ext = NULL;
    napi_valuetype ext_type = napi_undefined;
    void *ext_out = NULL;
    napi_status s_ext = napi_create_external(env, &ext_payload, NULL, NULL, &ext);
    napi_typeof(env, ext, &ext_type);
    napi_status s_ext_get = napi_get_value_external(env, ext, &ext_out);
    napi_value num = NULL;
    napi_create_int32(env, 7, &num);
    void *bad_ext = NULL;
    napi_status s_ext_bad = napi_get_value_external(env, num, &bad_ext);
    printf("p5 external create=%d type=%d get=%d match=%d bad=%d\n", (int)s_ext, (int)ext_type,
           (int)s_ext_get, ext_out == &ext_payload ? 1 : 0, (int)s_ext_bad);

    /* References: strong refcount transitions, get_reference_value, unref at 0. */
    napi_value obj = NULL;
    napi_create_object(env, &obj);
    napi_ref ref = NULL;
    uint32_t rc1 = 99, rc2 = 99, rc3 = 99;
    napi_status s_rc = napi_create_reference(env, obj, 1, &ref);
    napi_status s_ref = napi_reference_ref(env, ref, &rc1);
    napi_status s_unref1 = napi_reference_unref(env, ref, &rc2);
    napi_value got = NULL;
    bool same = false;
    napi_get_reference_value(env, ref, &got);
    napi_strict_equals(env, obj, got, &same);
    napi_status s_unref2 = napi_reference_unref(env, ref, &rc3);
    napi_status s_unref0 = napi_reference_unref(env, ref, NULL);
    napi_status s_del = napi_delete_reference(env, ref);
    napi_ref prim_ref = NULL;
    napi_status s_prim = napi_create_reference(env, num, 1, &prim_ref);
    printf("p5 ref create=%d ref=%d(%u) u1=%d(%u) same=%d u2=%d(%u) u0=%d del=%d prim=%d\n",
           (int)s_rc, (int)s_ref, rc1, (int)s_unref1, rc2, same ? 1 : 0, (int)s_unref2, rc3,
           (int)s_unref0, (int)s_del, (int)s_prim);

    /* Wrap / unwrap / double-wrap / remove_wrap / add_finalizer. */
    int native_a = 123, native_b = 456;
    napi_value wrapped = NULL;
    napi_create_object(env, &wrapped);
    void *unwrapped = NULL;
    napi_status s_unw_empty = napi_unwrap(env, wrapped, &unwrapped);
    napi_ref wrap_ref = NULL;
    napi_status s_w_nullcb = napi_wrap(env, wrapped, &native_a, NULL, NULL, &wrap_ref);
    napi_status s_w1 = napi_wrap(env, wrapped, &native_a, p5_noop_finalize, NULL, &wrap_ref);
    napi_status s_w2 = napi_wrap(env, wrapped, &native_b, p5_noop_finalize, NULL, NULL);
    napi_status s_unw = napi_unwrap(env, wrapped, &unwrapped);
    void *removed = NULL;
    napi_status s_rem = napi_remove_wrap(env, wrapped, &removed);
    void *after_rem = NULL;
    napi_status s_unw_after = napi_unwrap(env, wrapped, &after_rem);
    napi_delete_reference(env, wrap_ref);
    napi_ref fin_ref = NULL;
    napi_status s_fin = napi_add_finalizer(env, wrapped, &native_b, p5_noop_finalize, NULL, &fin_ref);
    napi_delete_reference(env, fin_ref);
    printf("p5 wrap empty=%d nullcb=%d w1=%d w2=%d unw=%d(%d) rem=%d(%d) after=%d fin=%d\n",
           (int)s_unw_empty, (int)s_w_nullcb, (int)s_w1, (int)s_w2, (int)s_unw,
           unwrapped == &native_a ? 1 : 0, (int)s_rem, removed == &native_a ? 1 : 0,
           (int)s_unw_after, (int)s_fin);

    /* Type tags: tag, match, mismatch, double-tag error, untagged object, external. */
    napi_type_tag tag_a = {0x1111222233334444ULL, 0x5555666677778888ULL};
    napi_type_tag tag_b = {0x9999aaaabbbbccccULL, 0xddddeeeeffff0000ULL};
    napi_value tagged = NULL, untagged = NULL;
    napi_create_object(env, &tagged);
    napi_create_object(env, &untagged);
    bool m_a = false, m_b = true, m_un = true, m_ext = false;
    napi_status s_t1 = napi_type_tag_object(env, tagged, &tag_a);
    napi_status s_t2 = napi_type_tag_object(env, tagged, &tag_b);
    napi_check_object_type_tag(env, tagged, &tag_a, &m_a);
    napi_check_object_type_tag(env, tagged, &tag_b, &m_b);
    napi_check_object_type_tag(env, untagged, &tag_a, &m_un);
    napi_status s_te = napi_type_tag_object(env, ext, &tag_b);
    napi_check_object_type_tag(env, ext, &tag_b, &m_ext);
    printf("p5 tag t1=%d t2=%d ma=%d mb=%d mun=%d te=%d mext=%d\n", (int)s_t1, (int)s_t2,
           m_a ? 1 : 0, m_b ? 1 : 0, m_un ? 1 : 0, (int)s_te, m_ext ? 1 : 0);
  }

  /* ── PR 6: ArrayBuffer, SharedArrayBuffer, TypedArray, DataView, Buffer ── */
  {
    typedef enum {
      p6_int8_array,
      p6_uint8_array,
      p6_uint8_clamped_array,
      p6_int16_array,
      p6_uint16_array,
      p6_int32_array,
      p6_uint32_array,
      p6_float32_array,
      p6_float64_array,
      p6_bigint64_array,
      p6_biguint64_array,
      p6_float16_array,
    } p6_ta_type;
    typedef void (*p6_finalize)(napi_env env, void *data, void *hint);
    typedef void (*p6_noenv_finalize)(void *data, void *hint);
    extern napi_status napi_is_arraybuffer(napi_env env, napi_value value, bool *result);
    extern napi_status napi_create_arraybuffer(napi_env env, size_t byte_length, void **data,
                                               napi_value *result);
    extern napi_status napi_create_external_arraybuffer(napi_env env, void *external_data,
                                                        size_t byte_length, p6_finalize finalize_cb,
                                                        void *finalize_hint, napi_value *result);
    extern napi_status napi_get_arraybuffer_info(napi_env env, napi_value arraybuffer, void **data,
                                                 size_t *byte_length);
    extern napi_status napi_detach_arraybuffer(napi_env env, napi_value arraybuffer);
    extern napi_status napi_is_detached_arraybuffer(napi_env env, napi_value value, bool *result);
    extern napi_status napi_is_typedarray(napi_env env, napi_value value, bool *result);
    extern napi_status napi_create_typedarray(napi_env env, p6_ta_type type, size_t length,
                                              napi_value arraybuffer, size_t byte_offset,
                                              napi_value *result);
    extern napi_status napi_get_typedarray_info(napi_env env, napi_value typedarray,
                                                p6_ta_type *type, size_t *length, void **data,
                                                napi_value *arraybuffer, size_t *byte_offset);
    extern napi_status napi_is_dataview(napi_env env, napi_value value, bool *result);
    extern napi_status napi_create_dataview(napi_env env, size_t length, napi_value arraybuffer,
                                            size_t byte_offset, napi_value *result);
    extern napi_status napi_get_dataview_info(napi_env env, napi_value dataview, size_t *bytelength,
                                              void **data, napi_value *arraybuffer,
                                              size_t *byte_offset);
    extern napi_status napi_is_buffer(napi_env env, napi_value value, bool *result);
    extern napi_status napi_create_buffer(napi_env env, size_t length, void **data,
                                          napi_value *result);
    extern napi_status napi_create_external_buffer(napi_env env, size_t length, void *data,
                                                   p6_finalize finalize_cb, void *finalize_hint,
                                                   napi_value *result);
    extern napi_status napi_create_buffer_copy(napi_env env, size_t length, const void *data,
                                               void **result_data, napi_value *result);
    extern napi_status napi_get_buffer_info(napi_env env, napi_value value, void **data,
                                            size_t *length);
    extern napi_status node_api_create_buffer_from_arraybuffer(napi_env env, napi_value arraybuffer,
                                                               size_t byte_offset,
                                                               size_t byte_length,
                                                               napi_value *result);
    extern napi_status node_api_is_sharedarraybuffer(napi_env env, napi_value value, bool *result);
    extern napi_status node_api_create_sharedarraybuffer(napi_env env, size_t byte_length,
                                                         void **data, napi_value *result);
    extern napi_status node_api_create_external_sharedarraybuffer(
        napi_env env, void *external_data, size_t byte_length, p6_noenv_finalize finalize_cb,
        void *finalize_hint, napi_value *result);

    /* ArrayBuffer, TypedArray, DataView, Buffer over the same backing store. */
    void *ab_data = NULL;
    napi_value ab = NULL;
    napi_create_arraybuffer(env, 16, &ab_data, &ab);
    unsigned char *bytes = (unsigned char *)ab_data;
    for (int i = 0; i < 16; i++) bytes[i] = (unsigned char)(i + 1);
    bool is_ab = false, is_sab = true, det0 = true, det1 = false;
    void *info_data = NULL;
    size_t info_len = 0;
    napi_is_arraybuffer(env, ab, &is_ab);
    node_api_is_sharedarraybuffer(env, ab, &is_sab);
    napi_get_arraybuffer_info(env, ab, &info_data, &info_len);
    napi_is_detached_arraybuffer(env, ab, &det0);

    napi_value ta = NULL;
    napi_create_typedarray(env, p6_int32_array, 3, ab, 4, &ta);
    bool is_ta = false, is_dv_ta = true, is_buf_ta = true;
    p6_ta_type ta_type = p6_int8_array;
    size_t ta_len = 0, ta_off = 0;
    void *ta_data = NULL;
    napi_value ta_ab = NULL;
    napi_is_typedarray(env, ta, &is_ta);
    napi_is_dataview(env, ta, &is_dv_ta);
    napi_is_buffer(env, ta, &is_buf_ta);
    napi_get_typedarray_info(env, ta, &ta_type, &ta_len, &ta_data, &ta_ab, &ta_off);

    napi_value dv = NULL;
    napi_create_dataview(env, 6, ab, 2, &dv);
    bool is_dv = false, is_ta_dv = true;
    size_t dv_len = 0, dv_off = 0;
    void *dv_data = NULL;
    napi_value dv_ab = NULL;
    napi_is_dataview(env, dv, &is_dv);
    napi_is_typedarray(env, dv, &is_ta_dv);
    napi_get_dataview_info(env, dv, &dv_len, &dv_data, &dv_ab, &dv_off);

    napi_value buf_view = NULL;
    node_api_create_buffer_from_arraybuffer(env, ab, 3, 5, &buf_view);
    bool is_buf = false, is_ta_buf = false;
    void *bv_data = NULL;
    size_t bv_len = 0;
    napi_is_buffer(env, buf_view, &is_buf);
    napi_is_typedarray(env, buf_view, &is_ta_buf);
    napi_get_buffer_info(env, buf_view, &bv_data, &bv_len);

    printf("p6 ab is=%d sab=%d len=%zu same=%d det0=%d\n", is_ab ? 1 : 0, is_sab ? 1 : 0, info_len,
           info_data == ab_data ? 1 : 0, det0 ? 1 : 0);
    printf("p6 ta is=%d dv=%d buf=%d type=%d len=%zu off=%zu b0=%u\n", is_ta ? 1 : 0,
           is_dv_ta ? 1 : 0, is_buf_ta ? 1 : 0, (int)ta_type, ta_len, ta_off,
           (unsigned)((unsigned char *)ta_data)[0]);
    printf("p6 dv is=%d ta=%d len=%zu off=%zu b0=%u\n", is_dv ? 1 : 0, is_ta_dv ? 1 : 0, dv_len,
           dv_off, (unsigned)((unsigned char *)dv_data)[0]);
    printf("p6 bufview is=%d ta=%d len=%zu b0=%u\n", is_buf ? 1 : 0, is_ta_buf ? 1 : 0, bv_len,
           (unsigned)((unsigned char *)bv_data)[0]);

    /* Buffer create / copy / external + detach + SharedArrayBuffer. */
    void *b1_data = NULL, *b2_data = NULL;
    napi_value b1 = NULL, b2 = NULL;
    const unsigned char seed[4] = {10, 20, 30, 40};
    napi_create_buffer(env, 4, &b1_data, &b1);
    napi_create_buffer_copy(env, 4, seed, &b2_data, &b2);
    static unsigned char ext_mem[4] = {7, 8, 9, 10};
    napi_value ext_ab = NULL, ext_buf = NULL, sab = NULL, ext_sab = NULL;
    void *sab_data = NULL;
    napi_create_external_arraybuffer(env, ext_mem, 4, NULL, NULL, &ext_ab);
    napi_create_external_buffer(env, 4, ext_mem, NULL, NULL, &ext_buf);
    node_api_create_sharedarraybuffer(env, 8, &sab_data, &sab);
    node_api_create_external_sharedarraybuffer(env, ext_mem, 4, NULL, NULL, &ext_sab);
    bool sab_ok = false, ext_sab_ok = false, ab_sab = true;
    node_api_is_sharedarraybuffer(env, sab, &sab_ok);
    node_api_is_sharedarraybuffer(env, ext_sab, &ext_sab_ok);
    napi_is_arraybuffer(env, sab, &ab_sab);
    napi_status s_det = napi_detach_arraybuffer(env, ab);
    napi_is_detached_arraybuffer(env, ab, &det1);
    size_t det_len = 99;
    napi_get_arraybuffer_info(env, ab, NULL, &det_len);
    printf("p6 buf_sab copy=%u,%u sab=%d,%d ab_sab=%d det=%d/%d len=%zu\n",
           (unsigned)((unsigned char *)b2_data)[0], (unsigned)((unsigned char *)b2_data)[3],
           sab_ok ? 1 : 0, ext_sab_ok ? 1 : 0, ab_sab ? 1 : 0, (int)s_det, det1 ? 1 : 0, det_len);
  }

  /* ── PR 8: async contexts, callback scopes, async work and TSFNs ───── */
  {
    napi_value res = NULL, name = NULL, echo_fn = NULL, v11 = NULL, mc_out = NULL;
    napi_create_object(env, &res);
    napi_create_string_utf8(env, "p8", 2, &name);
    napi_create_function(env, "echo", 4, p8_echo, NULL, &echo_fn);
    napi_create_int32(env, 11, &v11);
    p8_async_ctx ctx = NULL;
    p8_cb_scope cbs = NULL;
    int32_t mc_num = 0;
    napi_async_init(env, res, name, &ctx);
    napi_open_callback_scope(env, res, ctx, &cbs);
    napi_make_callback(env, ctx, res, echo_fn, 1, &v11, &mc_out);
    napi_get_value_int32(env, mc_out, &mc_num);
    napi_close_callback_scope(env, cbs);
    napi_async_destroy(env, ctx);
    printf("p8 make_cb val=%d\n", mc_num);

    /* Background async work + threadsafe function delivered on the event loop. */
    static int tsfn_ctx = 9;
    P8Job *job = (P8Job *)calloc(1, sizeof *job);
    job->input = 14;
    napi_create_threadsafe_function(env, NULL, NULL, name, 4, 1, NULL, p8_tsfn_finalize, &tsfn_ctx,
                                    p8_tsfn_call_js, &job->tsfn);
    void *got_ctx = NULL;
    napi_get_threadsafe_function_context(job->tsfn, &got_ctx);
    napi_unref_threadsafe_function(env, job->tsfn);
    napi_ref_threadsafe_function(env, job->tsfn);
    napi_acquire_threadsafe_function(job->tsfn);
    napi_release_threadsafe_function(job->tsfn, 0);
    printf("p8 tsfn_ctx match=%d\n", got_ctx == &tsfn_ctx ? 1 : 0);
    napi_create_async_work(env, NULL, name, p8_work_execute, p8_work_complete, job, &job->work);
    napi_queue_async_work(env, job->work);
  }

  /* ── PR 7: classes, constructors, prototypes, promises, env lifecycle, v9/v10 ── */
  {
    typedef struct napi_deferred__ *napi_deferred;
    typedef struct napi_async_cleanup_hook_handle__ *napi_async_cleanup_hook_handle;
    typedef void (*p7_finalize)(napi_env env, void *data, void *hint);
    typedef void (*p7_cleanup)(void *arg);
    typedef void (*p7_async_cleanup)(napi_async_cleanup_hook_handle handle, void *arg);
    extern napi_status napi_define_class(napi_env env, const char *utf8name, size_t length,
                                         napi_callback constructor, void *data,
                                         size_t property_count,
                                         const napi_property_descriptor *properties,
                                         napi_value *result);
    extern napi_status napi_new_instance(napi_env env, napi_value constructor, size_t argc,
                                         const napi_value *argv, napi_value *result);
    extern napi_status napi_instanceof(napi_env env, napi_value object, napi_value constructor,
                                       bool *result);
    extern napi_status node_api_set_prototype(napi_env env, napi_value object, napi_value value);
    extern napi_status node_api_create_object_with_properties(
        napi_env env, napi_value prototype_or_null, const napi_value *property_names,
        const napi_value *property_values, size_t property_count, napi_value *result);
    extern napi_status napi_create_promise(napi_env env, napi_deferred *deferred,
                                           napi_value *promise);
    extern napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred,
                                             napi_value resolution);
    extern napi_status napi_reject_deferred(napi_env env, napi_deferred deferred,
                                            napi_value rejection);
    extern napi_status napi_is_promise(napi_env env, napi_value value, bool *is_promise);
    extern napi_status napi_set_instance_data(napi_env env, void *data, p7_finalize finalize_cb,
                                              void *finalize_hint);
    extern napi_status napi_get_instance_data(napi_env env, void **data);
    extern napi_status napi_add_env_cleanup_hook(napi_env env, p7_cleanup fun, void *arg);
    extern napi_status napi_remove_env_cleanup_hook(napi_env env, p7_cleanup fun, void *arg);
    extern napi_status napi_add_async_cleanup_hook(napi_env env, p7_async_cleanup hook, void *arg,
                                                   napi_async_cleanup_hook_handle *remove_handle);
    extern napi_status napi_remove_async_cleanup_hook(napi_async_cleanup_hook_handle remove_handle);
    extern napi_status napi_adjust_external_memory(napi_env env, int64_t change_in_bytes,
                                                   int64_t *adjusted_value);
    extern napi_status node_api_get_module_file_name(napi_env env, const char **result);
    extern napi_status node_api_create_property_key_utf8(napi_env env, const char *str,
                                                         size_t length, napi_value *result);
    extern napi_status node_api_create_property_key_latin1(napi_env env, const char *str,
                                                           size_t length, napi_value *result);
    extern napi_status node_api_create_property_key_utf16(napi_env env, const char16_t *str,
                                                          size_t length, napi_value *result);
    extern napi_status node_api_create_external_string_latin1(
        napi_env env, char *str, size_t length, p7_finalize finalize_callback, void *finalize_hint,
        napi_value *result, bool *copied);
    extern napi_status node_api_create_external_string_utf16(
        napi_env env, char16_t *str, size_t length, p7_finalize finalize_callback,
        void *finalize_hint, napi_value *result, bool *copied);

    /* Class, new_instance, instanceof, new.target (constructed vs called). */
    napi_value static_tag = NULL;
    napi_create_int32(env, 77, &static_tag);
    napi_property_descriptor descs[2] = {
        {"getV", NULL, p7_get_v, NULL, NULL, NULL, 1 | 4, NULL},
        {"TAG", NULL, NULL, NULL, NULL, static_tag, (1 << 10) | 2, NULL},
    };
    napi_value cls = NULL;
    napi_define_class(env, "Box", 3, p7_ctor, NULL, 2, descs, &cls);
    napi_value arg42 = NULL, inst = NULL;
    napi_create_int32(env, 42, &arg42);
    napi_new_instance(env, cls, 1, &arg42, &inst);
    bool is_inst = false, not_inst = true;
    napi_value plain = NULL;
    napi_create_object(env, &plain);
    napi_instanceof(env, inst, cls, &is_inst);
    napi_instanceof(env, plain, cls, &not_inst);
    napi_value has_nt = NULL, get_v_fn = NULL, got_v = NULL, got_tag = NULL;
    bool nt_new = false;
    int32_t v_num = 0, tag_num = 0;
    napi_get_named_property(env, inst, "hasNewTarget", &has_nt);
    napi_get_value_bool(env, has_nt, &nt_new);
    napi_get_named_property(env, inst, "getV", &get_v_fn);
    napi_call_function(env, inst, get_v_fn, 0, NULL, &got_v);
    napi_get_value_int32(env, got_v, &v_num);
    napi_get_named_property(env, cls, "TAG", &got_tag);
    napi_get_value_int32(env, got_tag, &tag_num);
    napi_value call_recv = NULL, call_nt_val = NULL;
    bool nt_call = true;
    napi_create_object(env, &call_recv);
    napi_call_function(env, call_recv, cls, 0, NULL, NULL);
    napi_get_named_property(env, call_recv, "hasNewTarget", &call_nt_val);
    napi_get_value_bool(env, call_nt_val, &nt_call);
    printf("p7 class inst=%d not=%d nt=%d/%d v=%d tag=%d\n", is_inst ? 1 : 0, not_inst ? 1 : 0,
           nt_new ? 1 : 0, nt_call ? 1 : 0, v_num, tag_num);

    /* node_api_set_prototype & node_api_create_object_with_properties. */
    napi_value proto = NULL, k_a = NULL, v_a = NULL, built = NULL, target = NULL, read_a = NULL;
    int32_t a_val = 0;
    node_api_create_property_key_utf8(env, "a", 1, &k_a);
    napi_create_int32(env, 9, &v_a);
    node_api_create_object_with_properties(env, NULL, &k_a, &v_a, 1, &proto);
    napi_create_object(env, &target);
    node_api_set_prototype(env, target, proto);
    napi_get_named_property(env, target, "a", &read_a);
    napi_get_value_int32(env, read_a, &a_val);
    napi_value null_val = NULL;
    napi_get_null(env, &null_val);
    node_api_create_object_with_properties(env, null_val, &k_a, &v_a, 1, &built);
    napi_value built_proto = NULL;
    napi_valuetype bp_type = napi_undefined;
    napi_get_prototype(env, built, &built_proto);
    napi_typeof(env, built_proto, &bp_type);
    printf("p7 proto a=%d null_proto=%d\n", a_val, (int)bp_type);

    /* Promises & deferreds. */
    napi_deferred def_ok = NULL, def_err = NULL;
    napi_value prom_ok = NULL, prom_err = NULL;
    bool is_p1 = false, is_p2 = true;
    napi_create_promise(env, &def_ok, &prom_ok);
    napi_create_promise(env, &def_err, &prom_err);
    napi_is_promise(env, prom_ok, &is_p1);
    napi_is_promise(env, plain, &is_p2);
    napi_resolve_deferred(env, def_ok, arg42);
    napi_reject_deferred(env, def_err, k_a);
    napi_set_named_property(env, exports, "p7Ok", prom_ok);
    napi_set_named_property(env, exports, "p7Err", prom_err);
    printf("p7 promise is=%d non=%d\n", is_p1 ? 1 : 0, is_p2 ? 1 : 0);

    /* Instance data, cleanup hooks, external memory, filename, keys & ext strings. */
    int idata = 55;
    void *got_idata = NULL;
    napi_set_instance_data(env, &idata, NULL, NULL);
    napi_get_instance_data(env, &got_idata);
    napi_add_env_cleanup_hook(env, p7_cleanup_noop, &idata);
    napi_remove_env_cleanup_hook(env, p7_cleanup_noop, &idata);
    napi_async_cleanup_hook_handle ah = NULL;
    napi_add_async_cleanup_hook(env, NULL, NULL, &ah); /* invalid_arg check */
    int64_t mem1 = 0, mem2 = 0;
    napi_adjust_external_memory(env, 1024, &mem1);
    napi_adjust_external_memory(env, -1024, &mem2);
    const char *mod_file = NULL;
    napi_status s_fn = node_api_get_module_file_name(env, &mod_file);
    napi_value kl = NULL, ku16 = NULL, es1 = NULL, es16 = NULL;
    char lbuf[4] = "hey";
    char16_t ubuf[3] = {'o', 'k', 0};
    int fin_count = 0;
    bool c1 = false, c2 = false;
    node_api_create_property_key_latin1(env, "lat", 3, &kl);
    node_api_create_property_key_utf16(env, ubuf, 2, &ku16);
    node_api_create_external_string_latin1(env, lbuf, 3, p7_ext_str_fin, &fin_count, &es1, &c1);
    node_api_create_external_string_utf16(env, ubuf, 2, p7_ext_str_fin, &fin_count, &es16, &c2);
    char out1[8] = {0}, out2[8] = {0};
    size_t len1 = 0, len2 = 0;
    napi_get_value_string_utf8(env, es1, out1, sizeof out1, &len1);
    napi_get_value_string_utf8(env, es16, out2, sizeof out2, &len2);
    printf("p7 env idata=%d mem_delta=%lld fn=%d(%d) ext=%s,%s\n", got_idata == &idata ? 1 : 0,
           (long long)(mem1 - mem2), (int)s_fn, (mod_file != NULL && mod_file[0] != '\0') ? 1 : 0,
           out1, out2);
  }

  fflush(stdout);
  return exports;
}
