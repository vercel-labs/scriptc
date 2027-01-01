/* The "Received" tail of an argument error and a program's custom inspector:
 *
 * A class or object that answers [util.inspect.custom] redacts what it prints
 * there, and an argument-error message that printed the value's enumerable
 * fields instead would leak exactly what the program hides. The message
 * carries the inspector's own rendering. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_closure.h"
#include "scr_dyn.h"
#include "scr_exception.h"
#include "scr_error.h"
#include "scr_string.h"
#include "scr_symbol.h"

static int failures;

static void check(bool ok, const char *what) {
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

/* A string boxed with no extra reference held (scr_dyn_new_str retains). */
static ScrDyn *str_dyn(const char *data, size_t len) {
  ScrStr *s = scr_str_new(data, len);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* The redacting inspector: it answers one inert word for a bag whose `token`
 * holds the secret the message must not print. */
static ScrDyn *redacted(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return str_dyn("[redacted]", 10);
}

/* The pending error's message text, printed as "what: <message>", and
 * checked for the text the value's rendering must and must not carry. */
static void report_message(const char *what, const char *required, const char *forbidden) {
  ScrExcCell *cell = scr_exc_current_cell();
  ScrError *e = cell->kind == SCR_EXC_OBJ ? (ScrError *)cell->payload : NULL;
  printf("%s: ", what);
  bool ok = e != NULL && e->message != NULL;
  if (!ok) printf("not an Error");
  else fwrite(e->message->data, 1, e->message->len, stdout);
  fputc('\n', stdout);
  if (ok && required != NULL)
    ok = memmem(e->message->data, e->message->len, required, strlen(required)) != NULL;
  if (ok && forbidden != NULL)
    ok = memmem(e->message->data, e->message->len, forbidden, strlen(forbidden)) == NULL;
  check(ok, what);
  if (scr_exc_pending()) scr_exc_clear();
}

/* What the last inspector call saw: the depth it was handed, whether its
 * receiver was the inspected value, and the answers it gives. */
enum { INSPECT_STRING, INSPECT_OBJECT, INSPECT_NESTED, INSPECT_THROW };
static int inspect_mode;
static double seen_depth = -1;
static int seen_count;
static bool receiver_was_value;
static ScrDyn *inspected_value;

static ScrDyn *recording(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  seen_count++;
  if (argc >= 1 && args[0] != NULL && args[0]->kind == SCR_DYN_NUM) seen_depth = args[0]->v.num;
  ScrDyn *receiver = scr_dyn_this_get();
  receiver_was_value = receiver != NULL && receiver == inspected_value;
  if (receiver != NULL) scr_dyn_release(receiver);
  switch (inspect_mode) {
  case INSPECT_OBJECT: {
    /* a sanitized record: the rendering must be this one, not the fields */
    ScrDyn *sanitized = scr_dyn_new_obj();
    scr_dyn_obj_set(sanitized, "safe", 4, str_dyn("yes", 3));
    return sanitized;
  }
  case INSPECT_NESTED: {
    /* Three levels, as deep as util.inspect lays out a default inspection:
     * a rendering that started one level down would print [Object] here. */
    ScrDyn *inner = scr_dyn_new_obj();
    ScrDyn *middle = scr_dyn_new_obj();
    scr_dyn_obj_set(inner, "c", 1, scr_dyn_new_num(1));
    scr_dyn_obj_set(middle, "b", 1, inner);
    ScrDyn *outer = scr_dyn_new_obj();
    /* set_member takes ownership of the value it stores. */
    scr_dyn_obj_set(outer, "a", 1, middle);
    return outer;
  }
  case INSPECT_THROW: {
    ScrStr *message = scr_str_new("inspector exploded", 18);
    scr_throw_error_msg(SCR_ERR_ERROR, message->data, message->len);
    scr_str_release(message);
    return NULL;
  }
  default: return str_dyn("[redacted]", 10);
  }
}

int main(void) {
  /* Symbol.for installs the registered custom-inspect symbol. */
  ScrStr *description = scr_str_new("nodejs.util.inspect.custom", 26);
  ScrSym *symbol = scr_sym_for(description);
  scr_str_release(description);
  scr_sym_release(symbol);
  ScrDyn *key = scr_dyn_inspect_custom_symbol();
  check(key != NULL, "custom symbol installed");

  /* A bag whose inspector redacts the token it holds. */
  ScrDyn *redacting = scr_dyn_new_obj();
  scr_dyn_obj_set(redacting, "token", 5, str_dyn("hunter2", 7));
  ScrClosure *closure = scr_closure_new((void *)redacted, 0);
  ScrDyn *inspector = scr_dyn_new_func(closure, redacted, 0, "", "inspect");
  scr_dyn_symbol_key_set(redacting, key, inspector);
  scr_dyn_release(inspector);
  scr_dyn_arg_value_fail("options", NULL, redacting);
  report_message("redacting inspector", "[redacted]", "hunter2");
  scr_dyn_release(redacting);

  /* The depth the inspector is handed is the depth REMAINING (2 at the root
   * of a default inspection), and its receiver is the value itself. */
  ScrDyn *deep = scr_dyn_new_obj();
  scr_dyn_obj_set(deep, "token", 5, str_dyn("hunter2", 7));
  ScrClosure *recording_closure = scr_closure_new((void *)recording, 0);
  ScrDyn *recorder = scr_dyn_new_func(recording_closure, recording, 0, "", "inspect");
  scr_dyn_symbol_key_set(deep, key, recorder);
  scr_dyn_release(recorder);
  inspect_mode = INSPECT_STRING;
  inspected_value = deep;
  seen_depth = -1;
  seen_count = 0;
  scr_dyn_arg_value_fail("options", NULL, deep);
  check(seen_depth == 2, "inspector receives the remaining depth");
  check(seen_count == 1, "inspector runs once");
  check(receiver_was_value, "inspector receives the value as its receiver");
  report_message("recording inspector", "[redacted]", "hunter2");

  /* A sanitized object instead of a string is rendered, not ignored. */
  inspect_mode = INSPECT_OBJECT;
  scr_dyn_arg_value_fail("options", NULL, deep);
  report_message("object inspector result", "{ safe: 'yes' }", "hunter2");

  /* One level down the depth counts down: the field's inspector is handed 1
   * and its receiver is that field's value. */
  ScrDyn *outer = scr_dyn_new_obj();
  scr_dyn_obj_set(outer, "child", 5, scr_dyn_retain(deep));
  inspect_mode = INSPECT_STRING;
  inspected_value = deep;
  seen_depth = -1;
  seen_count = 0;
  scr_dyn_arg_value_fail("options", NULL, outer);
  check(seen_depth == 1, "nested inspector receives the remaining depth");
  check(receiver_was_value, "nested inspector receives its field as the receiver");
  report_message("nested inspector", "[redacted]", "hunter2");
  scr_dyn_release(outer);

  /* A nested object answer is laid out from the level of the value it
   * replaced, so its fields are not truncated a level early. */
  inspect_mode = INSPECT_NESTED;
  scr_dyn_arg_value_fail("options", NULL, deep);
  report_message("nested object inspector result", "{ a: { b: { c: 1 } } }", "[Object]");

  /* An inspector that throws ends the rendering with its own exception: the
   * argument error that would carry the value's fields is never built. */
  inspect_mode = INSPECT_THROW;
  scr_dyn_arg_value_fail("options", NULL, deep);
  report_message("throwing inspector", "inspector exploded", "hunter2");
  scr_dyn_release(deep);
  inspected_value = NULL;

  /* Without an inspector the fields are the rendering, as before. */
  ScrDyn *plain = scr_dyn_new_obj();
  scr_dyn_obj_set(plain, "token", 5, str_dyn("hunter2", 7));
  scr_dyn_arg_value_fail("options", NULL, plain);
  report_message("no inspector", "hunter2", "[redacted]");
  scr_dyn_release(plain);

  if (failures == 0) printf("argument error inspect checks passed\n");
  return failures == 0 ? 0 : 1;
}
