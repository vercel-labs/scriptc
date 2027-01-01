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

  /* Without an inspector the fields are the rendering, as before. */
  ScrDyn *plain = scr_dyn_new_obj();
  scr_dyn_obj_set(plain, "token", 5, str_dyn("hunter2", 7));
  scr_dyn_arg_value_fail("options", NULL, plain);
  report_message("no inspector", "hunter2", "[redacted]");
  scr_dyn_release(plain);

  if (failures == 0) printf("argument error inspect checks passed\n");
  return failures == 0 ? 0 : 1;
}
