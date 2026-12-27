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

/* ── `binding += value` on a captured binding (scr_js_box_add) ────────── */

/* A capture box holding a dyn, as the compiler makes one for an untyped
 * binding a closure captures; it takes `value`'s reference. */
static ScrBox *dyn_box(ScrDyn *value) {
  ScrBox *box = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(box, value);
  return box;
}

static ScrDyn *box_value(ScrBox *box) {
  ScrDyn *value;
  memcpy(&value, &box->slot, sizeof value);
  return value;
}

/* A string cell only the box holds takes each suffix in place: the box
 * keeps the same cell, and only the growth steps move the text. The text
 * passes 128 KiB, where a full block grows itself (scr_str_regrow). */
static void box_append_in_place(void) {
  /* Longer than the short strings a cache may share. */
  ScrBox *box = dyn_box(js_str_dyn("start"));
  ScrDyn *cell = box_value(box);
  ScrJsVal piece = js_text("ab");
  const ScrStr *previous = NULL;
  int blocks = 0;
  for (int i = 0; i < 100000; i++) {
    ScrDyn *sum = scr_js_box_add(box, i % 2 ? piece : scr_js_from_double(7));
    assert(!scr_exc_pending());
    assert(sum == cell && box_value(box) == cell);
    scr_dyn_release(sum);
    if (cell->v.str != previous) {
      previous = cell->v.str;
      blocks++;
    }
  }
  assert(cell->v.str->len == 150005);
  assert(cell->v.str->len > ((size_t)128 << 10));
  assert(memcmp(cell->v.str->data, "start7ab7ab", 11) == 0);
  assert(memcmp(cell->v.str->data + 150000, "ab7ab", 6) == 0); /* and the NUL */
  assert(blocks <= 48);
  scr_js_release(piece);
  scr_box_release(box);
}

/* The binding's own value as the suffix is held twice, so it is never
 * appended to itself in place: `s += s` doubles the text. */
static void box_self_append(void) {
  ScrBox *box = dyn_box(js_str_dyn("abcdef"));
  ScrDyn *cell = box_value(box);
  ScrJsVal same_cell = scr_js_of_cell(scr_dyn_retain(cell));
  ScrDyn *sum = scr_js_box_add(box, same_cell);
  assert(!scr_exc_pending());
  assert(strcmp(sum->v.str->data, "abcdefabcdef") == 0);
  assert(strcmp(cell->v.str->data, "abcdef") == 0);
  scr_dyn_release(sum);
  scr_js_release(same_cell);

  ScrJsVal same_text = scr_js_from_str(box_value(box)->v.str);
  sum = scr_js_box_add(box, same_text);
  assert(!scr_exc_pending());
  assert(strcmp(sum->v.str->data, "abcdefabcdefabcdefabcdef") == 0);
  scr_dyn_release(sum);
  scr_js_release(same_text);
  scr_box_release(box);
}

/* A one-character ASCII string is an immortal static and a 2 to 4 byte one
 * may sit in the weak short-string table: neither is written, and the
 * table never answers a text the box changed. */
static void box_shared_short_strings(void) {
  ScrStr *one = scr_str_intern_span("x", 1);
  ScrBox *box = dyn_box(scr_dyn_new_str(one));
  ScrJsVal suffix = js_text("!");
  ScrDyn *sum = scr_js_box_add(box, suffix);
  assert(!scr_exc_pending());
  assert(strcmp(sum->v.str->data, "x!") == 0);
  assert(one->len == 1 && strcmp(one->data, "x") == 0);
  scr_dyn_release(sum);
  scr_box_release(box);
  scr_str_release(one);

  ScrStr *two = scr_str_intern_span("ab", 2);
  box = dyn_box(scr_dyn_new_str(two));
  scr_str_release(two); /* the cell alone holds it now */
  for (int i = 0; i < 3; i++) {
    sum = scr_js_box_add(box, suffix);
    assert(!scr_exc_pending());
    scr_dyn_release(sum);
  }
  assert(strcmp(box_value(box)->v.str->data, "ab!!!") == 0);
  ScrStr *again = scr_str_intern_span("ab", 2);
  assert(again->len == 2 && strcmp(again->data, "ab") == 0);
  scr_str_release(again);
  scr_js_release(suffix);
  scr_box_release(box);
}

/* A lone high surrogate the box's text ends with and a lone low surrogate
 * the suffix starts with join into one code point, as Node's
 * "\uD83D" + "\uDE00" is "\u{1F600}". */
static void box_surrogate_seam(void) {
  char high[4], low[5];
  size_t high_len = scr_wtf8_put(high, 0xD83D);
  size_t low_len = scr_wtf8_put(low, 0xDE00);
  low[low_len++] = 'b';
  ScrBox *box = dyn_box(js_str_dyn("start"));
  ScrJsVal x = js_text("x");
  scr_dyn_release(scr_js_box_add(box, x)); /* leaves spare room */
  ScrStr *high_str = scr_str_new(high, high_len);
  ScrJsVal high_val = scr_js_from_str(high_str);
  scr_dyn_release(scr_js_box_add(box, high_val));
  ScrStr *low_str = scr_str_new(low, low_len);
  ScrJsVal low_val = scr_js_from_str(low_str);
  ScrDyn *sum = scr_js_box_add(box, low_val);
  assert(!scr_exc_pending());
  assert(sum->v.str->len == 11);
  assert(memcmp(sum->v.str->data, "startx\xF0\x9F\x98\x80" "b", 12) == 0);
  scr_dyn_release(sum);
  scr_js_release(low_val);
  scr_str_release(low_str);
  scr_js_release(high_val);
  scr_str_release(high_str);
  scr_js_release(x);
  scr_box_release(box);
}

/* A cell or a string someone else also holds is never written: the box
 * takes a new value and both earlier readers keep their text. */
static void box_shared_copies(void) {
  ScrBox *box = dyn_box(js_str_dyn("keep"));
  ScrDyn *reader = scr_dyn_retain(box_value(box));
  ScrJsVal suffix = js_text("!");
  ScrDyn *sum = scr_js_box_add(box, suffix);
  assert(!scr_exc_pending());
  assert(sum != reader && box_value(box) == sum);
  assert(strcmp(reader->v.str->data, "keep") == 0);
  assert(strcmp(sum->v.str->data, "keep!") == 0);
  scr_dyn_release(sum);
  scr_dyn_release(reader);

  ScrStr *text = scr_str_retain(box_value(box)->v.str);
  sum = scr_js_box_add(box, suffix);
  assert(!scr_exc_pending());
  assert(strcmp(text->data, "keep!") == 0);
  assert(strcmp(sum->v.str->data, "keep!!") == 0);
  scr_dyn_release(sum);
  scr_str_release(text);
  scr_js_release(suffix);
  scr_box_release(box);
}

/* Numbers add, an object suffix runs its conversion, and a throwing one
 * (or a symbol) leaves the box's value as it was. */
static void box_general(void) {
  ScrBox *box = dyn_box(scr_dyn_new_num(1.5));
  ScrDyn *sum = scr_js_box_add(box, scr_js_from_double(2));
  assert(!scr_exc_pending());
  assert(sum->kind == SCR_DYN_NUM && sum->v.num == 3.5 && box_value(box) == sum);
  scr_dyn_release(sum);
  scr_box_release(box);

  box = dyn_box(js_str_dyn("s"));
  value_of_member.value = scr_dyn_new_num(7);
  ScrDyn *object = conversion_object(true, false);
  sum = scr_js_box_add(box, scr_js_of_cell(object));
  assert(!scr_exc_pending());
  assert(strcmp(sum->v.str->data, "s7") == 0 && value_of_member.calls == 1);
  scr_dyn_release(sum);
  value_of_member.throws = true;
  ScrDyn *before = box_value(box);
  sum = scr_js_box_add(box, scr_js_of_cell(object));
  assert(scr_exc_pending());
  assert(sum == scr_dyn_undefined() && box_value(box) == before);
  scr_exc_clear();
  scr_dyn_release(object);
  reset_members();

  ScrSym *symbol = scr_sym_new(NULL);
  ScrJsVal right = scr_js_of_cell(scr_dyn_new_symbol(symbol));
  sum = scr_js_box_add(box, right);
  assert(scr_exc_pending());
  assert(box_value(box) == before && strcmp(before->v.str->data, "s7") == 0);
  scr_exc_clear();
  scr_js_release(right);
  scr_sym_release(symbol);
  scr_box_release(box);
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
  else if (strcmp(name, "box-append-in-place") == 0) box_append_in_place();
  else if (strcmp(name, "box-shared-copies") == 0) box_shared_copies();
  else if (strcmp(name, "box-general") == 0) box_general();
  else if (strcmp(name, "box-self-append") == 0) box_self_append();
  else if (strcmp(name, "box-shared-short-strings") == 0) box_shared_short_strings();
  else if (strcmp(name, "box-surrogate-seam") == 0) box_surrogate_seam();
  else {
    fprintf(stderr, "unknown case: %s\n", name);
    return 2;
  }
  printf("%s ok\n", name);
  return 0;
}
