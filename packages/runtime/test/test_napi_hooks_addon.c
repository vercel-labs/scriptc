/* A Node-API addon fixture for napi-hooks.test.ts, loaded by
 * test_napi_hooks.c. It declares the ABI pieces it uses instead of including
 * Node's headers: every napi_* reference stays undefined in the shared object
 * and resolves from the host executable, which is what a real addon does.
 *
 * The cases are the three places an addon callback's environment must follow
 * JavaScript rather than the last call that happened to pass through the
 * runtime:
 *   instance data — replacing it does not finalize what it replaces, and only
 *                   the latest finalizer runs when the environment tears
 *                   down;
 *   instanceof    — a constructor's Symbol.hasInstance method is asked before
 *                   the operand is inspected, so a primitive reaches it, and
 *                   its false answer is not overridden by the prototype walk;
 *   new.target    — a callback called from inside a constructor reports the
 *                   new.target of its own call, which is none.
 *
 * Everything it prints is deterministic, so Node and a compiled program can
 * be compared byte for byte. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define NAPI_FIXTURE_EXPORT __declspec(dllexport)
#else
#define NAPI_FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;

typedef enum { napi_ok = 0 } napi_status;

typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_finalize)(napi_env env, void *data, void *hint);

typedef struct {
  const char *utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  int attributes;
  void *data;
} napi_property_descriptor;

extern napi_status napi_set_instance_data(napi_env env, void *data, napi_finalize finalize_cb,
                                          void *finalize_hint);
extern napi_status napi_get_instance_data(napi_env env, void **data);
extern napi_status napi_create_function(napi_env env, const char *utf8name, size_t length,
                                        napi_callback cb, void *data, napi_value *result);
extern napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t *argc,
                                    napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_get_new_target(napi_env env, napi_callback_info cbinfo, napi_value *result);
extern napi_status napi_call_function(napi_env env, napi_value recv, napi_value func, size_t argc,
                                      const napi_value *argv, napi_value *result);
extern napi_status napi_get_undefined(napi_env env, napi_value *result);
extern napi_status napi_get_global(napi_env env, napi_value *result);
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_create_int32(napi_env env, int32_t value, napi_value *result);
extern napi_status napi_get_named_property(napi_env env, napi_value object, const char *utf8name,
                                           napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name, napi_value value);
extern napi_status napi_define_properties(napi_env env, napi_value object, size_t property_count,
                                          const napi_property_descriptor *properties);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name, napi_value value);
extern napi_status napi_define_class(napi_env env, const char *utf8name, size_t length,
                                     napi_callback constructor, void *data, size_t property_count,
                                     const napi_property_descriptor *properties, napi_value *result);
extern napi_status napi_new_instance(napi_env env, napi_value constructor, size_t argc,
                                     const napi_value *argv, napi_value *result);
extern napi_status napi_instanceof(napi_env env, napi_value object, napi_value constructor,
                                   bool *result);

static int idata_first = 1;
static int idata_second = 2;

static void idata_finalize_first(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p9 idata finalize first\n");
  fflush(stdout);
}

static void idata_finalize_second(napi_env env, void *data, void *hint) {
  (void)env;
  (void)data;
  (void)hint;
  printf("p9 idata finalize second\n");
  fflush(stdout);
}

/* Replacing instance data must not run the finalizer it replaces. Only the
 * latest finalizer runs, when the environment tears down. */
static void instance_data_case(napi_env env) {
  void *got = NULL;
  napi_set_instance_data(env, &idata_first, idata_finalize_first, NULL);
  napi_get_instance_data(env, &got);
  printf("p9 idata first=%d\n", got == &idata_first ? 1 : 0);
  napi_set_instance_data(env, &idata_second, idata_finalize_second, NULL);
  got = NULL;
  napi_get_instance_data(env, &got);
  printf("p9 idata second=%d\n", got == &idata_second ? 1 : 0);
  fflush(stdout);
}

static napi_value hook_answer_true(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value answer = NULL;
  napi_create_int32(env, 1, &answer);
  return answer;
}

static napi_value hook_answer_false(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value answer = NULL;
  napi_create_int32(env, 0, &answer);
  return answer;
}

static napi_value plain_constructor(napi_env env, napi_callback_info info) {
  napi_value self = NULL;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  return self;
}

/* The Symbol.hasInstance method an object of this call's shape would answer.
 * A function's own property table carries it, which is where instanceof looks
 * before it inspects the right-hand side's prototype. The driver puts the
 * symbol on module.exports before it loads the addon, the way a program hands
 * an addon a value it cannot create itself. */
static napi_value make_constructor(napi_env env, napi_value exports, const char *name,
                                   napi_value hook) {
  napi_value has_instance = NULL;
  napi_value constructor = NULL;
  if (napi_create_function(env, name, strlen(name), plain_constructor, NULL, &constructor) != napi_ok)
    return NULL;
  if (hook == NULL) return constructor;
  if (napi_get_named_property(env, exports, "hasInstance", &has_instance) != napi_ok) return NULL;
  napi_property_descriptor descriptor;
  memset(&descriptor, 0, sizeof descriptor);
  descriptor.name = has_instance;
  descriptor.value = hook;
  if (napi_define_properties(env, constructor, 1, &descriptor) != napi_ok) return NULL;
  return constructor;
}

/* A constructor's Symbol.hasInstance is asked before the operand is looked
 * at: a primitive reaches the hook, and a false answer is final. */
static void instanceof_case(napi_env env, napi_value exports) {
  napi_value hooked_true = NULL;
  napi_value hooked_false = NULL;
  napi_value plain = NULL;
  napi_value five = NULL;
  napi_create_function(env, "hookTrue", 8, hook_answer_true, NULL, &hooked_true);
  napi_create_function(env, "hookFalse", 9, hook_answer_false, NULL, &hooked_false);
  napi_create_int32(env, 5, &five);

  napi_value ctor_true = make_constructor(env, exports, "HookedTrue", hooked_true);
  bool primitive_hook = false;
  napi_status primitive_status = napi_instanceof(env, five, ctor_true, &primitive_hook);
  printf("p9 instanceof primitive_hook=%d status=%d\n", primitive_hook ? 1 : 0,
         (int)primitive_status);

  /* An object answers the hook too, and the hook's answer is the result:
   * the same object is an instance of the true hook's constructor and not of
   * the false hook's. */
  napi_value ctor_false = make_constructor(env, exports, "HookedFalse", hooked_false);
  napi_value object = NULL;
  napi_create_object(env, &object);
  bool object_true = false;
  napi_status object_true_status = napi_instanceof(env, object, ctor_true, &object_true);
  printf("p9 instanceof object_hook_true=%d status=%d\n", object_true ? 1 : 0,
         (int)object_true_status);
  bool object_false = true;
  napi_status object_false_status = napi_instanceof(env, object, ctor_false, &object_false);
  printf("p9 instanceof object_hook_false=%d status=%d\n", object_false ? 1 : 0,
         (int)object_false_status);

  /* A primitive against a constructor with no hook is false, not an error
   * and not a prototype walk of a non-object. */
  napi_value ctor_plain = make_constructor(env, exports, "PlainCtor", NULL);
  (void)plain;
  bool primitive_plain = true;
  napi_status plain_status = napi_instanceof(env, five, ctor_plain, &primitive_plain);
  printf("p9 instanceof primitive_plain=%d status=%d\n", primitive_plain ? 1 : 0,
         (int)plain_status);
  fflush(stdout);
}

/* Exported, so the driver can call it from a JavaScript constructor: the
 * ordinary call a constructor body makes must report no new.target. */
static napi_value probe_new_target(napi_env env, napi_callback_info info) {
  napi_value new_target = NULL;
  napi_get_new_target(env, info, &new_target);
  printf("p9 newtarget nested=%d\n", new_target != NULL ? 1 : 0);
  fflush(stdout);
  napi_value undefined = NULL;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value constructor_reporting_new_target(napi_env env, napi_callback_info info) {
  napi_value self = NULL;
  napi_value new_target = NULL;
  napi_value probe = NULL;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  napi_get_new_target(env, info, &new_target);
  printf("p9 newtarget constructor=%d\n", new_target != NULL ? 1 : 0);
  napi_create_function(env, "probeNewTarget", 15, probe_new_target, NULL, &probe);
  napi_call_function(env, self, probe, 0, NULL, NULL);
  fflush(stdout);
  return self;
}

/* A constructor's own new.target is its own; the ordinary call it makes from
 * its body inherits none of it. */
static void new_target_case(napi_env env, napi_value exports) {
  napi_value constructor = NULL;
  (void)exports;
  if (napi_define_class(env, "HookBox", 7, constructor_reporting_new_target, NULL, 0, NULL,
                        &constructor) != napi_ok)
    return;
  napi_value instance = NULL;
  napi_new_instance(env, constructor, 0, NULL, &instance);
}

NAPI_FIXTURE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports);

int32_t node_api_module_get_api_version_v1(void) { return 9; }

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  instance_data_case(env);
  instanceof_case(env, exports);
  new_target_case(env, exports);
  fflush(stdout);
  return exports;
}
