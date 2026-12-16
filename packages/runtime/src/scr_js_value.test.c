/* scr_js_value.c: `text += value` on a dynamic-tier binding. A string the
 * binding alone holds takes its suffix in its own block (the move concat)
 * whatever the suffix's ToPrimitive and ToString cost: an object, a BigInt
 * or a symbol runs the dyn operator's protocol in the spec's order, and a
 * throw leaves the binding's string as it was, with the exception pending.
 *
 * Every case runs under AddressSanitizer, UndefinedBehaviorSanitizer and the
 * reference-count audit, so a throw path that loses or double-releases the
 * head's or the suffix's reference fails the run. */
#include "scr_js.h"
#include "scr_runtime.h"
#include "scr_symbol.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ── a conversion member a case controls ─────────────────────────────── */

typedef struct {
  ScrDyn *value; /* what the member answers (the case owns it) */
  bool throws;   /* the member throws instead */
  int calls;
} Member;

static Member value_of_member;
static Member to_string_member;

static ScrDyn *member_invoke(Member *member) {
  member->calls++;
  if (member->throws) {
    static const char message[] = "conversion failed";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return NULL;
  }
  return scr_dyn_retain(member->value);
}

static ScrDyn *value_of_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_invoke(&value_of_member);
}

static ScrDyn *to_string_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return member_invoke(&to_string_member);
}

static ScrDyn *js_function(ScrDynThunk thunk, const char *name) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "", name);
}

/* An object with the conversion members asked for. */
static ScrDyn *conversion_object(bool value_of, bool to_string) {
  ScrDyn *object = scr_dyn_new_obj();
  if (value_of) scr_dyn_obj_set(object, "valueOf", 7, js_function(value_of_call, "valueOf"));
  if (to_string) scr_dyn_obj_set(object, "toString", 8, js_function(to_string_call, "toString"));
  return object;
}

static void reset_members(void) {
  scr_dyn_release(value_of_member.value);
  scr_dyn_release(to_string_member.value);
  value_of_member = (Member){NULL, false, 0};
  to_string_member = (Member){NULL, false, 0};
}

/* ── helpers ─────────────────────────────────────────────────────────── */

static ScrJsVal js_text(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrJsVal value = scr_js_from_str(s);
  scr_str_release(s);
  return value;
}

/* A dyn string cell holding a copy of `text`. */
static ScrDyn *js_str_dyn(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *cell = scr_dyn_new_str(s);
  scr_str_release(s);
  return cell;
}

/* The bytes of the string a jsval is: an immediate string, or a STR cell the
 * slow paths may still answer. */
static const char *js_bytes(ScrJsVal v) {
  if (scr_js_is_str(v)) return scr_js_str(v)->data;
  const ScrDyn *d = scr_js_cell(v);
  assert(d != NULL && d->kind == SCR_DYN_STR);
  return d->v.str->data;
}

static bool js_is_text(ScrJsVal v, const char *text) { return strcmp(js_bytes(v), text) == 0; }

/* `out += right`: the move consumes the head's reference, so the slot keeps
 * the answer without releasing what it held. Cases that expect a throw call
 * scr_js_add_move themselves: a throw answers the head itself. */
static ScrJsVal append(ScrJsVal *out, ScrJsVal right) {
  ScrJsVal moved = scr_js_add_move(*out, right);
  assert(!scr_exc_pending());
  *out = moved;
  return moved;
}

/* ── cases ───────────────────────────────────────────────────────────── */

/* `"" + { valueOf() { return 7 } }` is "7": the default hint takes valueOf
 * before toString. */
static void object_value_of(void) {
  ScrJsVal out = js_text("");
  value_of_member.value = scr_dyn_new_num(7);
  to_string_member.value = js_str_dyn("object");
  ScrDyn *object = conversion_object(true, true);
  append(&out, scr_js_of_cell(object));
  assert(js_is_text(out, "7"));
  assert(value_of_member.calls == 1 && to_string_member.calls == 0);
  scr_js_release(out);
  scr_dyn_release(object);
  reset_members();
}

/* A valueOf that answers an object leaves OrdinaryToPrimitive to toString. */
static void object_to_string(void) {
  ScrJsVal out = js_text("");
  ScrDyn *object = conversion_object(true, true);
  value_of_member.value = scr_dyn_retain(object);
  to_string_member.value = js_str_dyn("object");
  append(&out, scr_js_of_cell(object));
  assert(js_is_text(out, "object"));
  assert(value_of_member.calls == 1 && to_string_member.calls == 1);
  scr_js_release(out);
  scr_dyn_release(object);
  reset_members();
}

/* A BigInt suffix is its decimal text, as Node's `"" + 10n` is "10". */
static void bigint_suffix(void) {
  ScrJsVal out = js_text("");
  ScrBigInt *value = scr_bigint_from_i64(10);
  ScrJsVal right = scr_js_of_bigint(scr_bigint_retain(value));
  append(&out, right);
  scr_js_release(right);
  assert(js_is_text(out, "10"));
  scr_js_release(out);
  scr_bigint_release(value);
}

/* A symbol suffix is Node's TypeError, and the binding keeps its text. */
static void symbol_suffix(void) {
  ScrJsVal out = js_text("keep");
  ScrSym *symbol = scr_sym_new(NULL);
  ScrJsVal right = scr_js_of_cell(scr_dyn_new_symbol(symbol));
  ScrJsVal moved = scr_js_add_move(out, right);
  assert(scr_exc_pending());
  assert(moved == out);
  assert(js_is_text(moved, "keep"));
  scr_exc_clear();
  scr_js_release(right);
  scr_js_release(out);
  scr_sym_release(symbol);
}

/* A throwing valueOf leaves the binding's text, its reference and the suffix
 * untouched, and runs no other conversion. */
static void value_of_throws(void) {
  ScrJsVal out = js_text("keep");
  value_of_member.throws = true;
  to_string_member.value = js_str_dyn("object");
  ScrDyn *object = conversion_object(true, true);
  ScrJsVal moved = scr_js_add_move(out, scr_js_of_cell(object));
  assert(scr_exc_pending());
  assert(moved == out);
  assert(js_is_text(moved, "keep"));
  assert(value_of_member.calls == 1 && to_string_member.calls == 0);
  scr_exc_clear();
  scr_js_release(out);
  scr_dyn_release(object);
  reset_members();
}

/* The suffixes that run no user code: number, boolean, null, undefined and a
 * string. */
static void primitive_suffixes(void) {
  ScrJsVal out = js_text("");
  append(&out, scr_js_from_double(1));
  append(&out, scr_js_bool(true));
  append(&out, scr_js_null());
  append(&out, scr_js_undefined());
  ScrJsVal text = js_text("text");
  append(&out, text);
  scr_js_release(text);
  assert(js_is_text(out, "1truenullundefinedtext"));
  scr_js_release(out);
}

/* The append loop a binding's own text takes in place: a block that has room
 * takes the suffix without copying, and only the growth steps that find a
 * full block copy it again, so N appends of an object's text move O(log N)
 * blocks rather than one per append. */
static void append_in_place(void) {
  ScrJsVal out = js_text("");
  value_of_member.value = scr_dyn_new_num(7);
  ScrDyn *object = conversion_object(true, false);
  const ScrStr *previous = NULL;
  int blocks = 0;
  for (int i = 0; i < 4000; i++) {
    ScrJsVal moved = append(&out, scr_js_of_cell(object));
    const ScrStr *text = scr_js_str(moved);
    if (text != previous) {
      previous = text;
      blocks++;
    }
  }
  const ScrStr *text = scr_js_str(out);
  assert(text->len == 4000);
  assert(text->data[0] == '7' && text->data[3999] == '7' && text->data[4000] == '\0');
  assert(blocks <= 32);
  scr_js_release(out);
  scr_dyn_release(object);
  reset_members();
}

/* A dyn operator's string and BigInt results come back as the primitives, so
 * the append after them takes the string in its own block. */
static void adopt_unboxes(void) {
  to_string_member.value = js_str_dyn("object");
  ScrDyn *object = conversion_object(false, true);
  ScrJsVal suffix = js_text("!");
  ScrJsVal joined = scr_js_add(scr_js_of_cell(object), suffix);
  assert(scr_js_is_str(joined));
  assert(js_is_text(joined, "object!"));
  scr_js_release(joined);
  scr_js_release(suffix);
  scr_dyn_release(object);
  reset_members();

  ScrBigInt *left = scr_bigint_from_i64(0x0f);
  ScrBigInt *right = scr_bigint_from_i64(0x33);
  ScrStr *and_op = scr_str_new("&", 1);
  ScrJsVal bits = scr_js_bitwise(scr_js_of_bigint(left), scr_js_of_bigint(right), and_op);
  assert(scr_js_is_bigint(bits));
  scr_js_release(bits);
  scr_str_release(and_op);
  scr_bigint_release(left);
  scr_bigint_release(right);
}

int main(int argc, char **argv) {
  const char *name = argc > 1 ? argv[1] : "";
  scr_init();
  if (strcmp(name, "object-value-of") == 0) object_value_of();
  else if (strcmp(name, "object-to-string") == 0) object_to_string();
  else if (strcmp(name, "bigint-suffix") == 0) bigint_suffix();
  else if (strcmp(name, "symbol-suffix") == 0) symbol_suffix();
  else if (strcmp(name, "value-of-throws") == 0) value_of_throws();
  else if (strcmp(name, "primitive-suffixes") == 0) primitive_suffixes();
  else if (strcmp(name, "append-in-place") == 0) append_in_place();
  else if (strcmp(name, "adopt-unboxes") == 0) adopt_unboxes();
  else {
    fprintf(stderr, "unknown case: %s\n", name);
    return 2;
  }
  printf("%s ok\n", name);
  return 0;
}
