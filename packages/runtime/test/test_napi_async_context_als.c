/* Verifies that napi_async_init captures the active AsyncLocalStorage snapshot
 * and napi_make_callback / napi_open_callback_scope + napi_close_callback_scope
 * install it for the callback and restore the previous context afterward,
 * including when the callback throws, with zero leaked ScrAlsCtx snapshots. */
#include "../src/scr_runtime.h"
#include "../src/scr_napi.h"

#include <stdio.h>
#include <string.h>

static double g_als_id = 0;
static char g_thrown_seen[32] = "";

static ScrDyn *read_store_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_als_get(g_als_id);
}

static ScrDyn *read_store_and_throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrDyn *v = scr_als_get(g_als_id);
  if (v != NULL && v->kind == SCR_DYN_STR && v->v.str->len < sizeof g_thrown_seen) {
    memcpy(g_thrown_seen, v->v.str->data, v->v.str->len);
    g_thrown_seen[v->v.str->len] = '\0';
  } else {
    snprintf(g_thrown_seen, sizeof g_thrown_seen, "(other)");
  }
  scr_dyn_release(v);
  scr_throw_error_msg(SCR_ERR_ERROR, "boom", 4);
  return NULL;
}

static bool dyn_equals_cstr(const ScrDyn *v, const char *expected) {
  if (v == NULL || v->kind != SCR_DYN_STR) return false;
  size_t len = strlen(expected);
  return v->v.str->len == len && memcmp(v->v.str->data, expected, len) == 0;
}

static bool current_store_is(const char *expected) {
  ScrDyn *v = scr_als_get(g_als_id);
  bool ok = dyn_equals_cstr(v, expected);
  scr_dyn_release(v);
  return ok;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: %s <addon.node>\n", argv[0]);
    return 2;
  }
  scr_init();
  long als_before = scr_als_live_contexts();
  g_als_id = scr_als_new();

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
    fprintf(stderr, "addon failed to load\n");
    return 3;
  }

  ScrDyn *exports = scr_dyn_option_read(module, "exports", 7);
  ScrDyn *capture = scr_dyn_option_read(exports, "capture", 7);
  ScrDyn *run_mc = scr_dyn_option_read(exports, "runMakeCallback", 15);
  ScrDyn *run_cs = scr_dyn_option_read(exports, "runCallbackScope", 16);
  ScrDyn *destroy_all = scr_dyn_option_read(exports, "destroyAll", 10);

  ScrClosure *c1 = scr_closure_new(NULL, 0);
  ScrDyn *fn_read = scr_dyn_new_func(c1, read_store_thunk, 0, "()", "readStore");
  ScrClosure *c2 = scr_closure_new(NULL, 0);
  ScrDyn *fn_throw = scr_dyn_new_func(c2, read_store_and_throw_thunk, 0, "()", "readAndThrow");

  ScrStr *sa = scr_str_new("A", 1);
  ScrDyn *val_a = scr_dyn_new_str(sa);
  scr_str_release(sa);
  ScrStr *sb = scr_str_new("B", 1);
  ScrDyn *val_b = scr_dyn_new_str(sb);
  scr_str_release(sb);

  ScrDyn *slot0 = scr_dyn_new_num(0);
  ScrDyn *slot1 = scr_dyn_new_num(1);

  /* Capture slot 1 outside any ALS context (NULL snapshot). */
  ScrDyn *cap1 = scr_dyn_call(capture, &slot1, 1, "capture");
  scr_dyn_release(cap1);
  if (scr_exc_pending()) return 4;

  /* Capture slot 0 inside ALS context A. */
  ScrAlsCtx *outer_a = scr_als_enter(g_als_id, val_a);
  ScrDyn *cap0 = scr_dyn_call(capture, &slot0, 1, "capture");
  scr_dyn_release(cap0);
  scr_als_restore(outer_a);
  if (scr_exc_pending()) return 5;

  /* Enter ALS context B and dispatch slot 0 (context A) and slot 1 (none). */
  ScrAlsCtx *outer_b = scr_als_enter(g_als_id, val_b);

  /* 1. napi_make_callback with context A inside context B sees A, restores B. */
  {
    ScrDyn *argv2[2] = {slot0, fn_read};
    ScrDyn *res = scr_dyn_call(run_mc, argv2, 2, "runMakeCallback");
    bool ok = !scr_exc_pending() && dyn_equals_cstr(res, "A") && current_store_is("B");
    scr_dyn_release(res);
    if (!ok) {
      fprintf(stderr, "case 1 failed (make_callback A inside B)\n");
      return 6;
    }
  }

  /* 2. napi_make_callback with throwing callback sees A, still restores B. */
  {
    g_thrown_seen[0] = '\0';
    ScrDyn *argv2[2] = {slot0, fn_throw};
    ScrDyn *res = scr_dyn_call(run_mc, argv2, 2, "runMakeCallback");
    bool threw = res == NULL && scr_exc_pending();
    scr_dyn_release(res);
    scr_exc_clear();
    if (!threw || strcmp(g_thrown_seen, "A") != 0 || !current_store_is("B")) {
      fprintf(stderr, "case 2 failed (throwing make_callback: threw=%d seen=%s)\n", threw,
              g_thrown_seen);
      return 7;
    }
  }

  /* 3. napi_make_callback with empty-ALS context inside B sees undefined, restores B. */
  {
    ScrDyn *argv2[2] = {slot1, fn_read};
    ScrDyn *res = scr_dyn_call(run_mc, argv2, 2, "runMakeCallback");
    bool ok = !scr_exc_pending() && res != NULL && res->kind == SCR_DYN_UNDEF &&
              current_store_is("B");
    scr_dyn_release(res);
    if (!ok) {
      fprintf(stderr, "case 3 failed (make_callback empty context inside B)\n");
      return 8;
    }
  }

  /* 4. napi_open_callback_scope / napi_close_callback_scope A inside B sees A, restores B. */
  {
    ScrDyn *argv2[2] = {slot0, fn_read};
    ScrDyn *res = scr_dyn_call(run_cs, argv2, 2, "runCallbackScope");
    bool ok = !scr_exc_pending() && dyn_equals_cstr(res, "A") && current_store_is("B");
    scr_dyn_release(res);
    if (!ok) {
      fprintf(stderr, "case 4 failed (callback_scope A inside B)\n");
      return 9;
    }
  }

  /* 5. Throwing callback inside callback scope sees A, close restores B. */
  {
    g_thrown_seen[0] = '\0';
    ScrDyn *argv2[2] = {slot0, fn_throw};
    ScrDyn *res = scr_dyn_call(run_cs, argv2, 2, "runCallbackScope");
    bool threw = res == NULL && scr_exc_pending();
    scr_dyn_release(res);
    scr_exc_clear();
    if (!threw || strcmp(g_thrown_seen, "A") != 0 || !current_store_is("B")) {
      fprintf(stderr, "case 5 failed (throwing callback_scope: threw=%d seen=%s)\n", threw,
              g_thrown_seen);
      return 10;
    }
  }

  scr_als_restore(outer_b);

  /* Destroy captured async contexts and check zero ALS snapshot leaks. */
  ScrDyn *done = scr_dyn_call(destroy_all, NULL, 0, "destroyAll");
  scr_dyn_release(done);
  if (scr_exc_pending()) return 11;

  scr_dyn_release(slot0);
  scr_dyn_release(slot1);
  scr_dyn_release(val_a);
  scr_dyn_release(val_b);
  scr_dyn_release(fn_read);
  scr_dyn_release(fn_throw);
  scr_dyn_release(capture);
  scr_dyn_release(run_mc);
  scr_dyn_release(run_cs);
  scr_dyn_release(destroy_all);
  scr_dyn_release(exports);
  scr_dyn_release(module);

  long als_after = scr_als_live_contexts();
  if (als_after != als_before) {
    fprintf(stderr, "leaked ScrAlsCtx snapshots: before=%ld after=%ld\n", als_before, als_after);
    return 12;
  }

  printf("async context als ok\n");
  fflush(stdout);
  return 0;
}
