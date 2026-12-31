/* Oracle test for the util.inspect runtime engine (scr_inspect.c).
 * Reads case lines ("<op>\t<arg-hex>\t<expected-hex>\n" — see
 * gen-inspect-cases.mjs) from argv[1] and asserts byte equality against
 * what Node's util.inspect produced: numbers, the string quoting ladder,
 * the layout engine (driven through scr_insp_dyn over parsed JSON —
 * frames, break length, grid grouping, depth placeholders), and Buffer's
 * hex form. Exit 0 = all pass; prints each mismatch (capped) otherwise. */
#include "../src/scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_FIELD (1 << 16)

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static size_t hex_decode(const char *hex, char *out) {
  if (strcmp(hex, "-") == 0) return 0;
  size_t n = strlen(hex);
  if (n % 2 != 0 || n / 2 > MAX_FIELD) return (size_t)-1;
  for (size_t i = 0; i < n; i += 2) {
    int hi = hex_val(hex[i]), lo = hex_val(hex[i + 1]);
    if (hi < 0 || lo < 0) return (size_t)-1;
    out[i / 2] = (char)((hi << 4) | lo);
  }
  return n / 2;
}

static long total = 0, failed = 0;

static void check(const char *op, const char *arg, size_t arg_len, ScrStr *got,
                  const char *expected, size_t expected_len) {
  total++;
  if (got->len == expected_len && memcmp(got->data, expected, expected_len) == 0) return;
  failed++;
  if (failed <= 25) {
    fprintf(stderr, "MISMATCH %s(%.*s)\n  expected=%.*s\n  got=%.*s\n", op, (int)(arg_len > 200 ? 200 : arg_len),
            arg, (int)expected_len, expected, (int)got->len, got->data);
  }
}

/* ── sorted comparators that throw ───────────────────────────────────
 * A comparator may throw while any composite's frame sorts, and every
 * recursive caller composes the text of the child it rendered: the render
 * must answer no text with the comparator's exception pending rather than
 * read the missing text, and must leave no frame, snapshot or reference
 * behind (the sanitized build checks the last one). */

static ScrDyn *throwing_comparator(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "comparator threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *sorted_options(bool getters, bool show_hidden) {
  ScrClosure *closure = scr_closure_new((void *)throwing_comparator, 0);
  ScrDyn *fn = scr_dyn_new_func(closure, throwing_comparator, 2, "nn", "comparefn");
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "sorted", 6, fn);
  if (getters) scr_dyn_obj_set(options, "getters", 7, scr_dyn_new_bool(true));
  if (show_hidden) scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
  return options;
}

static ScrDyn *parsed(const char *json) {
  ScrStr *text = scr_str_new(json, strlen(json));
  ScrDyn *value = scr_json_parse(text);
  scr_str_release(text);
  if (!value) {
    fprintf(stderr, "failure case: JSON parse failed: %s\n", json);
    exit(2);
  }
  return value;
}

static ScrDyn *function_box(ScrDyn *(*thunk)(ScrClosure *, ScrDyn *const *, size_t),
                            uint32_t arity) {
  return scr_dyn_new_func(scr_closure_new((void *)thunk, 0), thunk, arity, "nn", "fn");
}

static long getter_runs;

static void check_contained(const char *what, ScrStr *got, long runs);

static ScrDyn *counting_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  return scr_dyn_new_num(7);
}

/* A dyn object with one enumerable accessor property `name`, whose getter is
 * `thunk`: its calls are the program code a render must not run after it has
 * failed, and its result's rendering is what a getter's try contains. */
static ScrDyn *object_with_accessor(const char *name,
                                    ScrDyn *(*thunk)(ScrClosure *, ScrDyn *const *, size_t)) {
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(thunk, 0));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  ScrStr *key_text = scr_str_new(name, strlen(name));
  ScrDyn *key = scr_dyn_new_str(key_text);
  scr_str_release(key_text);
  ScrDyn *defined = scr_dyn_define_property(object, key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  return object;
}

/* A dyn object with one enumerable accessor property `p`, whose getter
 * counts its calls. */
static ScrDyn *object_with_getter(void) { return object_with_accessor("p", counting_getter); }

/* A one-entry Map whose key is a two-key object: the key's own frame sorts,
 * so the comparator throws there, before any value renders. A boxed Map is
 * SCR_MAP_VAL_REF, so `set` is false for it. */
static ScrDyn *map_with_failing_key(const ScrDyn *value) {
  ScrMap *map = scr_map_new(SCR_MAP_KEY_DYN, SCR_MAP_VAL_REF, &scr_map_dyn_map_ops);
  ScrDyn *key = parsed("{\"b\":1,\"a\":2}");
  scr_map_dyn_set(map, key, value, false);
  ScrDyn *boxed = scr_dyn_native_map(map);
  scr_map_release(map);
  scr_dyn_release(key);
  return boxed;
}

/* A one-entry Map with a string key: the container a getter's result, or an
 * accessor property, renders inside. */
static ScrDyn *map_with_key(const char *key, const ScrDyn *value) {
  ScrMap *map = scr_map_new(SCR_MAP_KEY_DYN, SCR_MAP_VAL_REF, &scr_map_dyn_map_ops);
  ScrStr *text = scr_str_new(key, strlen(key));
  ScrDyn *boxed_key = scr_dyn_new_str(text);
  scr_str_release(text);
  scr_map_dyn_set(map, boxed_key, value, false);
  ScrDyn *boxed = scr_dyn_native_map(map);
  scr_map_release(map);
  scr_dyn_release(boxed_key);
  return boxed;
}

/* The getter whose result's own render fails: a Map whose key is a two-key
 * object, so the key's frame sort throws inside the getter's try. */
static ScrDyn *failing_map_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  ScrDyn *value = parsed("[1,2]");
  ScrDyn *map = map_with_failing_key(value);
  scr_dyn_release(value);
  return map;
}

/* A view whose own render fails: a Map whose key's frame sorts, so the
 * comparison throws inside the view. */
static ScrDyn *failing_view(void) {
  ScrDyn *value = parsed("[1,2]");
  ScrDyn *view = map_with_failing_key(value);
  scr_dyn_release(value);
  return view;
}

static void *view_retain(void *value) { return value; }
static void view_release(void *value) { (void)value; }

static ScrDyn *handle_inspect_view(void *handle) {
  (void)handle;
  return failing_view();
}

/* A native handle that renders as `<cls> <view>`: the net.SocketAddress tag,
 * which nothing else in this binary installs. */
static void install_handle_tag(void) {
  static const ScrDynHandleOps ops = {
      .cls = "SocketAddress",
      .retain = view_retain,
      .release = view_release,
      .inspect_view = handle_inspect_view,
  };
  scr_dyn_handle_install(SCR_DYNH_NET_SOCKET_ADDRESS, &ops);
}

static ScrDyn *ref_inspect_view(const ScrDyn *d, const char **cls) {
  (void)d;
  *cls = "EventRef";
  return failing_view();
}

static ScrDyn *ref_materialize(void *value) {
  (void)value;
  return scr_dyn_new_obj();
}

static void ref_commit(void *value, const ScrDyn *committed) {
  (void)value;
  (void)committed;
}

/* A runtime error's checked-dynamic field view, which the walk renders as
 * the error it came from (its own `%error` marker). The stack is the one
 * Node's formatError renders the property dump under: without it the dump
 * is the `[Name: message]` form, which lists no properties. */
static ScrDyn *new_error(const char *message) {
  ScrStr *text = scr_str_new(message, strlen(message));
  ScrError *error = scr_error_new(SCR_ERR_ERROR, text);
  scr_str_release(text);
  static const char frames[] = "Error: boom\n    at test\n";
  ScrStr *stack = scr_str_new(frames, sizeof frames - 1);
  scr_error_set_stack(error, stack);
  scr_str_release(stack);
  ScrDyn *fields = scr_error_dyn_fields(error);
  scr_error_release(error);
  return fields;
}

/* Takes the pending exception and checks that it is the comparator's own,
 * by identity of its message rather than by any exception being pending. */
static bool pending_is_comparator_error(void) {
  static const char message[] = "comparator threw";
  ScrCaught *caught = scr_exc_take();
  if (!caught) return false;
  ScrDyn *error = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  if (!error) return false;
  ScrDyn *text = scr_dyn_obj_read(error, "message", 7);
  scr_dyn_release(error);
  bool same = text && text->kind == SCR_DYN_STR && text->v.str->len == sizeof message - 1 &&
              memcmp(text->v.str->data, message, sizeof message - 1) == 0;
  scr_dyn_release(text);
  return same;
}

/* Takes the pending exception and checks that its message is `message`. */
static bool pending_is_named_error(const char *message) {
  ScrCaught *caught = scr_exc_take();
  if (!caught) return false;
  ScrDyn *error = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  if (!error) return false;
  ScrDyn *text = scr_dyn_obj_read(error, "message", 7);
  scr_dyn_release(error);
  size_t len = strlen(message);
  bool same = text && text->kind == SCR_DYN_STR && text->v.str->len == len &&
              memcmp(text->v.str->data, message, len) == 0;
  scr_dyn_release(text);
  return same;
}

/* A symbol rendered into a TypeError message while a render has already
 * failed: the message is not composed, so the render's exception survives
 * instead of being replaced by the TypeError. */
static void failure_symbol_message(void) {
  static const char pending_text[] = "render failed";
  scr_throw_error_msg(SCR_ERR_ERROR, pending_text, sizeof pending_text - 1);
  ScrStr *description = scr_str_new("sym", 3);
  ScrSym *symbol_value = scr_sym_new(description);
  scr_str_release(description);
  ScrDyn *symbol = scr_dyn_new_symbol(symbol_value);
  scr_sym_release(symbol_value);
  ScrStr *label = scr_str_new("deprecated", 10);
  ScrDyn *message = scr_dyn_new_str(label);
  scr_str_release(label);
  ScrDyn *options = scr_dyn_new_obj(); /* modifyPrototype defaults to true */
  ScrDyn *deprecated = scr_util_deprecate(symbol, message, scr_dyn_undefined(), options);
  total++;
  bool ok = deprecated == NULL && pending_is_named_error(pending_text);
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH symbol message: expected no wrapper and the pending render failure, "
                    "found %s\n",
            deprecated ? "a wrapper" : "no wrapper");
    scr_dyn_release(deprecated);
    scr_exc_clear();
  }
  scr_dyn_release(options);
  scr_dyn_release(message);
  scr_dyn_release(symbol);

  /* With nothing pending the message is composed, and the symbol takes its
   * own renderer rather than the inspector. */
  static const char expected[] =
      "Object prototype may only be an Object or null: Symbol(sym)";
  ScrStr *plain_description = scr_str_new("sym", 3);
  ScrSym *plain_value = scr_sym_new(plain_description);
  scr_str_release(plain_description);
  ScrDyn *plain_symbol = scr_dyn_new_symbol(plain_value);
  scr_sym_release(plain_value);
  ScrStr *plain_label = scr_str_new("deprecated", 10);
  ScrDyn *plain_message = scr_dyn_new_str(plain_label);
  scr_str_release(plain_label);
  ScrDyn *plain_options = scr_dyn_new_obj();
  ScrDyn *plain_wrapper =
      scr_util_deprecate(plain_symbol, plain_message, scr_dyn_undefined(), plain_options);
  total++;
  bool composed = plain_wrapper == NULL && pending_is_named_error(expected);
  if (!composed) {
    failed++;
    fprintf(stderr, "MISMATCH symbol text: expected %s, found %s\n", expected,
            plain_wrapper ? "a wrapper" : "another message");
    scr_dyn_release(plain_wrapper);
    scr_exc_clear();
  }
  scr_dyn_release(plain_options);
  scr_dyn_release(plain_message);
  scr_dyn_release(plain_symbol);
}

/* A custom inspector that throws: rendering the value answers nothing. */
static ScrDyn *throwing_custom(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "custom threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* A dyn object whose [util.inspect.custom] throws. */
static ScrDyn *object_with_throwing_custom(void) {
  static const char key_name[] = "nodejs.util.inspect.custom";
  ScrStr *key_text = scr_str_new(key_name, sizeof key_name - 1);
  ScrSym *key_symbol = scr_sym_for(key_text);
  scr_str_release(key_text);
  ScrDyn *key = scr_dyn_new_symbol(key_symbol);
  scr_sym_release(key_symbol);
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *fn = function_box(throwing_custom, 0);
  scr_dyn_symbol_key_set(object, key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(key);
  return object;
}

/* A frame that composed an entry before a later child failed answers nothing
 * at the public boundary, so a caller composing an error message cannot
 * swallow the exception the failed child left pending. */
static void failure_partial_frame(void) {
  ScrDyn *value = parsed("{\"a\":1}");
  scr_dyn_obj_set(value, "b", 1, object_with_throwing_custom());
  total++;
  ScrStr *text = scr_insp_dyn(value, 0, 4);
  bool ok = text == NULL && pending_is_named_error("custom threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH partial frame: expected no text at the boundary, found %s\n",
            text ? "text" : "no text");
    scr_str_release(text);
    scr_exc_clear();
  }
  scr_dyn_release(value);
}

/* A compact array whose trailing property fails: the array's own loops take
 * no property-child indent, so a failure there must not give one back (with
 * compact:true that underflows the indent counter). The failed array answers
 * nothing. */
static void failure_compact_array_property(void) {
  ScrDyn *array = parsed("[1,2]");
  scr_dyn_arr_named_put(array, "extra", 5, object_with_throwing_custom());
  ScrDyn *options = sorted_options(false, false);
  scr_dyn_obj_set(options, "compact", 7, scr_dyn_new_bool(true));
  total++;
  ScrStr *text = scr_insp_inspect(array, options, scr_dyn_undefined(), scr_dyn_undefined(), 4);
  bool ok = text == NULL && pending_is_named_error("custom threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH compact array property: expected no text, found %s\n",
            text ? "text" : "no text");
    scr_str_release(text);
    scr_exc_clear();
  }
  /* The indent counter is sound afterwards: the next multi-line inspection
   * (breakLength 20, so it lays out vertically) pads from its own base
   * rather than from a counter the failure pushed below zero. */
  ScrDyn *plain = scr_dyn_new_obj();
  scr_dyn_obj_set(plain, "breakLength", 11, scr_dyn_new_num(20));
  ScrDyn *nested = parsed("{\"a\":{\"b\":1},\"c\":2}");
  total++;
  ScrStr *after = scr_insp_inspect(nested, plain, scr_dyn_undefined(), scr_dyn_undefined(), 4);
  bool after_ok = after != NULL && after->len > 0 && after->len < 100;
  if (!after_ok) {
    failed++;
    fprintf(stderr, "MISMATCH compact array property: the next inspection %s\n",
            after ? "laid out at a corrupted indent" : "answered nothing");
    scr_exc_clear();
  }
  scr_str_release(after);
  scr_dyn_release(nested);
  scr_dyn_release(plain);
  scr_dyn_release(options);
  scr_dyn_release(array);
}

/* A render entry point called while an exception is pending answers nothing,
 * the string fast path included, and the exception stays the caller's. */
static void failure_entry_with_pending(void) {
  static const char pending_text[] = "entry pending";
  scr_throw_error_msg(SCR_ERR_ERROR, pending_text, sizeof pending_text - 1);
  ScrDyn *object = parsed("{\"a\":1}");
  ScrStr *object_text = scr_insp_dyn_s(object, 2);
  scr_dyn_release(object);
  ScrStr *label = scr_str_new("x", 1);
  ScrDyn *as_string = scr_dyn_new_str(label);
  scr_str_release(label);
  ScrStr *string_text = scr_insp_dyn_s(as_string, 2);
  scr_dyn_release(as_string);
  total++;
  bool ok = object_text == NULL && string_text == NULL &&
            pending_is_named_error(pending_text);
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH entry pending: expected no text from either entry, found %s\n",
            object_text || string_text ? "text" : "no text");
    scr_str_release(object_text);
    scr_str_release(string_text);
    scr_exc_clear();
  }
}

/* A palette lookup that throws: util.inspect with colors asks
 * inspect.styles for every span, and a throw is the render's failure. */
static bool throwing_style_pair(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  (void)type;
  (void)len;
  (void)open;
  (void)close;
  static const char message[] = "styles threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return false;
}

/* A number rendered with colors: the span's palette lookup throws, so the
 * render answers nothing rather than unspanned text. */
static void failure_throwing_styles(void) {
  bool (*saved)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  scr_insp_style_pair_hook = throwing_style_pair;
  ScrDyn *value = scr_dyn_new_num(1);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  total++;
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), colors, 4);
  bool ok = text == NULL && pending_is_named_error("styles threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH throwing styles: expected no text and the style error, found %s\n",
            text ? "text" : "no text");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_dyn_release(value);
  scr_insp_style_pair_hook = saved;
}

/* A string with colors: its quote spans take the palette, and a throwing
 * lookup answers nothing rather than unspanned text. */
static void failure_throwing_styles_string(void) {
  bool (*saved)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  scr_insp_style_pair_hook = throwing_style_pair;
  ScrStr *text_value = scr_str_new("abc", 3);
  ScrDyn *value = scr_dyn_new_str(text_value);
  scr_str_release(text_value);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  total++;
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), colors, 4);
  bool ok = text == NULL && pending_is_named_error("styles threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH throwing styles string: expected no text and the style error, found %s\n",
            text ? "text" : "no text");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_dyn_release(value);
  scr_insp_style_pair_hook = saved;
}

/* A top-level string whose stylize callback throws: the value's own render
 * fails, and the whole answer is nothing with the callback's exception. */
static ScrDyn *style_throws_always(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "stylize threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static void failure_top_level_string_stylize(void) {
  ScrStr *text_value = scr_str_new("abc", 3);
  ScrDyn *value = scr_dyn_new_str(text_value);
  scr_str_release(text_value);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "stylize", 7, function_box(style_throws_always, 2));
  total++;
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text == NULL && pending_is_named_error("stylize threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH top-level string stylize: expected no text and the callback error, found %s\n",
            text ? "text" : "no text");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(value);
}

/* A WeakMap with a throwing palette: the "<items unknown>" span fails, so
 * the collection answers nothing rather than a partial body. `new WeakMap()`
 * takes no iterable (an object would throw before any render). */
static void failure_weak_map_styles(void) {
  ScrDyn *weak = scr_weak_map_new(scr_dyn_undefined());
  if (!weak || scr_exc_pending()) {
    fprintf(stderr, "failure case: WeakMap construction failed\n");
    exit(2);
  }
  bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  scr_insp_style_pair_hook = throwing_style_pair;
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  total++;
  ScrStr *text = scr_insp_inspect(weak, options, scr_dyn_undefined(), colors, 4);
  bool ok = text == NULL && pending_is_named_error("styles threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH weak map styles: expected no text with the style error pending, found %s\n",
            text ? "text" : "no text");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_insp_style_pair_hook = saved_pair;
  scr_dyn_release(weak);
}

static ScrDyn *style_throws_for_number(ScrClosure *clo, ScrDyn *const *args, size_t argc);

/* A palette that throws for one style type, after letting `throw_style_skip`
 * lookups of it through, and leaves every other type plain. It counts the
 * lookups of its type, so a test can assert that the span it aims at was
 * reached rather than passing because something else failed first. */
static const char *throw_style_type = "undefined";
static long throw_style_skip;
static long throw_style_calls;

static bool throwing_style_for_type(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  (void)open;
  (void)close;
  if (strlen(throw_style_type) != len || memcmp(type, throw_style_type, len) != 0) return false;
  if (throw_style_calls++ < throw_style_skip) return false;
  static const char message[] = "styles threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return false;
}

static void throw_style_arm(const char *type, long skip) {
  throw_style_type = type;
  throw_style_skip = skip;
  throw_style_calls = 0;
}

/* The stack every colored-stack case renders: its one frame names a builtin
 * module, so formatError dims the whole line with the 'undefined' style
 * whatever the working directory is. */
static ScrError *error_with_core_frame(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  static const char frames[] = "Error: boom\n    at open (node:fs:1:1)";
  ScrStr *stack = scr_str_new(frames, sizeof frames - 1);
  scr_error_set_stack(error, stack);
  scr_str_release(stack);
  return error;
}

/* A colored error held as a checked-dynamic value (the insp_dyn_error path):
 * the dimmed frame's palette lookup throws, so the colored stack answers
 * nothing and the render answers NULL with that exception, never a stack
 * the error text is built around. */
static void failure_colored_stack(void) {
  ScrError *error = error_with_core_frame();
  ScrDyn *value = scr_dyn_from_error(error);
  scr_error_release(error);
  bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  scr_insp_style_pair_hook = throwing_style_for_type;
  throw_style_arm("undefined", 0);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  total++;
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), colors, 4);
  long calls = throw_style_calls;
  bool ok = text == NULL && calls >= 1 && pending_is_named_error("styles threw");
  if (!ok) {
    failed++;
    fprintf(stderr,
            "MISMATCH colored stack: expected no text and the frame's style error, found %s, "
            "%ld frame lookup(s)\n",
            text ? "text" : "no text", calls);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_insp_style_pair_hook = saved_pair;
  scr_dyn_release(value);
}

/* The native-error renderer (scr_insp_error) for an error whose class the
 * runtime does not own: it formats the stack itself, and colors it only
 * inside a colored render. Program code a colored render calls (here the
 * palette's getter) runs with Node's fresh defaults, colors off, so the
 * error renders as its plain stack and no palette lookup runs for it. */
static ScrError *native_error_subject;
static int native_hook_depth;
static int native_inner_ok;
static bool native_hook_ran;

static bool native_error_hook(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  if (native_hook_depth > 0) return throwing_style_for_type(type, len, open, close);
  if (native_hook_ran) return false;
  native_hook_ran = true;
  native_hook_depth++;
  ScrStr *inner = scr_insp_error(native_error_subject, 0, 2);
  static const char plain[] = "Error: boom\n    at open (node:fs:1:1)";
  native_inner_ok = inner != NULL && !scr_exc_pending() && inner->len == sizeof plain - 1 &&
                    memcmp(inner->data, plain, inner->len) == 0;
  scr_str_release(inner);
  if (scr_exc_pending()) scr_exc_clear();
  native_hook_depth--;
  return false;
}

static void failure_colored_stack_native(void) {
  ScrError *error = error_with_core_frame();
  /* A class outside the runtime's own error table: its own vtable, with the
   * same teardown, restored before the release. */
  static ScrVt program_vt;
  const ScrVt *runtime_vt = error->vt;
  program_vt = *runtime_vt;
  error->vt = &program_vt;
  native_error_subject = error;
  native_hook_ran = false;
  native_inner_ok = 0;
  throw_style_arm("undefined", 0);
  bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  scr_insp_style_pair_hook = native_error_hook;
  ScrDyn *value = scr_dyn_new_num(1);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  total++;
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), colors, 4);
  /* The outer render goes on unstyled: the hook answered no pair. */
  bool ok = native_hook_ran && native_inner_ok && throw_style_calls == 0 && text != NULL &&
            text->len == 1 && text->data[0] == '1' && !scr_exc_pending();
  if (!ok) {
    failed++;
    fprintf(stderr,
            "MISMATCH native stack in palette getter: expected the plain stack with no lookup "
            "(%d, %ld lookup(s)) and the outer text '1', found %s\n",
            native_inner_ok, throw_style_calls, text ? "text" : "no text");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_dyn_release(value);
  scr_insp_style_pair_hook = saved_pair;
  error->vt = runtime_vt;
  native_error_subject = NULL;
  scr_error_release(error);
}

/* A typed array's showHidden extras: the four counts and the backing
 * buffer, each with styled spans. A failure in any of them, the backing
 * buffer's count included, answers no text with the exception pending, for
 * an empty array as for one with elements. */
static void check_typed_array_extras(const char *what, size_t length, const char *type, long skip,
                                     bool stylize) {
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)length);
  ScrDyn *array = scr_dyn_new_bytes(bytes);
  scr_bytes_release(bytes);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
  ScrDyn *colors = scr_dyn_undefined();
  bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  if (stylize) {
    scr_dyn_obj_set(options, "stylize", 7, function_box(style_throws_for_number, 2));
  } else {
    scr_insp_style_pair_hook = throwing_style_for_type;
    throw_style_arm(type, skip);
    colors = scr_dyn_new_bool(true);
  }
  total++;
  ScrStr *text = scr_insp_inspect(array, options, scr_dyn_undefined(), colors, 4);
  const char *message = stylize ? "style threw" : "styles threw";
  bool reached = stylize || throw_style_calls > skip;
  bool ok = text == NULL && reached && pending_is_named_error(message);
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected no text and the style error, found %s, reached %d\n",
            what, text ? "text" : "no text", (int)reached);
    scr_exc_clear();
  }
  scr_str_release(text);
  if (!stylize) scr_dyn_release(colors);
  scr_insp_style_pair_hook = saved_pair;
  scr_dyn_release(options);
  scr_dyn_release(array);
}

static void failure_typed_array_extras(void) {
  /* Control: the extras render when nothing throws. */
  {
    ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 0);
    ScrDyn *array = scr_dyn_new_bytes(bytes);
    scr_bytes_release(bytes);
    ScrDyn *options = scr_dyn_new_obj();
    scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
    total++;
    ScrStr *text = scr_insp_inspect(array, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
    static const char needle[] = "[buffer]: ArrayBuffer";
    bool found = false;
    for (size_t i = 0; text && !found && i + sizeof needle - 1 <= text->len; i++)
      found = memcmp(text->data + i, needle, sizeof needle - 1) == 0;
    if (!found || scr_exc_pending()) {
      failed++;
      fprintf(stderr, "MISMATCH typed array extras control: %.*s\n", text ? (int)text->len : 0,
              text ? text->data : "");
      scr_exc_clear();
    }
    scr_str_release(text);
    scr_dyn_release(options);
    scr_dyn_release(array);
  }
  /* A palette span looks its style up when it opens and when it closes, and
   * an element's number is one lookup: each count's number span is two
   * 'number' lookups, so the backing buffer's count opens on lookup 9 of an
   * empty array and on lookup 11 after two elements. */
  check_typed_array_extras("typed array backing buffer (empty)", 0, "number", 8, false);
  check_typed_array_extras("typed array backing buffer", 2, "number", 10, false);
  check_typed_array_extras("typed array count key", 2, "string", 0, false);
  check_typed_array_extras("typed array stylize (empty)", 0, NULL, 0, true);
}

/* A Symbol.toStringTag getter that inspects another value through the
 * util.inspect function value. The walk reads the tag after it has handed
 * the object's seen entry to the frame it is about to open, so the nested
 * render must not consume that hand-off: the outer object would then never
 * be on the seen stack, and a circular object would recurse instead of
 * printing [Circular *1]. */
static ScrDyn *tag_getter_inspects(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  ScrDyn *inspect = scr_insp_inspect_function();
  ScrDyn *other = parsed("{\"x\":{\"y\":1}}");
  ScrDyn *argv[1] = {other};
  ScrDyn *result = scr_dyn_call(inspect, argv, 1, "inspect");
  scr_dyn_release(result);
  scr_dyn_release(other);
  scr_dyn_release(inspect);
  return scr_dyn_undefined();
}

/* The same window, with the getter rendering the way a compiled
 * util.inspect call does: under a mark it unwinds to however the render
 * ends. Rendering a primitive opens no frame, so the hand-off is still
 * there when the unwind runs, and the unwind must give it back. */
static ScrDyn *tag_getter_marks(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  ScrDyn *number = scr_dyn_new_num(5);
  scr_insp_mark();
  ScrStr *text = scr_insp_dyn(number, 0, 2);
  scr_insp_unwind();
  scr_str_release(text);
  scr_dyn_release(number);
  return scr_dyn_undefined();
}

static void check_tag_getter_circular(const char *what,
                                      ScrDyn *(*getter)(ScrClosure *, ScrDyn *const *, size_t)) {
  bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
      scr_insp_style_pair_hook;
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(getter, 0));
  /* Symbol.toStringTag exists once something evaluates it. */
  ScrStr *tag_name = scr_str_new("toStringTag", 11);
  scr_sym_release(scr_sym_well_known(tag_name));
  scr_str_release(tag_name);
  ScrDyn *defined =
      scr_dyn_define_property(object, (ScrDyn *)scr_dyn_to_string_tag_symbol(), descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
  scr_dyn_obj_set(object, "self", 4, scr_dyn_retain(object));
  ScrDyn *options = scr_dyn_new_obj();
  getter_runs = 0;
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  static const char expected[] = "<ref *1> { self: [Circular *1] }";
  bool ok = text != NULL && !scr_exc_pending() && getter_runs >= 1 &&
            text->len == sizeof expected - 1 && memcmp(text->data, expected, text->len) == 0;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected %s, found %.*s (%ld tag read(s))\n", what,
            expected, text ? (int)text->len : 6, text ? text->data : "(null)", getter_runs);
    scr_exc_clear();
  }
  scr_str_release(text);
  /* Break the object's cycle so the leak check sees it freed. */
  scr_dyn_obj_set(object, "self", 4, scr_dyn_new_num(0));
  scr_dyn_release(options);
  scr_dyn_release(object);
  scr_insp_style_pair_hook = saved_pair;
}

/* A toStringTag getter that renders another object the way a compiled
 * util.inspect or console.log call does, straight through the render entry
 * (no util.inspect function value, so no nested context of its own). The
 * walk runs the getter in a context of its own, so that render neither
 * takes the outer object's seen hand-off nor resets its seen stack. */
static ScrDyn *tag_getter_renders(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  ScrDyn *other = parsed("{\"x\":{\"y\":1}}");
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *text = scr_insp_inspect(other, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(other);
  return scr_dyn_undefined();
}

static void failure_tag_reentrant_render(void) {
  check_tag_getter_circular("tag reentrant render", tag_getter_renders);
}

/* An object holding a URL and itself: the URL renders through its nested
 * view, whose seen alias must stay inside that nested render. Leaked to the
 * caller, the alias keys the next container (the object's `self`) by the
 * URL, and the cycle is never seen. */
static void failure_url_alias(void) {
  ScrStr *href = scr_str_new("https://a.com", 13);
  ScrDyn *url = scr_url_parse(href);
  scr_str_release(href);
  if (!url || url->kind != SCR_DYN_HANDLE) {
    fprintf(stderr, "failure case: URL parse failed\n");
    exit(2);
  }
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "u", 1, url);
  scr_dyn_obj_set(object, "self", 4, scr_dyn_retain(object));
  ScrDyn *options = scr_dyn_new_obj();
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  static const char head[] = "<ref *1> {";
  static const char tail[] = "  self: [Circular *1]\n}";
  bool ok = text != NULL && !scr_exc_pending() && text->len > sizeof head + sizeof tail &&
            memcmp(text->data, head, sizeof head - 1) == 0 &&
            memcmp(text->data + text->len - (sizeof tail - 1), tail, sizeof tail - 1) == 0;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH url alias: expected the cycle as [Circular *1], found %.*s\n",
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_obj_set(object, "self", 4, scr_dyn_new_num(0));
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* ── console.log inside program code a render calls ──────────────────
 * Compiled console.log renders through scr_insp_dyn_s, which reads the
 * render globals as it finds them: program code a render calls (a sort or
 * stylize callback, the palette's getters, a getter on the value) must see
 * Node's fresh defaults there, not the outer render's sorted, stylize,
 * colors or showHidden, and must not reset the outer render's seen stack. */
static char logged[256];
static size_t logged_len;
static bool logged_ok;
static int log_hook_depth;

/* console.log(probe) as the compiled call makes it; records the text. */
static void console_log_probe(ScrDyn *probe) {
  ScrStr *text = scr_insp_dyn_s(probe, 2);
  logged_ok = text != NULL && !scr_exc_pending();
  logged_len = text ? (text->len < sizeof logged ? text->len : sizeof logged) : 0;
  if (text) memcpy(logged, text->data, logged_len);
  scr_str_release(text);
  if (scr_exc_pending()) scr_exc_clear();
}

static bool logged_is(const char *expected) {
  return logged_ok && logged_len == strlen(expected) && memcmp(logged, expected, logged_len) == 0;
}

static void check_logged(const char *what, const char *expected, ScrStr *outer) {
  total++;
  bool ok = outer != NULL && !scr_exc_pending() && logged_is(expected);
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected the log %s and outer text, found %.*s (%s outer)\n", what,
            expected, (int)logged_len, logged, outer ? "with" : "no");
    scr_exc_clear();
  }
  scr_str_release(outer);
}

static ScrDyn *comparator_logs(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *probe = parsed("{\"b\":1,\"a\":2}");
  console_log_probe(probe);
  scr_dyn_release(probe);
  return scr_dyn_new_num(0);
}

static ScrDyn *stylize_logs(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  ScrDyn *probe = parsed("{\"b\":1,\"a\":2}");
  console_log_probe(probe);
  scr_dyn_release(probe);
  return argc >= 1 ? scr_dyn_retain(args[0]) : scr_dyn_undefined();
}

/* inspect.styles' getter: logs a WeakMap, whose rendering under a leaked
 * showHidden refuses (SC2020) and under leaked colors takes codes. */
static bool palette_logs(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  (void)type;
  (void)len;
  (void)open;
  (void)close;
  if (log_hook_depth > 0) return false;
  log_hook_depth++;
  ScrDyn *weak = scr_weak_map_new(scr_dyn_undefined());
  console_log_probe(weak);
  scr_dyn_release(weak);
  log_hook_depth--;
  return false;
}

/* A [util.inspect.custom] accessor whose getter logs a circular object: the
 * lookup runs before the value's frame, so a log that reset the seen stack
 * would make the outer object's cycle unrecognizable. */
static ScrDyn *custom_getter_logs(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *probe = scr_dyn_new_obj();
  scr_dyn_obj_set(probe, "me", 2, scr_dyn_retain(probe));
  console_log_probe(probe);
  scr_dyn_obj_set(probe, "me", 2, scr_dyn_new_num(0));
  scr_dyn_release(probe);
  return scr_dyn_undefined();
}

static void failure_console_log_in_hooks(void) {
  ScrDyn *undefined = scr_dyn_undefined();
  /* A sorted comparator: the log must not sort with it (it would call
   * itself without end). */
  {
    ScrDyn *options = scr_dyn_new_obj();
    scr_dyn_obj_set(options, "sorted", 6, function_box(comparator_logs, 2));
    ScrDyn *value = parsed("{\"b\":1,\"a\":2}");
    logged_len = 0;
    ScrStr *text = scr_insp_inspect(value, options, undefined, undefined, 2);
    check_logged("console.log in comparator", "{ b: 1, a: 2 }", text);
    scr_dyn_release(value);
    scr_dyn_release(options);
  }
  /* A stylize callback: the log must not stylize with it. */
  {
    ScrDyn *options = scr_dyn_new_obj();
    scr_dyn_obj_set(options, "stylize", 7, function_box(stylize_logs, 2));
    ScrDyn *value = scr_dyn_new_num(1);
    logged_len = 0;
    ScrStr *text = scr_insp_inspect(value, options, undefined, undefined, 2);
    check_logged("console.log in stylize", "{ b: 1, a: 2 }", text);
    scr_dyn_release(value);
    scr_dyn_release(options);
  }
  /* The palette's getters under colors and showHidden: the log renders with
   * neither. */
  {
    bool (*saved_pair)(const char *type, size_t len, ScrStr **open, ScrStr **close) =
        scr_insp_style_pair_hook;
    scr_insp_style_pair_hook = palette_logs;
    ScrDyn *options = scr_dyn_new_obj();
    scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
    ScrDyn *colors = scr_dyn_new_bool(true);
    ScrDyn *value = scr_dyn_new_num(1);
    logged_len = 0;
    ScrStr *text = scr_insp_inspect(value, options, undefined, colors, 4);
    check_logged("console.log in inspect.styles", "WeakMap { <items unknown> }", text);
    scr_dyn_release(value);
    scr_dyn_release(colors);
    scr_dyn_release(options);
    scr_insp_style_pair_hook = saved_pair;
  }
  /* The [util.inspect.custom] lookup's getter on a circular object. */
  {
    static const char key_name[] = "nodejs.util.inspect.custom";
    ScrStr *key_text = scr_str_new(key_name, sizeof key_name - 1);
    ScrSym *key_symbol = scr_sym_for(key_text);
    scr_str_release(key_text);
    ScrDyn *key = scr_dyn_new_symbol(key_symbol);
    scr_sym_release(key_symbol);
    ScrDyn *object = scr_dyn_new_obj();
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_dyn_obj_set(descriptor, "get", 3, function_box(custom_getter_logs, 0));
    scr_dyn_release(scr_dyn_define_property(object, key, descriptor));
    scr_dyn_release(descriptor);
    scr_dyn_release(key);
    scr_dyn_obj_set(object, "self", 4, scr_dyn_retain(object));
    ScrDyn *options = scr_dyn_new_obj();
    logged_len = 0;
    ScrStr *text = scr_insp_inspect(object, options, undefined, undefined, 2);
    static const char expected[] = "<ref *1> { self: [Circular *1] }";
    bool outer_ok = text != NULL && text->len == sizeof expected - 1 &&
                    memcmp(text->data, expected, text->len) == 0;
    if (!outer_ok) {
      total++;
      failed++;
      fprintf(stderr, "MISMATCH console.log in custom getter: outer %.*s\n", text ? (int)text->len : 6,
              text ? text->data : "(null)");
    }
    check_logged("console.log in custom getter", "<ref *1> { me: [Circular *1] }", text);
    scr_dyn_obj_set(object, "self", 4, scr_dyn_new_num(0));
    scr_dyn_release(options);
    scr_dyn_release(object);
  }
}

/* ── round 15: the custom lookup's constructor read, util.format's
 * conversions, and the compiled error entries ─────────────────────── */
static long custom_calls;

static ScrDyn *counting_custom(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  custom_calls++;
  return scr_dyn_new_num(1);
}

static ScrDyn *throwing_ctor_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "ctor threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *custom_symbol_key(void) {
  static const char key_name[] = "nodejs.util.inspect.custom";
  ScrStr *key_text = scr_str_new(key_name, sizeof key_name - 1);
  ScrSym *key_symbol = scr_sym_for(key_text);
  scr_str_release(key_text);
  ScrDyn *key = scr_dyn_new_symbol(key_symbol);
  scr_sym_release(key_symbol);
  return key;
}

static void set_counting_custom(ScrDyn *object) {
  ScrDyn *key = custom_symbol_key();
  ScrDyn *fn = function_box(counting_custom, 0);
  scr_dyn_symbol_key_set(object, key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(key);
}

/* Node filters a prototype object out of the custom hook with
 * ObjectGetOwnPropertyDescriptor(value, 'constructor')?.value?.prototype:
 * a `constructor` accessor is never invoked, so its throwing getter does
 * not run and the hook renders (Node v24: '1'). */
static void check_custom_ctor_accessor(void) {
  ScrDyn *object = object_with_accessor("constructor", throwing_ctor_getter);
  set_counting_custom(object);
  ScrDyn *options = scr_dyn_new_obj();
  custom_calls = 0;
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text != NULL && !scr_exc_pending() && custom_calls == 1 && text->len == 1 &&
            text->data[0] == '1';
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH custom constructor accessor: expected the hook's '1' with no getter "
                    "call, found %.*s, %ld hook call(s)\n",
            text ? (int)text->len : 6, text ? text->data : "(null)", custom_calls);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* An own data `constructor` (here a plain object, not a function) whose
 * `prototype` getter throws: that read is Node's, so the throw leaves the
 * inspection and the hook never runs. */
static void check_custom_prototype_throws(void) {
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "constructor", 11, object_with_accessor("prototype", throwing_ctor_getter));
  set_counting_custom(object);
  ScrDyn *options = scr_dyn_new_obj();
  custom_calls = 0;
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text == NULL && custom_calls == 0 && pending_is_named_error("ctor threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH custom prototype throws: expected no text, no hook call and the "
                    "getter's error, found %s, %ld call(s)\n",
            text ? "text" : "no text", custom_calls);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

static void failure_custom_ctor_throws(void) {
  check_custom_ctor_accessor();
  check_custom_prototype_throws();
}

/* util.format's conversions call program code (valueOf for %d, an own
 * toString for %s, toJSON for %j): a console.log there renders with Node's
 * defaults, not the format's numericSeparator. */
static ScrDyn *conversion_logs(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *number = scr_dyn_new_num(1234);
  console_log_probe(number);
  scr_dyn_release(number);
  return scr_dyn_new_num(5);
}

static ScrDyn *conversion_logs_string(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *five = conversion_logs(clo, args, argc);
  scr_dyn_release(five);
  ScrStr *text = scr_str_new("five", 4);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static void check_format_conversion(const char *what, const char *spec, const char *member,
                                    ScrDyn *(*thunk)(ScrClosure *, ScrDyn *const *, size_t),
                                    const char *expected) {
  ScrDyn *value = scr_dyn_new_obj();
  scr_dyn_obj_set(value, member, strlen(member), function_box(thunk, 0));
  ScrStr *spec_text = scr_str_new(spec, strlen(spec));
  ScrDyn *format = scr_dyn_new_str(spec_text);
  scr_str_release(spec_text);
  ScrDyn *args[2] = {format, value};
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.formatWithOptions");
  o.numeric_separator = true;
  logged_len = 0;
  ScrStr *text = scr_insp_format(args, 2, &o);
  total++;
  bool ok = text != NULL && !scr_exc_pending() && text->len == strlen(expected) &&
            memcmp(text->data, expected, text->len) == 0 && logged_is("1234");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected %s and the log 1234, found %.*s and the log %.*s\n", what,
            expected, text ? (int)text->len : 6, text ? text->data : "(null)", (int)logged_len, logged);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
  scr_dyn_release(value);
}

/* %s over an object whose own toString is an accessor: Node's
 * hasBuiltInToString reads value.toString with a get, so the getter runs,
 * and String(value) calls what it answers (Node v24: 'from getter'). */
static ScrDyn *to_string_answer(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrStr *text = scr_str_new("from getter", 11);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static ScrDyn *to_string_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return function_box(to_string_answer, 0);
}

static void check_format_to_string_accessor(void) {
  ScrDyn *value = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(to_string_getter, 0));
  ScrStr *key_text = scr_str_new("toString", 8);
  ScrDyn *key = scr_dyn_new_str(key_text);
  scr_str_release(key_text);
  scr_dyn_release(scr_dyn_define_property(value, key, descriptor));
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  ScrStr *spec_text = scr_str_new("%s", 2);
  ScrDyn *format = scr_dyn_new_str(spec_text);
  scr_str_release(spec_text);
  ScrDyn *args[2] = {format, value};
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrStr *text = scr_insp_format(args, 2, &o);
  static const char expected[] = "from getter";
  total++;
  if (!text || scr_exc_pending() || text->len != sizeof expected - 1 ||
      memcmp(text->data, expected, text->len) != 0) {
    failed++;
    fprintf(stderr, "MISMATCH %%s toString accessor: expected %s, found %.*s\n", expected,
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
  scr_dyn_release(value);
}

static void failure_format_conversions(void) {
  check_format_to_string_accessor();
  check_format_conversion("console.log in %d valueOf", "%d", "valueOf", conversion_logs, "5");
  check_format_conversion("console.log in %s toString", "%s", "toString", conversion_logs_string,
                          "five");
  check_format_conversion("console.log in %j toJSON", "%j", "toJSON", conversion_logs, "5");
}

/* A compiled error render (scr_insp_error_node) at the top level whose
 * cause has a getter whose result render fails inside a frame: the contained failure leaks
 * Node's indentation for the rest of that call, and the call's end is the
 * end of it, so the next inspection starts at column 0. */
static ScrDyn *getter_failing_frame(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *value = parsed("{\"a\":1}");
  scr_dyn_obj_set(value, "b", 1, object_with_throwing_custom());
  return value;
}

static void failure_error_entry_indent(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  static const char frames[] = "Error: boom\n    at run (file.js:1:1)";
  ScrStr *stack = scr_str_new(frames, sizeof frames - 1);
  scr_error_set_stack(error, stack);
  scr_str_release(stack);
  /* The cause renders through the object walk, whose accessor runs the
   * getter under getters: true. */
  ScrDyn *cause = object_with_accessor("detail", getter_failing_frame);
  scr_error_define_cause(error, cause);
  scr_dyn_release(cause);
  double previous = scr_insp_getters(1);
  ScrStr *text = scr_insp_error_node(error, 0, 2);
  scr_insp_getters(previous);
  static const char needle[] = "Inspection threw";
  bool contained = false;
  for (size_t i = 0; text && !contained && i + sizeof needle - 1 <= text->len; i++)
    contained = memcmp(text->data + i, needle, sizeof needle - 1) == 0;
  total++;
  if (!contained || scr_exc_pending()) {
    failed++;
    fprintf(stderr, "MISMATCH error entry: expected a contained getter failure, found %.*s\n",
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  ScrDyn *plain = parsed("{\"a\":{\"b\":1}}");
  ScrDyn *narrow = scr_dyn_new_obj();
  scr_dyn_obj_set(narrow, "breakLength", 11, scr_dyn_new_num(1));
  ScrStr *after = scr_insp_inspect(plain, narrow, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  static const char expected[] = "{\n  a: {\n    b: 1\n  }\n}";
  total++;
  if (!after || after->len != sizeof expected - 1 || memcmp(after->data, expected, after->len) != 0) {
    failed++;
    fprintf(stderr, "MISMATCH indentation after error entry: found %.*s\n", after ? (int)after->len : 6,
            after ? after->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(after);
  scr_dyn_release(narrow);
  scr_dyn_release(plain);
  scr_error_release(error);
}

/* util.inspect's options with an enumerable getter among the keys inspect
 * does not read: getUserOptions spreads them, getter included, into the
 * options a [util.inspect.custom] function receives. */
static long option_getter_runs;
static double custom_saw_extra;

static ScrDyn *option_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  option_getter_runs++;
  return scr_dyn_new_num(7);
}

static ScrDyn *custom_reads_extra(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  custom_saw_extra = -1;
  if (argc >= 2 && args[1]->kind == SCR_DYN_OBJ) {
    ScrDyn *extra = scr_dyn_obj_read(args[1], "extra", 5);
    if (extra && extra->kind == SCR_DYN_NUM) custom_saw_extra = extra->v.num;
    scr_dyn_release(extra);
  }
  ScrStr *text = scr_str_new("custom", 6);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static void failure_user_option_getter(void) {
  static const char key_name[] = "nodejs.util.inspect.custom";
  ScrStr *key_text = scr_str_new(key_name, sizeof key_name - 1);
  ScrSym *key_symbol = scr_sym_for(key_text);
  scr_str_release(key_text);
  ScrDyn *key = scr_dyn_new_symbol(key_symbol);
  scr_sym_release(key_symbol);
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *fn = function_box(custom_reads_extra, 3);
  scr_dyn_symbol_key_set(object, key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(key);
  ScrDyn *options = object_with_accessor("extra", option_getter);
  option_getter_runs = 0;
  custom_saw_extra = 0;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  total++;
  bool ok = text != NULL && !scr_exc_pending() && text->len == 6 &&
            memcmp(text->data, "custom", 6) == 0 && option_getter_runs >= 1 && custom_saw_extra == 7;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH user option getter: expected 'custom' with extra 7 from the getter, "
                    "found %.*s, %ld getter run(s), extra %g\n",
            text ? (int)text->len : 6, text ? text->data : "(null)", option_getter_runs,
            custom_saw_extra);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* showHidden lists inherited properties layer by layer, and an inherited
 * value's custom inspector is program code: here it unlinks the object's
 * prototype, which drops the last reference to the layer being listed.
 * The walk holds the layer for its pass (Node v24:
 * `{ own: 1, a: X, b: 2 }`). */
static ScrDyn *unlink_subject;

static ScrDyn *custom_unlinks_prototype(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  scr_dyn_release(scr_dyn_set_prototype(unlink_subject, scr_dyn_new_null()));
  ScrStr *text = scr_str_new("X", 1);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static void failure_proto_layer_unlinked(void) {
  ScrDyn *object = parsed("{\"own\":1}");
  ScrDyn *inherited = scr_dyn_new_obj();
  ScrDyn *key = custom_symbol_key();
  ScrDyn *fn = function_box(custom_unlinks_prototype, 0);
  scr_dyn_symbol_key_set(inherited, key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(key);
  ScrDyn *proto = scr_dyn_new_obj();
  scr_dyn_obj_set(proto, "a", 1, inherited);
  scr_dyn_obj_set(proto, "b", 1, scr_dyn_new_num(2));
  scr_dyn_release(scr_dyn_set_prototype(object, proto));
  scr_dyn_release(proto); /* the object's link is the layer's one reference */
  unlink_subject = object;
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  static const char expected[] = "{ own: 1, a: X, b: 2 }";
  total++;
  if (!text || scr_exc_pending() || text->len != sizeof expected - 1 ||
      memcmp(text->data, expected, text->len) != 0) {
    failed++;
    fprintf(stderr, "MISMATCH prototype layer unlinked: expected %s, found %.*s\n", expected,
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  unlink_subject = NULL;
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* A compiled getter's try (lower-inspect.ts): mark, render the result in
 * this walk, unwind; the catch unwinds too and answers the threw label. A
 * result render that fails marks the open frame as it fails; the caught
 * failure must not end that frame's own render (its end would answer NULL
 * with no exception pending). */
static void failure_unwind_frame_mark(void) {
  scr_insp_begin(1);
  scr_insp_mark();
  static const char message[] = "result threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  scr_insp_entry(NULL, false); /* the failed result's entry marks the frame */
  ScrCaught *caught = scr_exc_take();
  scr_caught_release(caught);
  scr_insp_unwind();
  ScrStr *label = scr_str_new("[Getter: <Inspection threw>]", 28);
  scr_insp_entry(label, false);
  scr_str_release(label);
  ScrStr *base = scr_str_new("", 0);
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *text = scr_insp_end(base, b0, b1, 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  static const char expected[] = "{ [Getter: <Inspection threw>] }";
  total++;
  if (!text || scr_exc_pending() || text->len != sizeof expected - 1 ||
      memcmp(text->data, expected, text->len) != 0) {
    failed++;
    fprintf(stderr, "MISMATCH unwind frame mark: expected %s, found %.*s (pending %d)\n", expected,
            text ? (int)text->len : 6, text ? text->data : "(null)", (int)scr_exc_pending());
    scr_exc_clear();
  }
  scr_str_release(text);
}

/* ── round 17 ──────────────────────────────────────────────────────── */
static ScrDyn *string_answer(const char *text) {
  ScrStr *str = scr_str_new(text, strlen(text));
  ScrDyn *out = scr_dyn_new_str(str);
  scr_str_release(str);
  return out;
}

static ScrDyn *to_primitive_answer(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return string_answer("prim");
}

static ScrDyn *throwing_to_string_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "toString getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* %s over an object with its own Symbol.toPrimitive and a toString getter
 * that throws: Node's hasBuiltInToString gets value.toString first, so the
 * getter's throw leaves util.format (Node v24 throws 'toString getter
 * threw'). */
static void check_format_to_string_before_to_primitive(void) {
  ScrStr *name = scr_str_new("toPrimitive", 11);
  scr_sym_release(scr_sym_well_known(name));
  scr_str_release(name);
  ScrDyn *value = object_with_accessor("toString", throwing_to_string_getter);
  ScrDyn *fn = function_box(to_primitive_answer, 1);
  scr_dyn_symbol_key_set(value, (ScrDyn *)scr_dyn_to_primitive_symbol(), fn);
  scr_dyn_release(fn);
  ScrDyn *format = string_answer("%s");
  ScrDyn *args[2] = {format, value};
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrStr *text = scr_insp_format(args, 2, &o);
  total++;
  bool ok = text == NULL && pending_is_named_error("toString getter threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %%s toString before toPrimitive: expected the getter's error, found %.*s\n",
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
  scr_dyn_release(value);
}

/* A Proxy `constructor` whose get trap throws for `prototype`: Node's
 * `?.value?.prototype` runs the trap, so the throw leaves the inspection and
 * the hook never runs (Node v24: 'trap threw', 0 hook calls). */
static ScrDyn *prototype_trap_throws(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  if (argc >= 2 && args[1]->kind == SCR_DYN_STR && args[1]->v.str->len == 9 &&
      memcmp(args[1]->v.str->data, "prototype", 9) == 0) {
    static const char message[] = "trap threw";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  return scr_dyn_undefined();
}

void scr_dyn_proxy_install(void); /* scr_dyn_proxy_ops.c */

static void check_custom_proxy_constructor(void) {
  scr_dyn_proxy_install(); /* as a program that creates a Proxy does */
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "get", 3, function_box(prototype_trap_throws, 3));
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "constructor", 11, proxy);
  set_counting_custom(object);
  ScrDyn *options = scr_dyn_new_obj();
  custom_calls = 0;
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text == NULL && custom_calls == 0 && pending_is_named_error("trap threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH custom proxy constructor: expected the trap's error and no hook call, "
                    "found %s, %ld call(s)\n",
            text ? "text" : "no text", custom_calls);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* `constructor: Function` with a hook: Function.prototype is never the
 * object, so the hook runs (Node v24: '1' here) rather than a refusal. */
static void check_custom_function_constructor(void) {
  ScrDyn *some_function = function_box(counting_custom, 0);
  ScrDyn *function_ctor = scr_dyn_fn_get(some_function, "constructor", 11);
  scr_dyn_release(some_function);
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "constructor", 11, function_ctor);
  set_counting_custom(object);
  ScrDyn *options = scr_dyn_new_obj();
  custom_calls = 0;
  total++;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text != NULL && !scr_exc_pending() && custom_calls == 1 && text->len == 1 &&
            text->data[0] == '1';
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH custom Function constructor: expected the hook's '1', found %.*s, %ld "
                    "call(s), pending %d\n",
            text ? (int)text->len : 6, text ? text->data : "(null)", custom_calls,
            (int)scr_exc_pending());
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* %s and Symbol.toPrimitive, by Node's hasBuiltInToString (each case's
 * answer checked with Node v24):
 * - a throwing Symbol.toPrimitive getter: its error leaves util.format;
 * - a getter that answers undefined after making toString 3: the built-in
 *   toString owns the conversion, so the object inspects: { toString: 3 };
 * - a getter that makes toString 3 and answers a function: the program
 *   owns it, and String(value) runs the getter again and calls 'prim';
 * - the same function answering an object: Node's TypeError. */
static long to_primitive_gets;
static ScrDyn *to_primitive_subject;

static ScrDyn *to_primitive_throws(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char message[] = "toPrimitive getter threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *object_answer(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_new_obj();
}

static int to_primitive_mode; /* 0 undefined, 1 'prim', 2 an object */

static ScrDyn *to_primitive_rewrites(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  to_primitive_gets++;
  scr_dyn_obj_set(to_primitive_subject, "toString", 8, scr_dyn_new_num(3));
  if (to_primitive_mode == 0) return scr_dyn_undefined();
  return to_primitive_mode == 1 ? function_box(to_primitive_answer, 1) : function_box(object_answer, 1);
}

static ScrStr *format_s_with_to_primitive_getter(ScrDyn *(*getter)(ScrClosure *, ScrDyn *const *, size_t)) {
  ScrStr *name = scr_str_new("toPrimitive", 11);
  scr_sym_release(scr_sym_well_known(name));
  scr_str_release(name);
  ScrDyn *value = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(getter, 0));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  scr_dyn_release(
      scr_dyn_define_property(value, (ScrDyn *)scr_dyn_to_primitive_symbol(), descriptor));
  scr_dyn_release(descriptor);
  to_primitive_subject = value;
  to_primitive_gets = 0;
  ScrDyn *format = string_answer("%s");
  ScrDyn *args[2] = {format, value};
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrStr *text = scr_insp_format(args, 2, &o);
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
  to_primitive_subject = NULL;
  scr_dyn_release(value);
  return text;
}

static void check_text(const char *what, ScrStr *text, const char *expected, long gets, long want_gets) {
  total++;
  bool ok = text != NULL && !scr_exc_pending() && text->len == strlen(expected) &&
            memcmp(text->data, expected, text->len) == 0 && gets == want_gets;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected %s (%ld get(s)), found %.*s (%ld get(s))\n", what, expected,
            want_gets, text ? (int)text->len : 6, text ? text->data : "(null)", gets);
    scr_exc_clear();
  }
  scr_str_release(text);
}

static void check_format_to_primitive(void) {
  ScrStr *text = format_s_with_to_primitive_getter(to_primitive_throws);
  total++;
  if (!(text == NULL && pending_is_named_error("toPrimitive getter threw"))) {
    failed++;
    fprintf(stderr, "MISMATCH %%s throwing toPrimitive getter: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  to_primitive_mode = 0;
  text = format_s_with_to_primitive_getter(to_primitive_rewrites);
  check_text("%s toPrimitive getter answering undefined", text, "{ toString: 3 }", to_primitive_gets, 1);
  to_primitive_mode = 1;
  text = format_s_with_to_primitive_getter(to_primitive_rewrites);
  check_text("%s toPrimitive getter answering a function", text, "prim", to_primitive_gets, 2);
  to_primitive_mode = 2;
  text = format_s_with_to_primitive_getter(to_primitive_rewrites);
  long gets = to_primitive_gets;
  total++;
  if (!(text == NULL && gets == 2 && pending_is_named_error("Cannot convert object to primitive value"))) {
    failed++;
    fprintf(stderr, "MISMATCH %%s toPrimitive answering an object: found %.*s, %ld get(s)\n",
            text ? (int)text->len : 6, text ? text->data : "(null)", gets);
    scr_exc_clear();
  }
  scr_str_release(text);
}

static void failure_round17(void) {
  check_format_to_primitive();
  check_format_to_string_before_to_primitive();
  check_custom_proxy_constructor();
  check_custom_function_constructor();
}

/* ── typed views whose build throws ──────────────────────────────────
 * scr_dyn_typed_ref_materialize answers a retained undefined, not NULL,
 * when the view's build throws: every inspector caller must stop on the
 * pending exception rather than read the undefined as a view, compose text
 * around it, or run program code (option getters) over it. */
static bool view_builds; /* lets a view build once, to be linked */

static ScrDyn *throwing_materialize(void *value) {
  (void)value;
  if (view_builds) return scr_dyn_new_obj();
  static const char message[] = "view threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *throwing_view(void) {
  static int storage;
  static const char key[] = "test:ThrowingView";
  return scr_dyn_new_typed_ref(&storage, view_retain, view_release, key, sizeof key - 1,
                               throwing_materialize, ref_commit);
}

static void expect_view_threw(const char *what, ScrStr *text) {
  total++;
  bool ok = text == NULL && pending_is_named_error("view threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected no text and the view's error, found %.*s\n", what,
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
}

/* showHidden over an object whose prototype is a typed view that cannot be
 * built: the inherited listing fails, and the render with it. The object
 * has no own key, so no frame of its own would drop the failure later. */
static void check_view_prototype(void) {
  ScrDyn *object = scr_dyn_new_obj();
  ScrDyn *view = throwing_view();
  /* Linking a typed prototype builds its view once; the render's build is
   * the one that throws. */
  view_builds = true;
  ScrDyn *set = scr_dyn_set_prototype(object, view);
  view_builds = false;
  if (!set || scr_exc_pending()) {
    fprintf(stderr, "failure case: the typed prototype was not linked\n");
    exit(2);
  }
  scr_dyn_release(set);
  scr_dyn_release(view);
  /* util.format's %o: a showHidden render whose entry holds the boundary
   * rule (text with an exception pending is an assertion failure). */
  ScrStr *text = scr_insp_dyn_hidden(object, 2);
  expect_view_threw("typed prototype view", text);
  scr_dyn_release(scr_dyn_set_prototype(object, scr_dyn_new_null()));
  scr_dyn_release(object);
}

/* inspect.styles replaced by a typed view that cannot be built: a colored
 * render fails with the view's error, not a property-read TypeError over
 * the undefined the build answered. */
static void check_view_styles(void) {
  ScrDyn *inspect = scr_insp_inspect_function();
  ScrDyn *table = scr_dyn_function_properties(inspect);
  ScrDyn *saved = scr_dyn_obj_read(table, "styles", 6);
  scr_dyn_obj_set(table, "styles", 6, throwing_view());
  ScrDyn *value = scr_dyn_new_num(1);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *colors = scr_dyn_new_bool(true);
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), colors, 4);
  expect_view_threw("typed inspect.styles", text);
  scr_dyn_obj_set(table, "styles", 6, saved);
  scr_dyn_release(colors);
  scr_dyn_release(options);
  scr_dyn_release(value);
  scr_dyn_release(table);
  scr_dyn_release(inspect);
}

/* console.table over a typed view that cannot be built: the cell fails
 * before any of the console's option getters runs. */
static void check_view_table_cell(void) {
  ScrDyn *view = throwing_view();
  /* A `depth` getter (counted), which the console's options read. */
  ScrDyn *options = object_with_accessor("depth", counting_getter);
  getter_runs = 0;
  ScrStr *text = scr_insp_table_cell(view, options, 0);
  long runs = getter_runs;
  expect_view_threw("typed table cell", text);
  total++;
  if (runs != 0) {
    failed++;
    fprintf(stderr, "MISMATCH typed table cell: an option getter ran %ld time(s)\n", runs);
  }
  scr_dyn_release(options);
  scr_dyn_release(view);
}

/* util.inspect.defaultOptions assigned a typed view that cannot be built:
 * the setter answers the view's error instead of finishing over undefined. */
static void check_view_default_options(void) {
  ScrDyn *inspect = scr_insp_inspect_function();
  ScrDyn *table = scr_dyn_function_properties(inspect);
  size_t at = scr_dyn_obj_index_of(table, "defaultOptions", 14);
  ScrDyn *setter = at != SIZE_MAX ? scr_dyn_obj_prop_at(table, at).setter : NULL;
  if (!setter) {
    fprintf(stderr, "failure case: util.inspect.defaultOptions has no setter\n");
    exit(2);
  }
  ScrDyn *view = throwing_view();
  ScrDyn *argv[1] = {view};
  ScrDyn *result = scr_dyn_call(setter, argv, 1, "set defaultOptions");
  total++;
  bool ok = result == NULL && pending_is_named_error("view threw");
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH typed defaultOptions: expected the view's error, found %s\n",
            result ? "an answer" : "no answer");
    scr_exc_clear();
  }
  scr_dyn_release(result);
  scr_dyn_release(view);
  scr_dyn_release(table);
  scr_dyn_release(inspect);
}

/* An error whose view is a typed reference that cannot be built: whether it
 * has a cause answers no with the view's error pending (the compiled caller
 * checks after insp.errorHasCause), and the cause itself answers no text
 * with that error instead of printing `[cause]: undefined`. */
static void check_view_error_cause(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  ScrDyn *view = throwing_view();
  scr_errdyn_put(error, view);
  bool has = scr_insp_error_has_cause(error);
  bool has_ok = !has && pending_is_named_error("view threw");
  total++;
  if (!has_ok) {
    failed++;
    fprintf(stderr, "MISMATCH typed error view: has_cause answered %d\n", (int)has);
    scr_exc_clear();
  }
  ScrStr *text = scr_insp_error_cause(error, 1, 2);
  expect_view_threw("typed error view cause", text);
  scr_dyn_release(view);
  scr_error_release(error);
}

/* inspect.colors replaced by a typed view that cannot be built, and one
 * color pair replaced the same way: a colored render fails with the view's
 * error rather than a property read over undefined. */
static void check_view_colors(bool pair_only) {
  ScrDyn *inspect = scr_insp_inspect_function();
  ScrDyn *table = scr_dyn_function_properties(inspect);
  ScrDyn *saved = scr_dyn_obj_read(table, "colors", 6);
  ScrDyn *colors = NULL;
  ScrDyn *saved_pair = NULL;
  if (pair_only) {
    /* number is styled yellow; the yellow pair is the one that fails. */
    colors = scr_dyn_retain(saved);
    saved_pair = scr_dyn_obj_read(colors, "yellow", 6);
    scr_dyn_obj_set(colors, "yellow", 6, throwing_view());
  } else {
    scr_dyn_obj_set(table, "colors", 6, throwing_view());
  }
  ScrDyn *value = scr_dyn_new_num(1);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *on = scr_dyn_new_bool(true);
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), on, 4);
  expect_view_threw(pair_only ? "typed color pair" : "typed inspect.colors", text);
  if (pair_only) {
    scr_dyn_obj_set(colors, "yellow", 6, saved_pair);
    scr_dyn_release(colors);
    scr_dyn_release(saved);
  } else {
    scr_dyn_obj_set(table, "colors", 6, saved);
  }
  scr_dyn_release(on);
  scr_dyn_release(options);
  scr_dyn_release(value);
  scr_dyn_release(table);
  scr_dyn_release(inspect);
}

/* util.inspect's options as a typed view that cannot be built: no text,
 * the view's error, and nothing the read retained left behind (LSan). */
static void check_view_options(void) {
  ScrDyn *value = parsed("{\"a\":1}");
  ScrDyn *options = throwing_view();
  ScrStr *text = scr_insp_inspect(value, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  expect_view_threw("typed inspect options", text);
  scr_dyn_release(options);
  scr_dyn_release(value);
}

/* console.table whose properties argument is a typed view that cannot be
 * built: the view's error stands, not the table's SC2020 refusal over the
 * undefined the build answered. */
static void check_view_console_table(void) {
  ScrDyn *view = throwing_view();
  ScrDyn *data = parsed("[{\"a\":1}]");
  scr_console_table(data, view);
  scr_dyn_release(data);
  total++;
  if (!pending_is_named_error("view threw")) {
    failed++;
    fprintf(stderr, "MISMATCH typed console.table: expected the view's error\n");
    scr_exc_clear();
  }
  scr_dyn_release(view);
}

static void failure_throwing_views(void) {
  check_view_options();
  check_view_console_table();
  check_view_colors(false);
  check_view_colors(true);
  check_view_prototype();
  check_view_styles();
  check_view_table_cell();
  check_view_default_options();
  check_view_error_cause();
}

/* An error whose non-enumerable `cause` and `errors` are accessors: Node's
 * formatError lists them like data keys, rendered as accessors (Node v24:
 * `[cause]: [Getter]`, `[errors]: [Getter]`; with getters: true,
 * `[cause]: [Getter: 42]`). */
static ScrDyn *answer_42(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(42);
}

static void define_hidden_accessor(ScrDyn *object, const char *name,
                                   ScrDyn *(*getter)(ScrClosure *, ScrDyn *const *, size_t)) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(getter, 0));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *key = string_answer(name);
  scr_dyn_release(scr_dyn_define_property(object, key, descriptor));
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
}

static bool text_has(const ScrStr *text, const char *needle) {
  size_t n = strlen(needle);
  for (size_t i = 0; text && i + n <= text->len; i++)
    if (memcmp(text->data + i, needle, n) == 0) return true;
  return false;
}

static ScrDyn *answer_array(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return parsed("[1]");
}

static void failure_error_accessor_hidden(void) {
  ScrDyn *error = new_error("boom");
  define_hidden_accessor(error, "cause", answer_42);
  /* formatError lists an accessor `errors` when its getter answers an
   * array (one that answers 42 is left out: round 20). */
  define_hidden_accessor(error, "errors", answer_array);
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *text = scr_insp_inspect(error, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  total++;
  if (!text || scr_exc_pending() || !text_has(text, "[cause]: [Getter]") ||
      !text_has(text, "[errors]: [Getter]")) {
    failed++;
    fprintf(stderr, "MISMATCH error accessor cause: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_obj_set(options, "getters", 7, scr_dyn_new_bool(true));
  text = scr_insp_inspect(error, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  total++;
  if (!text || scr_exc_pending() || !text_has(text, "[cause]: [Getter: 42]")) {
    failed++;
    fprintf(stderr, "MISMATCH error accessor cause with getters: found %.*s\n",
            text ? (int)text->len : 6, text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(error);
}

/* ── round 19 ──────────────────────────────────────────────────────── */
static ScrDyn *conversion_answer_own(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return string_answer("own conversion");
}

static ScrDyn *answer_7(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(7);
}

static void define_accessor(ScrDyn *object, const char *name, bool enumerable,
                            ScrDyn *(*getter)(ScrClosure *, ScrDyn *const *, size_t)) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(getter, 0));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(enumerable));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *key = string_answer(name);
  scr_dyn_release(scr_dyn_define_property(object, key, descriptor));
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
}

static void expect_contains(const char *what, ScrStr *text, const char *needle) {
  total++;
  if (!text || scr_exc_pending() || !text_has(text, needle)) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected %s in %.*s\n", what, needle, text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
}

/* An enumerable own accessor on an Error, and an AssertionError's `actual`
 * as an accessor under showHidden: they render as accessors (Node v24:
 * `detail: [Getter]`), never as a value the accessor does not have. */
static void check_error_accessor_entries(void) {
  ScrDyn *error = new_error("boom");
  define_accessor(error, "detail", true, answer_7);
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *text = scr_insp_inspect(error, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  expect_contains("error enumerable accessor", text, "detail: [Getter]");
  scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
  text = scr_insp_inspect(error, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  expect_contains("error enumerable accessor (showHidden)", text, "detail: [Getter]");
  scr_dyn_release(error);
  ScrDyn *assertion = new_error("assert failed");
  ScrStr *name = scr_str_new("AssertionError", 14);
  scr_dyn_obj_set(assertion, "name", 4, scr_dyn_new_str(name));
  scr_str_release(name);
  define_accessor(assertion, "actual", true, answer_7);
  text = scr_insp_inspect(assertion, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  expect_contains("AssertionError actual accessor (showHidden)", text, "actual: [Getter]");
  scr_dyn_release(assertion);
  scr_dyn_release(options);
}

/* A compiled error subclass (its view an object) whose `cause` is a
 * non-enumerable accessor: `[cause]: [Getter]`, as Node prints it. */
static void check_error_subclass_accessor_cause(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  ScrDyn *view = scr_dyn_new_obj();
  define_accessor(view, "cause", false, answer_7);
  scr_errdyn_put(error, view);
  total++;
  if (!scr_insp_error_has_cause(error) || scr_exc_pending()) {
    failed++;
    fprintf(stderr, "MISMATCH error subclass accessor cause: has_cause answered no\n");
    scr_exc_clear();
  }
  ScrStr *text = scr_insp_error_cause(error, 1, 2);
  static const char expected[] = "[cause]: [Getter]";
  total++;
  if (!text || scr_exc_pending() || text->len != sizeof expected - 1 ||
      memcmp(text->data, expected, text->len) != 0) {
    failed++;
    fprintf(stderr, "MISMATCH error subclass accessor cause: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(view);
  scr_error_release(error);
}

/* The cause's own render fails (a custom inspector throws): the cause entry
 * answers no text with that exception, and nothing is composed around it. */
static void check_error_cause_render_fails(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  ScrDyn *cause = object_with_throwing_custom();
  scr_error_define_cause(error, cause);
  scr_dyn_release(cause);
  ScrStr *text = scr_insp_error_cause(error, 1, 2);
  total++;
  if (!(text == NULL && pending_is_named_error("custom threw"))) {
    failed++;
    fprintf(stderr, "MISMATCH error cause render fails: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_error_release(error);
}

/* A Map entries iterator whose first key's custom inspector clears the map:
 * the pair's value was read before the key rendered, so no read lands on a
 * slot that left the map (which traps). */
static ScrDyn *map_to_clear;

static ScrDyn *custom_clears_map(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  scr_map_clear((ScrMap *)map_to_clear->v.handle.ptr); /* map.clear() */
  return string_answer("key");
}

/* Node's previewEntries snapshot: { k1 => 1, 'b' => 2 }, where k1's custom
 * inspector clears the map and answers 'key'. The entries listed (and the
 * "... more items" count) are the ones there when the render began (Node
 * v24's output, each case). */
static ScrDyn *two_entry_map(void) {
  ScrMap *map = scr_map_new(SCR_MAP_KEY_DYN, SCR_MAP_VAL_REF, &scr_map_dyn_map_ops);
  ScrDyn *key = scr_dyn_new_obj();
  ScrDyn *custom_key = custom_symbol_key();
  ScrDyn *fn = function_box(custom_clears_map, 0);
  scr_dyn_symbol_key_set(key, custom_key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(custom_key);
  ScrDyn *value = scr_dyn_new_num(1);
  scr_map_dyn_set(map, key, value, false);
  scr_dyn_release(value);
  scr_dyn_release(key);
  key = string_answer("b");
  value = scr_dyn_new_num(2);
  scr_map_dyn_set(map, key, value, false);
  scr_dyn_release(value);
  scr_dyn_release(key);
  ScrDyn *boxed = scr_dyn_native_map(map);
  scr_map_release(map);
  return boxed;
}

static void check_iterator_snapshot(const char *what, unsigned selection, double max_length,
                                    const char *expected) {
  ScrDyn *boxed = two_entry_map();
  map_to_clear = boxed;
  ScrDyn *iterator = scr_dyn_native_handle_iterator(boxed, selection);
  ScrDyn *options = scr_dyn_new_obj();
  if (max_length >= 0) scr_dyn_obj_set(options, "maxArrayLength", 14, scr_dyn_new_num(max_length));
  ScrStr *text = iterator ? scr_insp_inspect(iterator, options, scr_dyn_undefined(),
                                            scr_dyn_undefined(), 2)
                          : NULL;
  check_text(what, text, expected, 0, 0);
  map_to_clear = NULL;
  scr_dyn_release(options);
  scr_dyn_release(iterator);
  scr_dyn_release(boxed);
}

static void check_iterator_key_clears_map(void) {
  check_iterator_snapshot("map entries iterator key clears the map", 2, -1,
                          "[Map Entries] { [ key, 1 ], [ 'b', 2 ] }");
  check_iterator_snapshot("map keys iterator key clears the map", 1, -1, "[Map Iterator] { key, 'b' }");
  check_iterator_snapshot("map entries iterator at maxArrayLength 1", 2, 1,
                          "[Map Entries] { [ key, 1 ], ... 1 more item }");
}

/* The console's inspectOptions with `colors` as an own accessor: Node reads
 * it with a get, so the getter runs and its answer decides. Rendering
 * answers the colors (colorMode does not override them), and the console
 * constructor refuses colorMode beside them. */
static ScrDyn *answer_true(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  getter_runs++;
  return scr_dyn_new_bool(true);
}

static void check_console_colors_accessor(void) {
  ScrDyn *options = scr_dyn_new_obj();
  define_accessor(options, "colors", true, answer_true);
  ScrDyn *pack = parsed("[1]");
  getter_runs = 0;
  ScrStr *text = scr_insp_console_format(pack, options, "console.log", 2 /* colorMode false */);
  expect_contains("console colors accessor", text, "\x1b[33m1\x1b[39m");
  scr_dyn_release(pack);
  ScrDyn *mode = scr_dyn_new_bool(true);
  ScrDyn *console = scr_console_new(1, 2, false, scr_dyn_undefined(), options, mode, false);
  total++;
  if (!(console == NULL &&
        pending_is_named_error("Option \"options.inspectOptions.color\" cannot be used in "
                               "combination with option \"colorMode\""))) {
    failed++;
    fprintf(stderr, "MISMATCH console constructor colors accessor: expected the incompatible pair\n");
    scr_exc_clear();
  }
  scr_dyn_release(console);
  scr_dyn_release(mode);
  scr_dyn_release(options);
}

/* %s over a Proxy whose target has a throwing Symbol.toPrimitive getter:
 * Node asks the target (no trap runs) and the getter's throw leaves
 * util.format. An Error with its own toString converts with it ('own
 * conversion'); a plain Error inspects. */
static void check_format_proxy_and_errors(void) {
  ScrStr *name = scr_str_new("toPrimitive", 11);
  scr_sym_release(scr_sym_well_known(name));
  scr_str_release(name);
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(to_primitive_throws, 0));
  scr_dyn_release(
      scr_dyn_define_property(target, (ScrDyn *)scr_dyn_to_primitive_symbol(), descriptor));
  scr_dyn_release(descriptor);
  ScrDyn *handler = scr_dyn_new_obj();
  ScrDyn *proxy = scr_dyn_proxy_new(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *format = string_answer("%s");
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrDyn *args[2] = {format, proxy};
  ScrStr *text = scr_insp_format(args, 2, &o);
  total++;
  if (!(text == NULL && pending_is_named_error("toPrimitive getter threw"))) {
    failed++;
    fprintf(stderr, "MISMATCH %%s proxy target toPrimitive: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(proxy);
  ScrDyn *own = new_error("boom");
  scr_dyn_obj_set(own, "toString", 8, function_box(conversion_answer_own, 0));
  args[1] = own;
  text = scr_insp_format(args, 2, &o);
  check_text("%s error with its own toString", text, "own conversion", 0, 0);
  scr_dyn_release(own);
  ScrDyn *plain = new_error("boom");
  args[1] = plain;
  text = scr_insp_format(args, 2, &o);
  /* Error.prototype's toString is a built-in's (its constructor is Error):
   * %s inspects, as util.inspect does, rather than printing "Error: boom". */
  ScrDyn *no_options = scr_dyn_new_obj();
  ScrStr *inspected = scr_insp_inspect(plain, no_options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  total++;
  if (!text || !inspected || scr_exc_pending() || text->len != inspected->len ||
      memcmp(text->data, inspected->data, text->len) != 0 ||
      (text->len == 11 && memcmp(text->data, "Error: boom", 11) == 0)) {
    failed++;
    fprintf(stderr, "MISMATCH %%s plain error inspects: found %.*s, inspect %.*s\n",
            text ? (int)text->len : 6, text ? text->data : "(null)",
            inspected ? (int)inspected->len : 6, inspected ? inspected->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_str_release(inspected);
  scr_dyn_release(no_options);
  scr_dyn_release(plain);
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
}

/* console.dir over an instance whose inspectOptions hold a key inspect does
 * not read ({ token: 1, depth: 0, customInspect: true }) and a call that
 * gives { depth: 5 }: Node spreads both into one object, so the custom
 * function's depth and its options' pass-through are the call's (Node v24:
 * "depth 5 options.depth 5 token 1 colors undefined custom true", over a
 * stream that is not a terminal, and the keys in getUserOptions' order). */
typedef struct {
  char data[1024];
  size_t len;
} TextBuf;

static void text_put(TextBuf *b, const char *bytes, size_t n) {
  if (b->len + n >= sizeof b->data) n = sizeof b->data - 1 - b->len;
  memcpy(b->data + b->len, bytes, n);
  b->len += n;
}

static void describe_value(TextBuf *b, const char *label, const ScrDyn *v) {
  char line[96];
  int n;
  if (v && v->kind == SCR_DYN_NUM) n = snprintf(line, sizeof line, "%s %g ", label, v->v.num);
  else if (v && v->kind == SCR_DYN_BOOL) n = snprintf(line, sizeof line, "%s %s ", label, v->v.b ? "true" : "false");
  else n = snprintf(line, sizeof line, "%s %s ", label, v && v->kind != SCR_DYN_UNDEF ? "?" : "undefined");
  text_put(b, line, (size_t)n);
}

static ScrDyn *custom_reports_options(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  TextBuf b = {{0}, 0};
  describe_value(&b, "depth", argc > 0 ? args[0] : NULL);
  const ScrDyn *o = argc > 1 ? args[1] : NULL;
  static const char *const keys[] = {"depth", "token", "colors", "customInspect"};
  static const char *const labels[] = {"options.depth", "token", "colors", "custom"};
  for (size_t i = 0; i < 4; i++) {
    ScrDyn *v = o && o->kind == SCR_DYN_OBJ ? scr_dyn_obj_read(o, keys[i], strlen(keys[i])) : NULL;
    describe_value(&b, labels[i], v);
    scr_dyn_release(v);
  }
  text_put(&b, "keys", 4);
  for (size_t i = 0; o && o->kind == SCR_DYN_OBJ && i < scr_dyn_obj_count(o); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(o, i);
    text_put(&b, i ? "," : " ", 1);
    text_put(&b, ent.key, ent.key_len);
  }
  ScrStr *text = scr_str_new(b.data, b.len);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

static void check_user_options_merge(void) {
  ScrDyn *instance = parsed("{\"token\":1,\"depth\":0,\"customInspect\":true}");
  ScrDyn *call = parsed("{\"depth\":5}");
  ScrDyn *value = scr_dyn_new_obj();
  ScrDyn *custom_key = custom_symbol_key();
  ScrDyn *fn = function_box(custom_reports_options, 2);
  scr_dyn_symbol_key_set(value, custom_key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(custom_key);
  ScrStr *text = scr_insp_console_inspect(value, instance, call, 2, 3 /* 'auto', not a terminal */);
  check_text("console.dir spreads its option layers", text,
             "depth 5 options.depth 5 token 1 colors undefined custom true keys "
             "stylize,showHidden,depth,colors,customInspect,showProxy,maxArrayLength,"
             "maxStringLength,breakLength,compact,sorted,getters,numericSeparator,token",
             0, 0);
  scr_dyn_release(value);
  scr_dyn_release(call);
  scr_dyn_release(instance);
}

/* The layer an option getter edits: the property it lends is removed while
 * the spread's read runs, exactly as `delete options.token` in a getter. */
static ScrDyn *deleting_option_layer;

static ScrDyn *deleting_option_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  if (deleting_option_layer) {
    ScrStr *key = scr_str_new("token", 5);
    scr_dyn_obj_delete_field(deleting_option_layer, key);
    scr_str_release(key);
  }
  return scr_dyn_new_num(1);
}

/* An options layer whose enumerable, configurable accessor `token` deletes
 * the key it lends, followed by `count` plain options: a spread copies the
 * layer's own keys before reading any (Node's [[OwnPropertyKeys]]), so the
 * read of `token` cannot shift the option after it out of the walk and
 * leave it unread. */
static ScrDyn *deleting_option_layer_object(const char *const *keys, const double *values,
                                            size_t count) {
  ScrDyn *layer = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3, function_box(deleting_option_getter, 0));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrStr *text = scr_str_new("token", 5);
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *defined = scr_dyn_define_property(layer, key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
  for (size_t i = 0; i < count; i++)
    scr_dyn_obj_set(layer, keys[i], strlen(keys[i]), scr_dyn_new_num(values[i]));
  return layer;
}

/* A custom inspect that answers the pass-through options it was handed: the
 * ones the deleted option's neighbour shifted out of a live walk. */
static ScrDyn *ctx_reports_options(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  const ScrDyn *o = argc > 1 ? args[1] : NULL;
  static const char *const keys[] = {"alpha", "beta"};
  char line[64];
  int n = 0;
  for (size_t i = 0; i < 2; i++) {
    ScrDyn *v = o && o->kind == SCR_DYN_OBJ ? scr_dyn_obj_read(o, keys[i], strlen(keys[i])) : NULL;
    n += snprintf(line + n, sizeof line - (size_t)n, "%s%s %g", i ? " " : "", keys[i],
                  v && v->kind == SCR_DYN_NUM ? v->v.num : -1.0);
    scr_dyn_release(v);
  }
  ScrStr *text = scr_str_new(line, (size_t)n);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

/* The option after the one whose getter deleted itself still lands, in
 * console.dir's spread and in the ctx the custom inspect receives. Node
 * v24 prints '{ x: [Object] }' for the first (depth 0 survives the
 * deletion) and hands the custom inspector 'alpha 1 beta 2'. */
static void check_option_spread_snapshot(void) {
  static const char *const depth_key[] = {"depth"};
  static const double depth_value[] = {0};
  ScrDyn *value = parsed("{\"x\":{\"y\":{\"z\":1}}}");
  ScrDyn *instance = deleting_option_layer_object(depth_key, depth_value, 1);
  deleting_option_layer = instance;
  ScrStr *text = scr_insp_console_inspect(value, instance, NULL, 1, 3 /* 'auto', not a terminal */);
  deleting_option_layer = NULL;
  check_text("console.dir keeps the option after a deleted one", text, "{ x: [Object] }", 0, 0);
  scr_dyn_release(instance);
  scr_dyn_release(value);

  static const char *const layer_keys[] = {"alpha", "beta"};
  static const double layer_values[] = {1, 2};
  ScrDyn *layer = deleting_option_layer_object(layer_keys, layer_values, 2);
  ScrDyn *subject = scr_dyn_new_obj();
  ScrDyn *custom_key = custom_symbol_key();
  ScrDyn *fn = function_box(ctx_reports_options, 2);
  scr_dyn_symbol_key_set(subject, custom_key, fn);
  scr_dyn_release(fn);
  scr_dyn_release(custom_key);
  deleting_option_layer = layer;
  text = scr_insp_inspect(subject, layer, NULL, NULL, 2);
  deleting_option_layer = NULL;
  check_text("inspect keeps the option after a deleted one", text, "alpha 1 beta 2", 0, 0);
  scr_dyn_release(subject);
  scr_dyn_release(layer);
}

/* console.dir whose instance options hold a stylize callback and a sorted
 * comparator, and whose call options fail to read (a typed view that
 * cannot be built): the callbacks the instance's read retained are
 * released with the failure (LSan). */
static void check_console_dir_layered_failure(void) {
  ScrDyn *instance = scr_dyn_new_obj();
  scr_dyn_obj_set(instance, "stylize", 7, function_box(stylize_logs, 2));
  scr_dyn_obj_set(instance, "sorted", 6, function_box(comparator_logs, 2));
  ScrDyn *call = throwing_view();
  ScrDyn *value = parsed("{\"a\":1}");
  ScrStr *text = scr_insp_console_inspect(value, instance, call, 2, 0);
  expect_view_threw("console.dir layered options failure", text);
  scr_dyn_release(value);
  scr_dyn_release(call);
  scr_dyn_release(instance);
}

/* %s over an object whose toString getter is the first code to evaluate
 * Symbol.toPrimitive, and installs a hook under it: hasBuiltInToString
 * reads the symbol member after the toString get, so the new hook owns the
 * conversion (Node v24: "late hook", one get). Runs before any other case
 * makes the symbol. */
static ScrDyn *late_hook_subject;
static long late_hook_gets;

static ScrDyn *late_hook_answer(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return string_answer("late hook");
}

static ScrDyn *late_hook_to_string_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  late_hook_gets++;
  ScrStr *name = scr_str_new("toPrimitive", 11);
  scr_sym_release(scr_sym_well_known(name));
  scr_str_release(name);
  const ScrDyn *key = scr_dyn_to_primitive_symbol();
  if (key && late_hook_subject && !scr_dyn_own_symbol_entry(late_hook_subject, key)) {
    ScrDyn *fn = function_box(late_hook_answer, 1);
    scr_dyn_symbol_key_set(late_hook_subject, (ScrDyn *)key, fn);
    scr_dyn_release(fn);
  }
  return scr_dyn_undefined();
}

static void failure_lazy_to_primitive_symbol(void) {
  if (scr_dyn_to_primitive_symbol() != NULL) {
    total++;
    failed++;
    fputs("MISMATCH %s lazily made toPrimitive: the symbol already exists, case inconclusive\n", stderr);
    return;
  }
  ScrDyn *value = object_with_accessor("toString", late_hook_to_string_getter);
  late_hook_subject = value;
  late_hook_gets = 0;
  ScrDyn *format = string_answer("%s");
  ScrDyn *args[2] = {format, value};
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrStr *text = scr_insp_format(args, 2, &o);
  check_text("%s lazily made toPrimitive", text, "late hook", late_hook_gets, 1);
  late_hook_subject = NULL;
  scr_insp_format_options_release(&o);
  scr_dyn_release(format);
  scr_dyn_release(value);
}

static void failure_round19(void) {
  check_error_accessor_entries();
  check_error_subclass_accessor_cause();
  check_error_cause_render_fails();
  check_iterator_key_clears_map();
  check_console_colors_accessor();
  check_format_proxy_and_errors();
  check_user_options_merge();
  check_option_spread_snapshot();
  check_console_dir_layered_failure();
}

/* ── round 20 ──────────────────────────────────────────────────────── */

/* An error with frames: its view registered for the error, so the shared
 * `stack` accessor resolves it (Node: e.stack = 'Error: boom\n    at test'). */
static ScrDyn *stacked_error_view(ScrError **owner, int kind, const char *message,
                                  const char *frames) {
  ScrStr *text = scr_str_new(message, strlen(message));
  ScrError *error = scr_error_new(kind, text);
  scr_str_release(text);
  ScrStr *stack = scr_str_new(frames, strlen(frames));
  scr_error_set_stack(error, stack);
  scr_str_release(stack);
  ScrDyn *view = scr_error_dyn_fields(error);
  scr_errdyn_put(error, view);
  *owner = error;
  return view;
}

/* formatError's `err.errors` get for an own non-enumerable accessor: the
 * getter runs once, the key lists only for an array, and a throw is
 * swallowed (each expectation is Node v24's, with the getter's count). */
static long errors_gets;
static int errors_mode; /* 0: [1], 1: 42, 2: throws */

static ScrDyn *errors_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  errors_gets++;
  if (errors_mode == 0) return parsed("[1]");
  if (errors_mode == 1) return scr_dyn_new_num(42);
  static const char message[] = "errors threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static void check_errors_accessor(const char *what, int mode, const char *option, double option_value,
                                  bool nested, const char *expected, long want_gets) {
  ScrError *owner = NULL;
  ScrDyn *view = stacked_error_view(&owner, SCR_ERR_ERROR, "boom", "Error: boom\n    at test");
  define_hidden_accessor(view, "errors", errors_getter);
  ScrDyn *subject = view;
  if (nested) {
    subject = scr_dyn_new_obj();
    scr_dyn_obj_set(subject, "e", 1, scr_dyn_retain(view));
  }
  ScrDyn *options = scr_dyn_new_obj();
  if (option) {
    ScrDyn *v = !strcmp(option, "getters") ? scr_dyn_new_bool(option_value != 0) : scr_dyn_new_num(option_value);
    scr_dyn_obj_set(options, option, strlen(option), v);
  }
  errors_mode = mode;
  errors_gets = 0;
  ScrStr *text = scr_insp_inspect(subject, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  check_text(what, text, expected, errors_gets, want_gets);
  scr_dyn_release(options);
  if (nested) scr_dyn_release(subject);
  scr_dyn_release(view);
  scr_error_release(owner);
}

/* The console constructor's `inspectOptions.colors` reads: once per
 * distinct stream (one when stderr is stdout, two otherwise), whether or
 * not colorMode was given, and a throwing getter's error propagates. */
static long colors_gets;
static bool colors_throws;

static ScrDyn *colors_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  colors_gets++;
  if (colors_throws) {
    static const char message[] = "colors threw";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static void check_console_colors_reads(const char *what, bool one_target, bool mode_given, bool throws,
                                       long want_gets) {
  ScrDyn *options = scr_dyn_new_obj();
  define_accessor(options, "colors", true, colors_getter);
  ScrDyn *mode = mode_given ? scr_dyn_new_bool(true) : NULL;
  colors_gets = 0;
  colors_throws = throws;
  ScrDyn *console = scr_console_new(1, one_target ? 1 : 2, false, scr_dyn_undefined(), options,
                                    mode ? mode : scr_dyn_undefined(), one_target);
  total++;
  bool ok = throws ? console == NULL && pending_is_named_error("colors threw")
                   : console != NULL && !scr_exc_pending();
  if (!ok || colors_gets != want_gets) {
    failed++;
    fprintf(stderr, "MISMATCH %s: %s, %ld get(s), expected %ld\n", what,
            console ? "built" : "no console", colors_gets, want_gets);
    scr_exc_clear();
  }
  colors_throws = false;
  scr_dyn_release(console);
  scr_dyn_release(mode);
  scr_dyn_release(options);
}

/* A real AssertionError (node:assert's class): its own custom inspect
 * renders at depth 0 and shortens a long string `expected`; with
 * customInspect: false formatError renders it as any error (Node v24's
 * output for new AssertionError({ message: 'boom', actual: { a: { b: { c:
 * 1 } } }, expected: 'x\n'.repeat(11), operator: 'fail' })). */
static void check_real_assertion_error(void) {
  ScrDyn *opts = parsed("{\"message\":\"boom\",\"actual\":{\"a\":{\"b\":{\"c\":1}}},"
                        "\"expected\":\"x\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\n\",\"operator\":\"fail\"}");
  ScrError *error = scr_assert_error_new(opts);
  scr_dyn_release(opts);
  total++;
  if (!error) {
    failed++;
    fprintf(stderr, "MISMATCH real AssertionError: not built\n");
    scr_exc_clear();
    return;
  }
  static const char frames[] = "AssertionError [ERR_ASSERTION]: boom\n    at test";
  ScrStr *stack = scr_str_new(frames, sizeof frames - 1);
  scr_error_set_stack(error, stack);
  scr_str_release(stack);
  ScrDyn *view = scr_dyn_from_error(error); /* the error's own view, its properties attached */
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *text = scr_insp_inspect(view, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  check_text("real AssertionError", text,
             "AssertionError [ERR_ASSERTION]: boom\n    at test {\n"
             "  generatedMessage: false,\n  code: 'ERR_ASSERTION',\n  actual: [Object],\n"
             "  expected: 'x\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\n...',\n"
             "  operator: 'fail',\n  diff: 'simple'\n}",
             0, 0);
  scr_dyn_obj_set(options, "customInspect", 13, scr_dyn_new_bool(false));
  text = scr_insp_inspect(view, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  check_text("real AssertionError, customInspect false", text,
             "AssertionError [ERR_ASSERTION]: boom\n    at test {\n"
             "  generatedMessage: false,\n  code: 'ERR_ASSERTION',\n  actual: { a: { b: [Object] } },\n"
             "  expected: 'x\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\nx\\n',\n"
             "  operator: 'fail',\n  diff: 'simple'\n}",
             0, 0);
  scr_dyn_release(options);
  scr_dyn_release(view);
  scr_error_release(error);
}

/* An array's `[length]` under showHidden with colors: formatProperty's
 * bracketed key bare, the count in the number style (Node v24). */
static void check_array_length_colors(void) {
  ScrDyn *array = parsed("[1,2]");
  ScrDyn *options = parsed("{\"showHidden\":true,\"colors\":true}");
  ScrStr *text = scr_insp_inspect(array, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  check_text("array [length] colors", text,
             "[ \x1b[33m1\x1b[39m, \x1b[33m2\x1b[39m, [length]: \x1b[33m2\x1b[39m ]", 0, 0);
  scr_dyn_release(options);
  scr_dyn_release(array);
}

/* ── round 21 ──────────────────────────────────────────────────────── */

/* Past the depth, Node's formatError still runs in full -- the stack
 * getter, then the `errors` get -- before the depth answers [Name] (keys
 * remain) or the stack form (none remain). Node v24's output and getter
 * order for { a: err } at depth 0, each case. The rename case's `errors`
 * getter replaces the error's `name`, whose old string the [Name] form
 * must not have borrowed (ASan). */
static char order_log[64];
static ScrDyn *order_subject;
static int order_errors_mode; /* 0: [1], 1: 5, 2: [1] after renaming, 3: [1] after deleting itself */
static bool order_named;      /* the error's own `name` is "Custom" first */

static void order_note(const char *what) {
  size_t len = strlen(order_log);
  snprintf(order_log + len, sizeof order_log - len, "%s%s", len ? "," : "", what);
}

static ScrDyn *order_stack_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  order_note("stack");
  return string_answer("Error: z\n    at t");
}

static ScrDyn *order_errors_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  order_note("errors");
  if (order_errors_mode == 2 && order_subject) {
    ScrStr *renamed = scr_str_new("Renamed", 7);
    scr_dyn_obj_set(order_subject, "name", 4, scr_dyn_new_str(renamed));
    scr_str_release(renamed);
  }
  if (order_errors_mode == 3 && order_subject) {
    ScrStr *key = scr_str_new("errors", 6);
    scr_dyn_obj_delete_field(order_subject, key); /* delete err.errors */
    scr_str_release(key);
  }
  return order_errors_mode == 1 ? scr_dyn_new_num(5) : parsed("[1]");
}

static void check_over_depth_order(const char *what, int mode, bool enumerable_extra, const char *expected) {
  ScrError *owner = NULL;
  ScrDyn *view = stacked_error_view(&owner, SCR_ERR_ERROR, "z", "Error: z\n    at t");
  define_hidden_accessor(view, "stack", order_stack_getter);
  define_hidden_accessor(view, "errors", order_errors_getter);
  if (enumerable_extra) scr_dyn_obj_set(view, "extra", 5, scr_dyn_new_num(1));
  if (order_named) {
    /* A string only the view holds, which the rename frees. */
    ScrStr *custom = scr_str_new("Custom", 6);
    scr_dyn_obj_set(view, "name", 4, scr_dyn_new_str(custom));
    scr_str_release(custom);
  }
  ScrDyn *outer = scr_dyn_new_obj();
  scr_dyn_obj_set(outer, "a", 1, scr_dyn_retain(view));
  ScrDyn *options = parsed("{\"depth\":0}");
  order_log[0] = '\0';
  order_subject = view;
  order_errors_mode = mode;
  ScrStr *text = scr_insp_inspect(outer, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  order_subject = NULL;
  total++;
  bool ok = text && !scr_exc_pending() && text->len == strlen(expected) &&
            memcmp(text->data, expected, text->len) == 0 && strcmp(order_log, "stack,errors") == 0;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH %s: expected %s (stack,errors), found %.*s (%s)\n", what, expected,
            text ? (int)text->len : 6, text ? text->data : "(null)", order_log);
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(options);
  scr_dyn_release(outer);
  scr_dyn_release(view);
  scr_error_release(owner);
}

static void failure_round21(void) {
  check_over_depth_order("over depth, errors array beside an enumerable key", 0, true, "{ a: [Error] }");
  check_over_depth_order("over depth, errors array alone", 0, false, "{ a: [Error] }");
  check_over_depth_order("over depth, errors not an array", 1, false, "{\n  a: Error: z\n      at t\n}");
  check_over_depth_order("over depth, errors getter renames the error", 2, false, "{ a: [Error] }");
  /* Node lists `errors` only when it is still the error's own after the
   * get: a getter that deletes itself and answers an array leaves no key,
   * so the stack form prints. */
  check_over_depth_order("over depth, errors getter deletes itself", 3, false,
                         "{\n  a: Error: z\n      at t\n}");
  /* Node prints the constructor's name, not `name` ("Custom"), and the
   * getter's rename frees the string the old form borrowed. */
  order_named = true;
  check_over_depth_order("over depth, renamed error renamed again", 2, false, "{ a: [Error] }");
  check_over_depth_order("over depth, renamed error", 0, true, "{ a: [Error] }");
  order_named = false;
}

static void failure_round20(void) {
  check_errors_accessor("hidden errors accessor answering an array", 0, NULL, 0, false,
                        "Error: boom\n    at test {\n  [errors]: [Getter]\n}", 1);
  check_errors_accessor("hidden errors accessor under getters", 0, "getters", 1, false,
                        "Error: boom\n    at test {\n  [errors]: [Getter] [ 1 ]\n}", 2);
  check_errors_accessor("hidden errors accessor answering 42", 1, NULL, 0, false, "Error: boom\n    at test", 1);
  check_errors_accessor("hidden errors accessor that throws", 2, NULL, 0, false, "Error: boom\n    at test", 1);
  check_errors_accessor("hidden errors accessor past the depth", 0, "depth", -1, false, "[Error]", 1);
  check_errors_accessor("nested error, errors accessor answering 42", 1, "depth", 0, true,
                        "{\n  e: Error: boom\n      at test\n}", 1);
  check_console_colors_reads("console colors read, one stream", true, false, false, 1);
  check_console_colors_reads("console colors read, two streams", false, false, false, 2);
  check_console_colors_reads("console colors read beside colorMode", true, true, false, 1);
  check_console_colors_reads("console colors getter throws", true, false, true, 1);
  check_real_assertion_error();
  check_array_length_colors();
}

static void failure_nested_pending_seen(void) {
  check_tag_getter_circular("nested pending seen", tag_getter_inspects);
}

static void failure_unwind_pending_seen(void) {
  check_tag_getter_circular("unwind pending seen", tag_getter_marks);
}

/* A shared backing view under showHidden: its refusal throws, and the render
 * answers nothing (never empty text with the exception pending). */
static void failure_shared_view(void) {
  ScrBytes *shared = scr_bytes_new_shared(4, 4);
  ScrDyn *boxed = scr_dyn_new_bytes(shared);
  scr_bytes_release(shared);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "showHidden", 10, scr_dyn_new_bool(true));
  total++;
  ScrStr *text = scr_insp_inspect(boxed, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  bool ok = text == NULL && scr_exc_pending();
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH shared view: expected no text and the refusal pending, found %s\n",
            text ? "text" : "no text");
  }
  scr_str_release(text);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(options);
  scr_dyn_release(boxed);
}

/* A stylize callback that throws for the number style only: a getter's
 * primitive result opens no frame, so its style failure lands on the frame
 * the accessor renders into. */
static ScrDyn *style_throws_for_number(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  static const char type[] = "number";
  if (argc >= 2 && args[1]->kind == SCR_DYN_STR && args[1]->v.str->len == sizeof type - 1 &&
      memcmp(args[1]->v.str->data, type, sizeof type - 1) == 0) {
    static const char message[] = "style threw";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  return argc >= 1 ? scr_dyn_retain(args[0]) : scr_dyn_undefined();
}

/* A getter answering a primitive whose style callback throws: the getter's
 * try consumes the exception, and the frame the accessor renders into must
 * not stay marked failed (it would end the inspection with no exception). */
static void check_primitive_accessor_style(void) {
  ScrDyn *object = object_with_getter();
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "getters", 7, scr_dyn_new_bool(true));
  scr_dyn_obj_set(options, "stylize", 7, function_box(style_throws_for_number, 2));
  getter_runs = 0;
  ScrStr *text = scr_insp_inspect(object, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  check_contained("primitive accessor style", text, getter_runs);
  scr_dyn_release(options);
  scr_dyn_release(object);
}

/* The render answered the threw label for the getter, made the getter's one
 * call, and left no exception pending: Node formats a getter's result inside
 * the getter's try, so the failure it raised is contained. */
static void check_contained(const char *what, ScrStr *got, long runs) {
  static const char needle[] = "Inspection threw";
  total++;
  bool found = false;
  for (size_t i = 0; got && !found && i + sizeof needle - 1 <= got->len; i++)
    found = memcmp(got->data + i, needle, sizeof needle - 1) == 0;
  bool ok = got != NULL && !scr_exc_pending() && runs == 1 && found;
  if (ok) {
    scr_str_release(got);
    return;
  }
  failed++;
  fprintf(stderr,
          "MISMATCH %s: expected the threw label, one getter call and no exception, found text %s, "
          "%ld getter call(s), pending %d\n",
          what, got ? "" : "none", runs, (int)scr_exc_pending());
  scr_str_release(got);
  scr_exc_clear();
}

/* The render answered no text, called no getter, and left the comparator's
 * exception pending. */
static void check_failure(const char *what, ScrStr *got, long runs) {
  total++;
  bool ok = got == NULL && runs == 0 && pending_is_comparator_error();
  if (ok) return;
  failed++;
  fprintf(stderr,
          "MISMATCH %s: expected no text, no getter call and the comparator's exception, found text %s, "
          "%ld getter call(s)\n",
          what, got ? "" : "none", runs);
  scr_str_release(got);
  scr_exc_clear();
}

/* Runs one failure case on a clean slate and holds it to leaving one: a case
 * that left its exception pending would make the next case's render answer
 * NULL at its entry guard, passing for the wrong reason. */
static void run_case(const char *what, void (*fn)(void)) {
  if (scr_exc_pending()) {
    total++;
    failed++;
    fprintf(stderr, "MISMATCH before %s: an exception was already pending\n", what);
    scr_exc_clear();
  }
  fn();
  if (scr_exc_pending()) {
    total++;
    failed++;
    fprintf(stderr, "MISMATCH %s: left an exception pending\n", what);
    scr_exc_clear();
  }
}

/* A sorted comparator that inspects a value whose render fails, catches
 * that failure, and throws its own: the nested render's failure is its own,
 * and the outer render's leaked indentation comes from where the
 * comparator's throw left Node's formatters (Node v24: the contained
 * getter's text at 4, the Map's closing brace at 2). */
static ScrDyn *comparator_inspects_then_throws(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  /* The failure unwinds a frame of the nested render ({ a, b }), which is
   * what records a leaked indentation. */
  ScrDyn *failing = parsed("{\"a\":1}");
  scr_dyn_obj_set(failing, "b", 1, object_with_throwing_custom());
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *text = scr_insp_inspect(failing, options, scr_dyn_undefined(), scr_dyn_undefined(), 2);
  scr_str_release(text);
  if (scr_exc_pending()) scr_exc_clear(); /* the comparator's catch */
  scr_dyn_release(options);
  scr_dyn_release(failing);
  static const char message[] = "comparator threw";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

static void failure_comparator_nested_indent(void) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "sorted", 6,
                  scr_dyn_new_func(scr_closure_new((void *)comparator_inspects_then_throws, 0),
                                   comparator_inspects_then_throws, 2, "nn", "comparefn"));
  scr_dyn_obj_set(options, "getters", 7, scr_dyn_new_bool(true));
  ScrDyn *contained = object_with_accessor("first", failing_map_getter);
  ScrDyn *map = map_with_key("k", contained);
  scr_dyn_release(contained);
  ScrDyn *deep = scr_dyn_new_num(4);
  getter_runs = 0;
  ScrStr *text = scr_insp_inspect(map, options, deep, scr_dyn_undefined(), 3);
  static const char head[] = "Map(1) {\n    'k' => { first: [Getter: <Inspection threw (";
  static const char tail[] = ")>] }\n  }";
  total++;
  bool ok = text != NULL && !scr_exc_pending() && text->len > sizeof head + sizeof tail &&
            memcmp(text->data, head, sizeof head - 1) == 0 &&
            memcmp(text->data + text->len - (sizeof tail - 1), tail, sizeof tail - 1) == 0;
  if (!ok) {
    failed++;
    fprintf(stderr, "MISMATCH comparator nested indentation: found %.*s\n", text ? (int)text->len : 6,
            text ? text->data : "(null)");
    scr_exc_clear();
  }
  scr_str_release(text);
  scr_dyn_release(deep);
  scr_dyn_release(map);
  scr_dyn_release(options);
}

static void failure_cases(void) {
  ScrDyn *options = sorted_options(false, false);
  ScrDyn *undefined = scr_dyn_undefined();

  /* A Map whose key and value are both two-entry composites, so the
   * collection renders a failed key and a failed value. */
  ScrDyn *value = parsed("[1,2]");
  ScrDyn *collection = map_with_failing_key(value);
  scr_dyn_release(value);
  check_failure("map", scr_insp_inspect(collection, options, undefined, undefined, 2), 0);
  scr_dyn_release(collection);

  /* A DataView: its [buffer] entry renders the backing ArrayBuffer, whose
   * frame sorts as well. */
  ScrBytes *backing = scr_bytes_new(SCR_BYTES_U8, 4);
  ScrBytes *view = scr_dataview_new(backing, 0, true, 2);
  scr_bytes_release(backing);
  ScrDyn *dataview = scr_dyn_new_bytes(view);
  check_failure("dataview", scr_insp_inspect(dataview, options, undefined, undefined, 2), 0);
  scr_dyn_release(dataview);
  scr_bytes_release(view);

  /* An error's own property whose render fails: the dump's entry buffer is
   * released with the entry, which LeakSanitizer holds the run to. The depth
   * is deep enough that the property's own entries render. */
  ScrDyn *deep = scr_dyn_new_num(4);
  ScrDyn *error = new_error("boom");
  ScrDyn *detail = parsed("[1,2]");
  scr_dyn_obj_set(error, "detail", 6, map_with_failing_key(detail));
  scr_dyn_release(detail);
  check_failure("error", scr_insp_inspect(error, options, deep, undefined, 3), 0);
  scr_dyn_release(error);

  /* The same failure on an AssertionError's shortened `actual` value under
   * showHidden: the dump's other entry loop. */
  ScrDyn *assertion = new_error("assert failed");
  ScrStr *assertion_name = scr_str_new("AssertionError", 14);
  scr_dyn_obj_set(assertion, "name", 4, scr_dyn_new_str(assertion_name));
  scr_str_release(assertion_name);
  ScrDyn *actual_value = parsed("[1,2]");
  scr_dyn_obj_set(assertion, "actual", 6, map_with_failing_key(actual_value));
  scr_dyn_release(actual_value);
  ScrDyn *hidden = sorted_options(true, true);
  check_failure("assertion", scr_insp_inspect(assertion, hidden, deep, undefined, 3), 0);
  scr_dyn_release(hidden);
  scr_dyn_release(assertion);

  /* A Map whose key renders and whose value fails: the collection's value
   * check, after the key's text exists. */
  ScrDyn *failing_value = parsed("{\"b\":1,\"a\":2}");
  ScrDyn *key_ok_map = map_with_key("k", failing_value);
  scr_dyn_release(failing_value);
  ScrStr *key_ok_text = scr_insp_inspect(key_ok_map, options, deep, undefined, 3);
  check_failure("map value", key_ok_text, 0);
  scr_dyn_release(key_ok_map);

  /* A getter on the value behind a failed key: no getter runs once the key's
   * render failed, so the comparator's exception survives to the caller. */
  ScrDyn *getter_options = sorted_options(true, false);
  ScrDyn *with_getter = object_with_getter();
  getter_runs = 0;
  ScrDyn *getter_map = map_with_failing_key(with_getter);
  scr_dyn_release(with_getter);
  ScrStr *getter_text = scr_insp_inspect(getter_map, getter_options, undefined, undefined, 2);
  check_failure("getter", getter_text, getter_runs);
  scr_dyn_release(getter_map);
  scr_dyn_release(getter_options);

  /* A getter whose result's own render fails: Node formats the result inside
   * the getter's try, so the accessor answers the threw label, the getter's
   * exception stays contained, and the inspection returns text. */
  ScrDyn *contained_options = sorted_options(true, false);
  ScrDyn *contained = object_with_accessor("first", failing_map_getter);
  getter_runs = 0;
  ScrDyn *contained_map = map_with_key("k", contained);
  scr_dyn_release(contained);
  ScrStr *contained_text =
      scr_insp_inspect(contained_map, contained_options, deep, undefined, 3);
  check_contained("contained", contained_text, getter_runs);
  /* Node's indentation has no finally: the inner Map's formatter never gives
   * its level back when the key's sort throws, and with the getter's try
   * containing that throw the rest of the call prints 2 deeper. */
  {
    ScrStr *text = scr_insp_inspect(contained_map, contained_options, deep, undefined, 3);
    /* This error carries no frame lines, so the entry fits on one line;
     * the entry's level (4) and the closing brace's (2) carry the leak. */
    static const char head[] = "Map(1) {\n    'k' => { first: [Getter: <Inspection threw (";
    static const char tail[] = ")>] }\n  }";
    total++;
    bool ok = text != NULL && !scr_exc_pending() && text->len > sizeof head + sizeof tail &&
              memcmp(text->data, head, sizeof head - 1) == 0 &&
              memcmp(text->data + text->len - (sizeof tail - 1), tail, sizeof tail - 1) == 0;
    if (!ok) {
      failed++;
      fprintf(stderr, "MISMATCH contained indentation: found %.*s\n", text ? (int)text->len : 6,
              text ? text->data : "(null)");
      scr_exc_clear();
    }
    scr_str_release(text);
    /* The leak ends with the call: the next inspection starts at level 0. */
    ScrDyn *plain = parsed("{\"a\":{\"b\":1}}");
    ScrDyn *narrow = scr_dyn_new_obj();
    scr_dyn_obj_set(narrow, "breakLength", 11, scr_dyn_new_num(1));
    ScrStr *after = scr_insp_inspect(plain, narrow, undefined, undefined, 2);
    static const char expected[] = "{\n  a: {\n    b: 1\n  }\n}";
    total++;
    if (!after || after->len != sizeof expected - 1 || memcmp(after->data, expected, after->len) != 0) {
      failed++;
      fprintf(stderr, "MISMATCH indentation after contained: found %.*s\n", after ? (int)after->len : 6,
              after ? after->data : "(null)");
      scr_exc_clear();
    }
    scr_str_release(after);
    scr_dyn_release(narrow);
    scr_dyn_release(plain);
  }
  scr_dyn_release(contained_map);
  scr_dyn_release(contained_options);

  /* A native handle whose inspection view fails to render: the walk releases
   * the view and answers nothing rather than composing a class name around
   * text that is not there (the net.SocketAddress path). */
  install_handle_tag();
  static int handle_storage;
  ScrDyn *handle = scr_dyn_new_handle(&handle_storage, SCR_DYNH_NET_SOCKET_ADDRESS);
  ScrStr *handle_text = scr_insp_inspect(handle, options, deep, undefined, 3);
  check_failure("handle view", handle_text, 0);
  scr_dyn_release(handle);

  /* An event-ref typed view that fails the same way. */
  static const ScrEventRefHooks hooks = {.inspect_view = ref_inspect_view};
  const ScrEventRefHooks *outer_hooks = scr_event_ref_hooks;
  scr_event_ref_hooks = &hooks;
  static int ref_storage;
  static const char ref_type_key[] = "test:EventRef";
  ScrDyn *ref = scr_dyn_new_typed_ref(&ref_storage, view_retain, view_release, ref_type_key,
                                      sizeof ref_type_key - 1, ref_materialize, ref_commit);
  ScrStr *ref_text = scr_insp_inspect(ref, options, deep, undefined, 3);
  check_failure("event ref view", ref_text, 0);
  scr_dyn_release(ref);
  scr_event_ref_hooks = outer_hooks;
  scr_dyn_release(deep);

  /* First: it needs Symbol.toPrimitive not yet made. */
  run_case("lazy toPrimitive symbol", failure_lazy_to_primitive_symbol);
  run_case("symbol message", failure_symbol_message);
  run_case("partial frame", failure_partial_frame);
  run_case("compact array property", failure_compact_array_property);
  run_case("primitive accessor style", check_primitive_accessor_style);
  run_case("throwing styles", failure_throwing_styles);
  run_case("throwing styles string", failure_throwing_styles_string);
  run_case("top-level string stylize", failure_top_level_string_stylize);
  run_case("weak map styles", failure_weak_map_styles);
  run_case("colored stack", failure_colored_stack);
  run_case("native stack in palette getter", failure_colored_stack_native);
  run_case("typed array extras", failure_typed_array_extras);
  run_case("shared view", failure_shared_view);
  run_case("entry pending", failure_entry_with_pending);
  /* Last: reading util.inspect as a value installs the live palette. */
  run_case("comparator nested indentation", failure_comparator_nested_indent);
  run_case("custom constructor and prototype", failure_custom_ctor_throws);
  run_case("user option getter", failure_user_option_getter);
  run_case("prototype layer unlinked", failure_proto_layer_unlinked);
  run_case("unwind frame mark", failure_unwind_frame_mark);
  run_case("error accessor cause and errors", failure_error_accessor_hidden);
  run_case("toString order, proxy and Function constructors", failure_round17);
  /* After the hooks above: inspect.styles needs util.inspect's value. */
  run_case("typed views that throw", failure_throwing_views);
  run_case("round 19", failure_round19);
  run_case("round 20", failure_round20);
  run_case("round 21", failure_round21);
  run_case("format conversions", failure_format_conversions);
  run_case("error entry indentation", failure_error_entry_indent);
  run_case("console.log in hooks", failure_console_log_in_hooks);
  run_case("url alias", failure_url_alias);
  run_case("tag reentrant render", failure_tag_reentrant_render);
  run_case("unwind pending seen", failure_unwind_pending_seen);
  run_case("nested pending seen", failure_nested_pending_seen);
  scr_dyn_release(options);
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fputs("usage: test_inspect <cases-file>\n", stderr);
    return 2;
  }
  FILE *f = fopen(argv[1], "r");
  if (!f) {
    perror("fopen");
    return 2;
  }
  static char line[MAX_FIELD * 4 + 64];
  static char argbuf[MAX_FIELD];
  static char expbuf[MAX_FIELD];
  while (fgets(line, sizeof line, f)) {
    size_t linelen = strlen(line);
    while (linelen > 0 && (line[linelen - 1] == '\n' || line[linelen - 1] == '\r')) {
      line[--linelen] = 0;
    }
    if (linelen == 0) continue;
    char *fields[3];
    int nfields = 0;
    char *cursor = line;
    while (nfields < 3) {
      fields[nfields++] = cursor;
      char *tab = strchr(cursor, '\t');
      if (!tab) break;
      *tab = 0;
      cursor = tab + 1;
    }
    if (nfields != 3) {
      fprintf(stderr, "bad line: %s\n", line);
      return 2;
    }
    const char *op = fields[0];
    size_t arg_len = hex_decode(fields[1], argbuf);
    size_t exp_len = hex_decode(fields[2], expbuf);
    if (arg_len == (size_t)-1 || exp_len == (size_t)-1) {
      fprintf(stderr, "bad hex: %s\n", line);
      return 2;
    }

    ScrStr *result = NULL;
    if (strcmp(op, "f64") == 0) {
      argbuf[arg_len] = 0;
      result = scr_insp_f64(strtod(argbuf, NULL));
    } else if (strcmp(op, "str") == 0) {
      ScrStr *s = scr_str_new(argbuf, arg_len);
      result = scr_insp_str(s);
      scr_str_release(s);
    } else if (strcmp(op, "json") == 0) {
      ScrStr *text = scr_str_new(argbuf, arg_len);
      ScrDyn *d = scr_json_parse(text);
      scr_str_release(text);
      if (!d) {
        fprintf(stderr, "json parse failed: %.*s\n", (int)arg_len, argbuf);
        return 2;
      }
      result = scr_insp_dyn(d, 0, 2);
      scr_dyn_release(d);
    } else if (strcmp(op, "buffer") == 0) {
      ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)arg_len);
      memcpy(b->data, argbuf, arg_len);
      result = scr_insp_buffer(b);
      scr_bytes_release(b);
    } else {
      fprintf(stderr, "unknown op: %s\n", op);
      return 2;
    }
    check(op, argbuf, arg_len, result, expbuf, exp_len);
    scr_str_release(result);
  }
  fclose(f);
  failure_cases();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed ? 1 : 0;
}
