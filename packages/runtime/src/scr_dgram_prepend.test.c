/* A prepended untyped 'message' listener runs before the typed handlers the
 * socket already holds.
 *
 * The untyped dgram unit keeps its listeners in the emitter and puts one
 * proxy into the socket's own listener list, where the typed handlers are.
 * Node's prependListener puts the new listener first among all of them, typed
 * ones included, so a guard a program prepends has to see the datagram before
 * the handlers it screens; a proxy left at the position of the first untyped
 * listener runs after them instead. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "scr_dgram_private.h"
#include "scr_platform.h"
#include "scr_runtime.h"

/* The dgram units are optional: the fixture compiles the untyped one in and
 * answers the block-list matcher scr_net.c owns (this binary links no net
 * unit, and the cases below install no block list). */
bool scr_net_block_list_blocks(const ScrDyn *list, const char *ip, int family) {
  (void)list;
  (void)ip;
  (void)family;
  return false;
}
bool scr_net_is_block_list(const ScrDyn *value) {
  (void)value;
  return false;
}

/* The untyped unit only: scr_dgram.c is a separate translation unit here,
 * because both own private helpers of the same name. */
#include "scr_dgram_dyn.c"

static int failures;

static void check(bool ok, const char *what) {
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

/* A typed 'message' handler: the ABI the socket's own list carries. */
static void typed_message(ScrClosure *cb, ScrBytes *msg, ScrStr *addr, ScrStr *family, double port,
                          double size) {
  (void)cb;
  (void)msg;
  (void)addr;
  (void)family;
  (void)port;
  (void)size;
}

static ScrDyn *listener_closure(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Whether the socket's first 'message' listener is the untyped proxy: its
 * closure runs the unit's message adapter rather than a typed handler. */
static bool first_listener_is_dynamic(ScrDgramSocket *s) {
  if (s->msg_ls.n < 2) return false;
  return s->msg_ls.ls[0].fn != (void *)&typed_message;
}

int main(void) {
  ScrStr *type = scr_str_new("udp4", 4);
  ScrDyn *type_dyn = scr_dyn_new_str(type);
  ScrDgramSocket *s = scr_dgram_create_chk(type_dyn, NULL, NULL, NULL);
  scr_dyn_release(type_dyn);
  scr_str_release(type);
  assert(s != NULL);
  assert(!scr_exc_pending());

  /* A typed handler registers first, as a compiled program's do. */
  ScrClosure *typed = scr_closure_new((void *)typed_message, 0);
  scr_dgram_on_message(s, typed, typed_message, false);
  check(s->msg_ls.n == 1 && s->msg_ls.ls[0].fn == (void *)&typed_message,
        "the typed handler is the only listener");

  /* Then the program prepends an untyped one. */
  ScrDyn *handle = scr_dgram_to_dyn(s);
  ScrStr *key = scr_str_new("message", 7);
  ScrClosure *listener = scr_closure_new((void *)listener_closure, 0);
  ScrDyn *fn = scr_dyn_new_func(listener, listener_closure, 1, "native:test", "listener");
  ScrDyn *args[2] = {scr_dyn_new_str(key), fn};
  ScrDyn *result = scr_dgram_dynh_invoke(handle->v.handle.ptr, handle, "prependListener", args, 2,
                                        "prependListener");
  check(result != NULL && !scr_exc_pending(), "prependListener registers");
  check(s->msg_ls.n == 2, "the proxy joins the socket's list");
  check(first_listener_is_dynamic(s), "the prepended listener runs before the typed handler");
  scr_dyn_release(result);
  scr_dyn_release(args[0]);
  scr_dyn_release(fn);
  scr_dyn_release(handle);
  scr_str_release(key);

  scr_dgram_dyn_cleanup();
  scr_dgram_release(s);
  if (failures == 0) printf("dgram prepend checks passed\n");
  return failures == 0 ? 0 : 1;
}
