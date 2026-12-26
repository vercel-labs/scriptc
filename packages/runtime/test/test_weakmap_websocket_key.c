/* A WeakMap keyed by the WebSocket a program keeps per-connection state on.
 *
 * Node stores and reads back the entry: `const socket = new
 * WebSocket(url)`, `const controllers = new WeakMap()`,
 * `controllers.set(socket, controller)`, `controllers.get(socket) ===
 * controller`. The native runtime threw instead, at the `set`, because the
 * weak-key table listed the native handle kinds it could track the lifetime
 * of and the WebSocket was not among them: "Weak collection keys of this
 * native reference type have no weak lifetime lowering [SC2020]".
 *
 * The socket's object is a collector node: it traces its listeners and frees
 * through scr_cyc_free, which reports the free to the weak tables, so its
 * entries end with the socket exactly like a net.Socket's. This fixture pins
 * the whole shape at the runtime's own API: the constructor answers a
 * WebSocket handle, the map stores under it, has/get answer for the same
 * socket, and get answers undefined for another key. */

#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

static void check(const char *label, const char *detail, int ok) {
  if (!ok) failures++;
  printf("%s %s %s\n", label, ok ? "ok" : "FAILED", detail);
}

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

static ScrDyn *call(ScrDyn *map, const char *method, ScrDyn *const *args, size_t argc) {
  return scr_dyn_handle_ops_of(map)->invoke(map->v.handle.ptr, map, method, args, argc, method);
}

int main(void) {
  /* The executable lane's own start: registers the reference-count audit at
   * exit (this fixture builds with SCR_RC_AUDIT), so a value the map failed
   * to release is reported as well as asserted. */
  scr_init();
  /* const socket = new WebSocket('ws://127.0.0.1:9') */
  ScrDyn *url = text_value("ws://127.0.0.1:9");
  ScrDyn *socket = scr_websocket_new(url, scr_dyn_undefined());
  scr_dyn_release(url);
  if (!socket || scr_exc_pending()) {
    printf("socket FAILED construction answered %s\n", scr_exc_pending() ? "an exception" : "null");
    return 1;
  }

  /* const controllers = new WeakMap() */
  ScrDyn *controllers = scr_weak_map_new(scr_dyn_undefined());
  ScrDyn *controller = scr_dyn_new_obj();

  /* controllers.set(socket, controller) */
  ScrDyn *set_args[2] = {socket, controller};
  ScrDyn *stored = call(controllers, "set", set_args, 2);
  int set_ok = stored == controllers && !scr_exc_pending();
  if (stored) scr_dyn_release(stored);

  /* controllers.has(socket) */
  ScrDyn *found = set_ok ? call(controllers, "has", &socket, 1) : NULL;
  int has_ok = found && found->kind == SCR_DYN_BOOL && found->v.b && !scr_exc_pending();
  if (found) scr_dyn_release(found);

  /* controllers.get(socket) === controller */
  ScrDyn *got = set_ok ? call(controllers, "get", &socket, 1) : NULL;
  int get_ok = got == controller && !scr_exc_pending();
  if (got) scr_dyn_release(got);

  /* controllers.get(anotherValue) is undefined, as in Node. */
  ScrDyn *other = scr_dyn_new_obj();
  ScrDyn *missing = set_ok ? call(controllers, "get", &other, 1) : NULL;
  int missing_ok = missing && missing->kind == SCR_DYN_UNDEF && !scr_exc_pending();
  if (missing) scr_dyn_release(missing);
  scr_dyn_release(other);

  check("websocket-key", set_ok ? "set=ok" : "set=threw", set_ok);
  check("websocket-has", has_ok ? "has=true" : "has=false", has_ok);
  check("websocket-get", get_ok ? "get=controller" : "get=another", get_ok);
  check("websocket-missing", missing_ok ? "missing=undefined" : "missing=another", missing_ok);

  /* The constructor parks the dial in a timer whose closure holds the socket,
   * so the socket outlives this fixture's box until that timer is cancelled.
   * Drop the box, cancel the dial, and the socket's free is the weak
   * collection's cue: the map, still live, must give up the value it alone
   * retained, leaving this fixture's single reference. */
  scr_dyn_release(socket);
  scr_timers_teardown();
  char detail[48];
  snprintf(detail, sizeof detail, "controller-refs=%zu", (size_t)controller->rc);
  check("websocket-released", detail, controller->rc == 1);

  scr_dyn_release(controller);
  scr_dyn_release(controllers);
  if (failures != 0) {
    printf("%d case(s) failed\n", failures);
    return 1;
  }
  printf("weak map websocket key checks passed\n");
  return 0;
}
