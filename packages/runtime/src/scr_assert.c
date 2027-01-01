/* node:assert — the static assertion surface. Every failure throws a
 * catchable AssertionError: a runtime %Error instance whose name is
 * "AssertionError" and whose code slot is "ERR_ASSERTION" (Node's
 * ERR_ASSERTION), so catch-side `instanceof Error`, `.name`, `.message`,
 * and `.code` reads all answer exactly like Node's.
 *
 * Generated messages reproduce Node's assertion_error.js for the SCALAR
 * comparisons this file receives (numbers, strings, booleans): the short
 * `a !== b` form under the 12-character budget (string quotes excluded),
 * the stacked `+ actual - expected` diff above it — including the `^`
 * first-difference indicator for string pairs — and the inline-vs-block
 * split of the not-equal operators (single-line inspect over 5 chars goes
 * on its own block). One deliberate divergence (SEMANTICS.md 103): Node
 * renders a COLORED character diff for string pairs when stderr is a
 * color TTY; this runtime always emits the plain stacked form (the
 * message text itself would be terminal-dependent in Node).
 * Deep-equality over composite values compares honestly in
 * compiler-synthesized helpers; their generated failure messages carry
 * Node's header line WITHOUT the rendered value diff (a full
 * util.inspect has no static lowering — SEMANTICS.md 102).
 *
 * Ownership: all ScrStr arguments are BORROWED; the throw helpers that
 * take ownership say so. Value inspection follows util.inspect's default
 * quoting (single quotes, then double, then backtick — never a backtick
 * over a backtick or a `${`; C0 controls and DEL escaped) — exotic
 * C1/Unicode escapes are out of scope (SEMANTICS.md 106). */
#include "scr_runtime.h"
#include "scr_optional.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void scr_assert_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* ── a tiny append-only byte buffer for message assembly ─────────────── */

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} ScrAssertBuf;

static void ab_grow(ScrAssertBuf *b, size_t need) {
  if (b->len + need <= b->cap) return;
  size_t cap = b->cap ? b->cap * 2 : 64;
  while (cap < b->len + need) cap *= 2;
  char *data = realloc(b->data, cap);
  if (!data) scr_assert_oom();
  b->data = data;
  b->cap = cap;
}

static void ab_bytes(ScrAssertBuf *b, const char *s, size_t len) {
  ab_grow(b, len);
  memcpy(b->data + b->len, s, len);
  b->len += len;
}

static void ab_cstr(ScrAssertBuf *b, const char *s) { ab_bytes(b, s, strlen(s)); }

static void ab_char(ScrAssertBuf *b, char c) { ab_bytes(b, &c, 1); }

static void ab_str(ScrAssertBuf *b, const ScrStr *s) { ab_bytes(b, s->data, s->len); }

static ScrStr *ab_take(ScrAssertBuf *b) {
  ScrStr *out = scr_str_new(b->data ? b->data : "", b->len);
  free(b->data);
  return out;
}

/* ── value inspection (util.inspect's scalar slice) ──────────────────── */

/* Number inspection: JS ToString EXCEPT that inspect distinguishes -0. */
static size_t scr_assert_inspect_f64(double x, char *buf /* >= 33 */) {
  if (x == 0.0 && signbit(x)) {
    memcpy(buf, "-0", 3);
    return 2;
  }
  return scr_f64_to_str(x, buf);
}

/* String inspection: util.inspect's quoting — single quotes by default,
 * double quotes when the text contains ' but no ", backticks when it has
 * both but neither ` nor ${, and single quotes (escaping each ') when it
 * has all of them. strEscape's ladder in scr_inspect.c (insp_pick_quote)
 * is the same rule over the same bytes; backslash/quote/C0/DEL escaped
 * (\b \t \n \f \r named, \x0B and the rest as \xNN — inspect's own
 * table). +1. */
ScrStr *scr_assert_inspect_str(const ScrStr *s) {
  char quote = '\'';
  bool hasSingle = false, hasDouble = false, hasBacktick = false, hasInterp = false;
  for (size_t i = 0; i < s->len; i++) {
    char c = s->data[i];
    if (c == '\'') hasSingle = true;
    else if (c == '"') hasDouble = true;
    else if (c == '`') hasBacktick = true;
    else if (c == '$' && i + 1 < s->len && s->data[i + 1] == '{') hasInterp = true;
  }
  if (hasSingle && !hasDouble) quote = '"';
  else if (hasSingle && hasDouble && !hasBacktick && !hasInterp) quote = '`';
  ScrAssertBuf b = {0};
  ab_char(&b, quote);
  for (size_t i = 0; i < s->len; i++) {
    unsigned char c = (unsigned char)s->data[i];
    if (c == (unsigned char)quote || c == '\\') {
      ab_char(&b, '\\');
      ab_char(&b, (char)c);
    } else if (c == '\b') {
      ab_cstr(&b, "\\b");
    } else if (c == '\t') {
      ab_cstr(&b, "\\t");
    } else if (c == '\n') {
      ab_cstr(&b, "\\n");
    } else if (c == '\f') {
      ab_cstr(&b, "\\f");
    } else if (c == '\r') {
      ab_cstr(&b, "\\r");
    } else if (c < 0x20 || c == 0x7f) {
      char esc[5];
      snprintf(esc, sizeof esc, "\\x%02X", c);
      ab_cstr(&b, esc);
    } else {
      ab_char(&b, (char)c);
    }
  }
  ab_char(&b, quote);
  return ab_take(&b);
}

/* ── the AssertionError properties ─────────────────────────────────────
 * Every AssertionError carries generatedMessage, code, actual, expected,
 * operator and diff, in that key order. A failure path records actual,
 * expected and operator first (scr_assert_record); the throw attaches
 * them and clears the record. */
static SCR_TL ScrDyn *g_record_actual, *g_record_expected;
static SCR_TL const char *g_record_operator;

/* Records the next AssertionError's actual and expected (+1 each, moved
 * in; NULL is undefined) and operator (a static string; NULL is
 * undefined). */
void scr_assert_record(ScrDyn *actual, ScrDyn *expected, const char *op) {
  if (g_record_actual) scr_dyn_release(g_record_actual);
  if (g_record_expected) scr_dyn_release(g_record_expected);
  g_record_actual = actual;
  g_record_expected = expected;
  g_record_operator = op;
}

/* One failure's recorded operands, owned by the frame that renders them.
 * A failure renders both operands into its message before it throws, and
 * the rendering inspects with getters on, so a getter can start another
 * assertion whose scr_assert_record() releases what the record holds — the
 * outer frame's operand when the record is its only owner (the
 * recorded-result paths take theirs straight from the record). The frame
 * that is about to render therefore takes the record's references for
 * itself: a nested assertion moves its own record in and out without
 * freeing them, and this frame throws with the operands it took. */
/* The registered message value (see scr_assert_message_value below). */
static SCR_TL ScrDyn *g_message_value;
static SCR_TL bool g_message_error;

/* The frame also takes the registered message value: rendering runs
 * getters, and an assertion one runs with its own registered message would
 * overwrite and then clear the thread-local slot, so the outer failure
 * would lose the message its caller passed. */
typedef struct {
  ScrDyn *actual;   /* +1, NULL when the failure recorded none */
  ScrDyn *expected; /* +1, NULL when the failure recorded none */
  const char *op;   /* static operator text, NULL for undefined */
  ScrDyn *message;  /* +1, the registered message value, NULL when none */
  bool message_error;
} ScrAssertFrame;

static void scr_assert_frame_take(ScrAssertFrame *f) {
  f->actual = g_record_actual;
  f->expected = g_record_expected;
  f->op = g_record_operator;
  g_record_actual = g_record_expected = NULL;
  g_record_operator = NULL;
  f->message = g_message_value;
  f->message_error = g_message_error;
  g_message_value = NULL;
  g_message_error = false;
}

static void scr_assert_frame_drop(ScrAssertFrame *f) {
  scr_dyn_release(f->actual);
  scr_dyn_release(f->expected);
  scr_dyn_release(f->message);
  f->actual = f->expected = f->message = NULL;
  f->op = NULL;
}

/* The compiler's form: borrowed values and an operator string. */
void scr_assert_record_dyn(ScrDyn *actual, ScrDyn *expected, ScrStr *op) {
  static const char *const operators[] = {
      "strictEqual", "notStrictEqual", "deepStrictEqual", "notDeepStrictEqual",
      "deepEqual", "notDeepEqual", "==", "!=", "fail", "throws", "doesNotThrow",
      "rejects", "doesNotReject", "match", "doesNotMatch", "ifError", "partialDeepStrictEqual",
  };
  const char *name = NULL;
  for (size_t i = 0; i < sizeof operators / sizeof operators[0]; i++) {
    if (op->len == strlen(operators[i]) && memcmp(op->data, operators[i], op->len) == 0) {
      name = operators[i];
    }
  }
  scr_assert_record(scr_dyn_retain(actual), scr_dyn_retain(expected), name);
}

static ScrDyn *scr_assert_dyn_text(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* Sets the error's own properties in Node's order. The values move in. */
static void scr_assert_attach_values(ScrError *e, bool generated, ScrDyn *actual, ScrDyn *expected,
                                     ScrDyn *op, ScrDyn *diff) {
  /* Node assigns generatedMessage, then name, then the rest; the view is
   * laid out when the first property is attached, so the seed places
   * generatedMessage before the class name. */
  scr_error_seed_own_prop("generatedMessage", 16, scr_dyn_new_bool(generated));
  ScrDyn *view = scr_dyn_from_error(e); /* generatedMessage, then name */
  scr_dyn_release(view);
  scr_error_set_code(e, "ERR_ASSERTION");
  scr_error_set_prop(e, "code", 4, scr_assert_dyn_text("ERR_ASSERTION"));
  scr_error_set_prop(e, "actual", 6, actual);
  scr_error_set_prop(e, "expected", 8, expected);
  scr_error_set_prop(e, "operator", 8, op);
  scr_error_set_prop(e, "diff", 4, diff);
  /* A view that already existed does not consume the seed; keep the value,
   * at the end of the order. */
  ScrDyn *leftover = scr_error_take_seed();
  if (leftover) scr_error_set_prop(e, "generatedMessage", 16, leftover);
}

/* Builds the AssertionError from a frame's operands, which move into the
 * error (`message` moves in too). */
static ScrError *scr_assert_error(ScrStr *message, bool generated, const char *diff, ScrAssertFrame *f) {
  ScrError *e = scr_error_new(SCR_ERR_ASSERTION, message);
  scr_str_release(message); /* scr_error_new retained its copy */
  e->name_present = true;
  ScrDyn *actual = f->actual ? f->actual : scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *expected = f->expected ? f->expected : scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *op = f->op ? scr_assert_dyn_text(f->op) : scr_dyn_retain(scr_dyn_undefined());
  f->actual = f->expected = NULL;
  f->op = NULL;
  scr_assert_attach_values(e, generated, actual, expected, op, scr_assert_dyn_text(diff));
  return e;
}

/* The options of the node:assert Assert instance whose call is running. The
 * compiled call sets them right before the runtime call
 * (scr_assert_set_options), the next AssertionError consumes them, and a
 * call that passes clears them (scr_assert_clear_options). */
enum { SCR_ASSERT_DIFF_FULL = 1, SCR_ASSERT_SKIP_PROTOTYPE = 2 };
static SCR_TL int g_instance_options;

void scr_assert_set_options(int options) { g_instance_options = options; }
void scr_assert_clear_options(void) { g_instance_options = 0; }
bool scr_assert_diff_full(void) { return (g_instance_options & SCR_ASSERT_DIFF_FULL) != 0; }
bool scr_assert_skip_prototype(void) {
  return (g_instance_options & SCR_ASSERT_SKIP_PROTOTYPE) != 0;
}

/* A message argument that is not a string (an untyped value, or an Error
 * to throw): the compiled call registers it before the assertion and passes
 * SCR_ASSERT_VALUE_MESSAGE as its message, which the failure paths compose
 * like any custom message. A failure whose message starts with it throws
 * the Error itself (innerFail's `message instanceof Error`) or puts
 * String(value) in its place with generatedMessage `!value`, as Node's
 * AssertionError does. Matching the sentinel keeps a registration that no
 * failure consumed from reaching another assertion. */
/* g_message_value and g_message_error, the registered message, are
 * declared above the failure frame, which detaches them. */

void scr_assert_message_value(ScrDyn *value, bool error) {
  if (g_message_value) scr_dyn_release(g_message_value);
  g_message_value = scr_dyn_retain(value);
  g_message_error = error;
}

void scr_assert_message_clear(void) {
  if (g_message_value) scr_dyn_release(g_message_value);
  g_message_value = NULL;
}

/** One failure's message: the caller's string, or the value a stored call
 * registered. A call carries it rather than reading the thread-local again,
 * so a nested assertion a predicate or getter runs cannot clear it; the
 * value is borrowed unless the carrier came from scr_assert_message_carry. */
typedef struct {
  ScrStr *text;
  bool has;
  ScrDyn *value;
} ScrAssertMsg;

/** Whether `text` is the registered-value sentinel. */
static bool scr_assert_message_sentinel(const ScrStr *text) {
  static const char sentinel[] = SCR_ASSERT_VALUE_MESSAGE;
  const size_t n = sizeof sentinel - 1;
  return text->len >= n && memcmp(text->data, sentinel, n) == 0;
}

/** The message a compiled call carries: a plain string as it is, or the
 * value the call registered, detached from the thread-local so user code
 * cannot reach it. The caller owns the value it hands back. */
static ScrAssertMsg scr_assert_message_carry(ScrStr *text, bool has) {
  ScrAssertMsg message = {text, has && text->len > 0, NULL};
  if (has && g_message_value != NULL && scr_assert_message_sentinel(text)) {
    message.value = g_message_value;
    g_message_value = NULL;
    g_message_error = false;
    message.text = NULL;
    message.has = message.value != NULL && scr_dyn_truthy(message.value);
  }
  return message;
}

/** The text a carried message stands for on an AssertionError: Node's
 * String(message). +1, or NULL with the conversion's exception pending. */
static ScrStr *scr_assert_msg_string(const ScrAssertMsg *message) {
  if (message->value != NULL) return scr_dyn_string_constructor(message->value);
  return message->text != NULL ? scr_str_retain(message->text) : scr_str_new("", 0);
}

/** The text Node interpolates a carried message into a template literal
 * with: an implicit ToString, which refuses a symbol. +1, or NULL. */
static ScrStr *scr_assert_msg_interpolated(const ScrAssertMsg *message) {
  if (message->value != NULL) return scr_dyn_string_coerce_js(message->value);
  return message->text != NULL ? scr_str_retain(message->text) : scr_str_new("", 0);
}

/** Whether a message value is an Error instance: Node's innerFail throws it
 * instead of building an AssertionError. */
static bool scr_av_message_is_error(const ScrDyn *value) {
  return scr_dyn_ref_is_error(value) ||
         (value->kind == SCR_DYN_OBJ && scr_dyn_obj_get(value, "%error", 6) != NULL);
}

/* The operators whose custom message createErrDiff interpolates into its
 * header (Node's kMethodsWithCustomMessageDiff): an implicit ToString that
 * refuses a symbol, where the AssertionError constructor calls String(). */
static bool scr_assert_diff_message_operator(const char *op) {
  return op != NULL && (strcmp(op, "strictEqual") == 0 || strcmp(op, "deepStrictEqual") == 0 ||
                        strcmp(op, "partialDeepStrictEqual") == 0);
}

/* Node's innerFail throws an Error message before it builds, or renders,
 * anything: a failure whose registered message is an Error throws it from
 * its frame without inspecting the operands, so their getters do not run
 * again. Returns whether it threw. */
static bool scr_assert_frame_throw_error_message(ScrAssertFrame *frame, const ScrStr *msg,
                                                 bool has_msg) {
  if (frame->message == NULL || !frame->message_error || !has_msg ||
      !scr_assert_message_sentinel(msg)) {
    return false;
  }
  ScrDyn *value = frame->message;
  frame->message = NULL;
  scr_assert_frame_drop(frame);
  g_instance_options = 0;
  scr_dyn_throw(value);
  return true;
}

/* The registered message, held in a call's own locals while its
 * comparison runs: the comparison can run getters, and an assertion one runs
 * with its own registered message would overwrite and then clear the
 * thread-local slot. */
typedef struct {
  ScrDyn *value; /* +1, NULL when none was registered */
  bool error;
  bool own; /* the call's message is the registered-value sentinel */
} ScrAssertHeldMsg;

static ScrAssertHeldMsg scr_assert_message_hold(const ScrStr *msg, bool has_msg) {
  ScrAssertHeldMsg held = {g_message_value, g_message_error,
                           has_msg && msg != NULL && scr_assert_message_sentinel(msg)};
  g_message_value = NULL;
  g_message_error = false;
  return held;
}

/* Puts a held message back once the comparison finished, dropping whatever
 * a nested assertion left in the slot. When the comparison passed or threw,
 * the call's own registration is released instead: no failure will consume
 * it, and an exception skips the compiled code's assert.messageClear. A
 * registration that belongs to an enclosing assertion goes back for it. */
static void scr_assert_message_restore(ScrAssertHeldMsg *held, bool failing) {
  if (g_message_value) scr_dyn_release(g_message_value);
  g_message_value = NULL;
  g_message_error = false;
  if (held->value == NULL) return;
  if (held->own && !failing) {
    scr_dyn_release(held->value);
  } else {
    g_message_value = held->value;
    g_message_error = held->error;
  }
  held->value = NULL;
}

/* Throws an AssertionError with `message` (ownership MOVES in) and the
 * frame's actual, expected and operator (which move with it). `generated`
 * says whether the message is Node's generated one. The exception is
 * pending on return — callers return through the emitter's pending check
 * like every other throwing libCall. */
static void scr_assert_fail_frame(ScrStr *message, bool generated, bool generated_from_truthiness,
                                  ScrAssertFrame *frame) {
  static const char sentinel[] = SCR_ASSERT_VALUE_MESSAGE;
  const size_t n = sizeof sentinel - 1;
  ScrDyn *value = frame->message;
  const bool error = frame->message_error;
  frame->message = NULL;
  if (value && !(message->len >= n && memcmp(message->data, sentinel, n) == 0)) {
    /* Not this failure's message: a registration an enclosing assertion
     * made stays for it, as it would have without the frame. */
    if (g_message_value == NULL) {
      g_message_value = value;
      g_message_error = error;
    } else {
      scr_dyn_release(value);
    }
    value = NULL;
  }
  if (value) {
    if (error) {
      scr_str_release(message);
      scr_assert_frame_drop(frame);
      g_instance_options = 0;
      scr_dyn_throw(value);
      return;
    }
    ScrStr *text = scr_assert_diff_message_operator(frame->op) ? scr_dyn_string_coerce_js(value)
                                                              : scr_dyn_string_constructor(value);
    /* AssertionError sets generatedMessage to !message; assert.ok overrides
     * it with its own message == null test, so only the former derives the
     * flag from the value's truthiness. */
    if (generated_from_truthiness) generated = !scr_dyn_truthy(value);
    scr_dyn_release(value);
    if (!text) {
      scr_str_release(message);
      scr_assert_frame_drop(frame);
      return;
    }
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_write(&b, text->data, text->len);
    scr_jb_write(&b, message->data + n, message->len - n);
    scr_str_release(text);
    scr_str_release(message);
    message = scr_jb_finish(&b);
  }
  ScrError *e = scr_assert_error(message, generated, scr_assert_diff_full() ? "full" : "simple", frame);
  g_instance_options = 0;
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

/* The ordinary failure: it takes the record as its frame, so rendering the
 * recorded operands cannot be invalidated by a nested assertion. */
static void scr_assert_fail_with(ScrStr *message, bool generated, bool generated_from_truthiness) {
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  scr_assert_fail_frame(message, generated, generated_from_truthiness, &frame);
}

void scr_assert_fail(ScrStr *message, bool generated) {
  scr_assert_fail_with(message, generated, true);
}

/* assert.fail(actual, expected[, message[, operator[, stackStartFn]]]) —
 * the deprecated multi-argument form (Node's innerFail). A message that is
 * an Error is thrown itself; otherwise the AssertionError carries actual,
 * expected and the operator value, and either the message's String() form
 * (generatedMessage `!message`, so the empty string counts as generated) or
 * Node's generated `${inspect(actual)} ${operator} ${inspect(expected)}`
 * when the message is absent or nullish. The lowering supplies the
 * operator default ("!=" for exactly two arguments, "fail" otherwise).
 * Everything moves in. Throws. */
static ScrStr *scr_assert_cf_inspect(const ScrDyn *d); /* the dyn renderer below */

void scr_assert_deprecated_fail(ScrDyn *actual, ScrDyn *expected, ScrDyn *message,
                                ScrDyn *operator_value, ScrDyn *default_operator) {
  /* Node's `operator === undefined ? default : operator`: a null operator
   * stays null in the property and in the generated message. */
  if (!operator_value || operator_value == scr_dyn_undefined()) operator_value = default_operator;
  if (message && (scr_dyn_ref_is_error(message) || scr_dyn_is_error_prototype(message))) {
    scr_dyn_throw(scr_dyn_retain(message));
    return;
  }
  bool generated;
  ScrStr *text;
  if (!message || scr_dyn_is_nullish(message)) {
    ScrStr *ia = scr_assert_cf_inspect(actual);
    ScrStr *ib = scr_assert_cf_inspect(expected);
    ScrStr *op = scr_dyn_string_coerce_js(operator_value);
    if (scr_exc_pending()) {
      scr_str_release(ia);
      scr_str_release(ib);
      return;
    }
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_write(&b, ia->data, ia->len);
    scr_jb_putc(&b, ' ');
    if (op) scr_jb_write(&b, op->data, op->len);
    scr_jb_putc(&b, ' ');
    scr_jb_write(&b, ib->data, ib->len);
    scr_str_release(ia);
    scr_str_release(ib);
    if (op) scr_str_release(op);
    text = scr_jb_finish(&b);
    generated = true;
  } else {
    text = scr_dyn_string_coerce_js(message);
    if (scr_exc_pending()) return;
    generated = !scr_dyn_truthy(message);
  }
  ScrError *e = scr_error_new(SCR_ERR_ASSERTION, text);
  scr_str_release(text);
  e->name_present = true;
  scr_assert_attach_values(e, generated, scr_dyn_retain(actual), scr_dyn_retain(expected),
                           scr_dyn_retain(operator_value),
                           scr_assert_dyn_text(scr_assert_diff_full() ? "full" : "simple"));
  g_instance_options = 0;
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

/* A custom message that Node passes to the AssertionError constructor
 * (innerFail): the message is kept as is, and generatedMessage is
 * `!message`, so the empty string counts as generated. Borrows msg. */
static void scr_assert_fail_custom(ScrStr *msg) {
  scr_assert_fail(scr_str_retain(msg), msg->len == 0);
}

/* A generated message. */
void scr_assert_fail_msg(ScrStr *message) { scr_assert_fail(message, true); }

/* assert(value) / assert.ok(value[, message]) / assert.fail([message]):
 * the frontend computed the truthiness and the FULL message (the user's
 * string, or the compile-time "The expression evaluated to a falsy
 * value:\n\n  <source text>\n" — the source is a compile-time constant
 * where Node re-reads the file). */
void scr_assert_ok(bool pass, ScrStr *message, bool generated, bool generated_from_truthiness) {
  if (pass) return;
  scr_assert_fail_with(scr_str_retain(message), generated, generated_from_truthiness);
}

/* SameValue over doubles — Object.is, the comparison of strictEqual AND
 * deepStrictEqual for numbers (NaN equals NaN; +0 and -0 differ). */
/* ── deepStrictEqual over cyclic values ────────────────────────────────
 * RECURSIVE record types permit reference cycles; Node's deep equality
 * memoizes (value1, value2) pairs so equal cyclic structures compare
 * true instead of recursing forever. The compiler-emitted per-type
 * helpers over cycle-capable types wrap their walks in enter/leave: a
 * PAIR already being compared answers equal (the coinductive step —
 * Node's memo behavior exactly). The stack is global (comparisons never
 * interleave; the emitted walks cannot throw mid-compare). */
static SCR_TL struct { const void *a, *b; } *g_deq_stack;
static SCR_TL size_t g_deq_len;
static SCR_TL size_t g_deq_cap;

bool scr_assert_deq_enter(const void *a, const void *b) {
  for (size_t i = 0; i < g_deq_len; i++) {
    if (g_deq_stack[i].a == a && g_deq_stack[i].b == b) return true;
  }
  if (g_deq_len == g_deq_cap) {
    g_deq_cap = g_deq_cap ? g_deq_cap * 2 : 8;
    g_deq_stack = realloc(g_deq_stack, g_deq_cap * sizeof *g_deq_stack);
    if (!g_deq_stack) scr_assert_oom();
  }
  g_deq_stack[g_deq_len].a = a;
  g_deq_stack[g_deq_len].b = b;
  g_deq_len++;
  return false;
}

void scr_assert_deq_leave(void) {
  if (g_deq_len > 0) g_deq_len--;
}

bool scr_assert_same_value_f64(double a, double b) {
  if (a == b) return a != 0.0 || signbit(a) == signbit(b);
  return isnan(a) && isnan(b);
}

/* ── generated equality messages (assertion_error.js, scalar slice) ──── */

static const char *scr_assert_eq_header(bool deep) {
  return deep ? "Expected values to be strictly deep-equal:"
              : "Expected values to be strictly equal:";
}

static const char *scr_assert_neq_header(bool deep) {
  return deep ? "Expected \"actual\" not to be strictly deep-equal to:"
              : "Expected \"actual\" to be strictly unequal to:";
}

/* The failing NOT-equal operators (values compared equal): the custom
 * message stands alone; the generated one inlines a short single-line
 * inspect after the header (<= 5 chars), block form otherwise. `insp` is
 * the inspected actual value (borrowed bytes). Exported for the spoke
 * files that carry their own inspection (scr_symbol.c). */
void scr_assert_neq_fail(const char *insp, size_t ilen, bool deep,
                         ScrStr *msg, bool has_msg) {
  if (has_msg) {
    scr_assert_fail_custom(msg);
    return;
  }
  ScrAssertBuf b = {0};
  ab_cstr(&b, scr_assert_neq_header(deep));
  ab_cstr(&b, ilen > 5 ? "\n\n" : " ");
  ab_bytes(&b, insp, ilen);
  scr_assert_fail_msg(ab_take(&b));
}

/* The failing EQUAL operators: createErrDiff's scalar paths — a custom
 * message replaces the HEADER (Node appends the diff below it; the empty
 * string falls back to the default header, `message ||` in Node).
 * `quotes` counts the string-typed sides (each contributes 2 quote
 * characters excluded from the short-form budget); `both_zero` is the
 * ±0-vs-±0 special case (never short); `strings` enables the stacked
 * form's first-difference `^` indicator (string pairs only, combined
 * inspected length within the 80-column non-TTY default). Exported for
 * scr_symbol.c's symbol comparison. */
void scr_assert_eq_fail(const char *ia, size_t la, const char *ib, size_t lb,
                        int quotes, bool both_zero, bool strings, bool deep,
                        ScrStr *msg, bool has_msg) {
  ScrAssertBuf b = {0};
  bool custom = has_msg && msg->len > 0;
  if (custom) {
    ab_str(&b, msg);
  } else {
    ab_cstr(&b, scr_assert_eq_header(deep));
  }
  size_t stringsLen = la + lb - (size_t)(2 * quotes);
  if (stringsLen <= 12 && !both_zero) {
    ab_cstr(&b, "\n\n");
    ab_bytes(&b, ia, la);
    ab_cstr(&b, " !== ");
    ab_bytes(&b, ib, lb);
    ab_cstr(&b, "\n");
  } else {
    ab_cstr(&b, "\n+ actual - expected\n\n+ ");
    ab_bytes(&b, ia, la);
    ab_cstr(&b, "\n- ");
    ab_bytes(&b, ib, lb);
    if (strings && la + lb <= 80) {
      /* The first-difference indicator (getStackedDiff): the first index
       * where actual's characters stop matching expected's — skipped when
       * that lands within the first two content characters (i < 3 over the
       * quoted text) or when actual is a prefix of expected. Node computes
       * this over the INSPECTED text of every simple stacked diff (numbers
       * and symbols included — getSimpleDiff hands getStackedDiff the
       * rendered strings, so its typeof-string test is always true), so
       * every scalar caller passes `strings` true. */
      size_t i = 0;
      while (i < la && i < lb && ia[i] == ib[i]) i++;
      if (i < la && i >= 3) {
        ab_char(&b, '\n');
        for (size_t k = 0; k < i + 2; k++) ab_char(&b, ' ');
        ab_char(&b, '^');
      }
    }
    ab_cstr(&b, "\n");
  }
  scr_assert_fail(ab_take(&b), !custom);
}

/* The equality operators' names, for the AssertionError's operator. */
const char *scr_assert_eq_operator(bool negated, bool deep) {
  return negated ? (deep ? "notDeepStrictEqual" : "notStrictEqual")
                 : (deep ? "deepStrictEqual" : "strictEqual");
}

/* strictEqual / notStrictEqual / deepStrictEqual / notDeepStrictEqual over
 * numbers: Object.is comparison, inspect distinguishes -0. */
void scr_assert_eq_f64(double a, double b, bool negated, bool deep,
                       ScrStr *msg, bool has_msg) {
  bool same = scr_assert_same_value_f64(a, b);
  if ((negated && !same) || (!negated && same)) return;
  scr_assert_record(scr_dyn_new_num(a), scr_dyn_new_num(b), scr_assert_eq_operator(negated, deep));
  char ia[40], ib[40];
  size_t la = scr_assert_inspect_f64(a, ia);
  if (negated) {
    scr_assert_neq_fail(ia, la, deep, msg, has_msg);
    return;
  }
  size_t lb = scr_assert_inspect_f64(b, ib);
  scr_assert_eq_fail(ia, la, ib, lb, 0, a == 0.0 && b == 0.0, true, deep, msg, has_msg);
}

/* The string forms: byte equality IS SameValue for canonical storage. */
void scr_assert_eq_str(ScrStr *a, ScrStr *b, bool negated, bool deep,
                       ScrStr *msg, bool has_msg) {
  bool same = a->len == b->len && memcmp(a->data, b->data, a->len) == 0;
  if ((negated && !same) || (!negated && same)) return;
  scr_assert_record(scr_dyn_new_str(a), scr_dyn_new_str(b), scr_assert_eq_operator(negated, deep));
  ScrStr *ia = scr_assert_inspect_str(a);
  if (negated) {
    scr_assert_neq_fail(ia->data, ia->len, deep, msg, has_msg);
    scr_str_release(ia);
    return;
  }
  ScrStr *ib = scr_assert_inspect_str(b);
  scr_assert_eq_fail(ia->data, ia->len, ib->data, ib->len, 2, false, true, deep,
                     msg, has_msg);
  scr_str_release(ia);
  scr_str_release(ib);
}

/* The boolean forms. */
void scr_assert_eq_bool(bool a, bool b, bool negated, bool deep,
                        ScrStr *msg, bool has_msg) {
  bool same = a == b;
  if ((negated && !same) || (!negated && same)) return;
  scr_assert_record(scr_dyn_new_bool(a), scr_dyn_new_bool(b), scr_assert_eq_operator(negated, deep));
  const char *ia = a ? "true" : "false";
  if (negated) {
    scr_assert_neq_fail(ia, strlen(ia), deep, msg, has_msg);
    return;
  }
  const char *ib = b ? "true" : "false";
  scr_assert_eq_fail(ia, strlen(ia), ib, strlen(ib), 0, false, true, deep, msg,
                     has_msg);
}

/* assert.equal / assert.notEqual: the frontend supplies the completed
 * Abstract Equality verdict (including Node v24's NaN-equals-NaN legacy
 * exception) and util.inspect renderings of the original operands. Node's
 * generated legacy message is one line: "actual == expected" / "actual !=
 * expected". A supplied message, including the empty string, replaces it. */
void scr_assert_loose_result(bool equal, bool negated, ScrStr *actual,
                             ScrStr *expected, ScrStr *msg, bool has_msg) {
  if ((negated && !equal) || (!negated && equal)) return;
  if (has_msg) {
    scr_assert_fail_custom(msg);
    return;
  }
  ScrAssertBuf b = {0};
  ab_str(&b, actual);
  ab_cstr(&b, negated ? " != " : " == ");
  ab_str(&b, expected);
  scr_assert_fail_msg(ab_take(&b));
}

/* deepStrictEqual / notDeepStrictEqual over COMPOSITE values: the frontend
 * synthesized the honest structural comparison; this only turns its verdict
 * into Node's throw. The generated message is the header line alone —
 * rendering the value diff needs util.inspect, which has no static
 * lowering (SEMANTICS.md 102). */
static ScrStr *scr_assert_dyn_eq_message(ScrDyn *a, ScrDyn *b, bool deep, ScrStr *msg, bool has_msg,
                                         bool full);
static ScrStr *scr_assert_dyn_neq_message(ScrDyn *a, bool deep, bool full);

void scr_assert_deep_result(bool equal, bool negated, ScrStr *msg, bool has_msg) {
  if ((negated && !equal) || (!negated && equal)) return;
  /* The compiled caller recorded actual and expected when both have a
   * checked-dynamic form; the message renders them as Node does. The frame
   * takes those references before anything renders: the record is often
   * their only owner, and inspecting them runs getters that can start
   * another assertion. */
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  ScrDyn *actual = frame.actual, *expected = frame.expected;
  if (actual && expected && actual->kind != SCR_DYN_UNDEF && expected->kind != SCR_DYN_UNDEF) {
    if (!negated) {
      scr_assert_fail_frame(scr_assert_dyn_eq_message(actual, expected, true, msg, has_msg, scr_assert_diff_full()),
                            !(has_msg && msg->len > 0), true, &frame);
    } else if (has_msg) {
      scr_assert_fail_frame(scr_str_retain(msg), msg->len == 0, true, &frame);
    } else {
      scr_assert_fail_frame(scr_assert_dyn_neq_message(actual, true, scr_assert_diff_full()), true, true, &frame);
    }
    return;
  }
  if (has_msg && (negated || msg->len > 0)) {
    /* Node: the not-equal operators use the message ALONE (even empty);
     * the equal operators use it as the diff HEADER when non-empty —
     * without a rendered diff below it the two collapse to the same
     * shape here. */
    scr_assert_fail_frame(scr_str_retain(msg), msg->len == 0, true, &frame);
    return;
  }
  const char *base = negated ? scr_assert_neq_header(true) : scr_assert_eq_header(true);
  scr_assert_fail_frame(scr_str_new(base, strlen(base)), true, true, &frame);
}

/* deepStrictEqual's content comparison over bytes values (the brand is
 * the frontend's compile-time question — see the header). One elem kind
 * by construction (the frontend's same-static-type gate), but the elem
 * check stays: a defensive answer beats a miscompare. */
static bool scr_assert_bytes_content_eq(const ScrBytes *a, const ScrBytes *b) {
  SCR_BYTES_SNAPSHOT(a);
  SCR_BYTES_SNAPSHOT(b);
  if (a->elem != b->elem || a->len != b->len) return false;
  size_t nbytes = a->len * scr_bytes_elem_size(a->elem);
  return nbytes == 0 || memcmp(a->data, b->data, nbytes) == 0;
}

bool scr_assert_bytes_deep_eq(const ScrBytes *a, const ScrBytes *b, bool brands_eq) {
  return brands_eq && scr_assert_bytes_content_eq(a, b);
}

/* strictEqual / notStrictEqual over bytes values: reference identity.
 * The generated messages are Node's OBJECT-comparison headers (createErrDiff
 * routes objects through the reference-equality wording, not the scalar
 * "strictly equal" one); the value renderings below them need the
 * assert-style diff engine, so the header stands alone — the composite
 * stance (SEMANTICS.md 102). */
void scr_assert_ref_eq_bytes(const ScrBytes *a, const ScrBytes *b, bool negated,
                             bool brands_eq, ScrStr *msg, bool has_msg) {
  bool same = a == b;
  if ((negated && !same) || (!negated && same)) return;
  scr_assert_record(scr_dyn_new_bytes(a), scr_dyn_new_bytes(b), scr_assert_eq_operator(negated, false));
  if (has_msg && (negated || msg->len > 0)) {
    /* The deepResult message stance: not-equal operators use it alone
     * (even empty); the equal operators use a non-empty one as the diff
     * header — headerless diffs collapse both to the message itself. */
    scr_assert_fail_custom(msg);
    return;
  }
  const char *h;
  if (negated) {
    h = "Expected \"actual\" not to be reference-equal to \"expected\":";
  } else if (brands_eq && scr_assert_bytes_content_eq(a, b)) {
    h = "Values have same structure but are not reference-equal:";
  } else {
    h = "Expected \"actual\" to be reference-equal to \"expected\":";
  }
  scr_assert_fail_msg(scr_str_new(h, strlen(h)));
}

/* strictEqual / notStrictEqual over function values: reference identity.
 * Two distinct functions are never deep-equal, so the failing equal form
 * always takes the reference-equality expectation header. */
void scr_assert_ref_eq_fn(const ScrClosure *a, const ScrClosure *b, bool negated,
                          ScrStr *msg, bool has_msg) {
  bool same = a == b;
  if ((negated && !same) || (!negated && same)) return;
  /* Function values have no runtime box here; actual and expected stay
   * undefined. */
  scr_assert_record(NULL, NULL, scr_assert_eq_operator(negated, false));
  if (has_msg && (negated || msg->len > 0)) {
    scr_assert_fail_custom(msg);
    return;
  }
  const char *h = negated
                      ? "Expected \"actual\" not to be reference-equal to \"expected\":"
                      : "Expected \"actual\" to be reference-equal to \"expected\":";
  scr_assert_fail_msg(scr_str_new(h, strlen(h)));
}

/* ── strictEqual / deepStrictEqual over CHECKED-DYNAMIC (dyn) operands ──
 * The checked-dynamic tree carries the value's kind at runtime, so one entry point serves
 * the whole quartet: SameValue for the strict pair (numbers by Object.is,
 * strings by bytes, units by kind, arrays/objects/bytes by node identity,
 * functions by the BOXED CLOSURE — two dyn crossings of one function are
 * the same JS function), a structural dyn walk for the deep pair.
 *
 * Failure messages reproduce Node's assertion_error.js against the v24
 * sources: inspectValue is a compact:false / sorted:true / depth-1000
 * rendering of the checked-dynamic tree (each entry on its own line, entries sorted by
 * their RENDERED text — Node's `sorted: true` sorts formatted entries),
 * the simple/stacked scalar forms match the static paths exactly,
 * and composite diffs run the real myers line diff with Node's printer
 * (5 context lines, then "..." and the "... Skipped lines" banner, comma
 * disparity between object lines treated as equal). Known divergences:
 * key sorting is UTF-8 byte order where Node sorts UTF-16 code units
 * (identical for ASCII keys), dyn function props are not rendered after
 * the [Function: name] form, and values rendering past ~4096 lines fall
 * back to the whole-value +/- form without context collapsing. */

/* JS SameValue over two dyn values (Object.is — the strictEqual and
 * notStrictEqual comparison). SameValue differs from === for numbers
 * alone; every other value, and every object's identity (the box is a
 * boundary artifact: a record's view, a function's closure, a handle and a
 * promise's adapter name the object they box), is strict equality's. */
static bool scr_assert_dyn_same_value(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM)
    return scr_assert_same_value_f64(a->v.num, b->v.num);
  return scr_dyn_strict_eq(a, b);
}

/* Node's strict deep equality over two dyn values: kind-wise — Object.is
 * numbers, byte-equal strings, units by kind, per-element arrays,
 * key-set-plus-values objects (dyn keys are unique, both enumerable key lists
 * are snapshotted before any getter runs, the lists' shared ordered prefix
 * compares through live reads on both sides, and every remaining expected key
 * must still be an own enumerable actual property with a live expected read),
 * brand-aware bytes (the buffer
 * flavor bit IS the Buffer-vs-Uint8Array prototype Node compares first),
 * reference identity for functions (boxed closure). Plain recursion:
 * JSON-origin dyn values are trees; a keyed-write cycle (h.self = h) has no
 * memo here where Node carries one (documented divergence). */
static const ScrDyn *scr_assert_loose_error_prop(const ScrDyn *d, const char *key, size_t len);
/* Node's error arm under the strict walk (defined with the loose helpers). */
static bool scr_assert_dyn_error(const ScrDyn *a, const ScrDyn *b);
/* The class name Node's error rendering prints (defined with ifError). */
static ScrDyn *scr_assert_constructor_name(const ScrDyn *v);

/* Node's strict prototype test for two error views: an error's observable
 * prototype (Error.prototype, a subclass's own class prototype) compares
 * by identity. A builtin error view other than a plain Error answers a
 * synthesized prototype per view, so the class its `constructor` read
 * names answers in that case. A read that throws leaves the exception
 * pending and answers false. */
static bool scr_assert_same_error_class(const ScrDyn *a, const ScrDyn *b) {
  ScrDyn *pa = scr_dyn_get_prototype((ScrDyn *)a);
  ScrDyn *pb = pa != NULL ? scr_dyn_get_prototype((ScrDyn *)b) : NULL;
  bool same = pa != NULL && pb != NULL && pa == pb;
  scr_dyn_release(pa);
  scr_dyn_release(pb);
  if (same) return true;
  if (scr_exc_pending()) return false;
  ScrDyn *ca = scr_dyn_obj_read(a, "constructor", 11);
  if (ca == NULL) return false;
  ScrDyn *cb = scr_dyn_obj_read(b, "constructor", 11);
  same = cb != NULL && scr_dyn_strict_eq(ca, cb);
  scr_dyn_release(ca);
  scr_dyn_release(cb);
  if (scr_exc_pending()) return false;
  return same;
}

/* The value a deep comparison reads for own property `ent` of `owner`. Node
 * reads `owner[key]`, so an accessor answers what its getter returns
 * (undefined without one). +1; NULL with the getter's exception pending. */
static ScrDyn *scr_assert_own_value(const ScrDyn *owner, ScrDynProp ent) {
  if (!ent.accessor) return scr_dyn_retain(ent.value);
  if (!ent.getter) return scr_dyn_retain(scr_dyn_undefined());
  /* The getter runs as a method of the object it is read from. It is
   * retained for the call: a configurable accessor's getter can delete its
   * own property while it runs, which would release the only reference to
   * the function box the call is executing. */
  ScrDyn *getter = scr_dyn_retain(ent.getter);
  scr_dyn_this_push_dyn(owner);
  ScrDyn *value = scr_dyn_call(getter, NULL, 0, "get");
  scr_dyn_this_pop();
  scr_dyn_release(getter);
  return value;
}

static bool scr_assert_dyn_deep_eq(const ScrDyn *a, const ScrDyn *b);
static bool scr_assert_loose_eq(const ScrDyn *a, const ScrDyn *b);
static bool scr_assert_loose_counted(ScrDynProp ent);

/* ── Node's array arm ──────────────────────────────────────────────────
 * comparisons.js walks an array pair in two passes: the expected side's own
 * ENUMERABLE NAMED keys first (getOwnNonIndexProperties), then the elements,
 * following the ACTUAL array's LIVE length (`for (i = 0; i < a.length;
 * i++)`, re-read every step). A getter the walk runs can therefore truncate
 * either array, append to one, or delete an index; an expected index the
 * actual side no longer owns hands the rest of the walk to sparseArrayEquiv,
 * which snapshots Object.keys of both sides once, then compares the keys from
 * that snapshot by their live values. The helpers below are that model over
 * the runtime's dense prefix (with its presence bits) plus the array's
 * property table. */

/* Node's `arr.length`. */
static size_t scr_assert_arr_len(const ScrDyn *arr) { return (size_t)scr_dyn_arr_length(arr); }

/* Whether index `i` is an own element (hasOwn(arr, i)); a hole is absent. */
static bool scr_assert_arr_has(const ScrDyn *arr, size_t i) {
#ifdef SCR_JS_OBJECT_MODEL
  if (i >= arr->v.arr.len && i < scr_assert_arr_len(arr)) {
    char key[24];
    int n = snprintf(key, sizeof key, "%zu", i);
    const ScrDyn *props = arr->v.arr.properties;
    return n > 0 && props != NULL && scr_dyn_obj_index_of(props, key, (size_t)n) != SIZE_MAX;
  }
#endif
  return scr_dyn_arr_has_index(arr, i);
}

/* Node's `arr[i]`: the element, undefined past the end or for a hole whose
 * read finds nothing on the prototype; +1. */
static ScrDyn *scr_assert_arr_at(const ScrDyn *arr, size_t i) {
  return scr_dyn_arr_at(arr, (double)i);
}

/* The canonical array index `key` spells (0…2^32-2, no leading zero), into
 * `*index`; false for a key Object.keys lists among the named properties. The
 * same rule the runtime's index writes apply. */
static bool scr_assert_arr_index_value(const char *key, size_t len, size_t *index) {
  if (len == 0 || len > 10 || (len > 1 && key[0] == '0')) return false;
  size_t value = 0;
  for (size_t i = 0; i < len; i++) {
    if (key[i] < '0' || key[i] > '9') return false;
    if (value > (4294967294ULL - (size_t)(key[i] - '0')) / 10) return false;
    value = value * 10 + (size_t)(key[i] - '0');
  }
  *index = value;
  return true;
}

/* Whether `key` spells a canonical array index: a key Object.keys lists
 * among the integer indices, not among the named properties. */
static bool scr_assert_arr_index_key(const char *key, size_t len) {
  size_t index = 0;
  return scr_assert_arr_index_value(key, len, &index);
}

/* Whether the dense prefix STORES element `i`, as opposed to a hole there.
 * `arr->v.arr.len` is the allocated prefix, which a length assignment far
 * past it leaves far below the logical length; the elements past it are own
 * index properties of the array's property table. */
static bool scr_assert_arr_dense_has(const ScrDyn *arr, size_t i) {
  return i < arr->v.arr.len && (arr->v.arr.presence == NULL || arr->v.arr.presence[i] != 0);
}

/* One key of a snapshotted Object.keys(arr): an own index key, or an
 * enumerable named property whose bytes the snapshot owns. Node reads
 * Object.keys(a) and Object.keys(b) once as a sparse comparison starts and
 * then walks those lists by position, so a getter the comparison runs that
 * deletes or replaces a property changes the value read for a key but never
 * which keys the walk visits — and one walk costs one enumeration instead of
 * one per key. A named key from an array's live property table is borrowed
 * until a getter runs, which is why the bytes are copied here. */
typedef struct {
  bool is_index;
  size_t index;   /* the element index of an index key */
  char *name;     /* owned bytes of a named key, NULL for an index key */
  size_t name_len;
} ScrAssertKey;

/* The array's own index properties that its property table holds, ascending.
 * A stored element is either a present slot of the dense prefix or such a
 * table entry; the hole run between the two is never walked, so enumerating a
 * sparse array costs the stored keys, never its logical length. */
typedef struct {
  size_t *items;
  size_t len;
} ScrAssertIndexList;

static int scr_assert_index_order(const void *a, const void *b) {
  size_t x = *(const size_t *)a;
  size_t y = *(const size_t *)b;
  return x < y ? -1 : x > y ? 1 : 0;
}

static void scr_assert_arr_index_list(const ScrDyn *arr, ScrAssertIndexList *list) {
  list->items = NULL;
  list->len = 0;
  const ScrDyn *props = arr->v.arr.properties;
  size_t count = props != NULL ? scr_dyn_obj_count(props) : 0;
  if (count == 0) return;
  size_t *items = malloc(count * sizeof *items);
  if (items == NULL) scr_assert_oom();
  size_t n = 0;
  for (size_t i = 0; i < count; i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(props, i);
    if (!scr_assert_loose_counted(ent)) continue;
    size_t index = 0;
    if (scr_assert_arr_index_value(ent.key, ent.key_len, &index)) items[n++] = index;
  }
  /* The table holds creation order; Object.keys lists indices ascending. */
  qsort(items, n, sizeof *items, scr_assert_index_order);
  list->items = items;
  list->len = n;
}

/* One own index key of the array, in ascending order: a present dense
 * element, or a table entry at an index the dense prefix does not store.
 * Answers the number of keys, appending their ScrAssertKey entries to `out`
 * when it is non-NULL. */
static size_t scr_assert_arr_walk_indexes(const ScrDyn *arr, const ScrAssertIndexList *indexes,
                                          ScrAssertKey *out) {
  size_t n = 0;
  size_t next = 0;
  for (size_t i = 0; i < arr->v.arr.len; i++) {
    if (next < indexes->len && indexes->items[next] == i) {
      /* The index reads this element whether the dense slot is a hole or a
       * value, so the pair of storages contributes one key. */
      if (out != NULL) {
        out[n].is_index = true;
        out[n].index = i;
        out[n].name = NULL;
        out[n].name_len = 0;
      }
      n++;
      next++;
      continue;
    }
    if (!scr_assert_arr_dense_has(arr, i)) continue;
    if (out != NULL) {
      out[n].is_index = true;
      out[n].index = i;
      out[n].name = NULL;
      out[n].name_len = 0;
    }
    n++;
  }
  for (; next < indexes->len; next++) {
    if (out != NULL) {
      out[n].is_index = true;
      out[n].index = indexes->items[next];
      out[n].name = NULL;
      out[n].name_len = 0;
    }
    n++;
  }
  return n;
}

/* The length of Object.keys(arr): own index keys ascending, then the
 * enumerable named properties in table order. */
static size_t scr_assert_arr_key_count(const ScrDyn *arr, const ScrAssertIndexList *indexes) {
  size_t n = scr_assert_arr_walk_indexes(arr, indexes, NULL);
  const ScrDyn *props = arr->v.arr.properties;
  for (size_t i = 0; props != NULL && i < scr_dyn_obj_count(props); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(props, i);
    if (scr_assert_loose_counted(ent) && !scr_assert_arr_index_key(ent.key, ent.key_len)) n++;
  }
  return n;
}

typedef struct {
  ScrAssertKey *items;
  size_t len;
} ScrAssertKeyList;

static void scr_assert_key_list_release(ScrAssertKeyList *list) {
  for (size_t i = 0; i < list->len; i++) free(list->items[i].name);
  free(list->items);
  list->items = NULL;
  list->len = 0;
}

/* Key predicates for the snapshot below: Object.keys lists an own enumerable
 * string property; the loose walk leaves the runtime's private %error marker
 * out, and an array's named keys leave its canonical index keys to the element
 * walk. */
static bool scr_assert_object_key_counted(ScrDynProp ent) { return ent.enumerable; }

static bool scr_assert_named_key_counted(ScrDynProp ent) {
  return scr_assert_loose_counted(ent) && !scr_assert_arr_index_key(ent.key, ent.key_len);
}

/* The length of Object.keys over the counted own properties. The lists are
 * read before any getter runs; a caller that only needs the count (Node's
 * up-front key-count test) pays no key copies. */
static size_t scr_assert_obj_key_count(const ScrDyn *obj, bool (*counted)(ScrDynProp)) {
  size_t count = 0;
  for (size_t i = 0; obj != NULL && i < scr_dyn_obj_count(obj); i++)
    count += counted(scr_dyn_obj_prop_at(obj, i));
  return count;
}

/* Copies one counted own property's key into the snapshot. */
static void scr_assert_key_list_append(ScrAssertKey *items, size_t *n, ScrDynProp ent) {
  char *name = malloc(ent.key_len + 1);
  if (name == NULL) scr_assert_oom();
  memcpy(name, ent.key, ent.key_len);
  name[ent.key_len] = '\0';
  items[*n].is_index = false;
  items[*n].index = 0;
  items[*n].name = name;
  items[*n].name_len = ent.key_len;
  (*n)++;
}

static int scr_assert_key_index_order(const void *x, const void *y) {
  size_t a = 0, b = 0;
  scr_assert_arr_index_value(((const ScrAssertKey *)x)->name,
                             ((const ScrAssertKey *)x)->name_len, &a);
  scr_assert_arr_index_value(((const ScrAssertKey *)y)->name,
                             ((const ScrAssertKey *)y)->name_len, &b);
  return a < b ? -1 : a > b ? 1 : 0;
}

/* Object.keys(obj) over an ordinary object's property table: its enumerable
 * own keys, `counted` selecting the walk's key set. The order is Object.keys'
 * — canonical index keys ascending, then the rest in table order — because
 * Node's ordered key-prefix comparison compares the two lists by position.
 * Every key's bytes are copied into owned storage, because a getter the
 * comparison runs can delete the property, reallocate the table, or replace
 * the object the borrowed key pointed into. `obj` may be NULL (an array with
 * no named-property table). Enumerating the stored entries costs the table,
 * never a logical length. */
static void scr_assert_obj_key_list_snapshot(ScrAssertKeyList *list, const ScrDyn *obj,
                                             bool (*counted)(ScrDynProp)) {
  list->items = NULL;
  list->len = 0;
  size_t count = scr_assert_obj_key_count(obj, counted);
  if (count == 0) return;
  ScrAssertKey *items = malloc(count * sizeof *items);
  if (items == NULL) scr_assert_oom();
  size_t n = 0;
  for (size_t i = 0; obj != NULL && i < scr_dyn_obj_count(obj); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(obj, i);
    if (counted(ent) && scr_assert_arr_index_key(ent.key, ent.key_len))
      scr_assert_key_list_append(items, &n, ent);
  }
  qsort(items, n, sizeof *items, scr_assert_key_index_order);
  for (size_t i = 0; obj != NULL && i < scr_dyn_obj_count(obj); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(obj, i);
    if (counted(ent) && !scr_assert_arr_index_key(ent.key, ent.key_len))
      scr_assert_key_list_append(items, &n, ent);
  }
  list->items = items;
  list->len = n;
}

/* Whether two snapshotted keys name the same key. */
static bool scr_assert_key_same(const ScrAssertKey *a, const ScrAssertKey *b) {
  if (a->is_index != b->is_index) return false;
  if (a->is_index) return a->index == b->index;
  return a->name_len == b->name_len && memcmp(a->name, b->name, a->name_len) == 0;
}

static ScrDyn *scr_assert_arr_key_read(const ScrDyn *arr, const ScrAssertKey *key);

/* Node's ordered key-prefix comparison: both lists name the same key at the
 * same position, so the pair is compared through live reads on BOTH sides —
 * `a[key]`, then `b[key]`. A getter that ran for an earlier key may have
 * deleted this key or replaced its value on either side; the read sees that,
 * including a deleted own property resolving through the prototype chain. */
static bool scr_assert_ordered_key_pair(const ScrDyn *a, const ScrDyn *b,
                                        const ScrAssertKey *key,
                                        bool (*eq)(const ScrDyn *, const ScrDyn *)) {
  if (a == NULL || b == NULL) return false;
  ScrDyn *va = scr_assert_arr_key_read(a, key);
  ScrDyn *vb = va != NULL ? scr_assert_arr_key_read(b, key) : NULL;
  bool same = va != NULL && vb != NULL && eq(va, vb);
  scr_dyn_release(va);
  scr_dyn_release(vb);
  return same;
}

/* Node's unordered key comparison: when the key's turn comes the actual side
 * must still hold it as an own enumerable property (Node reads that
 * descriptor), while the expected side is a live read, so a key an earlier
 * getter deleted still answers its inherited or undefined value. The actual
 * accessor, if any, runs as the value read. */
static bool scr_assert_unordered_key_pair(const ScrDyn *a, const ScrDyn *b,
                                          const ScrAssertKey *key,
                                          bool (*counted)(ScrDynProp),
                                          bool (*eq)(const ScrDyn *, const ScrDyn *)) {
  if (a == NULL || b == NULL || key->is_index) return false;
  size_t i = scr_dyn_obj_index_of(a, key->name, key->name_len);
  if (i == SIZE_MAX) return false;
  ScrDynProp ea = scr_dyn_obj_prop_at(a, i);
  if (!counted(ea)) return false;
  ScrDyn *va = scr_assert_own_value(a, ea);
  ScrDyn *vb = va != NULL ? scr_dyn_obj_read(b, key->name, key->name_len) : NULL;
  bool same = va != NULL && vb != NULL && eq(va, vb);
  scr_dyn_release(va);
  scr_dyn_release(vb);
  return same;
}

/* Object.keys(arr) as it stands now: own index keys ascending, then the
 * enumerable named properties in table order, every named key's bytes copied
 * so no later getter can invalidate them. Both storages are walked once: the
 * dense prefix with its presence bits, and the property table's index and
 * named keys. A logical length far past the stored elements costs nothing
 * here. */
static void scr_assert_key_list_snapshot(ScrAssertKeyList *list, const ScrDyn *arr) {
  list->items = NULL;
  list->len = 0;
  ScrAssertIndexList indexes;
  scr_assert_arr_index_list(arr, &indexes);
  size_t count = scr_assert_arr_key_count(arr, &indexes);
  if (count == 0) {
    free(indexes.items);
    return;
  }
  ScrAssertKey *items = malloc(count * sizeof *items);
  if (items == NULL) scr_assert_oom();
  size_t n = scr_assert_arr_walk_indexes(arr, &indexes, items);
  free(indexes.items);
  const ScrDyn *props = arr->v.arr.properties;
  for (size_t i = 0; props != NULL && i < scr_dyn_obj_count(props); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(props, i);
    if (!scr_assert_loose_counted(ent) || scr_assert_arr_index_key(ent.key, ent.key_len)) continue;
    char *name = malloc(ent.key_len + 1);
    if (name == NULL) scr_assert_oom();
    memcpy(name, ent.key, ent.key_len);
    name[ent.key_len] = '\0';
    items[n].is_index = false;
    items[n].index = 0;
    items[n].name = name;
    items[n].name_len = ent.key_len;
    n++;
  }
  list->items = items;
  list->len = n;
}

/* Whether a snapshotted key is an own property of `arr` right now, without
 * running user code: Node's hasOwn(arr, key). */
static bool scr_assert_arr_key_own(const ScrDyn *arr, const ScrAssertKey *key) {
  if (key->is_index) return scr_assert_arr_has(arr, key->index);
  const ScrDyn *props = arr->v.arr.properties;
  return props != NULL && scr_dyn_obj_index_of(props, key->name, key->name_len) != SIZE_MAX;
}

/* `arr[key]` for one snapshotted key: a live read that runs the accessor the
 * property stands for and, when the own property is gone, resolves through the
 * prototype chain as Node's read does; +1, or NULL with the getter's
 * exception pending. */
static ScrDyn *scr_assert_arr_key_read(const ScrDyn *arr, const ScrAssertKey *key) {
  if (key->is_index) return scr_assert_arr_at(arr, key->index);
  return scr_dyn_obj_read(arr, key->name, key->name_len);
}

/* Node's keyCheck named-key pass over an array pair: the expected side's own
 * enumerable named keys are snapshotted before any getter runs, and the
 * actual side must hold the same NUMBER of them (Node compares counts, so the
 * test costs no actual-side key copies). Each expected key then matches an own
 * enumerable actual property, with a live expected-side read: a getter that
 * deletes a later named key cannot end the walk before that key is visited,
 * and the deleted key reads as the expected array answers it now. */
static bool scr_assert_array_named_keys(const ScrDyn *pa, const ScrDyn *pb,
                                        bool (*eq)(const ScrDyn *, const ScrDyn *)) {
  size_t expected = scr_assert_obj_key_count(pb, scr_assert_named_key_counted);
  if (expected != scr_assert_obj_key_count(pa, scr_assert_named_key_counted)) return false;
  if (expected == 0) return true;
  ScrAssertKeyList keys_b;
  scr_assert_obj_key_list_snapshot(&keys_b, pb, scr_assert_named_key_counted);
  bool same = keys_b.len == expected;
  for (size_t i = 0; same && i < keys_b.len; i++)
    same = scr_assert_unordered_key_pair(pa, pb, &keys_b.items[i],
                                         scr_assert_named_key_counted, eq);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* Node's sparseArrayEquiv(a, b, mode, memos, i): once the expected side has
 * lost an index the actual side still owns, the two Object.keys lists must
 * have the same length, and every remaining expected key must read a value on
 * the actual side that is own or not undefined, and compare through `eq`.
 * `start` is the walk's position in Object.keys(b), exactly the value Node
 * passes. Both lists are snapshotted before the first comparison, as Node's
 * are, so a getter a comparison runs cannot change which keys the rest of the
 * walk visits; the values stay live reads by those stable keys. */
static bool scr_assert_sparse_array_equiv(const ScrDyn *a, const ScrDyn *b,
                                          bool (*eq)(const ScrDyn *, const ScrDyn *), size_t start) {
  ScrAssertKeyList keys_a, keys_b;
  scr_assert_key_list_snapshot(&keys_a, a);
  scr_assert_key_list_snapshot(&keys_b, b);
  bool same = keys_a.len == keys_b.len;
  for (size_t k = start; same && k < keys_b.len; k++) {
    const ScrAssertKey *key = &keys_b.items[k];
    ScrDyn *x = scr_assert_arr_key_read(a, key);
    if (x == NULL) {
      same = false;
      break;
    }
    if (x->kind == SCR_DYN_UNDEF && !scr_assert_arr_key_own(a, key)) {
      scr_dyn_release(x);
      same = false;
      break;
    }
    ScrDyn *y = scr_assert_arr_key_read(b, key);
    same = y != NULL && eq(x, y);
    scr_dyn_release(x);
    scr_dyn_release(y);
  }
  scr_assert_key_list_release(&keys_a);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* Node's objEquiv array element test, strict mode: an expected element that
 * is undefined must be an own undefined on the actual side (a hole does not
 * match), and every other expected element compares through the walk. */
static bool scr_assert_array_element_strict(const ScrDyn *x, const ScrDyn *y, bool x_own) {
  if (y->kind == SCR_DYN_UNDEF) return x->kind == SCR_DYN_UNDEF && x_own;
  return x->kind != SCR_DYN_UNDEF && scr_assert_dyn_deep_eq(x, y);
}

/* The same test in loose mode: a null expected element matches anything, and
 * a null actual element matches an expected undefined. */
static bool scr_assert_array_element_loose(const ScrDyn *x, const ScrDyn *y, bool x_own) {
  if (y->kind == SCR_DYN_NULL) return true;
  if (y->kind == SCR_DYN_UNDEF) return x->kind == SCR_DYN_UNDEF ? x_own : x->kind == SCR_DYN_NULL;
  if (x->kind == SCR_DYN_UNDEF) return false;
  return scr_assert_loose_eq(x, y);
}

static bool scr_assert_dyn_deep_eq_body(const ScrDyn *a, const ScrDyn *b) {
  if (a == b) return true;
  if (a->kind == SCR_DYN_PROXY || b->kind == SCR_DYN_PROXY) {
    scr_dyn_proxy_unsupported("deep equality");
    return false;
  }
  if (a->kind == SCR_DYN_TYPED_REF || b->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *ma = a->kind == SCR_DYN_TYPED_REF
                     ? scr_dyn_typed_ref_materialize(a)
                     : scr_dyn_retain((ScrDyn *)a);
    ScrDyn *mb = b->kind == SCR_DYN_TYPED_REF
                     ? scr_dyn_typed_ref_materialize(b)
                     : scr_dyn_retain((ScrDyn *)b);
    bool same = scr_assert_dyn_deep_eq(ma, mb);
    /* Two program class instances of error classes stay distinguishable
     * only through their typed references: both materialized views answer
     * the builtin Error constructor and a subclass view's synthesized
     * prototype is per view. Node's strict pass compares the class before
     * its error arm, so the class key answers here. */
    if (same && a->kind == SCR_DYN_TYPED_REF && b->kind == SCR_DYN_TYPED_REF &&
        !scr_assert_skip_prototype() && ma != NULL && mb != NULL && ma->kind == SCR_DYN_OBJ &&
        mb->kind == SCR_DYN_OBJ && scr_dyn_obj_get(ma, "%error", 6) != NULL &&
        scr_dyn_obj_get(mb, "%error", 6) != NULL &&
        (a->v.typed_ref.type_key_len != b->v.typed_ref.type_key_len ||
         memcmp(a->v.typed_ref.type_key, b->v.typed_ref.type_key,
                a->v.typed_ref.type_key_len) != 0))
      same = false;
    scr_dyn_release(ma);
    scr_dyn_release(mb);
    return same;
  }
  if (a->kind != b->kind) {


    return false;
  }
  switch (a->kind) {
    case SCR_DYN_SYMBOL:
      return a->v.symbol.value == b->v.symbol.value;
    case SCR_DYN_UNDEF:
    case SCR_DYN_NULL:
      return true;
    case SCR_DYN_BOOL:
      return a->v.b == b->v.b;
    case SCR_DYN_BIGINT:
      return scr_bigint_eq(a->v.bigint, b->v.bigint);
    case SCR_DYN_NUM:
      return scr_assert_same_value_f64(a->v.num, b->v.num);
    case SCR_DYN_STR:
      return a->v.str->len == b->v.str->len &&
             memcmp(a->v.str->data, b->v.str->data, a->v.str->len) == 0;
    case SCR_DYN_FUNC:
      return scr_dyn_strict_eq(a, b);
    case SCR_DYN_HANDLE:
      /* Node's deepStrictEqual over two distinct live handles walks own
       * enumerable props we do not model; same-handle is the only case a
       * compiled test can honestly answer (documented). */
      return a->v.handle.tag == b->v.handle.tag && a->v.handle.ptr == b->v.handle.ptr;
    case SCR_DYN_PROMISE:
      /* Node compares promises structurally (no own props → equal); the
       * honest arm here is identity — two distinct promises with equal
       * settlements would diverge (documented with the handle stance). One
       * promise is itself whichever adapter boxes it (strict_eq). */
      return scr_dyn_strict_eq(a, b);
    case SCR_DYN_BYTES: {
      /* The prototype gate, unless the Assert instance skips it. */
      if (a->buffer != b->buffer && !scr_assert_skip_prototype()) return false;
      const ScrBytes *x = a->v.bytes, *y = b->v.bytes;
      if (x->elem != y->elem || x->len != y->len) return false;
      return scr_assert_bytes_content_eq(x, y);
    }
    case SCR_DYN_ARR: {
      /* Node's array arm: equal lengths, then the expected side's named keys,
       * then the element loop over the ACTUAL side's live length. An
       * expected index the actual side has lost hands the rest to the sparse
       * arm; an index the actual side gained is compared too, and an absent
       * expected index never matches, not even the undefined an append
       * leaves there. Both element values are held for their comparison. */
      if (scr_assert_arr_len(a) != scr_assert_arr_len(b)) return false;
      /* The named tables belong to the arrays: a getter the pass runs can
       * replace either one. */
      ScrDyn *held_pa = a->v.arr.properties ? scr_dyn_retain(a->v.arr.properties) : NULL;
      ScrDyn *held_pb = b->v.arr.properties ? scr_dyn_retain(b->v.arr.properties) : NULL;
      bool named = scr_assert_array_named_keys(held_pa, held_pb, scr_assert_dyn_deep_eq);
      scr_dyn_release(held_pa);
      scr_dyn_release(held_pb);
      if (!named) return false;
      for (size_t i = 0; i < scr_assert_arr_len(a); i++) {
        if (!scr_assert_arr_has(b, i)) return scr_assert_sparse_array_equiv(a, b, scr_assert_dyn_deep_eq, i);
        ScrDyn *y = scr_assert_arr_at(b, i);
        ScrDyn *x = y != NULL ? scr_assert_arr_at(a, i) : NULL;
        bool same = x != NULL && y != NULL &&
                    scr_assert_array_element_strict(x, y, scr_assert_arr_has(a, i));
        scr_dyn_release(x);
        scr_dyn_release(y);
        if (!same) return false;
      }
      return true;
    }
    case SCR_DYN_OBJ: {
      const bool error_a = scr_dyn_obj_get(a, "%error", 6) != NULL;
      const bool error_b = scr_dyn_obj_get(b, "%error", 6) != NULL;
      if (error_a || error_b) {
        if (error_a != error_b) return false;
        /* Node's strict pass compares the two errors' class before its
         * error arm (comparisons.js compares `constructor`), so a subclass
         * instance never equals the base class's error; skipPrototype
         * asserts skip it. */
        if (!scr_assert_skip_prototype() && !scr_assert_same_error_class(a, b)) return false;
        /* Node's error arm: name, message, cause and `errors` are compared
         * whatever their enumerability and the stack never is. */
        if (!scr_assert_dyn_error(a, b)) return false;
      } else if (!scr_assert_skip_prototype() &&
                 (a->null_proto != b->null_proto || a->prototype != b->prototype)) {
        return false;
      }
      /* Node compares the enumerable own properties: a non-enumerable one
       * (a class view's accessor-backed members among them) takes no part.
       * Both Object.keys lists are snapshotted before any getter runs, and
       * their counts must match. The keys the lists share at the same
       * position (Node's ordered prefix) compare through live reads on both
       * sides; from the first differing key each expected key must still be
       * an own enumerable property of the actual side, and its expected value
       * is a live read. */
      size_t count_a = scr_assert_obj_key_count(a, scr_assert_object_key_counted);
      size_t count_b = scr_assert_obj_key_count(b, scr_assert_object_key_counted);
      if (count_a != count_b) return false;
      if (count_b == 0) return true;
      ScrAssertKeyList keys_a, keys_b;
      scr_assert_obj_key_list_snapshot(&keys_a, a, scr_assert_object_key_counted);
      scr_assert_obj_key_list_snapshot(&keys_b, b, scr_assert_object_key_counted);
      bool same = true;
      size_t i = 0;
      for (; same && i < keys_b.len && i < keys_a.len; i++) {
        if (!scr_assert_key_same(&keys_a.items[i], &keys_b.items[i])) break;
        same = scr_assert_ordered_key_pair(a, b, &keys_b.items[i], scr_assert_dyn_deep_eq);
      }
      for (; same && i < keys_b.len; i++)
        same = scr_assert_unordered_key_pair(a, b, &keys_b.items[i],
                                             scr_assert_object_key_counted,
                                             scr_assert_dyn_deep_eq);
      scr_assert_key_list_release(&keys_a);
      scr_assert_key_list_release(&keys_b);
      return same;
    }

    case SCR_DYN_TYPED_REF:
      return false; /* both mixed and same-kind capsules returned above */
  }
  return false; /* unreachable */
}

/* ── loose deep equality (Node's isDeepEqual) ───────────────────────────
 * comparisons.js in kLoose mode over two dyn values: primitives compare
 * with == (NaN equals NaN), there is no prototype check, an array element
 * matches a null element on the expected side, typed arrays compare by
 * tag with float elements compared by ===, and Sets and Maps match their
 * entries in Node's order, including the loosely equal primitive keys.
 * Like the strict walk, it has no cycle memo. */

/* A depth-first comparison borrows the values it descends through. A user
 * getter the walk runs (a property read, the error class check) can drop the
 * last reference to an ancestor the walk still holds, freeing it mid-walk;
 * each visited pair is therefore retained for the whole visit, so the walk
 * only ever reads storage its own frames own. */
static bool scr_assert_dyn_deep_eq(const ScrDyn *a, const ScrDyn *b) {
  if (a == NULL || b == NULL) return a == b;
  ScrDyn *held_a = scr_dyn_retain((ScrDyn *)a);
  ScrDyn *held_b = scr_dyn_retain((ScrDyn *)b);
  bool same = scr_assert_dyn_deep_eq_body(a, b);
  scr_dyn_release(held_a);
  scr_dyn_release(held_b);
  return same;
}

static bool scr_assert_loose_eq(const ScrDyn *a, const ScrDyn *b);

static bool scr_assert_loose_object(const ScrDyn *d) {
  switch (d->kind) {
    case SCR_DYN_ARR:
    case SCR_DYN_OBJ:
    case SCR_DYN_BYTES:
    case SCR_DYN_HANDLE:
    case SCR_DYN_PROMISE:
    case SCR_DYN_TYPED_REF:
    case SCR_DYN_PROXY:
      return true;
    default:
      return false;
  }
}

static bool scr_assert_loose_nan(const ScrDyn *d) {
  return d->kind == SCR_DYN_NUM && d->v.num != d->v.num;
}

/* The value of an enumerable own property, or NULL. Borrowed. */
static const ScrDyn *scr_assert_loose_entry(const ScrDyn *d, const char *key, size_t len) {
  size_t i = scr_dyn_obj_index_of(d, key, len);
  if (i == SIZE_MAX) return NULL;
  ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
  return ent.enumerable ? ent.value : NULL;
}

static bool scr_assert_loose_counted(ScrDynProp ent) {
  return ent.enumerable && !(ent.key_len == 6 && memcmp(ent.key, "%error", 6) == 0);
}

/* Node's keyCheck and objEquiv over two objects' enumerable own keys under
 * the loose walk: the same snapshotted lists, count test, ordered live-read
 * prefix and unordered own-descriptor remainder as the strict pass, with
 * `scr_assert_loose_eq` as the comparison. */
static bool scr_assert_loose_keys(const ScrDyn *a, const ScrDyn *b) {
  size_t count_a = scr_assert_obj_key_count(a, scr_assert_loose_counted);
  size_t count_b = scr_assert_obj_key_count(b, scr_assert_loose_counted);
  if (count_a != count_b) return false;
  if (count_b == 0) return true;
  ScrAssertKeyList keys_a, keys_b;
  scr_assert_obj_key_list_snapshot(&keys_a, a, scr_assert_loose_counted);
  scr_assert_obj_key_list_snapshot(&keys_b, b, scr_assert_loose_counted);
  bool same = true;
  size_t i = 0;
  for (; same && i < keys_b.len && i < keys_a.len; i++) {
    if (!scr_assert_key_same(&keys_a.items[i], &keys_b.items[i])) break;
    same = scr_assert_ordered_key_pair(a, b, &keys_b.items[i], scr_assert_loose_eq);
  }
  for (; same && i < keys_b.len; i++)
    same = scr_assert_unordered_key_pair(a, b, &keys_b.items[i],
                                         scr_assert_loose_counted, scr_assert_loose_eq);
  scr_assert_key_list_release(&keys_a);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* An error property read through the prototype chain; undefined when
 * absent. Borrowed. */
static const ScrDyn *scr_assert_loose_error_prop(const ScrDyn *d, const char *key, size_t len) {
  for (const ScrDyn *o = d; o && o->kind == SCR_DYN_OBJ; o = o->prototype) {
    const ScrDyn *v = scr_dyn_obj_get(o, key, len);
    if (v) return v;
  }
  return scr_dyn_undefined();
}

/* Node's `d[key]` for the error arm: the prototype chain's first entry for
 * the key, running an accessor's getter with `d` as the receiver (V8 reads
 * the property, so a getter's value is compared and a getter's throw is
 * the exception the assertion propagates). +1, or NULL with the getter's
 * exception pending. */
static ScrDyn *scr_assert_error_prop(const ScrDyn *d, const char *key, size_t len) {
  for (const ScrDyn *o = d; o && o->kind == SCR_DYN_OBJ; o = o->prototype) {
    size_t i = scr_dyn_obj_index_of(o, key, len);
    if (i == SIZE_MAX) continue;
    ScrDynProp ent = scr_dyn_obj_prop_at(o, i);
    if (!ent.accessor) return scr_dyn_retain(ent.value);
    if (!ent.getter) return scr_dyn_retain(scr_dyn_undefined());
    /* The getter is retained for the call: a configurable accessor's getter
     * can delete its own property while it runs, releasing the only
     * reference to the function box being executed. */
    ScrDyn *getter = scr_dyn_retain(ent.getter);
    scr_dyn_this_push_dyn(d);
    ScrDyn *value = scr_dyn_call(getter, NULL, 0, key);
    scr_dyn_this_pop();
    scr_dyn_release(getter);
    return value;
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* Whether the property exists as an own property of `d` (Node's
 * hasOwn(d, key): an accessor counts, whatever its enumerability). */
static bool scr_assert_has_own(const ScrDyn *d, const char *key, size_t len) {
  return scr_dyn_obj_index_of(d, key, len) != SIZE_MAX;
}

/* isError's arm: message, name, cause and errors compare unless the
 * expected side has them as enumerable own keys, and an own cause must
 * be own on both sides. The reads are property reads (getters run, their
 * throws propagate). */
static bool scr_assert_loose_error(const ScrDyn *a, const ScrDyn *b) {
  static const char *const props[] = {"message", "name", "cause", "errors"};
  for (size_t i = 0; i < 4; i++) {
    size_t len = strlen(props[i]);
    if (scr_assert_loose_entry(b, props[i], len)) continue;
    ScrDyn *va = scr_assert_error_prop(a, props[i], len);
    ScrDyn *vb = va != NULL ? scr_assert_error_prop(b, props[i], len) : NULL;
    bool same = va != NULL && vb != NULL && scr_assert_loose_eq(va, vb);
    scr_dyn_release(va);
    scr_dyn_release(vb);
    if (!same || scr_exc_pending()) return false;
  }
  if (scr_assert_has_own(a, "cause", 5) != scr_assert_has_own(b, "cause", 5)) return false;
  return true;
}

/* Node's error arm under the strict walk (comparisons.js): name, message,
 * cause and `errors` are compared whatever their enumerability, and the
 * stack never is. A property that is an own ENUMERABLE member of the
 * expected side is left to the caller's own-property walk. */
static bool scr_assert_dyn_error(const ScrDyn *a, const ScrDyn *b) {
  static const char *const props[] = {"message", "name", "cause", "errors"};
  for (size_t i = 0; i < 4; i++) {
    size_t len = strlen(props[i]);
    if (scr_assert_loose_entry(b, props[i], len)) continue;
    ScrDyn *va = scr_assert_error_prop(a, props[i], len);
    ScrDyn *vb = va != NULL ? scr_assert_error_prop(b, props[i], len) : NULL;
    bool same = va != NULL && vb != NULL && scr_assert_dyn_deep_eq(va, vb);
    scr_dyn_release(va);
    scr_dyn_release(vb);
    if (!same || scr_exc_pending()) return false;
  }
  if (scr_assert_has_own(a, "cause", 5) != scr_assert_has_own(b, "cause", 5)) return false;
  return true;
}

static bool scr_assert_loose_float_elem(ScrBytesElem elem) {
  return elem == SCR_BYTES_F16 || elem == SCR_BYTES_F32 || elem == SCR_BYTES_F64;
}

/* Typed arrays and Buffers: the same tag (a Buffer is a Uint8Array here),
 * float elements compared by ===, other elements by their bytes. */
bool scr_assert_loose_bytes_eq(const ScrBytes *x, const ScrBytes *y) {
  if (x->elem != y->elem || x->is_data_view != y->is_data_view || x->len != y->len) return false;
  if (!scr_assert_loose_float_elem(x->elem)) return scr_assert_bytes_content_eq(x, y);
  for (size_t i = 0; i < x->len; i++) {
    if (scr_bytes_get(x, (double)i) != scr_bytes_get(y, (double)i)) return false;
  }
  return true;
}

/* Two numbers under ==, with NaN equal to NaN. */
bool scr_assert_loose_f64_eq(double a, double b) {
  return a == b || (a != a && b != b);
}

static bool scr_assert_loose_bytes(const ScrDyn *a, const ScrDyn *b) {
  return scr_assert_loose_bytes_eq(a->v.bytes, b->v.bytes);
}

/* A RegExp handle's property through its handle ops (+1, never NULL). */
static ScrDyn *scr_assert_loose_regex_prop(const ScrDyn *d, const char *key) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
  ScrDyn *v = ops && ops->get ? ops->get(d->v.handle.ptr, key, strlen(key)) : NULL;
  return v ? v : scr_dyn_retain(scr_dyn_undefined());
}

static bool scr_assert_loose_regex(const ScrDyn *a, const ScrDyn *b) {
  static const char *const props[] = {"source", "flags", "lastIndex"};
  for (size_t i = 0; i < 3; i++) {
    ScrDyn *x = scr_assert_loose_regex_prop(a, props[i]);
    ScrDyn *y = scr_assert_loose_regex_prop(b, props[i]);
    bool same = scr_dyn_strict_eq(x, y);
    scr_dyn_release(x);
    scr_dyn_release(y);
    if (!same) return false;
  }
  return true;
}

/* A Set's or Map's live keys (or values), in insertion order, +1 each. */
typedef struct {
  ScrDyn **items;
  size_t len;
} ScrAssertDynList;

static ScrAssertDynList scr_assert_loose_list(ScrMap *map, bool values) {
  ScrAssertDynList list = {0};
  size_t cap = 0;
  scr_map_iter_enter(map);
  for (double i = 0; i < scr_map_iter_count(map); i++) {
    if (!scr_map_iter_live(map, i)) continue;
    if (list.len == cap) {
      cap = cap ? cap * 2 : 8;
      ScrDyn **grown = realloc(list.items, cap * sizeof *grown);
      if (!grown) scr_trap("scriptc: out of memory\n");
      list.items = grown;
    }
    list.items[list.len++] = values ? scr_map_dyn_value(map, i) : scr_map_dyn_key(map, i);
  }
  scr_map_iter_exit(map);
  return list;
}

static void scr_assert_loose_list_free(ScrAssertDynList *list) {
  for (size_t i = 0; i < list->len; i++) scr_dyn_release(list->items[i]);
  free(list->items);
  list->items = NULL;
  list->len = 0;
}

static size_t scr_assert_loose_size(ScrMap *map) {
  size_t size = 0;
  for (double i = 0; i < scr_map_iter_count(map); i++) size += scr_map_iter_live(map, i);
  return size;
}

/* findLooseMatchingPrimitives: 1 (true), 0 (false), or -1 for undefined
 * (whose alternative is null) and -2 for null (whose alternative is
 * undefined). */
static int scr_assert_loose_alternative(const ScrDyn *prim) {
  switch (prim->kind) {
    case SCR_DYN_UNDEF:
      return -1;
    case SCR_DYN_NULL:
      return -2;
    case SCR_DYN_SYMBOL:
      return 0;
    case SCR_DYN_STR: {
      double n;
      if (!scr_dyn_number_coerce_js(prim, &n)) return 0;
      return n == n;
    }
    case SCR_DYN_NUM:
      return prim->v.num == prim->v.num;
    default:
      return 1;
  }
}

/* The alternative of an undefined or null primitive, +1. */
static ScrDyn *scr_assert_loose_alternative_value(int alt) {
  return alt == -1 ? scr_dyn_new_null() : scr_dyn_retain(scr_dyn_undefined());
}

static bool scr_assert_loose_set_might_have(ScrMap *a, ScrMap *b, const ScrDyn *prim) {
  int alt = scr_assert_loose_alternative(prim);
  if (alt >= 0) return alt == 1;
  ScrDyn *value = scr_assert_loose_alternative_value(alt);
  bool might = !scr_map_dyn_has(b, value, false) && scr_map_dyn_has(a, value, false);
  scr_dyn_release(value);
  return might;
}

static bool scr_assert_loose_map_might_have(ScrMap *a, ScrMap *b, const ScrDyn *prim, const ScrDyn *item2) {
  int alt = scr_assert_loose_alternative(prim);
  if (alt >= 0) return alt == 1;
  ScrDyn *key = scr_assert_loose_alternative_value(alt);
  bool might = false;
  if (scr_map_dyn_has(a, key, false)) {
    ScrDyn *item1 = scr_map_dyn_get(a, key);
    might = item1 && scr_assert_loose_eq(item1, item2) && !scr_map_dyn_has(b, key, false);
    if (item1) scr_dyn_release(item1);
  }
  scr_dyn_release(key);
  return might;
}

/* arrayHasEqualElement: searches array[start..end) from the end; a match
 * is replaced by array[end]. */
static bool scr_assert_loose_array_has(ScrDyn **array, const ScrDyn *val1, size_t start, size_t end) {
  for (size_t i = end; i-- > start;) {
    if (scr_assert_loose_eq(val1, array[i])) {
      ScrDyn *held = array[i];
      array[i] = array[end];
      array[end] = held;
      return true;
    }
  }
  return false;
}

static bool scr_assert_loose_set_objects(ScrDyn **array, size_t count, ScrAssertDynList *a, ScrMap *b) {
  int direction = 1;
  size_t start = 0, end = count - 1;
  for (size_t k = 0; k < a->len; k++) {
    const ScrDyn *val1 = a->items[k];
    if (scr_map_dyn_has(b, val1, false)) continue;
    size_t inner = start;
    if (direction == 1) {
      if (scr_assert_loose_eq(val1, array[start])) {
        start++;
        continue;
      }
      if (start == end) return false;
      direction = -1;
      inner++;
    }
    if (!scr_assert_loose_eq(val1, array[end])) {
      direction = 1;
      if (!scr_assert_loose_array_has(array, val1, inner, end)) return false;
    }
    end--;
  }
  return true;
}

typedef bool (*ScrAssertDynEq)(const ScrDyn *a, const ScrDyn *b);

/* compareSmallSets, under the mode's comparator. */
static bool scr_assert_small_sets(ScrAssertDynEq eq, ScrAssertDynList *a, ScrMap *b, const ScrDyn *val,
                                  ScrAssertDynList *b_values, size_t b_next) {
  /* iteratorB.next(): the element after val, or undefined. */
  const ScrDyn *next_b = b_next < b_values->len ? b_values->items[b_next] : scr_dyn_undefined();
  const ScrDyn *first_a = a->items[0];
  if (eq(first_a, val)) {
    if (b_values->len == 1) return true;
    const ScrDyn *second_a = a->items[1];
    return scr_map_dyn_has(b, second_a, false) || eq(second_a, next_b);
  }
  if (a->len == 1 || !eq(a->items[1], val)) return false;
  return b_values->len == 1 || scr_map_dyn_has(b, first_a, false) || eq(first_a, next_b);
}

static bool scr_assert_loose_set(ScrMap *a, ScrMap *b) {
  size_t size = scr_assert_loose_size(a);
  if (size != scr_assert_loose_size(b)) return false;
  ScrAssertDynList av = scr_assert_loose_list(a, false);
  ScrAssertDynList bv = scr_assert_loose_list(b, false);
  ScrDyn **array = NULL;
  size_t count = 0;
  int result = -1;
  for (size_t i = 0; i < bv.len && result < 0; i++) {
    const ScrDyn *val = bv.items[i];
    if (scr_map_dyn_has(a, val, false)) continue;
    if (!scr_assert_loose_object(val) && !scr_assert_loose_set_might_have(a, b, val)) {
      result = 0;
      break;
    }
    if (!array) {
      if (size < 3) {
        result = scr_assert_small_sets(scr_assert_loose_eq, &av, b, val, &bv, i + 1);
        break;
      }
      array = malloc(bv.len * sizeof *array);
      if (!array) scr_trap("scriptc: out of memory\n");
    }
    array[count++] = (ScrDyn *)val;
  }
  if (result < 0) result = array ? scr_assert_loose_set_objects(array, count, &av, b) : 1;
  free(array);
  scr_assert_loose_list_free(&av);
  scr_assert_loose_list_free(&bv);
  return result == 1;
}

static bool scr_assert_loose_map_entry(ScrMap *b, const ScrDyn *key1, const ScrDyn *item1, const ScrDyn *key2) {
  if (!scr_assert_loose_eq(key1, key2)) return false;
  ScrDyn *item2 = scr_map_dyn_get(b, key2);
  bool same = item2 && scr_assert_loose_eq(item1, item2);
  if (item2) scr_dyn_release(item2);
  return same;
}

static bool scr_assert_loose_map_array_has(ScrDyn **array, const ScrDyn *key1, const ScrDyn *item1, ScrMap *b,
                                           size_t start, size_t end) {
  for (size_t i = end; i-- > start;) {
    if (scr_assert_loose_map_entry(b, key1, item1, array[i])) {
      ScrDyn *held = array[i];
      array[i] = array[end];
      array[end] = held;
      return true;
    }
  }
  return false;
}

static bool scr_assert_loose_map_objects(ScrDyn **array, size_t count, ScrAssertDynList *ak,
                                         ScrAssertDynList *avals, ScrMap *b) {
  int direction = 1;
  size_t start = 0, end = count - 1;
  for (size_t k = 0; k < ak->len; k++) {
    const ScrDyn *key1 = ak->items[k], *item1 = avals->items[k];
    if (!scr_assert_loose_object(key1) && scr_map_dyn_has(b, key1, false)) {
      ScrDyn *item2 = scr_map_dyn_get(b, key1);
      bool same = item2 && scr_assert_loose_eq(item1, item2);
      if (item2) scr_dyn_release(item2);
      if (same) continue;
    }
    size_t inner = start;
    if (direction == 1) {
      if (scr_assert_loose_map_entry(b, key1, item1, array[start])) {
        start++;
        continue;
      }
      if (start == end) return false;
      direction = -1;
      inner++;
    }
    if (!scr_assert_loose_map_entry(b, key1, item1, array[end])) {
      direction = 1;
      if (!scr_assert_loose_map_array_has(array, key1, item1, b, inner, end)) return false;
    }
    end--;
  }
  return true;
}

static bool scr_assert_loose_map(ScrMap *a, ScrMap *b) {
  size_t size = scr_assert_loose_size(a);
  if (size != scr_assert_loose_size(b)) return false;
  ScrAssertDynList ak = scr_assert_loose_list(a, false);
  ScrAssertDynList avals = scr_assert_loose_list(a, true);
  ScrAssertDynList bk = scr_assert_loose_list(b, false);
  ScrAssertDynList bvals = scr_assert_loose_list(b, true);
  ScrDyn **array = NULL;
  size_t count = 0;
  int result = -1;
  for (size_t i = 0; i < bk.len && result < 0; i++) {
    const ScrDyn *key2 = bk.items[i], *item2 = bvals.items[i];
    if (scr_assert_loose_object(key2)) {
      if (!array) {
        if (size == 1) {
          result = scr_assert_loose_eq(ak.items[0], key2) && scr_assert_loose_eq(avals.items[0], item2);
          break;
        }
        array = malloc(bk.len * sizeof *array);
        if (!array) scr_trap("scriptc: out of memory\n");
      }
      array[count++] = (ScrDyn *)key2;
      continue;
    }
    bool present = scr_map_dyn_has(a, key2, false);
    ScrDyn *item1 = present ? scr_map_dyn_get(a, key2) : NULL;
    bool same = item1 && scr_assert_loose_eq(item1, item2);
    if (item1) scr_dyn_release(item1);
    if (same) continue;
    if (!scr_assert_loose_map_might_have(a, b, key2, item2)) {
      result = 0;
      break;
    }
    if (!array) {
      array = malloc(bk.len * sizeof *array);
      if (!array) scr_trap("scriptc: out of memory\n");
    }
    array[count++] = (ScrDyn *)key2;
  }
  if (result < 0) result = array ? scr_assert_loose_map_objects(array, count, &ak, &avals, b) : 1;
  free(array);
  scr_assert_loose_list_free(&ak);
  scr_assert_loose_list_free(&avals);
  scr_assert_loose_list_free(&bk);
  scr_assert_loose_list_free(&bvals);
  return result == 1;
}

static bool scr_assert_loose_handle(const ScrDyn *a, const ScrDyn *b) {
  if (a->v.handle.tag != b->v.handle.tag) return false;
  switch (a->v.handle.tag) {
    case SCR_DYNH_DATE: {
      double x = scr_dyn_native_date_value(a), y = scr_dyn_native_date_value(b);
      return x == y || (x != x && y != y);
    }
    case SCR_DYNH_REGEXP:
      return scr_assert_loose_regex(a, b);
    case SCR_DYNH_SET:
      return scr_assert_loose_set(a->v.handle.ptr, b->v.handle.ptr);
    case SCR_DYNH_MAP:
      return scr_assert_loose_map(a->v.handle.ptr, b->v.handle.ptr);
    default:
      return a->v.handle.ptr == b->v.handle.ptr;
  }
}

static bool scr_assert_loose_array(const ScrDyn *a, const ScrDyn *b) {
  /* The loose walk is Node's objEquiv over the same key order as the strict
   * one: the expected side's named keys first, then the elements over the
   * actual side's live length, with a lost expected index handing the rest
   * to the sparse arm. */
  if (scr_assert_arr_len(a) != scr_assert_arr_len(b)) return false;
  ScrDyn *held_pa = a->v.arr.properties ? scr_dyn_retain(a->v.arr.properties) : NULL;
  ScrDyn *held_pb = b->v.arr.properties ? scr_dyn_retain(b->v.arr.properties) : NULL;
  bool named = scr_assert_array_named_keys(held_pa, held_pb, scr_assert_loose_eq);
  scr_dyn_release(held_pa);
  scr_dyn_release(held_pb);
  if (!named) return false;
  for (size_t i = 0; i < scr_assert_arr_len(a); i++) {
    if (!scr_assert_arr_has(b, i)) return scr_assert_sparse_array_equiv(a, b, scr_assert_loose_eq, i);
    ScrDyn *y = scr_assert_arr_at(b, i);
    ScrDyn *x = y != NULL ? scr_assert_arr_at(a, i) : NULL;
    bool same = x != NULL && y != NULL &&
                scr_assert_array_element_loose(x, y, scr_assert_arr_has(a, i));
    scr_dyn_release(x);
    scr_dyn_release(y);
    if (!same) return false;
  }
  return true;
}

static bool scr_assert_loose_eq_body(const ScrDyn *a, const ScrDyn *b);
static bool scr_assert_loose_eq(const ScrDyn *a, const ScrDyn *b) {
  if (a == NULL || b == NULL) return a == b;
  ScrDyn *held_a = scr_dyn_retain((ScrDyn *)a);
  ScrDyn *held_b = scr_dyn_retain((ScrDyn *)b);
  bool same = scr_assert_loose_eq_body(a, b);
  scr_dyn_release(held_a);
  scr_dyn_release(held_b);
  return same;
}

static bool scr_assert_loose_eq_body(const ScrDyn *a, const ScrDyn *b) {
  if (a == b) return true;
  if (a->kind == SCR_DYN_PROXY || b->kind == SCR_DYN_PROXY) {
    scr_dyn_proxy_unsupported("deep equality");
    return false;
  }
  if (a->kind == SCR_DYN_TYPED_REF || b->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *ma = a->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(a) : scr_dyn_retain((ScrDyn *)a);
    ScrDyn *mb = b->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(b) : scr_dyn_retain((ScrDyn *)b);
    bool same = ma && mb && scr_assert_loose_eq(ma, mb);
    if (ma) scr_dyn_release(ma);
    if (mb) scr_dyn_release(mb);
    return same;
  }
  if (!scr_assert_loose_object(a)) {
    if (scr_assert_loose_object(b)) return false;
    /* Functions are equal to themselves only; == would call their
     * toString against a string. */
    if (a->kind == SCR_DYN_FUNC || b->kind == SCR_DYN_FUNC) return scr_dyn_strict_eq(a, b);
    return scr_dyn_abstract_eq(a, b) || (scr_assert_loose_nan(a) && scr_assert_loose_nan(b));
  }
  if (!scr_assert_loose_object(b) || a->kind != b->kind) return false;
  switch (a->kind) {
    case SCR_DYN_ARR:
      return scr_assert_loose_array(a, b);
    case SCR_DYN_OBJ: {
      bool ea = scr_dyn_obj_get(a, "%error", 6) != NULL, eb = scr_dyn_obj_get(b, "%error", 6) != NULL;
      if (ea != eb) return false;
      if (ea && !scr_assert_loose_error(a, b)) return false;
      return scr_assert_loose_keys(a, b);
    }
    case SCR_DYN_BYTES:
      return scr_assert_loose_bytes(a, b);
    case SCR_DYN_HANDLE:
      return scr_assert_loose_handle(a, b);
    default:
      /* Promises: identity, whichever adapter boxes one (strict_eq). */
      return scr_dyn_strict_eq(a, b);
  }
}

/* ── inspectValue over the checked-dynamic tree (assertion_error.js's inspect options:
 * compact:false, sorted:true, depth 1000, maxArrayLength Infinity) ───── */

#define SCR_ASSERT_CF_DEPTH 1000

static void scr_assert_cf_pad(ScrAssertBuf *b, size_t n) {
  ab_grow(b, n);
  memset(b->data + b->len, ' ', n);
  b->len += n;
}

/* Property-key rendering: __proto__ bracketed, identifier-shaped keys
 * bare (the scr_inspect.c ladder), everything else inspect-quoted. */
static void scr_assert_cf_key(ScrAssertBuf *b, const char *key, size_t len) {
  if (len == 9 && memcmp(key, "__proto__", 9) == 0) {
    ab_cstr(b, "['__proto__']");
    return;
  }
  bool bare = len > 0;
  for (size_t i = 0; bare && i < len; i++) {
    char c = key[i];
    bool head_ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
    bool tail_ok = head_ok || (c >= '0' && c <= '9');
    bare = i == 0 ? head_ok : tail_ok;
  }
  if (bare) {
    ab_bytes(b, key, len);
    return;
  }
  ScrStr *raw = scr_str_new(key, len);
  ScrStr *q = scr_assert_inspect_str(raw);
  ab_str(b, q);
  scr_str_release(q);
  scr_str_release(raw);
}

/* One rendered object entry, for sorting before emission. */
typedef struct {
  char *text;
  size_t len;
} ScrCfEntry;

/* The growing entry list the container renderers collect into: a render
 * runs program getters, which can add properties while the table is being
 * walked, so the list grows as entries are produced instead of being sized
 * from an up-front count. */
typedef struct {
  ScrCfEntry *items;
  size_t len, cap;
} ScrCfEntries;

static char *scr_assert_cf_entry_copy(const char *text, size_t len) {
  char *copy = malloc(len ? len : 1);
  if (!copy) scr_assert_oom();
  if (len) memcpy(copy, text, len);
  return copy;
}

static void scr_assert_cf_entries_push(ScrCfEntries *list, char *text, size_t len) {
  if (list->len == list->cap) {
    size_t cap = list->cap ? list->cap * 2 : 8;
    if (cap < list->cap || cap > SIZE_MAX / sizeof *list->items) scr_assert_oom();
    ScrCfEntry *items = realloc(list->items, cap * sizeof *items);
    if (!items) scr_assert_oom();
    list->items = items;
    list->cap = cap;
  }
  list->items[list->len].text = text;
  list->items[list->len].len = len;
  list->len++;
}

static int scr_assert_cf_entry_cmp(const void *pa, const void *pb) {
  const ScrCfEntry *a = pa, *b = pb;
  size_t n = a->len < b->len ? a->len : b->len;
  int c = n ? memcmp(a->text, b->text, n) : 0;
  if (c) return c;
  return a->len < b->len ? -1 : (a->len > b->len ? 1 : 0);
}

/* Renders `d` at `indent` (the column its CONTINUATION lines start at);
 * the first line is appended in place. */
static void scr_assert_cf_value(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth);
static void scr_assert_cf_value_body(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth);

/* A property's value in the comparison message. The message inspects with
 * `getters: true`, so an accessor shows what its getter answers, as
 * util.inspect's formatProperty does: `[Getter: 1]` for a primitive or
 * null, `[Getter] { ... }` for an object, `[Getter: <Inspection threw
 * (message)>]` when the getter throws, and `[Setter]` without a getter. */
static void scr_assert_cf_entry(ScrAssertBuf *b, const ScrDyn *owner, ScrDynProp ent, size_t indent,
                                size_t depth) {
  if (!ent.accessor) {
    /* The render runs getters in nested values, and one of them can drop the
     * last reference this entry's value has. Hold the value for the render. */
    ScrDyn *held = scr_dyn_retain((ScrDyn *)ent.value);
    scr_assert_cf_value(b, ent.value, indent, depth);
    scr_dyn_release(held);
    return;
  }
  if (!ent.getter) {
    ab_cstr(b, "[Setter]");
    return;
  }
  const char *label = ent.setter ? "[Getter/Setter" : "[Getter";
  ab_cstr(b, label);
  ScrDyn *value = scr_assert_own_value(owner, ent);
  if (value == NULL || scr_exc_pending()) {
    scr_dyn_release(value);
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = caught ? scr_caught_to_dyn(caught) : NULL;
    if (caught) scr_caught_release(caught);
    ab_cstr(b, ": <Inspection threw (");
    if (error) scr_assert_cf_value(b, error, indent, depth);
    ab_cstr(b, ")>]");
    scr_dyn_release(error);
    return;
  }
  switch (value->kind) {
    case SCR_DYN_OBJ:
    case SCR_DYN_ARR:
    case SCR_DYN_BYTES:
    case SCR_DYN_HANDLE:
    case SCR_DYN_PROMISE:
    case SCR_DYN_TYPED_REF:
    case SCR_DYN_PROXY:
      ab_cstr(b, "] ");
      scr_assert_cf_value(b, value, indent, depth);
      break;
    default:
      ab_cstr(b, ": ");
      scr_assert_cf_value(b, value, indent, depth);
      ab_char(b, ']');
      break;
  }
  scr_dyn_release(value);
}

/* A plain or class-instance object: `Cls {`, the null-prototype prefix,
 * or `{`, then its entries. The renderer holds the object for its whole
 * run: a getter it invokes can drop the last reference the program had, and
 * the loop that follows still reads the object's property table. */
static void scr_assert_cf_object(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth,
                                 const char *cls) {
  ScrDyn *held = scr_dyn_retain((ScrDyn *)d);
  /* The message shows the enumerable own properties, the ones the
   * comparison reads. */
  size_t shown = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) shown += scr_dyn_obj_prop_at(d, i).enumerable;
  if (shown == 0) {
    if (cls) {
      ab_cstr(b, cls);
      ab_cstr(b, " {}");
      scr_dyn_release(held);
      return;
    }
    ab_cstr(b, d->null_proto ? "[Object: null prototype] {}" : "{}");
    scr_dyn_release(held);
    return;
  }
  if (depth == 0) {
    if (cls) {
      ab_cstr(b, "[");
      ab_cstr(b, cls);
      ab_cstr(b, "]");
      scr_dyn_release(held);
      return;
    }
    ab_cstr(b, d->null_proto ? "[Object: null prototype]" : "[Object]");
    scr_dyn_release(held);
    return;
  }
  if (cls) {
    ab_cstr(b, cls);
    ab_cstr(b, " ");
  } else if (d->null_proto) ab_cstr(b, "[Object: null prototype] ");
  /* Render every entry, then sort the RENDERED texts (Node's
   * sorted:true sorts formatted entries, quotes included). */
  ScrCfEntries ents = {0};
  size_t n = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (!ent.enumerable) continue;
    ScrAssertBuf eb = {0};
    scr_assert_cf_key(&eb, ent.key, ent.key_len);
    ab_cstr(&eb, ": ");
    scr_assert_cf_entry(&eb, d, ent, indent + 2, depth - 1);
    scr_assert_cf_entries_push(&ents, eb.data ? eb.data : scr_assert_cf_entry_copy("", 0), eb.len);
    n++;
  }
  qsort(ents.items, n, sizeof *ents.items, scr_assert_cf_entry_cmp);
  ab_char(b, '{');
  for (size_t i = 0; i < n; i++) {
    ab_char(b, '\n');
    scr_assert_cf_pad(b, indent + 2);
    ab_bytes(b, ents.items[i].text, ents.items[i].len);
    if (i + 1 < n) ab_char(b, ',');
    free(ents.items[i].text);
  }
  free(ents.items);
  ab_char(b, '\n');
  scr_assert_cf_pad(b, indent);
  ab_char(b, '}');
  scr_dyn_release(held);
}

static const char *scr_assert_cf_bytes_class(ScrBytesElem elem) {
  switch (elem) {
    case SCR_BYTES_U8: return "Uint8Array";
    case SCR_BYTES_U32: return "Uint32Array";
    case SCR_BYTES_F16: return "Float16Array";
    case SCR_BYTES_F32: return "Float32Array";
    case SCR_BYTES_I32: return "Int32Array";
    case SCR_BYTES_F64: return "Float64Array";
    case SCR_BYTES_I8: return "Int8Array";
    case SCR_BYTES_U16: return "Uint16Array";
    case SCR_BYTES_I16: return "Int16Array";
    case SCR_BYTES_U8C: return "Uint8ClampedArray";
#ifdef SCR_JS_OBJECT_MODEL
    case SCR_BYTES_I64: return "BigInt64Array";
    case SCR_BYTES_U64: return "BigUint64Array";
#endif
  }
  return "Uint8Array";
}


static bool scr_assert_cf_error_extra(ScrDynProp ent) {
  if (!ent.enumerable || (ent.key_len > 0 && ent.key[0] == '%')) return false;
  return !((ent.key_len == 4 && memcmp(ent.key, "name", 4) == 0) ||
           (ent.key_len == 7 && memcmp(ent.key, "message", 7) == 0) ||
           (ent.key_len == 5 && memcmp(ent.key, "stack", 5) == 0));
}

/* The error property Node's formatError prints whatever its enumerability:
 * an own `cause`. A non-enumerable one renders as the bracketed meta key,
 * `[cause]: value` (an assigned enumerable one as an ordinary
 * `cause: value`). An AggregateError's own `errors` is NOT printed: the
 * assert diff inspects with showHidden off, which hides it. */
static bool scr_assert_cf_error_meta(ScrDynProp ent) {
  return ent.key_len == 5 && memcmp(ent.key, "cause", 5) == 0;
}

static bool scr_assert_cf_error_shown(ScrDynProp ent) {
  return scr_assert_cf_error_extra(ent) || scr_assert_cf_error_meta(ent);
}

/* An encoded Error: Node's stackless `[Name: message]` (assertion_error.js
 * drops the stacks when both sides are errors), then any other
 * enumerable own properties in a `{ ... }` block. */
static void scr_assert_cf_error(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth) {
  ScrDyn *held = scr_dyn_retain((ScrDyn *)d);
  const ScrDyn *name = scr_assert_loose_error_prop(d, "name", 4);
  const ScrDyn *message = scr_assert_loose_error_prop(d, "message", 7);
  ab_char(b, '[');
  if (name->kind == SCR_DYN_STR) ab_str(b, name->v.str);
  else ab_cstr(b, "Error");
  if (message->kind == SCR_DYN_STR && message->v.str->len > 0) {
    ab_cstr(b, ": ");
    ab_str(b, message->v.str);
  }
  ab_char(b, ']');
  size_t extra = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (scr_assert_cf_error_shown(ent)) extra++;
  }
  if (extra == 0) {
    scr_dyn_release(held);
    return;
  }
  if (depth == 0) {
    scr_dyn_release(held);
    return;
  }
  ScrCfEntries ents = {0};
  size_t n = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (!scr_assert_cf_error_shown(ent)) continue;
    ScrAssertBuf eb = {0};
    const bool meta = !ent.enumerable && scr_assert_cf_error_meta(ent);
    if (meta) {
      ab_char(&eb, '[');
      ab_bytes(&eb, ent.key, ent.key_len);
      ab_char(&eb, ']');
    } else {
      scr_assert_cf_key(&eb, ent.key, ent.key_len);
    }
    ab_cstr(&eb, ": ");
    if (meta && ent.accessor) {
      /* Node's formatError reads err.cause and inspects the value, so an
       * accessor shows what its getter answers, not a [Getter] marker. */
      ScrDyn *value = scr_assert_error_prop(d, ent.key, ent.key_len);
      if (value != NULL) scr_assert_cf_value(&eb, value, indent + 2, depth - 1);
      scr_dyn_release(value);
    } else {
      scr_assert_cf_entry(&eb, d, ent, indent + 2, depth - 1);
    }
    scr_assert_cf_entries_push(&ents, eb.data ? eb.data : scr_assert_cf_entry_copy("", 0), eb.len);
    n++;
  }
  qsort(ents.items, n, sizeof *ents.items, scr_assert_cf_entry_cmp);
  ab_cstr(b, " {");
  for (size_t i = 0; i < n; i++) {
    ab_char(b, '\n');
    scr_assert_cf_pad(b, indent + 2);
    ab_bytes(b, ents.items[i].text, ents.items[i].len);
    if (i + 1 < n) ab_char(b, ',');
    free(ents.items[i].text);
  }
  free(ents.items);
  ab_char(b, '\n');
  scr_assert_cf_pad(b, indent);
  ab_char(b, '}');
  scr_dyn_release(held);
}

/* A Set or Map handle: `Set(n) {` / `Map(n) {` with one entry per line
 * (`k => v` for Maps), sorted by their rendered text like Node's
 * sorted:true; `[Set]` / `[Map]` past the depth. */
static void scr_assert_cf_collection(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth) {
  bool is_map = d->v.handle.tag == SCR_DYNH_MAP;
  ScrMap *map = d->v.handle.ptr;
  size_t size = scr_assert_loose_size(map);
  char head[48];
  int hn = snprintf(head, sizeof head, "%s(%zu) {", is_map ? "Map" : "Set", size);
  if (size == 0) {
    ab_bytes(b, head, (size_t)hn);
    ab_char(b, '}');
    return;
  }
  if (depth == 0) {
    ab_cstr(b, is_map ? "[Map]" : "[Set]");
    return;
  }
  ScrAssertDynList keys = scr_assert_loose_list(map, false);
  ScrAssertDynList values = is_map ? scr_assert_loose_list(map, true) : (ScrAssertDynList){0};
  ScrCfEntry *ents = malloc(keys.len * sizeof *ents);
  if (!ents) scr_assert_oom();
  for (size_t i = 0; i < keys.len; i++) {
    ScrAssertBuf eb = {0};
    scr_assert_cf_value(&eb, keys.items[i], indent + 2, depth - 1);
    if (is_map) {
      ab_cstr(&eb, " => ");
      scr_assert_cf_value(&eb, values.items[i], indent + 2, depth - 1);
    }
    ents[i].text = eb.data ? eb.data : malloc(1);
    if (!ents[i].text) scr_assert_oom();
    ents[i].len = eb.len;
  }
  qsort(ents, keys.len, sizeof *ents, scr_assert_cf_entry_cmp);
  ab_bytes(b, head, (size_t)hn);
  for (size_t i = 0; i < keys.len; i++) {
    ab_char(b, '\n');
    scr_assert_cf_pad(b, indent + 2);
    ab_bytes(b, ents[i].text, ents[i].len);
    if (i + 1 < keys.len) ab_char(b, ',');
    free(ents[i].text);
  }
  free(ents);
  ab_char(b, '\n');
  scr_assert_cf_pad(b, indent);
  ab_char(b, '}');
  scr_assert_loose_list_free(&keys);
  scr_assert_loose_list_free(&values);
}

/* Rendering a value runs program getters (the message inspects with
 * getters: true), and a getter can truncate the array or delete the property
 * that holds the very value being rendered. The failure frame that started
 * the render owns the two operands (ScrAssertFrame), so a nested assertion
 * cannot free them; this hold covers the values reached THROUGH them, whose
 * owning entry the getter may drop, and containers inside the body re-read
 * their members per step. */
static void scr_assert_cf_value(ScrAssertBuf *b, const ScrDyn *d, size_t indent, size_t depth) {
  if (d == NULL) {
    ab_cstr(b, "undefined");
    return;
  }
  ScrDyn *held = scr_dyn_retain((ScrDyn *)d);
  scr_assert_cf_value_body(b, d, indent, depth);
  scr_dyn_release(held);
}

static void scr_assert_cf_value_body(ScrAssertBuf *b, const ScrDyn *d, size_t indent,
                                     size_t depth) {
  switch (d->kind) {
    case SCR_DYN_UNDEF:
      ab_cstr(b, "undefined");
      return;
    case SCR_DYN_NULL:
      ab_cstr(b, "null");
      return;
    case SCR_DYN_BOOL:
      ab_cstr(b, d->v.b ? "true" : "false");
      return;
    case SCR_DYN_BIGINT: {
      ScrStr *text = scr_bigint_inspect(d->v.bigint);
      ab_str(b, text);
      scr_str_release(text);
      return;
    }
    case SCR_DYN_SYMBOL: {
      ScrStr *text = d->v.symbol.render(d->v.symbol.value);
      ab_str(b, text);
      scr_str_release(text);
      return;
    }
    case SCR_DYN_NUM: {
      char tmp[40];
      size_t n = scr_assert_inspect_f64(d->v.num, tmp);
      ab_bytes(b, tmp, n);
      return;
    }
    case SCR_DYN_STR: {
      ScrStr *q = scr_assert_inspect_str(d->v.str);
      ab_str(b, q);
      scr_str_release(q);
      return;
    }
    case SCR_DYN_FUNC: {
      const char *name = d->v.fn.name;
      if (name && name[0]) {
        ab_cstr(b, "[Function: ");
        ab_cstr(b, name);
        ab_char(b, ']');
      } else {
        ab_cstr(b, "[Function (anonymous)]");
      }
      return;
    }
    case SCR_DYN_HANDLE: {
      /* The depth-elided class form ([ServerResponse]) — the full own-
       * property dump Node renders is internals we do not model; this
       * text only appears inside FAILURE diffs, which already diverge in
       * report format. */
      if (d->v.handle.tag == SCR_DYNH_SET || d->v.handle.tag == SCR_DYNH_MAP) {
        scr_assert_cf_collection(b, d, indent, depth);
        return;
      }
      if (d->v.handle.tag == SCR_DYNH_DATE) {
        double ms = scr_dyn_native_date_value(d);
        if (!(fabs(ms) <= 8640000000000000.0)) {
          ab_cstr(b, "Invalid Date");
          return;
        }
        ScrStr *iso = scr_date_to_iso(ms);
        ab_str(b, iso);
        scr_str_release(iso);
        return;
      }
      if (d->v.handle.tag == SCR_DYNH_REGEXP) {
        ScrDyn *source = scr_assert_loose_regex_prop(d, "source");
        ScrDyn *flags = scr_assert_loose_regex_prop(d, "flags");
        ab_char(b, '/');
        if (source->kind == SCR_DYN_STR) ab_str(b, source->v.str);
        ab_char(b, '/');
        if (flags->kind == SCR_DYN_STR) ab_str(b, flags->v.str);
        scr_dyn_release(source);
        scr_dyn_release(flags);
        return;
      }
      ab_char(b, '[');
      ab_cstr(b, scr_dyn_handle_cls(d));
      ab_char(b, ']');
      return;
    }
    case SCR_DYN_PROMISE: {
      /* The depth-elided form (Node renders Promise { <state> }; failure
       * diffs already diverge in report format — the handle stance). */
      ab_cstr(b, "[Promise]");
      return;
    }
    case SCR_DYN_BYTES: {
      const ScrBytes *bs = d->v.bytes;
      char prefix[64];
      int pn = snprintf(prefix, sizeof prefix, "%s(%zu) %s[",
                        d->buffer ? "Buffer" : scr_assert_cf_bytes_class(bs->elem), bs->len,
                        d->buffer ? "[Uint8Array] " : "");
      ab_bytes(b, prefix, (size_t)pn);
      if (bs->len == 0) {
        ab_char(b, ']');
        return;
      }
      for (size_t i = 0; i < bs->len; i++) {
        ab_char(b, '\n');
        scr_assert_cf_pad(b, indent + 2);
#ifdef SCR_JS_OBJECT_MODEL
        if (scr_bytes_elem_is_bigint(bs->elem)) {
          ScrDyn *element = scr_bytes_get_bigint(bs, (double)i);
          scr_assert_cf_value(b, element, indent + 2, 0);
          scr_dyn_release(element);
          if (i + 1 < bs->len) ab_char(b, ',');
          continue;
        }
#endif
        char tmp[40];
        size_t n = scr_assert_inspect_f64(scr_bytes_get(bs, (double)i), tmp);
        ab_bytes(b, tmp, n);
        if (i + 1 < bs->len) ab_char(b, ',');
      }
      ab_char(b, '\n');
      scr_assert_cf_pad(b, indent);
      ab_char(b, ']');
      return;
    }
    case SCR_DYN_ARR: {
      if (d->v.arr.len == 0) {
        ab_cstr(b, "[]");
        return;
      }
      if (depth == 0) {
        ab_cstr(b, "[Array]");
        return;
      }
      /* A getter in an element can rewrite the array. Node reads the element
       * just before printing it, so an element a getter replaced later in the
       * same render prints its new value; hold the element for its own render
       * only, and re-read the length each turn. */
      ScrDyn *held = scr_dyn_retain((ScrDyn *)d);
      ab_char(b, '[');
      for (size_t i = 0; i < d->v.arr.len; i++) {
        ScrDyn *item = scr_dyn_retain(d->v.arr.items[i]);
        ab_char(b, '\n');
        scr_assert_cf_pad(b, indent + 2);
        scr_assert_cf_value(b, item, indent + 2, depth - 1);
        scr_dyn_release(item);
        if (i + 1 < d->v.arr.len) ab_char(b, ',');
      }
      scr_dyn_release(held);
      ab_char(b, '\n');
      scr_assert_cf_pad(b, indent);
      ab_char(b, ']');
      return;
    }

    case SCR_DYN_TYPED_REF: {
      /* A program class instance renders under its class name. */
      ScrDyn *materialized = scr_dyn_typed_ref_materialize(d);
      const ScrStr *cls = scr_dyn_typed_ref_class_name(d);
      if (cls && materialized->kind == SCR_DYN_OBJ && scr_dyn_obj_get(materialized, "%error", 6) == NULL)
        scr_assert_cf_object(b, materialized, indent, depth, cls->data);
      else
        scr_assert_cf_value(b, materialized, indent, depth);
      scr_dyn_release(materialized);
      return;
    }
    case SCR_DYN_PROXY: {
      ScrDyn *target = scr_dyn_proxy_target(d, NULL);
      if (target == NULL) {
        ab_cstr(b, "<Revoked Proxy>");
        return;
      }
      target = scr_dyn_retain(target);
      scr_assert_cf_value(b, target, indent, depth);
      scr_dyn_release(target);
      return;
    }
    case SCR_DYN_OBJ: {
      if (scr_dyn_obj_get(d, "%error", 6) != NULL) {
        scr_assert_cf_error(b, d, indent, depth);
        return;
      }
      /* The null-proto dictionary renders with Node's prefix in the
       * failure diff too (assertion_error.js inspects both sides). */
      scr_assert_cf_object(b, d, indent, depth, scr_dyn_class_name(d));
      return;
    }
  }
}

static ScrStr *scr_assert_cf_inspect(const ScrDyn *d) {
  ScrAssertBuf b = {0};
  scr_assert_cf_value(&b, d, 0, SCR_ASSERT_CF_DEPTH);
  return ab_take(&b);
}

/* ── the myers line diff (internal/assert/myers_diff.js) ─────────────── */

typedef struct {
  const char *s;
  size_t len;
} ScrLine;

/* Splits rendered text into lines (no trailing-newline convention: the
 * renderer never emits a final \n, matching String.prototype.split). */
static ScrLine *scr_assert_split_lines(const ScrStr *text, size_t *out_n) {
  size_t n = 1;
  for (size_t i = 0; i < text->len; i++) {
    if (text->data[i] == '\n') n++;
  }
  ScrLine *lines = malloc(n * sizeof *lines);
  if (!lines) scr_assert_oom();
  size_t li = 0, start = 0;
  for (size_t i = 0; i <= text->len; i++) {
    if (i == text->len || text->data[i] == '\n') {
      lines[li].s = text->data + start;
      lines[li].len = i - start;
      li++;
      start = i + 1;
    }
  }
  *out_n = n;
  return lines;
}

/* areLinesEqual with the comma-disparity rule: object lines differing
 * only by a trailing comma count as equal. */
static bool scr_assert_lines_eq(ScrLine a, ScrLine b, bool comma) {
  if (a.len == b.len && (a.len == 0 || memcmp(a.s, b.s, a.len) == 0)) return true;
  if (!comma) return false;
  if (a.len + 1 == b.len && b.s[b.len - 1] == ',' &&
      (a.len == 0 || memcmp(a.s, b.s, a.len) == 0))
    return true;
  if (b.len + 1 == a.len && a.s[a.len - 1] == ',' &&
      (b.len == 0 || memcmp(a.s, b.s, b.len) == 0))
    return true;
  return false;
}

typedef struct {
  int8_t op; /* 1 INSERT (actual), -1 DELETE (expected), 0 NOP */
  ScrLine line;
} ScrDiffOp;

/* The greedy O((N+M)·D) forward walk plus backtrack — a straight port of
 * myersDiff/backtrack. The result array is in REVERSE document order
 * (built back-to-front, like Node's), so the printer walks it from the
 * end. Returns NULL when the inputs exceed the line cap (the caller falls
 * back to the whole-value form). */
#define SCR_ASSERT_MYERS_CAP 4096

static ScrDiffOp *scr_assert_myers(ScrLine *a, size_t an, ScrLine *b, size_t bn,
                                   bool comma, size_t *out_n) {
  size_t max = an + bn;
  if (max == 0 || max > SCR_ASSERT_MYERS_CAP) return NULL;
  size_t width = 2 * max + 1;
  int32_t *v = calloc(width, sizeof *v);
  int32_t **trace = malloc((max + 1) * sizeof *trace);
  if (!v || !trace) scr_assert_oom();
  size_t traceN = 0;
  size_t foundLevel = 0;
  bool found = false;
  for (size_t d = 0; d <= max && !found; d++) {
    int32_t *snap = malloc(width * sizeof *snap);
    if (!snap) scr_assert_oom();
    memcpy(snap, v, width * sizeof *snap);
    trace[traceN++] = snap;
    for (long k = -(long)d; k <= (long)d; k += 2) {
      size_t off = (size_t)(k + (long)max);
      long x;
      if (k == -(long)d || (k != (long)d && v[off - 1] < v[off + 1])) {
        x = v[off + 1];
      } else {
        x = v[off - 1] + 1;
      }
      long y = x - k;
      while (x < (long)an && y < (long)bn && scr_assert_lines_eq(a[x], b[y], comma)) {
        x++;
        y++;
      }
      v[off] = (int32_t)x;
      if (x >= (long)an && y >= (long)bn) {
        foundLevel = d;
        found = true;
        break;
      }
    }
  }
  free(v);
  if (!found) { /* unreachable: D <= max always terminates */
    for (size_t i = 0; i < traceN; i++) free(trace[i]);
    free(trace);
    return NULL;
  }
  ScrDiffOp *result = malloc((an + bn + 1) * sizeof *result);
  if (!result) scr_assert_oom();
  size_t rn = 0;
  long x = (long)an, y = (long)bn;
  for (long level = (long)foundLevel; level >= 0; level--) {
    int32_t *vv = trace[level];
    long k = x - y;
    long prevK;
    if (k == -level || (k != level && vv[k + (long)max - 1] < vv[k + (long)max + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    long prevX = vv[prevK + (long)max];
    long prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ScrLine ai = a[x - 1];
      bool aComma = ai.len > 0 && ai.s[ai.len - 1] == ',';
      result[rn].op = 0;
      result[rn].line = (comma && !aComma) ? b[y - 1] : ai;
      rn++;
      x--;
      y--;
    }
    if (level > 0) {
      if (x > prevX) {
        x--;
        result[rn].op = 1;
        result[rn].line = a[x];
      } else {
        y--;
        result[rn].op = -1;
        result[rn].line = b[y];
      }
      rn++;
    }
  }
  for (size_t i = 0; i < traceN; i++) free(trace[i]);
  free(trace);
  *out_n = rn;
  return result;
}

static void scr_assert_line_out(ScrAssertBuf *b, const char *prefix, ScrLine l) {
  ab_cstr(b, prefix);
  ab_bytes(b, l.s, l.len);
  ab_char(b, '\n');
}

/* printMyersDiff: document order (the diff array reversed), 5 context
 * lines per common run, then "..." plus the run's last line and the
 * skipped flag. Trailing common lines past the window are dropped —
 * Node's printer does the same. The message lands WITHOUT its leading
 * newline (the caller places it); trailing whitespace trimmed. */
static bool scr_assert_print_myers(ScrAssertBuf *b, const ScrDiffOp *diff, size_t n) {
  bool skipped = false;
  size_t nopCount = 0;
  size_t startLen = b->len;
  for (size_t i = n; i-- > 0;) {
    int8_t op = diff[i].op;
    bool hasPrev = i + 1 < n;
    if (hasPrev && diff[i + 1].op == 0 && op != 0) {
      if (nopCount == 6) {
        scr_assert_line_out(b, "  ", diff[i + 1].line);
      } else if (nopCount == 7) {
        scr_assert_line_out(b, "  ", diff[i + 2].line);
        scr_assert_line_out(b, "  ", diff[i + 1].line);
      } else if (nopCount >= 8) {
        ab_cstr(b, "...\n");
        scr_assert_line_out(b, "  ", diff[i + 1].line);
        skipped = true;
      }
      nopCount = 0;
    }
    if (op == 1) {
      scr_assert_line_out(b, "+ ", diff[i].line);
    } else if (op == -1) {
      scr_assert_line_out(b, "- ", diff[i].line);
    } else {
      if (nopCount < 5) scr_assert_line_out(b, "  ", diff[i].line);
      nopCount++;
    }
  }
  while (b->len > startLen &&
         (b->data[b->len - 1] == '\n' || b->data[b->len - 1] == ' ')) {
    b->len--; /* trimEnd */
  }
  return skipped;
}

/* ── the dyn entry point ─────────────────────────────────────────────── */

/* Is this dyn kind `typeof == "object" && != null` to assertion_error.js? */
static bool scr_assert_dyn_is_object(const ScrDyn *d) {
  return d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_OBJ || d->kind == SCR_DYN_BYTES ||
         d->kind == SCR_DYN_HANDLE || d->kind == SCR_DYN_PROMISE ||
         d->kind == SCR_DYN_TYPED_REF || d->kind == SCR_DYN_PROXY ||
         scr_dyn_ref_typeof_is(d, "object"); /* engine-held: the engine's typeof */
}

/* Set while a failing expectedException renders its two Comparison
 * placeholders (scr_assert_expects_err_dyn): the diff names their class. */
static SCR_TL bool scr_assert_comparison_labels = false;

/* The failing EQUAL operators over dyn operands — createErrDiff. */
static const char scr_assert_partial_header[] =
    "Expected values to be partially and strictly deep-equal:";

/* createErrDiff over two dyn values. `header_override` replaces the
 * operator's header (partialDeepStrictEqual); NULL keeps it. `full` is
 * Node's `diff: 'full'`, which keeps every line of a >50-line
 * notIdentical rendering. */
static ScrStr *scr_assert_dyn_diff_message(ScrDyn *a, ScrDyn *b, bool deep, const char *header_override,
                                           ScrStr *msg, bool has_msg, bool full) {
  /* checkOperator: strictEqual over two objects (or two functions)
   * reports the reference-equality expectation. */
  bool objOp = !deep && ((scr_assert_dyn_is_object(a) && scr_assert_dyn_is_object(b)) ||
                         (a->kind == SCR_DYN_FUNC && b->kind == SCR_DYN_FUNC));
  const char *header =
      header_override ? header_override
      : deep ? "Expected values to be strictly deep-equal:"
           : (objOp ? "Expected \"actual\" to be reference-equal to \"expected\":"
                    : "Expected values to be strictly equal:");
  ScrStr *ia = scr_assert_cf_inspect(a);
  ScrStr *ib = scr_assert_cf_inspect(b);
  if (scr_assert_comparison_labels) {
    /* expectedException's placeholders are instances of its Comparison class */
    ScrStr *label = scr_str_new("Comparison ", 11);
    ScrStr *la = scr_str_concat(label, ia);
    ScrStr *lb = scr_str_concat(label, ib);
    scr_str_release(label);
    scr_str_release(ia);
    scr_str_release(ib);
    ia = la;
    ib = lb;
  }
  size_t an, en;
  ScrLine *alines = scr_assert_split_lines(ia, &an);
  ScrLine *elines = scr_assert_split_lines(ib, &en);
  ScrAssertBuf out = {0};
  const char *customOrHeader = header; /* resolved after operator morphing */
  bool simple = an == 1 && en == 1 &&
                (!scr_assert_dyn_is_object(a) || !scr_assert_dyn_is_object(b));
  bool inspEq = ia->len == ib->len && memcmp(ia->data, ib->data, ia->len) == 0;

  if (simple) {
    if (has_msg && msg->len > 0) {
      ab_str(&out, msg);
    } else {
      ab_cstr(&out, customOrHeader);
    }
    size_t la = ia->len, lb = ib->len;
    size_t stringsLen = la + lb;
    if (a->kind == SCR_DYN_STR) stringsLen -= 2;
    if (b->kind == SCR_DYN_STR) stringsLen -= 2;
    bool bothZero = a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM &&
                    a->v.num == 0.0 && b->v.num == 0.0;
    if (stringsLen <= 12 && !bothZero) {
      ab_cstr(&out, "\n\n");
      ab_str(&out, ia);
      ab_cstr(&out, " !== ");
      ab_str(&out, ib);
      ab_cstr(&out, "\n");
    } else {
      ab_cstr(&out, "\n+ actual - expected\n\n+ ");
      ab_str(&out, ia);
      ab_cstr(&out, "\n- ");
      ab_str(&out, ib);
      /* getStackedDiff's ^ indicator runs over the INSPECTED text of
       * every simple stacked diff (its typeof-string test sees the
       * rendered strings), all kinds included. */
      if (la + lb <= 80) {
        size_t i = 0;
        while (i < la && i < lb && ia->data[i] == ib->data[i]) i++;
        if (i < la && i >= 3) {
          ab_char(&out, '\n');
          for (size_t k = 0; k < i + 2; k++) ab_char(&out, ' ');
          ab_char(&out, '^');
        }
      }
      ab_cstr(&out, "\n");
    }
  } else if (inspEq) {
    /* Structurally identical renderings that are not the same reference:
     * the notIdentical banner over the single rendering. */
    const char *ident = "Values have same structure but are not reference-equal:";
    if (has_msg && msg->len > 0) {
      ab_str(&out, msg);
    } else {
      ab_cstr(&out, ident);
    }
    ab_cstr(&out, "\n");
    if (an > 50 && !full) {
      ab_cstr(&out, "\n... Skipped lines");
      ab_cstr(&out, "\n");
      for (size_t i = 0; i < 50; i++) {
        ab_bytes(&out, alines[i].s, alines[i].len);
        ab_char(&out, '\n');
      }
      ab_cstr(&out, "...}\n");
    } else {
      ab_cstr(&out, "\n");
      ab_str(&out, ia);
      ab_cstr(&out, "\n");
    }
  } else {
    /* The myers line diff with Node's printer. checkCommaDisparity is
     * Node's `actual != null && typeof actual === 'object'`. */
    bool comma = scr_assert_dyn_is_object(a);
    size_t dn = 0;
    ScrDiffOp *diff = scr_assert_myers(alines, an, elines, en, comma, &dn);
    if (has_msg && msg->len > 0) {
      ab_str(&out, msg);
    } else {
      ab_cstr(&out, customOrHeader);
    }
    ab_cstr(&out, "\n+ actual - expected");
    if (diff) {
      ScrAssertBuf body = {0};
      bool skipped = scr_assert_print_myers(&body, diff, dn);
      if (skipped) ab_cstr(&out, "\n... Skipped lines");
      ab_cstr(&out, "\n\n");
      ab_bytes(&out, body.data ? body.data : "", body.len);
      ab_cstr(&out, "\n");
      free(body.data);
      free(diff);
    } else {
      /* Past the line cap: the whole-value fallback (documented). */
      ab_cstr(&out, "\n\n");
      for (size_t i = 0; i < an; i++) scr_assert_line_out(&out, "+ ", alines[i]);
      for (size_t i = 0; i < en; i++) {
        ab_cstr(&out, "- ");
        ab_bytes(&out, elines[i].s, elines[i].len);
        if (i + 1 < en) ab_char(&out, '\n');
      }
      ab_cstr(&out, "\n");
    }
  }
  free(alines);
  free(elines);
  scr_str_release(ia);
  scr_str_release(ib);
  return ab_take(&out);
}

static void scr_assert_dyn_eq_fail(ScrDyn *a, ScrDyn *b, bool deep,
                                   ScrStr *msg, bool has_msg, ScrAssertFrame *frame) {
  scr_assert_fail_frame(scr_assert_dyn_eq_message(a, b, deep, msg, has_msg, scr_assert_diff_full()),
                        !(has_msg && msg->len > 0), true, frame);
}

static ScrStr *scr_assert_dyn_eq_message(ScrDyn *a, ScrDyn *b, bool deep,
                                         ScrStr *msg, bool has_msg, bool full) {
  return scr_assert_dyn_diff_message(a, b, deep, NULL, msg, has_msg, full);
}

/* ── partial deep equality (Node's isPartialStrictEqual) ────────────────
 * comparisons.js in kPartial mode: the expected value (b) must be
 * contained in the actual one (a). Primitives compare by Object.is, with
 * no prototype check; objects compare the expected side's enumerable own
 * keys; arrays and typed arrays match as ordered subsequences; Sets and
 * Maps as subsets. Like the strict walk, it has no cycle memo. */

static bool scr_assert_partial_eq(const ScrDyn *a, const ScrDyn *b);

/* objEquiv in kPartial mode over the expected side's enumerable own keys,
 * snapshotted before any getter runs. kPartial takes no actual-side key list,
 * so there is no ordered prefix and no count test: every expected key is an
 * unordered match against an own enumerable actual property, with a live
 * expected-side read. A getter that deletes a later expected key therefore
 * cannot end the walk before that key is compared, and the deleted key reads
 * as the expected object answers it now. */
static bool scr_assert_partial_keys(const ScrDyn *a, const ScrDyn *b) {
  ScrAssertKeyList keys_b;
  scr_assert_obj_key_list_snapshot(&keys_b, b, scr_assert_loose_counted);
  bool same = true;
  for (size_t i = 0; same && i < keys_b.len; i++)
    same = scr_assert_unordered_key_pair(a, b, &keys_b.items[i],
                                         scr_assert_loose_counted, scr_assert_partial_eq);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* isError's arm: message, name, cause and errors compare unless the
 * expected side has them as enumerable own keys or leaves them undefined
 * (an empty message counts as left out), and an own cause on the
 * expected side must be own on the actual side. */
static bool scr_assert_partial_error(const ScrDyn *a, const ScrDyn *b) {
  static const char *const props[] = {"message", "name", "cause", "errors"};
  for (size_t i = 0; i < 4; i++) {
    size_t len = strlen(props[i]);
    if (scr_assert_loose_entry(b, props[i], len)) continue;
    const ScrDyn *expected = scr_assert_loose_error_prop(b, props[i], len);
    if (expected->kind == SCR_DYN_UNDEF) continue;
    if (i == 0 && expected->kind == SCR_DYN_STR && expected->v.str->len == 0) continue;
    if (!scr_assert_partial_eq(scr_assert_loose_error_prop(a, props[i], len), expected)) return false;
  }
  if (scr_dyn_obj_get(b, "cause", 5) != NULL && scr_dyn_obj_get(a, "cause", 5) == NULL) return false;
  return true;
}

/* isPartialUint8Array over the views' bytes: b's bytes in order within a's. */
static bool scr_assert_partial_bytes(const ScrBytes *x, const ScrBytes *y) {
  if (x->elem != y->elem || x->is_data_view != y->is_data_view) return false;
  size_t la = x->len * scr_bytes_elem_size(x->elem), lb = y->len * scr_bytes_elem_size(y->elem);
  if (la == lb) return scr_assert_bytes_content_eq(x, y);
  if (la < lb) return false;
  SCR_BYTES_SNAPSHOT(x);
  SCR_BYTES_SNAPSHOT(y);
  const uint8_t *pa = x->data, *pb = y->data;
  size_t offset_a = 0;
  for (size_t offset_b = 0; offset_b < lb; offset_b++) {
    while (pa[offset_a] != pb[offset_b]) {
      offset_a++;
      if (offset_a > la - lb + offset_b) return false;
    }
    offset_a++;
  }
  return true;
}

/* Node's keyCheck/objEquiv unordered pass over an array pair in kPartial
 * mode: the expected side's own enumerable named keys are snapshotted before
 * any getter runs, and each must be an own enumerable property of the actual
 * side whose live-expected value the partial walk accepts. kPartial has no
 * key-count test, so the two sides' named key sets need not match. */
static bool scr_assert_partial_array_named(const ScrDyn *pa, const ScrDyn *pb) {
  ScrAssertKeyList keys_b;
  scr_assert_obj_key_list_snapshot(&keys_b, pb, scr_assert_named_key_counted);
  bool same = true;
  for (size_t i = 0; same && i < keys_b.len; i++)
    same = scr_assert_unordered_key_pair(pa, pb, &keys_b.items[i],
                                         scr_assert_named_key_counted, scr_assert_partial_eq);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* Node's partialSparseArrayEquiv: the ordered-subsequence budget over the two
 * Object.keys lists, from `start_a` in the actual list and `start_b` in the
 * expected one, which a hole ends the dense walk with. Node snapshots both
 * lists before the first comparison, so the k-th remaining expected key is
 * matched against remaining actual keys by VALUE — not by key text — and a
 * getter a comparison runs can change what a key holds but not which keys the
 * walk reads; a key it deleted still reads live as the array answers it now.
 * Both values are held for their comparison. */
static bool scr_assert_partial_sparse_array_equiv(const ScrDyn *a, const ScrDyn *b, size_t start_a,
                                                  size_t start_b) {
  ScrAssertKeyList keys_a, keys_b;
  scr_assert_key_list_snapshot(&keys_a, a);
  scr_assert_key_list_snapshot(&keys_b, b);
  bool same = start_a <= keys_a.len && start_b <= keys_b.len;
  size_t len_b = same ? keys_b.len - start_b : 0;
  if (same && keys_a.len - start_a < len_b) same = false;
  size_t a_pos = start_a;
  for (size_t i = 0; same && i < len_b; i++) {
    for (;;) {
      ScrDyn *x = scr_assert_arr_key_read(a, &keys_a.items[a_pos]);
      if (x == NULL) {
        same = false;
        break;
      }
      ScrDyn *y = scr_assert_arr_key_read(b, &keys_b.items[start_b + i]);
      if (y == NULL) {
        scr_dyn_release(x);
        same = false;
        break;
      }
      bool match = scr_assert_partial_eq(x, y);
      scr_dyn_release(x);
      scr_dyn_release(y);
      /* A read that threw, or a comparison that left its exception pending,
       * ends the walk: the assertion answers with that exception, as Node's
       * propagates it out of the comparison. */
      if (scr_exc_pending()) {
        same = false;
        break;
      }
      if (match) break;
      a_pos++;
      if (a_pos > keys_a.len - len_b + i) {
        same = false;
        break;
      }
    }
    a_pos++;
  }
  scr_assert_key_list_release(&keys_a);
  scr_assert_key_list_release(&keys_b);
  return same;
}

/* partialArrayEquiv over the live arrays: b's elements in order within a's,
 * the expected side's named keys first (keyCheck → objEquiv), and both walks
 * following the lengths as they are at each step — a getter an element
 * comparison runs can empty the expected array during a successful step, and
 * Node's loop then ends with the comparison holding. */
static bool scr_assert_partial_array(const ScrDyn *a, const ScrDyn *b) {
  if (scr_assert_arr_len(a) < scr_assert_arr_len(b)) return false;
  ScrDyn *held_pa = a->v.arr.properties ? scr_dyn_retain(a->v.arr.properties) : NULL;
  ScrDyn *held_pb = b->v.arr.properties ? scr_dyn_retain(b->v.arr.properties) : NULL;
  bool named = scr_assert_partial_array_named(held_pa, held_pb);
  scr_dyn_release(held_pa);
  scr_dyn_release(held_pb);
  if (!named) return false;
  size_t pos = 0;
  for (size_t i = 0; i < scr_assert_arr_len(b); i++) {
    if (!scr_assert_arr_has(b, i)) return scr_assert_partial_sparse_array_equiv(a, b, pos, i);
    for (;;) {
      if (!scr_assert_arr_has(a, pos)) return scr_assert_partial_sparse_array_equiv(a, b, pos, i);
      ScrDyn *x = scr_assert_arr_at(a, pos);
      ScrDyn *y = scr_assert_arr_at(b, i);
      bool same = x != NULL && y != NULL && scr_assert_partial_eq(x, y);
      scr_dyn_release(x);
      scr_dyn_release(y);
      if (same) break;
      pos++;
      ptrdiff_t limit =
          (ptrdiff_t)scr_assert_arr_len(a) - (ptrdiff_t)scr_assert_arr_len(b) + (ptrdiff_t)i;
      if ((ptrdiff_t)pos > limit) return false;
    }
    pos++;
  }
  return true;
}

/* arrayHasEqualElement under the mode's comparator: searches
 * array[start..end) from the end; a match is replaced by array[end]. */
static bool scr_assert_array_has(ScrAssertDynEq eq, ScrDyn **array, const ScrDyn *val1, size_t start,
                                 size_t end) {
  for (size_t i = end; i-- > start;) {
    if (eq(val1, array[i])) {
      ScrDyn *held = array[i];
      array[i] = array[end];
      array[end] = held;
      return true;
    }
  }
  return false;
}

/* partialObjectSetEquiv: the expected side's object members, matched
 * against the actual side's members in Node's search order. */
static bool scr_assert_partial_set_objects(ScrDyn **array, size_t count, ScrAssertDynList *a, ScrMap *b) {
  int direction = 1;
  size_t start = 0, end = count - 1;
  for (size_t k = 0; k < a->len; k++) {
    const ScrDyn *val1 = a->items[k];
    if (!scr_map_dyn_has(b, val1, false)) {
      size_t inner = start;
      if (direction == 1) {
        if (scr_assert_partial_eq(val1, array[start])) {
          if (start == end) return true;
          start++;
          continue;
        }
        if (start == end) continue;
        direction = -1;
        inner++;
      }
      bool matched = true;
      if (!scr_assert_partial_eq(val1, array[end])) {
        direction = 1;
        matched = scr_assert_array_has(scr_assert_partial_eq, array, val1, inner, end);
      }
      if (matched) {
        if (start == end) return true;
        end--;
      }
    }
    if (a->len - (k + 1) <= end - start) return false;
  }
  return false;
}

static bool scr_assert_partial_set(ScrMap *a, ScrMap *b) {
  if (scr_assert_loose_size(a) < scr_assert_loose_size(b)) return false;
  ScrAssertDynList av = scr_assert_loose_list(a, false);
  ScrAssertDynList bv = scr_assert_loose_list(b, false);
  ScrDyn **array = NULL;
  size_t count = 0;
  int result = -1;
  for (size_t i = 0; i < bv.len && result < 0; i++) {
    const ScrDyn *val = bv.items[i];
    if (scr_map_dyn_has(a, val, false)) continue;
    if (!scr_assert_loose_object(val)) {
      result = 0;
      break;
    }
    if (!array) {
      if (av.len < 3) {
        result = scr_assert_small_sets(scr_assert_partial_eq, &av, b, val, &bv, i + 1);
        break;
      }
      array = malloc(bv.len * sizeof *array);
      if (!array) scr_trap("scriptc: out of memory\n");
    }
    array[count++] = (ScrDyn *)val;
  }
  if (result < 0) result = array ? scr_assert_partial_set_objects(array, count, &av, b) : 1;
  free(array);
  scr_assert_loose_list_free(&av);
  scr_assert_loose_list_free(&bv);
  return result == 1;
}

static bool scr_assert_partial_map_entry(ScrMap *b, const ScrDyn *key1, const ScrDyn *item1, const ScrDyn *key2) {
  if (!scr_assert_partial_eq(key1, key2)) return false;
  ScrDyn *item2 = scr_map_dyn_get(b, key2);
  bool same = item2 && scr_assert_partial_eq(item1, item2);
  if (item2) scr_dyn_release(item2);
  return same;
}

/* arrayHasEqualMapElement under the partial comparator. */
static bool scr_assert_partial_map_array_has(ScrDyn **array, const ScrDyn *key1, const ScrDyn *item1,
                                             ScrMap *b, size_t start, size_t end) {
  for (size_t i = end; i-- > start;) {
    if (scr_assert_partial_map_entry(b, key1, item1, array[i])) {
      ScrDyn *held = array[i];
      array[i] = array[end];
      array[end] = held;
      return true;
    }
  }
  return false;
}

/* partialObjectMapEquiv: the expected side's object keys, matched against
 * the actual side's object-keyed entries in Node's search order. */
static bool scr_assert_partial_map_objects(ScrDyn **array, size_t count, ScrAssertDynList *ak,
                                           ScrAssertDynList *avals, ScrMap *b) {
  int direction = 1;
  size_t start = 0, end = count - 1;
  for (size_t k = 0; k < ak->len; k++) {
    const ScrDyn *key1 = ak->items[k], *item1 = avals->items[k];
    if (scr_assert_loose_object(key1)) {
      size_t inner = start;
      if (direction == 1) {
        if (scr_assert_partial_map_entry(b, key1, item1, array[start])) {
          if (start == end) return true;
          start++;
          continue;
        }
        if (start == end) continue;
        direction = -1;
        inner++;
      }
      bool matched = true;
      if (!scr_assert_partial_map_entry(b, key1, item1, array[end])) {
        direction = 1;
        matched = scr_assert_partial_map_array_has(array, key1, item1, b, inner, end);
      }
      if (matched) {
        if (start == end) return true;
        end--;
      }
    }
    if (ak->len - (k + 1) <= end - start) return false;
  }
  return false;
}

static bool scr_assert_partial_map(ScrMap *a, ScrMap *b) {
  if (scr_assert_loose_size(a) < scr_assert_loose_size(b)) return false;
  ScrAssertDynList ak = scr_assert_loose_list(a, false);
  ScrAssertDynList avals = scr_assert_loose_list(a, true);
  ScrAssertDynList bk = scr_assert_loose_list(b, false);
  ScrAssertDynList bvals = scr_assert_loose_list(b, true);
  ScrDyn **array = NULL;
  size_t count = 0;
  int result = -1;
  for (size_t i = 0; i < bk.len && result < 0; i++) {
    const ScrDyn *key2 = bk.items[i], *item2 = bvals.items[i];
    if (scr_assert_loose_object(key2)) {
      if (!array) {
        if (ak.len == 1) {
          result = scr_assert_partial_eq(ak.items[0], key2) && scr_assert_partial_eq(avals.items[0], item2);
          break;
        }
        array = malloc(bk.len * sizeof *array);
        if (!array) scr_trap("scriptc: out of memory\n");
      }
      array[count++] = (ScrDyn *)key2;
      continue;
    }
    if (!scr_map_dyn_has(a, key2, false)) {
      result = 0;
      break;
    }
    ScrDyn *item1 = scr_map_dyn_get(a, key2);
    bool same = item1 && scr_assert_partial_eq(item1, item2);
    if (item1) scr_dyn_release(item1);
    if (!same) result = 0;
  }
  if (result < 0) result = array ? scr_assert_partial_map_objects(array, count, &ak, &avals, b) : 1;
  free(array);
  scr_assert_loose_list_free(&ak);
  scr_assert_loose_list_free(&avals);
  scr_assert_loose_list_free(&bk);
  scr_assert_loose_list_free(&bvals);
  return result == 1;
}

static bool scr_assert_partial_handle(const ScrDyn *a, const ScrDyn *b) {
  if (a->v.handle.tag != b->v.handle.tag) return false;
  switch (a->v.handle.tag) {
    case SCR_DYNH_DATE: {
      double x = scr_dyn_native_date_value(a), y = scr_dyn_native_date_value(b);
      return x == y || (x != x && y != y);
    }
    case SCR_DYNH_REGEXP:
      return scr_assert_loose_regex(a, b);
    case SCR_DYNH_SET:
      return scr_assert_partial_set(a->v.handle.ptr, b->v.handle.ptr);
    case SCR_DYNH_MAP:
      return scr_assert_partial_map(a->v.handle.ptr, b->v.handle.ptr);
    default:
      return a->v.handle.ptr == b->v.handle.ptr;
  }
}

static bool scr_assert_partial_eq_body(const ScrDyn *a, const ScrDyn *b) {
  if (a == b) return true;
  if (a->kind == SCR_DYN_PROXY || b->kind == SCR_DYN_PROXY) {
    scr_dyn_proxy_unsupported("deep equality");
    return false;
  }
  if (a->kind == SCR_DYN_TYPED_REF || b->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *ma = a->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(a) : scr_dyn_retain((ScrDyn *)a);
    ScrDyn *mb = b->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(b) : scr_dyn_retain((ScrDyn *)b);
    bool same = ma && mb && scr_assert_partial_eq(ma, mb);
    if (ma) scr_dyn_release(ma);
    if (mb) scr_dyn_release(mb);
    return same;
  }
  if (!scr_assert_loose_object(a) || !scr_assert_loose_object(b)) return scr_assert_dyn_same_value(a, b);
  if (a->kind != b->kind) return false;
  switch (a->kind) {
    case SCR_DYN_ARR:
      return scr_assert_partial_array(a, b);
    case SCR_DYN_OBJ: {
      bool ea = scr_dyn_obj_get(a, "%error", 6) != NULL, eb = scr_dyn_obj_get(b, "%error", 6) != NULL;
      if (ea != eb) return false;
      if (ea && !scr_assert_partial_error(a, b)) return false;
      return scr_assert_partial_keys(a, b);
    }
    case SCR_DYN_BYTES:
      return scr_assert_partial_bytes(a->v.bytes, b->v.bytes);
    case SCR_DYN_HANDLE:
      return scr_assert_partial_handle(a, b);
    default:
      /* Promises: identity, whichever adapter boxes one (strict_eq). */
      return scr_dyn_strict_eq(a, b);
  }
}

/* A partial comparison runs user getters too (an accessor's read, the error
 * arm's cause read), and one can drop the last reference to either operand
 * while the body still reads it. Retain both for the visit, as the strict
 * and loose walks do. */
static bool scr_assert_partial_eq(const ScrDyn *a, const ScrDyn *b) {
  if (a == NULL || b == NULL) return a == b;
  ScrDyn *held_a = scr_dyn_retain((ScrDyn *)a);
  ScrDyn *held_b = scr_dyn_retain((ScrDyn *)b);
  bool same = scr_assert_partial_eq_body(a, b);
  scr_dyn_release(held_a);
  scr_dyn_release(held_b);
  return same;
}

/* The typed path's fallback for subtrees it does not cover. */
bool scr_assert_partial_eq_dyn(const ScrDyn *a, const ScrDyn *b) {
  return scr_assert_partial_eq(a, b);
}

/* partialDeepStrictEqual over statically typed values: the compiled
 * caller computed the verdict and, on failure, recorded actual and
 * expected. `negated` is always false. */
void scr_assert_partial_deep_result(bool equal, bool negated, ScrStr *msg, bool has_msg) {
  (void)negated;
  if (equal) return;
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  ScrDyn *undef = scr_dyn_undefined();
  scr_assert_fail_frame(scr_assert_dyn_diff_message(frame.actual ? frame.actual : undef,
                                                    frame.expected ? frame.expected : undef, true,
                                                    scr_assert_partial_header, msg, has_msg, false),
                        !(has_msg && msg->len > 0), true, &frame);
}

/* partialDeepStrictEqual where the operands are checked-dynamic values.
 * The message is the strict diff under the partial header. Borrows
 * everything. */
void scr_assert_partial_deep_dyn(ScrDyn *a, ScrDyn *b, ScrStr *msg, bool has_msg) {
  ScrAssertHeldMsg held = scr_assert_message_hold(msg, has_msg);
  bool same = scr_assert_partial_eq(a, b);
  const bool pending = scr_exc_pending();
  scr_assert_message_restore(&held, !pending && !same);
  if (pending || same) return;
  scr_assert_record(scr_dyn_retain(a), scr_dyn_retain(b), "partialDeepStrictEqual");
  /* The frame owns the operands the message renders. */
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  scr_assert_fail_frame(scr_assert_dyn_diff_message(a, b, true, scr_assert_partial_header, msg, has_msg,
                                                    scr_assert_diff_full()),
                        !(has_msg && msg->len > 0), true, &frame);
}

/* The failing NOT-equal operators over dyn operands (values compared
 * same): a custom message stands alone; the generated one renders the
 * actual value under the operator's banner (the object banner for
 * notStrictEqual over objects/functions), inline when a single short
 * line, block form otherwise, >50-line renderings collapsed unless `full`
 * (Node's `diff: 'full'`). */
static ScrStr *scr_assert_dyn_neq_message(ScrDyn *a, bool deep, bool full) {
  const char *base =
      deep ? "Expected \"actual\" not to be strictly deep-equal to:"
           : ((scr_assert_dyn_is_object(a) || a->kind == SCR_DYN_FUNC)
                  ? "Expected \"actual\" not to be reference-equal to \"expected\":"
                  : "Expected \"actual\" to be strictly unequal to:");
  ScrStr *ia = scr_assert_cf_inspect(a);
  size_t an;
  ScrLine *lines = scr_assert_split_lines(ia, &an);
  ScrAssertBuf out = {0};
  ab_cstr(&out, base);
  if (an == 1) {
    ab_cstr(&out, lines[0].len > 5 ? "\n\n" : " ");
    ab_str(&out, ia);
  } else {
    ab_cstr(&out, "\n\n");
    /* res.length > 50: line 47 becomes "..." and the rest drop. */
    bool collapse = an > 50 && !full;
    size_t shown = collapse ? 47 : an;
    for (size_t i = 0; i < shown; i++) {
      if (collapse && i == 46) {
        ab_cstr(&out, "...");
      } else {
        ab_bytes(&out, lines[i].s, lines[i].len);
      }
      ab_char(&out, '\n');
    }
  }
  free(lines);
  scr_str_release(ia);
  return ab_take(&out);
}

static void scr_assert_dyn_neq_fail(ScrDyn *a, bool deep, ScrStr *msg, bool has_msg,
                                    ScrAssertFrame *frame) {
  if (has_msg) {
    scr_assert_fail_frame(scr_str_retain(msg), msg->len == 0, true, frame);
    return;
  }
  scr_assert_fail_frame(scr_assert_dyn_neq_message(a, deep, scr_assert_diff_full()), true, true, frame);
}

/* strictEqual / notStrictEqual / deepStrictEqual / notDeepStrictEqual
 * where either operand is a checked-dynamic value (both arrive as dyn
 * values — the frontend boxes a static side). Borrows everything. */
void scr_assert_eq_dyn(ScrDyn *a, ScrDyn *b, bool negated, bool deep,
                       ScrStr *msg, bool has_msg) {
  ScrAssertHeldMsg held = scr_assert_message_hold(msg, has_msg);
  bool same = deep ? scr_assert_dyn_deep_eq(a, b) : scr_assert_dyn_same_value(a, b);
  const bool pending = scr_exc_pending();
  const bool passing = negated ? !same : same;
  scr_assert_message_restore(&held, !pending && !passing);
  if (pending || passing) return;
  scr_assert_record(scr_dyn_retain(a), scr_dyn_retain(b), scr_assert_eq_operator(negated, deep));
  /* The message renders the recorded operands, and rendering runs getters:
   * the frame owns those references for the whole render. */
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  if (negated) {
    scr_assert_dyn_neq_fail(a, deep, msg, has_msg, &frame);
  } else {
    scr_assert_dyn_eq_fail(a, b, deep, msg, has_msg, &frame);
  }
}

static ScrStr *scr_assert_generic_message(const ScrDyn *actual, const ScrDyn *expected,
                                          const ScrDyn *op, bool full);

/* strictEqual / notStrictEqual whose verdict the nullable union already
 * answered by its tag and payload identity, failing: the operands cross
 * into the checked-dynamic tree here only, to render Node's message.
 * Borrows everything. */
void scr_assert_ref_result(ScrDyn *a, ScrDyn *b, bool negated, ScrStr *msg, bool has_msg) {
  scr_assert_record(scr_dyn_retain(a), scr_dyn_retain(b), scr_assert_eq_operator(negated, false));
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  if (negated) scr_assert_dyn_neq_fail(a, false, msg, has_msg, &frame);
  else scr_assert_dyn_eq_fail(a, b, false, msg, has_msg, &frame);
}

/* deepEqual / notDeepEqual's failure: a custom message stands alone
 * (generatedMessage is !message, so an empty one counts as generated);
 * the generated one is Node's loose banner over the recorded values. */
static void scr_assert_loose_fail(ScrDyn *a, ScrDyn *b, bool negated, ScrStr *msg, bool has_msg,
                                  ScrAssertFrame *frame) {
  if (has_msg) {
    scr_assert_fail_frame(scr_str_retain(msg), msg->len == 0, true, frame);
    return;
  }
  ScrDyn *op = scr_assert_dyn_text(negated ? "notDeepEqual" : "deepEqual");
  ScrStr *message = scr_assert_generic_message(a, b, op, scr_assert_diff_full());
  scr_dyn_release(op);
  scr_assert_fail_frame(message, true, true, frame);
}

/* deepEqual / notDeepEqual where an operand is a checked-dynamic value
 * (both arrive as dyn values). Borrows everything. */
void scr_assert_loose_deep_dyn(ScrDyn *a, ScrDyn *b, bool negated, ScrStr *msg, bool has_msg) {
  ScrAssertHeldMsg held = scr_assert_message_hold(msg, has_msg);
  bool same = scr_assert_loose_eq(a, b);
  const bool pending = scr_exc_pending();
  const bool passing = negated ? !same : same;
  scr_assert_message_restore(&held, !pending && !passing);
  if (pending || passing) return;
  scr_assert_record(scr_dyn_retain(a), scr_dyn_retain(b), negated ? "notDeepEqual" : "deepEqual");
  /* The message renders the recorded operands, and rendering runs getters:
   * the frame owns those references for the whole render. */
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  scr_assert_loose_fail(a, b, negated, msg, has_msg, &frame);
}

/* deepEqual / notDeepEqual over statically typed values: the compiled
 * caller computed the verdict and, on failure, recorded actual and
 * expected. */
void scr_assert_loose_deep_result(bool equal, bool negated, ScrStr *msg, bool has_msg) {
  if (negated ? !equal : equal) return;
  /* The record is often the operands' only owner, so the frame takes it
   * before the message renders them. */
  ScrAssertFrame frame;
  scr_assert_frame_take(&frame);
  if (scr_assert_frame_throw_error_message(&frame, msg, has_msg)) return;
  ScrDyn *undef = scr_dyn_undefined();
  scr_assert_loose_fail(frame.actual ? frame.actual : undef, frame.expected ? frame.expected : undef,
                        negated, msg, has_msg, &frame);
}

/* actual[key], read through the prototype chain (+1), or NULL with an
 * exception pending. */
static ScrDyn *scr_assert_key_read(ScrDyn *object, const ScrStr *key) {
  ScrDyn *key_value = scr_dyn_new_str((ScrStr *)key);
  ScrDyn *value = scr_dyn_reflect_get(object, key_value, object);
  scr_dyn_release(key_value);
  return value;
}

static bool scr_assert_is_regexp(const ScrDyn *value) {
  return value != NULL && value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_REGEXP;
}

/* RegExpPrototypeExec(re, text) !== null, through the handle's own
 * dispatch, so this unit links no regex code. False with an exception
 * pending when exec throws. */
static bool scr_assert_regexp_matches(ScrDyn *re, ScrDyn *text) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(re);
  ScrDyn *match = ops && ops->invoke ? ops->invoke(re->v.handle.ptr, re, "exec", &text, 1, "exec") : NULL;
  bool matched = match != NULL && match->kind != SCR_DYN_NULL;
  scr_dyn_release(match);
  return matched && !scr_exc_pending();
}

/* Node's `typeof actual[key] === 'string' && isRegExp(obj[key]) &&
 * RegExpPrototypeExec(obj[key], actual[key]) !== null`, with its reads in
 * its order. False with an exception pending when a read throws. */
static bool scr_assert_regexp_key_matches(ScrDyn *actual, const ScrStr *key, ScrDyn *obj) {
  ScrDyn *probe = scr_assert_key_read(actual, key);
  if (probe == NULL) return false;
  bool text = probe->kind == SCR_DYN_STR;
  scr_dyn_release(probe);
  if (!text) return false;
  ScrDyn *pattern = scr_assert_key_read(obj, key);
  if (pattern == NULL) return false;
  bool regexp = scr_assert_is_regexp(pattern);
  scr_dyn_release(pattern);
  if (!regexp) return false;
  pattern = scr_assert_key_read(obj, key);
  if (pattern == NULL) return false;
  ScrDyn *value = scr_assert_key_read(actual, key);
  bool matched = value != NULL && scr_assert_is_regexp(pattern) && scr_assert_regexp_matches(pattern, value);
  scr_dyn_release(value);
  scr_dyn_release(pattern);
  return matched;
}

/* Node's Comparison(obj, keys, actual) (+1): for each key in `obj`, the
 * actual value when the key holds a RegExp that matches the actual string
 * (only when `actual` is given), else obj[key]. NULL with an exception
 * pending when a read throws. */
static ScrDyn *scr_assert_comparison(ScrDyn *obj, ScrStr *const *keys, size_t count, ScrDyn *actual) {
  ScrDyn *out = scr_dyn_new_obj();
  for (size_t i = 0; i < count; i++) {
    bool present = scr_dyn_in(obj, keys[i]);
    if (scr_exc_pending()) goto failed;
    if (!present) continue;
    ScrDyn *value = NULL;
    if (actual != NULL) {
      bool matched = scr_assert_regexp_key_matches(actual, keys[i], obj);
      if (scr_exc_pending()) goto failed;
      if (matched) value = scr_assert_key_read(actual, keys[i]);
    }
    if (value == NULL && !scr_exc_pending()) value = scr_assert_key_read(obj, keys[i]);
    if (value == NULL) goto failed;
    scr_dyn_obj_set(out, keys[i]->data, keys[i]->len, value);
  }
  return out;
failed:
  scr_dyn_release(out);
  return NULL;
}

/* Node's expectedException over an object expected (assert.throws/rejects
 * second argument), in Node's order. The keys are a validation object's
 * own enumerable keys, plus name and message when it is an Error instance
 * (the two keys Node adds; an error encoding's other slots stay out, as
 * Node's non-enumerable stack and prototype name/message do), taken once
 * before the comparison. Values are read
 * when Node's expressions read them, each held only while it is used, so
 * a caught object's getter that changes the validation object is seen as
 * Node sees it.
 *   - A string value that the expected RegExp matches passes the key.
 *   - Otherwise the caught value must have the key, own or inherited, and
 *     its value must deep-strict-equal the expected one
 *     (compareExceptionKey). The first key that fails ends the comparison:
 *     with a custom message it is thrown as it is; without one the message
 *     is Node's deep-equal diff of two Comparison objects that read the
 *     keys again.
 * A validation object without keys throws ERR_INVALID_ARG_VALUE, and a
 * primitive caught value fails with the deep-equal message over the two
 * values. The AssertionError's actual and expected are the caught value
 * and the expected object, and its operator names the assert function.
 * The message is acted on only once the matcher fails: Node rethrows an
 * Error message from innerFail, after compareExceptionKey has run. */
static void scr_av_expects_err_fail(ScrDyn *actual, ScrDyn *expected, const ScrAssertMsg *message,
                                   bool rejection) {
  const char *op = rejection ? "rejects" : "throws";
  bool matcher = scr_dyn_is_object(expected);
  if (!matcher) {
    if (message->value != NULL) {
      scr_assert_message_value(message->value, scr_av_message_is_error(message->value));
      ScrStr *sentinel = scr_str_new(SCR_ASSERT_VALUE_MESSAGE, sizeof SCR_ASSERT_VALUE_MESSAGE - 1);
      scr_assert_eq_dyn(actual, expected, false, true, sentinel, true);
      scr_str_release(sentinel);
      return;
    }
    scr_assert_eq_dyn(actual, expected, false, true, message->text, message->has);
    return;
  }
  if (actual->kind == SCR_DYN_NULL || !scr_dyn_is_object(actual)) {
    ScrStr *text = NULL;
    if (message->has) {
      text = scr_assert_msg_string(message);
      if (text == NULL) return;
    }
    scr_assert_record(scr_dyn_retain(actual), scr_dyn_retain(expected), op);
    ScrStr *empty = scr_str_new("", 0);
    ScrStr *diff = scr_assert_dyn_diff_message(actual, expected, true, NULL, empty, false,
                                               scr_assert_diff_full());
    scr_str_release(empty);
    if (text == NULL) {
      scr_assert_fail(diff, true);
      return;
    }
    const char *newline = diff->len > 0 ? memchr(diff->data, '\n', diff->len) : NULL;
    ScrStr *tail = newline != NULL ? scr_str_new(newline, diff->len - (size_t)(newline - diff->data))
                                   : scr_str_new("", 0);
    scr_str_release(diff);
    ScrStr *shown = scr_str_concat(text, tail);
    scr_str_release(tail);
    scr_str_release(text);
    scr_assert_fail(shown, false);
    return;
  }
  bool array_matcher = expected->kind == SCR_DYN_ARR;
  const ScrDyn *error_probe =
      expected->kind == SCR_DYN_PROXY ? scr_dyn_proxy_target(expected, NULL) : expected;
  bool is_error = !array_matcher && error_probe != NULL &&
                  scr_dyn_obj_get(error_probe, "%error", 6) != NULL;
  ScrDyn *key_values = scr_dyn_obj_keys(expected);
  if (key_values == NULL) return;
  size_t total = key_values->v.arr.len;
  size_t cap = total + (is_error ? 2 : 0);
  ScrStr **keys = cap > 0 ? malloc(cap * sizeof *keys) : NULL;
  if (cap > 0 && keys == NULL) {
    scr_dyn_release(key_values);
    scr_trap("scriptc: out of memory\n");
  }
  size_t count = 0;
  for (size_t i = 0; i < total; i++) keys[count++] = scr_str_retain(key_values->v.arr.items[i]->v.str);
  scr_dyn_release(key_values);
  if (is_error) {
    keys[count++] = scr_str_new("name", 4);
    keys[count++] = scr_str_new("message", 7);
  }
  if (count == 0 && !is_error) {
    free(keys);
    ScrAssertBuf b = {0};
    ab_cstr(&b, "The argument 'error' may not be an empty object. Received ");
    ScrStr *shown = scr_assert_cf_inspect(expected);
    ab_str(&b, shown);
    scr_str_release(shown);
    ScrStr *text = ab_take(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, text->data, text->len, "ERR_INVALID_ARG_VALUE");
    scr_str_release(text);
    return;
  }
  bool failed = false;
  for (size_t i = 0; i < count && !failed; i++) {
    bool matched = scr_assert_regexp_key_matches(actual, keys[i], expected);
    if (!matched && !scr_exc_pending()) {
      /* compareExceptionKey */
      bool present = scr_dyn_in(actual, keys[i]);
      if (!scr_exc_pending()) {
        ScrDyn *have = present ? scr_assert_key_read(actual, keys[i]) : NULL;
        if (!present) {
          failed = true;
        } else if (have != NULL) {
          ScrDyn *again = scr_assert_key_read(expected, keys[i]);
          failed = again == NULL || !scr_assert_dyn_deep_eq(have, again);
          scr_dyn_release(again);
        }
        scr_dyn_release(have);
      }
    }
    if (scr_exc_pending()) break;
  }
  if (!failed || scr_exc_pending()) {
    for (size_t i = 0; i < count; i++) scr_str_release(keys[i]);
    free(keys);
    return;
  }
  if (message->has) {
    for (size_t i = 0; i < count; i++) scr_str_release(keys[i]);
    free(keys);
    if (message->value != NULL && scr_av_message_is_error(message->value)) {
      scr_dyn_throw(scr_dyn_retain(message->value));
      return;
    }
    ScrStr *text = scr_assert_msg_string(message);
    if (text == NULL) return;
    scr_assert_record(scr_dyn_retain(actual), scr_dyn_retain(expected), op);
    scr_assert_fail(text, false);
    return;
  }
  ScrDyn *have = scr_assert_comparison(actual, keys, count, NULL);
  ScrDyn *want = have != NULL ? scr_assert_comparison(expected, keys, count, actual) : NULL;
  for (size_t i = 0; i < count; i++) scr_str_release(keys[i]);
  free(keys);
  if (want == NULL) {
    scr_dyn_release(have);
    return;
  }
  scr_assert_record(scr_dyn_retain(actual), scr_dyn_retain(expected), op);
  scr_assert_comparison_labels = true;
  ScrStr *text = scr_assert_dyn_diff_message(have, want, true, NULL, NULL, false,
                                             scr_assert_diff_full());
  scr_assert_comparison_labels = false;
  scr_dyn_release(have);
  scr_dyn_release(want);
  scr_assert_fail(text, true);
}

/* The compiler's object-matcher call: the message it registered arrives as
 * the thread-local value behind the sentinel string. */
void scr_assert_expects_err_dyn(ScrDyn *actual, ScrDyn *expected, ScrStr *msg, bool has_msg,
                                bool rejection) {
  ScrAssertMsg message = scr_assert_message_carry(msg, has_msg);
  scr_av_expects_err_fail(actual, expected, &message, rejection);
  scr_dyn_release(message.value);
}

/* Throws ERR_AMBIGUOUS_ARGUMENT (a TypeError) with `text`; ownership of
 * `text` moves in. */
static void scr_assert_ambiguous_throw(ScrStr *text) {
  static const char code_text[] = "ERR_AMBIGUOUS_ARGUMENT";
  ScrStr *code = scr_str_new(code_text, sizeof code_text - 1);
  scr_throw_node_coded(SCR_ERR_TYPE, code, text);
  scr_str_release(code);
  scr_str_release(text);
}

/* assert.throws/rejects with a STRING in the expectation position: the
 * string is the assertion's message (lib/assert.js expectsError), and Node
 * refuses the call as ambiguous — ERR_AMBIGUOUS_ARGUMENT, a TypeError —
 * when the value the callback threw would support the other reading: an
 * object whose `message` is that string, or the string itself. The message
 * is an ordinary property read, as lib/assert.js's `actual.message` is: an
 * inherited one counts and a getter runs, its exception propagating as
 * Node's does. lib/assert.js reads it twice — in the comparison and again in
 * the diagnostic's quoted text — so a matching getter runs a second time and
 * a stateful one is quoted by its second answer. The check runs only once
 * the callback threw; a callback that returned reaches the missing-exception
 * throw instead. Borrows both. */
void scr_assert_throws_ambiguous(ScrDyn *actual, ScrStr *message) {
  const bool object = actual->kind == SCR_DYN_OBJ || actual->kind == SCR_DYN_ARR ||
                      actual->kind == SCR_DYN_BYTES || actual->kind == SCR_DYN_HANDLE ||
                      actual->kind == SCR_DYN_PROXY;
  if (!object) {
    if (actual->kind != SCR_DYN_STR || !scr_str_eq(actual->v.str, message)) return;
    ScrAssertBuf b = {0};
    ab_cstr(&b, "The \"error/message\" argument is ambiguous. The error \"");
    ab_str(&b, actual->v.str);
    ab_cstr(&b, "\" is identical to the message.");
    scr_assert_ambiguous_throw(ab_take(&b));
    return;
  }
  ScrDyn *member = scr_dyn_obj_read(actual, "message", 7);
  if (member == NULL) return; /* the getter threw: its exception is pending */
  const bool matched = member->kind == SCR_DYN_STR && scr_str_eq(member->v.str, message);
  scr_dyn_release(member);
  if (!matched) return;
  /* The quoted text is a second read, as the diagnostic's interpolation is
   * in lib/assert.js: a getter's exception propagates and a stateful getter
   * answers with its second value. */
  ScrDyn *quoted = scr_dyn_obj_read(actual, "message", 7);
  if (quoted == NULL) return; /* pending */
  ScrStr *text = scr_dyn_string_coerce_js(quoted);
  scr_dyn_release(quoted);
  if (text == NULL) return; /* pending: a Symbol answers no string */
  ScrAssertBuf b = {0};
  ab_cstr(&b, "The \"error/message\" argument is ambiguous. The error message \"");
  ab_str(&b, text);
  ab_cstr(&b, "\" is identical to the message.");
  scr_str_release(text);
  scr_assert_ambiguous_throw(ab_take(&b));
}

/* assert.throws(fn) that did NOT throw / assert.rejects whose promise
 * fulfilled: "Missing expected exception|rejection" with Node's details —
 * ` (${expected.name})` when the expected class or shape carries a name,
 * then `: message` or `.` (expectsError's NO_EXCEPTION_SENTINEL arm). Node
 * reads the name before it coerces the message, so a throwing `toString`
 * loses to a throwing name getter; the record happens once both are read. */
static ScrStr *scr_assert_missing_text(bool rejection, const ScrStr *ename, bool has_ename,
                                       const ScrStr *text, bool shown) {
  ScrAssertBuf b = {0};
  ab_cstr(&b, rejection ? "Missing expected rejection" : "Missing expected exception");
  if (has_ename) {
    ab_cstr(&b, " (");
    ab_str(&b, ename);
    ab_char(&b, ')');
  }
  if (shown) {
    ab_cstr(&b, ": ");
    ab_str(&b, text);
  } else {
    ab_cstr(&b, ".");
  }
  return ab_take(&b);
}

/* The compiler's missing-exception call: its message string, or the value it
 * registered behind the sentinel. */
void scr_assert_throws_none(bool rejection, ScrStr *ename, bool has_ename, ScrDyn *expected,
                            ScrStr *msg, bool has_msg) {
  ScrAssertMsg message = scr_assert_message_carry(msg, has_msg);
  ScrStr *text = message.has ? scr_assert_msg_interpolated(&message) : NULL;
  if (message.has && text == NULL) {
    scr_dyn_release(message.value);
    return;
  }
  ScrStr *built = scr_assert_missing_text(rejection, ename, has_ename, text, message.has);
  if (text != NULL) scr_str_release(text);
  scr_dyn_release(message.value);
  scr_assert_record(NULL, expected ? scr_dyn_retain(expected) : NULL,
                    rejection ? "rejects" : "throws");
  scr_assert_fail(built, false);
}

/* assert.throws(fn, ErrorClass) where the thrown Error is NOT an instance
 * of the expected class: Node's mismatch AssertionError, built from the
 * received error's name and message. (Node prefers constructor.name; this
 * runtime carries the `name` slot — identical for the builtin hierarchy,
 * SEMANTICS.md 105 for subclasses whose constructor name differs.)
 * Borrows both. */
void scr_assert_throws_mismatch(ScrStr *expected_name, ScrError *err,
                                ScrStr *msg, bool has_msg, bool rejection) {
  /* The expected class has no runtime box here; expected stays undefined. */
  scr_assert_record(scr_dyn_from_error(err), NULL, rejection ? "rejects" : "throws");
  if (has_msg && msg->len > 0) {
    /* A custom message stands alone (Node's innerFail with the user's
     * message — the instance-of text is the generated form only). */
    scr_assert_fail(scr_str_retain(msg), false);
    return;
  }
  ScrAssertBuf b = {0};
  ab_cstr(&b, "The error is expected to be an instance of \"");
  ab_str(&b, expected_name);
  ab_cstr(&b, "\". Received \"");
  if (err->name) ab_str(&b, err->name);
  ab_char(&b, '"');
  if (err->message && err->message->len > 0) {
    ab_cstr(&b, "\n\nError message:\n\n");
    ab_str(&b, err->message);
  }
  scr_assert_fail_msg(ab_take(&b));
}

/* ── assert.throws(fn, <object shape>) — expectedException over the
 * static error surface ─────────────────────────────────────────────────
 * Node compares each own key of the expected object against the thrown
 * error: strings by deep-equal (byte equality here), regex values by
 * test against the actual string. The bounded key set (name/message/
 * code — everything the static surface carries) makes Node's generated
 * failure message — a deep-equal diff of two `Comparison` placeholder
 * objects, keys in inspect's SORTED order (code < message < name), a
 * regex-valued key that MATCHED rendering as the actual's own value on
 * both sides — fully enumerable, so the rendering is byte-exact, not
 * header-only. The accumulator is a static: the begin/slot/end calls are
 * straight-line inside one synthesized helper, no suspension between. */

enum { SHAPE_CODE = 0, SHAPE_MESSAGE = 1, SHAPE_NAME = 2 };

typedef struct {
  bool present;
  bool is_re;
  bool re_matched;
  ScrStr *val; /* owned: the string value, or the regex's /source/flags */
} ScrShapeSlot;

static SCR_TL struct {
  ScrError *err; /* borrowed — alive across the straight-line sequence */
  ScrShapeSlot slots[3];
} scr_shape;

static void scr_shape_clear(void) {
  for (int k = 0; k < 3; k++) {
    if (scr_shape.slots[k].val) scr_str_release(scr_shape.slots[k].val);
    scr_shape.slots[k] = (ScrShapeSlot){0};
  }
  scr_shape.err = NULL;
}

void scr_assert_shape_begin(ScrError *err) {
  scr_shape_clear();
  scr_shape.err = err;
}

void scr_assert_shape_str(int key, ScrStr *v) {
  scr_shape.slots[key] = (ScrShapeSlot){
      .present = true, .is_re = false, .re_matched = false, .val = scr_str_retain(v)};
}

/* The regex slot's storage half — scr_regex.c tested the actual value
 * already and rendered the /source/flags form (moves in). */
void scr_assert_shape_slot_re(int key, bool matched, ScrStr *rendered) {
  scr_shape.slots[key] = (ScrShapeSlot){
      .present = true, .is_re = true, .re_matched = matched, .val = rendered};
}

/* The actual error's key value, borrowed; NULL = absent (a NULL code
 * slot — Node's `!(key in actual)`). name/message are always present. */
ScrStr *scr_assert_shape_actual(int key) {
  switch (key) {
    case SHAPE_CODE:
      return scr_shape.err->code;
    case SHAPE_MESSAGE:
      return scr_shape.err->message;
    default:
      return scr_shape.err->name;
  }
}

static bool scr_shape_str_eq(const ScrStr *a, const ScrStr *b) {
  return a->len == b->len && memcmp(a->data, b->data, a->len) == 0;
}

/* Does every expected key match the caught error? (The pass check and
 * doesNotReject's predicate.) */
static bool scr_shape_matches(void) {
  for (int k = 0; k < 3; k++) {
    const ScrShapeSlot *s = &scr_shape.slots[k];
    if (!s->present) continue;
    ScrStr *actual = scr_assert_shape_actual(k);
    if (!actual) return false;
    if (s->is_re ? !s->re_matched : !scr_shape_str_eq(actual, s->val)) return false;
  }
  return true;
}

/* One rendered Comparison line: "  <key>: <value>" (+ "," unless last).
 * The value is util.inspect of a string, or the regex's own rendering. */
static ScrStr *scr_shape_line(int key, ScrStr *value, bool inspect, bool last) {
  static const char *names[3] = {"code", "message", "name"};
  ScrAssertBuf b = {0};
  ab_cstr(&b, "  ");
  ab_cstr(&b, names[key]);
  ab_cstr(&b, ": ");
  if (inspect) {
    ScrStr *q = scr_assert_inspect_str(value);
    ab_str(&b, q);
    scr_str_release(q);
  } else {
    ab_str(&b, value);
  }
  if (!last) ab_char(&b, ',');
  return ab_take(&b);
}

/* The failing shape comparison's generated message: Node's deep-equal
 * diff of the two Comparison renderings. A line diff over two tiny
 * arrays (<= 5 lines): common lines print with a two-space margin; each
 * maximal differing gap prints its actual lines (+) then its expected
 * lines (-) — the myers printer's grouping, verified against v24 across
 * the enumerable case space. */
static void scr_shape_diff_fail(void) {
  ScrStr *alines[5], *elines[5];
  size_t an = 0, en = 0;
  /* Actual Comparison: the expected keys present on the error, sorted
   * render order (code < message < name); zero keys collapse to the
   * one-line "Comparison {}". */
  int akeys[3], ekeys[3];
  int ank = 0, enk = 0;
  for (int k = 0; k < 3; k++) {
    if (!scr_shape.slots[k].present) continue;
    ekeys[enk++] = k;
    if (scr_assert_shape_actual(k)) akeys[ank++] = k;
  }
  if (ank == 0) {
    alines[an++] = scr_str_new("Comparison {}", 13);
  } else {
    alines[an++] = scr_str_new("Comparison {", 12);
    for (int i = 0; i < ank; i++) {
      alines[an++] =
          scr_shape_line(akeys[i], scr_assert_shape_actual(akeys[i]), true, i == ank - 1);
    }
    alines[an++] = scr_str_new("}", 1);
  }
  elines[en++] = scr_str_new("Comparison {", 12);
  for (int i = 0; i < enk; i++) {
    const ScrShapeSlot *s = &scr_shape.slots[ekeys[i]];
    /* A regex value that MATCHED renders as the actual's own value on
     * the expected side too (Node's Comparison constructor), making the
     * two lines identical. */
    ScrStr *v = s->is_re && s->re_matched ? scr_assert_shape_actual(ekeys[i]) : s->val;
    bool inspect = !s->is_re || s->re_matched;
    elines[en++] = scr_shape_line(ekeys[i], v, inspect, i == enk - 1);
  }
  elines[en++] = scr_str_new("}", 1);

  /* LCS table over the two line arrays (byte-equal lines), then the
   * matched pairs — unique here: distinct keys never render equal lines,
   * so ambiguity cannot arise. */
  size_t L[6][6] = {{0}};
  for (size_t i = an; i-- > 0;) {
    for (size_t j = en; j-- > 0;) {
      L[i][j] = scr_shape_str_eq(alines[i], elines[j])
                    ? L[i + 1][j + 1] + 1
                    : (L[i + 1][j] > L[i][j + 1] ? L[i + 1][j] : L[i][j + 1]);
    }
  }
  /* The walk: common lines print with a two-space margin; inside a gap
   * the >= tie-break prefers actual, so each maximal differing run
   * groups its + lines before its - lines — the myers printer's
   * grouping, verified against v24 across the enumerable case space
   * (the first "\n" doubles as the blank line under the banner). */
  ScrAssertBuf b = {0};
  ab_cstr(&b, "Expected values to be strictly deep-equal:\n+ actual - expected\n");
  size_t i = 0, j = 0;
  while (i < an && j < en) {
    if (scr_shape_str_eq(alines[i], elines[j])) {
      ab_cstr(&b, "\n  ");
      ab_str(&b, alines[i]);
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) {
      ab_cstr(&b, "\n+ ");
      ab_str(&b, alines[i]);
      i++;
    } else {
      ab_cstr(&b, "\n- ");
      ab_str(&b, elines[j]);
      j++;
    }
  }
  for (; i < an; i++) {
    ab_cstr(&b, "\n+ ");
    ab_str(&b, alines[i]);
  }
  for (; j < en; j++) {
    ab_cstr(&b, "\n- ");
    ab_str(&b, elines[j]);
  }
  ab_cstr(&b, "\n");
  for (size_t k = 0; k < an; k++) scr_str_release(alines[k]);
  for (size_t k = 0; k < en; k++) scr_str_release(elines[k]);
  scr_assert_fail_msg(ab_take(&b));
}

void scr_assert_shape_end(ScrStr *msg, bool has_msg, bool rejection) {
  if (scr_shape_matches()) {
    scr_shape_clear();
    return;
  }
  /* Node's actual is the thrown error. The expected object has no runtime
   * box here (its regex values exist only as their rendering), so expected
   * stays undefined. */
  scr_assert_record(scr_dyn_from_error(scr_shape.err), NULL, rejection ? "rejects" : "throws");
  if (has_msg && msg->len > 0) {
    scr_shape_clear();
    scr_assert_fail(scr_str_retain(msg), false);
    return;
  }
  scr_shape_diff_fail();
  scr_shape_clear();
}

/* assert.doesNotReject whose rejection matched the expectation (or had
 * none): expectsNoError's generated message. */
void scr_assert_unwanted_rejection(ScrError *err, ScrStr *msg, bool has_msg) {
  ScrAssertBuf b = {0};
  ab_cstr(&b, "Got unwanted rejection");
  if (has_msg && msg->len > 0) {
    ab_cstr(&b, ": ");
    ab_str(&b, msg);
  } else {
    ab_char(&b, '.');
  }
  ab_cstr(&b, "\nActual message: \"");
  if (err->message) ab_str(&b, err->message);
  ab_char(&b, '"');
  scr_assert_record(scr_dyn_from_error(err), NULL, "doesNotReject");
  scr_assert_fail(ab_take(&b), false);
}

void scr_assert_unwanted_error(ScrStr *actual_message, bool rejection, ScrStr *msg, bool has_msg) {
  ScrAssertBuf b = {0};
  ab_cstr(&b, rejection ? "Got unwanted rejection" : "Got unwanted exception");
  if (has_msg && msg->len) {
    ab_cstr(&b, ": ");
    ab_str(&b, msg);
  } else ab_char(&b, '.');
  ab_cstr(&b, "\nActual message: \"");
  ab_str(&b, actual_message);
  ab_char(&b, '"');
  /* The compiled call recorded the caught value as actual. */
  scr_assert_fail(ab_take(&b), false);
}

/* Node calls validation functions with a fresh object receiver and accepts
 * only the boolean true. A callback exception remains the pending exception. */
bool scr_assert_no_error_predicate(ScrDyn *predicate, ScrDyn *actual) {
  ScrDyn *receiver = scr_dyn_new_obj();
  scr_dyn_this_push_dyn(receiver);
  ScrDyn *result = scr_dyn_call(predicate, &actual, 1, "expected");
  scr_dyn_this_pop();
  scr_dyn_release(receiver);
  bool matched = result && result->kind == SCR_DYN_BOOL && result->v.b;
  scr_dyn_release(result);
  return matched;
}

/* A validation function that returned anything but true: the function runs
 * with a fresh object as `this` and the caught value, and Node builds the
 * AssertionError itself, so a message that is an Error is String()'d rather
 * than rethrown. The caught value and the function are the error's actual
 * and expected. Borrows all. */
static void scr_av_validate_fail(ScrDyn *actual, ScrDyn *validate, const ScrStr *op,
                                 const ScrAssertMsg *message) {
  ScrDyn *receiver = scr_dyn_new_obj();
  scr_dyn_this_push_dyn(receiver);
  ScrDyn *result = scr_dyn_call(validate, &actual, 1, "expected");
  scr_dyn_this_pop();
  scr_dyn_release(receiver);
  if (!result) return;
  if (result->kind == SCR_DYN_BOOL && result->v.b) {
    scr_dyn_release(result);
    return;
  }
  ScrStr *text;
  bool generated = !message->has;
  if (!generated) {
    text = scr_assert_msg_string(message);
    if (text == NULL) {
      scr_dyn_release(result);
      return;
    }
  } else {
    ScrAssertBuf b = {0};
    ab_cstr(&b, "The ");
    ScrDyn *name = scr_dyn_fn_get(validate, "name", 4);
    if (name && name->kind == SCR_DYN_STR && name->v.str->len > 0) {
      ab_cstr(&b, "\"");
      ab_bytes(&b, name->v.str->data, name->v.str->len);
      ab_cstr(&b, "\" ");
    }
    if (name) scr_dyn_release(name);
    ab_cstr(&b, "validation function is expected to return \"true\". Received ");
    ScrStr *shown = scr_assert_cf_inspect(result);
    ab_bytes(&b, shown->data, shown->len);
    scr_str_release(shown);
    if (scr_dyn_ref_is_error(actual)) {
      ScrStr *caught = scr_dyn_string_coerce_js(actual);
      if (!caught) {
        scr_dyn_release(result);
        scr_str_release(ab_take(&b));
        return;
      }
      ab_cstr(&b, "\n\nCaught error:\n\n");
      ab_bytes(&b, caught->data, caught->len);
      scr_str_release(caught);
    }
    text = ab_take(&b);
  }
  scr_dyn_release(result);
  scr_assert_record_dyn(actual, validate, (ScrStr *)op);
  scr_assert_fail(text, generated);
}

/* The compiler's validation-function call: the message it registered arrives
 * as the thread-local value behind the sentinel string. */
void scr_assert_throws_validate(ScrDyn *actual, ScrDyn *validate, ScrStr *op, ScrStr *msg,
                                bool has_msg) {
  ScrAssertMsg message = scr_assert_message_carry(msg, has_msg);
  scr_av_validate_fail(actual, validate, op, &message);
  scr_dyn_release(message.value);
}

/* ── assert.ifError ───────────────────────────────────────────────────
 * Node throws for ANY value but null/undefined (falsy included); the
 * frontend routes null/undefined to a no-op and everything else here.
 * The detail is the error's message (its name when the message is
 * empty — Node reads constructor.name, identical for the builtin
 * hierarchy) or the value's inspection. */

/* `actual` moves in. */
static void scr_assert_iferror_fail(const char *detail, size_t len, ScrDyn *actual) {
  ScrAssertBuf b = {0};
  ab_cstr(&b, "ifError got unwanted exception: ");
  ab_bytes(&b, detail, len);
  scr_assert_record(actual, scr_dyn_new_null(), "ifError");
  scr_assert_fail(ab_take(&b), false);
}

void scr_assert_iferror_err(ScrError *err) {
  const ScrStr *d = err->message && err->message->len > 0 ? err->message : err->name;
  scr_assert_iferror_fail(d ? d->data : "", d ? d->len : 0, scr_dyn_from_error(err));
}

void scr_assert_iferror_f64(double x) {
  char buf[40];
  size_t n = scr_assert_inspect_f64(x, buf);
  scr_assert_iferror_fail(buf, n, scr_dyn_new_num(x));
}

void scr_assert_iferror_str(ScrStr *s) {
  ScrStr *q = scr_assert_inspect_str(s);
  scr_assert_iferror_fail(q->data, q->len, scr_dyn_new_str(s));
  scr_str_release(q);
}

void scr_assert_iferror_bool(bool v) {
  scr_assert_iferror_fail(v ? "true" : "false", v ? 4 : 5, scr_dyn_new_bool(v));
}

/* The checked-dynamic argument (test/common's mustSucceed wrapper): the
 * dyn kind dispatches — units pass quietly, %error-marked objects (the
 * caughtToDyn encoding) throw with the error's message (its name when
 * the message is empty, Node's rule), everything else throws with the
 * value's inspection. */
/* Node's `err.constructor.name` for ifError's empty message. A class
 * instance answers its class; a runtime error answers its constructor
 * token's name; the runtime's own Object.prototype is a method table with
 * no data `constructor`, so a plain body whose prototype is not null
 * answers the builtin class Node would (Object, Array). +1, or NULL when
 * there is no name (a null-prototype body, a nameless constructor) or a
 * getter threw. */
static ScrDyn *scr_assert_constructor_name(const ScrDyn *v) {
  if (v->kind == SCR_DYN_TYPED_REF) {
    const ScrStr *cls = scr_dyn_typed_ref_class_name(v);
    if (cls != NULL && cls->len > 0) return scr_dyn_new_str(scr_str_retain((ScrStr *)cls));
  }
  ScrDyn *ctor = scr_dyn_obj_read((ScrDyn *)v, "constructor", 11);
  if (scr_exc_pending()) {
    scr_dyn_release(ctor);
    return NULL;
  }
  if (ctor != NULL && ctor->kind == SCR_DYN_FUNC) {
    ScrDyn *name = scr_dyn_fn_get(ctor, "name", 4);
    scr_dyn_release(ctor);
    if (name != NULL) return name;
  } else {
    if (ctor != NULL && ctor->kind != SCR_DYN_UNDEF && ctor->kind != SCR_DYN_NULL) {
      /* A data constructor that is not a function: Node reads `.name` off
       * it, which is undefined for a plain value. */
      scr_dyn_release(ctor);
      return NULL;
    }
    scr_dyn_release(ctor);
    /* The runtime's own Object.prototype carries no data constructor, so a
     * body whose prototype is not null answers the builtin class Node
     * would (Object, Array). */
    const char *builtin =
        v->kind == SCR_DYN_ARR ? "Array" : v->kind == SCR_DYN_OBJ ? "Object" : NULL;
    if (builtin == NULL) return NULL;
    ScrDyn *proto = scr_dyn_get_prototype((ScrDyn *)v);
    const bool no_proto = proto == NULL || proto->kind == SCR_DYN_NULL;
    scr_dyn_release(proto);
    if (no_proto) return NULL;
    ScrStr *text = scr_str_new(builtin, strlen(builtin));
    ScrDyn *name = scr_dyn_new_str(text);
    scr_str_release(text);
    return name;
  }
  return NULL;
}


/* assert.js's ifError: for an object whose `message` reads as a string the
 * message is that string — the constructor's name when the string is empty
 * — and every other value renders with util.inspect's defaults (compact,
 * depth 2). An error is not special-cased: a plain object with a message
 * answers the same way. The reads are property reads (prototype chain and
 * getters); a getter's throw is the exception the assertion propagates. */
void scr_assert_iferror_dyn(const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) return;
  /* A typed capsule's members answer through the view it shows (the
   * runtime's ordinary read does not walk a capsule's materialized
   * fields). */
  ScrDyn *readable =
      v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize((ScrDyn *)v)
                                   : scr_dyn_retain((ScrDyn *)v);
  if (readable == NULL) return; /* the materialization threw */
  if (scr_assert_dyn_is_object(readable)) {
    ScrDyn *message = scr_dyn_obj_read(readable, "message", 7);
    if (message == NULL || scr_exc_pending()) {
      /* The message getter threw: its exception is the one to propagate. */
      scr_dyn_release(message);
      scr_dyn_release(readable);
      return;
    }
    if (message->kind == SCR_DYN_STR) {
      if (message->v.str->len > 0) {
        scr_assert_iferror_fail(message->v.str->data, message->v.str->len,
                                scr_dyn_retain((ScrDyn *)v));
        scr_dyn_release(message);
        scr_dyn_release(readable);
        return;
      }
      /* `err.message.length === 0 && err.constructor`: its name. */
      ScrDyn *name = scr_assert_constructor_name(readable);
      if (scr_exc_pending()) {
        /* The constructor getter threw: its exception is the one to
         * propagate, not an AssertionError built from the empty message. */
        scr_dyn_release(name);
        scr_dyn_release(message);
        scr_dyn_release(readable);
        return;
      }
      if (name != NULL && name->kind == SCR_DYN_STR) {
        scr_assert_iferror_fail(name->v.str->data, name->v.str->len,
                                scr_dyn_retain((ScrDyn *)v));
        scr_dyn_release(name);
        scr_dyn_release(message);
        scr_dyn_release(readable);
        return;
      }
      scr_dyn_release(name);
      /* No constructor name to add: Node appends the empty message. */
      scr_assert_iferror_fail(message->v.str->data, message->v.str->len,
                              scr_dyn_retain((ScrDyn *)v));
      scr_dyn_release(message);
      scr_dyn_release(readable);
      return;
    }
    scr_dyn_release(message);
  }
  /* Node's ifError renders any other value with util.inspect's defaults
   * (compact, depth 2), so a short object or array stays on one line. The
   * unit is reached through scr_optional.h: a program links it for this
   * call (the assert.ifErrorDyn feature), and the local renderer answers
   * if it is not linked. */
  /* The inspect renderer takes the value itself (a capsule's materialized
   * view loses the class's own custom inspector; the unit materializes what
   * it needs). */
  ScrStr *q = scr_optional_inspect != NULL ? scr_optional_inspect->dyn((ScrDyn *)v, 0, 2)
                                           : scr_assert_cf_inspect((ScrDyn *)v);
  if (q == NULL || scr_exc_pending()) {
    /* A custom inspector (util.inspect.custom) or a getter it reads threw:
     * that exception propagates, as Node's does. */
    scr_str_release(q);
    scr_dyn_release(readable);
    return;
  }
  scr_assert_iferror_fail(q->data, q->len, scr_dyn_retain((ScrDyn *)v));
  scr_str_release(q);
  scr_dyn_release(readable);
}

/* ── new AssertionError(options) ───────────────────────────────────────
 * assertion_error.js's constructor: the message is the options' message
 * (with the diff below it for strictEqual and deepStrictEqual), or the
 * one generated from operator, actual and expected. */

static bool scr_assert_op_is(const ScrDyn *op, const char *name) {
  return op && op->kind == SCR_DYN_STR && op->v.str->len == strlen(name) &&
         memcmp(op->v.str->data, name, op->v.str->len) == 0;
}

/* `text` past `max` UTF-8 bytes keeps its first `keep` and ends in "...",
 * unless `full` (Node's `diff: 'full'`). */
static void scr_assert_ab_clipped(ScrAssertBuf *b, const ScrStr *text, size_t max, size_t keep,
                                  bool full) {
  if (!full && text->len > max) {
    ab_bytes(b, text->data, keep);
    ab_cstr(b, "...");
  } else {
    ab_str(b, text);
  }
}

/* The loose and generic forms: deepEqual's and notDeepEqual's banners,
 * else `<actual> <operator> <expected>`. */
static ScrStr *scr_assert_generic_message(const ScrDyn *actual, const ScrDyn *expected,
                                          const ScrDyn *op, bool full) {
  ScrStr *res = scr_assert_cf_inspect(actual);
  ScrStr *other = scr_assert_cf_inspect(expected);
  ScrAssertBuf b = {0};
  bool same = res->len == other->len && memcmp(res->data, other->data, res->len) == 0;
  if (scr_assert_op_is(op, "notDeepEqual") && same) {
    ScrAssertBuf head = {0};
    ab_cstr(&head, "Expected \"actual\" not to be loosely deep-equal to:\n\n");
    ab_str(&head, res);
    ScrStr *whole = ab_take(&head);
    scr_assert_ab_clipped(&b, whole, 1024, 1021, full);
    scr_str_release(whole);
  } else if (scr_assert_op_is(op, "deepEqual") || scr_assert_op_is(op, "notDeepEqual")) {
    bool deep_equal = scr_assert_op_is(op, "deepEqual");
    ab_cstr(&b, deep_equal ? "Expected values to be loosely deep-equal:\n\n"
                           : "Expected values not to be loosely deep-equal:\n\n");
    scr_assert_ab_clipped(&b, res, 512, 509, full);
    ab_cstr(&b, deep_equal ? "\n\nshould loosely deep-equal\n\n" : "\n\nshould not loosely deep-equal\n\n");
    scr_assert_ab_clipped(&b, other, 512, 509, full);
  } else {
    scr_assert_ab_clipped(&b, res, 512, 509, full);
    ab_char(&b, ' ');
    if (op && op->kind == SCR_DYN_STR) ab_str(&b, op->v.str);
    else ab_cstr(&b, "undefined");
    ab_char(&b, ' ');
    scr_assert_ab_clipped(&b, other, 512, 509, full);
  }
  scr_str_release(res);
  scr_str_release(other);
  return ab_take(&b);
}

ScrError *scr_assert_error_new(ScrDyn *options) {
  if (options->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *value = scr_dyn_typed_ref_materialize(options);
    if (!value) return NULL;
    ScrError *e = scr_assert_error_new(value);
    scr_dyn_release(value);
    return e;
  }
  if (options->kind != SCR_DYN_OBJ) {
    scr_dyn_arg_type_fail("options", "of type object", options);
    return NULL;
  }
  ScrDyn *message = scr_dyn_obj_read(options, "message", 7);
  ScrDyn *op = scr_dyn_obj_read(options, "operator", 8);
  ScrDyn *actual = scr_dyn_obj_read(options, "actual", 6);
  ScrDyn *expected = scr_dyn_obj_read(options, "expected", 8);
  ScrDyn *diff = scr_dyn_obj_read(options, "diff", 4);
  if (!actual) actual = scr_dyn_retain(scr_dyn_undefined());
  if (!expected) expected = scr_dyn_retain(scr_dyn_undefined());
  if (!op) op = scr_dyn_retain(scr_dyn_undefined());
  if (!diff || diff->kind == SCR_DYN_UNDEF) {
    if (diff) scr_dyn_release(diff);
    diff = scr_assert_dyn_text("simple");
  }
  bool custom = message && message->kind != SCR_DYN_UNDEF && message->kind != SCR_DYN_NULL;
  bool generated = !message || !scr_dyn_truthy(message); /* Node: !message */
  bool strict = scr_assert_op_is(op, "strictEqual"), deep = scr_assert_op_is(op, "deepStrictEqual");
  bool partial = scr_assert_op_is(op, "partialDeepStrictEqual");
  const char *header = partial ? scr_assert_partial_header : NULL;
  bool full = scr_assert_op_is(diff, "full"); /* Node collapses unless diff === 'full' */
  ScrStr *text = NULL;
  if (custom) {
    ScrStr *given = message->kind == SCR_DYN_STR ? scr_str_retain(message->v.str)
                                                 : scr_dyn_string_coerce_js(message);
    if (given && (strict || deep || partial)) {
      text = scr_assert_dyn_diff_message(actual, expected, deep || partial, header, given, true, full);
      scr_str_release(given);
    } else {
      text = given;
    }
  } else if (strict || deep || partial) {
    text = scr_assert_dyn_diff_message(actual, expected, deep || partial, header, NULL, false, full);
  } else if (scr_assert_op_is(op, "notStrictEqual") || scr_assert_op_is(op, "notDeepStrictEqual")) {
    text = scr_assert_dyn_neq_message(actual, scr_assert_op_is(op, "notDeepStrictEqual"), full);
  } else {
    text = scr_assert_generic_message(actual, expected, op, full);
  }
  if (message) scr_dyn_release(message);
  if (!text) {
    scr_dyn_release(actual);
    scr_dyn_release(expected);
    scr_dyn_release(op);
    scr_dyn_release(diff);
    return NULL;
  }
  ScrError *e = scr_error_new(SCR_ERR_ASSERTION, text);
  scr_str_release(text);
  e->name_present = true;
  scr_assert_attach_values(e, generated, actual, expected, op, diff);
  /* options.stackStartFn: Node's constructor passes it to
   * Error.captureStackTrace, so the frames above that function — including
   * its own — are left out, and a function that is not on the stack leaves
   * none. The runtime knows the function value by name. */
  ScrDyn *start_fn = scr_dyn_obj_read(options, "stackStartFn", 12);
  if (start_fn) {
    if (start_fn->kind == SCR_DYN_FUNC && start_fn->v.fn.name != NULL &&
        start_fn->v.fn.name[0] != '\0') {
      ScrStr *frames = scr_stack_capture_after_name(start_fn->v.fn.name);
      scr_str_release(e->stack_frames);
      e->stack_frames = frames;
      scr_str_release(e->stack);
      e->stack = NULL;
    }
    scr_dyn_release(start_fn);
  }
  return e;
}

/* ── assert functions as values ──────────────────────────────────────────
 * `assert.fail` stored or passed as a function (`emitter.on("x",
 * assert.fail)`): one function per method, which takes its arguments as
 * untyped values and asserts as the method does. */

/* Node's message argument: absent or null/undefined (a generated message),
 * a string, an Error (thrown when the assertion fails), or another value
 * (String(value)). The value is registered as scr_assert_fail reads it; the
 * caller clears it after the assertion. +1 into *msg. */
static void scr_assert_message_arg(ScrDyn *const *args, size_t argc, size_t i, ScrStr **msg,
                                   bool *has) {
  const ScrDyn *m = i < argc ? args[i] : NULL;
  if (!m || m->kind == SCR_DYN_UNDEF || m->kind == SCR_DYN_NULL) {
    *msg = scr_str_new("", 0);
    *has = false;
    return;
  }
  *has = true;
  if (m->kind == SCR_DYN_STR) {
    *msg = scr_str_retain(m->v.str);
    return;
  }
  scr_assert_message_value((ScrDyn *)m, scr_av_message_is_error(m));
  *msg = scr_str_new(SCR_ASSERT_VALUE_MESSAGE, sizeof SCR_ASSERT_VALUE_MESSAGE - 1);
}


static const ScrDyn *scr_av_arg(ScrDyn *const *args, size_t argc, size_t i) {
  return i < argc ? args[i] : scr_dyn_undefined();
}

static ScrDyn *scr_av_done(ScrStr *msg) {
  scr_str_release(msg);
  scr_assert_message_clear();
  return scr_dyn_retain(scr_dyn_undefined());
}

/* assert(value, message) and assert.ok: Node's generated message quotes
 * the call's source, which a function value has no fixed site for; the
 * message here is AssertionError's own `value == true`. */
static ScrDyn *scr_av_ok(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  (void)c;
  const ScrDyn *value = scr_av_arg(args, argc, 0);
  if (scr_dyn_truthy(value)) return scr_dyn_retain(scr_dyn_undefined());
  scr_assert_record(scr_dyn_retain((ScrDyn *)value), scr_dyn_new_bool(true), "==");
  if (argc == 0) {
    static const char text[] = "No value argument passed to `assert.ok()`";
    scr_assert_fail(scr_str_new(text, sizeof text - 1), true);
    return NULL;
  }
  ScrStr *msg;
  bool has;
  scr_assert_message_arg(args, argc, 1, &msg, &has);
  if (has) {
    scr_assert_fail(scr_str_retain(msg), false);
    return scr_av_done(msg);
  }
  ScrStr *shown = scr_assert_cf_inspect(value);
  ScrAssertBuf b = {0};
  ab_str(&b, shown);
  ab_cstr(&b, " == true");
  scr_str_release(shown);
  scr_assert_fail(ab_take(&b), true);
  return scr_av_done(msg);
}

/* assert.fail(message): "Failed" without a message. */
static ScrDyn *scr_av_fail(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  (void)c;
  if (argc > 1) {
    static const char text[] = "assert.fail with more than one argument through a function value is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "SC2020");
    return NULL;
  }
  ScrStr *msg;
  bool has;
  scr_assert_message_arg(args, argc, 0, &msg, &has);
  scr_assert_record(scr_dyn_retain(scr_dyn_undefined()), scr_dyn_retain(scr_dyn_undefined()), "fail");
  if (has) scr_assert_fail(scr_str_retain(msg), false);
  else scr_assert_fail(scr_str_new("Failed", 6), true);
  return scr_av_done(msg);
}

/* The comparison methods take both operands: Node's ERR_MISSING_ARGS
 * TypeError otherwise. False with it pending. */
static bool scr_av_operands(size_t argc) {
  if (argc >= 2) return true;
  static const char text[] = "The \"actual\" and \"expected\" arguments must be specified";
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_MISSING_ARGS");
  return false;
}

/* equal / notEqual: Node's loose comparison, NaN equal to NaN. */
static ScrDyn *scr_av_loose(ScrDyn *const *args, size_t argc, bool negated) {
  if (!scr_av_operands(argc)) return NULL;
  const ScrDyn *a = scr_av_arg(args, argc, 0), *b = scr_av_arg(args, argc, 1);
  bool nan = a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM && isnan(a->v.num) && isnan(b->v.num);
  bool equal = nan || scr_dyn_abstract_eq(a, b);
  if (scr_exc_pending()) return NULL;
  if (negated ? !equal : equal) return scr_dyn_retain(scr_dyn_undefined());
  ScrStr *msg;
  bool has;
  scr_assert_message_arg(args, argc, 2, &msg, &has);
  scr_assert_record(scr_dyn_retain((ScrDyn *)a), scr_dyn_retain((ScrDyn *)b), negated ? "!=" : "==");
  ScrStr *ia = scr_assert_cf_inspect(a), *ib = scr_assert_cf_inspect(b);
  scr_assert_loose_result(equal, negated, ia, ib, msg, has);
  scr_str_release(ia);
  scr_str_release(ib);
  return scr_av_done(msg);
}

static ScrDyn *scr_av_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_loose(a, n, false);
}
static ScrDyn *scr_av_not_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_loose(a, n, true);
}

/* The strict and deep comparisons, through the untyped assert paths. */
enum { SCR_AV_STRICT, SCR_AV_DEEP_STRICT, SCR_AV_DEEP, SCR_AV_PARTIAL };

static ScrDyn *scr_av_compare(ScrDyn *const *args, size_t argc, int form, bool negated) {
  if (!scr_av_operands(argc)) return NULL;
  ScrDyn *a = (ScrDyn *)scr_av_arg(args, argc, 0), *b = (ScrDyn *)scr_av_arg(args, argc, 1);
  ScrStr *msg;
  bool has;
  scr_assert_message_arg(args, argc, 2, &msg, &has);
  if (form == SCR_AV_DEEP) scr_assert_loose_deep_dyn(a, b, negated, msg, has);
  else if (form == SCR_AV_PARTIAL) scr_assert_partial_deep_dyn(a, b, msg, has);
  else scr_assert_eq_dyn(a, b, negated, form == SCR_AV_DEEP_STRICT, msg, has);
  return scr_av_done(msg);
}

static ScrDyn *scr_av_strict_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_STRICT, false);
}
static ScrDyn *scr_av_not_strict_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_STRICT, true);
}
static ScrDyn *scr_av_deep_strict_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_DEEP_STRICT, false);
}
static ScrDyn *scr_av_not_deep_strict_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_DEEP_STRICT, true);
}
static ScrDyn *scr_av_deep_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_DEEP, false);
}
static ScrDyn *scr_av_not_deep_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_DEEP, true);
}
static ScrDyn *scr_av_partial_deep_strict_equal(ScrClosure *c, ScrDyn *const *a, size_t n) {
  (void)c;
  return scr_av_compare(a, n, SCR_AV_PARTIAL, false);
}

static ScrDyn *scr_av_if_error(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  (void)c;
  scr_assert_iferror_dyn(scr_av_arg(args, argc, 0));
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/** A property read over an object-like checked-dynamic value, the value as
 * receiver; +1, or NULL with a throwing getter's exception pending. A
 * function's own properties are read from its property table. */
ScrDyn *scr_assert_dyn_get(const ScrDyn *value, const char *key) {
  if (value->kind == SCR_DYN_FUNC) return scr_dyn_fn_get(value, key, strlen(key));
  ScrStr *name = scr_str_new(key, strlen(key));
  ScrDyn *key_value = scr_dyn_new_str(name);
  ScrDyn *read = scr_dyn_reflect_get((ScrDyn *)value, key_value, (ScrDyn *)value);
  scr_dyn_release(key_value);
  scr_str_release(name);
  return read;
}

/** Node's `error?.name` detail of the missing-exception message: two reads
 * (its truthiness, then its text, as lib/assert.js reads it), ToString'd.
 * False when the expectation carries no truthy name; +1 into *out. */
static bool scr_av_expected_name(ScrDyn *expected, ScrStr **out) {
  *out = NULL;
  if (!expected || expected->kind == SCR_DYN_NULL || expected->kind == SCR_DYN_UNDEF) return false;
  if (!scr_dyn_is_callable(expected) && !scr_dyn_is_object(expected)) return false;
  ScrDyn *probe = scr_assert_dyn_get(expected, "name");
  if (probe == NULL) return false;
  bool truthy = scr_dyn_truthy(probe);
  scr_dyn_release(probe);
  if (!truthy) return false;
  ScrDyn *again = scr_assert_dyn_get(expected, "name");
  if (again == NULL) return false;
  ScrStr *text = scr_dyn_string_coerce_js(again);
  scr_dyn_release(again);
  if (text == NULL) return false;
  *out = text;
  return true;
}

/** The "Missing expected exception|rejection" throw of a callback that
 * returned, with Node's ` (${expected.name})` detail and its message. */
static void scr_assert_missing_error_dyn(bool rejection, bool has_expected, ScrDyn *expected,
                                         const ScrAssertMsg *message) {
  ScrStr *ename = NULL;
  bool has_ename = has_expected && scr_av_expected_name(expected, &ename);
  if (scr_exc_pending()) {
    if (ename) scr_str_release(ename);
    return;
  }
  ScrStr *text = message->has ? scr_assert_msg_interpolated(message) : NULL;
  if (message->has && text == NULL) {
    if (ename) scr_str_release(ename);
    return;
  }
  ScrStr *built = scr_assert_missing_text(rejection, ename, has_ename, text, message->has);
  if (text != NULL) scr_str_release(text);
  if (ename) scr_str_release(ename);
  scr_assert_record(NULL, has_expected ? scr_dyn_retain(expected) : NULL,
                    rejection ? "rejects" : "throws");
  scr_assert_fail(built, false);
}

/** OrdinaryHasInstance over the checked-dynamic tree: `prototype` is on the
 * value's [[Prototype]] chain. A non-object value is never an instance. */
static bool scr_av_ordinary_instance(const ScrDyn *value, const ScrDyn *prototype) {
  switch (value->kind) {
    case SCR_DYN_OBJ:
    case SCR_DYN_ARR:
    case SCR_DYN_BYTES:
    case SCR_DYN_FUNC:
    case SCR_DYN_HANDLE:
    case SCR_DYN_PROMISE:
    case SCR_DYN_TYPED_REF:
    case SCR_DYN_PROXY:
      break;
    default:
      return false;
  }
  ScrDyn *current = scr_dyn_get_prototype((ScrDyn *)value);
  bool found = false;
  while (current != NULL && current->kind != SCR_DYN_NULL && !scr_exc_pending()) {
    if (current == prototype) {
      found = true;
      break;
    }
    ScrDyn *next = scr_dyn_get_prototype(current);
    scr_dyn_release(current);
    current = next;
  }
  scr_dyn_release(current);
  return found;
}

/** expectedException's function branch: a class whose prototype the caught
 * value is an instance of passes, and anything else is a validation
 * callback Node calls with the caught value, whose result must be true. */
static void scr_av_validate_dyn(ScrDyn *actual, ScrDyn *validate, const ScrStr *op,
                                const ScrAssertMsg *message) {
  ScrDyn *prototype = scr_assert_dyn_get(validate, "prototype");
  if (scr_exc_pending()) {
    if (prototype != NULL) scr_dyn_release(prototype);
    return;
  }
  bool testable = (prototype != NULL && scr_dyn_is_object(prototype)) || scr_dyn_is_callable(validate);
  bool instance = testable && prototype != NULL && scr_av_ordinary_instance(actual, prototype);
  if (prototype != NULL) scr_dyn_release(prototype);
  if (instance || scr_exc_pending()) return;
  scr_av_validate_fail(actual, validate, op, message);
}

/** Node's regex-mismatch text (assertion_error.js's generated form):
 * `The input did not match the regular expression /re/flags. Input:\n\n
 * 'input'\n`. +1. */
static ScrStr *scr_av_regex_message(const ScrDyn *regexp, const ScrStr *input) {
  ScrAssertBuf b = {0};
  ab_cstr(&b, "The input did not match the regular expression ");
  ScrStr *pattern = scr_assert_cf_inspect(regexp);
  ab_str(&b, pattern);
  scr_str_release(pattern);
  ab_cstr(&b, ". Input:\n\n");
  ScrStr *shown = scr_assert_inspect_str(input);
  ab_str(&b, shown);
  scr_str_release(shown);
  ab_char(&b, '\n');
  return ab_take(&b);
}

/** Node's expectsError + expectedException over a checked-dynamic caught
 * value (lib/assert.js): `actual` is what the callback threw, NULL when it
 * returned, and `message_value` the call's third argument. A string
 * expectation IS the message, and a third argument beside it is refused.
 * Nothing is coerced before the verdict, so a passing assertion never runs a
 * message's toString, and a message counts as present from its own
 * truthiness rather than from the text it converts to. Throws on failure,
 * returns on success. */
void scr_assert_expects_error_dyn(ScrDyn *actual, bool has_expected, ScrDyn *expected,
                                  bool message_present, ScrDyn *message_value, bool one_message_arg,
                                  bool rejection) {
  const char *op = rejection ? "rejects" : "throws";
  if (has_expected && expected->kind == SCR_DYN_STR) {
    if (one_message_arg) {
      scr_dyn_arg_type_fail("error", "of type function or an instance of Error, RegExp, or Object",
                            expected);
      return;
    }
    if (actual != NULL) scr_assert_throws_ambiguous(actual, expected->v.str);
    if (scr_exc_pending()) return;
    message_value = expected;
    message_present = true;
    has_expected = false;
  } else if (has_expected && expected->kind != SCR_DYN_UNDEF && expected->kind != SCR_DYN_NULL &&
             !scr_dyn_is_callable(expected) && !scr_dyn_is_object(expected)) {
    scr_dyn_arg_type_fail("error", "of type function or an instance of Error, RegExp, or Object",
                          expected);
    return;
  }
  bool present = message_present && message_value != NULL && scr_dyn_truthy(message_value);
  ScrAssertMsg message = {NULL, present, present ? message_value : NULL};
  bool object_expected = has_expected && expected->kind != SCR_DYN_UNDEF &&
                         expected->kind != SCR_DYN_NULL && !scr_dyn_is_callable(expected) &&
                         !scr_assert_is_regexp(expected);
  if (actual != NULL && has_expected && scr_assert_is_regexp(expected)) {
    ScrStr *input = scr_dyn_string_constructor(actual);
    if (input == NULL) return;
    ScrDyn *boxed = scr_dyn_new_str(input);
    bool matched = scr_assert_regexp_matches(expected, boxed);
    scr_dyn_release(boxed);
    if (matched || scr_exc_pending()) {
      scr_str_release(input);
      return;
    }
    ScrStr *text = present ? scr_dyn_string_constructor(message_value) : NULL;
    if (present && text == NULL) {
      scr_str_release(input);
      return;
    }
    scr_assert_record(scr_dyn_retain(actual), scr_dyn_retain(expected), op);
    if (present) scr_assert_fail(text, false);
    else scr_assert_fail(scr_av_regex_message(expected, input), true);
    scr_str_release(input);
    return;
  }
  if (actual != NULL && object_expected) {
    scr_av_expects_err_fail(actual, expected, &message, rejection);
    return;
  }
  if (actual == NULL) {
    scr_assert_missing_error_dyn(rejection, has_expected, expected, &message);
    return;
  }
  if (has_expected && expected->kind != SCR_DYN_UNDEF && expected->kind != SCR_DYN_NULL) {
    ScrStr *op_text = scr_str_new(op, strlen(op));
    scr_av_validate_dyn(actual, expected, op_text, &message);
    scr_str_release(op_text);
  }
}

/** assert.throws(promiseFn, ...) through a value: getActual then
 * expectsError. A callback that returns throws "Missing expected
 * exception", one that throws is judged against the expectation. */
static ScrDyn *scr_av_throws(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  (void)c;
  const ScrDyn *fn = scr_av_arg(args, argc, 0);
  if (!scr_dyn_is_callable(fn)) {
    scr_dyn_arg_type_fail("fn", "of type function", fn);
    return NULL;
  }
  ScrDyn *actual = NULL;
  ScrDyn *result = scr_dyn_call(fn, NULL, 0, "fn");
  if (result != NULL) {
    scr_dyn_release(result);
  } else {
    ScrCaught *box = scr_exc_take();
    if (box == NULL) return NULL;
    actual = scr_caught_to_dyn(box);
    scr_caught_release(box);
    if (actual == NULL) return NULL;
  }
  scr_assert_expects_error_dyn(actual, argc > 1, (ScrDyn *)scr_av_arg(args, argc, 1), argc > 2,
                               argc > 2 ? (ScrDyn *)args[2] : NULL, argc == 3, false);
  scr_dyn_release(actual);
  return scr_av_done(NULL);
}

/** assert.match(string, regexp[, message]) through a value: Node's
 * internalMatch, over untyped arguments. */
static ScrDyn *scr_av_match(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  (void)c;
  const ScrDyn *string = scr_av_arg(args, argc, 0);
  const ScrDyn *regexp = scr_av_arg(args, argc, 1);
  if (!scr_assert_is_regexp(regexp)) {
    scr_dyn_arg_type_fail("regexp", "an instance of RegExp", regexp);
    return NULL;
  }
  bool is_string = string->kind == SCR_DYN_STR;
  bool matched = false;
  if (is_string) {
    matched = scr_assert_regexp_matches((ScrDyn *)regexp, (ScrDyn *)string);
    if (scr_exc_pending()) return NULL;
  }
  if (matched) return scr_av_done(NULL);
  const ScrDyn *given = argc > 2 ? args[2] : NULL;
  bool present = given != NULL && scr_dyn_truthy(given);
  if (present && scr_av_message_is_error(given)) {
    scr_dyn_throw(scr_dyn_retain((ScrDyn *)given));
    return NULL;
  }
  ScrStr *text = present ? scr_dyn_string_constructor(given) : NULL;
  if (present && text == NULL) return NULL;
  scr_assert_record(scr_dyn_retain((ScrDyn *)string), scr_dyn_retain((ScrDyn *)regexp), "match");
  if (present) {
    scr_assert_fail(text, false);
    return scr_av_done(NULL);
  }
  if (!is_string) {
    ScrAssertBuf b = {0};
    ScrStr *type = scr_dyn_typeof(string);
    ab_cstr(&b, "The \"string\" argument must be of type string. Received type ");
    ab_bytes(&b, type->data, type->len);
    scr_str_release(type);
    ab_cstr(&b, " (");
    ScrStr *shown = scr_assert_cf_inspect(string);
    ab_str(&b, shown);
    scr_str_release(shown);
    ab_char(&b, ')');
    scr_assert_fail(ab_take(&b), true);
    return scr_av_done(NULL);
  }
  scr_assert_fail(scr_av_regex_message(regexp, string->v.str), true);
  return scr_av_done(NULL);
}

static const struct {
  const char *name;
  ScrDynThunk thunk;
  uint32_t arity;
} scr_av_methods[] = {
    {"ok", &scr_av_ok, 0},
    {"fail", &scr_av_fail, 1},
    {"equal", &scr_av_equal, 3},
    {"notEqual", &scr_av_not_equal, 3},
    {"strictEqual", &scr_av_strict_equal, 3},
    {"notStrictEqual", &scr_av_not_strict_equal, 3},
    {"deepEqual", &scr_av_deep_equal, 3},
    {"notDeepEqual", &scr_av_not_deep_equal, 3},
    {"deepStrictEqual", &scr_av_deep_strict_equal, 3},
    {"notDeepStrictEqual", &scr_av_not_deep_strict_equal, 3},
    {"partialDeepStrictEqual", &scr_av_partial_deep_strict_equal, 3},
    {"ifError", &scr_av_if_error, 1},
    {"throws", &scr_av_throws, 1},
    {"match", &scr_av_match, 3},
};
#define SCR_AV_COUNT (sizeof scr_av_methods / sizeof scr_av_methods[0])
static SCR_TL ScrDyn *scr_av_values[SCR_AV_COUNT];
static SCR_TL bool scr_av_registered;

static void scr_av_cleanup(void) {
  for (size_t i = 0; i < SCR_AV_COUNT; i++) {
    scr_dyn_release(scr_av_values[i]);
    scr_av_values[i] = NULL;
  }
  scr_av_registered = false;
}

/* The function value of an assert method by its canonical name (the frontend
 * maps assert/strict's aliases), +1; one value per method, so stored copies
 * compare equal. */
ScrDyn *scr_assert_method_value(ScrStr *name) {
  for (size_t i = 0; i < SCR_AV_COUNT; i++) {
    if (strlen(scr_av_methods[i].name) != name->len ||
        memcmp(scr_av_methods[i].name, name->data, name->len) != 0)
      continue;
    if (!scr_av_values[i]) {
      if (!scr_av_registered) {
        scr_av_registered = true;
        scr_atexit(scr_av_cleanup);
      }
      scr_av_values[i] = scr_dyn_new_func(scr_closure_new(NULL, 0), scr_av_methods[i].thunk,
                                          scr_av_methods[i].arity, "native:assert",
                                          scr_av_methods[i].name);
    }
    return scr_dyn_retain(scr_av_values[i]);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}
