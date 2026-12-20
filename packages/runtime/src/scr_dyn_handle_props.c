/* Own properties that JavaScript adds to runtime handles: a Date, RegExp,
 * Map, Set, WeakMap, WeakSet, ArrayBuffer, SharedArrayBuffer,
 * FinalizationRegistry, WeakRef, ChildProcess or a fetch Request, Response or
 * Headers (`d.tag = 1`, Object.defineProperty(map, "label", ...), execa's
 * child mixin, `req.context = {}`).
 *
 * A handle crosses into the checked-dynamic tree as a fresh box each time
 * and its identity is the native object, so its properties live in a side
 * table keyed by that object: one ordinary null-prototype checked object
 * per handle, the representation functions and byte views use for theirs.
 * The object carries the handle's integrity state too. A class whose unit
 * reports the release that frees its objects (scr_dyn.h's released hook)
 * keys the table by the object alone and drops the slot with it: the fetch
 * classes, and the crypto cipher, DiffieHellman and ECDH classes. The other
 * classes report no disposal, so their slot retains the handle until the
 * thread exits. The fetch classes are the exception in both directions:
 * their unit adopts the table into the native object and traces it, so the
 * cycle collector sees a property that refers back to its handle and
 * reclaims the two together, and the unit reports the release that frees
 * the object, which drops the slot.
 *
 * scr_json.c's JavaScript object model build asks this unit, through
 * scr_dyn_handle_props_hooks, about every own-property operation of a
 * handle; member calls and reads reach it through the tag's wrapped ops,
 * which scr_dyn_handle_install keeps installed when the owning unit
 * installs its ops again. A key that names a member of the handle's class
 * is refused unless the compiler routes that member through the box: every
 * child member, the Date/RegExp/Map/Set/collection member names a program
 * writes or defines (handle.propsGrant; its typed reads, calls and
 * implicit conversions of those names reroute or refuse), and every name
 * of a fetch class, whose writes are untyped JavaScript's. A write of the
 * class's prototype accessor (`req.url = ...`) adds no own property: it
 * takes V8's getter-only TypeError in strict code and is ignored by sloppy
 * code, as in Node. Linked only by programs that add properties to a handle
 * or use fetch (the compiler's handle-properties.ts). */
#include "scr_runtime.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  void *ptr;      /* the handle, retained through hp_orig[tag]->retain unless
                     hp_fetch_tag(tag) holds it weakly; NULL = empty slot */
  ScrDynHandleTag tag;
  ScrDyn *props;  /* null-prototype checked object; owned here unless the
                     native unit adopted it, then borrowed */
  bool owns_props;
  bool retains;
} ScrHandleProps;

static SCR_TL ScrHandleProps *hp_slots;
static SCR_TL size_t hp_count, hp_capacity; /* capacity: 0 or a power of two */
static SCR_TL const ScrDynHandleOps *hp_orig[SCR_DYNH_CAPACITY];
static SCR_TL ScrDynHandleOps hp_ops[SCR_DYNH_CAPACITY];
static SCR_TL bool hp_wrapped[SCR_DYNH_CAPACITY];
/* Member keys a program may add for the tag: `*` opens every name, and a
 * name grant allows one. The child's tag is always open (its compiler side
 * already routes every member through the box). */
static SCR_TL bool hp_members_open[SCR_DYNH_CAPACITY];
/* The fetch classes. Their table is the exception in the other direction:
 * scr_fetch.c adopts it into the native object, which traces it, so an
 * expando that names its handle is reclaimed with it. Their member names are
 * open too: the writes that add properties to them come from untyped
 * JavaScript, which no grant string can census. */
static bool hp_fetch_tag(ScrDynHandleTag tag) {
  return tag == SCR_DYNH_FETCH_REQUEST || tag == SCR_DYNH_FETCH_RESPONSE ||
         tag == SCR_DYNH_FETCH_HEADERS;
}
/* The classes whose unit reports the release that frees a handle
 * (scr_dyn.h's released hook): the fetch classes, and the crypto cipher,
 * key-agreement and ECDH classes. Their slot keys the table by the object
 * alone, so inspecting a handle never keeps it alive, and the entry goes
 * when the handle does instead of at thread exit. */
static bool hp_weak_tag(ScrDynHandleTag tag) {
  return hp_fetch_tag(tag) || tag == SCR_DYNH_CIPHER || tag == SCR_DYNH_DECIPHER ||
         tag == SCR_DYNH_DIFFIE_HELLMAN || tag == SCR_DYNH_DIFFIE_HELLMAN_GROUP ||
         tag == SCR_DYNH_ECDH;
}
typedef struct {
  ScrDynHandleTag tag;
  char *name; /* owned, NUL-terminated */
} HpGrant;
static SCR_TL HpGrant *hp_grants;
static SCR_TL size_t hp_grant_n, hp_grant_cap;

static size_t hp_bucket(const void *ptr) {
  uintptr_t x = (uintptr_t)ptr;
  x ^= x >> 33;
  x *= UINT64_C(0xff51afd7ed558ccd);
  x ^= x >> 33;
  return (size_t)x & (hp_capacity - 1);
}

static void hp_cleanup(void) {
  ScrHandleProps *slots = hp_slots;
  size_t capacity = hp_capacity;
  hp_slots = NULL;
  hp_count = hp_capacity = 0;
  scr_dyn_handle_props_hooks = NULL;
  for (size_t i = 0; i < capacity; i++) {
    if (!slots[i].ptr) continue;
    /* A fetch unit adopted its table, and the native object releases it
     * (the collector frees both when the handle is unreachable). */
    if (slots[i].owns_props) scr_dyn_release(slots[i].props);
    if (slots[i].retains) hp_orig[slots[i].tag]->release(slots[i].ptr);
  }
  free(slots);
  for (size_t i = 0; i < hp_grant_n; i++) free(hp_grants[i].name);
  free(hp_grants);
  hp_grants = NULL;
  hp_grant_n = hp_grant_cap = 0;
}

/* Empties slot `i`, then re-inserts the run that the empty slot now ends:
 * a lookup stops at the first empty slot, so the entries that collided with
 * `i` have to move to their own first free slot. */
static void hp_remove_at(size_t i) {
  hp_slots[i].ptr = NULL;
  hp_count--;
  for (size_t j = (i + 1) & (hp_capacity - 1); hp_slots[j].ptr;
       j = (j + 1) & (hp_capacity - 1)) {
    ScrHandleProps moved = hp_slots[j];
    hp_slots[j].ptr = NULL;
    size_t k = hp_bucket(moved.ptr);
    while (hp_slots[k].ptr) k = (k + 1) & (hp_capacity - 1);
    hp_slots[k] = moved;
  }
}

static ScrDyn *hp_find(const void *ptr) {
  if (!hp_capacity) return NULL;
  for (size_t i = hp_bucket(ptr);; i = (i + 1) & (hp_capacity - 1)) {
    if (!hp_slots[i].ptr) return NULL;
    if (hp_slots[i].ptr == ptr) return hp_slots[i].props;
  }
}

/* The released hook (scr_dyn.h): a unit's final release of a handle whose
 * slot does not retain it drops the slot, so it never names a freed object.
 * A fetch class adopted its table, so the slot does not own it; the native
 * object released it in the same teardown (or the collector frees both). A
 * crypto class's table the slot still owns is released here after the slot
 * is gone, because a value in it can release another fetch handle. */
static void hp_released(const void *handle) {
  if (!hp_capacity) return;
  for (size_t i = hp_bucket(handle);; i = (i + 1) & (hp_capacity - 1)) {
    if (!hp_slots[i].ptr) return;
    if (hp_slots[i].ptr != handle) continue;
    ScrDyn *props = hp_slots[i].props;
    bool owns = hp_slots[i].owns_props;
    hp_remove_at(i);
    if (owns) scr_dyn_release(props);
    return;
  }
}

/* hp_released for a unit to call through a weak reference (scr_dyn.h). */
void scr_dyn_handle_props_released(const void *handle) { hp_released(handle); }

static void hp_grow(void) {
  ScrHandleProps *old = hp_slots;
  size_t old_capacity = hp_capacity;
  hp_capacity = old_capacity ? old_capacity * 2 : 64;
  hp_slots = calloc(hp_capacity, sizeof *hp_slots);
  if (!hp_slots) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < old_capacity; i++) {
    if (!old[i].ptr) continue;
    size_t j = hp_bucket(old[i].ptr);
    while (hp_slots[j].ptr) j = (j + 1) & (hp_capacity - 1);
    hp_slots[j] = old[i];
  }
  free(old);
}

/* Own property `key` of the table object, in *out; false when absent. */
static bool hp_entry(const ScrDyn *props, const char *key, size_t key_len, ScrDynProp *out) {
  if (!props) return false;
  size_t i = scr_dyn_obj_index_of(props, key, key_len);
  if (i == SIZE_MAX) return false;
  *out = scr_dyn_obj_prop_at(props, i);
  return true;
}

static bool hp_has(const ScrDyn *props, const char *key, size_t key_len) {
  return props && scr_dyn_obj_index_of(props, key, key_len) != SIZE_MAX;
}

/* A call a saved method value of this handle makes runs the class's
 * implementation, not the property the program wrote over that name. The
 * marker is consumed here: it covers this dispatch only. */
static bool hp_from_method_value(void *h, const char *method) {
  if (scr_dyn_method_value_target != h || scr_dyn_method_value_name == NULL) return false;
  if (strcmp(scr_dyn_method_value_name, method) != 0) return false;
  scr_dyn_method_value_target = NULL;
  scr_dyn_method_value_name = NULL;
  return true;
}

/* A property the program added, read with the handle as `this`: an
 * accessor's getter runs on the handle, not on the table object that holds
 * it (`Object.defineProperty(map, "x", { get() { return this.size; } })`).
 * +1, or NULL with the exception pending. */
static ScrDyn *hp_read(ScrDyn *props, ScrDyn *self, const char *key, size_t key_len) {
  ScrDynProp e;
  if (!hp_entry(props, key, key_len, &e) || !e.accessor) return scr_dyn_obj_read(props, key, key_len);
  if (!e.getter) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *getter = scr_dyn_retain(e.getter);
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  scr_dyn_release(getter);
  return result;
}

/* The class's methods as values (`spawned.kill.bind(spawned)`): a function
 * that calls the class's own method on the child it was read from, also
 * after a property of the same name replaces the method. */
static const ScrDynHandleName hp_methods[] = {
  SCR_DYN_HANDLE_NAME("kill"), SCR_DYN_HANDLE_NAME("ref"),
  SCR_DYN_HANDLE_NAME("unref"), SCR_DYN_HANDLE_NAME("on"),
  SCR_DYN_HANDLE_NAME("once"), SCR_DYN_HANDLE_NAME("off"),
  SCR_DYN_HANDLE_NAME("addListener"), SCR_DYN_HANDLE_NAME("removeListener"),
};

static ScrDyn *hp_method_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *self = scr_box_get_ref(clo->caps[0]);
  const char *method = hp_methods[(size_t)scr_box_get_f64(clo->caps[1])].name;
  ScrDyn *result = hp_orig[SCR_DYNH_CHILD]->invoke(self->v.handle.ptr, self, method, args, argc, method);
  scr_dyn_release(self);
  return result;
}

static ScrDyn *hp_method_value(void *h, const char *key, size_t key_len) {
  for (size_t i = 0; i < sizeof hp_methods / sizeof *hp_methods; i++) {
    if (hp_methods[i].len != key_len || memcmp(hp_methods[i].name, key, key_len)) continue;
    ScrClosure *clo = scr_closure_new(NULL, 2);
    clo->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(clo->caps[0], scr_dyn_new_handle(h, SCR_DYNH_CHILD));
    clo->caps[1] = scr_box_new(SCR_BOX_F64);
    scr_box_set_f64(clo->caps[1], (double)i);
    return scr_dyn_new_func(clo, &hp_method_call, 0, "(...args)", hp_methods[i].name);
  }
  return NULL;
}

#define HP_TAGS(X) \
  X(DATE) X(REGEXP) X(MAP) X(SET) X(WEAK_MAP) X(WEAK_SET) \
  X(ARRAY_BUFFER) X(SHARED_ARRAY_BUFFER) X(FINALIZATION_REGISTRY) X(WEAK_REF) \
  X(CIPHER) X(DECIPHER) X(DIFFIE_HELLMAN) X(DIFFIE_HELLMAN_GROUP) X(ECDH) \
  X(FETCH_REQUEST) X(FETCH_RESPONSE) X(FETCH_HEADERS) X(X509_CERT)

static bool hp_accepts(ScrDynHandleTag tag) {
  switch (tag) {
#define HP_CASE(name) case SCR_DYNH_##name:
  HP_TAGS(HP_CASE)
#undef HP_CASE
  case SCR_DYNH_CHILD:
    return true;
  default:
    return false;
  }
}

static ScrDyn *hp_get_tag(ScrDynHandleTag tag, void *h, const char *key, size_t key_len) {
  ScrDyn *props = hp_find(h);
  if (hp_has(props, key, key_len)) {
    ScrDyn *self = scr_dyn_new_handle(h, tag);
    ScrDyn *result = hp_read(props, self, key, key_len);
    scr_dyn_release(self);
    return result;
  }
  const ScrDynHandleOps *orig = hp_orig[tag];
  return orig->get ? orig->get(h, key, key_len) : NULL;
}

static ScrDyn *hp_invoke_tag(ScrDynHandleTag tag, void *h, ScrDyn *self, const char *method,
                             ScrDyn *const *args, size_t argc, const char *what) {
  ScrDyn *props = hp_find(h);
  size_t len = strlen(method);
  const ScrDynHandleOps *orig = hp_orig[tag];
  ScrDyn *fn = NULL;
  if (!hp_from_method_value(h, method) && hp_has(props, method, len)) {
    fn = hp_read(props, self, method, len);
  } else if (orig->invoke) {
    return orig->invoke(h, self, method, args, argc, what);
  } else {
    /* scr_dynh_dispatch's fallback for ops without invoke. */
    fn = orig->get ? orig->get(h, method, len) : NULL;
    if (scr_exc_pending()) { scr_dyn_release(fn); return NULL; }
    if (!fn) fn = scr_dyn_retain(scr_dyn_undefined());
  }
  if (!fn) return NULL;
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(fn, args, argc, what);
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  return result;
}

static bool hp_is_attribute(const ScrDynHandleOps *ops, const char *key, size_t key_len) {
  for (const ScrDynHandleName *a = ops->attributes; a && a->name; a++)
    if (a->len == key_len && memcmp(a->name, key, key_len) == 0) return true;
  return false;
}

/* V8's TypeError for a strict write of a prototype accessor with no setter
 * ("Cannot set property url of #<_Request> which has only a getter"). The
 * write is noted, so a sloppy-mode write ignores it as Node does. */
static void hp_throw_getter_only(const ScrDynHandleOps *ops, const char *key, size_t key_len) {
  static const char head[] = "Cannot set property ";
  static const char mid[] = " of #<";
  static const char tail[] = "> which has only a getter";
  const char *cls = ops->error_cls ? ops->error_cls : ops->cls;
  size_t cls_len = strlen(cls);
  size_t len = sizeof head - 1 + key_len + sizeof mid - 1 + cls_len + sizeof tail - 1;
  char *msg = malloc(len);
  if (!msg) scr_trap("scriptc: out of memory\n");
  char *p = msg;
  memcpy(p, head, sizeof head - 1); p += sizeof head - 1;
  memcpy(p, key, key_len); p += key_len;
  memcpy(p, mid, sizeof mid - 1); p += sizeof mid - 1;
  memcpy(p, cls, cls_len); p += cls_len;
  memcpy(p, tail, sizeof tail - 1);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, len);
  free(msg);
  scr_dyn_assign_failure_note();
}

/* A write of `key` on a handle of `tag`, before the ordinary table write.
 * An own property of the name is the table's to write (its own writability
 * and accessors decide); an accessor of the class refuses the write as
 * getter-only; anything else is the tag's own setter, or an own property. */
static bool hp_set_tag(ScrDynHandleTag tag, void *h, const char *key, size_t key_len,
                       const ScrDyn *value) {
  const ScrDynHandleOps *orig = hp_orig[tag];
  if (hp_has(hp_find(h), key, key_len)) return false;
  if (hp_is_attribute(orig, key, key_len)) {
    hp_throw_getter_only(orig, key, key_len);
    return true;
  }
  return orig->set ? orig->set(h, key, key_len, value) : false;
}

#define HP_TRAMPOLINES(name) \
  static ScrDyn *hp_get_##name(void *h, const char *k, size_t n) { \
    return hp_get_tag(SCR_DYNH_##name, h, k, n); \
  } \
  static ScrDyn *hp_invoke_##name(void *h, ScrDyn *self, const char *m, ScrDyn *const *a, \
                                  size_t c, const char *w) { \
    return hp_invoke_tag(SCR_DYNH_##name, h, self, m, a, c, w); \
  } \
  static bool hp_set_##name(void *h, const char *k, size_t n, const ScrDyn *v) { \
    return hp_set_tag(SCR_DYNH_##name, h, k, n, v); \
  }
HP_TAGS(HP_TRAMPOLINES)
#undef HP_TRAMPOLINES

static ScrDyn *hp_get(void *h, const char *key, size_t key_len);
static ScrDyn *hp_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                         const char *what);
static bool hp_set(void *h, const char *key, size_t key_len, const ScrDyn *value);

/* Copies the tag's current ops and points get, set and invoke at the table. */
static void hp_refresh(ScrDynHandleTag tag, const ScrDynHandleOps *current) {
  hp_orig[tag] = current;
  hp_ops[tag] = *current;
  if (tag == SCR_DYNH_CHILD) {
    hp_ops[tag].get = &hp_get;
    hp_ops[tag].set = &hp_set;
    hp_ops[tag].invoke = &hp_invoke;
    return;
  }
  switch (tag) {
#define HP_SET_OPS(name) \
  case SCR_DYNH_##name: \
    hp_ops[tag].get = &hp_get_##name; \
    hp_ops[tag].set = &hp_set_##name; \
    hp_ops[tag].invoke = &hp_invoke_##name; \
    break;
  HP_TAGS(HP_SET_OPS)
#undef HP_SET_OPS
  default:
    break;
  }
}

static const ScrDynHandleOps *hp_current_ops(ScrDynHandleTag tag) {
  ScrDyn probe;
  memset(&probe, 0, sizeof probe);
  probe.kind = SCR_DYN_HANDLE;
  probe.v.handle.tag = tag;
  return scr_dyn_handle_ops_of(&probe);
}

static void hp_wrap(ScrDynHandleTag tag) {
  if (hp_wrapped[tag]) return;
  hp_refresh(tag, hp_current_ops(tag));
  hp_wrapped[tag] = true;
  scr_dyn_handle_install(tag, &hp_ops[tag]);
}

/* scr_dyn_handle_install's hook: an owning unit installing its ops again
 * keeps the wrapper, which now forwards to them. */
static const ScrDynHandleOps *hp_install(ScrDynHandleTag tag, const ScrDynHandleOps *ops) {
  if (!hp_wrapped[tag] || ops == &hp_ops[tag]) return ops;
  if (ops != hp_orig[tag]) hp_refresh(tag, ops);
  return &hp_ops[tag];
}

/* The table of `handle` (borrowed), made on first use; NULL with a
 * pending SC2020 error for a tag that takes no properties. */
static ScrDyn *hp_props_of_box(const ScrDyn *handle) {
  void *h = handle->v.handle.ptr;
  ScrDyn *props = hp_find(h);
  if (props) return props;
  ScrDynHandleTag tag = handle->v.handle.tag;
  if (!hp_accepts(tag)) {
    char message[160];
    snprintf(message, sizeof message, "own properties on a %s are not supported yet",
             scr_dyn_handle_cls(handle));
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, strlen(message), "SC2020");
    return NULL;
  }
  hp_wrap(tag);
  if (!hp_slots) scr_atexit(hp_cleanup);
  if ((hp_count + 1) * 2 > hp_capacity) hp_grow();
  size_t i = hp_bucket(h);
  while (hp_slots[i].ptr) i = (i + 1) & (hp_capacity - 1);
  props = scr_dyn_new_obj_null_proto();
  /* A class whose native object adopts and traces the table (ScrDynHandleOps
   * .adopt_props: the fetch classes and the X509 certificate) holds it
   * itself; the slot keeps a weak pointer and the handle releases the table
   * with itself, so a dropped handle — and the graph behind it — is
   * reclaimed. A class whose unit reports the release that frees a handle
   * (the crypto classes) keys the table by the object without retaining it:
   * the slot still owns the table, and the released hook drops both when the
   * handle goes. Otherwise the slot owns the table and retains the handle
   * until the thread exits. */
  const ScrDynHandleOps *ops = hp_orig[tag];
  bool adopts = ops != NULL && ops->adopt_props != NULL;
  bool weak = adopts || hp_weak_tag(tag);
  hp_slots[i].ptr = weak ? h : ops->retain(h);
  hp_slots[i].tag = tag;
  hp_slots[i].props = props;
  hp_slots[i].owns_props = !adopts;
  hp_slots[i].retains = !weak;
  if (adopts) ops->adopt_props(h, props);
  if (tag == SCR_DYNH_DIFFIE_HELLMAN || tag == SCR_DYNH_DIFFIE_HELLMAN_GROUP) {
    ScrDyn *error = ops->get ? ops->get(h, "verifyError", 11) : NULL;
    ScrStr *key = scr_str_new("verifyError", 11);
    ScrDyn *name = scr_dyn_new_str(key);
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_str_release(key);
    scr_dyn_obj_set(descriptor, "value", 5,
                    error != NULL ? error : scr_dyn_new_num(0));
    scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
    scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
    scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
    ScrDyn *seeded = scr_dyn_define_property(props, name, descriptor);
    if (seeded == NULL) scr_exc_clear();
    else scr_dyn_release(seeded);
    scr_dyn_release(name);
    scr_dyn_release(descriptor);
  }
  hp_count++;
  return props;
}

/* The own property a class's constructor seeds (a DiffieHellman's
 * verifyError): a read that adds no property asks this instead of building
 * the table. */
static bool hp_seeded_name(ScrDynHandleTag tag, const char *key, size_t key_len) {
  return (tag == SCR_DYNH_DIFFIE_HELLMAN || tag == SCR_DYNH_DIFFIE_HELLMAN_GROUP) &&
         key_len == 11 && memcmp(key, "verifyError", 11) == 0;
}

/* The seeded property's value (+1), or NULL with an exception pending. */
static ScrDyn *hp_seeded_value(const ScrDyn *handle) {
  ScrDynHandleTag tag = handle->v.handle.tag;
  const ScrDynHandleOps *orig = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
  return orig->get ? orig->get(handle->v.handle.ptr, "verifyError", 11) : NULL;
}

static bool hp_object_proto_name(const char *key, size_t len) {
  static const ScrDynHandleName names[] = {
    SCR_DYN_HANDLE_NAME("constructor"), SCR_DYN_HANDLE_NAME("hasOwnProperty"),
    SCR_DYN_HANDLE_NAME("isPrototypeOf"), SCR_DYN_HANDLE_NAME("propertyIsEnumerable"),
    SCR_DYN_HANDLE_NAME("toLocaleString"), SCR_DYN_HANDLE_NAME("toString"),
    SCR_DYN_HANDLE_NAME("valueOf"), SCR_DYN_HANDLE_NAME("__proto__"),
    SCR_DYN_HANDLE_NAME("__defineGetter__"), SCR_DYN_HANDLE_NAME("__defineSetter__"),
    SCR_DYN_HANDLE_NAME("__lookupGetter__"), SCR_DYN_HANDLE_NAME("__lookupSetter__"),
  };
  for (size_t i = 0; i < sizeof names / sizeof *names; i++)
    if (names[i].len == len && memcmp(names[i].name, key, len) == 0) return true;
  return false;
}

/* Whether `key` names a member of the handle's class: one of its methods
 * as values, one of the accessors its interface declares, a property its
 * ops model, an inherited prototype member, or an Object.prototype name. A
 * modeled read that throws (a real but unmodeled member) counts as a
 * member. */
static bool hp_is_member(const ScrDyn *handle, const ScrStr *key) {
  if (hp_object_proto_name(key->data, key->len)) return true;
  ScrDynHandleTag tag = handle->v.handle.tag;
  const ScrDynHandleOps *ops = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
  for (const ScrDynHandleMethod *m = ops->methods; m && m->name; m++)
    if (strlen(m->name) == key->len && memcmp(m->name, key->data, key->len) == 0) return true;
  if (ops->attributes) {
    /* The interface's accessors, asked without the reads' side effects (a
     * response's headers read materializes it). */
    if (hp_is_attribute(ops, key->data, key->len)) return true;
  } else if (ops->get) {
    ScrDyn *value = ops->get(handle->v.handle.ptr, key->data, key->len);
    if (scr_exc_pending()) { scr_exc_clear(); return true; }
    if (value) { scr_dyn_release(value); return true; }
  }
  ScrDyn *inherited = scr_dyn_inherited_read(handle, key, scr_dyn_retain(scr_dyn_undefined()));
  if (!inherited) { scr_exc_clear(); return true; }
  bool member = inherited->kind != SCR_DYN_UNDEF;
  scr_dyn_release(inherited);
  return member;
}

static void hp_member_refusal(const ScrDyn *handle, const ScrStr *key, const char *what) {
  char message[256];
  snprintf(message, sizeof message, "%s the %s member '%.*s' is not supported yet", what,
           scr_dyn_handle_cls(handle), (int)(key->len > 100 ? 100 : key->len), key->data);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, strlen(message), "SC2020");
}

static ScrDyn *hp_table_of(const ScrDyn *handle) { return hp_find(handle->v.handle.ptr); }

/* Member names a grant never opens. A builtin algorithm reads them from the
 * native object (RegExpExec, species, thenables, lastIndex, the RegExp flag
 * getters, Map/Set iteration and size), JSON.stringify looks for toJSON,
 * the Object.prototype probes have lowerings of their own, and ToPrimitive
 * reads toString/valueOf implicitly — that one reaches the table only for
 * Date and RegExp, whose string and number conversions call the tag's
 * ops->invoke, which the wrapper routes to the own property. Two reads are
 * per class: Map and Set composition methods read the argument's has and
 * keys, and Date.prototype.toJSON reads toISOString. A denied grant keeps
 * the H1 refusal (loud) instead of diverging silently. */
static bool hp_denied_member(const char *name, size_t len, ScrDynHandleTag tag) {
  static const ScrDynHandleName denied[] = {
    SCR_DYN_HANDLE_NAME("constructor"), SCR_DYN_HANDLE_NAME("then"),
    SCR_DYN_HANDLE_NAME("exec"), SCR_DYN_HANDLE_NAME("lastIndex"),
    SCR_DYN_HANDLE_NAME("flags"), SCR_DYN_HANDLE_NAME("global"),
    SCR_DYN_HANDLE_NAME("source"), SCR_DYN_HANDLE_NAME("ignoreCase"),
    SCR_DYN_HANDLE_NAME("multiline"), SCR_DYN_HANDLE_NAME("dotAll"),
    SCR_DYN_HANDLE_NAME("sticky"), SCR_DYN_HANDLE_NAME("unicode"),
    SCR_DYN_HANDLE_NAME("unicodeSets"), SCR_DYN_HANDLE_NAME("hasIndices"),
    SCR_DYN_HANDLE_NAME("size"), SCR_DYN_HANDLE_NAME("toJSON"),
    SCR_DYN_HANDLE_NAME("hasOwnProperty"), SCR_DYN_HANDLE_NAME("propertyIsEnumerable"),
    SCR_DYN_HANDLE_NAME("isPrototypeOf"), SCR_DYN_HANDLE_NAME("__proto__"),
    SCR_DYN_HANDLE_NAME("__defineGetter__"), SCR_DYN_HANDLE_NAME("__defineSetter__"),
    SCR_DYN_HANDLE_NAME("__lookupGetter__"), SCR_DYN_HANDLE_NAME("__lookupSetter__"),
  };
  if (tag == SCR_DYNH_X509_CERT && len == 6 && memcmp("toJSON", name, 6) == 0) return false;
  for (size_t i = 0; i < sizeof denied / sizeof *denied; i++)
    if (denied[i].len == len && memcmp(denied[i].name, name, len) == 0) return true;
  /* ToPrimitive reaches the table only where the coercion calls the tag's
   * ops->invoke: Date (toString, valueOf, toLocaleString) and RegExp
   * (toString, toLocaleString). Every other class keeps the refusal. */
  bool string_hint = (len == 8 && memcmp("toString", name, 8) == 0) ||
                     (len == 14 && memcmp("toLocaleString", name, 14) == 0);
  if (string_hint) return tag != SCR_DYNH_DATE && tag != SCR_DYNH_REGEXP && tag != SCR_DYNH_X509_CERT;
  if (len == 7 && memcmp("valueOf", name, 7) == 0) return tag != SCR_DYNH_DATE;
  /* Set and Map composition methods read the argument's has and keys
   * (GetSetRecord reads both, and iterates the keys it got), and
   * Date.prototype.toJSON reads toISOString from its receiver; those
   * reads cannot see the table, so the grant stays closed. */
  if (tag == SCR_DYNH_SET || tag == SCR_DYNH_MAP) {
    if ((len == 3 && memcmp("has", name, 3) == 0) || (len == 4 && memcmp("keys", name, 4) == 0))
      return true;
  }
  if (tag == SCR_DYNH_DATE && len == 11 && memcmp("toISOString", name, 11) == 0) return true;
  return false;
}

/* Whether the compiler routed member `key` of a handle of `tag` through the
 * box: a name the program's JavaScript writes or defines (its typed readers
 * are rerouted too), every name for `*`, and every name of a child. */
static bool hp_granted(ScrDynHandleTag tag, const ScrStr *key) {
  if (tag == SCR_DYNH_CHILD) return true; /* H1: every child key */
  if (hp_denied_member(key->data, key->len, tag)) return false;
  /* A fetch handle's writes are untyped JavaScript's, so every name its
   * class declares is open without a grant. */
  if (hp_members_open[tag] || hp_fetch_tag(tag)) return true;
  /* The certificate's fields are prototype getters Node lets any code
   * read, and its dynamic handle answers them from its accessor table. */
  if (tag == SCR_DYNH_X509_CERT) return true;
  for (size_t i = 0; i < hp_grant_n; i++)
    if (hp_grants[i].tag == tag && strlen(hp_grants[i].name) == key->len &&
        memcmp(hp_grants[i].name, key->data, key->len) == 0)
      return true;
  return false;
}

static void hp_add_grant(ScrDynHandleTag tag, const char *name, size_t len) {
  if (hp_grant_n == hp_grant_cap) {
    size_t cap = hp_grant_cap ? hp_grant_cap * 2 : 16;
    HpGrant *grown = realloc(hp_grants, cap * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    hp_grants = grown;
    hp_grant_cap = cap;
  }
  char *copy = malloc(len + 1);
  if (!copy) scr_trap("scriptc: out of memory\n");
  memcpy(copy, name, len);
  copy[len] = 0;
  hp_grants[hp_grant_n].tag = tag;
  hp_grants[hp_grant_n].name = copy;
  hp_grant_n++;
}

static bool hp_class_tag(const char *name, size_t len, ScrDynHandleTag *out) {
  static const struct {
    const char *name;
    ScrDynHandleTag tag;
  } classes[] = {
    { "Date", SCR_DYNH_DATE },
    { "RegExp", SCR_DYNH_REGEXP },
    { "Map", SCR_DYNH_MAP },
    { "Set", SCR_DYNH_SET },
    { "WeakMap", SCR_DYNH_WEAK_MAP },
    { "WeakSet", SCR_DYNH_WEAK_SET },
    { "ArrayBuffer", SCR_DYNH_ARRAY_BUFFER },
    { "SharedArrayBuffer", SCR_DYNH_SHARED_ARRAY_BUFFER },
    { "FinalizationRegistry", SCR_DYNH_FINALIZATION_REGISTRY },
    { "WeakRef", SCR_DYNH_WEAK_REF },
    { "Cipheriv", SCR_DYNH_CIPHER },
    { "Decipheriv", SCR_DYNH_DECIPHER },
    { "DiffieHellman", SCR_DYNH_DIFFIE_HELLMAN },
    { "DiffieHellmanGroup", SCR_DYNH_DIFFIE_HELLMAN_GROUP },
    { "ECDH", SCR_DYNH_ECDH },
  };
  for (size_t i = 0; i < sizeof classes / sizeof *classes; i++)
    if (strlen(classes[i].name) == len && memcmp(classes[i].name, name, len) == 0) {
      *out = classes[i].tag;
      return true;
    }
  return false;
}

static ScrDyn *hp_write_table(ScrDyn *handle, const ScrStr *key) {
  ScrDyn *props = hp_find(handle->v.handle.ptr);
  if (hp_has(props, key->data, key->len)) return props;
  ScrDynHandleTag tag = handle->v.handle.tag;
  if (!hp_accepts(tag)) return NULL;
  /* A class's prototype accessor keeps its write rule even before this
   * handle's first table entry wraps the tag's ops: the getter-only write
   * refuses (strict) or is ignored (sloppy), and adds no own property. */
  const ScrDynHandleOps *ops = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
  if (hp_is_attribute(ops, key->data, key->len)) {
    hp_throw_getter_only(ops, key->data, key->len);
    return NULL;
  }
  /* An ordinary key needs no grant; a member key needs one, or the
   * ordinary arm refuses it. Ask the grant first: a granted key writes
   * whatever the membership answer is, and the membership question can
   * materialize modeled state (a response's headers). */
  if (!hp_granted(tag, key) && hp_is_member(handle, key)) return NULL;
  return hp_props_of_box(handle);
}

static bool hp_in(const ScrDyn *handle, const ScrStr *key, bool *out) {
  ScrDyn *props = hp_table_of(handle);
  if (!hp_has(props, key->data, key->len) &&
      !hp_seeded_name(handle->v.handle.tag, key->data, key->len))
    return false;
  *out = true;
  return true;
}

/* A canonical array index key: non-empty, all ASCII digits, no leading zero
 * unless the key is "0", below 4294967295. */
static bool hp_is_index(const ScrStr *k) {
  if (!k || k->len == 0 || k->len > 10) return false;
  if (k->len > 1 && k->data[0] == '0') return false;
  unsigned long long value = 0;
  for (size_t i = 0; i < k->len; i++) {
    if (k->data[i] < '0' || k->data[i] > '9') return false;
    value = value * 10 + (unsigned long long)(k->data[i] - '0');
  }
  return value < 4294967295ULL;
}

static bool hp_has_own(const ScrDyn *handle, const ScrStr *key, bool enumerable_only, bool *out) {
  if (!hp_accepts(handle->v.handle.tag)) return false;
  ScrDyn *props = hp_table_of(handle);
  ScrDynProp entry;
  if (hp_entry(props, key->data, key->len, &entry)) {
    *out = !enumerable_only || entry.enumerable;
    return true;
  }
  if (hp_seeded_name(handle->v.handle.tag, key->data, key->len)) {
    *out = true;
    return true;
  }
  /* RegExp's own lastIndex (writable, not enumerable). */
  if (handle->v.handle.tag == SCR_DYNH_REGEXP && key->len == 9 && memcmp(key->data, "lastIndex", 9) == 0) {
    *out = !enumerable_only;
    return true;
  }
  if (hp_is_member(handle, key)) {
    *out = false; /* members live on the prototype */
    return true;
  }
  *out = false;
  return true;
}

/* V8's TypeError for a strict delete of a non-configurable own property:
 * a Date or RegExp prints by its toString tag, the other handles by class. */
static void hp_throw_unconfigurable(const ScrDyn *handle, const ScrStr *key) {
  static const char head[] = "Cannot delete property '";
  static const char mid[] = "' of ";
  static const char tag_open[] = "[object ";
  static const char tag_close[] = "]";
  static const char class_open[] = "#<";
  static const char class_close[] = ">";
  ScrDynHandleTag tag = handle->v.handle.tag;
  bool tag_form = tag == SCR_DYNH_DATE || tag == SCR_DYNH_REGEXP;
  const char *open = tag_form ? tag_open : class_open;
  const char *close = tag_form ? tag_close : class_close;
  const ScrDynHandleOps *orig = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
  const char *cls = orig->error_cls ? orig->error_cls : scr_dyn_handle_cls(handle);
  size_t open_len = strlen(open), cls_len = strlen(cls), close_len = strlen(close);
  size_t len = sizeof head - 1 + key->len + sizeof mid - 1 + open_len + cls_len + close_len;
  char *msg = malloc(len);
  if (!msg) scr_trap("scriptc: out of memory\n");
  char *p = msg;
  memcpy(p, head, sizeof head - 1);
  p += sizeof head - 1;
  memcpy(p, key->data, key->len);
  p += key->len;
  memcpy(p, mid, sizeof mid - 1);
  p += sizeof mid - 1;
  memcpy(p, open, open_len);
  p += open_len;
  memcpy(p, cls, cls_len);
  p += cls_len;
  memcpy(p, close, close_len);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, len);
  free(msg);
}

/* Answers a delete of a key of a handle that accepts own properties: a key
 * the table does not hold is absent (a member lives on the class's
 * prototype), except RegExp's non-configurable lastIndex. */
static bool hp_delete_key(ScrDyn *handle, const ScrStr *key, bool strict) {
  ScrDynHandleTag tag = handle->v.handle.tag;
  if (!hp_accepts(tag)) return false;
  ScrDyn *props = hp_table_of(handle);
  if (!hp_has(props, key->data, key->len)) {
    if (hp_seeded_name(tag, key->data, key->len)) {
      if (strict) hp_throw_unconfigurable(handle, key);
      return true;
    }
    if (tag == SCR_DYNH_REGEXP && key->len == 9 && memcmp(key->data, "lastIndex", 9) == 0) {
      if (strict) hp_throw_unconfigurable(handle, key);
      return true;
    }
    if (tag == SCR_DYNH_CHILD) {
      const ScrDynHandleOps *orig = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
      ScrDyn *field = orig->get ? orig->get(handle->v.handle.ptr, key->data, key->len) : NULL;
      if (field) scr_dyn_release(field);
      if (field || scr_exc_pending()) {
        scr_exc_clear();
        return false;
      }
    }
    return true;
  }
  ScrDyn *desc = scr_dyn_own_descriptor(props, key);
  bool configurable = true;
  if (desc && desc->kind == SCR_DYN_OBJ) {
    ScrDyn *flag = scr_dyn_obj_get(desc, "configurable", 12);
    configurable = flag && scr_dyn_truthy(flag);
  }
  scr_dyn_release(desc);
  if (!configurable) {
    /* The table's own object would name itself in the TypeError; the
     * property belongs to the handle. */
    if (strict) hp_throw_unconfigurable(handle, key);
    return true;
  }
  scr_dyn_key_delete(props, key, strict);
  return true;
}

static bool hp_own_descriptor(ScrDyn *handle, ScrDyn *key, ScrDyn **out) {
  /* ToPropertyKey runs before the lookup, as it does in defineProperty: a
   * number or an object converting to a property key names the same entry
   * the definition stored. */
  ScrStr *name = NULL;
  if (key->kind == SCR_DYN_STR) {
    name = scr_str_retain(key->v.str);
  } else {
    ScrDyn *converted = scr_dyn_property_key_value(key);
    if (!converted) return false;
    if (converted->kind != SCR_DYN_STR) {
      scr_dyn_release(converted);
      return false;
    }
    name = scr_str_retain(converted->v.str);
    scr_dyn_release(converted);
  }
  ScrDyn *props = hp_table_of(handle);
  if (hp_has(props, name->data, name->len)) {
    *out = scr_dyn_own_descriptor(props, name);
    scr_str_release(name);
    return true;
  }
  if (!hp_accepts(handle->v.handle.tag)) {
    scr_str_release(name);
    return false;
  }
  if (hp_seeded_name(handle->v.handle.tag, name->data, name->len)) {
    ScrDyn *value = hp_seeded_value(handle);
    if (!value) {
      scr_str_release(name);
      return false;
    }
    ScrDyn *desc = scr_dyn_new_obj();
    scr_dyn_obj_set(desc, "value", 5, value);
    scr_dyn_obj_set(desc, "writable", 8, scr_dyn_new_bool(false));
    scr_dyn_obj_set(desc, "enumerable", 10, scr_dyn_new_bool(true));
    scr_dyn_obj_set(desc, "configurable", 12, scr_dyn_new_bool(false));
    scr_str_release(name);
    *out = desc;
    return true;
  }
  if (handle->v.handle.tag == SCR_DYNH_REGEXP && name->len == 9 &&
      memcmp(name->data, "lastIndex", 9) == 0) {
    /* The regex unit models lastIndex as a writable, non-enumerable,
     * non-configurable own data property. */
    ScrDynHandleTag tag = handle->v.handle.tag;
    const ScrDynHandleOps *orig = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
    ScrDyn *value = orig->get ? orig->get(handle->v.handle.ptr, "lastIndex", 9) : NULL;
    if (!value) {
      scr_str_release(name);
      return false;
    }
    ScrDyn *desc = scr_dyn_new_obj();
    scr_dyn_obj_set(desc, "value", 5, value);
    scr_dyn_obj_set(desc, "writable", 8, scr_dyn_new_bool(true));
    scr_dyn_obj_set(desc, "enumerable", 10, scr_dyn_new_bool(false));
    scr_dyn_obj_set(desc, "configurable", 12, scr_dyn_new_bool(false));
    scr_str_release(name);
    *out = desc;
    return true;
  }
  /* A member lives on the class's prototype, not on the handle: H1 does
   * not implement member reflection, so the ordinary path refuses it
   * rather than answer undefined for a property that may exist. */
  if (hp_is_member(handle, name)) {
    scr_str_release(name);
    return false;
  }
  scr_str_release(name);
  *out = scr_dyn_retain(scr_dyn_undefined());
  return true;
}

static bool hp_define(ScrDyn *handle, ScrDyn *key, ScrDyn *descriptor, ScrDyn **out,
                      bool *rejected) {
  if (key->kind == SCR_DYN_SYMBOL) return false;
  ScrStr *name = key->kind == SCR_DYN_STR ? scr_str_retain(key->v.str) : NULL;
  if (!name) {
    ScrDyn *k = scr_dyn_property_key_value(key);
    if (!k) { *out = NULL; return true; }
    if (k->kind == SCR_DYN_SYMBOL) { scr_dyn_release(k); return false; }
    name = scr_str_retain(k->v.str);
    scr_dyn_release(k);
  }
  ScrDyn *props = hp_find(handle->v.handle.ptr);
  ScrDynHandleTag tag = handle->v.handle.tag;
  if (!hp_has(props, name->data, name->len)) {
    if (!hp_accepts(tag)) { scr_str_release(name); return false; }
    if (hp_is_member(handle, name) && !hp_granted(tag, name)) {
      hp_member_refusal(handle, name, "Object.defineProperty of");
      scr_str_release(name);
      *out = NULL;
      return true;
    }
    props = hp_props_of_box(handle);
    if (!props) { scr_str_release(name); *out = NULL; return true; }
  }
  ScrDyn *k = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrDyn *defined = scr_dyn_define_property_impl(props, k, descriptor, rejected);
  scr_dyn_release(k);
  if (!defined) { *out = NULL; return true; }
  scr_dyn_release(defined);
  *out = scr_dyn_retain(handle);
  return true;
}

static ScrDyn *hp_names_merge(const ScrDyn *handle, const ScrDyn *props, bool enumerable_only) {
  ScrDyn *out = scr_dyn_new_arr();
  ScrDyn *names = props ? (enumerable_only ? scr_dyn_obj_keys(props) : scr_dyn_get_own_property_names(props)) : NULL;
  size_t n = names ? names->v.arr.len : 0;
  /* integer-like keys first (the table already orders them first) */
  size_t i = 0;
  for (; i < n && hp_is_index(names->v.arr.items[i]->v.str); i++)
    scr_dyn_arr_push(out, scr_dyn_retain(names->v.arr.items[i]));
  if (!enumerable_only && handle->v.handle.tag == SCR_DYNH_REGEXP) {
    ScrStr *s = scr_str_new("lastIndex", 9);
    scr_dyn_arr_push(out, scr_dyn_new_str(s));
    scr_str_release(s);
  }
  if (hp_seeded_name(handle->v.handle.tag, "verifyError", 11) &&
      !hp_has(props, "verifyError", 11)) {
    ScrStr *s = scr_str_new("verifyError", 11);
    scr_dyn_arr_push(out, scr_dyn_new_str(s));
    scr_str_release(s);
  }
  for (; i < n; i++) scr_dyn_arr_push(out, scr_dyn_retain(names->v.arr.items[i]));
  scr_dyn_release(names);
  return out;
}

static bool hp_own_names(const ScrDyn *handle, ScrDyn **out) {
  if (!hp_accepts(handle->v.handle.tag)) return false;
  *out = hp_names_merge(handle, hp_table_of(handle), false);
  return true;
}

static bool hp_for_in_keys(const ScrDyn *handle, ScrDyn **out) {
  if (!hp_accepts(handle->v.handle.tag)) return false;
  *out = hp_names_merge(handle, hp_table_of(handle), true);
  return true;
}

/* Whether the key still answers an enumerable own property: the table's
 * entry, or the class's seeded property, which a read never adds to it. */
static bool hp_key_enumerable(const ScrDyn *handle, ScrDyn *props, const ScrStr *key) {
  if (hp_seeded_name(handle->v.handle.tag, key->data, key->len) &&
      !hp_has(props, key->data, key->len))
    return true;
  if (!props) return false;
  ScrDyn *desc = scr_dyn_own_descriptor(props, key);
  if (!desc) return false;
  ScrDyn *flag = desc->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(desc, "enumerable", 10) : NULL;
  bool enumerable = flag && scr_dyn_truthy(flag);
  scr_dyn_release(desc);
  return enumerable;
}

/* An own property's value with the handle as `this`: the table's entry, or
 * the class's seeded property. +1, or NULL with an exception pending. */
static ScrDyn *hp_read_own(const ScrDyn *handle, ScrDyn *props, const ScrStr *key) {
  if (hp_has(props, key->data, key->len))
    return hp_read(props, (ScrDyn *)handle, key->data, key->len);
  return hp_seeded_name(handle->v.handle.tag, key->data, key->len)
             ? hp_seeded_value(handle)
             : scr_dyn_retain(scr_dyn_undefined());
}

/* The ScrObjWalk modes scr_json.c passes (private to that unit). */
enum { HP_WALK_KEYS = 0, HP_WALK_VALUES = 1, HP_WALK_ENTRIES = 2 };

/* Object.keys/values/entries: the table's own string keys listed up front,
 * each key's enumerability and value read when the walk reaches it, as
 * EnumerableOwnProperties does. Accessors run with the handle as `this`. */
static bool hp_objwalk(const ScrDyn *handle, int mode, ScrDyn **out) {
  if (!hp_accepts(handle->v.handle.tag)) return false;
  ScrDyn *props = hp_table_of(handle);
  /* The key list is a snapshot, but an accessor run for an earlier key can
   * hide a later one or reveal one that was not enumerable when the walk
   * began, so the snapshot holds every own key and the loop asks each key's
   * descriptor when it reaches it. */
  ScrDyn *keys = hp_names_merge(handle, props, false);
  if (mode == HP_WALK_KEYS) {
    ScrDyn *enumerable = scr_dyn_new_arr();
    for (size_t i = 0; i < keys->v.arr.len; i++) {
      if (hp_key_enumerable(handle, props, keys->v.arr.items[i]->v.str))
        scr_dyn_arr_push(enumerable, scr_dyn_retain(keys->v.arr.items[i]));
    }
    scr_dyn_release(keys);
    *out = enumerable;
    return true;
  }
  ScrDyn *result = scr_dyn_new_arr();
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    ScrStr *k = keys->v.arr.items[i]->v.str;
    /* A key the walk itself added is not in the snapshot; one it deleted or
     * hid answers no enumerable descriptor here. */
    if (!hp_key_enumerable(handle, props, k)) continue;
    ScrDyn *value = hp_read_own(handle, props, k);
    if (!value) { scr_dyn_release(result); scr_dyn_release(keys); *out = NULL; return true; }
    if (mode == HP_WALK_VALUES) {
      scr_dyn_arr_push(result, value);
    } else {
      ScrDyn *pair = scr_dyn_new_arr();
      scr_dyn_arr_push(pair, scr_dyn_retain(keys->v.arr.items[i]));
      scr_dyn_arr_push(pair, value);
      scr_dyn_arr_push(result, pair);
    }
  }
  scr_dyn_release(keys);
  *out = result;
  return true;
}

/* Integrity lives on the table. Freezing a RegExp would make lastIndex
 * read-only, which the regex unit does not honor: refused. Map and Set
 * also mark their collection for preventExtensions and seal (the ordinary
 * path runs after this one). */
static bool hp_integrity(ScrDyn *handle, int op, ScrDyn **out_value, bool *out_bool) {
  ScrDynHandleTag tag = handle->v.handle.tag;
  if (!hp_accepts(tag) || tag == SCR_DYNH_CHILD) return false;
  bool collection = tag == SCR_DYNH_MAP || tag == SCR_DYNH_SET;
  if (op <= 2) {
    if (op == 2 && tag == SCR_DYNH_REGEXP) {
      static const char message[] = "Object.freeze of a RegExp is not supported yet";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      *out_value = NULL;
      return true;
    }
    ScrDyn *props = hp_props_of_box(handle);
    if (!props) { *out_value = NULL; return true; }
    ScrDyn *r = op == 0 ? scr_dyn_prevent_extensions(props) : op == 1 ? scr_dyn_seal(props) : scr_dyn_freeze(props);
    if (!r) { *out_value = NULL; return true; }
    scr_dyn_release(r);
    /* Freezing a collection changes only its own properties, which the
     * table holds; the ordinary path has no collection branch for it. */
    if (collection && op < 2) return false;
    *out_value = scr_dyn_retain(handle);
    return true;
  }
  ScrDyn *props = hp_table_of(handle);
  if (!props) {
    if (collection) return false;
    *out_bool = op == 3; /* a handle without a table is extensible, not sealed, not frozen */
    return true;
  }
  if (op == 5 && tag == SCR_DYNH_REGEXP) {
    *out_bool = false; /* lastIndex stays writable (freeze is refused) */
    return true;
  }
  *out_bool = op == 3 ? scr_dyn_is_extensible(props) : op == 4 ? scr_dyn_is_sealed(props) : scr_dyn_is_frozen(props);
  return true;
}

/* The class's member read for `handle`, skipping its own-property table:
 * the original ops the table wrapper forwards to. */
static ScrDyn *hp_class_get(const ScrDyn *handle, const char *key, size_t key_len) {
  ScrDynHandleTag tag = handle->v.handle.tag;
  const ScrDynHandleOps *orig = hp_wrapped[tag] ? hp_orig[tag] : hp_current_ops(tag);
  return orig->get ? orig->get(handle->v.handle.ptr, key, key_len) : NULL;
}

static const ScrDynHandlePropsHooks hp_hooks = {
  .table = hp_table_of, .install = hp_install, .class_get = hp_class_get,
  .write_table = hp_write_table,
  .in = hp_in, .has_own = hp_has_own, .delete_key = hp_delete_key,
  .own_descriptor = hp_own_descriptor, .define = hp_define, .own_names = hp_own_names,
  .objwalk = hp_objwalk, .for_in_keys = hp_for_in_keys, .integrity = hp_integrity,
  .released = hp_released,
};

static ScrDyn *hp_get(void *h, const char *key, size_t key_len) {
  ScrDyn *props = hp_find(h);
  if (hp_has(props, key, key_len)) {
    ScrDyn *self = scr_dyn_new_handle(h, SCR_DYNH_CHILD);
    ScrDyn *result = hp_read(props, self, key, key_len);
    scr_dyn_release(self);
    return result;
  }
  const ScrDynHandleOps *orig = hp_orig[SCR_DYNH_CHILD];
  ScrDyn *value = orig->get(h, key, key_len);
  if (value || scr_exc_pending()) return value;
  return hp_method_value(h, key, key_len);
}

static bool hp_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrDyn *props = hp_find(h);
  ScrDynProp found;
  const ScrDynProp *entry = hp_entry(props, key, key_len, &found) ? &found : NULL;
  if (entry && entry->accessor) {
    /* An accessor's setter runs on the child. Without one the write throws
     * the strict-mode TypeError, as the other handle getters do. */
    if (!entry->setter) {
      /* Built at its exact length: a property name has no length limit. */
      static const char head[] = "Cannot set property ";
      static const char tail[] = " of #<ChildProcess> which has only a getter";
      size_t len = sizeof head - 1 + key_len + sizeof tail - 1;
      char *msg = malloc(len);
      if (!msg) scr_trap("scriptc: out of memory\n");
      memcpy(msg, head, sizeof head - 1);
      memcpy(msg + sizeof head - 1, key, key_len);
      memcpy(msg + sizeof head - 1 + key_len, tail, sizeof tail - 1);
      scr_throw_error_msg(SCR_ERR_TYPE, msg, len);
      free(msg);
      return true;
    }
    ScrDyn *setter = scr_dyn_retain(entry->setter);
    ScrDyn *self = scr_dyn_new_handle(h, SCR_DYNH_CHILD);
    ScrDyn *arg = (ScrDyn *)value;
    scr_dyn_this_push_dyn(self);
    ScrDyn *result = scr_dyn_call(setter, &arg, 1, "setter");
    scr_dyn_this_pop();
    scr_dyn_release(self);
    scr_dyn_release(setter);
    if (result) scr_dyn_release(result);
    return true;
  }
  return false;
}

static ScrDyn *hp_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                         const char *what) {
  ScrDyn *props = hp_find(h);
  size_t len = strlen(method);
  if (hp_from_method_value(h, method) || !hp_has(props, method, len))
    return hp_orig[SCR_DYNH_CHILD]->invoke(h, self, method, args, argc, what);
  ScrDyn *fn = hp_read(props, self, method, len);
  if (!fn) return NULL;
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(fn, args, argc, what);
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  return result;
}

/* Programs that add properties to handles call it at start (%main), and
 * again after the child unit reinstalls its ops (scr_child_on_dyn_hp).
 * `child` is 1 when the program adds properties to children: only then
 * does the child tag take a wrapper (its unit installs its ops before
 * %main, and a program without child additions never boxes one). */
void scr_dyn_handle_props_install(double child) {
  scr_dyn_handle_props_hooks = &hp_hooks;
  if (child == 0) return;
  hp_members_open[SCR_DYNH_CHILD] = true;
  const ScrDynHandleOps *current = hp_current_ops(SCR_DYNH_CHILD);
  if (current == &hp_ops[SCR_DYNH_CHILD]) return;
  hp_refresh(SCR_DYNH_CHILD, current);
  hp_wrapped[SCR_DYNH_CHILD] = true;
  scr_dyn_handle_install(SCR_DYNH_CHILD, &hp_ops[SCR_DYNH_CHILD]);
}

/* The program's member-name grants, `<Class>:<name>,<name>;<Class>:*`:
 * names its compiler reroutes through the box, so a write or definition of
 * one lands in the table instead of keeping the member refusal. Names a
 * builtin algorithm or an implicit conversion reads are ignored here. */
void scr_dyn_handle_props_grant(ScrStr *grants) {
  if (!grants) return;
  if (!hp_slots && !hp_grants) scr_atexit(hp_cleanup); /* the table registers it otherwise */
  const char *p = grants->data;
  const char *end = grants->data + grants->len;
  while (p < end) {
    const char *semi = memchr(p, ';', (size_t)(end - p));
    if (!semi) semi = end;
    const char *colon = memchr(p, ':', (size_t)(semi - p));
    ScrDynHandleTag tag;
    if (colon && hp_class_tag(p, (size_t)(colon - p), &tag)) {
      for (const char *q = colon + 1; q < semi;) {
        const char *comma = memchr(q, ',', (size_t)(semi - q));
        if (!comma) comma = semi;
        if (comma - q == 1 && q[0] == '*') hp_members_open[tag] = true;
        else if (comma > q) hp_add_grant(tag, q, (size_t)(comma - q));
        q = comma + 1;
      }
    }
    p = semi + 1;
  }
}

/* Object.defineProperty / Reflect.defineProperty: every accepted handle
 * target defines the property on its table (the hooks handle the rest). */
ScrDyn *scr_dyn_define_property_hp(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor) {
  return scr_dyn_define_property(target, key, descriptor);
}

/* Object.getOwnPropertyDescriptor / Reflect.getOwnPropertyDescriptor. */
ScrDyn *scr_dyn_get_own_property_descriptor_hp(ScrDyn *target, ScrDyn *key) {
  return scr_dyn_get_own_property_descriptor(target, key);
}

/* Object.defineProperties in a program with handle tables: a handle
 * target defines each descriptor on its table (scr_dyn_define_props
 * lives in an always-linked unit that rejects non-objects). */
ScrDyn *scr_dyn_define_props_hp(ScrDyn *target, ScrDyn *descs) {
  if (target->kind != SCR_DYN_HANDLE || !hp_accepts(target->v.handle.tag) || descs->kind != SCR_DYN_OBJ)
    return scr_dyn_define_props(target, descs); /* its own errors and paths */
  /* Every descriptor is read and converted before any is defined, so a
   * later invalid descriptor leaves the table untouched. */
  ScrDyn *pending = scr_dyn_define_props_pending(descs, scr_dyn_descriptor_snapshot);
  if (!pending) return NULL;
  bool ok = true;
  for (size_t i = 0; i < pending->v.arr.len && ok; i++) {
    ScrDyn *pair = pending->v.arr.items[i];
    ScrDyn *out = NULL;
    hp_define(target, pair->v.arr.items[0], pair->v.arr.items[1], &out, NULL);
    if (!out) ok = false;
    else scr_dyn_release(out);
  }
  scr_dyn_release(pending);
  return ok ? scr_dyn_retain(target) : NULL;
}

/* The `then` of the thenable `scr_dyn_promise_resolve_hp` adopts: it calls
 * the child's own `then` with the child as `this`, the call Node's
 * thenable adoption makes. Function.prototype.bind made it a bound
 * function, whose name and length reads Node never performs on this path;
 * a throwing accessor there could also leave bind with no function. */
static ScrDyn *hp_child_then_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrDyn *then = scr_box_get_ref(closure->caps[0]);     /* +1 */
  ScrDyn *receiver = scr_box_get_ref(closure->caps[1]); /* +1 */
  scr_dyn_this_push_dyn(receiver);
  ScrDyn *result = scr_dyn_call(then, args, argc, "then");
  scr_dyn_this_pop();
  scr_dyn_release(receiver);
  scr_dyn_release(then);
  return result;
}

/* PromiseResolve for `await`: a child with a callable `then` property is a
 * thenable, adopted through an object whose `then` calls it with the child
 * as `this`. */
ScrPromise *scr_dyn_promise_resolve_hp(ScrDyn *value, ScrDyn *reader) {
  if (value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_CHILD) {
    ScrDyn *props = hp_find(value->v.handle.ptr);
    if (hp_has(props, "then", 4)) {
      ScrDyn *then = scr_dyn_obj_read(props, "then", 4);
      if (!then) {
        if (scr_exc_pending()) {
          /* A `then` accessor threw: Node rejects the resolving promise. */
          ScrPromise *rejected = scr_promise_new();
          scr_promise_reject_pending(rejected);
          return rejected;
        }
        return scr_dyn_promise_resolve(value, reader);
      }
      if (then->kind == SCR_DYN_FUNC) {
        ScrClosure *adapter = scr_closure_new(NULL, 2);
        adapter->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
        adapter->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
        scr_box_set_ref(adapter->caps[0], scr_dyn_retain(then));
        scr_box_set_ref(adapter->caps[1], scr_dyn_retain(value));
        ScrDyn *call = scr_dyn_new_func(adapter, &hp_child_then_call, 1, "%childThen", "then");
        ScrDyn *thenable = scr_dyn_new_obj();
        scr_dyn_obj_set(thenable, "then", 4, call); /* moves the +1 */
        ScrPromise *promise = scr_dyn_promise_resolve(thenable, reader);
        scr_dyn_release(thenable);
        scr_dyn_release(then);
        return promise;
      }
      scr_dyn_release(then);
    }
  }
  return scr_dyn_promise_resolve(value, reader);
}

/* child.on(event, listener) from typed code reinstalls the child unit's
 * ops; wrap them again. */
void scr_child_on_dyn_hp(ScrChild *child, ScrStr *event, ScrDyn *listener) {
  scr_child_on_dyn(child, event, listener);
  scr_dyn_handle_props_install(1.0);
}

/* The graph walkers (console.log, util.inspect, JSON.stringify, deep
 * equality) cannot print or compare a handle's own properties: refuse a
 * value whose graph holds a handle with any. Mirrors scr_js_wrapper.c's
 * scr_js_wrapper_found; accessors are not called. */

/* The objects the walk has entered and the shallowest depth it reached
 * each at: an object the graph reaches again would otherwise be walked
 * down every path, and two self-references are 2^64 paths at the depth
 * cap. A later, shallower arrival is still walked, because the depth cap
 * left part of its subtree unsearched the first time. Lookups go through
 * an identity hash: a wide JSON graph visits every element, and a linear
 * identity scan over the visited set would make the guard quadratic in
 * its width. */
#define HP_SEEN_INLINE 32
typedef struct {
  const ScrDyn *value; /* NULL = empty slot */
  int depth;
} HpSeenItem;

typedef struct {
  HpSeenItem inline_items[HP_SEEN_INLINE];
  HpSeenItem *items;
  size_t len, cap; /* cap: 0 or a power of two, at most half full */
} HpSeen;

#ifdef SCR_CYC_TESTING
/* Deterministic regression hook (scr_handle_props_cycle.test.c): the number
 * of probes hp_seen_add made, which distinguishes the hash lookup's O(1)
 * from the old linear scan's O(visited). */
static size_t hp_seen_probes;
size_t scr_dyn_handle_props_seen_probes(void) { return hp_seen_probes; }
#define HP_SEEN_PROBE() (hp_seen_probes++)
#else
#define HP_SEEN_PROBE() ((void)0)
#endif

static void hp_seen_init(HpSeen *seen) {
  memset(seen->inline_items, 0, sizeof seen->inline_items);
  seen->items = seen->inline_items;
  seen->len = 0;
  seen->cap = HP_SEEN_INLINE;
}

static void hp_seen_free(HpSeen *seen) {
  if (seen->items != seen->inline_items) free(seen->items);
}

static size_t hp_seen_bucket(const ScrDyn *value, size_t cap) {
  uintptr_t x = (uintptr_t)value;
  x ^= x >> 33;
  x *= UINT64_C(0xff51afd7ed558ccd);
  x ^= x >> 33;
  return (size_t)x & (cap - 1);
}

static void hp_seen_grow(HpSeen *seen) {
  size_t cap = seen->cap * 2;
  HpSeenItem *grown = calloc(cap, sizeof *grown);
  if (!grown) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < seen->cap; i++) {
    if (!seen->items[i].value) continue;
    size_t j = hp_seen_bucket(seen->items[i].value, cap);
    while (grown[j].value) j = (j + 1) & (cap - 1);
    grown[j] = seen->items[i];
  }
  if (seen->items != seen->inline_items) free(seen->items);
  seen->items = grown;
  seen->cap = cap;
}

/* Whether the walk should enter `value` at `depth`. */
static bool hp_seen_add(HpSeen *seen, const ScrDyn *value, int depth) {
  if ((seen->len + 1) * 2 > seen->cap) hp_seen_grow(seen);
  for (size_t i = hp_seen_bucket(value, seen->cap);; i = (i + 1) & (seen->cap - 1)) {
    HP_SEEN_PROBE();
    HpSeenItem *item = &seen->items[i];
    if (!item->value) {
      item->value = value;
      item->depth = depth;
      seen->len++;
      return true;
    }
    if (item->value != value) continue;
    if (item->depth <= depth) return false;
    item->depth = depth;
    return true;
  }
}

static bool hp_found(const ScrDyn *value, int depth, HpSeen *seen) {
  if (!value || depth > 64) return false;
  /* No handle has a property table, so the walk cannot find one. This is
   * the common case for a fetch-only program, whose serialization guard
   * must not cost a walk of the value it serializes. */
  if (hp_count == 0) return false;
  if (value->kind == SCR_DYN_HANDLE) {
    ScrDyn *props = hp_find(value->v.handle.ptr);
    return props && scr_dyn_obj_count(props) > 0;
  }
  if (value->kind != SCR_DYN_ARR && value->kind != SCR_DYN_OBJ) return false;
  if (!hp_seen_add(seen, value, depth)) return false;
  if (value->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < value->v.arr.len; i++)
      if (hp_found(value->v.arr.items[i], depth + 1, seen)) return true;
    return false;
  }
  for (size_t i = 0, n = scr_dyn_obj_count(value); i < n; i++) {
    ScrDynProp p = scr_dyn_obj_prop_at(value, i);
    if (!p.accessor && hp_found(p.value, depth + 1, seen)) return true;
  }
  return false;
}

static void hp_refuse(const ScrStr *consumer) {
  char message[200];
  snprintf(message, sizeof message,
           "%.*s of a Date, RegExp, Map, Set or buffer with added own properties is not supported yet",
           (int)(consumer->len > 120 ? 120 : consumer->len), consumer->data);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, strlen(message), "SC2020");
}

ScrDyn *scr_dyn_handle_props_guard(ScrDyn *value, ScrStr *consumer) {
  if (hp_count == 0) return scr_dyn_retain(value);
  HpSeen seen;
  hp_seen_init(&seen);
  bool found = hp_found(value, 0, &seen);
  hp_seen_free(&seen);
  if (found) { hp_refuse(consumer); return NULL; }
  return scr_dyn_retain(value);
}

ScrArr *scr_dyn_handle_props_guard_list(ScrArr *values, ScrStr *consumer) {
  if (hp_count == 0) return scr_arr_retain(values);
  HpSeen seen;
  hp_seen_init(&seen);
  bool found = false;
  for (size_t i = 0; i < values->len && !found; i++) {
    ScrDyn *value = scr_arr_get_ref(values, (double)i);
    found = hp_found(value, 0, &seen);
    scr_dyn_release(value);
  }
  hp_seen_free(&seen);
  if (found) { hp_refuse(consumer); return NULL; }
  return scr_arr_retain(values);
}

/* The same check for a typed handle argument, boxed only for the check. */
void scr_dyn_handle_props_check(ScrDyn *value, ScrStr *consumer) {
  if (hp_count == 0) return;
  HpSeen seen;
  hp_seen_init(&seen);
  bool found = hp_found(value, 0, &seen);
  hp_seen_free(&seen);
  if (found) hp_refuse(consumer);
}

#if defined(SCR_HANDLE_PROPS_TEST)
/* Test-only: run the thread-exit cleanup now, as a thread's exit does, so a
 * test can check what it releases while the handle is still held. */
void scr_dyn_handle_props_cleanup_for_test(void) { hp_cleanup(); }
#endif
