/* The host side of the Node-API cases in test_napi_hooks_addon.c: a
 * hand-written program that loads the addon through process.dlopen the way an
 * emitted program does. The addon resolves its napi_* references from this
 * executable's exported symbols, so the environment, the instanceof test and
 * the callback entry under test are the ones an addon meets in a compiled
 * program.
 *
 * The addon prints everything it observes, so its stdout can be compared with
 * Node running the same addon over the same module.exports. The host prints
 * nothing of its own. */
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
  ScrDyn *module = scr_dyn_new_obj();
  ScrDyn *module_exports = scr_dyn_new_obj();
  ScrStr *exports_key = scr_str_new("exports", 7);
  scr_dyn_key_set(module, exports_key, module_exports);
  scr_str_release(exports_key);
  /* The addon cannot create the well-known symbol itself, so the module hands
   * it over the way a program would: Symbol.hasInstance, the symbol an
   * instanceof hook is keyed by. */
  ScrStr *has_instance = scr_str_new("hasInstance", 11);
  ScrDyn *has_instance_symbol = scr_dyn_new_symbol(scr_sym_well_known(has_instance));
  scr_dyn_key_set(module_exports, has_instance, has_instance_symbol);
  scr_str_release(has_instance);
  scr_dyn_release(has_instance_symbol);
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
  scr_dyn_release(module);
  fflush(stdout);
  return 0;
}
