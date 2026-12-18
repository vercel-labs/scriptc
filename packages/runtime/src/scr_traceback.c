/* scriptc runtime — captured stack frames (scr_traceback.c).
 *
 * Walks the active exception cell's ScrStackFrame chain from innermost to
 * outermost and answers the flat four-string-per-frame array the
 * traceback.capture libCall documents. The call-site field derivation
 * mirrors scr_exception.c's scr_call_site_fields (a structured position
 * when the build records one, else the dev build's `at name (file:line:col)`
 * text), without pulling in the checked-dynamic unit.
 *
 * Optional unit (runtime-pack-matrix, feature tracebacks). */
#include "scr_traceback.h"

#include "scr_exception.h"

#include <stdio.h>
#include <string.h>

/* The name part of a call site: `new Ctor` and `ns.fn` drop their prefix. */
static void call_site_name(const char *fn, const char **name, size_t *len) {
  const char *out = fn != NULL ? fn : "";
  /* An empty (or NULL) function name is a valid frame field: answer it
   * explicitly, so no later step derives a length or pointer from it. */
  if (out[0] == '\0') {
    *name = out;
    *len = 0;
    return;
  }
  if (strncmp(out, "new ", 4) == 0) {
    out += 4;
  } else {
    const char *dot = strrchr(out, '.');
    if (dot != NULL) out = dot + 1;
  }
  *name = out;
  *len = strlen(out);
}

static bool digits(const char *s, size_t n, unsigned *out) {
  if (n == 0) return false;
  unsigned value = 0;
  for (size_t i = 0; i < n; i++) {
    if (s[i] < '0' || s[i] > '9') return false;
    value = value * 10 + (unsigned)(s[i] - '0');
  }
  *out = value;
  return true;
}

/* The script and position inside `file:line:column` (or a bare file). */
static void call_site_where(const char *s, size_t n, size_t *script_len, unsigned *line,
                            unsigned *column) {
  *script_len = n;
  *line = 0;
  *column = 0;
  const char *last = NULL;
  const char *prev = NULL;
  for (size_t i = n; i > 0; i--) {
    if (s[i - 1] == ':') {
      if (last == NULL) {
        last = s + i - 1;
      } else {
        prev = s + i - 1;
        break;
      }
    }
  }
  if (last == NULL || prev == NULL) return;
  unsigned parsed_line;
  unsigned parsed_column;
  if (!digits(prev + 1, (size_t)(last - prev - 1), &parsed_line) ||
      !digits(last + 1, (size_t)(s + n - last - 1), &parsed_column))
    return;
  *script_len = (size_t)(prev - s);
  *line = parsed_line;
  *column = parsed_column;
}

/* A frame's call-site fields, as scr_exception.c derives them. */
static void frame_fields(const ScrStackFrame *frame, const char **name, size_t *name_len,
                         const char **script, size_t *script_len, unsigned *line,
                         unsigned *column) {
  if (frame->line != 0) {
    call_site_name(frame->fn, name, name_len);
    *script = frame->script != NULL ? frame->script : "";
    *script_len = strlen(*script);
    *line = frame->line;
    *column = frame->column;
    return;
  }
  if (frame->text == NULL) {
    /* A frame entered by its name and file (scr_stack_enter_named) that
     * recorded no position has none to parse. */
    call_site_name(frame->fn, name, name_len);
    *script = frame->script != NULL ? frame->script : "";
    *script_len = strlen(*script);
    *line = 0;
    *column = 0;
    return;
  }
  const char *text = frame->text != NULL ? frame->text : "";
  size_t n = strlen(text);
  if (n == 0) {
    *name = "";
    *name_len = 0;
    *script = "";
    *script_len = 0;
    *line = 0;
    *column = 0;
    return;
  }
  size_t i = 0;
  while (i < n && text[i] == ' ') i++;
  if (n - i >= 3 && memcmp(text + i, "at ", 3) == 0) i += 3;
  const char *rest = text + i;
  size_t rest_len = n - i;
  const char *inner = rest;
  size_t inner_len = rest_len;
  size_t name_end = 0;
  if (rest_len > 0 && rest[rest_len - 1] == ')') {
    for (size_t j = rest_len - 1; j > 0; j--) {
      if (rest[j - 1] == '(') {
        name_end = j - 1;
        inner = rest + j;
        inner_len = rest_len - j - 1;
        break;
      }
    }
  }
  bool parenthesized = inner != rest;
  while (name_end > 0 && rest[name_end - 1] == ' ') name_end--;
  size_t script_part_len = 0;
  unsigned parsed_line = 0;
  unsigned parsed_column = 0;
  if (name_end > 0) {
    call_site_where(inner, inner_len, &script_part_len, &parsed_line, &parsed_column);
    *name = rest;
    *name_len = name_end;
  } else if (parenthesized) {
    /* `at  (app.py:3:4)`: an empty function name with a real position.
     * The parenthesized text is still the script and position, not the
     * name. */
    call_site_where(inner, inner_len, &script_part_len, &parsed_line, &parsed_column);
    *name = "";
    *name_len = 0;
  } else {
    /* A bare text frame (top-level code): it has no function name — the
     * whole text names the script (with its position when one is present).
     * Answering the text as the name would report `app.py` as the
     * function. */
    call_site_where(rest, rest_len, &script_part_len, &parsed_line, &parsed_column);
    *name = "";
    *name_len = 0;
  }
  *script = inner;
  *script_len = script_part_len;
  *line = parsed_line;
  *column = parsed_column;
}

static double number_text(ScrArr *out, unsigned value) {
  char buffer[16];
  int length = snprintf(buffer, sizeof buffer, "%u", value);
  ScrStr *text = scr_str_new(buffer, (size_t)length);
  return scr_arr_push_ref(out, text);
}

static double string_text(ScrArr *out, const char *bytes, size_t len) {
  return scr_arr_push_ref(out, scr_str_new(bytes, len));
}

ScrArr *scr_traceback_capture(void) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 0);
  for (ScrStackFrame *frame = scr_exc_current_cell()->stack; frame != NULL;
       frame = frame->previous) {
    const char *name;
    size_t name_len;
    const char *script;
    size_t script_len;
    unsigned line;
    unsigned column;
    frame_fields(frame, &name, &name_len, &script, &script_len, &line, &column);
    string_text(out, name, name_len);
    string_text(out, script, script_len);
    number_text(out, line);
    number_text(out, column);
  }
  return out;
}
