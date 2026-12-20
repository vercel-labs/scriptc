#include "scr_runtime.h"
#include "scr_napi.h"

#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

static long total = 0, failed = 0;

/* The platform loader's call count: an executable's own `dlopen` answers every
 * call the runtime makes, so a load that stops early attempts none. */
static int platform_loads;

void *dlopen(const char *filename, int flags) {
  static void *(*next_dlopen)(const char *, int);
  platform_loads++;
  if (next_dlopen == NULL) {
    next_dlopen = (void *(*)(const char *, int))dlsym(RTLD_NEXT, "dlopen");
  }
  if (next_dlopen == NULL) return NULL;
  return next_dlopen(filename, flags);
}

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrDyn *text(const char *value) {
  ScrStr *string = scr_str_new(value, strlen(value));
  ScrDyn *dyn = scr_dyn_new_str(string);
  scr_str_release(string);
  return dyn;
}

/* The pending exception's code and message, cleared. */
static bool take_error(const char *want_code, const char *want_message) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrError *error = caught->payload;
  bool ok = error->message->len == strlen(want_message) &&
            memcmp(error->message->data, want_message, error->message->len) == 0;
  if (want_code == NULL) {
    ok = ok && error->code == NULL;
  } else {
    ok = ok && error->code != NULL && error->code->len == strlen(want_code) &&
         memcmp(error->code->data, want_code, error->code->len) == 0;
  }
  if (!ok) {
    fprintf(stderr, "  got [%s] \"%.*s\" want [%s] \"%s\"\n",
            error->code != NULL ? error->code->data : "", (int)error->message->len,
            error->message->data, want_code != NULL ? want_code : "no code",
            want_message);
  }
  scr_caught_release(caught);
  return ok;
}

/* The pending exception's code, cleared; NULL means it carried none. */
static bool take_error_code(const char *want_code) {
  if (!scr_exc_pending()) return false;
  ScrCaught *caught = scr_exc_take();
  ScrError *error = caught->payload;
  bool ok;
  if (want_code == NULL) {
    ok = error->code == NULL;
  } else {
    ok = error->code != NULL && error->code->len == strlen(want_code) &&
         memcmp(error->code->data, want_code, error->code->len) == 0;
  }
  if (!ok) {
    fprintf(stderr, "  got code [%s] want [%s]\n", error->code != NULL ? error->code->data : "",
            want_code != NULL ? want_code : "none");
  }
  scr_caught_release(caught);
  return ok;
}

static int filename_reads;

static ScrDyn *throwing_filename(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  filename_reads++;
  static const char message[] = "filename getter";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* A module object carrying `exports`, plus a throwing `filename` accessor when
 * `throwing` is set. */
static ScrDyn *module_object(bool throwing) {
  ScrDyn *module = scr_dyn_new_obj();
  scr_dyn_obj_set(module, "exports", 7, scr_dyn_new_obj());
  if (throwing) {
    ScrClosure *closure = scr_closure_new(NULL, 0);
    ScrDyn *getter = scr_dyn_new_func(closure, throwing_filename, 0, "native:test", "filename");
    scr_dyn_obj_set_accessor(module, "filename", 8, getter, NULL);
  }
  return module;
}

/* The path names no shared object, so a load that reaches the platform loader
 * answers ERR_DLOPEN_FAILED after one attempt. A load that stops at the failed
 * read answers the getter's own error and attempts none. */
static void throwing_filename_stops_the_load(void) {
  ScrDyn *module = module_object(true);
  ScrDyn *path = text("/nonexistent/scriptc-dlopen-filename.node");
  filename_reads = 0;
  int loads_before = platform_loads;
  scr_process_dlopen(module, path, NULL, 2);
  check(filename_reads == 1, "the filename getter ran once");
  check(platform_loads == loads_before, "the platform loader was never called");
  check(take_error(NULL, "filename getter"),
        "the failed read answers the getter's error, not the loader's");
  check(!scr_exc_pending(), "the whole load left no exception pending");
  scr_dyn_release(path);
  scr_dyn_release(module);
}

static void absent_filename_still_loads(void) {
  ScrDyn *module = module_object(false);
  ScrDyn *path = text("/nonexistent/scriptc-dlopen-filename.node");
  int loads_before = platform_loads;
  scr_process_dlopen(module, path, NULL, 2);
  check(platform_loads == loads_before + 1, "a load with no path asks the platform loader once");
  check(take_error_code("ERR_DLOPEN_FAILED"),
        "a module without the member still reaches the platform loader");
  scr_dyn_release(path);
  scr_dyn_release(module);
}

int main(void) {
  scr_init();
  throwing_filename_stops_the_load();
  absent_filename_still_loads();
  printf("napi dlopen filename getter: %ld checks, %ld failed\n", total, failed);
  scr_context_cleanup();
  return failed == 0 ? 0 : 1;
}
