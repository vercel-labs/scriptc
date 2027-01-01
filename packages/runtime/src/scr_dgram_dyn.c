/* node:dgram sockets as checked-dynamic values (SCR_DYNH_DGRAM_SOCKET):
 * the handle ops, the untyped listener registry and the method values. A
 * unit of its own so programs that never box a socket link none of it
 * (native-toolchain gating: the dgramDyn runtime feature). */
#include "scr_platform.h"
#include "scr_runtime.h"
#include "scr_dgram_private.h"
#include "scr_optional.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void scr_dgram_dyn_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

/* The native lists' firing snapshot (scr_dgram.c's discipline): entries
 * retained; once entries leave the live list before their callbacks run. */
static size_t scr_dgram_dyn_snapshot(ScrDgramLs *l, ScrDgramL **out) {
  size_t n = l->n;
  if (n == 0) {
    *out = NULL;
    return 0;
  }
  ScrDgramL *snap = malloc(n * sizeof *snap);
  if (!snap) scr_dgram_dyn_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = l->ls[i];
    scr_closure_retain(snap[i].cb);
  }
  size_t w = 0;
  for (size_t i = 0; i < l->n; i++) {
    if (l->ls[i].once) {
      scr_closure_release(l->ls[i].cb);
    } else {
      l->ls[w++] = l->ls[i];
    }
  }
  l->n = w;
  *out = snap;
  return n;
}

static void scr_dgram_dyn_ls_drop(ScrDgramLs *l) {
  for (size_t i = 0; i < l->n; i++) scr_closure_release(l->ls[i].cb);
  free(l->ls);
  l->ls = NULL;
  l->n = l->cap = 0;
}

/* ── checked-dynamic dgram sockets (SCR_DYNH_DGRAM_SOCKET) ─────────────
 * A socket crosses into untyped code (`socket.on.bind(socket)` in a
 * package, an untyped binding) as a handle box over a refcounted entry
 * that holds the socket and one EventEmitter registry
 * (scr_events_emitter.c), so the boxes of one socket share their identity
 * and listener state. This unit links only when a program converts a
 * socket to or from an untyped value.
 *
 * Listeners. The registry is the emitter's: per-name buckets in Node's
 * key order, the once wrappers rawListeners answers, the meta events and
 * the leak warning all come from there. The five events the runtime fires
 * itself also carry ONE proxy closure in the socket's own list, attached
 * when the event's first listener arrives and detached with its last, so a
 * runtime event reaches the untyped listeners beside typed ones. The
 * registry outlives the socket's settlement ('close' drops the native
 * lists to break cycles): Node keeps listeners after close, and an
 * `emit('error', e)` afterwards still reaches them.
 *
 * emit(event, ...args) is the emitter's own dispatch: it runs the
 * listeners in registration order, delivers the meta events, and keeps
 * Node's 'error' contract (an 'error' nobody listens to throws the emitted
 * value). A typed 'message' listener cannot take untyped values, so that
 * emit throws the not-supported Error. */

enum {
  SCR_DGRAM_EV_MESSAGE,
  SCR_DGRAM_EV_ERROR,
  SCR_DGRAM_EV_CLOSE,
  SCR_DGRAM_EV_LISTENING,
  SCR_DGRAM_EV_CONNECT,
  SCR_DGRAM_EV_COUNT
};

static const char *const scr_dgram_ev_names[SCR_DGRAM_EV_COUNT] = {
  "message", "error", "close", "listening", "connect",
};

/* The bind completion pair's captures: the entry and the program's
 * callback. */
enum { SCR_DGRAM_BIND_TARGET = 0, SCR_DGRAM_BIND_CB, SCR_DGRAM_BIND_CAPS };

typedef struct ScrDgramDyn {
  size_t rc;
  ScrDgramSocket *s;
  ScrEmitter *em;
  bool attached[SCR_DGRAM_EV_COUNT];
  ScrClosure *bind_listening;
  ScrClosure *bind_error;
  bool binding;
  bool cleaned;
  struct ScrDgramDyn *next;
} ScrDgramDyn;

static SCR_TL ScrDgramDyn *scr_dgram_dyns = NULL;
static SCR_TL ScrDyn *scr_dgram_dyn_methods = NULL;

static void scr_dgram_dyn_bind_clear(ScrDgramDyn *e);

static void *scr_dgram_dyn_retain_v(void *p) {
  ScrDgramDyn *e = (ScrDgramDyn *)p;
  e->rc++;
  return e;
}

static void scr_dgram_dyn_release_v(void *p) {
  ScrDgramDyn *e = (ScrDgramDyn *)p;
  if (--e->rc != 0) return;
  ScrDgramDyn **link = &scr_dgram_dyns;
  while (*link && *link != e) link = &(*link)->next;
  if (*link) *link = e->next;
  scr_closure_release(e->bind_listening);
  scr_closure_release(e->bind_error);
  if (e->em != NULL) {
    scr_emitter_observe(e->em, NULL, NULL);
    scr_emitter_release(e->em);
  }
  scr_dgram_release(e->s);
  free(e);
}

static bool scr_dgram_dyn_name_is(const ScrStr *name, const char *text) {
  size_t n = strlen(text);
  return !scr_str_is_symbol_key(name) && name->len == n && memcmp(name->data, text, n) == 0;
}

/* The native event index a registry key names, or -1 for a name of the
 * program's own. */
static int scr_dgram_dyn_ev_of_key(const ScrStr *name) {
  for (int i = 0; i < SCR_DGRAM_EV_COUNT; i++) {
    if (scr_dgram_dyn_name_is(name, scr_dgram_ev_names[i])) return i;
  }
  return -1;
}

static ScrDgramLs *scr_dgram_native_list(ScrDgramSocket *s, int ev) {
  switch (ev) {
  case SCR_DGRAM_EV_MESSAGE: return &s->msg_ls;
  case SCR_DGRAM_EV_ERROR: return &s->err_ls;
  case SCR_DGRAM_EV_CLOSE: return &s->close_ls;
  case SCR_DGRAM_EV_LISTENING: return &s->listening_ls;
  default: return &s->conn_ls;
  }
}

/* Emits one runtime event into the registry, with the socket as `this`. */
static void scr_dgram_dyn_fire(ScrClosure *cb, int ev, ScrDyn *const *args, size_t argc) {
  ScrDgramDyn *e = (ScrDgramDyn *)scr_box_get_ref(cb->caps[0]);
  ScrStr *name = scr_str_new(scr_dgram_ev_names[ev], strlen(scr_dgram_ev_names[ev]));
  scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
  (void)scr_emitter_emit_any(e->em, name, args, argc);
  scr_dyn_this_pop();
  scr_str_release(name);
  scr_dgram_dyn_release_v(e);
}

static void scr_dgram_dyn_fire_message(ScrClosure *cb, ScrBytes *msg, ScrStr *addr,
                                       ScrStr *family, double port, double size) {
  ScrDyn *rinfo = scr_dyn_new_obj();
  scr_dyn_obj_set(rinfo, "address", 7, scr_dyn_new_str(addr));
  scr_dyn_obj_set(rinfo, "family", 6, scr_dyn_new_str(family));
  scr_dyn_obj_set(rinfo, "port", 4, scr_dyn_new_num(port));
  scr_dyn_obj_set(rinfo, "size", 4, scr_dyn_new_num(size));
  ScrDyn *args[2] = { scr_dyn_new_bytes(msg), rinfo };
  scr_dgram_dyn_fire(cb, SCR_DGRAM_EV_MESSAGE, args, 2);
  scr_dyn_release(args[0]);
  scr_dyn_release(rinfo);
}

/* A runtime 'error' (msg) or an emitted one (scr_event_error_payload). */
static void scr_dgram_dyn_fire_error(ScrClosure *cb, ScrStr *msg) {
  ScrDyn *err;
  if (scr_event_error_payload != NULL) {
    err = scr_dyn_from_error(scr_event_error_payload);
  } else {
    ScrError *e = scr_error_new(0 /* Error */, msg);
    err = scr_dyn_from_error(e);
    scr_error_release(e);
  }
  ScrDyn *args[1] = { err };
  scr_dgram_dyn_fire(cb, SCR_DGRAM_EV_ERROR, args, 1);
  scr_dyn_release(err);
}

static void scr_dgram_dyn_fire_close(ScrClosure *cb) {
  scr_dgram_dyn_fire(cb, SCR_DGRAM_EV_CLOSE, NULL, 0);
}
static void scr_dgram_dyn_fire_listening(ScrClosure *cb) {
  scr_dgram_dyn_fire(cb, SCR_DGRAM_EV_LISTENING, NULL, 0);
}
static void scr_dgram_dyn_fire_connect(ScrClosure *cb) {
  scr_dgram_dyn_fire(cb, SCR_DGRAM_EV_CONNECT, NULL, 0);
}

/* The socket's own adapter for each of its five events. */
static void *const scr_dgram_dyn_fires[SCR_DGRAM_EV_COUNT] = {
  (void *)&scr_dgram_dyn_fire_message, (void *)&scr_dgram_dyn_fire_error,
  (void *)&scr_dgram_dyn_fire_close,   (void *)&scr_dgram_dyn_fire_listening,
  (void *)&scr_dgram_dyn_fire_connect,
};

/* Whether a native list entry is the event's untyped proxy: its closure
 * runs one of the five adapters. */
static bool scr_dgram_is_proxy(const ScrDgramL *l) {
  for (int ev = 0; ev < SCR_DGRAM_EV_COUNT; ev++) {
    if (l->cb->fn == scr_dgram_dyn_fires[ev]) return true;
  }
  return false;
}

/* removeAllListeners also clears the listeners typed code registered: the
 * registry never held them. */
static void scr_dgram_dyn_drop_typed(ScrDgramDyn *e, int ev) {
  ScrDgramSocket *s = e->s;
  if (ev < 0 || s->close_emitted) return;
  ScrDgramLs *l = scr_dgram_native_list(s, ev);
  for (size_t i = 0; i < l->n;) {
    if (scr_dgram_is_proxy(&l->ls[i])) {
      i++;
      continue;
    }
    scr_closure_release(l->ls[i].cb);
    memmove(&l->ls[i], &l->ls[i + 1], (l->n - i - 1) * sizeof *l->ls);
    l->n--;
  }
  if (ev == SCR_DGRAM_EV_MESSAGE) scr_dgram_rearm(s);
}

/* Takes the event's proxy out of the socket's own list. */
static void scr_dgram_dyn_detach(ScrDgramDyn *e, int ev) {
  ScrDgramSocket *s = e->s;
  e->attached[ev] = false;
  if (s->close_emitted) return;
  ScrDgramLs *l = scr_dgram_native_list(s, ev);
  for (size_t i = 0; i < l->n; i++) {
    if (l->ls[i].cb->fn != scr_dgram_dyn_fires[ev]) continue;
    ScrClosure *cb = l->ls[i].cb;
    memmove(&l->ls[i], &l->ls[i + 1], (l->n - i - 1) * sizeof *l->ls);
    l->n--;
    if (ev == SCR_DGRAM_EV_MESSAGE) scr_dgram_rearm(s);
    scr_closure_release(cb);
    return;
  }
}

/* Puts the event's proxy into the socket's own list, at the position the
 * event's first untyped listener holds. */
static void scr_dgram_dyn_attach(ScrDgramDyn *e, int ev) {
  ScrDgramSocket *s = e->s;
  if (e->attached[ev]) return;
  if (s->close_emitted) {
    e->attached[ev] = false;
    return;
  }
  ScrClosure *proxy = scr_closure_new(scr_dgram_dyn_fires[ev], 1);
  proxy->caps[0] = scr_box_new_obj(&scr_dgram_dyn_retain_v, &scr_dgram_dyn_release_v, NULL);
  scr_box_set_ref(proxy->caps[0], scr_dgram_dyn_retain_v(e));
  e->attached[ev] = true;
  switch (ev) {
  case SCR_DGRAM_EV_MESSAGE: scr_dgram_on_message(s, proxy, &scr_dgram_dyn_fire_message, false); break;
  case SCR_DGRAM_EV_ERROR: scr_dgram_on_error(s, proxy, &scr_dgram_dyn_fire_error, false); break;
  case SCR_DGRAM_EV_CLOSE: scr_dgram_on_close(s, proxy, false); break;
  case SCR_DGRAM_EV_LISTENING: scr_dgram_on_listening(s, proxy, false); break;
  default: scr_dgram_on_connect(s, proxy, false); break;
  }
}

/* The registry's empty/nonempty observation: a native event carries its
 * proxy exactly while it has an untyped listener. */
static void scr_dgram_dyn_observe(void *context, const ScrStr *name, bool present) {
  ScrDgramDyn *e = (ScrDgramDyn *)context;
  int ev = scr_dgram_dyn_ev_of_key(name);
  if (ev < 0 || e->attached[ev] == present) return;
  if (present) scr_dgram_dyn_attach(e, ev);
  else scr_dgram_dyn_detach(e, ev);
}

/* A prepended untyped listener runs before every listener the socket already
 * holds, so the event's proxy moves to the front of the native list. Node's
 * prependListener puts the new listener first among all of them, typed ones
 * included; leaving the proxy where the first untyped listener put it would
 * run it after the typed handlers that registered earlier — a packet guard a
 * program prepends would then see the datagram after the handlers it was
 * meant to screen. */
static void scr_dgram_dyn_proxy_first(ScrDgramDyn *e, int ev) {
  if (ev < 0 || ev >= SCR_DGRAM_EV_COUNT || !e->attached[ev]) return;
  if (e->s->close_emitted) return;
  ScrDgramLs *l = scr_dgram_native_list(e->s, ev);
  size_t at = l->n;
  for (size_t i = 0; i < l->n; i++) {
    if (l->ls[i].cb->fn == scr_dgram_dyn_fires[ev]) {
      at = i;
      break;
    }
  }
  if (at == 0 || at == l->n) return;
  ScrDgramL moved = l->ls[at];
  memmove(&l->ls[1], &l->ls[0], at * sizeof *l->ls);
  l->ls[0] = moved;
}

/* Whether the named event also has a typed listener, whose closure has no
 * checked-dynamic function value. */
static bool scr_dgram_dyn_event_has_typed(const ScrDgramDyn *e, int ev) {
  const ScrDgramSocket *s = e->s;
  if (ev < 0 || s->close_emitted) return false;
  const ScrDgramLs *l = scr_dgram_native_list((ScrDgramSocket *)s, ev);
  for (size_t i = 0; i < l->n; i++) {
    if (!scr_dgram_is_proxy(&l->ls[i])) return true;
  }
  return false;
}

/* The typed listeners of a native event, which the registry does not hold:
 * listenerCount answers them beside the untyped ones, as Node counts the
 * socket's whole list. */
static double scr_dgram_dyn_typed_count(const ScrDgramDyn *e, const ScrStr *key) {
  int ev = scr_dgram_dyn_ev_of_key(key);
  if (ev < 0 || e->s->close_emitted) return 0;
  const ScrDgramLs *l = scr_dgram_native_list((ScrDgramSocket *)e->s, ev);
  double n = 0;
  for (size_t i = 0; i < l->n; i++) {
    if (!scr_dgram_is_proxy(&l->ls[i])) n++;
  }
  return n;
}

static bool scr_dgram_dyn_has_typed(const ScrDgramDyn *e) {
  for (int ev = 0; ev < SCR_DGRAM_EV_COUNT; ev++) {
    if (scr_dgram_dyn_event_has_typed(e, ev)) return true;
  }
  return false;
}

static bool scr_dgram_dyn_refuse_typed(const char *member) {
  char msg[160];
  int n = snprintf(msg, sizeof msg,
                   "%s() through an untyped value of a dgram Socket with a typed listener is not "
                   "supported yet",
                   member);
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
  return false;
}

/* The message text a typed 'error' listener receives for an emitted
 * value: an Error's message, any other value's string. +1, or NULL with
 * the conversion's exception pending. */
static ScrStr *scr_dgram_emit_text(const ScrDyn *v) {
  ScrError *err = scr_errdyn_err_of(v);
  if (err != NULL) {
    ScrStr *m = scr_str_retain(err->message);
    scr_error_release(err);
    return m;
  }
  return scr_dyn_to_string(v, NULL);
}

/* The registry's emit for a runtime event while the socket still fires
 * natively: the socket's list holds the typed listeners and the event's
 * proxy in registration order. */
static bool scr_dgram_dyn_emit_native(ScrDgramDyn *e, int ev, ScrDyn *const *rest, size_t nrest) {
  ScrDgramSocket *s = e->s;
  bool had = false;
  ScrDgramL *snap;
  size_t n = scr_dgram_dyn_snapshot(scr_dgram_native_list(s, ev), &snap);
  ScrError *payload = NULL;
  ScrStr *text = NULL;
  for (size_t i = 0; i < n; i++) {
    ScrClosure *cb = snap[i].cb;
    if (scr_exc_pending()) {
      scr_closure_release(cb);
      continue;
    }
    had = true;
    if (scr_dgram_is_proxy(&snap[i])) {
      scr_dgram_dyn_fire(cb, ev, rest, nrest);
    } else if (ev == SCR_DGRAM_EV_ERROR) {
      const ScrDyn *er = nrest > 0 ? rest[0] : scr_dyn_undefined();
      if (text == NULL) {
        payload = scr_errdyn_err_of(er);
        text = scr_dgram_emit_text(er);
      }
      if (text != NULL) {
        ScrError *saved = scr_event_error_payload;
        scr_event_error_payload = payload;
        ((ScrChildErrFn)snap[i].fn)(cb, text);
        scr_event_error_payload = saved;
      }
    } else {
      ((void (*)(ScrClosure *))cb->fn)(cb);
    }
    scr_closure_release(cb);
  }
  free(snap);
  if (payload != NULL) scr_error_release(payload);
  scr_str_release(text);
  if (ev == SCR_DGRAM_EV_MESSAGE) scr_dgram_rearm(s);
  return had;
}

/* emit(event, ...args): true when the event had listeners. */
static ScrDyn *scr_dgram_dyn_emit(ScrDgramDyn *e, ScrDyn *const *args, size_t argc) {
  const ScrDyn *name_value = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *const *rest = argc > 1 ? args + 1 : NULL;
  size_t nrest = argc > 1 ? argc - 1 : 0;
  ScrStr *key = scr_emitter_name_dyn(name_value);
  if (key == NULL) return NULL;
  int ev = scr_dgram_dyn_ev_of_key(key);
  ScrDgramSocket *s = e->s;
  bool native = ev >= 0 && !s->close_emitted;
  if (ev == SCR_DGRAM_EV_MESSAGE && scr_dgram_dyn_event_has_typed(e, ev)) {
    static const char msg[] =
      "emit('message') on a dynamic dgram Socket with a typed 'message' listener is not "
      "supported yet";
    scr_str_release(key);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
    return NULL;
  }
  bool had;
  if (native && scr_dgram_dyn_event_has_typed(e, ev)) {
    had = scr_dgram_dyn_emit_native(e, ev, rest, nrest);
  } else {
    scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
    had = scr_emitter_emit_any(e->em, key, rest, nrest);
    scr_dyn_this_pop();
  }
  scr_str_release(key);
  return scr_exc_pending() ? NULL : scr_dyn_new_bool(had);
}

/* address() as Node's { address, family, port } object. */
static ScrDyn *scr_dgram_dyn_address(ScrDgramSocket *s) {
  ScrStr *ip = scr_dgram_addr_ip(s);
  if (ip == NULL) return NULL;
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set(o, "address", 7, scr_dyn_new_str(ip));
  scr_str_release(ip);
  ScrStr *family = scr_dgram_addr_family(s);
  scr_dyn_obj_set(o, "family", 6, scr_dyn_new_str(family));
  scr_str_release(family);
  scr_dyn_obj_set(o, "port", 4, scr_dyn_new_num(scr_dgram_addr_port(s)));
  return o;
}

/* remoteAddress() as Node's { address, family, port } object. */
static ScrDyn *scr_dgram_dyn_remote_address(ScrDgramSocket *s) {
  ScrStr *ip = scr_dgram_remote_ip(s);
  if (ip == NULL) return NULL;
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set(o, "address", 7, scr_dyn_new_str(ip));
  scr_str_release(ip);
  ScrStr *family = scr_dgram_remote_family(s);
  scr_dyn_obj_set(o, "family", 6, scr_dyn_new_str(family));
  scr_str_release(family);
  scr_dyn_obj_set(o, "port", 4, scr_dyn_new_num(scr_dgram_remote_port(s)));
  return o;
}

/* Node's validateNumber for a socket option's argument. */
static bool scr_dgram_dyn_number_arg(const ScrDyn *v, const char *name, double *out) {
  if (v->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail(name, "of type number", v);
    return false;
  }
  *out = v->v.num;
  return true;
}

/* Node's validateString for a socket option's argument. */
static bool scr_dgram_dyn_string_arg(const ScrDyn *v, const char *name, ScrStr **out) {
  if (v->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail(name, "of type string", v);
    return false;
  }
  *out = v->v.str;
  return true;
}

/* bind's port expression `port || 0` before V8's ToInt32: the ToNumber
 * of a non-nullish argument, 0 when it is falsy or converts to NaN. */
static double scr_dgram_dyn_bind_port(const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) return 0;
  if (v->kind == SCR_DYN_NUM) return v->v.num;
  if (v->kind == SCR_DYN_STR) return scr_string_to_number(v->v.str);
  if (!scr_dyn_truthy(v)) return 0;
  double n = 0;
  if (!scr_dyn_number_coerce_js(v, &n)) return 0;
  return n == n ? n : 0;
}

/* validatePort(port, 'Port', false) over an untyped port: a number, or a
 * numeric string, in 1..65535. */
static bool scr_dgram_dyn_port(const ScrDyn *v, double *out) {
  double p = NAN;
  bool numeric = (v->kind == SCR_DYN_NUM || v->kind == SCR_DYN_STR) &&
                 scr_dyn_number_coerce_js(v, &p);
  if (v->kind == SCR_DYN_STR && v->v.str->len == 0) numeric = false;
  if (!numeric || !(p >= 1 && p < 65536) || trunc(p) != p) {
    char detail[256], msg[320];
    const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
    int n = snprintf(msg, sizeof msg, "Port should be > 0 and < 65536. Received %s.", d);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_SOCKET_BAD_PORT");
    return false;
  }
  *out = p;
  return true;
}

/* Drops the bind completion pair: both registry entries and the entry's
 * two references, so a pair an abandoned or failed bind left behind holds
 * neither the entry nor its callback. */
static void scr_dgram_dyn_bind_clear(ScrDgramDyn *e) {
  e->binding = false;
  ScrClosure *listening = e->bind_listening;
  ScrClosure *error = e->bind_error;
  e->bind_listening = NULL;
  e->bind_error = NULL;
  if (listening != NULL) {
    if (e->em != NULL) {
      ScrStr *name = scr_str_new("listening", 9);
      scr_emitter_release(scr_emitter_off(e->em, name, listening));
      scr_str_release(name);
    }
    scr_closure_release(listening);
  }
  if (error != NULL) {
    if (e->em != NULL) {
      scr_emitter_release(scr_emitter_off(e->em, scr_emitter_error_monitor(), error));
    }
    scr_closure_release(error);
  }
}

/* Node's onListening: it drops the bind's errorMonitor pair, then runs the
 * program's callback with the socket as `this`. */
static ScrDyn *scr_dgram_dyn_bind_listening(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  ScrDgramDyn *e = (ScrDgramDyn *)scr_box_get_ref(cb->caps[SCR_DGRAM_BIND_TARGET]);
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(cb->caps[SCR_DGRAM_BIND_CB]);
  scr_dgram_dyn_bind_clear(e);
  scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
  ScrDyn *answer = scr_dyn_call(fn, args, argc, "listener");
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  scr_dgram_dyn_release_v(e);
  return answer;
}

/* Node's removeListeners: a failed bind takes the pair away, and the
 * failure itself reaches the socket's own 'error' listeners. */
static ScrDyn *scr_dgram_dyn_bind_error(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrDgramDyn *e = (ScrDgramDyn *)scr_box_get_ref(cb->caps[SCR_DGRAM_BIND_TARGET]);
  scr_dgram_dyn_bind_clear(e);
  scr_dgram_dyn_release_v(e);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Node installs both before it reads the options, so a getter the program
 * defines sees the pair, and a bind that fails takes them away again. */
static void scr_dgram_dyn_bind_watch(ScrDgramDyn *e, const ScrDyn *cb) {
  scr_closure_release(e->bind_listening);
  scr_closure_release(e->bind_error);
  e->bind_listening = scr_closure_new((void *)&scr_dgram_dyn_bind_listening, SCR_DGRAM_BIND_CAPS);
  e->bind_error = scr_closure_new((void *)&scr_dgram_dyn_bind_error, SCR_DGRAM_BIND_CAPS);
  ScrClosure *pairs[2] = { e->bind_listening, e->bind_error };
  for (size_t i = 0; i < 2; i++) {
    pairs[i]->caps[SCR_DGRAM_BIND_TARGET] =
        scr_box_new_obj(&scr_dgram_dyn_retain_v, &scr_dgram_dyn_release_v, NULL);
    scr_box_set_ref(pairs[i]->caps[SCR_DGRAM_BIND_TARGET], scr_dgram_dyn_retain_v(e));
  }
  e->bind_listening->caps[SCR_DGRAM_BIND_CB] =
      scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(e->bind_listening->caps[SCR_DGRAM_BIND_CB], scr_dyn_retain((ScrDyn *)cb));
  ScrStr *listening = scr_str_new("listening", 9);
  ScrDyn *on_listening =
      scr_dyn_new_func(scr_closure_retain(e->bind_listening), &scr_dgram_dyn_bind_listening, 0,
                       "()", "onListening");
  ScrDyn *on_error =
      scr_dyn_new_func(scr_closure_retain(e->bind_error), &scr_dgram_dyn_bind_error, 1, "(ex)",
                       "removeListeners");
  scr_emitter_release(scr_emitter_on_any(e->em, scr_emitter_error_monitor(), on_error, false, false));
  scr_emitter_release(scr_emitter_on_any(e->em, listening, on_listening, true, false));
  scr_dyn_release(on_listening);
  scr_dyn_release(on_error);
  scr_str_release(listening);
}

/* The runtime's bind settlement notification: a bound socket retires the
 * attempt flag and lets its bind callback run, whether or not a callback
 * exists; a failure or a close retires the attempt and its pair. It runs
 * before the event's listeners, so a retry from any of them succeeds. */
static void scr_dgram_dyn_settle(ScrDgramSocket *s, ScrDgramSettlement how) {
  ScrDgramDyn *e = scr_dgram_dyns;
  while (e && e->s != s) e = e->next;
  bool awaiting = e != NULL && (e->binding || e->bind_listening != NULL || e->bind_error != NULL);
  if (!awaiting) return;
  if (how != SCR_DGRAM_SETTLED_LISTENING) {
    scr_dgram_dyn_bind_clear(e);
    return;
  }
  e->binding = false;
  if (e->bind_listening != NULL) {
    ScrStr *name = scr_str_new("listening", 9);
    double held = scr_emitter_listener_count_fn(e->em, name, e->bind_listening);
    scr_str_release(name);
    if (held == 0) scr_dgram_dyn_bind_clear(e);
  }
}

/* bind([port[, address]][, callback]) and bind(options[, callback]):
 * Node's state check, then its completion pair, then the options. */
static ScrDyn *scr_dgram_dyn_bind(ScrDgramDyn *e, ScrDyn *self, ScrDyn *const *args,
                                  size_t argc) {
  ScrDgramSocket *s = e->s;
  const ScrDyn *first = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *cb = argc > 0 && args[argc - 1]->kind == SCR_DYN_FUNC ? args[argc - 1] : NULL;
  if (s->closing || s->close_emitted) {
    scr_dgram_throw("Not running");
    return NULL;
  }
  if (s->bound || e->binding) {
    scr_dgram_throw("Socket is already bound");
    return NULL;
  }
  e->binding = true;
  if (cb != NULL) scr_dgram_dyn_bind_watch(e, cb);
  if (first->kind != SCR_DYN_NULL && scr_dyn_is_object(first)) {
    scr_dgram_bind_opts(s, first, NULL);
    if (scr_exc_pending()) {
      scr_dgram_dyn_bind_clear(e);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  const ScrDyn *address = argc > 1 ? args[1] : scr_dyn_undefined();
  if (address->kind == SCR_DYN_FUNC) address = scr_dyn_undefined();
  if (address->kind != SCR_DYN_UNDEF && address->kind != SCR_DYN_NULL &&
      address->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("hostname", "of type string", address);
    scr_dgram_dyn_bind_clear(e);
    return NULL;
  }
  double port = scr_dgram_dyn_bind_port(first);
  if (scr_exc_pending()) {
    scr_dgram_dyn_bind_clear(e);
    return NULL;
  }
  ScrStr *host = address->kind == SCR_DYN_STR ? scr_str_retain(address->v.str) : scr_str_new("", 0);
  scr_dgram_bind(s, port, host, NULL);
  scr_str_release(host);
  if (scr_exc_pending()) {
    scr_dgram_dyn_bind_clear(e);
    return NULL;
  }
  return scr_dyn_retain(self);
}

/* connect(port[, address][, callback]): Node's port and address ladder
 * first; the runtime registers the callback as once('connect'), answers a
 * refused address through it, and refuses a truthy non-function there. */
static ScrDyn *scr_dgram_dyn_connect(ScrDgramDyn *e, ScrDyn *const *args, size_t argc) {
  const ScrDyn *portv = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *address = argc > 1 ? args[1] : scr_dyn_undefined();
  const ScrDyn *cb = argc > 2 ? args[2] : scr_dyn_undefined();
  if (address->kind == SCR_DYN_FUNC) {
    cb = address;
    address = scr_dyn_undefined();
  }
  double port;
  if (!scr_dgram_dyn_port(portv, &port)) return NULL;
  if (address->kind != SCR_DYN_UNDEF && address->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("address", "of type string", address);
    return NULL;
  }
  ScrStr *host = address->kind == SCR_DYN_STR ? scr_str_retain(address->v.str) : scr_str_new("", 0);
  scr_dgram_connect_dyn(e->s, port, host, scr_dyn_retain((ScrDyn *)cb));
  scr_str_release(host);
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/* addMembership/dropMembership: the group as ToString, the interface too
 * when the argument is given. */
static ScrDyn *scr_dgram_dyn_membership(ScrDgramDyn *e, bool join, ScrDyn *const *args,
                                        size_t argc) {
  const ScrDyn *groupv = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *ifacev = argc > 1 ? args[1] : scr_dyn_undefined();
  ScrStr *group = scr_dyn_truthy(groupv) ? scr_dyn_string_coerce(groupv) : scr_str_new("", 0);
  if (group == NULL) return NULL;
  bool has_iface = ifacev->kind != SCR_DYN_UNDEF && ifacev->kind != SCR_DYN_NULL;
  ScrStr *iface = has_iface ? scr_dyn_string_coerce(ifacev) : NULL;
  if (has_iface && iface == NULL) {
    scr_str_release(group);
    return NULL;
  }
  if (join) scr_dgram_add_membership(e->s, group, iface, has_iface);
  else scr_dgram_drop_membership(e->s, group, iface, has_iface);
  scr_str_release(group);
  scr_str_release(iface);
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/* addSourceSpecificMembership/dropSourceSpecificMembership(source, group[,
 * iface]): both addresses are validateString's. */
static ScrDyn *scr_dgram_dyn_source_membership(ScrDgramDyn *e, bool join, ScrDyn *const *args,
                                               size_t argc) {
  const ScrDyn *sourcev = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *groupv = argc > 1 ? args[1] : scr_dyn_undefined();
  const ScrDyn *ifacev = argc > 2 ? args[2] : scr_dyn_undefined();
  ScrStr *source, *group;
  if (!scr_dgram_dyn_string_arg(sourcev, "sourceAddress", &source)) return NULL;
  if (!scr_dgram_dyn_string_arg(groupv, "groupAddress", &group)) return NULL;
  bool has_iface = ifacev->kind != SCR_DYN_UNDEF && ifacev->kind != SCR_DYN_NULL;
  ScrStr *iface = has_iface ? scr_dyn_string_coerce(ifacev) : NULL;
  if (has_iface && iface == NULL) return NULL;
  if (join) scr_dgram_add_source_membership(e->s, source, group, iface, has_iface);
  else scr_dgram_drop_source_membership(e->s, source, group, iface, has_iface);
  scr_str_release(iface);
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/* Node's `size >>> 0 !== size`: every non-number fails the runtime's
 * ERR_SOCKET_BAD_BUFFER_SIZE gate, as do the numbers it refuses. */
static double scr_dgram_dyn_size_arg(const ScrDyn *v) {
  return v->kind == SCR_DYN_NUM ? v->v.num : NAN;
}

/* The EventEmitter members the registry answers over an untyped value.
 * `handled` tells the caller the method belonged to this family. */
static ScrDyn *scr_dgram_dyn_member(ScrDgramDyn *e, ScrDyn *self, const char *method,
                                    ScrDyn *const *args, size_t argc, bool *handled) {
  const ScrDyn *a0 = argc > 0 ? args[0] : scr_dyn_undefined();
  *handled = true;
  if (strcmp(method, "on") == 0 || strcmp(method, "once") == 0 ||
      strcmp(method, "addListener") == 0 || strcmp(method, "prependListener") == 0 ||
      strcmp(method, "prependOnceListener") == 0) {
    const ScrDyn *fn = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_emitter_check_listener(fn);
    if (scr_exc_pending()) return NULL;
    ScrStr *key = scr_emitter_name_dyn(a0);
    if (key == NULL) return NULL;
    bool once = strcmp(method, "once") == 0 || strcmp(method, "prependOnceListener") == 0;
    bool prepend = strncmp(method, "prepend", 7) == 0;
    scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
    scr_emitter_release(scr_emitter_on_any(e->em, key, fn, once, prepend));
    scr_dyn_this_pop();
    if (prepend && !scr_exc_pending())
      scr_dgram_dyn_proxy_first(e, scr_dgram_dyn_ev_of_key(key));
    scr_str_release(key);
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "removeListener") == 0 || strcmp(method, "off") == 0) {
    const ScrDyn *fn = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_emitter_check_listener(fn);
    if (scr_exc_pending()) return NULL;
    ScrStr *key = scr_emitter_name_dyn(a0);
    if (key == NULL) return NULL;
    scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
    scr_emitter_release(scr_emitter_off_dyn(e->em, key, fn));
    scr_dyn_this_pop();
    scr_str_release(key);
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "removeAllListeners") == 0) {
    bool all = argc == 0;
    ScrStr *key = all ? NULL : scr_emitter_name_dyn(a0);
    if (!all && key == NULL) return NULL;
    scr_dyn_this_push(e, SCR_DYNH_DGRAM_SOCKET);
    scr_emitter_release(scr_emitter_remove_all(e->em, key, all));
    scr_dyn_this_pop();
    if (!scr_exc_pending() && all) {
      for (int ev = 0; ev < SCR_DGRAM_EV_COUNT; ev++) scr_dgram_dyn_drop_typed(e, ev);
    } else if (!scr_exc_pending()) {
      scr_dgram_dyn_drop_typed(e, scr_dgram_dyn_ev_of_key(key));
    }
    scr_str_release(key);
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "listeners") == 0 || strcmp(method, "rawListeners") == 0) {
    if (scr_dgram_dyn_has_typed(e) && !scr_dgram_dyn_refuse_typed(method)) return NULL;
    ScrStr *key = scr_emitter_name_dyn(a0);
    if (key == NULL) return NULL;
    ScrDyn *out = method[0] == 'r' ? scr_emitter_raw_listeners_dyn(e->em, key)
                                   : scr_emitter_listeners_dyn(e->em, key);
    scr_str_release(key);
    return out;
  }
  if (strcmp(method, "listenerCount") == 0) {
    ScrStr *key = scr_emitter_name_dyn(a0);
    if (key == NULL) return NULL;
    double n = argc > 1 ? scr_emitter_listener_count_dyn(e->em, key, args[1])
                        : scr_emitter_listener_count(e->em, key) + scr_dgram_dyn_typed_count(e, key);
    scr_str_release(key);
    return scr_dyn_new_num(n);
  }
  if (strcmp(method, "eventNames") == 0) return scr_emitter_event_names(e->em);
  if (strcmp(method, "setMaxListeners") == 0) {
    scr_emitter_release(scr_emitter_set_max_chk(e->em, a0));
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "getMaxListeners") == 0) return scr_dyn_new_num(scr_emitter_get_max(e->em));
  if (strcmp(method, "emit") == 0) return scr_dgram_dyn_emit(e, args, argc);
  *handled = false;
  return NULL;
}

static ScrDyn *scr_dgram_dynh_invoke(void *h, ScrDyn *self, const char *method,
                                     ScrDyn *const *args, size_t argc, const char *what) {
  ScrDgramDyn *e = (ScrDgramDyn *)h;
  ScrDgramSocket *s = e->s;
  const ScrDyn *a0 = argc > 0 ? args[0] : scr_dyn_undefined();
  bool handled = false;
  ScrDyn *member = scr_dgram_dyn_member(e, self, method, args, argc, &handled);
  if (handled) return member;
  if (strcmp(method, "send") == 0) {
    const ScrDyn *slot[6];
    for (size_t i = 0; i < 6; i++) slot[i] = i < argc ? args[i] : scr_dyn_undefined();
    scr_dgram_send_chk(s, slot[0], slot[1], slot[2], slot[3], slot[4], slot[5]);
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "close") == 0) {
    /* Node registers a function callback with on('close') before its
     * state check, so a second close still registers it, then throws. */
    if (a0->kind == SCR_DYN_FUNC) {
      ScrStr *key = scr_str_new("close", 5);
      scr_emitter_release(scr_emitter_on_any(e->em, key, a0, false, false));
      scr_str_release(key);
    }
    if (e->bind_listening != NULL || e->bind_error != NULL) scr_dgram_dyn_bind_clear(e);
    scr_dgram_close(s, NULL);
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (strcmp(method, "bind") == 0) return scr_dgram_dyn_bind(e, self, args, argc);
  if (strcmp(method, "connect") == 0) return scr_dgram_dyn_connect(e, args, argc);
  if (strcmp(method, "disconnect") == 0) {
    scr_dgram_disconnect(s);
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "address") == 0) return scr_dgram_dyn_address(s);
  if (strcmp(method, "remoteAddress") == 0) return scr_dgram_dyn_remote_address(s);
  if (strcmp(method, "ref") == 0 || strcmp(method, "unref") == 0) {
    if (method[0] == 'r') scr_dgram_ref(s);
    else scr_dgram_unref(s);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setBroadcast") == 0) {
    scr_dgram_set_broadcast(s, scr_dyn_truthy(a0));
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "setTTL") == 0 || strcmp(method, "setMulticastTTL") == 0) {
    double ttl;
    if (!scr_dgram_dyn_number_arg(a0, "ttl", &ttl)) return NULL;
    if (method[3] == 'T') (void)scr_dgram_set_ttl(s, ttl);
    else (void)scr_dgram_set_multicast_ttl(s, ttl);
    return scr_exc_pending() ? NULL : scr_dyn_retain((ScrDyn *)a0);
  }
  if (strcmp(method, "setMulticastLoopback") == 0) {
    (void)scr_dgram_set_multicast_loopback(s, scr_dyn_truthy(a0));
    return scr_exc_pending() ? NULL : scr_dyn_retain((ScrDyn *)a0);
  }
  if (strcmp(method, "setMulticastInterface") == 0) {
    ScrStr *iface;
    if (!scr_dgram_dyn_string_arg(a0, "interfaceAddress", &iface)) return NULL;
    scr_dgram_set_multicast_interface(s, iface);
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "addMembership") == 0) return scr_dgram_dyn_membership(e, true, args, argc);
  if (strcmp(method, "dropMembership") == 0) return scr_dgram_dyn_membership(e, false, args, argc);
  if (strcmp(method, "addSourceSpecificMembership") == 0)
    return scr_dgram_dyn_source_membership(e, true, args, argc);
  if (strcmp(method, "dropSourceSpecificMembership") == 0)
    return scr_dgram_dyn_source_membership(e, false, args, argc);
  if (strcmp(method, "getRecvBufferSize") == 0)
    return scr_dyn_new_num(scr_dgram_get_recv_buffer_size(s));
  if (strcmp(method, "getSendBufferSize") == 0)
    return scr_dyn_new_num(scr_dgram_get_send_buffer_size(s));
  if (strcmp(method, "setRecvBufferSize") == 0) {
    scr_dgram_set_recv_buffer_size(s, scr_dgram_dyn_size_arg(a0));
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "setSendBufferSize") == 0) {
    scr_dgram_set_send_buffer_size(s, scr_dgram_dyn_size_arg(a0));
    return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "getSendQueueSize") == 0)
    return scr_dyn_new_num(scr_dgram_get_send_queue_size(s));
  if (strcmp(method, "getSendQueueCount") == 0)
    return scr_dyn_new_num(scr_dgram_get_send_queue_count(s));
  /* The callee's source spelling can be arbitrarily long; the message holds
   * all of it, as Node's does, so it is sized for this call instead of a
   * fixed stack buffer (a truncated snprintf's return would read past one). */
  static const char suffix[] = " is not a function";
  size_t what_len = strlen(what);
  size_t total = what_len + sizeof suffix - 1;
  char *message = malloc(total + 1);
  if (!message) scr_dgram_dyn_oom();
  memcpy(message, what, what_len);
  memcpy(message + what_len, suffix, sizeof suffix - 1);
  message[total] = '\0';
  scr_throw_error_msg(SCR_ERR_TYPE, message, total);
  free(message);
  return NULL;
}

/* A method read as a value (`socket.emit`, then `.bind(socket)`): one
 * function per name, which dispatches on its receiver like the
 * prototype method it stands for. */
static ScrDyn *scr_dgram_dyn_method_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrStr *method = scr_box_get_ref(closure->caps[0]);
  ScrDyn *receiver = scr_dyn_this_get();
  ScrDyn *result = NULL;
  if (receiver->kind == SCR_DYN_HANDLE && receiver->v.handle.tag == SCR_DYNH_DGRAM_SOCKET) {
    result = scr_dgram_dynh_invoke(receiver->v.handle.ptr, receiver, method->data, args, argc,
                                   method->data);
  } else {
    char msg[160];
    int n = snprintf(msg, sizeof msg,
                     "dgram.Socket.prototype.%s called on a value that is not a dgram Socket",
                     method->data);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  scr_dyn_release(receiver);
  scr_str_release(method);
  return result;
}

static const char *const scr_dgram_dyn_method_names[] = {
  "on", "once", "addListener", "prependListener", "prependOnceListener", "removeListener", "off",
  "removeAllListeners", "emit", "listeners", "rawListeners", "listenerCount", "eventNames",
  "setMaxListeners", "getMaxListeners", "send", "close", "bind", "connect", "disconnect",
  "address", "remoteAddress", "ref", "unref", "setBroadcast", "setTTL", "setMulticastTTL",
  "setMulticastLoopback", "setMulticastInterface", "addMembership", "dropMembership",
  "addSourceSpecificMembership", "dropSourceSpecificMembership", "getRecvBufferSize",
  "getSendBufferSize", "setRecvBufferSize", "setSendBufferSize", "getSendQueueSize",
  "getSendQueueCount", NULL,
};

static void scr_dgram_dyn_cleanup(void) {
  scr_dyn_release(scr_dgram_dyn_methods);
  scr_dgram_dyn_methods = NULL;
  /* Untyped listeners can close cycles through the boxes they capture,
   * and the proxies in a socket's lists hold its entry: exit releases
   * both, socket by socket. */
  /* Releasing one entry's listeners can free other entries (they unlink
   * themselves), so each pass restarts from the head. */
  for (;;) {
    ScrDgramDyn *e = scr_dgram_dyns;
    while (e && e->cleaned) e = e->next;
    if (e == NULL) break;
    e->cleaned = true;
    e->rc++;
    scr_dgram_dyn_bind_clear(e);
    if (e->em != NULL) scr_emitter_observe(e->em, NULL, NULL);
    if (e->em != NULL) {
      scr_emitter_release(e->em);
      e->em = NULL;
    }
    ScrDgramSocket *s = e->s;
    scr_dgram_dyn_ls_drop(&s->msg_ls);
    scr_dgram_dyn_ls_drop(&s->err_ls);
    scr_dgram_dyn_ls_drop(&s->listening_ls);
    scr_dgram_dyn_ls_drop(&s->close_ls);
    scr_dgram_dyn_ls_drop(&s->conn_ls);
    scr_dgram_dyn_release_v(e);
  }
}

static ScrDyn *scr_dgram_dynh_get(void *h, const char *key, size_t key_len) {
  (void)h;
  for (size_t i = 0; scr_dgram_dyn_method_names[i]; i++) {
    const char *known = scr_dgram_dyn_method_names[i];
    /* The key carries its own length: a NUL inside it ends nothing, so
     * `send\0x` is not the method `send`. */
    if (strlen(known) != key_len || memcmp(key, known, key_len) != 0) continue;
    if (scr_dgram_dyn_methods == NULL) scr_dgram_dyn_methods = scr_dyn_new_obj();
    ScrDyn *have = scr_dyn_obj_get(scr_dgram_dyn_methods, key, key_len);
    if (have != NULL) return scr_dyn_retain(have);
    ScrStr *name_str = scr_str_new(key, key_len);
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new(SCR_BOX_STR);
    scr_box_set_ref(closure->caps[0], name_str);
    ScrDyn *fn = scr_dyn_new_func(closure, scr_dgram_dyn_method_call, 0, "native:dgram.Socket",
                                  known);
    scr_dyn_obj_set(scr_dgram_dyn_methods, key, key_len, scr_dyn_retain(fn));
    return fn;
  }
  return NULL;
}

static bool scr_dgram_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_dgram_dynh_ops = {
  .cls = "Socket",
  .retain = &scr_dgram_dyn_retain_v,
  .release = &scr_dgram_dyn_release_v,
  .invoke = &scr_dgram_dynh_invoke,
  .get = &scr_dgram_dynh_get,
  .set = &scr_dgram_dynh_set,
};

ScrDyn *scr_dgram_to_dyn(ScrDgramSocket *s) {
  static SCR_TL bool installed = false;
  if (!installed) {
    installed = true;
    scr_dyn_handle_install(SCR_DYNH_DGRAM_SOCKET, &scr_dgram_dynh_ops);
    scr_dgram_settle_hook = &scr_dgram_dyn_settle;
    scr_atexit(scr_dgram_dyn_cleanup);
  }
  ScrDgramDyn *e = scr_dgram_dyns;
  while (e && e->s != s) e = e->next;
  if (e == NULL) {
    /* rc 0: the box's retain takes the first reference */
    e = calloc(1, sizeof *e);
    if (!e) scr_dgram_dyn_oom();
    e->s = scr_dgram_retain(s);
    e->em = scr_emitter_new();
    e->em->cls = "Socket";
    scr_emitter_observe(e->em, &scr_dgram_dyn_observe, e);
    e->next = scr_dgram_dyns;
    scr_dgram_dyns = e;
  }
  return scr_dyn_new_handle(e, SCR_DYNH_DGRAM_SOCKET);
}

__attribute__((constructor)) static void scr_dgram_dyn_optional(void) {
  scr_optional_dgram_to_dyn = &scr_dgram_to_dyn;
}

ScrDgramSocket *scr_dgram_from_dyn(const ScrDyn *d, const ScrDynPath *path, const char *want) {
  if (d->kind != SCR_DYN_HANDLE || d->v.handle.tag != SCR_DYNH_DGRAM_SOCKET) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  return scr_dgram_retain(((ScrDgramDyn *)d->v.handle.ptr)->s);
}

/* `x instanceof dgram.Socket` for a value only known at run time: true for
 * a socket handle, false for every other value (Node's prototype walk
 * answers the same for the boxed socket and for a plain object). */
bool scr_dgram_is_dyn(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_DGRAM_SOCKET;
}
