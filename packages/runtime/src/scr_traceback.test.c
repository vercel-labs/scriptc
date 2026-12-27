/* Captured stack frames (scr_traceback.c): the flat four-string-per-frame
 * array, innermost first, from both structured positions and dev text
 * frames. Prints one line per check; the runner compares the output. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

static void check(const char *what, ScrArr *frames, const char *const *want, size_t count) {
  bool ok = frames != NULL && frames->len == count * 4;
  for (size_t i = 0; ok && i < count * 4; i++) {
    ScrStr *value = (ScrStr *)scr_arr_get_ref(frames, (double)i);
    size_t len = strlen(want[i]);
    ok = value != NULL && value->len == len && memcmp(value->data, want[i], len) == 0;
    if (!ok)
      printf("  field %zu wanted %s, got %.*s\n", i, want[i], value ? (int)value->len : 0,
             value ? value->data : "");
    scr_str_release(value);
  }
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
  scr_arr_release(frames);
}

int main(void) {
  ScrStackFrame inner;
  ScrStackFrame outer;
  scr_stack_enter(&outer, "at main (app.py:30:1)");
  scr_stack_enter(&inner, "at run (app.py:12:5)");
  const char *dev[] = {"run", "app.py", "12", "5", "main", "app.py", "30", "1"};
  check("dev text frames, innermost first", scr_traceback_capture(), dev, 2);
  scr_stack_leave(&inner);
  scr_stack_leave(&outer);

  /* A top-level bare frame names the script, never the function. */
  ScrStackFrame top;
  scr_stack_enter(&top, "at app.py:12:5");
  const char *top_frame[] = {"", "app.py", "12", "5"};
  check("top-level positioned frame", scr_traceback_capture(), top_frame, 1);
  top.text = "plain text";
  const char *plain[] = {"", "plain text", "0", "0"};
  check("top-level unpositioned frame", scr_traceback_capture(), plain, 1);
  scr_stack_leave(&top);

  ScrStackFrame empty_named;
  scr_stack_enter(&empty_named, "at  (app.py:3:4)");
  const char *empty_named_fields[] = {"", "app.py", "3", "4"};
  check("empty-name positioned frame", scr_traceback_capture(), empty_named_fields, 1);
  scr_stack_leave(&empty_named);

  ScrStackFrame structured;
  scr_stack_enter(&structured, "");
  structured.fn = "pkg.helper";
  structured.script = "lib.go";
  structured.line = 7;
  structured.column = 3;
  const char *one[] = {"helper", "lib.go", "7", "3"};
  check("structured fields", scr_traceback_capture(), one, 1);
  scr_stack_leave(&structured);

  /* A release frame names itself instead of holding a line: the fields are
   * its function name and file, with no position (scr_stack_enter_named). */
  ScrStackFrame named;
  scr_stack_enter_named(&named, "run", "app.py");
  const char *named_fields[] = {"run", "app.py", "0", "0"};
  check("named frame", scr_traceback_capture(), named_fields, 1);
  scr_stack_leave(&named);

  /* A release build that records positions stores the running call site in
   * that frame (the backend's position store): the position it recorded is
   * the one the fields report. */
  ScrStackFrame positioned;
  scr_stack_enter_named(&positioned, "run", "app.py");
  positioned.fn = "run";
  positioned.script = "app.py";
  positioned.line = 12;
  positioned.column = 5;
  const char *positioned_fields[] = {"run", "app.py", "12", "5"};
  check("named frame with a recorded position", scr_traceback_capture(), positioned_fields, 1);
  scr_stack_leave(&positioned);

  /* A module's frame records its position the same way, with no name. */
  ScrStackFrame positioned_module;
  scr_stack_enter_named(&positioned_module, NULL, "app.py");
  positioned_module.fn = NULL;
  positioned_module.script = "app.py";
  positioned_module.line = 20;
  positioned_module.column = 1;
  const char *positioned_module_fields[] = {"", "app.py", "20", "1"};
  check("named module frame with a recorded position", scr_traceback_capture(),
        positioned_module_fields, 1);
  scr_stack_leave(&positioned_module);

  /* A module's top-level code has no name, so its line prints the file. */
  ScrStackFrame module_frame;
  scr_stack_enter_named(&module_frame, NULL, "app.py");
  const char *module_fields[] = {"", "app.py", "0", "0"};
  check("named frame without a name", scr_traceback_capture(), module_fields, 1);
  scr_stack_leave(&module_frame);

  ScrStackFrame empty_frame;
  scr_stack_enter(&empty_frame, "");
  const char *bare[] = {"", "", "0", "0"};
  check("a frame without a position", scr_traceback_capture(), bare, 1);
  scr_stack_leave(&empty_frame);

  /* An empty or NULL function name is a valid frame: capture must answer
   * zero-length fields, never derive a length from a missing name. */
  ScrStackFrame anonymous;
  scr_stack_enter(&anonymous, "");
  anonymous.fn = NULL;
  anonymous.script = "anon.go";
  anonymous.line = 2;
  anonymous.column = 1;
  const char *null_name[] = {"", "anon.go", "2", "1"};
  check("anonymous frame", scr_traceback_capture(), null_name, 1);
  anonymous.fn = "";
  const char *empty_name[] = {"", "anon.go", "2", "1"};
  check("empty-name frame", scr_traceback_capture(), empty_name, 1);
  scr_stack_leave(&anonymous);

  check("no frames", scr_traceback_capture(), NULL, 0);

  printf(failures == 0 ? "traceback checks passed\n" : "traceback checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
