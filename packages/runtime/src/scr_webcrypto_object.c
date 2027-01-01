/* The crypto global as a value: node:crypto's dynamic Crypto object
 * (scr_crypto_native in scr_async_dyn.c) with the Crypto object's own
 * randomUUID and getRandomValues methods and subtle.digest, for untyped
 * reads such as uuid's `crypto.randomUUID && crypto.randomUUID()`. Node's
 * receiver check (ERR_INVALID_THIS on a detached call) is not modeled. There
 * is one object per thread, so every spelling of the global (crypto,
 * globalThis.crypto, node:crypto's webcrypto) is the same value; it is
 * released at exit. Linked only into programs that read the global as a
 * value. */
#include "scr_runtime.h"

static ScrDyn *scr_webcrypto_digest_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  ScrDyn *argv = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(argv, scr_dyn_retain(args[i]));
  ScrPromise *promise = scr_webcrypto_digest(argv);
  scr_dyn_release(argv);
  ScrDyn *result = scr_dyn_new_promise(promise);
  scr_promise_release(promise);
  return result;
}

static ScrDyn *scr_webcrypto_random_uuid_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrStr *uuid = scr_crypto_random_uuid();
  ScrDyn *result = scr_dyn_new_str(uuid);
  scr_str_release(uuid);
  return result;
}

static ScrDyn *scr_webcrypto_get_random_values_call(ScrClosure *closure, ScrDyn *const *args,
                                                   size_t argc) {
  (void)closure;
  if (argc == 0) {
    static const char message[] =
        "Failed to execute 'getRandomValues' on 'Crypto': 1 argument required, but only 0 present.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_MISSING_ARGS");
    return NULL;
  }
  return scr_crypto_get_random_values_dyn(args[0]);
}

static ScrDyn *scr_webcrypto_promise_call(ScrPromise *(*fn)(ScrDyn *), ScrDyn *const *args,
                                          size_t argc) {
  ScrDyn *argv = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(argv, scr_dyn_retain(args[i]));
  ScrPromise *promise = fn(argv);
  scr_dyn_release(argv);
  ScrDyn *result = scr_dyn_new_promise(promise);
  scr_promise_release(promise);
  return result;
}

static ScrDyn *scr_webcrypto_import_key_call(ScrClosure *closure, ScrDyn *const *args,
                                             size_t argc) {
  (void)closure;
  return scr_webcrypto_promise_call(scr_webcrypto_import_key, args, argc);
}

static ScrDyn *scr_webcrypto_generate_key_call(ScrClosure *closure, ScrDyn *const *args,
                                               size_t argc) {
  (void)closure;
  return scr_webcrypto_promise_call(scr_webcrypto_generate_key, args, argc);
}

static ScrDyn *scr_webcrypto_export_key_call(ScrClosure *closure, ScrDyn *const *args,
                                             size_t argc) {
  (void)closure;
  return scr_webcrypto_promise_call(scr_webcrypto_export_key, args, argc);
}

static ScrDyn *scr_webcrypto_get_public_key_call(ScrClosure *closure, ScrDyn *const *args,
                                                 size_t argc) {
  (void)closure;
  return scr_webcrypto_promise_call(scr_webcrypto_get_public_key, args, argc);
}

static void scr_webcrypto_subtle_method(ScrDyn *subtle, const char *name, ScrDynThunk thunk,
                                        uint32_t length) {
  scr_dyn_obj_set(subtle, name, strlen(name),
                  scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, length, "crypto.subtle.method",
                                   name));
}

static SCR_TL ScrDyn *scr_webcrypto_object_value;

static void scr_webcrypto_object_cleanup(void) {
  if (scr_webcrypto_object_value) scr_dyn_release(scr_webcrypto_object_value);
  scr_webcrypto_object_value = NULL;
}

ScrDyn *scr_webcrypto_object(void) {
  if (scr_webcrypto_object_value) return scr_dyn_retain(scr_webcrypto_object_value);
  ScrDyn *result = scr_crypto_native();
  ScrDyn *subtle = scr_dyn_obj_read(result, "subtle", 6);
  scr_dyn_obj_set(subtle, "digest", 6,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_webcrypto_digest_call, 2,
                                   "crypto.subtle.digest", "digest"));
  scr_webcrypto_subtle_method(subtle, "importKey", scr_webcrypto_import_key_call, 5);
  scr_webcrypto_subtle_method(subtle, "generateKey", scr_webcrypto_generate_key_call, 3);
  scr_webcrypto_subtle_method(subtle, "exportKey", scr_webcrypto_export_key_call, 2);
  scr_webcrypto_subtle_method(subtle, "getPublicKey", scr_webcrypto_get_public_key_call, 2);
  scr_dyn_release(subtle);
  scr_dyn_obj_set(result, "randomUUID", 10,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_webcrypto_random_uuid_call, 0,
                                   "crypto.randomUUID", "randomUUID"));
  scr_dyn_obj_set(result, "getRandomValues", 15,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), scr_webcrypto_get_random_values_call, 1,
                                   "crypto.getRandomValues", "getRandomValues"));
  scr_webcrypto_object_value = result;
  scr_atexit(scr_webcrypto_object_cleanup);
  return scr_dyn_retain(result);
}
