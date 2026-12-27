/* The deprecated registration shape: a shared-object constructor calls
 * napi_module_register while dlopen runs, and the loader picks the struct up
 * afterwards. Node 24's headers compile NAPI_MODULE to the symbol form, so
 * this fixture writes the old shape by hand (what a pre-2020 addon binary
 * looks like). */
#include <stdint.h>
#include <stdio.h>

#ifdef _WIN32
/* DllMain runs at load; a constructor is not a MinGW concept for DLLs. */
#define NAPI_FIXTURE_CTOR __declspec(dllexport)
#else
#define NAPI_FIXTURE_CTOR __attribute__((constructor))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;

typedef enum { napi_ok = 0 } napi_status;

extern napi_status napi_get_version(napi_env env, uint32_t *result);

typedef napi_value (*napi_addon_register_func)(napi_env env, napi_value exports);
typedef struct napi_module {
  int nm_version;
  unsigned int nm_flags;
  const char *nm_filename;
  napi_addon_register_func nm_register_func;
  const char *nm_modname;
  void *nm_priv;
  void *reserved[4];
} napi_module;

extern void napi_module_register(napi_module *mod);

static napi_value legacy_init(napi_env env, napi_value exports) {
  uint32_t api = 0;
  napi_get_version(env, &api);
  printf("legacy init status=0 api>0=%d\n", api > 0);
  fflush(stdout);
  return exports;
}

static napi_module legacy_module = {1, 0, "legacy.c", legacy_init, "legacy", 0, {0}};

NAPI_FIXTURE_CTOR static void napi_fixture_register(void) {
  /* A marker the loader tests read: the constructor runs only when the shared
   * object is opened, before the registration is picked up. */
  printf("legacy constructor\n");
  fflush(stdout);
  napi_module_register(&legacy_module);
}
