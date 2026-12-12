/* process.features — the stable object of Node's feature flags.
 *
 * A separate runtime unit, selected only by programs that read
 * process.features as a value, so that scr_lib.c keeps its object, byte for
 * byte, for every other program (a new function and its state there change
 * the code of unrelated functions in executables that never call it).
 */
#include "scr_runtime.h"
#include <string.h>

static SCR_TL ScrDyn *scr_features_object;

static void scr_features_object_cleanup(void) {
  scr_dyn_release(scr_features_object);
  scr_features_object = NULL;
}

/* The four getter-backed flags answer Node's fixed values: there are no
 * JavaScript builtins to code-cache, require() of an ES module compiles and
 * runs, there is no QUIC implementation, and the binary cannot load
 * TypeScript source at run time. Node defines these as getters too, so a
 * write to one throws the TypeError it throws. */
static ScrDyn *scr_features_getter_true(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_new_bool(true);
}

static ScrDyn *scr_features_getter_false(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_new_bool(false);
}

/* Node's process.features: its own keys in its order (lib/internal/bootstrap/
 * node.js), nine of them writable data properties a program may overwrite or
 * delete, the other four getters that describe the build. A flag that
 * describes the build answers what is linked here, and one that describes a
 * capability answers whether the runtime carries it. */
ScrDyn *scr_process_features(void) {
  if (!scr_features_object) {
    static const struct {
      const char *name;
      bool value;
    } writable[] = {
        {"inspector", false},
        {"debug", false},
        {"uv", false},
        {"ipv6", true},
        {"tls_alpn", true},
        {"tls_sni", true},
        {"tls_ocsp", false},
        {"tls", true},
        {"openssl_is_boringssl", false},
    };
    static const struct {
      const char *name;
      const char *getter_name;
      bool value;
    } getters[] = {
        {"cached_builtins", "get cached_builtins", false},
        {"require_module", "get require_module", true},
        {"quic", "get quic", false},
        {"typescript", "get", false},
    };
    scr_features_object = scr_dyn_new_obj();
    for (size_t i = 0; i < sizeof writable / sizeof writable[0]; i++)
      scr_dyn_obj_set(scr_features_object, writable[i].name, strlen(writable[i].name),
                      scr_dyn_new_bool(writable[i].value));
    for (size_t i = 0; i < sizeof getters / sizeof getters[0]; i++) {
      ScrDynThunk thunk =
          getters[i].value ? &scr_features_getter_true : &scr_features_getter_false;
      ScrDyn *getter =
          scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "native:function", getters[i].getter_name);
      scr_dyn_obj_set_accessor(scr_features_object, getters[i].name, strlen(getters[i].name), getter, NULL);
    }
    scr_atexit(&scr_features_object_cleanup);
  }
  return scr_dyn_retain(scr_features_object);
}
