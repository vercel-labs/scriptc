/* Prototype-method dispatch on checked-dynamic receivers (scr_dyn_invoke)
 * and its companions: JS String() over the checked-dynamic tree (scr_dyn_display — join
 * and the error texts need it standalone) and Object.defineProperties
 * over dyn values (scr_dyn_define_props). Linked only when the IR
 * carries dynInvoke nodes or dyn.defineProps calls (native-toolchain.ts gates on
 * moduleUsesDynInvoke — the scr_assert.c precedent), so dispatch-free
 * binaries keep their exact size class. The checked-dynamic tree itself lives in
 * scr_json.c; this unit uses only its public surface plus ScrJsonBuf.
 */
#include "scr_runtime.h"
#include "scr_dyn_methods.h"
#ifdef SCR_NODE_ISLANDS
#include "scr_node_island.h"
#endif

#include <math.h>
#include <stdio.h>
#include <stdlib.h> /* malloc/free in the sort snapshot */
#include <string.h>

/* ── checked-dynamic METHOD DISPATCH (scr_dyn_invoke) ──────────────────
 *
 * `recv.m(args)` where recv is a dyn value and `m` is a name a
 * dyn-representable prototype declares (Array/String/Function shared
 * names — push, slice, forEach, apply, ...): a stored-member read would
 * return wrong results for real methods, so the dispatch runs HERE, over the
 * receiver's runtime kind. test/common's mustCall internals are the
 * canonical caller (mustCallChecks.push/filter/forEach, fn.apply).
 *
 * Honesty ladder, per (kind, name):
 *   - implemented: JS-exact semantics below;
 *   - the name exists on that kind's JS prototype but has no
 *     implementation here: a "not supported yet" Error instead of a
 *     wrong result;
 *   - the name does not exist on that kind's prototype: Node's own
 *     TypeError ("<spelling> is not a function"), because that IS the
 *     JS answer;
 *   - OBJ receivers: the own member calls (own properties shadow the
 *     prototype in JS too), otherwise "<spelling> is not a function";
 *   - FUNC receivers: an OWN call/apply/bind (a program may shadow the
 *     inherited member, as JS allows) calls first, then the native
 *     call/apply/bind lowering;
 *   - undefined/null receivers: Node's "Cannot read properties of ...".
 *
 * recv/args are BORROWED; the result is owned (+1). MAY THROW (returns
 * NULL with the exception pending). */

/* JS String() over a dyn value, runtime-side (join needs it standalone —
 * the emitted sc_ds walker exists only in programs that spell
 * String(unknown) themselves). Same rules: arrays join with "," and
 * null/undefined elements print empty, the checked-dynamic tree's error encoding renders
 * "name: message", functions render the native-code form. With
 * `to_string` (join and the default sort order, which run ToString), other
 * objects convert with ToPrimitive's string hint, calling a toString or
 * valueOf of their own or of their prototypes, and an exception it throws
 * stays pending; without it (error messages), they are [object Object]. */
static void scr_dyn_display_buf(ScrJsonBuf *b, const ScrDyn *d, bool to_string) {
  switch (d->kind) {
  case SCR_DYN_SYMBOL: {
    ScrStr *s = scr_dyn_string_coerce(d);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); return;
  case SCR_DYN_NULL: scr_jb_puts(b, "null"); return;
  case SCR_DYN_BOOL: scr_jb_puts(b, d->v.b ? "true" : "false"); return;
  case SCR_DYN_BIGINT: {
    ScrStr *s = scr_bigint_to_string(d->v.bigint, 10);
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_NUM: {
    ScrStr *s = scr_f64_to_scrstr(d->v.num);
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_STR:
    scr_jb_write(b, d->v.str->data, d->v.str->len);
    return;
  case SCR_DYN_ARR: {
    if (to_string) {
      /* ToString of an array can run a Symbol.toPrimitive member before the
       * join; the shared protocol applies it once and renders the answer. */
      ScrStr *text = scr_dyn_string_coerce_js(d);
      if (!text) return;
      scr_jb_write(b, text->data, text->len);
      scr_str_release(text);
      return;
    }
    /* The length is read once, as join reads it; an element's toString can
     * append to or shrink the array (scr_dyn_arr_at answers undefined past
     * its current end). */
    size_t len = d->v.arr.len;
    for (size_t i = 0; i < len; i++) {
      if (i > 0) scr_jb_putc(b, ',');
      ScrDyn *e = scr_dyn_arr_at(d, (double)i);
      if (!e) return;
      if (e->kind != SCR_DYN_UNDEF && e->kind != SCR_DYN_NULL) scr_dyn_display_buf(b, e, to_string);
      scr_dyn_release(e);
      if (scr_exc_pending()) return;
    }
    return;
  }
  case SCR_DYN_OBJ: {
    const ScrDyn *marker = scr_dyn_obj_get(d, "%error", 6);
    if (marker) {
      ScrStr *text = scr_dyn_error_string(d);
      if (!text) return;
      scr_jb_write(b, text->data, text->len);
      scr_str_release(text);
      return;
    }
    if (to_string) {
      ScrStr *text = scr_dyn_string_coerce_js(d);
      if (!text) return;
      scr_jb_write(b, text->data, text->len);
      scr_str_release(text);
      return;
    }
    scr_jb_puts(b, "[object Object]");
    return;
  }
  case SCR_DYN_BYTES:
    if (to_string) {
      /* A byte view's Symbol.toPrimitive member answers before its decode or
       * join, as it does for every object-like kind. */
      ScrStr *text = scr_dyn_string_coerce_js(d);
      if (!text) return;
      scr_jb_write(b, text->data, text->len);
      scr_str_release(text);
      return;
    }
    if (d->buffer) {
      /* Buffer-flavored values (stream chunks) coerce utf8 (Node's
       * Buffer.toString); plain Uint8Array joins its elements. */
      ScrStr *enc = scr_str_new("utf8", 4);
      ScrStr *txt = scr_bytes_to_str(d->v.bytes, enc);
      scr_str_release(enc);
      scr_jb_write(b, txt->data, txt->len);
      scr_str_release(txt);
      return;
    }
    for (size_t i = 0; i < d->v.bytes->len; i++) {
      if (i > 0) scr_jb_putc(b, ',');
#ifdef SCR_JS_OBJECT_MODEL
      if (scr_bytes_elem_is_bigint(d->v.bytes->elem)) {
        ScrDyn *element = scr_bytes_get_bigint(d->v.bytes, (double)i);
        ScrStr *n = scr_bigint_to_string(element->v.bigint, 10);
        scr_dyn_release(element);
        scr_jb_write(b, n->data, n->len);
        scr_str_release(n);
        continue;
      }
#endif
      ScrStr *n = scr_f64_to_scrstr(scr_bytes_get(d->v.bytes, (double)i));
      scr_jb_write(b, n->data, n->len);
      scr_str_release(n);
    }
    return;
  case SCR_DYN_FUNC: {
    if (to_string) {
      /* A function's Symbol.toPrimitive member answers before its source
       * text, as it does for every object-like kind. */
      ScrStr *text = scr_dyn_string_coerce_js(d);
      if (!text) return;
      scr_jb_write(b, text->data, text->len);
      scr_str_release(text);
      return;
    }
    /* A program function's printed text where the module keeps it, else the
     * native-code form (scr_json.c's scr_dyn_fn_source_text). */
    const char *source = scr_dyn_fn_source_text(d);
    if (source != NULL) {
      scr_jb_puts(b, source);
      return;
    }
    scr_jb_puts(b, "function ");
    if (d->v.fn.name) scr_jb_puts(b, d->v.fn.name);
    scr_jb_puts(b, "() { [native code] }");
    return;
  }
  case SCR_DYN_HANDLE: {
    /* ToString runs the handle's Symbol.toPrimitive member; a message form
     * answers the class's own text without reading it. */
    ScrStr *s = to_string ? scr_dyn_string_coerce_js(d) : scr_dyn_to_string(d, NULL);
    if (!s) return;
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_PROMISE:
    /* Object.prototype.toString — promises carry no own toString, and
     * their @@toStringTag is not modeled here; Node's String() answer
     * for a bare promise is "[object Promise]". */
    scr_jb_puts(b, "[object Promise]");
    return;

  case SCR_DYN_TYPED_REF: {
    /* ToString of a class instance that converts through
     * Object.prototype.toString shows its Symbol.toStringTag getter's
     * string. */
    if (to_string && scr_dyn_typed_ref_put_tag(b, d)) return;
    /* ToString walks the view String() converts through (a Date
     * subclass's text, the refusal for a class whose compiled toString the
     * runtime cannot call: scr_dyn_typed_ref_string_view); a message shows
     * the plain view. */
    ScrDyn *materialized = to_string ? scr_dyn_typed_ref_string_view(d) : scr_dyn_typed_ref_materialize(d);
    if (!scr_exc_pending()) scr_dyn_display_buf(b, materialized, to_string);
    scr_dyn_release(materialized);
    return;
  }
  case SCR_DYN_PROXY: {
    /* String concatenation and template spans convert through ToString
     * (to_string); the message form has no Proxy rendering yet. */
    if (!to_string) {
      scr_dyn_proxy_unsupported("string conversion");
      return;
    }
    ScrStr *text = scr_dyn_proxy_to_string(d);
    if (!text) return;
    scr_jb_write(b, text->data, text->len);
    scr_str_release(text);
    return;
  }
  }
}

void scr_jb_join_dyn(ScrJsonBuf *b, const ScrDyn *d) {
  if (d->kind != SCR_DYN_UNDEF && d->kind != SCR_DYN_NULL) scr_dyn_display_buf(b, d, true);
}

ScrStr *scr_dyn_display(const ScrDyn *d) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_display_buf(&b, d, false);
  return scr_jb_finish(&b);
}

/* Whether `fn` is one of the Function.prototype call/apply values this
 * runtime interns (their signature tag is "native:Function.prototype" and
 * their name is the member). Invoking one of them with a non-callable
 * `this` is V8's "<callee> is not a function" TypeError, whose text is the
 * call site's callee spelling the compiler passes as `what`; bind and
 * toString keep their own exact messages. */
static bool dyn_function_proto_call_apply(const ScrDyn *fn) {
  return fn->kind == SCR_DYN_FUNC && fn->v.fn.sig != NULL &&
         strcmp(fn->v.fn.sig, "native:Function.prototype") == 0 && fn->v.fn.name != NULL &&
         (strcmp(fn->v.fn.name, "call") == 0 || strcmp(fn->v.fn.name, "apply") == 0);
}

static void dyn_throw_not_fn(const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

static void dyn_throw_unsupported(const char *proto, const char *method) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_putc(&b, '\'');
  scr_jb_puts(&b, proto);
  scr_jb_puts(&b, ".prototype.");
  scr_jb_puts(&b, method);
  scr_jb_puts(&b, "' on a dynamic value is not supported yet");
  { ScrStr *refused = scr_jb_finish(&b); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
}

/* ToIntegerOrInfinity over an optional index argument. Missing and
 * undefined use the operation's default; present values run ToNumber once. */
static double dyn_index_arg(ScrDyn *const *args, size_t argc, size_t i, double dflt, const char *what) {
  (void)what;
  if (i >= argc || args[i]->kind == SCR_DYN_UNDEF) return dflt;
  double number;
  if (!scr_dyn_number_coerce_js(args[i], &number)) return 0;
  return isnan(number) ? 0 : trunc(number);
}

/* JS relative-index normalization (slice's rule). */
static size_t dyn_rel_index(double rel, size_t len) {
  if (rel < 0) {
    double r = (double)len + rel;
    return r < 0 ? 0 : (size_t)r;
  }
  return rel > (double)len ? len : (size_t)rel;
}

static bool dyn_arr_length_unchanged(const ScrDyn *recv, size_t length) {
  if (recv->v.arr.len == length) return true;
  static const char message[] = "Array method after an argument changes the receiver length is not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
  return false;
}

/* The array callback runner (forEach/map/filter/some/every/find/
 * findIndex): calls cb(item, i, recv) per element through the boxed
 * thunk. Returns the owned result or NULL with the exception pending. */
static ScrDyn *dyn_call_cb(ScrDyn *cb, ScrDyn *item, size_t i, ScrDyn *recv) {
  ScrDyn *idx = scr_dyn_new_num((double)i);
  ScrDyn *cbargs[3] = { item, idx, recv };
  ScrDyn *r = scr_dyn_call(cb, cbargs, 3, "callback");
  scr_dyn_release(idx);
  return r;
}

/* The callable-callback gate: JS's "<String(cb)> is not a function". */
static bool dyn_cb_check(ScrDyn *const *args, size_t argc) {
  ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
  if (scr_dyn_is_callable(cb)) return true;


  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_display_buf(&b, cb, false);
  scr_jb_puts(&b, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return false;
}

static bool dyn_borrow_is(const ScrStr *method, const char *name) {
  size_t len = strlen(name);
  return method->len == len && memcmp(method->data, name, len) == 0;
}

static bool dyn_borrow_index(const ScrStr *key, size_t *out) {
  if (!key->len || (key->len > 1 && key->data[0] == '0')) return false;
  size_t n = 0;
  for (size_t i = 0; i < key->len; i++) {
    unsigned digit = (unsigned)(key->data[i] - '0');
    if (digit > 9 || n > (SIZE_MAX - digit) / 10) return false;
    n = n * 10 + digit;
  }
  *out = n;
  return true;
}

static ScrDyn *dyn_borrow_get(ScrDyn *recv, const ScrStr *key) {
  if (recv->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *snapshot = scr_dyn_typed_ref_materialize(recv);
    if (!snapshot) return NULL;
    ScrDyn *result = dyn_borrow_get(snapshot, key);
    scr_dyn_release(snapshot);
    return result;
  }
  if (recv->kind == SCR_DYN_OBJ) return scr_dyn_obj_read(recv, key->data, key->len);
  if (recv->kind == SCR_DYN_PROXY) return scr_dyn_proxy_get(recv, key);

  if (recv->kind == SCR_DYN_FUNC) {
    ScrDyn *value = scr_dyn_fn_get(recv, key->data, key->len);
    return value ? value : scr_dyn_retain(scr_dyn_undefined());
  }
  if (recv->kind == SCR_DYN_ARR || recv->kind == SCR_DYN_STR || recv->kind == SCR_DYN_BYTES) {
    if (key->len == 6 && memcmp(key->data, "length", 6) == 0) {
      double length = recv->kind == SCR_DYN_ARR ? (double)scr_dyn_arr_length(recv)
        : recv->kind == SCR_DYN_STR ? scr_str_utf16_len(recv->v.str)
        : (double)recv->v.bytes->len;
      return scr_dyn_new_num(length);
    }
    size_t index;
    if (!dyn_borrow_index(key, &index)) {
      if (recv->kind == SCR_DYN_ARR && recv->v.arr.properties)
        return scr_dyn_arr_named_get(recv, key);
      return scr_dyn_retain(scr_dyn_undefined());
    }
    if (recv->kind == SCR_DYN_ARR && index >= recv->v.arr.len && recv->v.arr.properties)
      return scr_dyn_arr_named_get(recv, key);
    if (recv->kind == SCR_DYN_ARR) return scr_dyn_arr_at(recv, (double)index);
    if (recv->kind == SCR_DYN_BYTES) {
#ifdef SCR_JS_OBJECT_MODEL
      if (index < recv->v.bytes->len && scr_bytes_elem_is_bigint(recv->v.bytes->elem))
        return scr_bytes_get_bigint(recv->v.bytes, (double)index);
#endif
      return index < recv->v.bytes->len
        ? scr_dyn_new_num(scr_bytes_get(recv->v.bytes, (double)index))
        : scr_dyn_retain(scr_dyn_undefined());
    }
    if ((double)index >= scr_str_utf16_len(recv->v.str)) return scr_dyn_retain(scr_dyn_undefined());
    ScrStr *unit = scr_str_slice(recv->v.str, (double)index, (double)index + 1);
    ScrDyn *value = scr_dyn_new_str(unit);
    scr_str_release(unit);
    return value;
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static bool dyn_borrow_has(ScrDyn *recv, const ScrStr *key) {
  if (recv->kind == SCR_DYN_STR || recv->kind == SCR_DYN_BYTES) {
    size_t index;
    return dyn_borrow_index(key, &index) &&
      (recv->kind == SCR_DYN_STR
        ? (double)index < scr_str_utf16_len(recv->v.str)
        : index < recv->v.bytes->len);
  }
  if (recv->kind == SCR_DYN_FUNC) {
    ScrDyn *value = scr_dyn_fn_get(recv, key->data, key->len);
    bool present = value != NULL;
    scr_dyn_release(value);
    return present;
  }

  return scr_dyn_has_key(recv, key);
}

static ScrStr *dyn_borrow_key(size_t index) {
  char text[32];
  int n = snprintf(text, sizeof text, "%zu", index);
  return scr_str_new(text, (size_t)n);
}

static bool dyn_borrow_length(ScrDyn *recv, size_t *out) {
  ScrStr *key = scr_str_new("length", 6);
  ScrDyn *value = dyn_borrow_get(recv, key);
  scr_str_release(key);
  if (!value) return false;
  double number;
  bool ok = scr_dyn_number_coerce_js(value, &number);
  scr_dyn_release(value);
  if (!ok) return false;
  if (isnan(number) || number <= 0) { *out = 0; return true; }
  number = fmin(trunc(number), 9007199254740991.0);
  if (number > (double)SIZE_MAX) {
    static const char msg[] = "array-like length exceeds the native index range";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    return false;
  }
  *out = (size_t)number;
  return true;
}

static bool dyn_borrow_iteration(size_t step) {
  if (step < 1000000) return true;
  static const char msg[] = "array-like iteration over one million entries is not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
  return false;
}

static bool dyn_borrow_number(const ScrDyn *value, double *out) {
  if (!scr_dyn_number_coerce_js(value, out)) return false;
  if (isnan(*out)) *out = 0;
  else if (isfinite(*out)) *out = trunc(*out);
  return true;
}

static bool dyn_borrow_present(ScrDyn *recv, size_t index) {
  ScrStr *key = dyn_borrow_key(index);
  bool found = dyn_borrow_has(recv, key);
  scr_str_release(key);
  return found;
}

static ScrDyn *dyn_borrow_item(ScrDyn *recv, size_t index) {
  ScrStr *key = dyn_borrow_key(index);
  ScrDyn *value = dyn_borrow_get(recv, key);
  scr_str_release(key);
  return value;
}

ScrDyn *scr_dyn_array_proto_call(ScrDyn *recv, ScrStr *method, ScrDyn *args) {
  if (recv->kind == SCR_DYN_NULL || recv->kind == SCR_DYN_UNDEF) {
    static const char msg[] = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  if (!args || args->kind != SCR_DYN_ARR) scr_trap("scriptc: invalid Array.prototype arguments\n");
  ScrDyn *const *argv = args->v.arr.items;
  size_t argc = args->v.arr.len;
  size_t len;
  if (!dyn_borrow_length(recv, &len)) return NULL;

  bool index_of = dyn_borrow_is(method, "indexOf");
  bool last_index_of = dyn_borrow_is(method, "lastIndexOf");
  bool includes = dyn_borrow_is(method, "includes");
  if (index_of || last_index_of || includes) {
    if (len == 0) return includes ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
    ScrDyn *needle = argc ? argv[0] : scr_dyn_undefined();
    double from = last_index_of ? (double)len - 1 : 0;
    if (argc > 1 && !dyn_borrow_number(argv[1], &from)) return NULL;
    if (isnan(from)) from = 0;
    else from = trunc(from);
    double first = from < 0 ? (double)len + from : from;
    if (last_index_of) {
      if (from >= 0) first = fmin(from, (double)len - 1);
      if (first >= (double)len) first = (double)len - 1;
      for (size_t step = 0; first >= 0 && step <= (size_t)first; step++) {
        if (len > 1000000 && !dyn_borrow_iteration(step)) return NULL;
        size_t i = (size_t)first - step;
        if (!dyn_borrow_present(recv, i)) { if (scr_exc_pending()) return NULL; continue; }
        ScrDyn *item = dyn_borrow_item(recv, i);
        if (!item) return NULL;
        bool found = scr_dyn_strict_eq(item, needle);
        scr_dyn_release(item);
        if (found) return scr_dyn_new_num((double)i);
      }
      return scr_dyn_new_num(-1);
    }
    if (first < 0) first = 0;
    if (first >= (double)len) return includes ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
    for (size_t i = (size_t)first; i < len; i++) {
      if (len > 1000000 && !dyn_borrow_iteration(i - (size_t)first)) return NULL;
      if (!includes && !dyn_borrow_present(recv, i)) { if (scr_exc_pending()) return NULL; continue; }
      ScrDyn *item = dyn_borrow_item(recv, i);
      if (!item) return NULL;
      bool found = scr_dyn_strict_eq(item, needle) ||
        (includes && item->kind == SCR_DYN_NUM && needle->kind == SCR_DYN_NUM &&
         isnan(item->v.num) && isnan(needle->v.num));
      scr_dyn_release(item);
      if (found) return includes ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)i);
    }
    return includes ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
  }
  if (dyn_borrow_is(method, "at")) {
    double offset = 0;
    if (argc && !dyn_borrow_number(argv[0], &offset)) return NULL;
    double index = offset < 0 ? (double)len + offset : offset;
    return index >= 0 && index < (double)len
      ? dyn_borrow_item(recv, (size_t)index)
      : scr_dyn_retain(scr_dyn_undefined());
  }
  if (dyn_borrow_is(method, "slice")) {
    if (recv->kind == SCR_DYN_PROXY) {
      scr_dyn_proxy_unsupported("Array.prototype.slice");
      return NULL;
    }
    double startD = 0;
    double endD = (double)len;
    if (argc && !dyn_borrow_number(argv[0], &startD)) return NULL;
    if (argc > 1 && argv[1]->kind != SCR_DYN_UNDEF && !dyn_borrow_number(argv[1], &endD)) return NULL;
    if (isnan(startD)) startD = 0;
    if (isnan(endD)) endD = 0;
    size_t start = dyn_rel_index(trunc(startD), len);
    size_t end = dyn_rel_index(trunc(endD), len);
    if (end > start && end - start > 1000000) {
      static const char message[] = "Array.prototype.slice exceeds the native iteration limit";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      return NULL;
    }
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t i = start; i < end; i++) {
      if (!dyn_borrow_iteration(i - start)) { scr_dyn_release(out); return NULL; }
      bool present = dyn_borrow_present(recv, i);
      if (scr_exc_pending()) { scr_dyn_release(out); return NULL; }
      if (!present) {
        scr_dyn_arr_push_hole(out);
        continue;
      }
      ScrDyn *item = dyn_borrow_item(recv, i);
      if (!item) { scr_dyn_release(out); return NULL; }
      scr_dyn_arr_push(out, item);
    }
    return out;
  }

  bool each = dyn_borrow_is(method, "forEach");
  bool map = dyn_borrow_is(method, "map");
  bool filter = dyn_borrow_is(method, "filter");
  bool some = dyn_borrow_is(method, "some");
  bool every = dyn_borrow_is(method, "every");
  bool find = dyn_borrow_is(method, "find");
  bool find_index = dyn_borrow_is(method, "findIndex");
  bool find_last = dyn_borrow_is(method, "findLast");
  bool find_last_index = dyn_borrow_is(method, "findLastIndex");
  bool reduce = dyn_borrow_is(method, "reduce");
  bool reduce_right = dyn_borrow_is(method, "reduceRight");
  if (!(each || map || filter || some || every || find || find_index || find_last || find_last_index || reduce || reduce_right)) {
    static const char msg[] = "Array.prototype method is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
    return NULL;
  }
  if (!dyn_cb_check(argv, argc)) return NULL;
  ScrDyn *cb = argv[0];
  if (reduce || reduce_right) {
    ScrDyn *acc = argc > 1 ? scr_dyn_retain(argv[1]) : NULL;
    for (size_t step = 0; step < len; step++) {
      if (len > 1000000 && !dyn_borrow_iteration(step)) { scr_dyn_release(acc); return NULL; }
      size_t i = reduce_right ? len - 1 - step : step;
      if (!dyn_borrow_present(recv, i)) { if (scr_exc_pending()) { scr_dyn_release(acc); return NULL; } continue; }
      ScrDyn *item = dyn_borrow_item(recv, i);
      if (!item) { scr_dyn_release(acc); return NULL; }
      if (!acc) { acc = item; continue; }
      ScrDyn *idx = scr_dyn_new_num((double)i);
      ScrDyn *cbargs[4] = { acc, item, idx, recv };
      ScrDyn *next = scr_dyn_call(cb, cbargs, 4, "callback");
      scr_dyn_release(idx);
      scr_dyn_release(item);
      scr_dyn_release(acc);
      if (!next) return NULL;
      acc = next;
    }
    if (acc) return acc;
    static const char msg[] = "Reduce of empty array with no initial value";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }

  ScrDyn *out = (map || filter) ? scr_dyn_new_arr() : NULL;
  ScrDyn *this_arg = argc > 1 ? argv[1] : scr_dyn_undefined();
  for (size_t i = 0; i < len; i++) {
    if (len > 1000000 && !dyn_borrow_iteration(i)) { scr_dyn_release(out); return NULL; }
    size_t index = find_last || find_last_index ? len - 1 - i : i;
    bool present = find || find_index || find_last || find_last_index || dyn_borrow_present(recv, index);
    if (scr_exc_pending()) { scr_dyn_release(out); return NULL; }
    if (!present) {
      if (map) {
        scr_dyn_arr_push_hole(out);
      }
      continue;
    }
    ScrDyn *item = dyn_borrow_item(recv, index);
    if (!item) { scr_dyn_release(out); return NULL; }
    scr_dyn_this_push_dyn(this_arg);
    ScrDyn *result = dyn_call_cb(cb, item, index, recv);
    scr_dyn_this_pop();
    if (!result) { scr_dyn_release(item); scr_dyn_release(out); return NULL; }
    if (map) {
      scr_dyn_arr_push(out, result);
    } else {
      bool truthy = scr_dyn_truthy(result);
      scr_dyn_release(result);
      if (filter && truthy) scr_dyn_arr_push(out, scr_dyn_retain(item));
      if (some && truthy) { scr_dyn_release(item); return scr_dyn_new_bool(true); }
      if (every && !truthy) { scr_dyn_release(item); return scr_dyn_new_bool(false); }
      if ((find || find_last) && truthy) return item;
      if ((find_index || find_last_index) && truthy) { scr_dyn_release(item); return scr_dyn_new_num((double)index); }
    }
    scr_dyn_release(item);
  }
  if (out) return out;
  if (some) return scr_dyn_new_bool(false);
  if (every) return scr_dyn_new_bool(true);
  if (find || find_last) return scr_dyn_retain(scr_dyn_undefined());
  if (find_index || find_last_index) return scr_dyn_new_num(-1);
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The dispatch below maps a call's method name to an id once
 * (dyn_method_of, scr_dyn_methods.h) and its branches compare ids. Names
 * compare by content, and any name the branches do not test is DYN_M_NONE.
 * scripts/gen-dyn-methods.mjs writes the header from the DYN_M_ ids used
 * here. */

/* Handle receivers: hand the whole call to the tag's ops (installed by
 * the owning unit at main() — a missing install is an internal error the
 * accessor reports). */
static ScrDyn *scr_dynh_dispatch(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(recv);
  if (ops->invoke) return ops->invoke(recv->v.handle.ptr, recv, method, args, argc, what);
  ScrDyn *callable = ops->get ? ops->get(recv->v.handle.ptr, method, strlen(method)) : NULL;
  if (scr_exc_pending()) { scr_dyn_release(callable); return NULL; }
  if (!callable) callable = scr_dyn_retain(scr_dyn_undefined());
  scr_dyn_this_push_dyn(recv);
  ScrDyn *result = scr_dyn_call(callable, args, argc, what);
  scr_dyn_this_pop();
  scr_dyn_release(callable);
  return result;
}

/* JS Array.prototype.sort over a dyn array: the spec's snapshot-sort, as
 * V8 runs it. Elements other than undefined copy (retained) into a work
 * list, V8's TimSort orders it (scr_sort_slots_with: Node's comparator
 * calls in Node's order), and the undefined elements follow it without
 * reaching the comparator. The ordered list writes back index by index, so
 * a comparator that mutates the receiver mid-sort never dangles the items
 * being ordered. The default comparator compares ToString images
 * (scr_dyn_display_buf — join's conversion) in UTF-16 code-unit order. A
 * comparator result converts with ToNumber; NaN counts as 0. */
static ScrStr *dyn_sort_str(const ScrDyn *e) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_display_buf(&b, e, true);
  return scr_jb_finish(&b);
}
static bool dyn_sort_less(void *ctx, uint64_t xs, uint64_t ys, bool *failed) {
  ScrDyn *cmp = ctx;
  ScrDyn *x = (ScrDyn *)(uintptr_t)xs, *y = (ScrDyn *)(uintptr_t)ys;
  if (cmp) {
    ScrDyn *argv[2] = { x, y };
    ScrDyn *r = scr_dyn_call(cmp, argv, 2, "comparefn");
    if (!r) { *failed = true; return false; }
    double v = 0;
    bool ok = scr_dyn_number_coerce_js(r, &v);
    scr_dyn_release(r);
    if (!ok || scr_exc_pending()) { *failed = true; return false; }
    return v < 0;
  }
  ScrStr *xstr = dyn_sort_str(x);
  ScrStr *ystr = scr_exc_pending() ? NULL : dyn_sort_str(y);
  if (scr_exc_pending()) {
    scr_str_release(xstr);
    if (ystr) scr_str_release(ystr);
    *failed = true;
    return false;
  }
  int c = scr_str_cmp_u16(xstr, ystr);
  scr_str_release(xstr);
  scr_str_release(ystr);
  return c < 0;
}
static bool dyn_arr_sort(ScrDyn *recv, ScrDyn *cmp) {
  size_t len = recv->v.arr.len;
  uint64_t *work = (uint64_t *)malloc((len ? len : 1) * sizeof(uint64_t));
  if (!work) return true; /* OOM: answer the array unsorted over crashing */
  size_t count = 0, undefined = 0;
  for (size_t i = 0; i < len; i++) {
    ScrDyn *item = recv->v.arr.items[i];
    if (item->kind == SCR_DYN_UNDEF) undefined++;
    else work[count++] = (uint64_t)(uintptr_t)scr_dyn_retain(item);
  }
  bool ok = scr_sort_slots_with(work, count, dyn_sort_less, cmp);
  if (ok) {
    /* Write back into whatever the array holds NOW (a mutating comparator
     * may have replaced entries): the work list's +1 moves in, then the
     * undefined elements, and the displaced entry releases. Elements beyond
     * the current length (a shrinking comparator) just release. */
    for (size_t i = 0; i < count + undefined; i++) {
      ScrDyn *next = i < count ? (ScrDyn *)(uintptr_t)work[i] : scr_dyn_retain(scr_dyn_undefined());
      if (i < recv->v.arr.len) {
        ScrDyn *old = recv->v.arr.items[i];
        recv->v.arr.items[i] = next;
        scr_dyn_release(old);
      } else {
        scr_dyn_release(next);
      }
    }
  } else {
    for (size_t i = 0; i < count; i++) scr_dyn_release((ScrDyn *)(uintptr_t)work[i]);
  }
  free(work);
  return ok;
}

static bool dyn_arr_flatten(ScrDyn *out, const ScrDyn *source, double depth, size_t *visits) {
  for (size_t i = 0; i < source->v.arr.len; i++) {
    if (++*visits > 1000000) {
      static const char message[] = "Array.prototype.flat exceeds the native iteration limit";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      return false;
    }
    if (!dyn_borrow_present((ScrDyn *)source, i)) { if (scr_exc_pending()) return false; continue; }
    ScrDyn *item = dyn_borrow_item((ScrDyn *)source, i);
    if (!item) return false;
    if (depth > 0 && item->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(item)) {
      ScrDyn *view = scr_dyn_typed_ref_materialize(item);
      if (!view || scr_exc_pending()) { scr_dyn_release(view); scr_dyn_release(item); return false; }
      bool ok = dyn_arr_flatten(out, view, depth - 1, visits);
      scr_dyn_release(view);
      scr_dyn_release(item);
      if (!ok) return false;
      continue;
    }
    if (depth > 0 && item->kind == SCR_DYN_ARR) {
      bool ok = dyn_arr_flatten(out, item, depth - 1, visits);
      scr_dyn_release(item);
      if (!ok) return false;
    } else {
      scr_dyn_arr_push(out, item);
    }
  }
  return true;
}

static bool dyn_arr_copy_item(ScrDyn *out, const ScrDyn *source, size_t index, bool preserve_hole) {
  if (preserve_hole && !dyn_borrow_present((ScrDyn *)source, index)) {
    if (scr_exc_pending()) return false;
    scr_dyn_arr_push_hole(out);
    return true;
  }
  ScrDyn *item = scr_dyn_arr_at(source, (double)index);
  if (!item) return false;
  scr_dyn_arr_push(out, item);
  return true;
}

static bool dyn_arr_reversed_copy(ScrDyn *out, const ScrDyn *source) {
  for (size_t i = source->v.arr.len; i > 0; i--)
    if (!dyn_arr_copy_item(out, source, i - 1, false)) return false;
  return true;
}

/* Names each prototype declares BEYOND what's implemented here — these
 * throw the "not supported yet" Error instead of mis-answering "is not a
 * function". */
static bool dyn_arr_proto_unimpl(int m) {
  return m == DYN_M_toString || m == DYN_M_toLocaleString;
}
static bool dyn_arr_proto_mutates(int m) {
  switch (m) {
  case DYN_M_push: case DYN_M_pop: case DYN_M_shift: case DYN_M_unshift: case DYN_M_reverse:
  case DYN_M_sort: case DYN_M_fill: case DYN_M_copyWithin: case DYN_M_splice:
    return true;
  default:
    return false;
  }
}
static bool dyn_bytes_proto_real(int m) {
  switch (m) {
  case DYN_M_slice: case DYN_M_at: case DYN_M_indexOf: case DYN_M_lastIndexOf: case DYN_M_includes:
  case DYN_M_join: case DYN_M_forEach: case DYN_M_map: case DYN_M_filter: case DYN_M_some:
  case DYN_M_every: case DYN_M_find: case DYN_M_findIndex: case DYN_M_reverse: case DYN_M_fill:
  case DYN_M_set: case DYN_M_subarray: case DYN_M_sort: case DYN_M_keys: case DYN_M_values:
  case DYN_M_entries: case DYN_M_reduce: case DYN_M_reduceRight: case DYN_M_copyWithin:
  case DYN_M_toString: case DYN_M_toLocaleString: case DYN_M_findLast: case DYN_M_findLastIndex:
  case DYN_M_toReversed: case DYN_M_toSorted: case DYN_M_with:
    return true;
  default:
    return false;
  }
}

static ScrDyn *scr_dyn_invoke_impl(
    ScrDyn *recv, const char *method, int mid, ScrDyn *const *args, size_t argc,
    const char *what, ScrDyn *callback_recv);

/* Live native arrays: the constant-time methods that loops call once per
 * element. Each mirrors the checked-array dispatch below (which consults
 * neither own properties nor the prototype for these builtins) but touches
 * one native element instead of materializing and recommitting the whole
 * array. Anything that could observe more — a hole, argument coercion, a
 * multi-value push, a value the element type rejects — sets *handled false
 * and takes the snapshot path. */
static ScrDyn *dyn_live_array_method(ScrDyn *recv, int mid, ScrDyn *const *args,
                                     size_t argc, const char *what, bool *handled) {
  const ScrDynTypedArrayOps *ops = scr_dyn_typed_ref_array_ops(recv);
  if (!ops) return NULL;
  ScrArr *arr = recv->v.typed_ref.ptr;
  size_t len = arr->len;
  /* A frozen array's view refuses the write. */
  if (scr_arr_frozen(arr) && ((mid == DYN_M_push) || (mid == DYN_M_pop))) return NULL;
  if ((mid == DYN_M_push) && argc == 1 && ops->set) {
    if (!ops->set(arr, (double)len, args[0])) return NULL;
    *handled = true;
    return scr_exc_pending() ? NULL : scr_dyn_new_num((double)arr->len);
  }
  if ((mid == DYN_M_pop)) {
    if (len == 0) {
      *handled = true;
      return scr_dyn_retain(scr_dyn_undefined());
    }
    ScrDyn *last = scr_dyn_typed_ref_element(recv, len - 1);
    if (!last) return NULL;
    scr_arr_set_len(arr, (double)(len - 1));
    *handled = true;
    return last;
  }
  if ((mid == DYN_M_at) && (argc == 0 || args[0]->kind == SCR_DYN_NUM || args[0]->kind == SCR_DYN_UNDEF)) {
    double index = dyn_index_arg(args, argc, 0, 0, what);
    if (index < 0) index += (double)len;
    if (index < 0 || index >= (double)len) {
      *handled = true;
      return scr_dyn_retain(scr_dyn_undefined());
    }
    ScrDyn *value = scr_dyn_typed_ref_element(recv, (size_t)index);
    if (value) *handled = true;
    return value;
  }
  return NULL;
}

#ifdef SCR_FN_MEMBER_PROPS
/* A function's own call, apply or bind property shadows the inherited
 * Function.prototype member of the same name (`fn.call = f`). Answers
 * whether `recv` has one under `method` and stores its value, owned, in
 * *member. The table is checked only when the closure carries one, so a
 * function that never received a property pays one pointer test and runs
 * the native lowering. */
static bool dyn_fn_own_protocol_member(ScrDyn *recv, const char *method, ScrDyn **member) {
  if (recv->kind != SCR_DYN_FUNC || scr_closure_identity(recv->v.fn.clo)->props == NULL)
    return false;
  int mid = dyn_method_of(method);
  if (mid != DYN_M_apply && mid != DYN_M_call && mid != DYN_M_bind) return false;
  ScrStr *key = scr_str_new(method, strlen(method));
  bool own = scr_dyn_has_own(recv, key);
  scr_str_release(key);
  if (own) *member = scr_dyn_fn_get(recv, method, strlen(method));
  return own;
}
#endif

/* Object.prototype.isPrototypeOf is inherited by every value whose own
 * chain does not define the name — primitives included, through the wrapper
 * object ToObject makes — and a call reads the callee before its arguments
 * run, as it does for an own member. Answers the inherited method (+1) or
 * NULL when the receiver's chain defines the name, or when it has no
 * Object.prototype on it (a Proxy, a bytes view). */
static ScrDyn *dyn_inherited_prototype_method(ScrDyn *recv, const char *method) {
  if (method[0] != 'i' || strcmp(method, "isPrototypeOf") != 0) return NULL;
  ScrStr *key = scr_str_new(method, strlen(method));
  ScrDyn *member = scr_dyn_inherited_member(recv, key);
  scr_str_release(key);
  return member;
}

/* scr_dyn_prepare_method for a call site whose method name is
 * Object.prototype.isPrototypeOf: the inherited method when the receiver's
 * chain does not define the name, else the ordinary preparation. The
 * compiler emits this entry only at such a site, so a program that calls
 * the method nowhere links none of the inherited-member machinery. */
ScrDyn *scr_dyn_prepare_method_inherited(ScrDyn *recv, const char *method) {
  if (recv->kind != SCR_DYN_UNDEF && recv->kind != SCR_DYN_NULL) {
    ScrDyn *inherited = dyn_inherited_prototype_method(recv, method);
    if (inherited || scr_exc_pending()) return inherited;
  }
  return scr_dyn_prepare_method(recv, method);
}

ScrDyn *scr_dyn_prepare_method(ScrDyn *recv, const char *method) {
  if (recv->kind == SCR_DYN_UNDEF || recv->kind == SCR_DYN_NULL)
    return scr_dyn_invoke(recv, method, NULL, 0, method);
#ifdef SCR_FN_MEMBER_PROPS
  /* JavaScript reads the callee before the arguments run: a function's own
   * call, apply or bind is chosen here, so an argument that replaces or
   * deletes the property, or stores one where there was none, does not
   * change the function this call runs (scr_dyn_invoke_prepared_id runs
   * the builtin when this answers no callee). */
  ScrDyn *own_protocol = NULL;
  if (dyn_fn_own_protocol_member(recv, method, &own_protocol)) return own_protocol;
#endif
  if (recv->kind == SCR_DYN_OBJ)
    return scr_dyn_obj_read(recv, method, strlen(method));
  if (recv->kind == SCR_DYN_ARR && (recv->v.arr.properties || recv->prototype))
    return scr_dyn_arr_custom_member(recv, method, strlen(method));
  if (recv->kind == SCR_DYN_PROXY) {
    ScrStr *key = scr_str_new(method, strlen(method));
    ScrDyn *result = scr_dyn_proxy_get(recv, key);
    scr_str_release(key);
    return result;
  }
  /* A class instance's own function-valued property is read before the
   * arguments are evaluated, as JavaScript reads the callee first; its
   * methods keep the dispatch scr_dyn_invoke makes. */
  if (recv->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *own = scr_dyn_typed_ref_own_member(recv, method, strlen(method));
    if (own && scr_dyn_is_callable(own)) return own;
    scr_dyn_release(own);
  }
  return NULL;
}

ScrDyn *scr_dyn_invoke_prepared(ScrDyn *recv, ScrDyn *callee, const char *method,
                               ScrDyn *const *args, size_t argc, const char *what) {
  if (!callee) return scr_dyn_invoke(recv, method, args, argc, what);
  scr_dyn_this_push_dyn(recv);
  ScrDyn *result = scr_dyn_call(callee, args, argc, what);
  scr_dyn_this_pop();
  return result;
}

ScrDyn *scr_dyn_invoke_prepared_spread(ScrDyn *recv, ScrDyn *callee, const char *method,
                                       const ScrDyn *args, const char *what) {
  if (!callee) return scr_dyn_invoke(recv, method, args->v.arr.items, args->v.arr.len, what);
  scr_dyn_this_push_dyn(recv);
  ScrDyn *result = scr_dyn_apply(callee, args, what);
  scr_dyn_this_pop();
  return result;
}

__attribute__((constructor)) static void scr_dyn_install_invoke_fn(void) {
  scr_dyn_invoke_fn = scr_dyn_invoke;
}

ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method,
                       ScrDyn *const *args, size_t argc,
                       const char *what) {
#ifdef SCR_FN_MEMBER_PROPS
  /* This caller read no callee before its arguments: a function's own
   * call, apply or bind is read now. */
  ScrDyn *member = NULL;
  if (dyn_fn_own_protocol_member(recv, method, &member)) {
    if (member && member->kind == SCR_DYN_FUNC) {
      scr_dyn_this_push_dyn(recv);
      ScrDyn *r = scr_dyn_call(member, args, argc, what);
      scr_dyn_this_pop();
      scr_dyn_release(member);
      return r;
    }
    scr_dyn_release(member);
    dyn_throw_not_fn(what);
    return NULL;
  }
#endif
  return scr_dyn_invoke_impl(recv, method, dyn_method_of(method), args, argc, what, NULL);
}

/* A dense array without holes, named properties or a prototype of its
 * own, whose length and elements are writable: its common methods below
 * run without the dispatch ladder, which answers every other receiver and
 * method as before. */
static bool dyn_arr_plain(const ScrDyn *recv) {
  return recv->kind == SCR_DYN_ARR && !recv->v.arr.presence && !recv->v.arr.properties &&
         !recv->prototype && !recv->null_proto && !recv->non_extensible &&
         !recv->v.arr.sealed && !recv->v.arr.frozen && !scr_dyn_is_array_prototype(recv);
}

/* scr_dyn_strict_eq, with the number and string cases inline: an element
 * search compares every element. */
static inline bool dyn_elem_strict_eq(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind == SCR_DYN_STR && b->kind == SCR_DYN_STR) {
    const ScrStr *x = a->v.str, *y = b->v.str;
    return x == y || (x->len == y->len && memcmp(x->data, y->data, x->len) == 0);
  }
  if (a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM) return a->v.num == b->v.num;
  return scr_dyn_strict_eq(a, b);
}

#ifdef SCR_JS_OBJECT_MODEL
/* indexOf, lastIndexOf and includes over an array whose length may exceed
 * its dense prefix. The prefix answers from items, as the dense path does;
 * the elements past it are own index properties of the array, so the
 * searches visit those properties instead of walking the hole range
 * between them (a length near 2^32 would otherwise cost four billion
 * steps). Only the JavaScript object model build reaches a length that
 * differs from the prefix. */
static int dyn_arr_index_order(const void *a, const void *b) {
  size_t x = *(const size_t *)a;
  size_t y = *(const size_t *)b;
  return x < y ? -1 : x > y ? 1 : 0;
}

/* The array's own indexes at or past `dense` and below `total`, ascending.
 * *out is a malloc'd block of the returned count, or NULL. */
static size_t dyn_arr_sparse_indexes(const ScrDyn *recv, size_t dense, size_t total, size_t **out) {
  *out = NULL;
  const ScrDyn *props = recv->v.arr.properties;
  if (!props) return 0;
  size_t count = scr_dyn_obj_count(props);
  if (count == 0) return 0;
  size_t *indexes = (size_t *)malloc(count * sizeof *indexes);
  if (!indexes) return 0;
  size_t kept = 0;
  for (size_t i = 0; i < count; i++) {
    size_t key_len = 0;
    const char *key = scr_dyn_obj_key_at(props, i, &key_len);
    size_t idx = 0;
    if (!scr_dyn_arr_index_key(key, key_len, &idx)) continue;
    if (idx < dense || idx >= total) continue;
    indexes[kept++] = idx;
  }
  /* The table holds creation order; the searches need index order. */
  qsort(indexes, kept, sizeof *indexes, dyn_arr_index_order);
  *out = indexes;
  return kept;
}

/* Whether index `idx` of the array holds `needle`; NaN matches itself for
 * includes. False with the exception pending when reading it threw. */
static bool dyn_arr_matches(ScrDyn *recv, size_t idx, ScrDyn *needle, bool nan_match) {
  ScrDyn *value = scr_dyn_arr_at(recv, (double)idx);
  bool hit = value && !scr_exc_pending() &&
    (nan_match ? value->kind == SCR_DYN_NUM && value->v.num != value->v.num
               : dyn_elem_strict_eq(value, needle));
  scr_dyn_release(value);
  return hit;
}

static ScrDyn *dyn_arr_search(ScrDyn *recv, int mid, ScrDyn *const *args, size_t argc,
                              const char *what) {
  size_t dense = recv->v.arr.len;
  size_t total = scr_dyn_arr_length(recv);
  ScrDyn *needle = argc > 0 ? args[0] : scr_dyn_undefined();
  double from = (mid == DYN_M_lastIndexOf) ? (double)total - 1 : 0;
  if (argc > 1) {
    from = dyn_index_arg(args, argc, 1, 0, what);
    if (scr_exc_pending()) return NULL;
  }
  bool nan_match = mid == DYN_M_includes && needle->kind == SCR_DYN_NUM &&
                   needle->v.num != needle->v.num;
  /* includes compares with SameValueZero, and a hole reads as undefined:
   * the hole matches an undefined needle, while the strict indexOf never
   * matches it. */
  bool hole_match = mid == DYN_M_includes && needle->kind == SCR_DYN_UNDEF;
  if (mid == DYN_M_lastIndexOf) {
    double first = from < 0 ? (double)total + from : from;
    if (first >= (double)total) first = (double)total - 1;
    if (first >= (double)dense) {
      /* Every index past the prefix comes before every prefix index. */
      size_t *indexes = NULL;
      size_t count = dyn_arr_sparse_indexes(recv, dense, total, &indexes);
      for (size_t i = count; i > 0; i--) {
        size_t idx = indexes[i - 1];
        if ((double)idx > first) continue;
        bool hit = dyn_arr_matches(recv, idx, needle, nan_match);
        if (scr_exc_pending()) { free(indexes); return NULL; }
        if (hit) {
          free(indexes);
          return scr_dyn_new_num((double)idx);
        }
      }
      free(indexes);
      first = (double)dense - 1;
    }
    for (size_t i = first < 0 ? 0 : (size_t)first + 1; i > 0; i--) {
      /* A hole in the dense prefix has no element: the search skips it. */
      if (recv->v.arr.presence && !recv->v.arr.presence[i - 1]) continue;
      if (dyn_elem_strict_eq(recv->v.arr.items[i - 1], needle)) return scr_dyn_new_num((double)(i - 1));
    }
    return scr_dyn_new_num(-1);
  }
  double first = from < 0 ? (double)total + from : from;
  if (first < 0) first = 0;
  size_t start = first >= (double)dense ? dense : (size_t)first;
  for (size_t i = start; i < dense; i++) {
    /* A hole in the dense prefix has no element: the strict searches skip
     * it, includes reads it as undefined. */
    if (recv->v.arr.presence && !recv->v.arr.presence[i]) {
      if (hole_match) return scr_dyn_new_bool(true);
      continue;
    }
    const ScrDyn *item = recv->v.arr.items[i];
    bool hit = nan_match ? item->kind == SCR_DYN_NUM && item->v.num != item->v.num
                         : dyn_elem_strict_eq(item, needle);
    if (!hit) continue;
    return (mid == DYN_M_includes) ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)i);
  }
  if (first < (double)total) {
    size_t *indexes = NULL;
    size_t count = dyn_arr_sparse_indexes(recv, dense, total, &indexes);
    /* The holes between the properties the table holds are indexes too:
     * the cursor walks the whole range so an undefined needle can match
     * the gap before the next stored element. */
    size_t cursor = first < (double)dense ? dense : (size_t)first;
    for (size_t i = 0; i < count; i++) {
      size_t idx = indexes[i];
      if ((double)idx < first) continue;
      if (hole_match && idx > cursor) {
        free(indexes);
        return scr_dyn_new_bool(true);
      }
      bool hit = dyn_arr_matches(recv, idx, needle, nan_match);
      if (scr_exc_pending()) { free(indexes); return NULL; }
      if (hit) {
        free(indexes);
        return (mid == DYN_M_includes) ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)idx);
      }
      cursor = idx + 1;
    }
    if (hole_match && cursor < total) {
      free(indexes);
      return scr_dyn_new_bool(true);
    }
    free(indexes);
  }
  return (mid == DYN_M_includes) ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
}
#endif

/* push, pop, shift, at, includes and indexOf of a plain array, with the
 * ladder's results. An argument that would run user code (a non-number
 * index, a fromIndex) leaves the call to the ladder. True when answered. */
static bool dyn_arr_fast(ScrDyn *recv, int mid, ScrDyn *const *args, size_t argc,
                         ScrDyn **result) {
  size_t len = recv->v.arr.len;
#ifdef SCR_JS_OBJECT_MODEL
  /* Elements past the dense prefix live in the array's property table; the
   * ladder reaches them (and answers the length they imply). */
  if (recv->v.arr.length != len) return false;
#endif
  switch (mid) {
  case DYN_M_push:
    for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(recv, scr_dyn_retain(args[i]));
    *result = scr_dyn_new_num((double)recv->v.arr.len);
    return true;
  case DYN_M_pop:
    if (len == 0) {
      *result = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    scr_dyn_arr_set_len(recv, len - 1);
    *result = recv->v.arr.items[len - 1]; /* ownership moves out */
    return true;
  case DYN_M_shift:
    if (len == 0) {
      *result = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    *result = recv->v.arr.items[0]; /* ownership moves out */
    memmove(recv->v.arr.items, recv->v.arr.items + 1, (len - 1) * sizeof(ScrDyn *));
    scr_dyn_arr_set_len(recv, len - 1);
    return true;
  case DYN_M_at: {
    if (argc == 0 || args[0]->kind != SCR_DYN_NUM) return false;
    double index = args[0]->v.num;
    index = isnan(index) ? 0 : trunc(index);
    if (index < 0) index += (double)len;
    *result = index < 0 || index >= (double)len ? scr_dyn_retain(scr_dyn_undefined())
                                                : scr_dyn_retain(recv->v.arr.items[(size_t)index]);
    return true;
  }
  case DYN_M_includes:
  case DYN_M_indexOf: {
    if (argc > 1) return false;
    ScrDyn *needle = argc > 0 ? args[0] : scr_dyn_undefined();
    bool nan = mid == DYN_M_includes && needle->kind == SCR_DYN_NUM && needle->v.num != needle->v.num;
    for (size_t i = 0; i < len; i++) {
      const ScrDyn *item = recv->v.arr.items[i];
      if (nan ? item->kind == SCR_DYN_NUM && item->v.num != item->v.num
              : dyn_elem_strict_eq(item, needle)) {
        *result = mid == DYN_M_includes ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)i);
        return true;
      }
    }
    *result = mid == DYN_M_includes ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
    return true;
  }
  default:
    return false;
  }
}

/* The call site's method id. The slot is the site's, shared by every
 * thread: each writes the same id. */
static int32_t dyn_site_method(const char *method, int32_t *mid_slot) {
  int32_t mid = __atomic_load_n(mid_slot, __ATOMIC_RELAXED);
  if (mid < 0) {
    mid = dyn_method_of(method);
    __atomic_store_n(mid_slot, mid, __ATOMIC_RELAXED);
  }
  return mid;
}

ScrDyn *scr_dyn_invoke_prepared_id(ScrDyn *recv, ScrDyn *callee, const char *method,
                                  int32_t *mid_slot, ScrDyn *const *args, size_t argc,
                                  const char *what) {
  if (callee) return scr_dyn_invoke_prepared(recv, callee, method, args, argc, what);
  int32_t mid = dyn_site_method(method, mid_slot);
  ScrDyn *result;
  if (dyn_arr_plain(recv) && dyn_arr_fast(recv, mid, args, argc, &result)) return result;
  return scr_dyn_invoke_impl(recv, method, mid, args, argc, what, NULL);
}

void scr_dyn_invoke_discard_id(ScrDyn *recv, ScrDyn *callee, const char *method,
                               int32_t *mid_slot, ScrDyn *const *args, size_t argc,
                               const char *what) {
  /* A plain array's push whose new length nobody reads. */
  if (!callee && dyn_arr_plain(recv) && dyn_site_method(method, mid_slot) == DYN_M_push) {
    for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(recv, scr_dyn_retain(args[i]));
    return;
  }
  scr_dyn_release(scr_dyn_invoke_prepared_id(recv, callee, method, mid_slot, args, argc, what));
}

/* The callback methods of a dense dyn array that take a thisArg:
 * forEach, map, filter, some, every, find, findIndex, findLast,
 * findLastIndex and flatMap. The caller binds `this` for the callbacks.
 * `len` is the length before the first callback. */
static ScrDyn *dyn_arr_callback_method(ScrDyn *recv, int mid, ScrDyn *const *args, size_t argc,
                                       size_t len, ScrDyn *callback_recv) {
  if ((mid == DYN_M_findLast) || (mid == DYN_M_findLastIndex)) {
    if (!dyn_cb_check(args, argc)) return NULL;
    ScrDyn *visible_recv = callback_recv ? callback_recv : recv;
    for (size_t i = len; i > 0; i--) {
      size_t index = i - 1;
      ScrDyn *item = index < recv->v.arr.len
        ? scr_dyn_retain(recv->v.arr.items[index])
        : scr_dyn_retain(scr_dyn_undefined());
      ScrDyn *result = dyn_call_cb(args[0], item, index, visible_recv);
      if (!result) { scr_dyn_release(item); return NULL; }
      bool matched = scr_dyn_truthy(result);
      scr_dyn_release(result);
      if (matched) {
        if ((mid == DYN_M_findLast)) return item;
        scr_dyn_release(item);
        return scr_dyn_new_num((double)index);
      }
      scr_dyn_release(item);
    }
    return (mid == DYN_M_findLast)
      ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_num(-1);
  }
  if ((mid == DYN_M_forEach) || (mid == DYN_M_map) ||
      (mid == DYN_M_filter) || (mid == DYN_M_some) ||
      (mid == DYN_M_every) || (mid == DYN_M_find) ||
      (mid == DYN_M_findIndex)) {
    if (!dyn_cb_check(args, argc)) return NULL;
    ScrDyn *cb = args[0];
    ScrDyn *out = ((mid == DYN_M_map) || (mid == DYN_M_filter)) ? scr_dyn_new_arr() : NULL;
    /* Array iteration methods snapshot length before the first callback.
     * A shrinking callback can remove a later dense entry; an expanding
     * callback must not make the new tail observable to this pass. Live
     * Web-boundary capsules are the externally visible receiver, so pass
     * that capsule as callback arg 3: mutations through the callback's
     * array argument then commit directly to the original static array. */
    size_t n = len;
    ScrDyn *visible_recv = callback_recv ? callback_recv : recv;
    /* find and findIndex read the element of every index the snapshot
     * holds, a deleted or truncated one as undefined: the spec Gets it
     * instead of asking whether the index is present. The HasProperty
     * family visits only the indexes still there when their turn comes, so
     * a `delete` mid-iteration skips its index, and map leaves that index a
     * hole rather than an element the program never produced. */
    bool reads_missing = (mid == DYN_M_find) || (mid == DYN_M_findIndex);
    for (size_t step = 0; step < n; step++) {
      size_t i = step;
      /* Re-read the array's shape each step: a callback that deletes an
       * index (creating the presence map) or shortens the array must take
       * effect on the rest of this pass. */
      bool present = i < recv->v.arr.len &&
        (!recv->v.arr.presence || recv->v.arr.presence[i]);
      if (!present && !reads_missing) {
        if (mid == DYN_M_map) scr_dyn_arr_push_hole(out);
        continue;
      }
      ScrDyn *item = present ? scr_dyn_retain(recv->v.arr.items[i])
                             : scr_dyn_retain(scr_dyn_undefined());
      ScrDyn *r = dyn_call_cb(cb, item, i, visible_recv);
      if (!r) { scr_dyn_release(item); scr_dyn_release(out); return NULL; }
      if ((mid == DYN_M_map)) {
        scr_dyn_arr_push(out, r); /* ownership moves in */
        r = NULL;
      } else {
        bool truthy = scr_dyn_truthy(r);
        scr_dyn_release(r);
        if ((mid == DYN_M_filter) && truthy) scr_dyn_arr_push(out, scr_dyn_retain(item));
        if ((mid == DYN_M_some) && truthy) { scr_dyn_release(item); return scr_dyn_new_bool(true); }
        if ((mid == DYN_M_every) && !truthy) { scr_dyn_release(item); return scr_dyn_new_bool(false); }
        if ((mid == DYN_M_find) && truthy) return item; /* +1 moves out */
        if ((mid == DYN_M_findIndex) && truthy) { scr_dyn_release(item); return scr_dyn_new_num((double)i); }
      }
      scr_dyn_release(item);
    }
    if (out) return out;
    if ((mid == DYN_M_some)) return scr_dyn_new_bool(false);
    if ((mid == DYN_M_every)) return scr_dyn_new_bool(true);
    if ((mid == DYN_M_find)) return scr_dyn_retain(scr_dyn_undefined());
    if ((mid == DYN_M_findIndex)) return scr_dyn_new_num(-1);
    return scr_dyn_retain(scr_dyn_undefined()); /* forEach */
  }
  if ((mid == DYN_M_flatMap)) {
    /* JS Array.prototype.flatMap over a dyn array: map + a depth-1
     * flatten. Native dyn-array results flatten element-by-element; a
     * WRAPPED engine array flattens through the routed keyed reads
     * (elements wrap back scalar-normalized); everything else pushes
     * as a single element (JS keeps non-array callback results whole).
     * JS's spec snapshots the length up front (elements appended by
     * the callback are not visited). */
    if (!dyn_cb_check(args, argc)) return NULL;
    ScrDyn *cb = args[0];
    ScrDyn *out = scr_dyn_new_arr();
    size_t n = recv->v.arr.len;
    for (size_t i = 0; i < n && i < recv->v.arr.len; i++) {
      if (!dyn_borrow_present(recv, i)) { if (scr_exc_pending()) { scr_dyn_release(out); return NULL; } continue; }
      ScrDyn *item = dyn_borrow_item(recv, i);
      if (!item) { scr_dyn_release(out); return NULL; }
      ScrDyn *r = dyn_call_cb(
          cb, item, i, callback_recv ? callback_recv : recv);
      scr_dyn_release(item);
      if (!r) { scr_dyn_release(out); return NULL; }
      if (r->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(r)) {
        ScrDyn *view = scr_dyn_typed_ref_materialize(r);
        scr_dyn_release(r);
        r = view;
        if (!r) { scr_dyn_release(out); return NULL; }
      }
      if (r->kind == SCR_DYN_ARR) {
        for (size_t j = 0; j < r->v.arr.len; j++) {
          if (dyn_borrow_present(r, j)) scr_dyn_arr_push(out, dyn_borrow_item(r, j));
          if (scr_exc_pending()) { scr_dyn_release(r); scr_dyn_release(out); return NULL; }
        }
        scr_dyn_release(r);
      } else {
        scr_dyn_arr_push(out, r); /* ownership moves in */
      }
    }
    return out;
  }
  return NULL;
}

static ScrDyn *scr_dyn_invoke_impl(
    ScrDyn *recv, const char *method, int mid, ScrDyn *const *args, size_t argc,
    const char *what, ScrDyn *callback_recv) {
  if (recv->kind == SCR_DYN_UNDEF || recv->kind == SCR_DYN_NULL) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Cannot read properties of ");
    scr_jb_puts(&b, recv->kind == SCR_DYN_UNDEF ? "undefined" : "null");
    scr_jb_puts(&b, " (reading '");
    scr_jb_puts(&b, method);
    scr_jb_puts(&b, "')");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }

  /* Native handles dispatch through the tag's ops onto the same entry
   * points the static lowerings use (scr_http/scr_net register them at
   * main()); the ladder inside throws the "not supported yet" Error for
   * real-but-unimplemented members. */
  if (recv->kind == SCR_DYN_HANDLE) {
    return scr_dynh_dispatch(recv, method, args, argc, what);
  }
  if (scr_dyn_is_array_prototype(recv) && dyn_arr_proto_mutates(mid)) {
    scr_dyn_array_prototype_element_fence(recv);
    return NULL;
  }


  if (recv->kind == SCR_DYN_PROXY) {
    ScrStr *key = scr_str_new(method, strlen(method));
    ScrDyn *callable = scr_dyn_proxy_get(recv, key);
    scr_str_release(key);
    if (!callable) return NULL;
    scr_dyn_this_push_dyn(recv);
    ScrDyn *result = scr_dyn_call(callable, args, argc, what);
    scr_dyn_this_pop();
    scr_dyn_release(callable);
    return result;
  }

  /* Live Web-boundary capsules expose the prototype of their materialized
   * value. Run the ordinary dispatch against the stable snapshot, then
   * commit successful mutations back into the original static value.
   * Mutators such as reverse/sort return their receiver, so translate that
   * snapshot identity back to the externally visible capsule. */
  if (recv->kind == SCR_DYN_TYPED_REF) {
    bool handled = false;
    ScrDyn *fast = dyn_live_array_method(recv, mid, args, argc, what, &handled);
    if (handled) return fast;
    /* Iterator helpers on a compiled generator. */
    if (scr_dyn_generator_helper_hook &&
        scr_dyn_generator_helper_hook(recv, method, args, argc, &fast))
      return fast;
    if (scr_event_ref_hooks &&
        scr_event_ref_hooks->invoke(recv, method, args, argc, what, &fast))
      return fast;
    if (scr_emitter_ref_hooks &&
        scr_emitter_ref_hooks->invoke(recv, method, args, argc, what, &fast))
      return fast;
    /* An inherited Date method of an instance of a class declared `extends
     * Date`. */
    ScrDyn *date_method = scr_dyn_date_class_member(recv, method, strlen(method));
    if (date_method) {
      scr_dyn_this_push_dyn(recv);
      ScrDyn *result = scr_dyn_call(date_method, args, argc, what);
      scr_dyn_this_pop();
      scr_dyn_release(date_method);
      return result;
    }
    /* A method of a bag-tracked class instance that its view holds as an
     * ordinary data property, own or inherited: the call the view's
     * dispatch below makes, without building the view. */
    size_t method_len = strlen(method);
    ScrDyn *inherited = scr_dyn_typed_ref_bag_method(recv, method, method_len);
    if (scr_exc_pending()) return NULL;
    if (inherited && scr_dyn_is_callable(inherited)) {
      scr_dyn_this_push_dyn(recv);
      ScrDyn *result = scr_dyn_call(inherited, args, argc, what);
      scr_dyn_this_pop();
      scr_dyn_release(inherited);
      return result;
    }
    scr_dyn_release(inherited);
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(recv);
    if (scr_exc_pending()) {
      scr_dyn_release(materialized);
      return NULL;
    }
    bool mutates = materialized->kind == SCR_DYN_ARR &&
                   dyn_arr_proto_mutates(mid);
    ScrDyn *result = scr_dyn_invoke_impl(
        materialized, method, mid, args, argc, what, recv);
    if (mutates && !scr_exc_pending()) scr_dyn_typed_ref_commit(recv);
    if (result == materialized) {
      scr_dyn_release(result);
      result = scr_dyn_retain(recv);
    }
    scr_dyn_release(materialized);
    return result;
  }

  /* OBJ method calls follow the native prototype chain while binding the
   * original receiver as `this`. */
  if (recv->kind == SCR_DYN_OBJ || recv->kind == SCR_DYN_PROXY) {
    ScrDyn *m = scr_dyn_obj_read(recv, method, strlen(method));
    if (m && (scr_dyn_is_callable(m))) {
      /* JS binds the receiver for the call (`obj.method()` — this === obj):
       * the ambient-receiver window (scr_runtime.h). */
      scr_dyn_this_push_dyn(callback_recv ? callback_recv : recv);
      ScrDyn *r = scr_dyn_call(m, args, argc, what);
      scr_dyn_this_pop();
      scr_dyn_release(m);
      return r;
    }
    scr_dyn_release(m);
    dyn_throw_not_fn(what);
    return NULL;
  }

  if (recv->kind == SCR_DYN_FUNC) {
    /* An own call, apply or bind property (SCR_FN_MEMBER_PROPS) is not read
     * here: the callee is chosen before the arguments run, by
     * scr_dyn_prepare_method for a call site and by scr_dyn_invoke for a
     * caller that has none, so what follows is the inherited builtin. */
    if ((mid == DYN_M_apply)) {
      ScrDyn *this_arg = argc ? args[0] : scr_dyn_undefined();
      if (dyn_function_proto_call_apply(recv) && !scr_dyn_is_callable(this_arg)) {
        dyn_throw_not_fn(what);
        return NULL;
      }
      return scr_dyn_apply_array_like(recv, this_arg, argc > 1 ? args[1] : scr_dyn_undefined(),
        what);
    }
    if ((mid == DYN_M_call)) {
      ScrDyn *this_arg = argc >= 1 ? args[0] : scr_dyn_undefined();
      if (dyn_function_proto_call_apply(recv) && !scr_dyn_is_callable(this_arg)) {
        dyn_throw_not_fn(what);
        return NULL;
      }
      scr_dyn_this_push_dyn(this_arg);
      ScrDyn *r = scr_dyn_call(recv, argc > 1 ? args + 1 : NULL, argc > 1 ? argc - 1 : 0, what);
      scr_dyn_this_pop();
      return r;
    }
    if ((mid == DYN_M_bind)) return scr_dyn_bind(recv, args, argc);
    if ((mid == DYN_M_toString)) {
      ScrDyn *member = scr_dyn_fn_get(recv, method, strlen(method));
      if (member && member->kind != SCR_DYN_UNDEF) {
        scr_dyn_this_push_dyn(recv);
        ScrDyn *result = scr_dyn_call(member, args, argc, what);
        scr_dyn_this_pop();
        scr_dyn_release(member);
        return result;
      }
      scr_dyn_release(member);
      dyn_throw_unsupported("Function", method);
      return NULL;
    }
    /* An OWN property on the FUNC box (defineProperties writes — the
     * mustCall-wrapper expando family): a callable member runs with the
     * box bound (JS's o.m() receiver), everything else keeps Node's
     * is-not-a-function. */
    {
      ScrDyn *own = scr_dyn_fn_get(recv, method, strlen(method));
      if (own) {
        if (own->kind == SCR_DYN_FUNC) {
          scr_dyn_this_push_dyn(recv);
          ScrDyn *r = scr_dyn_call(own, args, argc, what);
          scr_dyn_this_pop();
          scr_dyn_release(own);
          return r;
        }
        scr_dyn_release(own);
      }
    }
    dyn_throw_not_fn(what);
    return NULL;
  }

  if ((recv->kind == SCR_DYN_SYMBOL || recv->kind == SCR_DYN_BIGINT || recv->kind == SCR_DYN_NUM || recv->kind == SCR_DYN_BOOL || recv->kind == SCR_DYN_STR) &&
      (mid == DYN_M_valueOf)) return scr_dyn_retain(recv);

  if (recv->kind == SCR_DYN_NUM && (mid == DYN_M_toFixed)) {
    double digits = dyn_index_arg(args, argc, 0, 0, what);
    if (scr_exc_pending()) return NULL;
    ScrStr *text = scr_num_to_fixed(recv->v.num, digits);
    if (scr_exc_pending()) { scr_str_release(text); return NULL; }
    ScrDyn *result = scr_dyn_new_str(text);
    scr_str_release(text);
    return result;
  }
  if (recv->kind == SCR_DYN_NUM && (mid == DYN_M_toExponential)) {
    if (argc && args[0]->kind != SCR_DYN_UNDEF) {
      dyn_throw_unsupported("Number", method);
      return NULL;
    }
    ScrStr *text = scr_num_to_exponential(recv->v.num);
    ScrDyn *result = scr_dyn_new_str(text);
    scr_str_release(text);
    return result;
  }

  if (recv->kind == SCR_DYN_STR) {
    ScrStr *s = recv->v.str;
    if ((mid == DYN_M_slice)) {
      double start = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      double end = dyn_index_arg(args, argc, 1, scr_str_utf16_len(s), what);
      if (scr_exc_pending()) return NULL;
      ScrStr *piece = scr_str_slice(s, start, end);
      ScrDyn *r = scr_dyn_new_str(piece); /* retains */
      scr_str_release(piece);
      return r;
    }
    if (mid == DYN_M_at) {
      /* String.prototype.at: one UTF-16 code unit, counted from the end
       * for a negative index; undefined outside the string. */
      double index = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      double len = (double)scr_str_utf16_len(s);
      double k = index < 0 ? len + index : index;
      if (k < 0 || k >= len) return scr_dyn_retain(scr_dyn_undefined());
      ScrStr *unit = scr_str_slice(s, k, k + 1);
      ScrDyn *r = scr_dyn_new_str(unit); /* retains */
      scr_str_release(unit);
      return r;
    }
    if ((mid == DYN_M_concat) ||
        (mid == DYN_M_indexOf) || (mid == DYN_M_lastIndexOf) ||
        (mid == DYN_M_includes)) {
      if (((mid == DYN_M_indexOf) || (mid == DYN_M_lastIndexOf) ||
           (mid == DYN_M_includes)) &&
          argc >= 1 && args[0]->kind == SCR_DYN_STR) {
        double position = dyn_index_arg(args, argc, 1, (mid == DYN_M_lastIndexOf) ? INFINITY : 0, what);
        if (scr_exc_pending()) return NULL;
        if ((mid == DYN_M_includes)) return scr_dyn_new_bool(scr_str_index_of(s, args[0]->v.str, position) >= 0);
        if ((mid == DYN_M_indexOf)) return scr_dyn_new_num(scr_str_index_of(s, args[0]->v.str, position));
        return scr_dyn_new_num(scr_str_last_index_of_from(s, args[0]->v.str, position));
      }
      dyn_throw_unsupported("String", method);
      return NULL;
    }
    dyn_throw_not_fn(what);
    return NULL;
  }

  if (recv->kind == SCR_DYN_ARR) {
#ifdef SCR_JS_OBJECT_MODEL
    size_t arr_len = recv->v.arr.len;
    /* An array whose length exceeds its dense prefix holds the elements
     * past it in its own property table (see scr_dyn.h). The operations
     * that can answer around them are handled here; the rest would stop at
     * the prefix and silently see a shorter array. */
    if (recv->v.arr.length != arr_len) {
      if ((mid == DYN_M_indexOf) || (mid == DYN_M_lastIndexOf) || (mid == DYN_M_includes))
        return dyn_arr_search(recv, mid, args, argc, what);
      if ((mid == DYN_M_push)) {
        size_t at = scr_dyn_arr_length(recv);
        for (size_t i = 0; i < argc; i++)
          if (!scr_dyn_arr_sparse_put(recv, at + i, args[i])) return NULL;
        return scr_dyn_new_num((double)scr_dyn_arr_length(recv));
      }
      if ((mid == DYN_M_pop)) {
        size_t last = scr_dyn_arr_length(recv);
        if (last == 0) return scr_dyn_retain(scr_dyn_undefined());
        if (last <= recv->v.arr.len) {
          /* The last element is inside the dense prefix. */
          scr_dyn_arr_set_len(recv, last - 1);
          return recv->v.arr.items[last - 1]; /* ownership moves out */
        }
        /* The element past the dense prefix is an own index property or a
         * hole; the runtime's pop handles both (scr_json.c). */
        return scr_dyn_arr_sparse_pop(recv);
      }
      if ((mid == DYN_M_at)) {
        double iD = dyn_index_arg(args, argc, 0, 0, what);
        if (scr_exc_pending()) return NULL;
        double total = (double)scr_dyn_arr_length(recv);
        double idx = iD < 0 ? total + iD : iD;
        if (idx < 0 || idx >= total) return scr_dyn_retain(scr_dyn_undefined());
        return scr_dyn_arr_at(recv, idx);
      }
      /* Every remaining operation would stop at the dense prefix: the
       * iteration a native handle iterator drives, join, the callback
       * methods, the in-place sorts and fills. None of them may answer a
       * shorter array than the one the program built. */
      static const char message[] =
        "checked array methods over an array with elements past its dense prefix are not supported yet";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      return NULL;
    }
#endif
    if ((mid == DYN_M_keys) || (mid == DYN_M_values) || (mid == DYN_M_entries))
      return scr_dyn_native_handle_iterator(callback_recv ? callback_recv : recv,
        (mid == DYN_M_keys) ? 1 : (mid == DYN_M_entries) ? 2 : 0);
    size_t len = recv->v.arr.len;
    if (recv->v.arr.presence) {
      bool sparse = false;
      for (size_t i = 0; i < len; i++) if (!recv->v.arr.presence[i]) { sparse = true; break; }
      if (!sparse) { free(recv->v.arr.presence); recv->v.arr.presence = NULL; }
      else if ((mid == DYN_M_forEach) || (mid == DYN_M_map) || (mid == DYN_M_filter) ||
          (mid == DYN_M_some) || (mid == DYN_M_every) || (mid == DYN_M_find) ||
          (mid == DYN_M_findIndex) || (mid == DYN_M_findLast) || (mid == DYN_M_findLastIndex) ||
          (mid == DYN_M_reduce) || (mid == DYN_M_reduceRight) || (mid == DYN_M_slice) ||
          (mid == DYN_M_indexOf) || (mid == DYN_M_lastIndexOf) || (mid == DYN_M_includes)) {
        ScrDyn *pack = scr_dyn_new_arr();
        for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(pack, scr_dyn_retain(args[i]));
        ScrStr *name = scr_str_new(method, strlen(method));
        ScrDyn *result = scr_dyn_array_proto_call(callback_recv ? callback_recv : recv, name, pack);
        scr_str_release(name);
        scr_dyn_release(pack);
        return result;
      } else if (dyn_arr_proto_mutates(mid) && !(mid == DYN_M_fill) && !(mid == DYN_M_push) && !(mid == DYN_M_pop) && !(mid == DYN_M_shift)) {
        static const char message[] = "This checked array mutation over holes is not supported yet";
        scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
        return NULL;
      }
    }
    size_t splice_start = 0;
    size_t splice_removed = 0;
    if (dyn_arr_proto_mutates(mid)) {
      bool grows = (mid == DYN_M_push) && argc > 0;
      grows = grows || ((mid == DYN_M_unshift) && argc > 0);
      bool shrinks = ((mid == DYN_M_pop) || (mid == DYN_M_shift)) && len > 0;
      if ((mid == DYN_M_splice)) {
        double startD = dyn_index_arg(args, argc, 0, 0, what);
        if (scr_exc_pending()) return NULL;
        splice_start = dyn_rel_index(startD, len);
        splice_removed = len - splice_start;
        if (argc > 1) {
          double countD = dyn_index_arg(args, argc, 1, 0, what);
          if (scr_exc_pending()) return NULL;
          splice_removed = countD <= 0 ? 0 : countD >= (double)splice_removed ? splice_removed : (size_t)countD;
        }
        if (recv->v.arr.len != len) {
          static const char message[] = "Array.prototype.splice after an argument changes the receiver length is not supported yet";
          scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
          return NULL;
        }
        size_t inserted = argc > 2 ? argc - 2 : 0;
        if (inserted > splice_removed && inserted - splice_removed > 1000000) {
          static const char message[] = "Array.prototype.splice exceeds the native array growth limit";
          scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
          return NULL;
        }
        grows = grows || inserted > splice_removed;
        shrinks = shrinks || splice_removed > inserted;
        if (splice_removed > inserted && recv->v.arr.sealed && !recv->v.arr.frozen) {
          for (size_t i = splice_start; i < len - splice_removed + inserted; i++) {
            size_t source = i < splice_start + inserted ? i : i + splice_removed - inserted;
            ScrDyn *replacement = i < splice_start + inserted ? args[i - splice_start + 2] : recv->v.arr.items[source];
            if (i < splice_start + inserted) scr_dyn_region_store(recv, replacement);
            ScrDyn *old = recv->v.arr.items[i];
            recv->v.arr.items[i] = scr_dyn_retain(replacement);
            scr_dyn_release(old);
          }
          static const char message[] = "Cannot delete non-configurable property";
          scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
          return NULL;
        }
      }
      /* A frozen array throws at the operation's first write, as in Node. */
      int frozen_op = !recv->v.arr.frozen ? -1
          : (mid == DYN_M_push) ? 1
          : (mid == DYN_M_pop) ? 2
          : (mid == DYN_M_shift) ? 6
          : (mid == DYN_M_unshift) ? 4
          : (mid == DYN_M_splice) ? 10
          : ((mid == DYN_M_sort) || (mid == DYN_M_reverse)) ? 7
          : -1;
      double items = (mid == DYN_M_splice) ? (argc > 2 ? (double)(argc - 2) : 0) : (double)argc;
      if (frozen_op >= 0 &&
          scr_array_frozen_error(frozen_op, len, (double)splice_start, frozen_op == 10 ? (double)splice_removed : items, items))
        return NULL;
      if ((mid == DYN_M_push) && grows && recv->non_extensible) {
        scr_array_not_extensible_error((double)len);
        return NULL;
      }
      if ((mid == DYN_M_pop) && shrinks && recv->v.arr.sealed) {
        scr_array_undeletable_error((double)(len - 1));
        return NULL;
      }
      if ((grows && recv->non_extensible) || (shrinks && recv->v.arr.sealed && !(mid == DYN_M_shift))) {
        static const char message[] = "Cannot modify a sealed or frozen array";
        scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
        return NULL;
      }
    }
    if ((mid == DYN_M_push)) {
      for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(recv, scr_dyn_retain(args[i]));
      return scr_dyn_new_num((double)recv->v.arr.len);
    }
    if ((mid == DYN_M_pop)) {
      if (len == 0) return scr_dyn_retain(scr_dyn_undefined());
      ScrDyn *result = scr_dyn_arr_at(recv, (double)(len - 1));
      if (!result) return NULL;
      scr_dyn_release(recv->v.arr.items[scr_dyn_arr_dec_len(recv)]);
      return result;
    }
    if ((mid == DYN_M_shift)) {
      if (len == 0) return scr_dyn_retain(scr_dyn_undefined());
      if (recv->v.arr.sealed) {
        if (recv->v.arr.frozen) {
          static const char message[] = "Cannot assign to read only property";
          scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
          return NULL;
        }
        /* Store before releasing: the release can run a collector pass
         * that traces this array. */
        for (size_t i = 1; i < len; i++) {
          ScrDyn *old = recv->v.arr.items[i - 1];
          recv->v.arr.items[i - 1] = scr_dyn_retain(recv->v.arr.items[i]);
          scr_dyn_release(old);
        }
        scr_array_undeletable_error((double)(len - 1));
        return NULL;
      }
      ScrDyn *first = recv->v.arr.items[0];
      memmove(recv->v.arr.items, recv->v.arr.items + 1, (len - 1) * sizeof(ScrDyn *));
      if (recv->v.arr.presence) memmove(recv->v.arr.presence, recv->v.arr.presence + 1, len - 1);
      scr_dyn_arr_set_len(recv, len - 1);
      return first; /* ownership moves out */
    }
    if ((mid == DYN_M_unshift)) {
      /* Grow the backing store before shifting the old elements. The
       * appended placeholders are immortal, so overwriting them does not
       * abandon retained argument references. */
      for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(recv, scr_dyn_retain(scr_dyn_undefined()));
      if (len) memmove(recv->v.arr.items + argc, recv->v.arr.items, len * sizeof(ScrDyn *));
      for (size_t i = 0; i < argc; i++) {
        scr_dyn_region_store(recv, args[i]);
        recv->v.arr.items[i] = scr_dyn_retain(args[i]);
      }
      return scr_dyn_new_num((double)recv->v.arr.len);
    }
    if ((mid == DYN_M_splice)) {
      size_t start = splice_start;
      size_t removed = splice_removed;
      size_t inserted = argc > 2 ? argc - 2 : 0;
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = start; i < start + removed; i++)
        scr_dyn_arr_push(out, scr_dyn_retain(recv->v.arr.items[i]));
      size_t next_len = len - removed + inserted;
      if (next_len > recv->v.arr.cap) {
        size_t capacity = recv->v.arr.cap ? recv->v.arr.cap : 4;
        while (capacity < next_len) {
          if (capacity > SIZE_MAX / 2) scr_trap("scriptc: array capacity overflow\n");
          capacity *= 2;
        }
        ScrDyn **items = scr_mem_realloc(recv->v.arr.items, capacity * sizeof *items);
        if (!items) scr_trap("scriptc: out of memory\n");
        recv->v.arr.items = items;
        recv->v.arr.cap = capacity;
      }
      for (size_t i = start; i < start + removed; i++) scr_dyn_release(recv->v.arr.items[i]);
      size_t tail = len - start - removed;
      if (tail)
        memmove(recv->v.arr.items + start + inserted, recv->v.arr.items + start + removed, tail * sizeof(ScrDyn *));
      for (size_t i = 0; i < inserted; i++) {
        scr_dyn_region_store(recv, args[i + 2]);
        recv->v.arr.items[start + i] = scr_dyn_retain(args[i + 2]);
      }
      scr_dyn_arr_set_len(recv, next_len);
      return out;
    }
    if ((mid == DYN_M_slice)) {
      double startD = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      double endD = dyn_index_arg(args, argc, 1, (double)len, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      size_t start = dyn_rel_index(startD, len);
      size_t end = dyn_rel_index(endD, len);
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = start; i < end; i++) scr_dyn_arr_push(out, scr_dyn_retain(recv->v.arr.items[i]));
      return out;
    }
    if ((mid == DYN_M_at)) {
      double iD = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      double idx = iD < 0 ? (double)len + iD : iD;
      if (idx < 0 || idx >= (double)len) return scr_dyn_retain(scr_dyn_undefined());
      return scr_dyn_arr_at(recv, idx);
    }
    if ((mid == DYN_M_indexOf) || (mid == DYN_M_lastIndexOf) ||
        (mid == DYN_M_includes)) {
      if (len == 0) return (mid == DYN_M_includes) ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
      ScrDyn *needle = argc > 0 ? args[0] : scr_dyn_undefined();
      double from = (mid == DYN_M_lastIndexOf) ? (double)len - 1 : 0;
      if (argc > 1) {
        from = dyn_index_arg(args, argc, 1, 0, what);
        if (scr_exc_pending()) return NULL;
      }
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      if ((mid == DYN_M_lastIndexOf)) {
        double first = from < 0 ? (double)len + from : from;
        if (first >= (double)len) first = (double)len - 1;
        for (size_t i = first < 0 ? 0 : (size_t)first + 1; i > 0; i--) {
          if (scr_dyn_strict_eq(recv->v.arr.items[i - 1], needle)) return scr_dyn_new_num((double)(i - 1));
        }
        return scr_dyn_new_num(-1);
      }
      double first = from < 0 ? (double)len + from : from;
      if (first < 0) first = 0;
      for (size_t i = first >= (double)len ? len : (size_t)first; i < len; i++) {
        const ScrDyn *item = recv->v.arr.items[i];
        bool nan_match = (mid == DYN_M_includes) &&
          item->kind == SCR_DYN_NUM && needle->kind == SCR_DYN_NUM &&
          item->v.num != item->v.num && needle->v.num != needle->v.num;
        if (nan_match || scr_dyn_strict_eq(item, needle)) {
          return (mid == DYN_M_includes) ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)i);
        }
      }
      return (mid == DYN_M_includes) ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
    }
    if ((mid == DYN_M_forEach) || (mid == DYN_M_map) || (mid == DYN_M_filter) ||
        (mid == DYN_M_some) || (mid == DYN_M_every) || (mid == DYN_M_find) ||
        (mid == DYN_M_findIndex) || (mid == DYN_M_findLast) || (mid == DYN_M_findLastIndex) ||
        (mid == DYN_M_flatMap)) {
      /* Every callback runs with `this` bound to the thisArg, or undefined
       * when there is none. */
      scr_dyn_this_push_dyn(argc > 1 ? args[1] : scr_dyn_undefined());
      /* While the native loop is suspended in a callback, a checked
       * conversion of the receiver must not adopt it in place: the loop
       * keeps reading the dynamic payload. */
      scr_dyn_arr_iter_enter(recv);
      ScrDyn *result = dyn_arr_callback_method(recv, mid, args, argc, len, callback_recv);
      scr_dyn_arr_iter_leave();
      scr_dyn_this_pop();
      return result;
    }
    if ((mid == DYN_M_join)) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      /* The result is a JS string: count its UTF-16 units against Node's
       * maximum and fail with its catchable RangeError instead of growing
       * past the string capacity. */
      scr_jb_limit_units(&b);
      ScrStr *separator = argc > 0 && args[0]->kind != SCR_DYN_UNDEF
        ? scr_dyn_string_coerce_js(args[0]) : scr_str_new(",", 1);
      if (!separator) {
        /* The separator's coercion threw: release the builder and its unit
         * state, or repeated caught failures would exhaust the state stack
         * and disable later joins' length checks. */
        scr_jb_abandon(&b);
        return NULL;
      }
      size_t sep_units = scr_jb_utf16_units(separator->data, separator->len);
      /* An array with no elements at all evaluates no element coercion, so
       * the separators can be refused before the loop (a sparse array's
       * length can be enormous). When elements exist, the loop converts them
       * in order and an element's exception must win, as Node's does. */
      if (recv->v.arr.len == 0 && recv->v.arr.properties == NULL && len > 1 &&
          sep_units > SCR_STR_MAX_UNITS / (len - 1)) {
        scr_str_release(separator);
        scr_jb_abandon(&b);
        scr_jb_string_too_long();
        return NULL;
      }
      for (size_t i = 0; i < len; i++) {
        if (i > 0) scr_jb_write(&b, separator->data, separator->len);
        ScrDyn *e = scr_dyn_arr_at(recv, (double)i);
        if (e) {
          if (e->kind != SCR_DYN_UNDEF && e->kind != SCR_DYN_NULL) scr_dyn_display_buf(&b, e, true);
          scr_dyn_release(e);
        }
        if (!e || scr_exc_pending()) {
          /* The buffer's bytes live in a string allocation: discard it as one. */
          scr_str_release(scr_jb_finish(&b));
          scr_str_release(separator);
          return NULL;
        }
      }
      scr_str_release(separator);
      ScrStr *joined = scr_jb_finish(&b);
      ScrDyn *r = scr_dyn_new_str(joined); /* retains */
      scr_str_release(joined);
      return r;
    }
    if ((mid == DYN_M_concat)) {
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = 0; i < len; i++) {
        if (!dyn_arr_copy_item(out, recv, i, true)) { scr_dyn_release(out); return NULL; }
      }
      for (size_t a = 0; a < argc; a++) {
        ScrDyn *view = args[a]->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(args[a])
            ? scr_dyn_typed_ref_materialize(args[a]) : NULL;
        if (scr_exc_pending()) { scr_dyn_release(view); scr_dyn_release(out); return NULL; }
        const ScrDyn *source = view ? view : args[a];
        if (source->kind == SCR_DYN_ARR) {
          for (size_t i = 0; i < source->v.arr.len; i++) {
            if (!dyn_arr_copy_item(out, source, i, true)) { scr_dyn_release(view); scr_dyn_release(out); return NULL; }
          }
        } else {
          scr_dyn_arr_push(out, scr_dyn_retain(args[a]));
        }
        scr_dyn_release(view);
      }
      return out;
    }
    if ((mid == DYN_M_flat)) {
      double depth = dyn_index_arg(args, argc, 0, 1, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      ScrDyn *out = scr_dyn_new_arr();
      size_t visits = 0;
      if (!dyn_arr_flatten(out, recv, depth < 0 ? 0 : depth, &visits)) {
        scr_dyn_release(out);
        return NULL;
      }
      return out;
    }
    if ((mid == DYN_M_reverse)) {
      for (size_t i = 0; i < len / 2; i++) {
        ScrDyn *tmp = recv->v.arr.items[i];
        recv->v.arr.items[i] = recv->v.arr.items[len - 1 - i];
        recv->v.arr.items[len - 1 - i] = tmp;
      }
      return scr_dyn_retain(recv);
    }
    if ((mid == DYN_M_toReversed)) {
      ScrDyn *out = scr_dyn_new_arr();
      if (!dyn_arr_reversed_copy(out, recv)) { scr_dyn_release(out); return NULL; }
      return out;
    }
    if ((mid == DYN_M_with)) {
      double indexD = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      double index = indexD < 0 ? (double)len + indexD : indexD;
      if (index < 0 || index >= (double)len) {
        static const char message[] = "Invalid index";
        scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
        return NULL;
      }
      ScrDyn *replacement = argc > 1 ? args[1] : scr_dyn_undefined();
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = 0; i < len; i++) {
        if ((size_t)index == i) scr_dyn_arr_push(out, scr_dyn_retain(replacement));
        else if (!dyn_arr_copy_item(out, recv, i, false)) { scr_dyn_release(out); return NULL; }
      }
      return out;
    }
    if ((mid == DYN_M_toSpliced)) {
      double startD = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      size_t start = dyn_rel_index(startD, len);
      size_t delete_count = argc == 0 ? 0 : len - start;
      if (argc > 1) {
        double countD = dyn_index_arg(args, argc, 1, 0, what);
        if (scr_exc_pending()) return NULL;
        delete_count = countD <= 0 ? 0 : countD >= (double)delete_count ? delete_count : (size_t)countD;
      }
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = 0; i < start; i++) if (!dyn_arr_copy_item(out, recv, i, false)) { scr_dyn_release(out); return NULL; }
      for (size_t i = 2; i < argc; i++) scr_dyn_arr_push(out, scr_dyn_retain(args[i]));
      for (size_t i = start + delete_count; i < len; i++) if (!dyn_arr_copy_item(out, recv, i, false)) { scr_dyn_release(out); return NULL; }
      return out;
    }
    if ((mid == DYN_M_fill)) {
      double startD = dyn_index_arg(args, argc, 1, 0, what);
      if (scr_exc_pending()) return NULL;
      double endD = dyn_index_arg(args, argc, 2, (double)len, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      size_t start = dyn_rel_index(startD, len);
      size_t end = dyn_rel_index(endD, len);
      if (recv->v.arr.frozen && scr_array_frozen_error(8, len, (double)start, (double)end, 0)) return NULL;
      ScrDyn *fill = argc ? args[0] : scr_dyn_undefined();
      if (start < end) scr_dyn_region_store(recv, fill);
      for (size_t i = start; i < end; i++) {
        if (recv->non_extensible && !scr_dyn_arr_has_index(recv, i)) {
          static const char message[] = "Cannot add property, object is not extensible";
          scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
          return NULL;
        }
        ScrDyn *old = recv->v.arr.items[i];
        recv->v.arr.items[i] = scr_dyn_retain(fill);
        if (recv->v.arr.presence) recv->v.arr.presence[i] = 1;
        scr_dyn_release(old);
      }
      return scr_dyn_retain(recv);
    }
    if ((mid == DYN_M_copyWithin)) {
      double targetD = dyn_index_arg(args, argc, 0, 0, what);
      if (scr_exc_pending()) return NULL;
      double startD = dyn_index_arg(args, argc, 1, 0, what);
      if (scr_exc_pending()) return NULL;
      double endD = dyn_index_arg(args, argc, 2, (double)len, what);
      if (scr_exc_pending()) return NULL;
      if (!dyn_arr_length_unchanged(recv, len)) return NULL;
      size_t target = dyn_rel_index(targetD, len);
      size_t start = dyn_rel_index(startD, len);
      size_t end = dyn_rel_index(endD, len);
      size_t count = end > start ? end - start : 0;
      if (count > len - target) count = len - target;
      if (recv->v.arr.frozen && scr_array_frozen_error(9, len, (double)target, (double)start, (double)end))
        return NULL;
      if (start < target && target < start + count) {
        for (size_t i = count; i > 0; i--) {
          ScrDyn *old = recv->v.arr.items[target + i - 1];
          recv->v.arr.items[target + i - 1] = scr_dyn_retain(recv->v.arr.items[start + i - 1]);
          scr_dyn_release(old);
        }
      } else {
        for (size_t i = 0; i < count; i++) {
          ScrDyn *old = recv->v.arr.items[target + i];
          recv->v.arr.items[target + i] = scr_dyn_retain(recv->v.arr.items[start + i]);
          scr_dyn_release(old);
        }
      }
      return scr_dyn_retain(recv);
    }
    if ((mid == DYN_M_reduce) || (mid == DYN_M_reduceRight)) {
      if (!dyn_cb_check(args, argc)) return NULL;
      bool backward = (mid == DYN_M_reduceRight);
      ScrDyn *acc = argc > 1 ? scr_dyn_retain(args[1]) : NULL;
      ScrDyn *visible_recv = callback_recv ? callback_recv : recv;
      for (size_t step = 0; step < len; step++) {
        size_t i = backward ? len - 1 - step : step;
        /* reduce visits the indexes that are still present when their turn
         * comes: a callback that deletes one, or shortens the array past
         * it, takes it out of this pass. */
        if (i >= recv->v.arr.len || (recv->v.arr.presence && !recv->v.arr.presence[i])) continue;
        ScrDyn *item = scr_dyn_retain(recv->v.arr.items[i]);
        if (!acc) { acc = item; continue; }
        ScrDyn *index = scr_dyn_new_num((double)i);
        ScrDyn *call_args[] = { acc, item, index, visible_recv };
        ScrDyn *next = scr_dyn_call(args[0], call_args, 4, "callback");
        scr_dyn_release(index);
        scr_dyn_release(item);
        scr_dyn_release(acc);
        if (!next) return NULL;
        acc = next;
      }
      if (acc) return acc;
      static const char message[] = "Reduce of empty array with no initial value";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    if ((mid == DYN_M_sort)) {
      ScrDyn *cmp = argc > 0 ? args[0] : scr_dyn_undefined();
      if (cmp->kind != SCR_DYN_UNDEF && cmp->kind != SCR_DYN_FUNC) {
        /* V8 appends the received value's string image. */
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "The comparison function must be either a function or undefined: ");
        scr_dyn_display_buf(&b, cmp, false);
        scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
        return NULL;
      }
      if (len > 1 && !dyn_arr_sort(recv, cmp->kind == SCR_DYN_FUNC ? cmp : NULL)) return NULL;
      return scr_dyn_retain(recv);
    }
    if ((mid == DYN_M_toSorted)) {
      ScrDyn *cmp = argc > 0 ? args[0] : scr_dyn_undefined();
      if (cmp->kind != SCR_DYN_UNDEF && cmp->kind != SCR_DYN_FUNC) {
        static const char message[] = "The comparison function must be either a function or undefined";
        scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
        return NULL;
      }
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = 0; i < len; i++) if (!dyn_arr_copy_item(out, recv, i, false)) { scr_dyn_release(out); return NULL; }
      if (len > 1 && !dyn_arr_sort(out, cmp->kind == SCR_DYN_FUNC ? cmp : NULL)) {
        scr_dyn_release(out);
        return NULL;
      }
      return out;
    }
    if (dyn_arr_proto_unimpl(mid)) {
      dyn_throw_unsupported("Array", method);
      return NULL;
    }
    dyn_throw_not_fn(what);
    return NULL;
  }

  /* PROMISE receivers: the then/catch/finally reactions are native
   * reactions (scr_dyn_promise_then — microtask-exact ordering); every
   * other Promise.prototype name is `then`-adjacent sugar JS doesn't
   * have, so the not-a-function answer IS the JS answer. */
  if (recv->kind == SCR_DYN_PROMISE) {
#if defined(SCR_LIB) && !defined(SCR_HOST_LOOP)
    /* The async_free library archive carries no promise unit; a host-loop
     * library links it and answers then/catch/finally through it. */
    scr_trap("scriptc: promise dispatch is unavailable in library mode\n");
#else
    if ((mid == DYN_M_then)) {
      return scr_dyn_promise_then(recv->v.promise, argc >= 1 ? args[0] : NULL,
                                  argc >= 2 ? args[1] : NULL, NULL);
    }
    if ((mid == DYN_M_catch)) {
      return scr_dyn_promise_then(recv->v.promise, NULL, argc >= 1 ? args[0] : NULL, NULL);
    }
    if ((mid == DYN_M_finally)) {
      return scr_dyn_promise_then(recv->v.promise, NULL, NULL, argc >= 1 ? args[0] : NULL);
    }
#ifdef SCR_NODE_ISLANDS
    /* An island promise is an island object too: a method an island Promise
     * subclass adds (a request promise's `withResponse()`) is called in
     * Node with the promise as `this`. Only then, catch and finally are the
     * program's promise's own. */
    if (scr_ni_dyn_ops != NULL && scr_ni_dyn_ops->promise_get != NULL) {
      ScrDyn *member = NULL;
      if (scr_ni_dyn_ops->promise_get(recv, method, strlen(method), &member)) {
        if (member == NULL) return NULL; /* the read threw */
        if (!scr_dyn_is_callable(member)) {
          scr_dyn_release(member);
          dyn_throw_not_fn(what);
          return NULL;
        }
        scr_dyn_this_push_dyn(recv);
        ScrDyn *result = scr_dyn_call(member, args, argc, what);
        scr_dyn_this_pop();
        scr_dyn_release(member);
        return result;
      }
    }
#endif
    dyn_throw_not_fn(what);
    return NULL;
#endif
  }

  if (recv->kind == SCR_DYN_BYTES) {
    ScrBytes *bytes = recv->v.bytes;
    /* An own property of the view shadows the prototype's method. */
    ScrDyn *member = bytes->properties ? scr_bytes_named_get(recv, method, strlen(method)) : NULL;
    if (!member && scr_exc_pending()) return NULL;
    if (member) {
      ScrDyn *result = NULL;
      if (!scr_dyn_is_callable(member)) dyn_throw_not_fn(what);
      else {
        scr_dyn_this_push_dyn(recv);
        result = scr_dyn_call(member, args, argc, what);
        scr_dyn_this_pop();
      }
      scr_dyn_release(member);
      return result;
    }
    if (bytes->is_data_view) {
      static const char *const kinds[] = { "Uint8", "Int8", "Uint16", "Int16", "Uint32", "Int32", "Float32", "Float64", "BigUint64", "BigInt64", "Float16" };
      const bool get = !strncmp(method, "get", 3);
      const bool set = !strncmp(method, "set", 3);
      for (size_t kind = 0; (get || set) && kind < sizeof kinds / sizeof kinds[0]; kind++) {
        if (strcmp(method + 3, kinds[kind])) continue;
        double offset = 0;
        if (argc && !scr_dyn_number_coerce_js(args[0], &offset)) return NULL;
        /* ToIndex precedes value coercion; the view bounds check follows
         * it. Keep these stages distinct for observable valueOf calls. */
        offset = isnan(offset) ? 0 : trunc(offset);
        if (!(offset >= 0) || offset > 9007199254740991.0) {
          static const char message[] = "Offset is outside the bounds of the DataView";
          scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
          return NULL;
        }
        const bool le = argc > (get ? 1 : 2) && scr_dyn_truthy(args[get ? 1 : 2]);
        if (get) {
          if (kind == SCR_DV_BIGU64 || kind == SCR_DV_BIGI64) {
            ScrBigInt *value = scr_bigint_dataview_get(bytes, offset, kind == SCR_DV_BIGI64, le);
            if (scr_exc_pending()) return NULL;
            ScrDyn *result = scr_dyn_new_bigint(value);
            scr_bigint_release(value);
            return result;
          }
          double value = scr_dataview_get(bytes, offset, (ScrDataViewGet)kind, le);
          return scr_exc_pending() ? NULL : scr_dyn_new_num(value);
        }
        if (kind == SCR_DV_BIGU64 || kind == SCR_DV_BIGI64) {
          ScrBigInt *value = scr_dyn_bigint_coerce(argc > 1 ? args[1] : scr_dyn_undefined());
          if (scr_exc_pending()) return NULL;
          scr_bigint_dataview_set(bytes, offset, value, le);
          scr_bigint_release(value);
        } else {
          double value;
          if (!scr_dyn_number_coerce_js(argc > 1 ? args[1] : scr_dyn_undefined(), &value)) return NULL;
          scr_dataview_set(bytes, offset, value, (ScrDataViewGet)kind, le);
        }
        return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
      }
      /* The typed array methods below are not DataView's; it inherits
       * Object.prototype's. */
      if ((mid == DYN_M_toString) || (mid == DYN_M_toLocaleString)) {
        ScrStr *tag = scr_str_new("[object DataView]", 17);
        ScrDyn *out = scr_dyn_new_str(tag);
        scr_str_release(tag);
        return out;
      }
      if ((mid == DYN_M_valueOf)) return scr_dyn_retain(recv);
      dyn_throw_not_fn(what);
      return NULL;
    }
    bool handled;
    ScrDyn *answer = scr_dyn_bytes_method(recv, method, args, argc, &handled);
    if (handled) return answer;
    if (dyn_bytes_proto_real(mid)) {
      dyn_throw_unsupported(scr_bytes_elem_name(bytes->elem), method);
      return NULL;
    }
  }

  /* NUM/BOOL/BYTES-remainder: the name is no method of this kind — JS's
   * own answer. */
  dyn_throw_not_fn(what);
  return NULL;
}

static ScrDyn *dyn_array_method_value_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrStr *method = scr_box_get_ref(closure->caps[0]);
  ScrDyn *receiver = scr_dyn_this_get();
  ScrDyn *result;
  /* An array, or a live view of a native array, runs the method its own
   * dispatch has; other receivers take the generic array-like algorithms. */
  if (receiver->kind == SCR_DYN_ARR ||
      (receiver->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(receiver))) {
    result = scr_dyn_invoke(receiver, method->data, args, argc, method->data);
  } else {
    ScrDyn *pack = scr_dyn_new_arr();
    for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(pack, scr_dyn_retain(args[i]));
    result = scr_dyn_array_proto_call(receiver, method, pack);
    scr_dyn_release(pack);
  }
  scr_dyn_release(receiver);
  scr_str_release(method);
  return result;
}

static SCR_TL ScrDyn *dyn_builtin_methods;

static void dyn_builtin_methods_cleanup(void) {
  scr_dyn_release(dyn_builtin_methods);
  dyn_builtin_methods = NULL;
}

/* Whether `value` is a JavaScript object: only objects have a prototype
 * chain for Object.prototype.isPrototypeOf to walk. */
static bool dyn_is_object_value(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ: case SCR_DYN_ARR: case SCR_DYN_FUNC: case SCR_DYN_TYPED_REF:
  case SCR_DYN_HANDLE: case SCR_DYN_PROMISE: case SCR_DYN_PROXY: case SCR_DYN_BYTES:
    return true;
  default:
    return false;
  }
}

/* Function.prototype as a value: the anonymous function every function's
 * prototype chain links to, which answers undefined when called and carries
 * Node's empty name and length 0. One per thread, so identity comparisons
 * in a chain walk agree with every read of the same value. */
static SCR_TL ScrDyn *dyn_function_prototype_value;

static ScrDyn *dyn_function_prototype_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_undefined();
}

static void dyn_function_prototype_cleanup(void) {
  scr_dyn_release(dyn_function_prototype_value);
  dyn_function_prototype_value = NULL;
}

/* Object.getPrototypeOf's function arm (scr_json.c): this unit's
 * Function.prototype, installed at load so the edge answers the object the
 * program's Function.prototype read shares. */
__attribute__((constructor)) static void scr_dyn_install_function_proto_hook(void) {
  scr_dyn_function_proto_hook = scr_dyn_function_prototype;
}

ScrDyn *scr_dyn_function_prototype(void) {
  if (!dyn_function_prototype_value) {
    /* caps[0] is an internal side slot: scr_dyn_builtin_methods.c keeps
     * Function.prototype's call/apply/bind/toString values there, where no
     * property reflection reaches them. The prototype's thunk reads no
     * captures. */
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = NULL;
    dyn_function_prototype_value =
        scr_dyn_new_func(closure, dyn_function_prototype_call, 0, "()", "");
    scr_atexit(dyn_function_prototype_cleanup);
  }
  return scr_dyn_retain(dyn_function_prototype_value);
}

/* One link of Object.prototype.isPrototypeOf's walk. `builtin_tail` is set
 * when the rest of the chain holds only builtin prototypes this runtime
 * does not model as values — a native handle's class prototype, a promise's
 * or a bytes view's — and ends at Object.prototype. A function's link is
 * Function.prototype, which the runtime models as a value, so a walk that
 * compares it ends there. A Proxy answers its target's prototype unless its
 * handler traps getPrototypeOf, which is refused like the other traps the
 * runtime does not run. +1, or NULL with an exception. */
static ScrDyn *dyn_prototype_link(ScrDyn *value, bool *builtin_tail) {
  switch (value->kind) {
  case SCR_DYN_FUNC: {
    /* Object.setPrototypeOf may have replaced the function's [[Prototype]];
     * its property table carries the replacement, a null one included, and
     * the chain continues there. */
    ScrDyn *replaced = scr_dyn_function_prototype_override(value);
    if (scr_exc_pending()) return NULL;
    if (replaced) return replaced;
    ScrDyn *prototype = scr_dyn_function_prototype();
    bool self = value == prototype ||
                scr_closure_identity_equal(value->v.fn.clo, prototype->v.fn.clo);
    if (self) {
      /* Function.prototype's own link is Object.prototype. */
      scr_dyn_release(prototype);
      *builtin_tail = true;
      return NULL;
    }
    return prototype;
  }
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROMISE:
  case SCR_DYN_BYTES:
    *builtin_tail = true;
    return NULL;
  case SCR_DYN_PROXY: {
    /* A revoked Proxy has no handler: Node throws before any prototype
     * link is asked for. */
    if (value->v.proxy.handler == NULL) {
      scr_dyn_proxy_revoked("getPrototypeOf");
      return NULL;
    }
    ScrDyn *trap = scr_dyn_obj_read(value->v.proxy.handler, "getPrototypeOf", 14);
    bool none = !trap || trap->kind == SCR_DYN_UNDEF || trap->kind == SCR_DYN_NULL;
    scr_dyn_release(trap);
    if (scr_exc_pending()) return NULL;
    /* The read above runs the handler's own getter for the trap, which can
     * revoke the Proxy the walk is reading. Node validates the Proxy again
     * before it reads the target, so the walk reports the revocation
     * instead of reaching a target that is gone. */
    if (value->v.proxy.handler == NULL) {
      scr_dyn_proxy_revoked("getPrototypeOf");
      return NULL;
    }
    if (none) return scr_dyn_get_prototype_for_identity(value->v.proxy.target);
    scr_dyn_proxy_unsupported("getPrototypeOf traps");
    return NULL;
  }
  case SCR_DYN_TYPED_REF:
    /* A class instance is a live typed reference: its checked view carries
     * the instance's prototype links, while reflection on the reference
     * itself is refused. Walk the view's prototype. */
    if (value->v.typed_ref.type_key_len >= 7 &&
        memcmp(value->v.typed_ref.type_key, "object:", 7) == 0) {
      ScrDyn *view = scr_dyn_typed_ref_materialize(value);
      if (!view) return NULL;
      ScrDyn *next = scr_dyn_get_prototype_for_identity(view);
      scr_dyn_release(view);
      return next;
    }
    return scr_dyn_get_prototype_for_identity(value);
  default:
    return scr_dyn_get_prototype_for_identity(value);
  }
}

/* Object.prototype.isPrototypeOf: ToObject(this) throws for null and
 * undefined; a primitive argument answers false; every other argument's
 * prototype chain is walked and each link compared with the receiver by
 * identity. */
ScrDyn *scr_dyn_is_prototype_of(ScrDyn *receiver, ScrDyn *argument) {
  /* The argument check comes first, as the specification orders it: a
   * primitive argument answers false without converting `this`, so an
   * unbound `Object.prototype.isPrototypeOf()` answers false rather than
   * throwing. */
  if (!dyn_is_object_value(argument)) return scr_dyn_new_bool(false);
  if (receiver->kind == SCR_DYN_NULL || receiver->kind == SCR_DYN_UNDEF) {
    static const char message[] = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return NULL;
  }
  ScrDyn *object_prototype = scr_dyn_object_prototype();
  /* A chain that does not replace it ends at Object.prototype, which the
   * builtin tail adds. */
  bool tail_is_object_prototype = scr_dyn_strict_eq(receiver, object_prototype);
  scr_dyn_release(object_prototype);
  bool found = false;
  ScrDyn *current = scr_dyn_retain(argument);
  while (current) {
    bool builtin_tail = false;
    ScrDyn *next = dyn_prototype_link(current, &builtin_tail);
    if (scr_exc_pending()) {
      scr_dyn_release(next);
      scr_dyn_release(current);
      return NULL;
    }
    if (builtin_tail) {
      found = tail_is_object_prototype;
      scr_dyn_release(current);
      break;
    }
    bool end = next->kind == SCR_DYN_NULL || next->kind == SCR_DYN_UNDEF;
    if (!end && scr_dyn_strict_eq(next, receiver)) {
      found = true;
      scr_dyn_release(next);
      scr_dyn_release(current);
      break;
    }
    scr_dyn_release(current);
    if (end) {
      scr_dyn_release(next);
      break;
    }
    current = next;
  }
  return scr_dyn_new_bool(found);
}

/* The bool-returning entry a compiled `receiver.isPrototypeOf(value)` call
 * uses (the frontend's dyn.isPrototypeOf libCall). Borrows both args; the
 * core's answer is boolean by construction. */
bool scr_dyn_is_prototype_of_bool(ScrDyn *receiver, ScrDyn *argument) {
  ScrDyn *result = scr_dyn_is_prototype_of(receiver, argument);
  if (!result) return false;
  bool found = result->kind == SCR_DYN_BOOL && result->v.b;
  scr_dyn_release(result);
  return found;
}

static ScrDyn *dyn_builtin_method_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrStr *prototype = scr_box_get_ref(closure->caps[0]);
  ScrStr *method = scr_box_get_ref(closure->caps[1]);
  ScrDyn *receiver = scr_dyn_this_get();
  ScrDyn *result = NULL;
  if (!strcmp(prototype->data, "Object")) {
    ScrDyn *key = argc ? args[0] : scr_dyn_undefined();
    if (!strcmp(method->data, "toString")) {
      ScrStr *tag = scr_dyn_object_tag_of(receiver);
      if (tag) { result = scr_dyn_new_str(tag); scr_str_release(tag); }
    } else if (!strcmp(method->data, "hasOwnProperty")) {
      bool own = scr_dyn_has_own_computed(receiver, key);
      if (!scr_exc_pending()) result = scr_dyn_new_bool(own);
    } else if (!strcmp(method->data, "propertyIsEnumerable")) {
      bool enumerable = scr_dyn_property_is_enumerable_computed(receiver, key);
      if (!scr_exc_pending()) result = scr_dyn_new_bool(enumerable);
    } else if (!strcmp(method->data, "isPrototypeOf")) {
      /* Before the nullish-receiver check: a primitive argument answers
       * false without converting `this`, as the specification orders. */
      result = scr_dyn_is_prototype_of(receiver, key);
    } else if (receiver->kind == SCR_DYN_NULL || receiver->kind == SCR_DYN_UNDEF) {
      static const char message[] = "Cannot convert undefined or null to object";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    } else if (receiver->kind == SCR_DYN_OBJ || receiver->kind == SCR_DYN_ARR ||
        receiver->kind == SCR_DYN_FUNC || receiver->kind == SCR_DYN_HANDLE ||
        receiver->kind == SCR_DYN_TYPED_REF || receiver->kind == SCR_DYN_PROXY ||
        receiver->kind == SCR_DYN_PROMISE || receiver->kind == SCR_DYN_BYTES) result = scr_dyn_retain(receiver);
    else dyn_throw_unsupported("Object", method->data);
  } else {
    bool compatible = false;
    if (!strcmp(prototype->data, "String")) compatible = receiver->kind != SCR_DYN_UNDEF && receiver->kind != SCR_DYN_NULL;
    else if (!strcmp(prototype->data, "Number")) compatible = receiver->kind == SCR_DYN_NUM;
    else if (receiver->kind == SCR_DYN_HANDLE) {
      const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(receiver);
      compatible = !strcmp(ops->cls, prototype->data);
    }
    if (!compatible) {
      static const char message[] = "Builtin prototype method called on incompatible receiver";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    } else if (!strcmp(method->data, "toString") && receiver->kind == SCR_DYN_NUM) {
      ScrStr *value = scr_dyn_to_string_argument(receiver, argc ? args[0] : scr_dyn_undefined(), method);
      if (value) { result = scr_dyn_new_str(value); scr_str_release(value); }
    } else if (!strcmp(prototype->data, "String")) {
      bool strict = !strcmp(method->data, "toString") || !strcmp(method->data, "valueOf");
      if (strict && receiver->kind != SCR_DYN_STR) {
        static const char message[] = "String.prototype method requires a string receiver";
        scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      } else if (strict) result = scr_dyn_retain(receiver);
      else {
        ScrStr *text = scr_dyn_string_coerce_js(receiver);
        if (text) {
          ScrDyn *string = scr_dyn_new_str(text);
          scr_str_release(text);
          if (!strcmp(method->data, "slice")) result = scr_dyn_invoke(string, method->data, args, argc, method->data);
          else dyn_throw_unsupported("String", method->data);
          scr_dyn_release(string);
        }
      }
    } else result = scr_dyn_invoke(receiver, method->data, args, argc, method->data);
  }
  scr_dyn_release(receiver);
  scr_str_release(prototype);
  scr_str_release(method);
  return result;
}

ScrDyn *scr_dyn_builtin_method(const ScrStr *prototype, const ScrStr *method) {
  if (!dyn_builtin_methods) {
    dyn_builtin_methods = scr_dyn_new_obj_null_proto();
    scr_atexit(dyn_builtin_methods_cleanup);
  }
  ScrJsonBuf buffer;
  scr_jb_init(&buffer);
  scr_jb_puts(&buffer, prototype->data);
  scr_jb_putc(&buffer, '.');
  scr_jb_puts(&buffer, method->data);
  ScrStr *key = scr_jb_finish(&buffer);
  ScrDyn *value = scr_dyn_obj_get(dyn_builtin_methods, key->data, key->len);
  if (!value) {
    ScrClosure *closure = scr_closure_new(NULL, 2);
    closure->caps[0] = scr_box_new(SCR_BOX_STR);
    closure->caps[1] = scr_box_new(SCR_BOX_STR);
    scr_box_set_ref(closure->caps[0], scr_str_retain((ScrStr *)prototype));
    scr_box_set_ref(closure->caps[1], scr_str_retain((ScrStr *)method));
    size_t arity = (!strcmp(method->data, "set") || !strcmp(method->data, "substring") ||
      !strcmp(method->data, "slice") ||
      !strcmp(method->data, "replace") || !strcmp(method->data, "split")) ? 2 :
      (!strcmp(method->data, "get") || !strcmp(method->data, "add") || !strcmp(method->data, "has") ||
       !strcmp(method->data, "delete") || !strcmp(method->data, "forEach") || !strcmp(method->data, "startsWith") ||
       !strcmp(method->data, "endsWith") || !strcmp(method->data, "padStart") || !strcmp(method->data, "toJSON") ||
       !strcmp(method->data, "charCodeAt") || !strcmp(method->data, "hasOwnProperty") ||
       !strcmp(method->data, "propertyIsEnumerable") || !strcmp(method->data, "isPrototypeOf") ||
       (!strcmp(prototype->data, "Number") && !strcmp(method->data, "toString"))) ? 1 : 0;
    value = scr_dyn_new_func(closure, dyn_builtin_method_call, arity, "native:prototype", method->data);
    scr_dyn_obj_set(dyn_builtin_methods, key->data, key->len, value);
  }
  scr_str_release(key);
  return scr_dyn_retain(value);
}

/* ── Builtin constructors, inherited Object.prototype members and builtin
 * functions as dynamic values ──────────────────────────────────────────
 * This unit links only into programs that use them (the frontend marks
 * dyn.globalConstructor, dyn.builtinFunction and constant-key reads of the
 * inherited names), so programs that never read them keep their exact
 * executables.
 *
 * JavaScript reads `Object`, `Date`, `RegExp`, `Map`, `Set`, `Promise`,
 * `WeakMap` and `WeakSet` as interned functions, and the same functions
 * answer `.constructor` on the matching dynamic values, so
 * `o.constructor === Object` and `a.constructor === b.constructor` are
 * exact identity tests. `Object(v)` works through the stored value; calling
 * the others through it is fenced. SharedArrayBuffer, DataView,
 * BigInt64Array, BigUint64Array and Proxy are interned the same way;
 * calling one throws Node's "Constructor X requires 'new'" TypeError. */
/* String constants live in named arrays in their own section rather than
 * in the unit's merged string pool (the explicit section also keeps the
 * compiler from folding the unit's existing literals into them), so
 * programs that link this unit for other reasons keep their exact bytes. */
#if defined(__APPLE__)
#define SCR_DYN_COMPAT_STR __attribute__((section("__TEXT,__scr_dyn_compat")))
#elif defined(_WIN32)
#define SCR_DYN_COMPAT_STR
#else
#define SCR_DYN_COMPAT_STR __attribute__((section(".rodata.scr_dyn_compat")))
#endif
static const char dyn_s_error_tag[] SCR_DYN_COMPAT_STR = "[object Error]";
static const char dyn_s_domex_tag[] SCR_DYN_COMPAT_STR = "[object DOMException]";
static const char dyn_s0[] SCR_DYN_COMPAT_STR = "calling the %s constructor%s through a stored value is not supported yet";
static const char dyn_s1[] SCR_DYN_COMPAT_STR = "calling '%s' through a stored value is not supported yet";
static const char dyn_s3[] SCR_DYN_COMPAT_STR = "scriptc: invalid global constructor name\n";
static const char dyn_s4[] SCR_DYN_COMPAT_STR = "propertyIsEnumerable";
static const char dyn_s5[] SCR_DYN_COMPAT_STR = "ERR_INVALID_ARG_TYPE";
static const char dyn_s6[] SCR_DYN_COMPAT_STR = "native:constructor";
static const char dyn_s7[] SCR_DYN_COMPAT_STR = "process.nextTick";
static const char dyn_s8[] SCR_DYN_COMPAT_STR = " on a primitive";
static const char dyn_s9[] SCR_DYN_COMPAT_STR = "hasOwnProperty";
static const char dyn_s10[] SCR_DYN_COMPAT_STR = "native:builtin";
static const char dyn_s11[] SCR_DYN_COMPAT_STR = "queueMicrotask";
static const char dyn_s12[] SCR_DYN_COMPAT_STR = "clearImmediate";
static const char dyn_s13[] SCR_DYN_COMPAT_STR = "setImmediate";
static const char dyn_s14[] SCR_DYN_COMPAT_STR = "constructor";
static const char dyn_s15[] SCR_DYN_COMPAT_STR = "setInterval";
static const char dyn_s16[] SCR_DYN_COMPAT_STR = "setTimeout";
static const char dyn_s17[] SCR_DYN_COMPAT_STR = "callback";
static const char dyn_s18[] SCR_DYN_COMPAT_STR = "toString";
static const char dyn_s20[] SCR_DYN_COMPAT_STR = "Function";
static const char dyn_s21[] SCR_DYN_COMPAT_STR = "Promise";
static const char dyn_s22[] SCR_DYN_COMPAT_STR = "WeakMap";
static const char dyn_s23[] SCR_DYN_COMPAT_STR = "valueOf";
static const char dyn_s24[] SCR_DYN_COMPAT_STR = "WeakSet";
static const char dyn_s25[] SCR_DYN_COMPAT_STR = "RegExp";
static const char dyn_s26[] SCR_DYN_COMPAT_STR = "Object";
static const char dyn_s27[] SCR_DYN_COMPAT_STR = "SC2020";
static const char dyn_s28[] SCR_DYN_COMPAT_STR = "clear";
static const char dyn_s29[] SCR_DYN_COMPAT_STR = "Date";
static const char dyn_s30[] SCR_DYN_COMPAT_STR = "Map";
static const char dyn_s31[] SCR_DYN_COMPAT_STR = "Set";
static const char dyn_s32[] SCR_DYN_COMPAT_STR = "";
static const char dyn_s33[] SCR_DYN_COMPAT_STR = "constructing %s%s through a stored value is not supported yet";
static const char dyn_s34[] SCR_DYN_COMPAT_STR = " from a primitive";
static const char dyn_s35[] SCR_DYN_COMPAT_STR = "FinalizationRegistry";
static const char dyn_s36[] SCR_DYN_COMPAT_STR = "atob";
static const char dyn_s37[] SCR_DYN_COMPAT_STR = "btoa";
static const char dyn_s38[] SCR_DYN_COMPAT_STR = "structuredClone";
static const char dyn_s39[] SCR_DYN_COMPAT_STR = "The \"input\" argument must be specified";
static const char dyn_s40[] SCR_DYN_COMPAT_STR = "The \"The value argument must be specified\" argument must be specified";
static const char dyn_s41[] SCR_DYN_COMPAT_STR = "ERR_MISSING_ARGS";
static const char dyn_s42[] SCR_DYN_COMPAT_STR = "SharedArrayBuffer";
static const char dyn_s43[] SCR_DYN_COMPAT_STR = "DataView";
static const char dyn_s44[] SCR_DYN_COMPAT_STR = "BigInt64Array";
static const char dyn_s45[] SCR_DYN_COMPAT_STR = "BigUint64Array";
static const char dyn_s46[] SCR_DYN_COMPAT_STR = "Proxy";
static const char dyn_s47[] SCR_DYN_COMPAT_STR = "Constructor %s requires 'new'";
static const char dyn_s48[] SCR_DYN_COMPAT_STR = "isPrototypeOf";
static const char dyn_s49[] SCR_DYN_COMPAT_STR = "WeakRef";
static const char dyn_s50[] SCR_DYN_COMPAT_STR = "MessageChannel";
static const char dyn_s51[] SCR_DYN_COMPAT_STR = "Cannot call constructor without `new`";
static const char dyn_s52[] SCR_DYN_COMPAT_STR = "AbortController";
static const char dyn_s53[] SCR_DYN_COMPAT_STR = "Event";
static const char dyn_s54[] SCR_DYN_COMPAT_STR = "CustomEvent";
static const char dyn_s55[] SCR_DYN_COMPAT_STR = "EventTarget";
static const char dyn_s56[] SCR_DYN_COMPAT_STR = "DOMException";
static const char dyn_s57[] SCR_DYN_COMPAT_STR = "Class constructor %s cannot be invoked without 'new'";
static const char dyn_s58[] SCR_DYN_COMPAT_STR = "URLPattern";

static const char *const dyn_global_ctor_names[] = {
  dyn_s26, dyn_s29, dyn_s25, dyn_s30, dyn_s31, dyn_s21, dyn_s22, dyn_s24, dyn_s35,
  dyn_s42, dyn_s43, dyn_s44, dyn_s45, dyn_s46, dyn_s49, dyn_s50,
  dyn_s52, dyn_s53, dyn_s54, dyn_s55, dyn_s56, dyn_s58,
};
#define DYN_GLOBAL_CTORS (sizeof dyn_global_ctor_names / sizeof dyn_global_ctor_names[0])
/* Each constructor's own length, indexed like dyn_global_ctor_names. */
static const uint8_t dyn_global_ctor_lengths[DYN_GLOBAL_CTORS] = {1, 7, 2, 0, 0, 1, 0, 0, 1, 1, 1, 3, 3, 2, 1, 0, 0, 1, 1, 0, 0, 0};
/* The first of the constructors that only `new` builds
 * (SharedArrayBuffer onward): calling one throws Node's TypeError. */
#define DYN_GLOBAL_NEW_ONLY 9
static SCR_TL ScrDyn *dyn_global_ctors[DYN_GLOBAL_CTORS];
static SCR_TL bool dyn_global_ctors_registered;

static void dyn_global_ctors_cleanup(void) {
  for (size_t i = 0; i < DYN_GLOBAL_CTORS; i++) {
    scr_dyn_release(dyn_global_ctors[i]);
    dyn_global_ctors[i] = NULL;
  }
}

/* The units that build the instances two of these constructors make link
 * only into programs that use them: scr_worker_events.c for MessageChannel,
 * and the regex engine (scr_regex.c) for RegExp. A program that reads the
 * constructor value without building one therefore keeps its exact
 * executable, and a build that linked no such unit answers the refusal the
 * value always gave. */
extern ScrDyn *scr_worker_message_channel(void) __attribute__((weak));

/* MessageChannel lives in scr_worker_events.c, which only a worker build compiles. A program
 * without workers must not name the symbol at all: the header declares it non-weak, so merely
 * referencing it left the program with an undefined _scr_worker_message_channel at link time. */
#ifdef SCR_WORKERS
static ScrDyn *dyn_worker_channel(void) { return scr_worker_message_channel(); }
#else
static ScrDyn *dyn_worker_channel(void) { return NULL; }
#endif
/* The runtime-provided host classes whose constructors the runtime builds:
 * the abort unit (scr_fetch.c), the event-target unit, and the base error
 * unit's DOMException. */
extern ScrError *scr_domex_new(const ScrDyn *message, const ScrDyn *name_or_options)
    __attribute__((weak));
/* Mach-O refuses an undefined weak *reference* in an executable, so the
 * optional constructor units get weak definitions there: a program that
 * links none of them still links, and the units' strong definitions replace
 * them. The linked flags answer the capability tests the NULL checks give on
 * the other formats — a defined stub can no longer be told apart by its
 * address. */
#if defined(__APPLE__)
__attribute__((weak)) int scr_dyn_abort_unit_linked = 0;
__attribute__((weak)) int scr_dyn_event_target_unit_linked = 0;
__attribute__((weak)) ScrDyn *scr_fetch_abort_controller_new(void) { return NULL; }
__attribute__((weak)) ScrDyn *scr_event_target_new(void) { return NULL; }
__attribute__((weak)) ScrDyn *scr_event_new(ScrDyn *args) {
  (void)args;
  return NULL;
}
__attribute__((weak)) ScrDyn *scr_custom_event_new(ScrDyn *args) {
  (void)args;
  return NULL;
}
static bool dyn_abort_available(void) { return scr_dyn_abort_unit_linked != 0; }
static bool dyn_event_available(void) { return scr_dyn_event_target_unit_linked != 0; }
#else
extern ScrDyn *scr_fetch_abort_controller_new(void) __attribute__((weak));
extern ScrDyn *scr_event_target_new(void) __attribute__((weak));
extern ScrDyn *scr_event_new(ScrDyn *args) __attribute__((weak));
extern ScrDyn *scr_custom_event_new(ScrDyn *args) __attribute__((weak));
static bool dyn_abort_available(void) { return scr_fetch_abort_controller_new != NULL; }
static bool dyn_event_available(void) {
  return scr_event_new != NULL && scr_custom_event_new != NULL && scr_event_target_new != NULL;
}
#endif
#if defined(__APPLE__)
__attribute__((weak)) int scr_dyn_urlpattern_unit_linked = 0;
__attribute__((weak)) ScrDyn *scr_urlpattern_new(ScrDyn *input, ScrDyn *base_url,
                                                 ScrDyn *options) {
  (void)input;
  (void)base_url;
  (void)options;
  return NULL;
}
static bool dyn_urlpattern_available(void) { return scr_dyn_urlpattern_unit_linked != 0; }
#else
extern ScrDyn *scr_urlpattern_new(ScrDyn *input, ScrDyn *base_url, ScrDyn *options)
    __attribute__((weak));
static bool dyn_urlpattern_available(void) { return scr_urlpattern_new != NULL; }
#endif
/* Mach-O refuses an undefined weak *reference* in an executable, so the
 * regex entries get weak definitions there: a program that links no regex
 * unit still links, and the unit's strong definitions replace them. The
 * linked flag answers the capability test the NULL check gives on the other
 * formats — a defined stub can no longer be told apart by its address. */
#if defined(__APPLE__)
__attribute__((weak)) int scr_dyn_regex_unit_linked = 0;
__attribute__((weak)) ScrRegex *scr_regex_new_checked(const ScrDyn *pattern,
                                                      const ScrDyn *flags) {
  (void)pattern;
  (void)flags;
  return NULL;
}
__attribute__((weak)) ScrDyn *scr_dyn_native_regex(ScrRegex *value) {
  (void)value;
  return NULL;
}
__attribute__((weak)) bool scr_dyn_native_regex_is(const ScrDyn *value) {
  (void)value;
  return false;
}
__attribute__((weak)) void scr_regex_release(ScrRegex *value) { (void)value; }
static bool dyn_regex_available(void) { return scr_dyn_regex_unit_linked != 0; }
#else
extern ScrRegex *scr_regex_new_checked(const ScrDyn *pattern, const ScrDyn *flags)
    __attribute__((weak));
extern ScrDyn *scr_dyn_native_regex(ScrRegex *value) __attribute__((weak));
extern bool scr_dyn_native_regex_is(const ScrDyn *value) __attribute__((weak));
extern void scr_regex_release(ScrRegex *value) __attribute__((weak));
static bool dyn_regex_available(void) {
  return scr_regex_new_checked != NULL && scr_dyn_native_regex != NULL &&
         scr_dyn_native_regex_is != NULL && scr_regex_release != NULL;
}
#endif

/* `new RegExp(pattern, flags)` and `RegExp(pattern, flags)` through the
 * interned constructor: the same native engine the regex literals and the
 * direct `new` run, so invalid flags throw Node's SyntaxError here. The call
 * form answers `pattern` itself when it is a native RegExp and no flags were
 * passed (ECMA-262 22.2.3.1 step 2; a compiled program cannot replace the
 * `constructor` that step compares, since a write of that member is
 * refused); `new` always builds a copy. */
static ScrDyn *dyn_regex_construct(const ScrDyn *pattern, const ScrDyn *flags, bool identity) {
  if (!dyn_regex_available()) {
    char message[128];
    int length = snprintf(message, sizeof message, identity ? dyn_s0 : dyn_s33, dyn_s25, dyn_s32);
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, (size_t)length, dyn_s27);
    return NULL;
  }
  if (identity && flags->kind == SCR_DYN_UNDEF && scr_dyn_native_regex_is(pattern))
    return scr_dyn_retain((ScrDyn *)pattern);
  ScrRegex *regex = scr_regex_new_checked(pattern, flags);
  if (!regex) return NULL;
  ScrDyn *result = scr_dyn_native_regex(regex);
  scr_regex_release(regex);
  return result;
}

static ScrDyn *dyn_global_ctor_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  const char *name = closure->fn;
  for (size_t i = DYN_GLOBAL_NEW_ONLY; i < DYN_GLOBAL_CTORS; i++) {
    if (name != dyn_global_ctor_names[i]) continue;
    /* Node's host classes say it in their own words. */
    if (name == dyn_s50 || name == dyn_s58) {
      scr_throw_error_msg(SCR_ERR_TYPE, dyn_s51, sizeof dyn_s51 - 1);
      return NULL;
    }
    if (name == dyn_s52 || name == dyn_s53 || name == dyn_s54 || name == dyn_s55 ||
        name == dyn_s56) {
      char host_message[96];
      int host_length = snprintf(host_message, sizeof host_message, dyn_s57, name);
      scr_throw_error_msg(SCR_ERR_TYPE, host_message, (size_t)host_length);
      return NULL;
    }
    char message[64];
    int length = snprintf(message, sizeof message, dyn_s47, name);
    scr_throw_error_msg(SCR_ERR_TYPE, message, (size_t)length);
    return NULL;
  }
  if (name == dyn_s25)
    return dyn_regex_construct(argc ? args[0] : scr_dyn_undefined(),
                               argc > 1 ? args[1] : scr_dyn_undefined(), true);
  bool object = strcmp(name, dyn_s26) == 0;
  if (object) {
    const ScrDyn *value = argc ? args[0] : scr_dyn_undefined();
    if (value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL) return scr_dyn_new_obj();
    if (value->kind != SCR_DYN_NUM && value->kind != SCR_DYN_STR && value->kind != SCR_DYN_BOOL &&
        value->kind != SCR_DYN_BIGINT && value->kind != SCR_DYN_SYMBOL) {
      return scr_dyn_retain((ScrDyn *)value);
    }
  }
  char message[128];
  int length = snprintf(message, sizeof message, dyn_s0,
                        name, object ? dyn_s8 : dyn_s32);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, (size_t)length, dyn_s27);
  return NULL;
}

/* `new C(...args)` through a stored Object, Date, RegExp, Map, Set, WeakMap,
 * WeakSet, WeakRef, MessageChannel, AbortController, Event, CustomEvent,
 * EventTarget or DOMException builds what the `new` expression builds. The
 * other constructors, Object over a primitive (a wrapper object), and a
 * class whose implementing unit the program did not link, are fenced. */
/* The error a constructor the runtime has no build for raises. MessageChannel takes it when no
 * worker build supplied the channel, as it did before the branch stopped probing the symbol. */
static void dyn_unsupported_constructor(const char *name, ScrDyn **result) {
  char message[128];
  int length = snprintf(message, sizeof message, dyn_s33, name,
                        strcmp(name, dyn_s26) == 0 ? dyn_s34 : dyn_s32);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, (size_t)length, dyn_s27);
  *result = NULL;
}

/* The constructor families a dynamic `new` builds from another unit. NULL
 * until the compiler's main() emits the family's install call (defined
 * below); a program that never reaches one keeps the family's unit out of
 * the link. */
static ScrDynGlobalCtorFn scr_dyn_ctor_date_fn;
static ScrDynGlobalCtorFn scr_dyn_ctor_map_fn;
static ScrDynGlobalCtorFn scr_dyn_ctor_set_fn;
static ScrDynGlobalCtorFn scr_dyn_ctor_weakmap_fn;
static ScrDynGlobalCtorFn scr_dyn_ctor_weakset_fn;
static ScrDynGlobalCtorFn scr_dyn_ctor_weakref_fn;

static bool dyn_global_construct(const ScrDyn *callee, const ScrDyn *args, ScrDyn **result) {
  if (callee->kind != SCR_DYN_FUNC || callee->v.fn.thunk != dyn_global_ctor_call) return false;
  const char *name = callee->v.fn.clo->fn;
  ScrDyn *const *items = args->v.arr.items;
  size_t argc = args->v.arr.len;
  const ScrDyn *first = argc ? items[0] : scr_dyn_undefined();
  bool primitive = first->kind == SCR_DYN_NUM || first->kind == SCR_DYN_STR || first->kind == SCR_DYN_BOOL ||
                   first->kind == SCR_DYN_BIGINT || first->kind == SCR_DYN_SYMBOL;
  if (strcmp(name, dyn_s26) == 0 && !primitive) *result = dyn_global_ctor_call(callee->v.fn.clo, items, argc);
  else if (strcmp(name, dyn_s29) == 0) {
    if (scr_dyn_ctor_date_fn) *result = scr_dyn_ctor_date_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s25) == 0)
    *result = dyn_regex_construct(first, argc > 1 ? items[1] : scr_dyn_undefined(), false);
  else if (strcmp(name, dyn_s30) == 0) {
    if (scr_dyn_ctor_map_fn) *result = scr_dyn_ctor_map_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s31) == 0) {
    if (scr_dyn_ctor_set_fn) *result = scr_dyn_ctor_set_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s22) == 0) {
    if (scr_dyn_ctor_weakmap_fn) *result = scr_dyn_ctor_weakmap_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s24) == 0) {
    if (scr_dyn_ctor_weakset_fn) *result = scr_dyn_ctor_weakset_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s49) == 0) {
    if (scr_dyn_ctor_weakref_fn) *result = scr_dyn_ctor_weakref_fn(args, argc);
    else dyn_unsupported_constructor(name, result);
  }
  else if (strcmp(name, dyn_s50) == 0) {
    /* One construction: a probe call in the condition built a second channel, and the first
     * was never released. Without a worker build there is no channel, and the construction is
     * unsupported like any other the runtime has no build for. */
    ScrDyn *channel = dyn_worker_channel();
    if (channel != NULL) *result = channel;
    else dyn_unsupported_constructor(name, result);
  } else if (strcmp(name, dyn_s52) == 0 && dyn_abort_available()) {
    *result = scr_fetch_abort_controller_new();
  } else if (strcmp(name, dyn_s53) == 0 && dyn_event_available()) {
    *result = scr_event_new((ScrDyn *)args);
  } else if (strcmp(name, dyn_s54) == 0 && dyn_event_available()) {
    *result = scr_custom_event_new((ScrDyn *)args);
  } else if (strcmp(name, dyn_s55) == 0 && dyn_event_available()) {
    *result = scr_event_target_new();
  } else if (strcmp(name, dyn_s56) == 0 && scr_domex_new != NULL) {
    ScrError *error = scr_domex_new(first, argc > 1 ? items[1] : scr_dyn_undefined());
    if (error) {
      *result = scr_dyn_from_error(error);
      scr_error_release(error);
    }
  } else if (strcmp(name, dyn_s58) == 0 && dyn_urlpattern_available()) {
    ScrDyn *pattern = scr_urlpattern_new(argc > 0 ? items[0] : scr_dyn_undefined(),
                                         argc > 1 ? items[1] : scr_dyn_undefined(),
                                         argc > 2 ? items[2] : scr_dyn_undefined());
    if (pattern) *result = pattern;
  } else {
    dyn_unsupported_constructor(name, result);
  }
  return true;
}

static ScrDyn *dyn_global_ctor(const char *name) {
  for (size_t i = 0; i < DYN_GLOBAL_CTORS; i++) {
    if (dyn_global_ctor_names[i][0] != name[0] || strcmp(dyn_global_ctor_names[i], name) != 0) continue;
    if (!dyn_global_ctors_registered) {
      dyn_global_ctors_registered = true;
      scr_atexit(dyn_global_ctors_cleanup);
      scr_dyn_global_construct_fn = dyn_global_construct;
    }
    if (!dyn_global_ctors[i]) {
      dyn_global_ctors[i] = scr_dyn_new_func(scr_closure_new((void *)dyn_global_ctor_names[i], 0),
                                             dyn_global_ctor_call, dyn_global_ctor_lengths[i], dyn_s6,
                                             dyn_global_ctor_names[i]);
      /* `o.constructor.prototype` of a plain object is Object.prototype
       * (zod's isPlainObject). The other prototypes are not modeled. */
      if (i == 0) scr_dyn_fn_seed_prototype(dyn_global_ctors[i], scr_dyn_object_prototype());
    }
    return scr_dyn_retain(dyn_global_ctors[i]);
  }
  return NULL;
}

static ScrDyn *dyn_function_probe_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure; (void)args; (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The Function constructor: the value any ordinary function answers for
 * `.constructor` (scr_json.c keeps its singletons). */
static ScrDyn *dyn_function_constructor(void) {
  ScrDyn *probe = scr_dyn_new_func(scr_closure_new(NULL, 0), dyn_function_probe_call, 0, dyn_s10, dyn_s20);
  ScrDyn *ctor = scr_dyn_fn_get(probe, dyn_s14, 11);
  scr_dyn_release(probe);
  return ctor;
}

ScrDyn *scr_dyn_global_constructor(const ScrStr *name) {
  if (strcmp(name->data, dyn_s20) == 0) return dyn_function_constructor();
  ScrDyn *error = scr_dyn_error_constructor(name->data);
  if (error) return error;
  ScrDyn *ctor = dyn_global_ctor(name->data);
  if (!ctor) scr_trap(dyn_s3);
  return ctor;
}

/* The same lookup over a C string, answering NULL instead of trapping when
 * Node has no interned constructor of that name: a handle's `.constructor`
 * read asks for its class, and only the classes with an interned value
 * answer one (scr_json.c's scr_dyn_handle_key_get). */
ScrDyn *scr_dyn_global_constructor_opt(const char *name) {
  if (strcmp(name, dyn_s20) == 0) return dyn_function_constructor();
  ScrDyn *error = scr_dyn_error_constructor(name);
  if (error) return error;
  return dyn_global_ctor(name);
}

void scr_dyn_ctor_date_install(void) { scr_dyn_ctor_date_fn = scr_dyn_ctor_date_vtable(); }

void scr_dyn_ctor_collections_install(void) {
  ScrDynGlobalCtorFn fns[5];
  scr_dyn_ctor_collections_vtable(fns);
  scr_dyn_ctor_map_fn = fns[0];
  scr_dyn_ctor_set_fn = fns[1];
  scr_dyn_ctor_weakmap_fn = fns[2];
  scr_dyn_ctor_weakset_fn = fns[3];
  scr_dyn_ctor_weakref_fn = fns[4];
}

/* A value's `constructor` (a DataView's, a DOMException's) is answered through
 * this hook (scr_json.c) with the global's own interned value. A program that
 * never asks does not link this unit, and the read keeps its named refusal.
 * main() emits this call for every program that links the unit
 * (features.dynInvoke), where the startup constructor used to run. */
void scr_dyn_global_constructor_install(void) {
  scr_dyn_global_constructor_hook = scr_dyn_global_constructor;
  scr_dyn_global_constructor_opt_hook = scr_dyn_global_constructor_opt;
}

/* Object.prototype.toString's tag: errors answer "[object Error]" (the
 * shared tag walk in scr_json.c answers "[object Object]" for them). */
ScrStr *scr_dyn_object_tag_of(const ScrDyn *d) {
  if (d->kind == SCR_DYN_OBJ && scr_dyn_err_instanceof(d, 0)) {
    if (scr_dyn_err_instanceof(d, SCR_ERR_DOMEX))
      return scr_str_new(dyn_s_domex_tag, sizeof dyn_s_domex_tag - 1);
    return scr_str_new(dyn_s_error_tag, sizeof dyn_s_error_tag - 1);
  }
  return scr_dyn_object_tag(d);
}

/* Which Object.prototype members a value inherits when no nearer prototype
 * defines them: types with their own toString or valueOf keep theirs. */
enum { DYN_INHERIT_VALUE_OF = 1, DYN_INHERIT_TO_STRING = 2, DYN_INHERIT_OWN = 4, DYN_INHERIT_ALL = 7 };

static ScrDyn *dyn_inherited_from(const char *ctor, int methods, const ScrStr *key) {
  if (strcmp(key->data, dyn_s14) == 0) return ctor ? dyn_global_ctor(ctor) : NULL;
  bool applies = (strcmp(key->data, dyn_s23) == 0 && (methods & DYN_INHERIT_VALUE_OF)) ||
                 (strcmp(key->data, dyn_s18) == 0 && (methods & DYN_INHERIT_TO_STRING)) ||
                 ((strcmp(key->data, dyn_s9) == 0 || strcmp(key->data, dyn_s4) == 0 ||
                   strcmp(key->data, dyn_s48) == 0) &&
                  (methods & DYN_INHERIT_OWN));
  if (!applies) return NULL;
  ScrStr *prototype = scr_str_new(dyn_s26, 6);
  ScrDyn *method = scr_dyn_builtin_method(prototype, key);
  scr_str_release(prototype);
  return method;
}

/* The methods Array.prototype installs, in the order the prototype object
 * defines them. `arity` is the ECMAScript `length` of the function the name
 * holds. */
static const struct {
  const char *name;
  size_t arity;
} dyn_array_prototype_methods[] = {
  {"at", 1}, {"concat", 1}, {"copyWithin", 2}, {"fill", 1}, {"find", 1}, {"findIndex", 1},
  {"findLast", 1}, {"findLastIndex", 1}, {"lastIndexOf", 1}, {"pop", 0}, {"push", 1},
  {"reverse", 0}, {"shift", 0}, {"unshift", 1}, {"slice", 2}, {"sort", 1}, {"splice", 2},
  {"includes", 1}, {"indexOf", 1}, {"join", 1}, {"keys", 0}, {"entries", 0}, {"values", 0},
  {"forEach", 1}, {"filter", 1}, {"flat", 0}, {"flatMap", 1}, {"map", 1}, {"every", 1},
  {"some", 1}, {"reduce", 1}, {"reduceRight", 1}, {"toReversed", 0}, {"toSorted", 1},
  {"toSpliced", 2}, {"with", 2}, {"toLocaleString", 0}, {"toString", 0},
};

/* Whether `key` names one of the methods Array.prototype installs. */
static bool dyn_array_prototype_defines(const ScrStr *key) {
  for (size_t i = 0; i < sizeof dyn_array_prototype_methods / sizeof dyn_array_prototype_methods[0];
       i++) {
    const char *name = dyn_array_prototype_methods[i].name;
    if (strlen(name) == key->len && memcmp(name, key->data, key->len) == 0) return true;
  }
  return false;
}

/* The inherited member `key` of `d` when its own chain does not define it,
 * or NULL (the read's undefined stands). */
ScrDyn *scr_dyn_inherited_member(const ScrDyn *d, const ScrStr *key) {
  switch (d->kind) {
  case SCR_DYN_TYPED_REF: {
    ScrDyn *view = scr_dyn_typed_ref_materialize(d);
    ScrDyn *member = view && !scr_exc_pending() ? scr_dyn_inherited_member(view, key) : NULL;
    scr_dyn_release(view);
    return member;
  }
  case SCR_DYN_OBJ: {
    /* A plain object, or an Object.create chain ending in Object.prototype;
     * a member present anywhere on the chain (even as undefined) stands. */
    ScrDyn *object_prototype = scr_dyn_object_prototype();
    bool present = false;
    bool null_proto_tail = false;
    ScrDyn *held = NULL; /* a materialized prototype link, +1 */
    for (const ScrDyn *link = d; link;) {
      if (link->kind == SCR_DYN_OBJ) {
        if (link == object_prototype) break;
        if (scr_dyn_has_own(link, key)) {
          present = true;
          break;
        }
        if (!link->prototype) {
          null_proto_tail = link->null_proto;
          break;
        }
        link = link->prototype;
        continue;
      }
      if (link->kind == SCR_DYN_TYPED_REF) {
        /* A live typed reference used as a prototype (`Object.create(record)`,
         * `{ __proto__: instance }`): its checked view carries that value's
         * own properties and its own prototype link, so the walk continues
         * there instead of treating the link as the member. */
        ScrDyn *view = scr_dyn_typed_ref_materialize((ScrDyn *)link);
        if (!view) {
          present = true; /* the materialization's exception is pending */
          break;
        }
        ScrDyn *next = scr_dyn_get_prototype_for_identity(view);
        bool own = scr_dyn_has_own(view, key);
        null_proto_tail = view->null_proto;
        scr_dyn_release(view);
        if (scr_exc_pending()) {
          scr_dyn_release(next);
          present = true;
          break;
        }
        if (own) {
          scr_dyn_release(next);
          present = true;
          break;
        }
        scr_dyn_release(held);
        held = next;
        link = next;
        continue;
      }
      /* Another kind's link (a function, a native handle): unchanged. */
      present = true;
      break;
    }
    scr_dyn_release(held);
    scr_dyn_release(object_prototype);
    if (present || null_proto_tail) return NULL;
    /* Errors keep Error.prototype.toString and their constructor values. */
    if (scr_dyn_err_instanceof(d, 0)) return dyn_inherited_from(NULL, DYN_INHERIT_VALUE_OF | DYN_INHERIT_OWN, key);
    return dyn_inherited_from(dyn_s26, DYN_INHERIT_ALL, key);
  }
  case SCR_DYN_ARR:
    /* Array.prototype answers constructor itself. */
    if (d->null_proto || d->prototype || scr_dyn_has_own(d, key)) return NULL;
    /* An array literal's implicit prototype is the object Array.prototype
     * installs its methods on, so reading `[].slice` answers the function
     * `Array.prototype.slice` reads as. The read that reached here already
     * went through that prototype, so a name it carries — a program's own
     * definition, a getter included — has already run once with the array
     * as its receiver: the undefined read stands instead of a second read
     * running the getter again. Otherwise the table installs on first use,
     * exactly as a read of Array.prototype does. */
    if (dyn_array_prototype_defines(key)) {
      if (scr_dyn_array_prototype_owns(key)) return NULL;
      ScrDyn *prototype = scr_dyn_array_prototype();
      scr_dyn_release(prototype);
      return scr_dyn_arr_named_get(d, key);
    }
    return dyn_inherited_from(NULL, DYN_INHERIT_VALUE_OF | DYN_INHERIT_OWN, key);
  case SCR_DYN_FUNC:
    /* Function.prototype defines toString and answers constructor itself. */
    if (scr_dyn_has_own(d, key)) return NULL;
    return dyn_inherited_from(NULL, DYN_INHERIT_VALUE_OF | DYN_INHERIT_OWN, key);
  case SCR_DYN_PROMISE:
    return dyn_inherited_from(dyn_s21, DYN_INHERIT_ALL, key);
  case SCR_DYN_HANDLE:
    switch (d->v.handle.tag) {
    case SCR_DYNH_DATE: return dyn_inherited_from(dyn_s29, DYN_INHERIT_OWN, key);
    case SCR_DYNH_REGEXP: return dyn_inherited_from(dyn_s25, DYN_INHERIT_VALUE_OF | DYN_INHERIT_OWN, key);
    case SCR_DYNH_MAP: return dyn_inherited_from(dyn_s30, DYN_INHERIT_ALL, key);
    case SCR_DYNH_SET: return dyn_inherited_from(dyn_s31, DYN_INHERIT_ALL, key);
    case SCR_DYNH_WEAK_MAP: return dyn_inherited_from(dyn_s22, DYN_INHERIT_ALL, key);
    case SCR_DYNH_WEAK_SET: return dyn_inherited_from(dyn_s24, DYN_INHERIT_ALL, key);
    default: return NULL;
    }
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BOOL:
  case SCR_DYN_BIGINT:
  case SCR_DYN_SYMBOL:
    /* A primitive's wrapper object inherits Object.prototype's own methods
     * (ToObject on the receiver), so `(1).isPrototypeOf({})` answers false
     * rather than "is not a function". The wrapper's own toString and
     * valueOf come from the wrapper prototypes, which the primitive
     * lowerings answer. */
    return dyn_inherited_from(NULL, DYN_INHERIT_OWN, key);
  default:
    return NULL;
  }
}

/* Object.prototype's own constructor and shared methods, read on the
 * prototype itself (`const { hasOwnProperty } = Object.prototype`, the
 * `proto.constructor` of an isPlainObject check): the member, or NULL when
 * `d` is another value and the ordinary read applies. */
ScrDyn *scr_dyn_object_prototype_member(const ScrDyn *d, const ScrStr *key) {
  ScrDyn *object_prototype = scr_dyn_object_prototype();
  bool prototype = d == object_prototype;
  scr_dyn_release(object_prototype);
  return prototype ? dyn_inherited_from(dyn_s26, DYN_INHERIT_ALL, key) : NULL;
}

/* A constant-key read of constructor/valueOf/toString/hasOwnProperty/
 * propertyIsEnumerable/isPrototypeOf: `read` is the ordinary read's +1
 * result (NULL when it threw). Takes it; answers the inherited member in
 * place of an undefined read, the read otherwise. */
ScrDyn *scr_dyn_inherited_read(const ScrDyn *d, const ScrStr *key, ScrDyn *read) {
  if (!read || read->kind != SCR_DYN_UNDEF) return read;
  ScrDyn *member = scr_dyn_inherited_member(d, key);
  if (scr_exc_pending()) {
    scr_dyn_release(member);
    scr_dyn_release(read);
    return NULL;
  }
  if (!member) return read;
  scr_dyn_release(read);
  return member;
}

/* Program startup: scr_json.c answers a program's computed read of an
 * inherited name (and a trap-less Proxy's forwarded Get) through this
 * table. A program that creates a native Proxy links this unit (dynInvoke),
 * so the table is in place before %main; a program without the unit keeps
 * the undefined read the base unit answers. */
__attribute__((constructor)) static void dyn_inherited_member_hook_install(void) {
  scr_dyn_inherited_member_hook = scr_dyn_inherited_member;
}

/* Builtin global functions stored in JavaScript (the `var nextTick = typeof
 * setImmediate === "function" ? setImmediate : setTimeout` probe): one
 * interned function per name, so typeof answers "function" and `===` is
 * identity. Calls run the timer and tick APIs with Node's argument
 * contract — a function callback (else ERR_INVALID_ARG_TYPE), the delay
 * through ToNumber, the remaining arguments passed to the callback — and
 * timer functions answer the numeric handles the direct calls answer,
 * which the clear functions accept. */
static SCR_TL ScrDyn *dyn_builtin_fns;

static void dyn_builtin_fns_cleanup(void) {
  scr_dyn_release(dyn_builtin_fns);
  dyn_builtin_fns = NULL;
}

/* Library builds have no event loop (a library that schedules timers is
 * refused at SC4005 before emission), so the calls that schedule are left
 * out of them. */
#ifndef SCR_LIB
static bool dyn_builtin_fn_callback(ScrDyn *const *args, size_t argc) {
  if (argc > 0 && args[0]->kind == SCR_DYN_FUNC) return true;
  static const char message[] = "The \"callback\" argument must be of type function.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, dyn_s5);
  return false;
}

static void dyn_builtin_fn_fire(ScrClosure *c) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(c->caps[0]);
  ScrDyn *args = (ScrDyn *)scr_box_get_ref(c->caps[1]);
  ScrDyn *r = scr_dyn_call(fn, args->v.arr.items, args->v.arr.len, dyn_s17);
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
  scr_dyn_release(args);
}

/* The closure that calls args[0] with args[first..] when the loop runs it. */
static ScrClosure *dyn_builtin_fn_deferred(ScrDyn *const *args, size_t argc, size_t first) {
  ScrDyn *rest = scr_dyn_new_arr();
  for (size_t i = first; i < argc; i++) scr_dyn_arr_push(rest, scr_dyn_retain(args[i]));
  ScrClosure *c = scr_closure_new((void *)dyn_builtin_fn_fire, 2);
  c->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[0], scr_dyn_retain(args[0]));
  c->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[1], rest); /* moves */
  return c;
}

#endif

/* atob, btoa and structuredClone as values: the calls the direct
 * spellings make, with Node's error for a missing argument. NULL with the
 * exception pending, or the result (+1); `*handled` reports whether `name`
 * is one of them. */
static ScrDyn *dyn_builtin_data_fn_call(const ScrStr *name, ScrDyn *const *args, size_t argc, bool *handled) {
  bool atob = strcmp(name->data, dyn_s36) == 0, btoa = strcmp(name->data, dyn_s37) == 0;
  bool clone = strcmp(name->data, dyn_s38) == 0;
  *handled = atob || btoa || clone;
  if (!*handled) return NULL;
  if (argc == 0) {
    const char *message = clone ? dyn_s40 : dyn_s39;
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, strlen(message), dyn_s41);
    return NULL;
  }
  if (clone) return scr_structured_clone(args[0], argc > 1 ? args[1] : scr_dyn_undefined());
  ScrStr *text = atob ? scr_atob(args[0]) : scr_btoa(args[0]);
  if (!text) return NULL;
  ScrDyn *result = scr_dyn_new_str(text); /* retains */
  scr_str_release(text);
  return result;
}

static ScrDyn *dyn_builtin_fn_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  {
    ScrStr *name = scr_box_get_ref(clo->caps[0]);
    bool handled;
    ScrDyn *result = dyn_builtin_data_fn_call(name, args, argc, &handled);
    scr_str_release(name);
    if (handled) return result;
  }
#ifdef SCR_LIB
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "Builtin timer functions require an executable event loop";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC4005");
  return NULL;
#else
  ScrStr *name = scr_box_get_ref(clo->caps[0]);
  ScrDyn *result = NULL;
  bool timeout = strcmp(name->data, dyn_s16) == 0;
  if (timeout || strcmp(name->data, dyn_s15) == 0) {
    /* Node validates the callback, then its Timeout constructor takes an
     * undefined delay as the default 1ms, converts another as `after *= 1`
     * does (a BigInt throws its TypeError) and warns when it sets the
     * delay to 1. */
    if (dyn_builtin_fn_callback(args, argc)) {
      double ms = NAN;
      bool converted = true;
      if (argc >= 2 && args[1]->kind != SCR_DYN_UNDEF) {
        ScrDyn *one = scr_dyn_new_num(1);
        ScrStr *times = scr_str_new("*", 1);
        ScrDyn *product = scr_dyn_arithmetic(args[1], one, times);
        scr_str_release(times);
        scr_dyn_release(one);
        converted = product != NULL;
        if (product) {
          ms = scr_timer_user_delay(product->v.num, timeout ? 0 : 1);
          scr_dyn_release(product);
        }
      }
      if (converted) {
        ScrClosure *c = dyn_builtin_fn_deferred(args, argc, 2);
        result = scr_dyn_new_num(timeout ? scr_set_timeout_handle(c, ms) : scr_set_interval(c, ms));
      }
    }
  } else if (strcmp(name->data, dyn_s13) == 0) {
    if (dyn_builtin_fn_callback(args, argc))
      result = scr_dyn_new_num(scr_set_immediate(dyn_builtin_fn_deferred(args, argc, 1)));
  } else if (strcmp(name->data, dyn_s7) == 0) {
    if (dyn_builtin_fn_callback(args, argc)) {
      scr_next_tick(dyn_builtin_fn_deferred(args, argc, 1));
      result = scr_dyn_retain(scr_dyn_undefined());
    }
  } else if (strcmp(name->data, dyn_s11) == 0) {
    if (dyn_builtin_fn_callback(args, argc)) {
      scr_queue_microtask_dyn(args[0]);
      result = scr_dyn_retain(scr_dyn_undefined());
    }
  } else if (strncmp(name->data, dyn_s28, 5) == 0) {
    /* Node ignores anything that is not a live handle. */
    if (argc > 0 && args[0]->kind == SCR_DYN_NUM) {
      if (strcmp(name->data, dyn_s12) == 0) scr_clear_immediate(args[0]->v.num);
      else scr_clear_interval(args[0]->v.num);
    }
    result = scr_dyn_retain(scr_dyn_undefined());
  } else {
    char message[160];
    int length = snprintf(message, sizeof message, dyn_s1, name->data);
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, (size_t)length, dyn_s27);
  }
  scr_str_release(name);
  return result;
#endif
}

ScrDyn *scr_dyn_builtin_function(const ScrStr *name) {
  if (!dyn_builtin_fns) {
    dyn_builtin_fns = scr_dyn_new_obj_null_proto();
    scr_atexit(dyn_builtin_fns_cleanup);
  }
  ScrDyn *value = scr_dyn_obj_get(dyn_builtin_fns, name->data, name->len);
  if (!value) {
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new(SCR_BOX_STR);
    scr_box_set_ref(closure->caps[0], scr_str_retain((ScrStr *)name));
    const char *dot = memchr(name->data, '.', name->len);
    bool two = strcmp(name->data, dyn_s16) == 0 || strcmp(name->data, dyn_s15) == 0 ||
               strcmp(name->data, dyn_s38) == 0;
    value = scr_dyn_new_func(closure, dyn_builtin_fn_call, two ? 2 : 1, dyn_s10, dot ? dot + 1 : name->data);
    scr_dyn_obj_set(dyn_builtin_fns, name->data, name->len, value); /* the table owns it */
  }
  return scr_dyn_retain(value);
}

/* An own data property of a namespace object. Attribute bits: 1 writable,
 * 2 enumerable, 4 configurable. */
static void dyn_namespace_put(ScrDyn *object, ScrDyn *key, ScrDyn *value, unsigned attributes) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_retain(value));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool((attributes & 1) != 0));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool((attributes & 2) != 0));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool((attributes & 4) != 0));
  scr_dyn_release(scr_dyn_define_property(object, key, descriptor));
  scr_dyn_release(descriptor);
}

ScrDyn *scr_dyn_namespace_new(const ScrStr *tag, ScrDyn *tag_key) {
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *value = scr_dyn_new_str((ScrStr *)tag);
  dyn_namespace_put(object, tag_key, value, 4);
  scr_dyn_release(value);
  return object;
}

void scr_dyn_namespace_define(ScrDyn *object, const ScrStr *key, ScrDyn *value, double attributes,
                              double length) {
  if (length >= 0 && value->kind == SCR_DYN_FUNC) value->v.fn.arity = (uint32_t)length;
  ScrDyn *name = scr_dyn_new_str((ScrStr *)key);
  dyn_namespace_put(object, name, value, (unsigned)attributes);
  scr_dyn_release(name);
  if (length >= 0) scr_dyn_fence_member(object, key);
}

ScrDyn *scr_dyn_array_prototype(void) {
  static SCR_TL bool initialized;
  ScrDyn *prototype = scr_dyn_array_prototype_base();
  if (initialized) return prototype;
  initialized = true;
  for (size_t i = 0; i < sizeof dyn_array_prototype_methods / sizeof dyn_array_prototype_methods[0];
       i++) {
    ScrStr *name = scr_str_new(dyn_array_prototype_methods[i].name,
                               strlen(dyn_array_prototype_methods[i].name));
    /* A name the program already installed on Array.prototype keeps the
     * program's descriptor. A JavaScript prototype carries its methods
     * before the program runs, so a program's definition replaces one; the
     * lazily installed table must not replace the program's definition. */
    if (scr_dyn_has_own(prototype, name)) {
      scr_str_release(name);
      continue;
    }
    ScrDyn *method;
    if (!strcmp(dyn_array_prototype_methods[i].name, "values"))
      method = scr_dyn_array_values_function();
    else {
      ScrClosure *closure = scr_closure_new(NULL, 1);
      closure->caps[0] = scr_box_new(SCR_BOX_STR);
      scr_box_set_ref(closure->caps[0], scr_str_retain(name));
      method = scr_dyn_new_func(closure, dyn_array_method_value_call,
        dyn_array_prototype_methods[i].arity, "native:Array.prototype",
        dyn_array_prototype_methods[i].name);
    }
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_dyn_obj_set(descriptor, "value", 5, method);
    scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(true));
    scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
    ScrDyn *key = scr_dyn_new_str(name);
    ScrDyn *defined = scr_dyn_define_property(prototype, key, descriptor);
    scr_dyn_release(defined);
    scr_dyn_release(key);
    scr_dyn_release(descriptor);
    scr_str_release(name);
  }
  return prototype;
}

/* Whether Type(value) is not Object. */
static bool dyn_define_props_primitive(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_UNDEF: case SCR_DYN_NULL: case SCR_DYN_BOOL: case SCR_DYN_NUM:
  case SCR_DYN_STR: case SCR_DYN_BIGINT: case SCR_DYN_SYMBOL:
    return true;
  default:
    return false;
  }
}

/* Object.defineProperties' read-and-convert half (ObjectDefineProperties
 * steps 1 to 4): ToObject of the Properties argument, then every own
 * enumerable property of it, string keys in own-key order and then symbols,
 * is read ([[Get]], through a getter on the map) and converted
 * (ToPropertyDescriptor) before any property is defined, so a later invalid
 * descriptor leaves the target untouched.
 *
 * The map is any object the checked-dynamic tier holds: an untyped object,
 * a typed record, class instance or array held by reference (its view,
 * materialized once so a getter on it runs once), an array, a function
 * (its property table). undefined and null throw ToObject's TypeError; a
 * number, boolean, bigint or symbol has no own properties; a string's
 * characters are its own properties, and none is a descriptor. A handle
 * (a Map, a Date), a promise, a proxy, a typed array or a Buffer as the map
 * is refused by name.
 *
 * `read_any` (scr_dyn_descriptor_snapshot) admits a descriptor built by an
 * expression; NULL keeps the plain-object rule and its TypeError, where a
 * typed record held by reference is read through its view as
 * scr_dyn_define_property reads it. `read_this` is the `this` value of the
 * map's [[Get]]: the map itself, except that a function's table is only the
 * enumeration source, so its getters still observe the function. Returns an
 * array of [key, descriptor] pairs (+1), or NULL with the exception
 * pending. */
static ScrDyn *dyn_define_props_pending(ScrDyn *descs, ScrDyn *read_this,
                                        ScrDyn *(*read_any)(const ScrDyn *descriptor)) {
  if (descs->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(descs);
    if (scr_exc_pending()) {
      scr_dyn_release(view);
      return NULL;
    }
    ScrDyn *pending = dyn_define_props_pending(view, view, read_any);
    scr_dyn_release(view);
    return pending;
  }
  if (descs->kind == SCR_DYN_FUNC) {
    /* A function's own enumerable properties are those of its table; its
     * name, length and prototype are not enumerable. The function, not the
     * table, is the map a getter on it observes. */
    ScrDyn *table = scr_dyn_function_properties_existing(descs);
    if (!table) return scr_exc_pending() ? NULL : scr_dyn_new_arr();
    ScrDyn *pending = dyn_define_props_pending(table, descs, read_any);
    scr_dyn_release(table);
    return pending;
  }
  if (descs->kind == SCR_DYN_HANDLE || descs->kind == SCR_DYN_PROMISE || descs->kind == SCR_DYN_PROXY ||
      descs->kind == SCR_DYN_BYTES) {
    static const char message[] = "Object.defineProperties with this value as the property map is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return NULL;
  }
  bool primitive = dyn_define_props_primitive(descs);
  /* undefined and null throw here: "Cannot convert undefined or null to object". */
  ScrDyn *keys = scr_dyn_get_own_property_names(descs);
  if (!keys) return NULL;
  if (!primitive) {
    ScrDyn *symbols = scr_dyn_get_own_property_symbols(descs);
    if (!symbols) {
      scr_dyn_release(keys);
      return NULL;
    }
    for (size_t i = 0; i < symbols->v.arr.len; i++)
      scr_dyn_arr_push(keys, scr_dyn_retain(symbols->v.arr.items[i]));
    scr_dyn_release(symbols);
  }
  ScrDyn *pending = scr_dyn_new_arr();
  static const char *const names[] = {"enumerable", "configurable", "value", "writable", "get", "set"};
  static const size_t lengths[] = {10, 12, 5, 8, 3, 3};
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    ScrDyn *key = keys->v.arr.items[i];
    ScrDyn *descriptor;
    if (primitive) {
      /* Only a string has own keys: its characters, then `length`, which
       * is not enumerable. */
      if (descs->kind != SCR_DYN_STR || i + 1 == keys->v.arr.len) continue;
      descriptor = scr_dyn_string_index_get(descs, (double)i);
    } else {
      if (!scr_dyn_property_is_enumerable_computed(descs, key)) {
        if (scr_exc_pending()) goto fail;
        continue;
      }
      descriptor = scr_dyn_reflect_get(descs, key, read_this);
    }
    if (!descriptor) goto fail;
    if (read_any) {
      ScrDyn *snapshot = read_any(descriptor);
      scr_dyn_release(descriptor);
      if (!snapshot) goto fail;
      descriptor = snapshot;
    } else if (descriptor->kind == SCR_DYN_TYPED_REF) {
      ScrDyn *view = scr_dyn_typed_ref_materialize(descriptor);
      scr_dyn_release(descriptor);
      if (scr_exc_pending()) {
        scr_dyn_release(view);
        goto fail;
      }
      descriptor = view;
    }
    if (descriptor->kind != SCR_DYN_OBJ) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "Property description must be an object: ");
      scr_dyn_display_buf(&b, descriptor, false);
      scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
      scr_dyn_release(descriptor);
      goto fail;
    }
    ScrDyn *snapshot = scr_dyn_new_obj();
    for (size_t field = 0; field < 6; field++) {
      if (!scr_dyn_obj_get(descriptor, names[field], lengths[field])) continue;
      ScrDyn *value = scr_dyn_obj_read(descriptor, names[field], lengths[field]);
      if (!value) {
        scr_dyn_release(snapshot);
        scr_dyn_release(descriptor);
        goto fail;
      }
      scr_dyn_obj_set(snapshot, names[field], lengths[field], value);
    }
    scr_dyn_release(descriptor);
    ScrDyn *get = scr_dyn_obj_get(snapshot, "get", 3);
    ScrDyn *set = scr_dyn_obj_get(snapshot, "set", 3);
    if ((get || set) && (scr_dyn_obj_get(snapshot, "value", 5) ||
                         scr_dyn_obj_get(snapshot, "writable", 8))) {
      static const char msg[] = "Invalid property descriptor. Cannot both specify accessors and a value or writable attribute";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      scr_dyn_release(snapshot);
      goto fail;
    }
    if ((get && get->kind != SCR_DYN_UNDEF && get->kind != SCR_DYN_FUNC) ||
        (set && set->kind != SCR_DYN_UNDEF && set->kind != SCR_DYN_FUNC)) {
      static const char msg[] = "Getter and setter must be functions";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      scr_dyn_release(snapshot);
      goto fail;
    }
    ScrDyn *pair = scr_dyn_new_arr();
    scr_dyn_arr_push(pair, scr_dyn_retain(key));
    scr_dyn_arr_push(pair, snapshot);
    scr_dyn_arr_push(pending, pair);
  }
  scr_dyn_release(keys);
  return pending;
fail:
  scr_dyn_release(keys);
  scr_dyn_release(pending);
  return NULL;
}

ScrDyn *scr_dyn_define_props_pending(ScrDyn *descs, ScrDyn *(*read_any)(const ScrDyn *descriptor)) {
  return dyn_define_props_pending(descs, descs, read_any);
}

/* Object.defineProperties over dyn values (see scr_runtime.h): the
 * descriptors are read as above, then each is defined through
 * scr_dyn_define_property, in key order. That function decides which
 * objects take a definition and how (an untyped object, a function's or an
 * array's property table, a typed value held by reference through its
 * view, a handle's table), so this one has no receiver test of its own
 * beyond the spec's: a primitive target is Node's TypeError. With a
 * `read_any` (scr_dyn_descriptor_snapshot), each descriptor may be any
 * object; otherwise it must be a plain object. Only the entry point that
 * passes it references the reader, so other programs do not link it. */
static ScrDyn *scr_dyn_define_props_internal(ScrDyn *target, ScrDyn *descs, ScrDyn *protected_keys,
                                             ScrDyn *(*read_any)(const ScrDyn *descriptor)) {
  if (scr_exc_pending()) return NULL;
  if (dyn_define_props_primitive(target)) {
    scr_throw_error_msg(SCR_ERR_TYPE, "Object.defineProperties called on non-object",
                        strlen("Object.defineProperties called on non-object"));
    return NULL;
  }
  ScrDyn *pending = scr_dyn_define_props_pending(descs, read_any);
  if (!pending) return NULL;
  for (size_t i = 0; i < pending->v.arr.len; i++) {
    ScrDyn *pair = pending->v.arr.items[i];
    ScrDyn *key = pair->v.arr.items[0];
    ScrDyn *descriptor = pair->v.arr.items[1];
    if (protected_keys) {
      for (size_t k = 0; k < protected_keys->v.arr.len; k++) {
        if (!scr_dyn_strict_eq(key, protected_keys->v.arr.items[k])) continue;
        static const char message[] = "Replacing compiled class prototype members has no native lowering [SC1090]";
        scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
        scr_dyn_release(pending);
        return NULL;
      }
    }
    ScrDyn *defined = scr_dyn_define_property(target, key, descriptor);
    if (!defined) {
      scr_dyn_release(pending);
      return NULL;
    }
    scr_dyn_release(defined);
  }
  scr_dyn_release(pending);
  return scr_dyn_retain(target);
}

ScrDyn *scr_dyn_define_props(ScrDyn *target, ScrDyn *descs) {
  return scr_dyn_define_props_internal(target, descs, NULL, NULL);
}

ScrDyn *scr_dyn_define_props_shapes(ScrDyn *target, ScrDyn *descs) {
  return scr_dyn_define_props_internal(target, descs, NULL, scr_dyn_descriptor_snapshot);
}

ScrDyn *scr_dyn_define_prototype_props(ScrDyn *target, ScrDyn *descs, ScrDyn *protected_keys) {
  return scr_dyn_define_props_internal(target, descs, protected_keys, NULL);
}

ScrDyn *scr_dyn_obj_create_with_properties(ScrDyn *prototype, ScrDyn *descriptors) {
  ScrDyn *object = scr_dyn_obj_create(prototype);
  if (!object) return NULL;
  if (descriptors->kind == SCR_DYN_UNDEF) return object;
  ScrDyn *defined = scr_dyn_define_props(object, descriptors);
  if (!defined) { scr_dyn_release(object); return NULL; }
  scr_dyn_release(defined);
  return object;
}

ScrDyn *scr_dyn_obj_create_with_properties_shapes(ScrDyn *prototype, ScrDyn *descriptors) {
  ScrDyn *object = scr_dyn_obj_create(prototype);
  if (!object) return NULL;
  if (descriptors->kind == SCR_DYN_UNDEF) return object;
  ScrDyn *defined = scr_dyn_define_props_shapes(object, descriptors);
  if (!defined) { scr_dyn_release(object); return NULL; }
  scr_dyn_release(defined);
  return object;
}
