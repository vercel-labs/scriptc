#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

/* Error.prepareStackTrace is program state. A program's own formatter is a
 * function this build cannot run, so every point that would format a stack
 * refuses by name there: an Error's `stack`, the `stack` Error.captureStackTrace
 * installs on another object, and console.trace. This checks that the refusal
 * reaches each of them, that it does not cache a stack, and that a stack
 * formatted after the program restores the default is Node's format. */

/* The refusal's leading words; the code below is what every site shares. */
static const char REFUSAL_PREFIX[] = "Error.prepareStackTrace as a formatter";

/* The formatter a program would install. Recording a call keeps a test honest:
 * this build must refuse before it would run it. */
static unsigned formatter_calls;
static ScrDyn *formatter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  formatter_calls++;
  return scr_dyn_retain(scr_dyn_undefined());
}

static void install_formatter(void) {
  ScrDyn *value = scr_dyn_new_func(scr_closure_new(NULL, 0), formatter, 0, "", "prepareStackTrace");
  scr_error_prepare_stack_trace_set(value); /* takes its own reference */
  scr_dyn_release(value);
  assert(scr_error_prepare_stack_trace_custom());
}

static void restore_default(void) {
  scr_error_prepare_stack_trace_set(NULL); /* undefined: Node's own formatter */
  assert(!scr_error_prepare_stack_trace_custom());
}

/* Consume the pending exception, which must be the named refusal. */
static void expect_refusal(void) {
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  assert(caught != NULL && caught->kind == SCR_EXC_OBJ);
  ScrError *error = caught->payload;
  assert(error->code != NULL && error->code->len == 6 && memcmp(error->code->data, "SC2020", 6) == 0);
  assert(error->message != NULL && error->message->len >= sizeof REFUSAL_PREFIX - 1 &&
         memcmp(error->message->data, REFUSAL_PREFIX, sizeof REFUSAL_PREFIX - 1) == 0);
  scr_caught_release(caught);
  assert(!scr_exc_pending());
}

static ScrDyn *object_with(const char *name, const char *message) {
  ScrDyn *object = scr_dyn_new_obj();
  if (name != NULL) {
    ScrStr *text = scr_str_new(name, strlen(name));
    scr_dyn_obj_set(object, "name", 4, scr_dyn_new_str(text));
    scr_str_release(text);
  }
  if (message != NULL) {
    ScrStr *text = scr_str_new(message, strlen(message));
    scr_dyn_obj_set(object, "message", 7, scr_dyn_new_str(text));
    scr_str_release(text);
  }
  return object;
}

/* The captured `stack` as text; NULL when the read threw. */
static ScrStr *read_stack(ScrDyn *target) {
  ScrDyn *value = scr_dyn_obj_read(target, "stack", 5);
  assert(value == NULL || value->kind == SCR_DYN_STR);
  ScrStr *text = value != NULL ? scr_str_retain(value->v.str) : NULL;
  scr_dyn_release(value);
  return text;
}

static void expect_stack(ScrDyn *target, const char *expected) {
  ScrStr *text = read_stack(target);
  assert(text != NULL && !scr_exc_pending());
  assert(text->len == strlen(expected) && memcmp(text->data, expected, text->len) == 0);
  scr_str_release(text);
}

static void default_heading_matches_node(void) {
  ScrDyn *both = object_with("Report", "boom");
  scr_error_capture_stack_trace(both, NULL, false);
  assert(!scr_exc_pending());
  expect_stack(both, "Report: boom");
  scr_dyn_release(both);

  ScrDyn *plain = scr_dyn_new_obj();
  scr_error_capture_stack_trace(plain, NULL, false);
  expect_stack(plain, "Error");
  scr_dyn_release(plain);

  ScrDyn *named = object_with("Only", NULL);
  scr_error_capture_stack_trace(named, NULL, false);
  expect_stack(named, "Only");
  scr_dyn_release(named);

  ScrDyn *message = object_with(NULL, "text");
  scr_error_capture_stack_trace(message, NULL, false);
  expect_stack(message, "Error: text");
  scr_dyn_release(message);

  ScrDyn *empty_name = object_with("", "m");
  scr_error_capture_stack_trace(empty_name, NULL, false);
  expect_stack(empty_name, "m");
  scr_dyn_release(empty_name);
}

/* A formatter installed when the captured stack is first read refuses the
 * format, exactly as an Error's own `stack` does, and the frames the capture
 * kept are still there for a read after the program restores the default. */
static void captured_stack_refuses_a_formatter(void) {
  ScrDyn *target = object_with("Report", "boom");
  scr_error_capture_stack_trace(target, NULL, false);
  assert(!scr_exc_pending());

  install_formatter();
  assert(read_stack(target) == NULL);
  expect_refusal();
  assert(formatter_calls == 0);

  restore_default();
  expect_stack(target, "Report: boom");
  assert(formatter_calls == 0);
  scr_dyn_release(target);
}

/* An error's own stack takes the same path. */
static void error_stack_refuses_a_formatter(void) {
  ScrStr *message = scr_str_new("boom", 4);
  ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  scr_error_capture_stack_trace((ScrDyn *)error, NULL, false);

  install_formatter();
  ScrStr *stack = scr_error_stack(error);
  assert(stack == NULL);
  expect_refusal();

  restore_default();
  stack = scr_error_stack(error);
  assert(stack != NULL);
  assert(stack->len == strlen("Error: boom") && memcmp(stack->data, "Error: boom", stack->len) == 0);
  scr_str_release(stack);
  scr_error_release(error);
}

/* A stack that already holds a value is answered without formatting: the
 * formatter is neither run nor refused. */
static void formatted_stack_ignores_a_later_formatter(void) {
  ScrDyn *target = object_with("Cached", "c");
  scr_error_capture_stack_trace(target, NULL, false);
  ScrStr *first = read_stack(target);
  assert(first != NULL);

  install_formatter();
  ScrStr *second = read_stack(target);
  assert(second != NULL);
  assert(first->len == second->len && memcmp(first->data, second->data, first->len) == 0);
  assert(!scr_exc_pending());
  assert(formatter_calls == 0);

  restore_default();
  scr_str_release(second);
  scr_str_release(first);
  scr_dyn_release(target);
}

/* Assignment stores a value on the captured stack's accessor, which stays in
 * place as it does in Node: no formatter runs, and the stored value is not
 * refused. */
static void assigned_stack_ignores_a_formatter(void) {
  ScrDyn *target = object_with("Assigned", "a");
  scr_error_capture_stack_trace(target, NULL, false);
  install_formatter();

  ScrDyn *setter = scr_dyn_obj_accessor_fn(target, "stack", 5, true);
  assert(setter->kind == SCR_DYN_FUNC);
  ScrStr *assigned = scr_str_new("assigned-stack", 14);
  ScrDyn *argument = scr_dyn_new_str(assigned);
  scr_str_release(assigned);
  scr_dyn_this_push_dyn(target);
  ScrDyn *result = scr_dyn_call(setter, &argument, 1, "stack");
  scr_dyn_this_pop();
  assert(result != NULL && !scr_exc_pending());
  scr_dyn_release(result);
  scr_dyn_release(argument);
  scr_dyn_release(setter);

  expect_stack(target, "assigned-stack");
  assert(formatter_calls == 0);
  restore_default();
  scr_dyn_release(target);
}

/* console.trace prints an object whose stack value Node's formatter produces,
 * so a formatter refuses the trace instead of printing frames it never saw. */
static void console_trace_refuses_a_formatter(void) {
  install_formatter();
  scr_console_trace(0, NULL);
  expect_refusal();
  assert(formatter_calls == 0);
  restore_default();
}

/* A frame that names itself instead of holding a line formats as the line it
 * stands for, and a frame without a name prints the bare file
 * (scr_stack_enter_named). */
static void named_frames_format_like_their_line(void) {
  ScrStackFrame module;
  ScrStackFrame named;
  scr_stack_enter_named(&module, NULL, "app.py");
  scr_stack_enter_named(&named, "run", "app.py");
  ScrStr *stack = scr_stack_capture();
  const char *expected = "\n    at run (app.py)\n    at app.py";
  assert(stack != NULL);
  assert(stack->len == strlen(expected) && memcmp(stack->data, expected, stack->len) == 0);
  scr_str_release(stack);
  scr_stack_leave(&named);
  scr_stack_leave(&module);
}

/* A release build that records call-site positions enters each frame by its
 * name and file, then stores the running call site's position over them
 * (scr_stack_enter_named, then the backend's position store), so a frame
 * keeps line and column while its text stays NULL: the formatter prints the
 * positioned line, and a module's frame prints the bare position. */
static void positioned_named_frames_keep_their_position(void) {
  ScrStackFrame module;
  ScrStackFrame named;
  scr_stack_enter_named(&module, NULL, "app.py");
  scr_stack_enter_named(&named, "run", "app.py");
  named.fn = "run";
  named.script = "app.py";
  named.line = 12;
  named.column = 5;
  module.fn = NULL;
  module.script = "app.py";
  module.line = 20;
  module.column = 1;
  ScrStr *stack = scr_stack_capture();
  const char *expected = "\n    at run (app.py:12:5)\n    at app.py:20:1";
  assert(stack != NULL);
  assert(stack->len == strlen(expected) && memcmp(stack->data, expected, stack->len) == 0);
  scr_str_release(stack);
  scr_stack_leave(&named);
  scr_stack_leave(&module);
}

/* Positions are written digit by digit: one-digit, multi-digit and the
 * widest unsigned values print in full, and a line longer than any fixed
 * buffer keeps its name and file whole. */
static void positioned_frames_print_every_digit(void) {
  static const char long_name[] =
      "aVeryLongFunctionNameThatKeepsGoingWellPastAnyShortFixedBufferAFormatterMightUse";
  ScrStackFrame outer;
  ScrStackFrame inner;
  scr_stack_enter_named(&outer, NULL, "src/main.tsx");
  scr_stack_enter_named(&inner, long_name, "src/components/button.tsx");
  inner.line = 4294967295u;
  inner.column = 1234567890u;
  outer.line = 9;
  outer.column = 10;
  ScrStr *stack = scr_stack_capture();
  const char *expected =
      "\n    at aVeryLongFunctionNameThatKeepsGoingWellPastAnyShortFixedBufferAFormatterMightUse "
      "(src/components/button.tsx:4294967295:1234567890)\n    at src/main.tsx:9:10";
  assert(stack != NULL);
  assert(stack->len == strlen(expected) && memcmp(stack->data, expected, stack->len) == 0);
  assert(stack->data[stack->len] == '\0');
  scr_str_release(stack);
  scr_stack_leave(&inner);
  scr_stack_leave(&outer);
}

/* Column 0 prints as 0, and a frame without a script prints what glibc's %s
 * printed for NULL: "(null)" in a positioned line, nothing in a named one. */
static void frames_without_a_script_or_column(void) {
  ScrStackFrame module;
  ScrStackFrame positioned;
  ScrStackFrame named;
  ScrStackFrame bare;
  scr_stack_enter_named(&module, NULL, "main.ts");
  scr_stack_enter_named(&positioned, "load", "main.ts");
  scr_stack_enter_named(&named, "run", "main.ts");
  scr_stack_enter_named(&bare, NULL, "main.ts");
  module.line = 3;
  module.column = 0;
  positioned.script = NULL;
  positioned.line = 7;
  positioned.column = 2;
  named.script = NULL;
  bare.script = NULL;
  ScrStr *stack = scr_stack_capture();
  const char *expected = "\n    at \n    at run ()\n    at load ((null):7:2)\n    at main.ts:3:0";
  assert(stack != NULL);
  assert(stack->len == strlen(expected) && memcmp(stack->data, expected, stack->len) == 0);
  assert(stack->data[stack->len] == '\0');
  scr_str_release(stack);
  scr_stack_leave(&bare);
  scr_stack_leave(&named);
  scr_stack_leave(&positioned);
  scr_stack_leave(&module);
}

int main(void) {
  scr_init();
  scr_lib_init(0, NULL);
  default_heading_matches_node();
  captured_stack_refuses_a_formatter();
  error_stack_refuses_a_formatter();
  formatted_stack_ignores_a_later_formatter();
  assigned_stack_ignores_a_formatter();
  console_trace_refuses_a_formatter();
  named_frames_format_like_their_line();
  positioned_named_frames_keep_their_position();
  positioned_frames_print_every_digit();
  frames_without_a_script_or_column();
  assert(!scr_exc_pending());
  puts("Error.prepareStackTrace formatters are refused at every stack format point");
}
