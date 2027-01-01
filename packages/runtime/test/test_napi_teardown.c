/* The host side of the Node-API teardown cases in
 * test_napi_teardown_addon.c: a hand-written program that loads the addon
 * through process.dlopen the way an emitted program does, then returns from
 * main with work the addon started still in flight. The addon resolves its
 * napi_* references from this executable's exported symbols, so the loop the
 * loader tears down is the one an addon meets in a compiled program. */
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
  const char *mode = getenv("NAPI_FIXTURE_MODE");
  /* These cases keep the module alive: their buffers must outlive main so the
   * teardown order is what the case measures. */
  if (mode != NULL && (strcmp(mode, "ext-order") == 0 || strcmp(mode, "buffer-record") == 0)) {
    static ScrDyn *kept;
    kept = module;
  } else {
    scr_dyn_release(module);
  }
  fflush(stdout);
  if (mode != NULL && strcmp(mode, "tsfn-abort-queued") == 0) {
    /* One item is queued and the function was aborted before the loop ran:
     * the turn that drops the item is the one that must finish the function,
     * because nothing is reffed and no wakeup is left after it. */
    (void)scr_loop_run(NULL);
    printf("p11 loop done\n");
    fflush(stdout);
    return 0;
  }
  if (mode != NULL && strcmp(mode, "tsfn-burst") == 0) {
    /* 1,000 items are queued: one dispatch per turn still has to finish them
     * in a single loop run, without waiting for an unrelated wakeup. */
    double start = scr_now_ms();
    (void)scr_loop_run(NULL);
    printf("p13 elapsed_ms=%.0f\n", scr_now_ms() - start);
    fflush(stdout);
    return 0;
  }
  if (mode != NULL && strcmp(mode, "tsfn-hook-release") == 0) {
    /* An unref'd threadsafe function keeps nothing alive: the loop returns
     * at once, and the addon's cleanup hook releases the function during the
     * exit teardown after main returned. */
    (void)scr_loop_run(NULL);
    printf("p12 loop done\n");
    fflush(stdout);
    return 0;
  }
  if (mode != NULL && strcmp(mode, "tsfn-abort") == 0) {
    /* Runs the loop the way the program's own entry does, until no reffed
     * work is left: the two async works and the threadsafe function above
     * are all of it. The dispatcher that frees a closed threadsafe function
     * runs inside it. */
    (void)scr_loop_run(NULL);
    printf("p10 loop done\n");
    fflush(stdout);
    return 0;
  }
  /* Returning here tears the loop down while the addon's job and releases
   * are still running. */
  return 0;
}
