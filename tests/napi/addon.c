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
#include <string.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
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

  fflush(stdout);
}

NAPI_FIXTURE_EXPORT int32_t node_api_module_get_api_version_v1(void);
NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 8; }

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

  run_primitive_checks(env);
  run_edge_checks(env);

  fflush(stdout);
  return exports;
}
