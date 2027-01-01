#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>
#include "scr_key.h"

/* Node 24 strict comparison for values whose checked representation retains
 * their observable shape. Never materialize an opaque native object as an
 * ordinary record: doing so would discard its intrinsic brand/prototype. */
typedef struct ScrDeepFrame {
  const ScrDyn *a, *b;
  const struct ScrDeepFrame *parent;
} ScrDeepFrame;

static bool util_deep_refused(const char *kind) {
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, "util.isDeepStrictEqual over ");
  scr_jb_puts(&message, kind);
  scr_jb_puts(&message, " is not supported yet");
  ScrStr *text = scr_jb_finish(&message);
  scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "SC2020");
  scr_str_release(text);
  return false;
}

static bool util_deep_equal(const ScrDyn *, const ScrDyn *, bool, const ScrDeepFrame *);

static ScrDyn *util_deep_property_value(const ScrDyn *owner, const ScrDynProp *prop);

static size_t util_deep_key_count(const ScrDyn *table) {
  size_t count = 0;
  if (table) for (size_t i = 0; i < scr_dyn_obj_count(table); i++) count += scr_dyn_obj_prop_at(table, i).enumerable;
  return count;
}

static bool util_deep_same_keys(const ScrDyn *a, const ScrDyn *b) {
  if (util_deep_key_count(a) != util_deep_key_count(b)) return false;
  if (a) for (size_t i = 0; i < scr_dyn_obj_count(a); i++) {
    ScrDynProp e = scr_dyn_obj_prop_at(a, i);
    if (e.enumerable && (!b || !scr_dyn_obj_enumerable(b, e.key, e.key_len))) return false;
  }
  return true;
}

/* The constructor an ordinary object's chain implies: Node answers the
 * intrinsic Object, which the runtime's interned value names when the program
 * links the unit that interns it, and Object.prototype otherwise. */
static ScrDyn *util_deep_object_constructor(void) {
  if (scr_dyn_global_constructor_opt_hook) {
    ScrDyn *interned = scr_dyn_global_constructor_opt_hook("Object");
    if (interned) return interned;
  }
  return scr_dyn_object_prototype();
}

static bool util_deep_is_array(const ScrDyn *d) {
  while (d && d->kind == SCR_DYN_PROXY) {
    if (d->v.proxy.handler == NULL) {
      static const char message[] = "Cannot perform 'IsArray' on a proxy that has been revoked";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return false;
    }
    d = d->v.proxy.target;
  }
  return d && (d->kind == SCR_DYN_ARR || scr_dyn_ref_is_array(d));
}

/* Node's constructor gate reads the first `constructor` member of the
 * prototype chain with a Get, so an own accessor's getter runs with the value
 * as `this`, and a chain that carries none answers its intrinsic. */
static ScrDyn *util_deep_constructor(const ScrDyn *value) {
  if (value->kind == SCR_DYN_PROXY) return scr_dyn_obj_read(value, "constructor", 11);
  ScrDyn *held = NULL;
  const ScrDyn *p = value, *last = value;
  while (p) {
    if (p->kind == SCR_DYN_TYPED_REF) {
      ScrDyn *materialized = scr_dyn_typed_ref_materialize((ScrDyn *)p);
      if (!materialized) { scr_dyn_release(held); return NULL; }
      scr_dyn_release(held);
      held = materialized;
      p = materialized;
    }
    last = p;
    const ScrDyn *table = p->kind == SCR_DYN_OBJ ? p : p->kind == SCR_DYN_ARR ? p->v.arr.properties : NULL;
    if (table) for (size_t i = 0; i < scr_dyn_obj_count(table); i++) {
      ScrDynProp e = scr_dyn_obj_prop_at(table, i);
      if (e.key_len == 11 && !memcmp(e.key, "constructor", 11)) {
        ScrDyn *result = util_deep_property_value(value, &e);
        scr_dyn_release(held);
        return result;
      }
    }
    p = p->prototype;
  }
  ScrDyn *result = last->null_proto ? scr_dyn_retain(scr_dyn_undefined())
    : last->kind == SCR_DYN_ARR ? scr_dyn_array_constructor() : util_deep_object_constructor();
  scr_dyn_release(held);
  return result;
}

/* Whether the value owns a `constructor` property, which Node's gate reads
 * with hasOwn: an accessor counts, and a data property answers without
 * running code. */
static bool util_deep_own_constructor(const ScrDyn *value) {
  if (value->kind == SCR_DYN_PROXY) {
    ScrStr *name = scr_str_new("constructor", 11);
    ScrDyn *desc = scr_dyn_own_descriptor(value, name);
    scr_str_release(name);
    if (!desc) return false;
    bool present = desc->kind != SCR_DYN_UNDEF;
    scr_dyn_release(desc);
    return present;
  }
  const ScrDyn *table = value->kind == SCR_DYN_OBJ ? value : value->kind == SCR_DYN_ARR ? value->v.arr.properties : NULL;
  return table && scr_dyn_obj_get(table, "constructor", 11) != NULL;
}

/* Whether two constructor answers name the same constructor. Object.prototype
 * is the identity token for the Object constructor, so a function whose own
 * `prototype` is that token answers it too. */
static bool util_deep_constructor_same(const ScrDyn *x, const ScrDyn *y) {
  if (scr_dyn_strict_eq(x, y)) return true;
  ScrDyn *token = scr_dyn_object_prototype();
  const ScrDyn *other = NULL;
  if (scr_dyn_strict_eq(x, token)) other = y;
  else if (scr_dyn_strict_eq(y, token)) other = x;
  bool same = false;
  if (other && other->kind == SCR_DYN_FUNC && other->v.fn.name != NULL &&
      !strcmp(other->v.fn.name, "Object")) {
    ScrDyn *prototype = scr_dyn_obj_read(other, "prototype", 9);
    same = prototype && !scr_exc_pending() && scr_dyn_strict_eq(prototype, token);
    scr_dyn_release(prototype);
  }
  scr_dyn_release(token);
  return same;
}

/* Whether a `constructor` value is one of the well-known constructors Node's
 * gate compares by identity: the candidate's name picks one intrinsic getter,
 * and the identity check decides. */
static bool util_deep_well_known_constructor(const ScrDyn *value) {
  static const char *const interned[] = {
    "Object", "Date", "RegExp", "Map", "Set", "Promise", "WeakMap", "WeakSet",
    "Function", "DataView",
  };
  if (value->kind != SCR_DYN_FUNC || value->v.fn.name == NULL) return false;
  const char *name = value->v.fn.name;
  ScrDyn *intrinsic = NULL;
  if (!strcmp(name, "Array")) intrinsic = scr_dyn_array_constructor();
  else if (!strcmp(name, "ArrayBuffer")) intrinsic = scr_array_buffer_constructor();
  else if (!strcmp(name, "Buffer")) {
    if (scr_bytes_buffer_constructor_fn) intrinsic = scr_bytes_buffer_constructor_fn();
  }
  else if (!strcmp(name, "Error")) intrinsic = scr_dyn_error_constructor("Error");
  else {
    for (size_t i = 0; !intrinsic && i < SCR_BYTES_ELEM_COUNT; i++) {
      if (strcmp(name, scr_bytes_elem_name((ScrBytesElem)i)) != 0) continue;
      ScrStr *key = scr_str_new(name, strlen(name));
      intrinsic = scr_bytes_constructor(key);
      scr_str_release(key);
    }
    if (!intrinsic && scr_dyn_global_constructor_opt_hook) {
      for (size_t i = 0; !intrinsic && i < sizeof interned / sizeof interned[0]; i++)
        if (!strcmp(name, interned[i])) intrinsic = scr_dyn_global_constructor_opt_hook(name);
    }
  }
  bool same = intrinsic && scr_dyn_same_value(value, intrinsic);
  scr_dyn_release(intrinsic);
  return same;
}

/* Symbol.toStringTag through a Get, which runs an accessor's getter with the
 * value as `this`. */
static ScrDyn *util_deep_tag_get(const ScrDyn *value) {
  const ScrDyn *key = scr_dyn_to_string_tag_symbol();
  if (!key && scr_sym_well_known_make_hook) { scr_sym_well_known_make_hook("toStringTag", 11); key = scr_dyn_to_string_tag_symbol(); }
  return key ? scr_dyn_symbol_key_get(value, key, false) : scr_dyn_retain(scr_dyn_undefined());
}

/* The X in the "[object X]" string Object.prototype.toString answers: the tag
 * when it is a string, and otherwise the value's built-in tag. */
static ScrStr *util_deep_tag_string(const ScrDyn *value) {
  ScrDyn *tag = util_deep_tag_get(value);
  if (!tag) return NULL;
  ScrStr *result = NULL;
  if (tag->kind == SCR_DYN_STR) {
    result = scr_str_retain(tag->v.str);
  } else if (value->kind == SCR_DYN_ARR) {
    result = scr_str_new("Array", 5);
  } else {
    ScrError *error = scr_errdyn_err_of(value);
    if (error) scr_error_release(error);
    const char *builtin = error ? "Error" : "Object";
    result = scr_str_new(builtin, strlen(builtin));
  }
  scr_dyn_release(tag);
  return result;
}

/* Node's tag gate for an ordinary object pair: the first side's tag is read
 * three times, or four when both sides answer one, and the second side's once
 * or twice. A pair of undefined tags compares the "[object X]" strings instead,
 * and a getter that throws leaves the exception pending. */
static bool util_deep_tag_gate(const ScrDyn *a, const ScrDyn *b, bool *same) {
  ScrDyn *first = util_deep_tag_get(a);
  if (!first) return false;
  scr_dyn_release(first);
  ScrStr *tag_a = util_deep_tag_string(a);
  if (!tag_a) return false;
  ScrDyn *third = util_deep_tag_get(a);
  bool ok = third != NULL;
  *same = false;
  if (ok && third->kind != SCR_DYN_UNDEF) {
    ScrDyn *tag_b = util_deep_tag_get(b);
    ok = tag_b != NULL;
    if (ok && tag_b->kind != SCR_DYN_UNDEF) {
      ScrDyn *x = util_deep_tag_get(a);
      ScrDyn *y = x ? util_deep_tag_get(b) : NULL;
      ok = x && y && !scr_exc_pending();
      *same = ok && scr_dyn_strict_eq(x, y);
      scr_dyn_release(x);
      scr_dyn_release(y);
    } else if (ok) {
      ScrStr *tag_b_string = util_deep_tag_string(b);
      ok = tag_b_string != NULL;
      if (ok) { *same = scr_str_eq(tag_a, tag_b_string); scr_str_release(tag_b_string); }
    }
    scr_dyn_release(tag_b);
  } else if (ok) {
    ScrStr *tag_b_string = util_deep_tag_string(b);
    ok = tag_b_string != NULL;
    if (ok) { *same = scr_str_eq(tag_a, tag_b_string); scr_str_release(tag_b_string); }
  }
  scr_dyn_release(third);
  scr_str_release(tag_a);
  return ok && !scr_exc_pending();
}

/* Node's keyCheck reads each corresponding property through a Get
 * (`a[key]` and `b[key]`), so an own accessor takes part by the value its
 * getter answers, run with the object as `this`. A throwing getter
 * propagates to the caller, and a side without a getter answers undefined.
 * `owner` is the object the descriptor belongs to; the symbol-key tables
 * compare through their object so `this` is the instance, not the table. */
static ScrDyn *util_deep_property_value(const ScrDyn *owner, const ScrDynProp *prop) {
  if (!prop->accessor) return scr_dyn_retain(prop->value);
  if (!prop->getter) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *getter = scr_dyn_retain(prop->getter);
  scr_dyn_this_push_dyn(owner);
  ScrDyn *value = scr_dyn_call(getter, NULL, 0, "property getter");
  scr_dyn_this_pop();
  scr_dyn_release(getter);
  return value;
}

/* Copies the descriptor of the own key equal to (key, len) in `table` into
 * `*out`, with any enumerability: Node's keyCheck reads `b[key]` by name,
 * not through the enumerable snapshot it already took. */
static bool util_deep_find_prop(const ScrDyn *table, const char *key, size_t len,
                                ScrDynProp *out) {
  if (!table) return false;
  for (size_t j = 0; j < scr_dyn_obj_count(table); j++) {
    ScrDynProp candidate = scr_dyn_obj_prop_at(table, j);
    if (candidate.key_len == len && !memcmp(candidate.key, key, len)) {
      *out = candidate;
      return true;
    }
  }
  return false;
}

/* The table an owner keeps its named (or symbol-keyed) properties in right
 * now. A getter the comparison runs can rematerialize a typed view, which
 * swaps an array's properties table for a fresh one in place and releases
 * the old table; a table pointer is therefore only used until the next
 * callback and re-resolved afterwards. */
static const ScrDyn *util_deep_table(const ScrDyn *owner, bool symbols) {
  if (symbols) return owner->symbol_properties;
  return owner->kind == SCR_DYN_ARR ? owner->v.arr.properties : owner;
}

static bool util_deep_properties(const ScrDyn *owner_a, const ScrDyn *owner_b,
                                 bool symbols, bool skip, const ScrDeepFrame *frame) {
  const ScrDyn *a = util_deep_table(owner_a, symbols);
  const ScrDyn *b = util_deep_table(owner_b, symbols);
  if (util_deep_key_count(a) != util_deep_key_count(b)) return false;
  if (!b) return true;
  /* Node's keyCheck snapshots Object.keys(b) before any Get runs and then
   * reads `a[key]` and `b[key]` for each snapshot key, so a getter runs in
   * b's key order whichever order the two sides keep theirs in. The keys are
   * copied: a getter may add or remove b's entries, which moves, drops or
   * frees the descriptor storage the live table holds. */
  typedef struct {
    const char *key;
    size_t len;
  } DeepKey;
  size_t nb = scr_dyn_obj_count(b);
  DeepKey *keys = nb ? malloc(nb * sizeof *keys) : NULL;
  if (nb && !keys) scr_trap("scriptc: out of memory\n");
  size_t nkeys = 0;
  for (size_t i = 0; i < nb; i++) {
    ScrDynProp y = scr_dyn_obj_prop_at(b, i);
    if (!y.enumerable) continue;
    char *copy = malloc(y.key_len ? y.key_len : 1);
    if (!copy) scr_trap("scriptc: out of memory\n");
    memcpy(copy, y.key, y.key_len);
    keys[nkeys].key = copy;
    keys[nkeys].len = y.key_len;
    nkeys++;
  }
  bool same = true;
  for (size_t i = 0; same && i < nkeys; i++) {
    ScrDynProp xp;
    /* The comparison's own callbacks can replace either table (see
     * util_deep_table), so each Get looks its descriptor up in the table the
     * owner has at that moment. */
    if (!util_deep_find_prop(util_deep_table(owner_a, symbols), keys[i].key, keys[i].len, &xp) ||
        !xp.enumerable) {
      same = false;
      break;
    }
    // Materializing a cyclic typed child can refresh its ancestor table.
    // Read both values before that refresh replaces descriptor storage.
    ScrDyn *xv = util_deep_property_value(owner_a, &xp);
    /* a's getter may have deleted b's entry for this key: Node's second Get
     * reads `b[key]` as it stands at that moment, so the descriptor is
     * looked up afresh rather than carried across the callback. */
    ScrDyn *yv = NULL;
    if (xv && !scr_exc_pending()) {
      ScrDynProp yp;
      yv = util_deep_find_prop(util_deep_table(owner_b, symbols), keys[i].key, keys[i].len, &yp)
               ? util_deep_property_value(owner_b, &yp)
               : scr_dyn_retain(scr_dyn_undefined());
    }
    same = xv && yv && util_deep_equal(xv, yv, skip, frame);
    scr_dyn_release(xv);
    scr_dyn_release(yv);
  }
  for (size_t i = 0; i < nkeys; i++) free((void *)keys[i].key);
  free(keys);
  return same;
}

ScrDyn *scr_dyn_proxy_key_list(const ScrDyn *v);
static ScrDyn *util_deep_get_str(const ScrDyn *v, const char *key, size_t len) {
  return v->kind == SCR_DYN_PROXY ? scr_dyn_obj_read(v, key, len) : scr_dyn_obj_read_with_receiver(v, key, len, v);
}
static ScrDyn *util_deep_key_get(const ScrDyn *v, const ScrDyn *key) {
  if (key->kind == SCR_DYN_SYMBOL) return scr_dyn_symbol_key_get(v, key, false);
  return key->kind == SCR_DYN_STR ? util_deep_get_str(v, key->v.str->data, key->v.str->len) : scr_dyn_retain(scr_dyn_undefined());
}
static ScrDyn *util_deep_get_index(const ScrDyn *v, size_t i) { char buf[32]; snprintf(buf, sizeof buf, "%zu", i); return util_deep_get_str(v, buf, strlen(buf)); }
static ScrDyn *util_deep_own_desc(const ScrDyn *v, const ScrDyn *key) {
  return scr_dyn_get_own_property_descriptor((ScrDyn *)v, (ScrDyn *)key);
}
static bool util_deep_desc_true(const ScrDyn *desc, const char *name, size_t len) {
  ScrDyn *v = desc && desc->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(desc, name, len) : NULL;
  return v && v->kind == SCR_DYN_BOOL && v->v.b;
}
static bool util_deep_has_own_index(const ScrDyn *v, size_t i) {
  char buf[32]; snprintf(buf, sizeof buf, "%zu", i);
  ScrStr *name = scr_str_new(buf, strlen(buf)); ScrDyn *desc = scr_dyn_own_descriptor(v, name);
  scr_str_release(name);
  bool present = desc && desc->kind != SCR_DYN_UNDEF; scr_dyn_release(desc);
  return present;
}
static bool util_deep_has_own(const ScrDyn *v, const ScrDyn *key) {
  ScrDyn *desc = util_deep_own_desc(v, key);
  bool present = desc && desc->kind != SCR_DYN_UNDEF; scr_dyn_release(desc);
  return present;
}
static ScrDyn *util_deep_filter_keys(ScrDyn *all, const ScrDyn *v, bool indices) {
  if (!all) return NULL;
  ScrDyn *out = scr_dyn_new_arr();
  for (size_t i = 0; i < all->v.arr.len; i++) {
    ScrDyn *key = all->v.arr.items[i]; uint32_t index = 0;
    if (indices && key->kind == SCR_DYN_STR && scr_key_array_index(key->v.str->data, key->v.str->len, &index)) continue;
    ScrDyn *desc = util_deep_own_desc(v, key);
    if (!desc) { scr_dyn_release(all); scr_dyn_release(out); return NULL; }
    if (desc->kind != SCR_DYN_UNDEF && util_deep_desc_true(desc, "enumerable", 10)) scr_dyn_arr_push(out, scr_dyn_retain(key));
    scr_dyn_release(desc);
  }
  scr_dyn_release(all);
  return out;
}
static ScrDyn *util_deep_own_non_index_keys(const ScrDyn *v) {
  return util_deep_filter_keys(v->kind == SCR_DYN_PROXY ? scr_dyn_proxy_key_list(v) : scr_dyn_own_keys(v), v, true);
}
/* ── the built-in handle arms ──────────────────────────────────────────
 * internal/util/comparisons.mjs compares each built-in object by its
 * intrinsic value once the strict constructor and tag gates pass: a Date
 * by its time (an invalid date equals another invalid one), a RegExp by
 * source, flags and lastIndex, a Map or Set by its entries in any order,
 * a URL by its href, a URLSearchParams (which holds no own enumerable
 * properties) as equal to any other, an ArrayBuffer or SharedArrayBuffer by
 * its byte contents, and a WeakMap or WeakSet only by identity. A handle of
 * any other kind keeps the refusal: its own enumerable properties are not
 * modeled, so Node's key check has no honest answer here. */

static bool util_deep_handle_known(const ScrDyn *d) {
  if (d->kind != SCR_DYN_HANDLE) return false;
  switch (d->v.handle.tag) {
    case SCR_DYNH_DATE:
    case SCR_DYNH_REGEXP:
    case SCR_DYNH_MAP:
    case SCR_DYNH_SET:
    case SCR_DYNH_WEAK_MAP:
    case SCR_DYNH_WEAK_SET:
    case SCR_DYNH_URL:
    case SCR_DYNH_SEARCH_PARAMS:
    case SCR_DYNH_ARRAY_BUFFER:
    case SCR_DYNH_SHARED_ARRAY_BUFFER:
      return true;
    default:
      return false;
  }
}

/* Node's constructor gate for strict mode: both sides must answer the same
 * constructor value (a Date subclass object is not a Date). */
static bool util_deep_same_constructor(const ScrDyn *a, const ScrDyn *b) {
  ScrDyn *x = util_deep_constructor(a);
  ScrDyn *y = !scr_exc_pending() ? util_deep_constructor(b) : NULL;
  bool same = x && y && !scr_exc_pending() && util_deep_constructor_same(x, y);
  scr_dyn_release(x);
  scr_dyn_release(y);
  return same;
}

/* Node's strict-mode gate for object values (objectComparisonStart): a
 * well-known constructor, or a defined one the first side does not own, is
 * compared with the other side's, and any other object compares its two
 * prototypes instead. */
static bool util_deep_strict_gate(const ScrDyn *a, const ScrDyn *b) {
  ScrDyn *x = util_deep_constructor(a);
  bool compare_constructor = x && !scr_exc_pending() && util_deep_well_known_constructor(x);
  if (x && !compare_constructor && !scr_exc_pending()) {
    scr_dyn_release(x);
    x = util_deep_constructor(a);
    compare_constructor = x && !scr_exc_pending() && x->kind != SCR_DYN_UNDEF &&
      !util_deep_own_constructor(a);
  }
  bool same = false;
  if (x && !scr_exc_pending()) {
    if (compare_constructor) {
      scr_dyn_release(x);
      x = util_deep_constructor(a);
      ScrDyn *y = x && !scr_exc_pending() ? util_deep_constructor(b) : NULL;
      same = x && y && !scr_exc_pending() && util_deep_constructor_same(x, y);
      scr_dyn_release(y);
    } else {
      ScrDyn *pa = scr_dyn_get_prototype((ScrDyn *)a);
      ScrDyn *pb = pa && !scr_exc_pending() ? scr_dyn_get_prototype((ScrDyn *)b) : NULL;
      same = pa && pb && !scr_exc_pending() && scr_dyn_same_value(pa, pb);
      scr_dyn_release(pa);
      scr_dyn_release(pb);
    }
  }
  scr_dyn_release(x);
  return same && !scr_exc_pending();
}

static size_t util_deep_live_entries(const ScrMap *m) {
  size_t live = 0;
  for (double i = 0; i < scr_map_iter_count(m); i++) live += scr_map_iter_live(m, i);
  return live;
}

/* Grow the matched-slot bitmap so that `need` slots are addressable. The
 * collection being walked lives, so a member getter can append to it while
 * the comparison runs and the walk reaches slots past the size counted
 * before the walk began. */
static void util_deep_used_reserve(bool **used, size_t *cap, size_t need) {
  if (need <= *cap) return;
  size_t next = *cap ? *cap : 8;
  while (next < need) {
    if (next > SIZE_MAX / 2) scr_trap("scriptc: out of memory\n");
    next *= 2;
  }
  bool *grown = realloc(*used, next * sizeof *grown);
  if (!grown) scr_trap("scriptc: out of memory\n");
  memset(grown + *cap, 0, (next - *cap) * sizeof *grown);
  *used = grown;
  *cap = next;
}

/* A Set's elements or a Map's key/value pairs match member by member in any
 * order, as Node's setObjectEquiv/mapObjectEquiv decide them: each entry of
 * `b` pairs with a distinct deeply equal entry of `a`. `frame` carries the
 * pair being compared, so a collection that holds itself terminates through
 * the ancestor rule. */
static bool util_deep_collections(const ScrDyn *a, const ScrDyn *b, bool skip,
                                  const ScrDeepFrame *parent) {
  const ScrMap *ma = a->v.handle.ptr, *mb = b->v.handle.ptr;
  bool is_map = a->v.handle.tag == SCR_DYNH_MAP;
  size_t na = util_deep_live_entries(ma), nb = util_deep_live_entries(mb);
  if (na != nb) return false;
  if (!skip && !util_deep_same_constructor(a, b)) return false;
  if (nb == 0) return true;
  if (parent && !parent->parent) {
    if (parent->a == a) return parent->b == b;
    if (parent->b == b) return false;
  } else if (parent) {
    bool seen_a = false, seen_b = false;
    for (const ScrDeepFrame *p = parent; p; p = p->parent) {
      seen_a |= a == p->a || a == p->b;
      seen_b |= b == p->a || b == p->b;
    }
    if (seen_a || seen_b) return seen_a && seen_b;
  }
  /* Both collections are walked live, as Node's iterators walk them: a
   * member getter can append to either side, and Node compares the entries
   * the iterators then reach. The matched-slot bitmap is reserved as the
   * walk of `a` grows, so an entry appended to `a` during a comparison
   * cannot outrun it. */
  bool *used = NULL;
  size_t used_cap = 0;
  ScrDeepFrame frame = { a, b, parent };
  bool same = true;
  for (double j = 0; same && j < scr_map_iter_count(mb); j++) {
    if (!scr_map_iter_live(mb, j)) continue;
    ScrDyn *kb = scr_map_dyn_key(mb, j);
    ScrDyn *vb = is_map ? scr_map_dyn_value(mb, j) : NULL;
    bool matched = false;
    size_t slot = 0;
    for (double i = 0; same && !matched && i < scr_map_iter_count(ma); i++) {
      if (!scr_map_iter_live(ma, i)) continue;
      util_deep_used_reserve(&used, &used_cap, slot + 1);
      if (used[slot++]) continue;
      ScrDyn *ka = scr_map_dyn_key(ma, i);
      ScrDyn *va = is_map ? scr_map_dyn_value(ma, i) : NULL;
      matched = util_deep_equal(ka, kb, skip, &frame) &&
                (!is_map || util_deep_equal(va, vb, skip, &frame));
      scr_dyn_release(ka);
      scr_dyn_release(va);
      if (scr_exc_pending()) same = false;
    }
    scr_dyn_release(kb);
    scr_dyn_release(vb);
    if (same && !matched) same = false;
    if (same && slot > 0 && slot <= used_cap) used[slot - 1] = true;
  }
  free(used);
  return same;
}

static bool util_deep_handles(const ScrDyn *a, const ScrDyn *b, bool skip,
                              const ScrDeepFrame *parent) {
  if (a->kind != SCR_DYN_HANDLE || b->kind != SCR_DYN_HANDLE) return false;
  if (a->v.handle.tag != b->v.handle.tag) return false;
  switch (a->v.handle.tag) {
    case SCR_DYNH_DATE: {
      if (!skip && !util_deep_same_constructor(a, b)) return false;
      double t1 = scr_dyn_native_date_value(a), t2 = scr_dyn_native_date_value(b);
      return t1 == t2 || (t1 != t1 && t2 != t2);
    }
    case SCR_DYNH_REGEXP: {
      const ScrRegex *ra = a->v.handle.ptr, *rb = b->v.handle.ptr;
      /* Read the fields directly rather than through scr_regex_source and
       * scr_regex_flags: this unit links for util.parseArgs programs that
       * do not pull in the regex unit, and the linker still needs the
       * references resolved. */
      ScrStr *sa = scr_str_retain(ra->source), *sb = scr_str_retain(rb->source);
      bool same = scr_str_eq(sa, sb);
      scr_str_release(sa);
      scr_str_release(sb);
      if (!same) return false;
      ScrStr *fa = scr_str_retain(ra->flags), *fb = scr_str_retain(rb->flags);
      same = scr_str_eq(fa, fb);
      scr_str_release(fa);
      scr_str_release(fb);
      return same && ra->last_index == rb->last_index;
    }
    case SCR_DYNH_MAP:
    case SCR_DYNH_SET:
      return util_deep_collections(a, b, skip, parent);
    case SCR_DYNH_WEAK_MAP:
    case SCR_DYNH_WEAK_SET:
      /* Node answers false for two distinct weak collections; the same
       * handle never reaches this arm (same-value returns first). */
      return false;
    case SCR_DYNH_URL: {
      if (!skip && !util_deep_same_constructor(a, b)) return false;
      ScrStr *ha = scr_url_href(a->v.handle.ptr), *hb = scr_url_href(b->v.handle.ptr);
      bool same = scr_str_eq(ha, hb);
      scr_str_release(ha);
      scr_str_release(hb);
      return same;
    }
    case SCR_DYNH_SEARCH_PARAMS:
      /* No own enumerable properties, so any two params compare equal. */
      return true;
    case SCR_DYNH_ARRAY_BUFFER:
    case SCR_DYNH_SHARED_ARRAY_BUFFER: {
      if (!skip && !util_deep_same_constructor(a, b)) return false;
      /* Node's areEqualArrayBuffers: the byte lengths agree and the bytes
       * do. The length gate runs first, so a detached buffer (which reports
       * 0) only reaches the byte comparison against another buffer that
       * also reports 0; there Node builds a Uint8Array over each buffer,
       * and V8 refuses that on a detached one, so the comparison throws.
       * The shared storage is copied before the comparison, so a worker
       * writing during it cannot tear the bytes. */
      const ScrBytes *x = a->v.handle.ptr, *y = b->v.handle.ptr;
      if (scr_bytes_byte_len(x) != scr_bytes_byte_len(y)) return false;
#ifdef SCR_JS_OBJECT_MODEL
      const ScrJsBufferOps *ops = scr_js_buffer_ops;
      if (ops && (ops->owner_detached(x) || ops->owner_detached(y))) {
        static const char message[] = "Cannot perform Construct on a detached ArrayBuffer";
        scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
        return false;
      }
#endif
      SCR_BYTES_SNAPSHOT(x);
      SCR_BYTES_SNAPSHOT(y);
      size_t length = (size_t)scr_bytes_byte_len(x);
      return length == 0 || !memcmp(x->data, y->data, length);
    }
    default:
      return util_deep_refused("native handles");
  }
}

/* Two capsules of the same checked type: the backend keeps one struct and
 * one key per class, so the key answers Node's constructor gate for class
 * instances whose checked view does not carry the class prototype. */
static bool util_deep_same_type_key(const ScrDyn *a, const ScrDyn *b) {
  return a->v.typed_ref.type_key_len == b->v.typed_ref.type_key_len &&
         !memcmp(a->v.typed_ref.type_key, b->v.typed_ref.type_key,
                 a->v.typed_ref.type_key_len);
}

/* Whether a capsule holds a class instance (its key is "object:<class>"). */
static bool util_deep_class_capsule(const ScrDyn *d) {
  return d->kind == SCR_DYN_TYPED_REF &&
         d->v.typed_ref.type_key_len >= 7 &&
         !strncmp(d->v.typed_ref.type_key, "object:", 7);
}

/* Node's Date arm covers instances of classes declared `extends Date`: the
 * constructor gate separates them from a plain Date, the internal time
 * values then compare (an invalid date equals another invalid one), and
 * the instances' own enumerable properties still take part in keyCheck. */
static bool util_deep_is_date(const ScrDyn *d, double *time) {
  if (d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_DATE) {
    *time = scr_dyn_native_date_value(d);
    return true;
  }
  return d->kind == SCR_DYN_TYPED_REF && scr_dyn_date_class_time(d, time);
}

static bool util_deep_date_arm(const ScrDyn *a, const ScrDyn *b, bool skip,
                               const ScrDeepFrame *parent) {
  double ta, tb;
  if (!util_deep_is_date(a, &ta) || !util_deep_is_date(b, &tb)) return false;
  /* A plain Date never matches a subclass instance: their constructors
   * differ, which the gate rejects before either time is read. */
  if ((a->kind == SCR_DYN_HANDLE) != (b->kind == SCR_DYN_HANDLE)) return false;
  ScrDyn *va = NULL, *vb = NULL;
  bool same;
  if (a->kind == SCR_DYN_HANDLE) {
    same = skip || util_deep_same_constructor(a, b);
  } else {
    /* Two subclass instances: their checked views carry the class's
     * prototype only when the class answers dynamic member reads, so the
     * capsule's type key answers the constructor gate when the views
     * cannot, and the views answer it exactly when they can. */
    bool keyed = skip || util_deep_same_type_key(a, b);
    va = keyed ? scr_dyn_typed_ref_materialize(a) : NULL;
    vb = keyed && !scr_exc_pending() ? scr_dyn_typed_ref_materialize(b) : NULL;
    same = keyed && va && vb && !scr_exc_pending();
    if (same && !skip && va->prototype && vb->prototype)
      same = util_deep_same_constructor(va, vb);
  }
  if (same && ta != tb && (ta == ta || tb == tb)) same = false;
  if (same && !scr_exc_pending() && parent && !parent->parent) {
    if (parent->a == a || parent->b == b) same = parent->a == a && parent->b == b;
  } else if (same && !scr_exc_pending() && parent) {
    bool seen_a = false, seen_b = false;
    for (const ScrDeepFrame *p = parent; p; p = p->parent) {
      seen_a |= a == p->a || a == p->b;
      seen_b |= b == p->a || b == p->b;
    }
    if (seen_a || seen_b) same = seen_a && seen_b;
  }
  if (same && !scr_exc_pending() && va) {
    ScrDeepFrame frame = { a, b, parent };
    same = util_deep_same_keys(va, vb) &&
           util_deep_same_keys(va->symbol_properties, vb->symbol_properties) &&
           util_deep_properties(va, vb, false, skip, &frame) &&
           util_deep_properties(va, vb, true, skip, &frame);
  }
  scr_dyn_release(va);
  scr_dyn_release(vb);
  return same && !scr_exc_pending();
}

/* Node's error arm: two errors match when their name and message match,
 * their `cause` presence and value match, and AggregateError's `errors` lists
 * match (the stack never takes part). `frame` carries the pair so a cause that
 * points back terminates. */
static bool util_deep_error_arm(const ScrDyn *a, const ScrDyn *b, bool skip,
                                const ScrDeepFrame *parent) {
  if (a->kind != SCR_DYN_OBJ || b->kind != SCR_DYN_OBJ) return false;
  ScrError *ea = scr_errdyn_err_of(a);
  ScrError *eb = scr_errdyn_err_of(b);
  if (!ea || !eb) {
    if (ea) scr_error_release(ea);
    if (eb) scr_error_release(eb);
    return false;
  }
  if (scr_exc_pending()) {
    scr_error_release(ea);
    scr_error_release(eb);
    return false;
  }
  if (parent && !parent->parent) {
    if (parent->a == a || parent->b == b) {
      scr_error_release(ea);
      scr_error_release(eb);
      return parent->a == a && parent->b == b;
    }
  } else if (parent) {
    bool seen_a = false, seen_b = false;
    for (const ScrDeepFrame *p = parent; p; p = p->parent) {
      seen_a |= a == p->a || a == p->b;
      seen_b |= b == p->a || b == p->b;
    }
    if (seen_a || seen_b) {
      scr_error_release(ea);
      scr_error_release(eb);
      return seen_a && seen_b;
    }
  }
  ScrDeepFrame frame = { a, b, parent };
  bool same = scr_str_eq(ea->name, eb->name) && scr_str_eq(ea->message, eb->message);
  /* A getter the cause comparison runs can delete the opposite error's
   * `cause`, which releases the object the walk is reading: retain both
   * causes for as long as the recursive comparison holds them. */
  ScrDyn *ca = NULL, *cb = NULL;
  if (same && ea->error_cause && eb->error_cause) {
    ca = scr_dyn_retain(ea->error_cause);
    cb = scr_dyn_retain(eb->error_cause);
    same = util_deep_equal(ca, cb, skip, &frame);
  }
  if (same && !scr_exc_pending()) {
    bool ga = ea->vt == &scr_error_vts[SCR_ERR_AGGREGATE];
    bool gb = eb->vt == &scr_error_vts[SCR_ERR_AGGREGATE];
    if (ga != gb) same = false;
    else if (ga) {
      ScrDyn *xa = scr_aggregate_errors(ea);
      ScrDyn *xb = scr_aggregate_errors(eb);
      same = xa && xb && util_deep_equal(xa, xb, skip, &frame);
      if (xa) scr_dyn_release(xa);
      if (xb) scr_dyn_release(xb);
    }
  }
  /* Node compares the two `cause` values first and only then checks that
   * both errors still own the property: a getter the comparison called can
   * delete one side's `cause`, and the errors differ then even though the
   * values read matched. */
  if (same && ((ea->error_cause != NULL) != (eb->error_cause != NULL))) same = false;
  if (same && !scr_exc_pending())
    same = util_deep_same_keys(a, b) && util_deep_same_keys(a->symbol_properties, b->symbol_properties) &&
           util_deep_properties(a, b, false, skip, &frame) &&
           util_deep_properties(a, b, true, skip, &frame);
  if (ca) scr_dyn_release(ca);
  if (cb) scr_dyn_release(cb);
  scr_error_release(ea);
  scr_error_release(eb);
  return same && !scr_exc_pending();
}

static bool util_deep_value_equal(ScrDyn *x, ScrDyn *y, bool skip, const ScrDeepFrame *frame) {
  bool same = x && y && !scr_exc_pending() && util_deep_equal(x, y, skip, frame);
  scr_dyn_release(x); scr_dyn_release(y);
  return same;
}
static bool util_deep_key_equal(const ScrDyn *a, const ScrDyn *b, const ScrDyn *key, bool skip,
                                const ScrDeepFrame *frame) {
  ScrDyn *x = util_deep_key_get(a, key), *y = !scr_exc_pending() ? util_deep_key_get(b, key) : NULL;
  return util_deep_value_equal(x, y, skip, frame);
}
static bool util_deep_proxy_keys(const ScrDyn *a, const ScrDyn *b, const ScrDyn *keys1,
                                 const ScrDyn *keys2, bool skip, const ScrDeepFrame *frame) {
  size_t n = keys2->v.arr.len, i = 0;
  if (keys1) for (; i < n; i++) {
    if (!scr_dyn_strict_eq(keys1->v.arr.items[i], keys2->v.arr.items[i])) break;
    if (!util_deep_key_equal(a, b, keys2->v.arr.items[i], skip, frame)) return false;
  }
  for (; i < n; i++) {
    ScrDyn *key = keys2->v.arr.items[i], *desc = util_deep_own_desc(a, key);
    bool ok = desc && desc->kind != SCR_DYN_UNDEF && util_deep_desc_true(desc, "enumerable", 10);
    if (!ok) { scr_dyn_release(desc); return false; }
    ScrDyn *writable = scr_dyn_obj_get(desc, "writable", 8), *value = scr_dyn_obj_get(desc, "value", 5);
    ScrDyn *x = writable && writable->kind != SCR_DYN_UNDEF
      ? (value ? scr_dyn_retain(value) : scr_dyn_retain(scr_dyn_undefined())) : util_deep_key_get(a, key);
    scr_dyn_release(desc);
    if (!x || scr_exc_pending()) { scr_dyn_release(x); return false; }
    ScrDyn *y = util_deep_key_get(b, key);
    if (!util_deep_value_equal(x, y, skip, frame)) return false;
  }
  return true;
}
static bool util_deep_sparse_array(const ScrDyn *a, const ScrDyn *b, bool skip,
                                   const ScrDeepFrame *frame, size_t i) {
  ScrDyn *keys_a = scr_dyn_obj_keys(a);
  ScrDyn *keys_b = keys_a ? scr_dyn_obj_keys(b) : NULL;
  if (!keys_a || !keys_b) { scr_dyn_release(keys_a); scr_dyn_release(keys_b); return false; }
  bool same = keys_a->v.arr.len == keys_b->v.arr.len; scr_dyn_release(keys_a);
  for (; same && i < keys_b->v.arr.len; i++) {
    ScrDyn *key = keys_b->v.arr.items[i], *x = util_deep_key_get(a, key);
    if (!x) { same = false; break; }
    bool missing = x->kind == SCR_DYN_UNDEF; scr_dyn_release(x);
    if (missing && !util_deep_has_own(a, key)) { same = false; break; }
    if (!util_deep_key_equal(a, b, key, skip, frame)) { same = false; break; }
  }
  scr_dyn_release(keys_b);
  return same && !scr_exc_pending();
}
static bool util_deep_proxy_elements(const ScrDyn *a, const ScrDyn *b, bool skip,
                                     const ScrDeepFrame *frame) {
  for (size_t i = 0;; i++) {
    ScrDyn *length = util_deep_get_str(a, "length", 6);
    double n = 0;
    bool more = length && !scr_exc_pending() && scr_dyn_number_coerce_js(length, &n) && (double)i < n;
    scr_dyn_release(length);
    if (!more) return !scr_exc_pending();
    ScrDyn *yb = util_deep_get_index(b, i);
    if (!yb) return false;
    if (yb->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(yb);
      bool has = util_deep_has_own_index(b, i);
      if (scr_exc_pending()) return false;
      if (!has) return util_deep_sparse_array(a, b, skip, frame, i);
      ScrDyn *xa = util_deep_get_index(a, i);
      if (!xa) return false;
      bool a_undef = xa->kind == SCR_DYN_UNDEF; scr_dyn_release(xa);
      if (!a_undef) return false;
      has = util_deep_has_own_index(a, i);
      if (scr_exc_pending() || !has) return false;
      continue;
    }
    ScrDyn *xa = util_deep_get_index(a, i);
    bool a_undef = !xa || xa->kind == SCR_DYN_UNDEF;
    scr_dyn_release(xa); scr_dyn_release(yb);
    if (a_undef || scr_exc_pending()) return false;
    ScrDyn *xa2 = util_deep_get_index(a, i), *yb2 = !scr_exc_pending() ? util_deep_get_index(b, i) : NULL;
    if (!util_deep_value_equal(xa2, yb2, skip, frame)) return false;
  }
}
static bool util_deep_append_enumerable_symbols(ScrDyn *keys, const ScrDyn *v) {
  ScrDyn *symbols = scr_dyn_get_own_property_symbols(v);
  if (!symbols) return false;
  for (size_t i = 0; i < symbols->v.arr.len; i++) {
    ScrDyn *key = symbols->v.arr.items[i];
    ScrDyn *desc = util_deep_own_desc(v, key);
    if (!desc) { scr_dyn_release(symbols); return false; }
    if (desc->kind != SCR_DYN_UNDEF && util_deep_desc_true(desc, "enumerable", 10))
      scr_dyn_arr_push(keys, scr_dyn_retain(key));
    scr_dyn_release(desc);
  }
  scr_dyn_release(symbols);
  return true;
}

static ScrStr *util_deep_object_tag(const ScrDyn *value) {
  const ScrDyn *target = value;
  while (target->kind == SCR_DYN_PROXY) {
    if (target->v.proxy.handler == NULL || target->v.proxy.target == NULL) {
      static const char message[] = "Cannot perform 'Object.prototype.toString' on a proxy that has been revoked";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    target = target->v.proxy.target;
  }
  return scr_dyn_object_tag(value);
}

static bool util_deep_tag_text_differs(const ScrStr *text, const ScrDyn *value) {
  ScrStr *other = util_deep_object_tag(value);
  bool differs = !other || !scr_str_eq((ScrStr *)text, other);
  scr_str_release(other);
  return differs;
}

static bool util_deep_tag_differs(const ScrDyn *a, const ScrDyn *b, const ScrStr *text) {
  ScrDyn *first = util_deep_tag_get(a);
  if (!first) return true;
  bool differs;
  if (first->kind == SCR_DYN_UNDEF) {
    differs = util_deep_tag_text_differs(text, b);
  } else {
    ScrDyn *second = util_deep_tag_get(b);
    if (!second || scr_exc_pending()) differs = true;
    else if (second->kind != SCR_DYN_UNDEF) differs = !scr_dyn_strict_eq(first, second);
    else differs = util_deep_tag_text_differs(text, b);
    scr_dyn_release(second);
  }
  scr_dyn_release(first);
  return differs;
}

static bool util_deep_cycle_met(const ScrDeepFrame *parent, const ScrDyn *a, const ScrDyn *b, bool *met) {
  *met = true;
  if (parent && !parent->parent) {
    if (parent->a == a) return parent->b == b;
    if (parent->b == b) return false;
    *met = false;
    return false;
  }
  if (parent == NULL) { *met = false; return false; }
  bool seen_a = false, seen_b = false;
  for (const ScrDeepFrame *p = parent; p; p = p->parent) {
    seen_a |= a == p->a || a == p->b;
    seen_b |= b == p->a || b == p->b;
  }
  if (!seen_a && !seen_b) { *met = false; return false; }
  return seen_a && seen_b;
}

static bool util_deep_object_keys_check(const ScrDyn *a, const ScrDyn *b, bool skip,
                                        const ScrDeepFrame *parent) {
  ScrDyn *keys2 = scr_dyn_obj_keys(b);
  if (!keys2) return false;
  ScrDyn *keys1 = scr_dyn_obj_keys(a);
  if (!keys1 || keys1->v.arr.len != keys2->v.arr.len) { scr_dyn_release(keys1); scr_dyn_release(keys2); return false; }
  if (!util_deep_append_enumerable_symbols(keys1, a) || !util_deep_append_enumerable_symbols(keys2, b) ||
      keys1->v.arr.len != keys2->v.arr.len) {
    scr_dyn_release(keys1); scr_dyn_release(keys2);
    return false;
  }
  bool same = true;
  if (keys2->v.arr.len != 0) {
    bool met = false;
    bool cycle = util_deep_cycle_met(parent, a, b, &met);
    if (met) {
      same = cycle;
    } else {
      ScrDeepFrame frame = { a, b, parent };
      same = util_deep_proxy_keys(a, b, keys1, keys2, skip, &frame) && !scr_exc_pending();
    }
  }
  scr_dyn_release(keys1); scr_dyn_release(keys2);
  return same;
}

static bool util_deep_proxy_compare(const ScrDyn *a, const ScrDyn *b, bool skip,
                                    const ScrDeepFrame *parent) {
  if (!skip && !util_deep_strict_gate(a, b)) return false;
  if (scr_exc_pending()) return false;
  bool a_array = util_deep_is_array(a);
  if (scr_exc_pending()) return false;
  if (a_array) {
    bool b_array = util_deep_is_array(b);
    if (scr_exc_pending() || !b_array) return false;
    ScrDyn *la = util_deep_get_str(a, "length", 6), *lb = !scr_exc_pending() ? util_deep_get_str(b, "length", 6) : NULL;
    bool same = la && lb && !scr_exc_pending() && scr_dyn_strict_eq(la, lb);
    scr_dyn_release(la); scr_dyn_release(lb);
    if (!same) return false;
    ScrDyn *ta = util_deep_tag_get(a), *tb = !scr_exc_pending() ? util_deep_tag_get(b) : NULL;
    same = ta && tb && !scr_exc_pending() && scr_dyn_strict_eq(ta, tb);
    scr_dyn_release(ta); scr_dyn_release(tb);
    if (!same) return false;
    ScrDyn *keys2 = util_deep_own_non_index_keys(b);
    if (!keys2) return false;
    ScrDyn *keys1 = util_deep_own_non_index_keys(a);
    same = keys1 && keys2->v.arr.len == keys1->v.arr.len; scr_dyn_release(keys1);
    if (!same) { scr_dyn_release(keys2); return false; }
    if (keys2->v.arr.len == 0) {
      ScrDyn *len2 = util_deep_get_str(b, "length", 6);
      if (!len2) { scr_dyn_release(keys2); return false; }
      bool empty = !scr_exc_pending() && len2->kind == SCR_DYN_NUM && len2->v.num == 0; scr_dyn_release(len2);
      if (!empty && !scr_exc_pending()) {
        ScrDyn *size = util_deep_get_str(b, "size", 4);
        if (!size) { scr_dyn_release(keys2); return false; }
        empty = !scr_exc_pending() && size->kind == SCR_DYN_NUM && size->v.num == 0; scr_dyn_release(size);
      }
      if (scr_exc_pending()) { scr_dyn_release(keys2); return false; }
      if (empty) { scr_dyn_release(keys2); return true; }
    }
    ScrDeepFrame frame = { a, b, parent };
    same = util_deep_proxy_keys(a, b, NULL, keys2, skip, &frame); scr_dyn_release(keys2);
    return same && !scr_exc_pending() && util_deep_proxy_elements(a, b, skip, &frame);
  }
  ScrDyn *tag = util_deep_tag_get(a);
  if (!tag) return false;
  bool tagged = tag->kind != SCR_DYN_UNDEF;
  scr_dyn_release(tag);
  ScrStr *text = util_deep_object_tag(a);
  if (!text) return false;
  if (!tagged && text->len == 15 && !memcmp(text->data, "[object Object]", 15)) {
    bool ordinary_differs = util_deep_tag_differs(a, b, text);
    scr_str_release(text);
    if (ordinary_differs) return false;
    return util_deep_object_keys_check(a, b, skip, parent);
  }
  bool differs = util_deep_tag_differs(a, b, text);
  scr_str_release(text);
  if (differs) return false;
  bool b_array = util_deep_is_array(b);
  if (scr_exc_pending() || b_array) return false;
  if (a->kind == SCR_DYN_PROMISE) return false;
  return util_deep_object_keys_check(a, b, skip, parent);
}

static bool util_deep_object_type(const ScrDyn *v) {
  if (v->kind == SCR_DYN_PROXY) return !v->v.proxy.callable;
  return v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_ARR || v->kind == SCR_DYN_HANDLE ||
         v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_TYPED_REF || v->kind == SCR_DYN_PROMISE;
}

static bool util_deep_equal(const ScrDyn *a, const ScrDyn *b, bool skip,
                             const ScrDeepFrame *parent) {
  if (scr_dyn_same_value(a, b)) return true;
  if (a->kind == SCR_DYN_PROXY || b->kind == SCR_DYN_PROXY) {
    if (!util_deep_object_type(a) || !util_deep_object_type(b)) return false;
    if ((a->kind == SCR_DYN_PROXY && b->kind != SCR_DYN_OBJ && b->kind != SCR_DYN_ARR &&
         b->kind != SCR_DYN_PROXY && b->kind != SCR_DYN_PROMISE) ||
        (b->kind == SCR_DYN_PROXY && a->kind != SCR_DYN_OBJ && a->kind != SCR_DYN_ARR &&
         a->kind != SCR_DYN_PROXY && a->kind != SCR_DYN_PROMISE))
      return util_deep_refused("native Proxy values");
    return util_deep_proxy_compare(a, b, skip, parent);
  }

  bool both_objects = (a->kind == SCR_DYN_OBJ || a->kind == SCR_DYN_ARR) &&
    (b->kind == SCR_DYN_OBJ || b->kind == SCR_DYN_ARR);
  if (both_objects) {
    if (!skip && !util_deep_strict_gate(a, b)) return false;
    bool same;
    if (a->kind == SCR_DYN_ARR) {
      if (b->kind != SCR_DYN_ARR || a->v.arr.len != b->v.arr.len) return false;
      ScrDyn *x = util_deep_tag_get(a);
      ScrDyn *y = x && !scr_exc_pending() ? util_deep_tag_get(b) : NULL;
      same = x && y && !scr_exc_pending() && scr_dyn_strict_eq(x, y);
      scr_dyn_release(x); scr_dyn_release(y);
    } else if (!util_deep_tag_gate(a, b, &same)) {
      return false;
    }
    if (!same) return false;
  }

  if (a->kind == SCR_DYN_TYPED_REF || b->kind == SCR_DYN_TYPED_REF) {
    const ScrDyn *inputs[] = { a, b };
    for (size_t i = 0; i < 2; i++) {
      const ScrDyn *v = inputs[i];
      if (v->kind == SCR_DYN_TYPED_REF) {
        double time;
        /* A class entered before the field snapshot can be a Date
         * subclass; its time value lives outside the fields. */
        if (scr_dyn_date_class_time(v, &time))
          return util_deep_date_arm(a, b, skip, parent);
      }
      if (v->kind == SCR_DYN_TYPED_REF &&
          strncmp(v->v.typed_ref.type_key, "record:", 7) &&
          strncmp(v->v.typed_ref.type_key, "array<", 6) &&
          strncmp(v->v.typed_ref.type_key, "object:", 7))
        return util_deep_refused("opaque native references");
    }
    bool class_a = util_deep_class_capsule(a), class_b = util_deep_class_capsule(b);
    /* A class instance never matches a built-in handle or a capsule of
     * another shape (a record, an array): the constructor gate separates
     * the classes, and no check of their contents could reunite them. */
    if (!skip && (class_a || class_b)) {
      /* Node compares the constructors (or, for a class that defines its
       * own constructor property, the prototypes), and the fields cannot
       * reunite two different ones. With the gate off, only the fields
       * and tags take part, so the comparison continues below. */
      const ScrDyn *other = class_a ? b : a;
      if (other->kind == SCR_DYN_HANDLE ||
          (other->kind == SCR_DYN_TYPED_REF && !util_deep_class_capsule(other)))
        return false;
      if (class_a && class_b && !skip && !util_deep_same_type_key(a, b)) return false;
    }
    ScrDyn *x = a->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(a) : scr_dyn_retain((ScrDyn *)a);
    ScrDyn *y = !scr_exc_pending() ? (b->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(b) : scr_dyn_retain((ScrDyn *)b)) : NULL;
    bool equal = !scr_exc_pending() && util_deep_equal(x, y, skip, parent);
    /* A class view carries the class's prototype only when the class
     * answers dynamic member reads. Without it the view is a plain object,
     * and no constructor is left to compare a class instance with a value
     * of another shape -- Node's gate would, so refuse instead of
     * answering from the fields alone. */
    if (equal && !skip && class_a != class_b) {
      const ScrDyn *view = class_a ? x : y;
      const ScrDyn *other = class_a ? y : x;
      if (view && !view->prototype) {
        /* The value's constructor decides Node's gate, and the capsule
         * cannot name the class it holds. Only a class value on the other
         * side could be that same class (reached through a dynamic class
         * value); every other constructor -- Object.prototype's, Array's,
         * an ordinary function's, none -- is a different one, so the gate
         * answers false. */
        ScrDyn *ctor = util_deep_constructor(other);
        bool class_value = ctor && ctor->kind == SCR_DYN_FUNC && ctor->v.fn.class_obj;
        scr_dyn_release(ctor);
        if (class_value) equal = util_deep_refused("class instances without a prototype");
        else equal = false;
      }
    }
    scr_dyn_release(x); scr_dyn_release(y);
    return equal;
  }
  if (a->kind == SCR_DYN_HANDLE || b->kind == SCR_DYN_HANDLE) {
    if (!util_deep_handle_known(a) && !util_deep_handle_known(b))
      return util_deep_refused("native handles");
    return util_deep_handles(a, b, skip, parent);
  }
  ScrError *ea = scr_errdyn_err_of(a);
  ScrError *eb = scr_errdyn_err_of(b);
  if (ea || eb) {
    bool both = ea && eb && a->kind == SCR_DYN_OBJ && b->kind == SCR_DYN_OBJ;
    if (ea) scr_error_release(ea);
    if (eb) scr_error_release(eb);
    if (!both) return false; /* Node's error arm requires an error on both sides */
    return util_deep_error_arm(a, b, skip, parent);
  }
  if (a->kind != b->kind) return false;
  if (a->kind != SCR_DYN_OBJ && a->kind != SCR_DYN_ARR && a->kind != SCR_DYN_BYTES) return false;
  if (!skip && a->kind == SCR_DYN_BYTES) {
    if (a->buffer != b->buffer || a->prototype != b->prototype) return false;
    /* Node's tag gate reads a typed array's Symbol.toStringTag, which a
     * DataView does not have, so a DataView never matches a numeric typed
     * array of the same width even when their bytes agree. */
    if (a->v.bytes->is_data_view != b->v.bytes->is_data_view) return false;
  }
  if (a->kind == SCR_DYN_BYTES) {
    const ScrBytes *x = a->v.bytes, *y = b->v.bytes;
    if (x->elem != y->elem || x->len != y->len) return false;
    SCR_BYTES_SNAPSHOT(x);
    SCR_BYTES_SNAPSHOT(y);
    size_t length = x->len * scr_bytes_elem_size(x->elem);
    if (length && memcmp(x->data, y->data, length)) return false;
  }
  const ScrDyn *props_a = a->kind == SCR_DYN_OBJ ? a : a->kind == SCR_DYN_ARR ? a->v.arr.properties : NULL;
  const ScrDyn *props_b = b->kind == SCR_DYN_OBJ ? b : b->kind == SCR_DYN_ARR ? b->v.arr.properties : NULL;
  if (!util_deep_same_keys(props_a, props_b) || !util_deep_same_keys(a->symbol_properties, b->symbol_properties)) return false;
  /* Match Node 24's shallow pair fast path, then its ancestor-set cycle
   * rule. These are path-local: repeated acyclic children remain structural. */
  if (parent && !parent->parent) {
    if (parent->a == a) return parent->b == b;
    if (parent->b == b) return false;
  } else if (parent) {
    bool seen_a = false, seen_b = false;
    for (const ScrDeepFrame *p = parent; p; p = p->parent) {
      seen_a |= a == p->a || a == p->b;
      seen_b |= b == p->a || b == p->b;
    }
    if (seen_a || seen_b) return seen_a && seen_b;
  }
  ScrDeepFrame frame = { a, b, parent };
  if (a->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < a->v.arr.len; i++) {
      bool present = scr_dyn_arr_has_index(a, i);
      if (present != scr_dyn_arr_has_index(b, i)) return false;
      if (!present) continue;
      /* The comparison of an earlier element runs program code, which can
       * delete this one from either side: hold both elements across it. */
      ScrDyn *xa = scr_dyn_retain(a->v.arr.items[i]);
      ScrDyn *xb = scr_dyn_retain(b->v.arr.items[i]);
      bool same_element = util_deep_equal(xa, xb, skip, &frame);
      scr_dyn_release(xa);
      scr_dyn_release(xb);
      if (!same_element) return false;
    }
    if (!util_deep_properties(a, b, false, skip, &frame)) return false;
  } else if (a->kind == SCR_DYN_OBJ) {
    if (!util_deep_properties(a, b, false, skip, &frame)) return false;
  }
  return util_deep_properties(a, b, true, skip, &frame);
}

bool scr_util_is_deep_strict_equal(const ScrDyn *a, const ScrDyn *b, const ScrDyn *skip) {
  return util_deep_equal(a, b, scr_dyn_truthy(skip), NULL);
}
