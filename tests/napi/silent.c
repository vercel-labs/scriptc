/* A constructor-registered addon that prints nothing: the concurrent-worker
 * test's workers would otherwise interleave their init lines, and the
 * comparison with Node is byte for byte. */
#include <stddef.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef napi_value (*napi_addon_register_func)(napi_env env, napi_value exports);

typedef struct {
  int nm_version;
  unsigned int nm_flags;
  const char *nm_filename;
  napi_addon_register_func nm_register_func;
  const char *nm_modname;
  void *nm_priv;
  void *reserved[4];
} napi_module;

extern void napi_module_register(napi_module *mod);

static napi_value silent_init(napi_env env, napi_value exports) {
  (void)env;
  return exports;
}

static napi_module silent_module = {
    1, 0, __FILE__, silent_init, "silent", NULL, {NULL, NULL, NULL, NULL}};

__attribute__((constructor)) static void silent_register(void) {
  napi_module_register(&silent_module);
}
