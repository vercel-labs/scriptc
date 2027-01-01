/* A Node-API addon fixture shaped like node-pty's pty.fork: it requires its
 * array arguments to be arrays (napi_is_array) and reads them through
 * napi_get_array_length and napi_get_element, as node-addon-api's
 * Napi::Array does. node-island.test.ts loads it in a Node island and hands
 * it arrays made by the compiled program, which cross into Node as Proxies
 * over the native arrays.
 *
 * Like addon.c it declares the ABI pieces it uses instead of including
 * Node's headers. Everything it returns is deterministic, so the Node
 * oracle and the compiled program can be compared byte for byte. */
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

typedef enum {
  napi_ok = 0,
  napi_array_expected = 8,
} napi_status;

typedef enum {
  napi_undefined,
  napi_null,
  napi_boolean,
  napi_number,
  napi_string,
} napi_valuetype;

typedef struct {
  const char *error_message;
  void *engine_reserved;
  uint32_t engine_error_code;
  napi_status error_code;
} napi_extended_error_info;

extern napi_status napi_get_cb_info(napi_env env, napi_callback_info info, size_t *argc,
                                    napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_is_array(napi_env env, napi_value value, bool *result);
extern napi_status napi_get_array_length(napi_env env, napi_value value, uint32_t *result);
extern napi_status napi_get_element(napi_env env, napi_value object, uint32_t index,
                                    napi_value *result);
extern napi_status napi_set_element(napi_env env, napi_value object, uint32_t index,
                                    napi_value value);
extern napi_status napi_typeof(napi_env env, napi_value value, napi_valuetype *result);
extern napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char *buf,
                                              size_t bufsize, size_t *result);
extern napi_status napi_get_value_double(napi_env env, napi_value value, double *result);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length,
                                           napi_value *result);
extern napi_status napi_create_function(napi_env env, const char *utf8name, size_t length,
                                        napi_callback cb, void *data, napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value value);
extern napi_status napi_get_last_error_info(napi_env env,
                                            const napi_extended_error_info **result);
extern napi_status napi_throw_error(napi_env env, const char *code, const char *msg);

static napi_value str(napi_env env, const char *text) {
  napi_value value;
  napi_create_string_utf8(env, text, strlen(text), &value);
  return value;
}

static bool is_string(napi_env env, napi_value value) {
  napi_valuetype type;
  return napi_typeof(env, value, &type) == napi_ok && type == napi_string;
}

static bool is_array(napi_env env, napi_value value) {
  bool result = false;
  return napi_is_array(env, value, &result) == napi_ok && result;
}

/* Appends formatted text at out[strlen(out)], truncated to the buffer. */
static void append(char *out, size_t cap, const char *format, ...) {
  size_t used = strlen(out);
  if (used + 1 >= cap) return;
  va_list args;
  va_start(args, format);
  vsnprintf(out + used, cap - used, format, args);
  va_end(args);
}

/* Appends `2["a",1]`-style text: the length (`!` when the read failed or
 * left an error behind), then the elements. */
static void describe_array(napi_env env, napi_value array, char *out, size_t cap) {
  uint32_t length = 0;
  napi_status status = napi_get_array_length(env, array, &length);
  const napi_extended_error_info *info = NULL;
  napi_get_last_error_info(env, &info);
  append(out, cap, "%u%s[", length,
                   status == napi_ok && info->error_code == napi_ok ? "" : "!");
  for (uint32_t i = 0; i < length && strlen(out) + 1 < cap; i++) {
    napi_value element;
    napi_valuetype type = napi_undefined;
    char text[64] = "";
    if (i > 0) append(out, cap, ",");
    napi_get_element(env, array, i, &element);
    napi_typeof(env, element, &type);
    if (type == napi_string) {
      napi_get_value_string_utf8(env, element, text, sizeof text, NULL);
      append(out, cap, "\"%s\"", text);
    } else if (type == napi_number) {
      double number;
      napi_get_value_double(env, element, &number);
      append(out, cap, "%g", number);
    } else if (is_array(env, element)) {
      append(out, cap, "array:");
      describe_array(env, element, out, cap);
    } else {
      append(out, cap, "type%d", (int)type);
    }
  }
  append(out, cap, "]");
}

/* fork(file, args, env, cwd, cols, rows, uid, gid, utf8, helperPath, onexit),
 * checked the way node-pty's pty.cc checks it. */
static napi_value Fork(napi_env env, napi_callback_info info) {
  size_t argc = 11;
  napi_value argv[11];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 11 || !is_string(env, argv[0]) || !is_array(env, argv[1]) ||
      !is_array(env, argv[2]) || !is_string(env, argv[3])) {
    napi_throw_error(env, NULL,
                     "Usage: pty.fork(file, args, env, cwd, cols, rows, uid, gid, utf8, "
                     "helperPath, onexit)");
    return NULL;
  }
  char out[1024] = "args ";
  describe_array(env, argv[1], out, sizeof out);
  strncat(out, " env ", sizeof out - strlen(out) - 1);
  describe_array(env, argv[2], out, sizeof out);
  return str(env, out);
}

/* describe(value): what napi_is_array and the element reads see. */
static napi_value Describe(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (!is_array(env, argv[0])) {
    uint32_t length = 0;
    napi_status status = napi_get_array_length(env, argv[0], &length);
    char out[64];
    snprintf(out, sizeof out, "not an array (length status %d)", (int)status);
    return str(env, out);
  }
  char out[1024] = "";
  describe_array(env, argv[0], out, sizeof out);
  return str(env, out);
}

/* append(array, value): writes value at array[length], through the array. */
static napi_value Append(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  uint32_t length = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (napi_get_array_length(env, argv[0], &length) != napi_ok) {
    napi_throw_error(env, NULL, "append: not an array");
    return NULL;
  }
  napi_set_element(env, argv[0], length, argv[1]);
  return NULL;
}

static void export_function(napi_env env, napi_value exports, const char *name, napi_callback cb) {
  napi_value fn;
  napi_create_function(env, name, strlen(name), cb, NULL, &fn);
  napi_set_named_property(env, exports, name, fn);
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  export_function(env, exports, "fork", Fork);
  export_function(env, exports, "describe", Describe);
  export_function(env, exports, "append", Append);
  return exports;
}

NAPI_FIXTURE_EXPORT int32_t node_api_module_get_api_version_v1(void) { return 8; }
