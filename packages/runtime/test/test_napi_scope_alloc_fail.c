/* Host driver for test_napi_scope_alloc_fail_addon.c: loads the addon via
 * scr_process_dlopen and verifies that every handle-scope growth failure path
 * leaves zero leaked ScrDyn values under SCR_RC_AUDIT and ASan. */
#include "../src/scr_runtime.h"
#include "../src/scr_napi.h"

#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: %s <addon.node>\n", argv[0]);
    return 2;
  }
  scr_init();
  long live_before = scr_dyn_live_count();

  ScrDyn *module = scr_dyn_new_obj();
  ScrDyn *module_exports = scr_dyn_new_obj();
  ScrStr *exports_key = scr_str_new("exports", 7);
  scr_dyn_key_set(module, exports_key, module_exports);
  scr_str_release(exports_key);
  scr_dyn_release(module_exports);

  ScrStr *file = scr_str_new(argv[1], strlen(argv[1]));
  ScrDyn *filename = scr_dyn_new_str(file);
  scr_str_release(file);

  scr_process_dlopen(module, filename, NULL, 2);
  scr_dyn_release(filename);
  if (scr_exc_pending()) {
    fprintf(stderr, "addon load threw unexpectedly\n");
    scr_dyn_release(module);
    return 3;
  }

  /* Exercise scr_napi_function_thunk scope growth failure: call exports.cb
   * with 9 arguments after arming the failure hook so pushing the 9th handle
   * fails before the addon callback runs. */
  ScrDyn *exports = scr_dyn_option_read(module, "exports", 7);
  ScrDyn *cb = exports != NULL ? scr_dyn_option_read(exports, "cb", 2) : NULL;
  if (cb == NULL || cb->kind != SCR_DYN_FUNC) {
    fprintf(stderr, "missing exports.cb\n");
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 4;
  }
  long live_before_call = scr_dyn_live_count();
  ScrDyn *args[9];
  for (size_t i = 0; i < 9; i++) {
    ScrStr *s = scr_str_new("arg", 3);
    args[i] = scr_dyn_new_str(s);
    scr_str_release(s);
  }
  scr_test_fail_next_napi_scope_grow();
  ScrDyn *call_res = scr_dyn_call(cb, args, 9, "cb");
  for (size_t i = 0; i < 9; i++) scr_dyn_release(args[i]);
  if (call_res != NULL || !scr_exc_pending()) {
    fprintf(stderr, "expected thunk scope growth failure to throw\n");
    scr_dyn_release(call_res);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 5;
  }
  scr_exc_clear();
  if (scr_dyn_live_count() != live_before_call) {
    fprintf(stderr, "thunk scope growth failure leaked ScrDyn values (before=%ld after=%ld)\n",
            live_before_call, scr_dyn_live_count());
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 9;
  }

  /* Confirm the addon callback was never entered on that failed call. */
  ScrDyn *get_entered = scr_dyn_option_read(exports, "getEntered", 10);
  ScrDyn *entered = get_entered != NULL ? scr_dyn_call(get_entered, NULL, 0, "getEntered") : NULL;
  scr_dyn_release(get_entered);
  if (entered == NULL || entered->kind != SCR_DYN_NUM || entered->v.num != 0.0) {
    fprintf(stderr, "callback should not have been entered on scope growth failure\n");
    scr_dyn_release(entered);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 6;
  }
  scr_dyn_release(entered);

  /* Exercise napi_get_cb_info padding failure inside an ordinary callback. */
  ScrDyn *pad_cb = scr_dyn_option_read(exports, "padCb", 5);
  if (pad_cb == NULL || pad_cb->kind != SCR_DYN_FUNC) {
    fprintf(stderr, "missing exports.padCb\n");
    scr_dyn_release(pad_cb);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 7;
  }
  ScrDyn *pad_res = scr_dyn_call(pad_cb, NULL, 0, "padCb");
  if (pad_res == NULL || scr_exc_pending() || pad_res->kind != SCR_DYN_BOOL || !pad_res->v.b) {
    fprintf(stderr, "padCb check failed\n");
    scr_dyn_release(pad_res);
    scr_dyn_release(pad_cb);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 8;
  }
  scr_dyn_release(pad_res);

  /* An external value whose handle-scope allocation fails: the creation runs
   * no finalizer, so the addon's block is freed once, by the addon. */
  ScrDyn *external_cb = scr_dyn_option_read(exports, "externalValue", 13);
  ScrDyn *frees_get = scr_dyn_option_read(exports, "externalValueFrees", 18);
  if (external_cb == NULL || external_cb->kind != SCR_DYN_FUNC || frees_get == NULL) {
    fprintf(stderr, "missing exports.externalValue/externalValueFrees\n");
    scr_dyn_release(frees_get);
    scr_dyn_release(external_cb);
    scr_dyn_release(pad_cb);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 10;
  }
  ScrDyn *external_res = scr_dyn_call(external_cb, NULL, 0, "externalValue");
  scr_dyn_release(external_res);
  if (scr_exc_pending()) scr_exc_clear();
  ScrDyn *frees = scr_dyn_call(frees_get, NULL, 0, "externalValueFrees");
  double frees_value = frees != NULL && frees->kind == SCR_DYN_NUM ? frees->v.num : -1;
  scr_dyn_release(frees);
  if (frees_value != 0) {
    fprintf(stderr, "a failed external-value creation ran its finalizer (%g)\n", frees_value);
    scr_dyn_release(frees_get);
    scr_dyn_release(external_cb);
    scr_dyn_release(pad_cb);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 11;
  }
  scr_dyn_release(frees_get);
  scr_dyn_release(external_cb);

  /* The external buffer, ArrayBuffer and shared-ArrayBuffer creators register
   * their finalizer on the storage, which the value owns. A creation whose
   * handle cannot be taken must register nothing, so the addon's block is
   * freed once, by the addon, and no finalizer runs. */
  const char *creators[3] = {"externalArrayBuffer", "externalBuffer", "externalShared"};
  for (size_t i = 0; i < 3; i++) {
    ScrDyn *create = scr_dyn_option_read(exports, creators[i], strlen(creators[i]));
    if (create == NULL || create->kind != SCR_DYN_FUNC) {
      fprintf(stderr, "missing exports.%s\n", creators[i]);
      scr_dyn_release(create);
      scr_dyn_release(pad_cb);
      scr_dyn_release(cb);
      scr_dyn_release(exports);
      scr_dyn_release(module);
      return 12;
    }
    ScrDyn *created = scr_dyn_call(create, NULL, 0, creators[i]);
    scr_dyn_release(created);
    scr_dyn_release(create);
    if (scr_exc_pending()) scr_exc_clear();
  }
  ScrDyn *storage_frees_get = scr_dyn_option_read(exports, "externalStorageFrees", 20);
  ScrDyn *storage_frees =
      storage_frees_get != NULL ? scr_dyn_call(storage_frees_get, NULL, 0, "externalStorageFrees")
                                : NULL;
  double storage_frees_value =
      storage_frees != NULL && storage_frees->kind == SCR_DYN_NUM ? storage_frees->v.num : -1;
  scr_dyn_release(storage_frees);
  scr_dyn_release(storage_frees_get);
  if (storage_frees_value != 0) {
    fprintf(stderr, "a failed external-storage creation ran its finalizer (%g)\n",
            storage_frees_value);
    scr_dyn_release(pad_cb);
    scr_dyn_release(cb);
    scr_dyn_release(exports);
    scr_dyn_release(module);
    return 13;
  }

  scr_dyn_release(pad_cb);
  scr_dyn_release(cb);
  scr_dyn_release(exports);
  scr_dyn_release(module);

  /* Note: module/exports/functions released; only immortal singletons stay. */
  (void)live_before;
  printf("scope alloc fail ok\n");
  fflush(stdout);
  return 0;
}
