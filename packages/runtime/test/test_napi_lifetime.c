/* The host side of the Node-API lifetime cases in
 * test_napi_lifetime_addon.c: a hand-written program that loads the addon
 * through process.dlopen the way an emitted program does, and prints what the
 * addon left in module.exports. The addon resolves its napi_* references from
 * this executable's exported symbols, so the loader and the value ownership
 * under test are the ones an addon meets in a compiled program.
 *
 * Expected stdout, by addon case:
 *   deferred: "resolved scope-owned"
 *   cleanup:  "exports cleanup-registered" and "cleanup removed one handle"
 *   cleanup-order: "exports order-registered", "helper read id=7", "helper
 *                  removed the handle" and "instance data finalized id=7
 *                  after cleanup=1"
 */
#include "../src/scr_runtime.h"
#include "../src/scr_napi.h"

#include <stdio.h>
#include <string.h>

/** Reads `value` as a string and prints it after `label`, or a diagnostic
 * when it is not one. */
static void print_string_value(const char *label, ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_STR) {
    ScrStr *text = value->v.str;
    printf("%s %.*s\n", label, (int)text->len, text->data);
  } else {
    printf("%s (not a string)\n", label);
  }
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: %s <addon.node>\n", argv[0]);
    return 2;
  }
  scr_init();
  ScrDyn *module = scr_dyn_new_obj();
  ScrDyn *module_exports = scr_dyn_new_obj();
  ScrStr *exports_key = scr_str_new("exports", 7);
  scr_dyn_key_set(module, exports_key, module_exports);
  scr_str_release(exports_key);
  scr_dyn_release(module_exports);
  ScrStr *file = scr_str_new(argv[1], strlen(argv[1]));
  ScrDyn *filename = scr_dyn_new_str(file);
  scr_str_release(file);
  /* The arguments are borrowed, exactly the loader's contract. */
  scr_process_dlopen(module, filename, NULL, 2);
  scr_dyn_release(filename);
  if (scr_exc_pending()) {
    fprintf(stderr, "the addon did not load\n");
    scr_dyn_release(module);
    return 3;
  }
  ScrDyn *exports = scr_dyn_option_read(module, "exports", 7);
  if (exports != NULL && exports->kind == SCR_DYN_PROMISE) {
    ScrPromise *promise = exports->v.promise;
    if (scr_promise_is_pending(promise)) {
      printf("resolved (still pending)\n");
    } else {
      /* Reading the settlement after every handle scope closed is the point:
       * the promise keeps the value it was resolved with. */
      ScrDyn *value = (ScrDyn *)scr_promise_payload_ref(promise);
      print_string_value("resolved", value);
      scr_dyn_release(value);
    }
  } else {
    print_string_value("exports", exports);
  }
  scr_dyn_release(exports);
  scr_dyn_release(module);
  fflush(stdout);
  return 0;
}
