/* The in-flight exception cell (see scr_runtime.h). One cell per execution
 * context — the main stack plus one per fiber (scr_async.c swaps the active
 * cell on fiber switches) — never a stack of cells: JS has exactly one
 * exception in flight per context, and a throw while one is pending (only
 * reachable from a `finally` running on the exception path) REPLACES it,
 * which is JS's semantics too.
 *
 * Unwinding itself is compiler-emitted (pending checks + RC releases +
 * dummy returns); this file only stores, renders, and releases the value.
 */
#include "scr_runtime.h"
#include "scr_dyn_ops.h"

#include <stdatomic.h>
#include <stdio.h>
#include <math.h>
#include <stdlib.h>

#ifndef SCR_LIB
/* The trap funnel's EXECUTABLE expansion: exactly the historical
 * fputs/vfprintf-to-stderr + abort every trap site used to open-code — the
 * default lane's bytes and behavior are unchanged by construction. Library
 * builds (-DSCR_LIB) get the sink-routing definitions from scr_library.c
 * instead; this pair compiles out there. Lives HERE (the failure-channel
 * unit, present in every link including the runtime's own unit-test
 * subsets) rather than in the console unit. */
_Noreturn void scr_trap(const char *msg) {
  scr_stdout_settle(); /* buffered stdout (--stdout-buffering) stays source-ordered */
  fputs(msg, stderr);
  abort();
}

_Noreturn void scr_trap_fmt(const char *fmt, ...) {
  scr_stdout_settle();
  va_list ap;
  va_start(ap, fmt);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
  abort();
}
#endif /* !SCR_LIB */

#if (defined(SCR_LIB) && defined(SCR_THREAD_INSTANCES)) || defined(SCR_WORKERS)
/* Thread-instanced libraries and worker executables keep the thread's
 * exception state in one thread-local block: the active-cell pointer, the
 * main stack's cell, and (in worker executables that test the process-wide
 * alert) the thread's alert share. A thread-local pointer cannot be
 * initialized with the main cell's address (the address of a thread-local
 * is not a constant expression), so NULL stands for the main cell and every
 * read resolves it. Resolving it from two separate thread-locals took two
 * thread-local address lookups per read, and the compiler computes both
 * addresses for the select; on Darwin each lookup is a _tlv_get_addr call,
 * paid by every scr_stack_enter, scr_stack_leave and scr_exc_pending. One
 * block takes one lookup. Worker executables also switch the pointer as
 * fibers enter and leave their own exception cells, and scr_init points it
 * at the context's main cell before program code runs. No emitted code
 * reads this block: these lanes poll through scr_exc_pending, the alert
 * word or the ELF pending word. */
typedef struct ScrExcThread {
  ScrExcCell *active;
  ScrExcCell main; /* fiber zero (the main stack) */
#if defined(SCR_WORKERS) && !defined(SCR_LIB) && !defined(SCR_EXC_FLAG)
  bool alerted; /* this thread's share of scr_exc_alert is held */
#endif
} ScrExcThread;
static SCR_TL ScrExcThread scr_exc_thread;

static inline ScrExcCell *scr_exc_cur(void) {
  ScrExcThread *thread = &scr_exc_thread;
  return thread->active ? thread->active : &thread->main;
}
#define SCR_EXC_CUR() (scr_exc_cur())
#define SCR_EXC_SET_ACTIVE(cell) (scr_exc_thread.active = (cell) ? (cell) : &scr_exc_thread.main)
#else
static ScrExcCell scr_main_exc; /* fiber zero (the main stack) */
/* The active cell is exported so executables can test its kind inline at
 * every exception poll and call scr_exc_pending only on the slow path; the
 * kind is the cell's first field. */
ScrExcCell *scr_exc_active = &scr_main_exc;
/* What scr_exc_swap_cell(NULL) selects; the inline swap reads it. */
ScrExcCell *const scr_exc_main_cell = &scr_main_exc;
#define SCR_EXC_CUR() (scr_exc_active)
#define SCR_EXC_SET_ACTIVE(cell) (scr_exc_active = (cell) ? (cell) : &scr_main_exc)
#endif

/* The running stack's overflow guard (scr_runtime.h). It lives beside the
 * exception cell so fiber switching can maintain it whenever scr_async.c is
 * linked; scr_context.c installs it per thread. The explicit initializer
 * keeps it an ordinary definition rather than a common symbol, which a
 * localized library archive would otherwise leave shared. */
SCR_TL uintptr_t scr_stack_guard = 0;

#if defined(SCR_WORKERS) && !defined(SCR_LIB) && defined(SCR_EXC_FLAG)
/* The thread's exact pending word, tested inline by every emitted pending
 * check in ELF worker executables (one %fs/tpidr-relative load: the word is
 * in the executable's static TLS block). Nonzero means the running code
 * must unwind, so the emitted check needs no out-of-line answer:
 *
 * - SCR_EXC_FLAG_PENDING mirrors `active cell kind != NONE` exactly. Only
 *   the owner thread writes it, at every change of its active cell (throws,
 *   rethrows, take/clear, fiber switches, payload moves, the termination
 *   sentinel), because a stale bit would unwind a normal path.
 * - SCR_EXC_FLAG_STOP means the context must stop. worker.terminate() sets
 *   it from the owner's thread (scr_exc_flag_request_stop, through the
 *   pointer the worker registers while its script runs), scr_context_stop
 *   sets it for process.exit() and fatal paths, and nothing clears it.
 *
 * A set STOP bit unwinds while the active cell may still be NONE: the
 * TERMINATE sentinel is installed by whoever consumes the unwind before it
 * inspects the cell. scr_exc_pending and scr_context_checkpoint do that,
 * emitted try regions test the bit before entering a handler, and the
 * runtime's unwind consumers (fiber completion, the uncaught reporters,
 * exit listeners) checkpoint first. */
SCR_TL _Atomic uint32_t scr_exc_flag;

static inline void scr_exc_flag_pending(bool pending) {
  uint32_t word = atomic_load_explicit(&scr_exc_flag, memory_order_relaxed);
  if (((word & SCR_EXC_FLAG_PENDING) != 0) == pending) return;
  if (pending) atomic_fetch_or_explicit(&scr_exc_flag, SCR_EXC_FLAG_PENDING, memory_order_relaxed);
  else atomic_fetch_and_explicit(&scr_exc_flag, ~SCR_EXC_FLAG_PENDING, memory_order_relaxed);
}

void scr_exc_flag_request_stop(_Atomic uint32_t *flag) {
  /* Release: a thread that observes the bit also observes the requester's
   * earlier writes (the worker's cancel flag). */
  atomic_fetch_or_explicit(flag, SCR_EXC_FLAG_STOP, memory_order_release);
}

/* The active cell, or the context's stop state, may have changed. */
void scr_exc_cell_changed(void) {
  if (!scr_context_quiet() &&
      !(atomic_load_explicit(&scr_exc_flag, memory_order_relaxed) & SCR_EXC_FLAG_STOP))
    atomic_fetch_or_explicit(&scr_exc_flag, SCR_EXC_FLAG_STOP, memory_order_relaxed);
  scr_exc_flag_pending(SCR_EXC_CUR()->kind != SCR_EXC_NONE);
}

void scr_exc_alert_thread_exit(void) {}
#define SCR_EXC_RAISED() scr_exc_flag_pending(true)
#elif defined(SCR_WORKERS) && !defined(SCR_LIB)
/* The process-wide exception alert, tested inline by every emitted pending
 * check in worker executables: one ordinary load, where reading the active
 * cell would be a thread-local access (a call on Darwin). It counts the
 * script threads whose active cell may hold a pending exception or which
 * must stop, plus one reference per outstanding worker.terminate() request
 * (scr_worker.c). Zero proves that no thread has anything pending, so the
 * check falls through; otherwise the out-of-line scr_exc_pending answers for
 * the calling thread. A thread raises its share whenever its active cell may
 * have become pending (throws, rethrows, the termination sentinel, fiber
 * switches and moves into the active cell) and drops it once that cell is
 * clear again (take, clear, the slow path), so an exception in flight in one
 * thread costs the others slow-path calls only until it is caught. Only its
 * owner changes a thread's share, so a thread's own raise is visible to all
 * of its later checks. */
_Alignas(64) _Atomic uint32_t scr_exc_alert = 0;
#define scr_exc_alerted (scr_exc_thread.alerted)

void scr_exc_alert_add(int delta) {
  atomic_fetch_add_explicit(&scr_exc_alert, (uint32_t)delta, memory_order_release);
}

static void scr_exc_alert_raise(void) {
  if (scr_exc_alerted) return;
  scr_exc_alerted = true;
  atomic_fetch_add_explicit(&scr_exc_alert, 1, memory_order_relaxed);
}

static void scr_exc_alert_drop(void) {
  if (!scr_exc_alerted) return;
  scr_exc_alerted = false;
  atomic_fetch_sub_explicit(&scr_exc_alert, 1, memory_order_relaxed);
}

/* The active cell, or the context's stop state, may have changed. */
void scr_exc_cell_changed(void) {
  if (SCR_EXC_CUR()->kind != SCR_EXC_NONE || !scr_context_quiet()) scr_exc_alert_raise();
  else scr_exc_alert_drop();
}

/* A worker thread's script execution has ended for good. */
void scr_exc_alert_thread_exit(void) { scr_exc_alert_drop(); }
#define SCR_EXC_RAISED() scr_exc_alert_raise()
#else
void scr_exc_cell_changed(void) {}
#define SCR_EXC_RAISED() ((void)0)
#endif

/* Fiber switching (scr_async.c) points the exception machinery at the
 * incoming fiber's cell; returns the previous cell. */
ScrExcCell *(scr_exc_swap_cell)(ScrExcCell *cell) {
  ScrExcCell *prev = SCR_EXC_CUR();
  SCR_EXC_SET_ACTIVE(cell);
  scr_exc_cell_changed();
  return prev;
}

/* The ACTIVE cell, for runtime code that moves a pending payload out of it
 * (a new-Promise executor throw rejecting the promise). */
ScrExcCell *scr_exc_current_cell(void) { return SCR_EXC_CUR(); }

/* Each entry resolves the active cell once and reuses it for the push. */
void scr_stack_enter(ScrStackFrame *frame, const char *text) {
  ScrExcCell *cell = SCR_EXC_CUR();
  frame->previous = cell->stack;
  frame->text = text;
  frame->fn = NULL;
  frame->script = NULL;
  frame->line = 0;
  frame->column = 0;
  cell->stack = frame;
}

void scr_stack_enter_named(ScrStackFrame *frame, const char *name, const char *file) {
  ScrExcCell *cell = SCR_EXC_CUR();
  frame->previous = cell->stack;
  frame->text = NULL;
  frame->fn = name;
  frame->script = file;
  frame->line = 0;
  frame->column = 0;
  cell->stack = frame;
}

void scr_stack_leave(ScrStackFrame *frame) {
  SCR_EXC_CUR()->stack = frame->previous;
}

static SCR_TL double scr_stack_limit = 10;
static SCR_TL bool scr_stack_limit_reset_registered;
static void scr_stack_limit_reset(void) {
  scr_stack_limit = 10;
  scr_stack_limit_reset_registered = false;
}
double scr_stack_limit_get(void) { return scr_stack_limit; }
void scr_stack_limit_set(double limit) {
  if (!scr_stack_limit_reset_registered) {
    scr_atexit(scr_stack_limit_reset);
    scr_stack_limit_reset_registered = true;
  }
  scr_stack_limit = limit;
}

/* Error.prepareStackTrace is program state, as in Node: a program may save
 * the value, replace it (`Error.prepareStackTrace = void 0`, a non-callable
 * value, which Node formats with its own formatter) and restore it. Node's
 * default is V8's formatter; native code has no call-site formatter, so the
 * default here is a function that throws the named refusal if a program
 * calls it, and the default box itself stands for "format natively" when a
 * program saved and restored it. Any other callable value is a formatter
 * this build cannot run: formatting a stack refuses by name instead of
 * ignoring it. */
#ifndef SCR_PLAIN_STACK
static SCR_TL ScrDyn *scr_prepare_stack_trace;
static SCR_TL ScrDyn *scr_prepare_stack_trace_default;
static SCR_TL bool scr_prepare_stack_trace_custom_value;
static SCR_TL bool scr_prepare_stack_trace_reset_registered;
static ScrDyn *scr_prepare_stack_trace_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char msg[] =
      "Error.prepareStackTrace is a Node value that native code does not provide as a value";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
  return NULL;
}
static void scr_prepare_stack_trace_reset(void) {
  if (scr_prepare_stack_trace != NULL) scr_dyn_consumer_ops_acquire()->release(scr_prepare_stack_trace);
  scr_prepare_stack_trace = NULL;
  scr_prepare_stack_trace_custom_value = false;
  if (scr_prepare_stack_trace_default != NULL) scr_dyn_consumer_ops_acquire()->release(scr_prepare_stack_trace_default);
  scr_prepare_stack_trace_default = NULL;
  scr_prepare_stack_trace_reset_registered = false;
}
/* The stored value is released at exit like every other runtime cache, so a
 * program that only READS the member releases the default function it created
 * before the reference-count audit runs. */
static void scr_prepare_stack_trace_own_cleanup(void) {
  if (scr_prepare_stack_trace_reset_registered) return;
  scr_atexit(scr_prepare_stack_trace_reset);
  scr_prepare_stack_trace_reset_registered = true;
}
ScrDyn *scr_error_prepare_stack_trace_get(void) {
  scr_prepare_stack_trace_own_cleanup();
  if (scr_prepare_stack_trace == NULL) {
    ScrClosure *clo = scr_closure_new((void *)scr_prepare_stack_trace_thunk, 0);
    scr_prepare_stack_trace = scr_dyn_new_func(clo, scr_prepare_stack_trace_thunk, 0, "",
                                               "prepareStackTrace");
    scr_prepare_stack_trace_default = scr_dyn_retain(scr_prepare_stack_trace);
  }
  return scr_dyn_retain(scr_prepare_stack_trace);
}
void scr_error_prepare_stack_trace_set(ScrDyn *value) {
  scr_prepare_stack_trace_own_cleanup();
  ScrDyn *retained = value == NULL ? scr_dyn_undefined() : scr_dyn_retain(value);
  if (scr_prepare_stack_trace != NULL) scr_dyn_consumer_ops_acquire()->release(scr_prepare_stack_trace);
  scr_prepare_stack_trace = retained;
  /* Node formats with its own formatter when the member holds no callable
   * value (undefined, null, a number), so only a program's function is a
   * formatter this build cannot run. The dynamic object unit answers
   * callability; asking here, in the write path that only a program touching
   * the member reaches, keeps that unit out of programs whose typed errors
   * only read `.stack` (scr_error_stack asks the check below for every
   * stack). Writing the member needs the dynamic Error constructor, so a
   * program that never arrives here has no formatter to run. */
  scr_prepare_stack_trace_custom_value =
      value != NULL && value != scr_prepare_stack_trace_default && scr_dyn_is_callable(value);
}

bool scr_error_prepare_stack_trace_custom(void) {
  return scr_prepare_stack_trace_custom_value;
}
#else
/* The plain build: no program-visible call-site formatter, so the member
 * answers no value and every stack is formatted natively. No program in
 * this build reads it (observesStacks gates the whole stack surface). */
ScrDyn *scr_error_prepare_stack_trace_get(void) {
  return NULL;
}
void scr_error_prepare_stack_trace_set(ScrDyn *value) {
  (void)value;
}
bool scr_error_prepare_stack_trace_custom(void) {
  return false;
}
#endif

/* A program's own Error.prepareStackTrace is a formatter this build cannot
 * run. Every path that would format a stack — an Error's `stack`, the one
 * Error.captureStackTrace installs on another object, and console.trace's
 * frames — asks scr_error_prepare_stack_trace_custom where the format would
 * run and refuses through here by name, so a formatter is never silently
 * ignored. A stack that already holds a value is answered without formatting
 * and never reaches this call. */
void scr_error_prepare_stack_trace_refuse(void) {
  static const char msg[] =
      "Error.prepareStackTrace as a formatter is not supported yet (native stacks are formatted "
      "without calling the program's function)";
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "SC2020");
}

/* Decimal digits of an unsigned position, and the writer for them. */
static size_t scr_stack_digits(unsigned value) {
  size_t n = 1;
  while (value >= 10) {
    value /= 10;
    n++;
  }
  return n;
}
static char *scr_stack_put_unsigned(char *dst, unsigned value, size_t digits) {
  char *end = dst + digits;
  char *p = end;
  do {
    *--p = (char)('0' + value % 10);
    value /= 10;
  } while (value != 0);
  return end;
}
/* a + b for a stack's lengths, trapping once the sum would pass the longest
 * string the runtime can hold. Every length is held under that bound, so
 * the sums never wrap. */
static size_t scr_stack_add(size_t a, size_t b) {
  if (a > SCR_STR_MAX_CAP || b > SCR_STR_MAX_CAP - a) scr_trap("scriptc: out of memory\n");
  return a + b;
}
static char *scr_stack_put(char *dst, const char *src, size_t len) {
  memcpy(dst, src, len);
  return dst + len;
}

/* One frame's line: its positioned call/throw site when it holds one, and
 * its constant line otherwise. A frame entered without a line holds either
 * that line or, in a build without debug sources, only its name and file,
 * and reports its position once one is stored over them. dst may be NULL
 * when only the length is wanted; the line is written only when cap holds
 * all of it. The line is assembled with memcpy rather than snprintf: a
 * program that makes many Errors (React's development JSX runtime makes one
 * per element) formats every frame of every stack here, and parsing the
 * format string was most of that cost. */
static size_t scr_stack_line(const ScrStackFrame *frame, char *dst, size_t cap) {
  static const char at[] = "    at ";
  const size_t at_len = sizeof at - 1;
  if (frame->line != 0) {
    /* `    at fn (script:line:column)`, or `    at script:line:column` for a
     * module's top-level code. A NULL script prints "(null)", as glibc's %s
     * did. */
    const char *script = frame->script != NULL ? frame->script : "(null)";
    const size_t fn_len = frame->fn != NULL ? strlen(frame->fn) : 0;
    const size_t script_len = strlen(script);
    const size_t line_digits = scr_stack_digits(frame->line);
    const size_t column_digits = scr_stack_digits(frame->column);
    size_t size = scr_stack_add(at_len + 1 + line_digits + 1 + column_digits, script_len);
    if (frame->fn != NULL) size = scr_stack_add(size, scr_stack_add(fn_len, 3));
    if (dst == NULL || cap < size) return size;
    char *p = scr_stack_put(dst, at, at_len);
    if (frame->fn != NULL) {
      p = scr_stack_put(p, frame->fn, fn_len);
      p = scr_stack_put(p, " (", 2);
    }
    p = scr_stack_put(p, script, script_len);
    *p++ = ':';
    p = scr_stack_put_unsigned(p, frame->line, line_digits);
    *p++ = ':';
    p = scr_stack_put_unsigned(p, frame->column, column_digits);
    if (frame->fn != NULL) *p = ')';
    return size;
  }
  if (frame->text == NULL) {
    /* A frame without positions names itself (scr_stack_enter_named): its
     * function name and source file build the line its `text` would hold,
     * `    at fn (file)` or `    at file`. */
    const char *file = frame->script != NULL ? frame->script : "";
    const size_t fn_len = frame->fn != NULL ? strlen(frame->fn) : 0;
    const size_t file_len = strlen(file);
    size_t size = scr_stack_add(at_len, file_len);
    if (frame->fn != NULL) size = scr_stack_add(size, scr_stack_add(fn_len, 3));
    if (dst == NULL || cap < size) return size;
    char *p = scr_stack_put(dst, at, at_len);
    if (frame->fn != NULL) {
      p = scr_stack_put(p, frame->fn, fn_len);
      p = scr_stack_put(p, " (", 2);
    }
    p = scr_stack_put(p, file, file_len);
    if (frame->fn != NULL) *p = ')';
    return size;
  }
  size_t size = scr_stack_add(0, strlen(frame->text));
  if (dst != NULL && cap >= size) memcpy(dst, frame->text, size);
  return size;
}

/* The frames from `first` down, at most Error.stackTraceLimit of them, one
 * "\n    at ..." line each; NULL when there are none. */
static ScrStr *scr_stack_capture_from(ScrStackFrame *first) {
  if (!first) return NULL;
  const double limit = floor(scr_stack_limit);
  if (!(limit > 0)) return NULL;
  size_t length = 0;
  size_t count = 0;
  for (ScrStackFrame *frame = first; frame && (double)count++ < limit; frame = frame->previous)
    length = scr_stack_add(length, scr_stack_add(1, scr_stack_line(frame, NULL, 0)));
  char *text = malloc(length + 1);
  if (!text) scr_trap("scriptc: out of memory\n");
  size_t offset = 0;
  count = 0;
  for (ScrStackFrame *frame = first; frame && (double)count++ < limit; frame = frame->previous) {
    text[offset++] = '\n';
    offset += scr_stack_line(frame, text + offset, length - offset);
  }
  text[length] = '\0';
  ScrStr *out = scr_str_new(text, length);
  free(text);
  return out;
}

ScrStr *scr_stack_capture(void) {
  return scr_stack_capture_from(SCR_EXC_CUR()->stack);
}

/* V8's CallSite function names drop the class: a method's name alone, a
 * getter's `get p`, and a constructor's class name without `new `. */
static void scr_call_site_name(const char *fn, const char **name, size_t *len) {
  const char *out = fn != NULL ? fn : "";
  if (strncmp(out, "new ", 4) == 0) out += 4;
  else {
    const char *dot = strrchr(out, '.');
    if (dot != NULL) out = dot + 1;
  }
  *name = out;
  *len = strlen(out);
}

static bool scr_call_site_digits(const char *s, size_t n, unsigned *out) {
  if (n == 0) return false;
  unsigned value = 0;
  for (size_t i = 0; i < n; i++) {
    if (s[i] < '0' || s[i] > '9') return false;
    value = value * 10 + (unsigned)(s[i] - '0');
  }
  *out = value;
  return true;
}

/* The script and position inside a `file:line:column` (or bare `file`). */
static void scr_call_site_where(const char *s, size_t n, size_t *script_len, unsigned *line,
                                unsigned *column) {
  *script_len = n;
  *line = 0;
  *column = 0;
  const char *last = NULL;
  const char *prev = NULL;
  for (size_t i = n; i > 0; i--) {
    if (s[i - 1] == ':') {
      if (last == NULL) last = s + i - 1;
      else {
        prev = s + i - 1;
        break;
      }
    }
  }
  if (last == NULL || prev == NULL) return;
  unsigned parsed_line;
  unsigned parsed_column;
  if (!scr_call_site_digits(prev + 1, (size_t)(last - prev - 1), &parsed_line) ||
      !scr_call_site_digits(last + 1, (size_t)(s + n - last - 1), &parsed_column))
    return;
  *script_len = (size_t)(prev - s);
  *line = parsed_line;
  *column = parsed_column;
}

/* A frame's call-site fields: its structured position when the build
 * records one, else the positioned `at name (file:line:column)` line a dev
 * build keeps (a release line without a position still names the frame, and
 * a frame that entered by name alone answers its name and file). */
static void scr_call_site_fields(const ScrStackFrame *frame, const char **name, size_t *name_len,
                                 const char **script, size_t *script_len, unsigned *line,
                                 unsigned *column) {
  if (frame->line != 0) {
    scr_call_site_name(frame->fn, name, name_len);
    *script = frame->script != NULL ? frame->script : "";
    *script_len = strlen(*script);
    *line = frame->line;
    *column = frame->column;
    return;
  }
  if (frame->text == NULL) {
    /* A frame entered by its name and file (scr_stack_enter_named) that
     * recorded no position has none to parse. */
    scr_call_site_name(frame->fn, name, name_len);
    *script = frame->script != NULL ? frame->script : "";
    *script_len = strlen(*script);
    *line = 0;
    *column = 0;
    return;
  }
  const char *text = frame->text != NULL ? frame->text : "";
  size_t n = strlen(text);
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
  } else {
    name_end = 0;
  }
  while (name_end > 0 && rest[name_end - 1] == ' ') name_end--;
  if (name_end > 0) {
    /* The parsed name is a prefix of the frame text: copy it before
     * mapping, so the result reads no further than the name. */
    char stack_name[96];
    size_t copy = name_end < sizeof stack_name - 1 ? name_end : sizeof stack_name - 1;
    memcpy(stack_name, rest, copy);
    stack_name[copy] = '\0';
    static SCR_TL char kept[96];
    scr_call_site_name(stack_name, name, name_len);
    memcpy(kept, *name, *name_len);
    kept[*name_len] = '\0';
    *name = kept;
  } else {
    *name = "";
    *name_len = 0;
  }
  scr_call_site_where(inner, inner_len, script_len, line, column);
  *script = inner;
}

/* Node's ERR_OUT_OF_RANGE for getCallSites' frameCount. */
static void scr_call_sites_range(const char *must, double value) {
  char shown[32];
  scr_f64_to_str(value, shown);
  char message[160];
  int n = snprintf(message, sizeof message,
                   "The value of \"frameCount\" is out of range. It must be %s. Received %s", must,
                   shown);
  scr_throw_error_msg_code(SCR_ERR_RANGE, message, n < 0 ? 0 : (size_t)n, "ERR_OUT_OF_RANGE");
}

#ifndef SCR_PLAIN_STACK
ScrDyn *scr_util_call_sites(ScrDyn *frame_count, ScrDyn *options) {
  double count = 10;
  /* getCallSites(options): an object (or null) in the count slot is the
   * options bag — Node dispatches on the value's type, so a string or
   * other primitive there is still the frameCount and fails its number
   * check, while null fails the options object check. */
  if (frame_count != NULL && frame_count->kind != SCR_DYN_UNDEF &&
      frame_count->kind != SCR_DYN_NUM &&
      (frame_count->kind == SCR_DYN_NULL || scr_dyn_is_object(frame_count)) &&
      (options == NULL || options->kind == SCR_DYN_UNDEF)) {
    options = frame_count;
    frame_count = NULL;
  }
  if (frame_count != NULL && frame_count->kind != SCR_DYN_UNDEF) {
    if (frame_count->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("frameCount", "of type number", frame_count);
      return NULL;
    }
    double value = frame_count->v.num;
    if (!(value == trunc(value))) {
      scr_call_sites_range("an integer", value);
      return NULL;
    }
    if (!(value >= 1 && value <= 200)) {
      scr_call_sites_range(">= 1 && <= 200", value);
      return NULL;
    }
    count = value;
  }
  if (options != NULL && options->kind != SCR_DYN_UNDEF) {
    if (options->kind != SCR_DYN_OBJ) {
      scr_dyn_arg_type_fail("options", "of type object", options);
      return NULL;
    }
    ScrDyn *source_map = scr_dyn_obj_read(options, "sourceMap", 9);
    /* A sourceMap accessor that throws answers NULL with its exception
     * pending; Node reads the property the same way, so the error reaches
     * the caller instead of being dereferenced here. */
    if (!source_map) return NULL;
    if (source_map->kind != SCR_DYN_UNDEF && source_map->kind != SCR_DYN_BOOL) {
      scr_dyn_prop_type_fail("options.sourceMap", "of type boolean", source_map);
      scr_dyn_consumer_ops_acquire()->release(source_map);
      return NULL;
    }
    scr_dyn_consumer_ops_acquire()->release(source_map);
  }
  ScrDyn *out = scr_dyn_new_arr();
  size_t made = 0;
  for (ScrStackFrame *frame = SCR_EXC_CUR()->stack; frame != NULL && (double)made < count;
       frame = frame->previous) {
    const char *name;
    size_t name_len;
    const char *script;
    size_t script_len;
    unsigned line;
    unsigned column;
    scr_call_site_fields(frame, &name, &name_len, &script, &script_len, &line, &column);
    ScrDyn *entry = scr_dyn_new_obj();
    ScrStr *name_text = scr_str_new(name, name_len);
    scr_dyn_obj_set(entry, "functionName", 12, scr_dyn_new_str(name_text));
    scr_str_release(name_text);
    ScrStr *script_id = scr_str_new("0", 1);
    scr_dyn_obj_set(entry, "scriptId", 8, scr_dyn_new_str(script_id));
    scr_str_release(script_id);
    ScrStr *script_text = scr_str_new(script, script_len);
    scr_dyn_obj_set(entry, "scriptName", 10, scr_dyn_new_str(script_text));
    scr_str_release(script_text);
    scr_dyn_obj_set(entry, "lineNumber", 10, scr_dyn_new_num((double)line));
    scr_dyn_obj_set(entry, "columnNumber", 12, scr_dyn_new_num((double)column));
    scr_dyn_obj_set(entry, "column", 6, scr_dyn_new_num((double)column));
    /* push moves its ownership in. */
    scr_dyn_arr_push(out, entry);
    made++;
  }
  return out;
}
#else
/* util.getCallSites reads a stack, which observesStacks excludes from this
 * build; the symbol stays for a caller this build never emits. */
ScrDyn *scr_util_call_sites(ScrDyn *frame_count, ScrDyn *options) {
  (void)frame_count;
  (void)options;
  return NULL;
}
#endif

/* The frames below the topmost frame whose text is `through` (a function's
 * "    at name (file)" line), as Error.captureStackTrace's constructorOpt
 * leaves them; NULL when no such frame is on the stack. A build without
 * positions passes the function's interned name instead (emit-function.ts),
 * and the frame holds it in `fn`. */
ScrStr *scr_stack_capture_after(const char *through) {
  for (ScrStackFrame *frame = SCR_EXC_CUR()->stack; frame; frame = frame->previous) {
    if (frame->text == NULL) {
      if (through != NULL && frame->fn == through) return scr_stack_capture_from(frame->previous);
      continue;
    }
    if (frame->text == through || strcmp(frame->text, through) == 0)
      return scr_stack_capture_from(frame->previous);
  }
  return NULL;
}

/* The same trim for a function the runtime holds as a value: the topmost
 * frame its name heads ("    at name (file)"), not an identity comparison.
 * A frame of a class constructor ("    at new C (...)") or a member
 * ("    at C.m (...)") keeps V8's spelling, which the name alone cannot
 * match; those leave every frame in place. */
ScrStr *scr_stack_capture_after_name(const char *name) {
  static const char prefix[] = "    at ";
  const size_t plen = sizeof prefix - 1;
  const size_t nlen = strlen(name);
  for (ScrStackFrame *frame = SCR_EXC_CUR()->stack; frame; frame = frame->previous) {
    if (frame->text == NULL) {
      /* A frame without positions holds its name in `fn`, spelled as the
       * line would spell it (scr_stack_enter_named). */
      const char *fn = frame->fn;
      if (fn == NULL) continue;
      size_t rest = strlen(fn);
      if (rest < nlen || memcmp(fn, name, nlen) != 0) continue;
      if (rest == nlen || fn[nlen] == ' ' || fn[nlen] == '(')
        return scr_stack_capture_from(frame->previous);
      continue;
    }
    const char *text = frame->text;
    if (strncmp(text, prefix, plen) != 0) continue;
    const char *at = text + plen;
    size_t rest = strlen(at);
    if (rest < nlen || memcmp(at, name, nlen) != 0) continue;
    if (rest == nlen || at[nlen] == ' ' || at[nlen] == '(')
      return scr_stack_capture_from(frame->previous);
  }
  return NULL;
}

#define scr_exc_kind (SCR_EXC_CUR()->kind)
#define scr_exc_f64 (SCR_EXC_CUR()->f64)
#define scr_exc_bool (SCR_EXC_CUR()->b)
#define scr_exc_payload (SCR_EXC_CUR()->payload)
#define scr_exc_retain_fn (SCR_EXC_CUR()->retain_fn)
#define scr_exc_release_fn (SCR_EXC_CUR()->release_fn)
#define scr_exc_trace_fn (SCR_EXC_CUR()->trace_fn)

/* Parenthesized: scr_runtime.h maps runtime-internal calls to an inline
 * test with a function-like macro; this keeps the exported symbol. */
bool(scr_exc_pending)(void) {
#ifdef SCR_WORKERS
  if (scr_context_checkpoint()) return true;
#endif
  bool pending = scr_exc_kind != SCR_EXC_NONE;
#if defined(SCR_WORKERS) && !defined(SCR_LIB) && defined(SCR_EXC_FLAG)
  /* The pending bit is exact; settling it here is only a safety net. */
  scr_exc_flag_pending(pending);
#elif defined(SCR_WORKERS) && !defined(SCR_LIB)
  /* The slow path of the alert test: settle this thread's share. */
  if (pending != scr_exc_alerted) scr_exc_cell_changed();
#endif
  return pending;
}

/* Release the current payload (if any) and reset to NONE. Shared by clear,
 * the uncaught printer, and every throw (replace semantics). */
static void scr_exc_reset(void) {
  if (scr_exc_kind == SCR_EXC_STR) {
    scr_str_release((ScrStr *)scr_exc_payload);
  } else if (scr_exc_kind == SCR_EXC_REF || scr_exc_kind == SCR_EXC_OBJ ||
             scr_exc_kind == SCR_EXC_PRIMITIVE_REF) {
    scr_exc_release_fn(scr_exc_payload);
  }
  scr_exc_kind = SCR_EXC_NONE;
  scr_exc_payload = NULL;
  scr_exc_retain_fn = NULL;
  scr_exc_release_fn = NULL;
  scr_exc_trace_fn = NULL;
}

void scr_exc_clear(void) {
  scr_exc_reset();
  scr_exc_cell_changed();
}

/* ── catch bindings (ScrCaught — contract in scr_runtime.h) ──────────── */

void scr_caught_trace_v(void *object, ScrTraceVisit visit, void *ctx) {
  ScrCaught *c = object;
  if (c->payload && c->trace_fn) visit(c->payload, ctx);
}

static void scr_caught_gcfree(void *object) {
  ScrCaught *c = object;
  if (c->kind == SCR_EXC_STR) {
    scr_str_release((ScrStr *)c->payload);
  } else if (c->payload && c->release_fn && !c->trace_fn) {
    c->release_fn(c->payload);
  }
  scr_obj_free_note();
  scr_cyc_free(c);
}

ScrCaught *scr_exc_take(void) {
  static ScrCycType cyc_type = { &scr_caught_trace_v, &scr_caught_gcfree, SCR_CYC_KIND_CAUGHT };
  ScrCaught *c = scr_cyc_alloc(sizeof *c, &cyc_type);
  c->rc = 1;
  c->kind = scr_exc_kind;
  c->f64 = scr_exc_f64;
  c->b = scr_exc_bool;
  c->payload = scr_exc_payload; /* ownership MOVES from the cell */
  c->retain_fn = scr_exc_retain_fn;
  c->release_fn = scr_exc_release_fn;
  c->trace_fn = scr_exc_trace_fn;
  scr_exc_kind = SCR_EXC_NONE; /* clear WITHOUT releasing (moved) */
  scr_exc_payload = NULL;
  scr_exc_retain_fn = NULL;
  scr_exc_release_fn = NULL;
  scr_exc_trace_fn = NULL;
  scr_exc_cell_changed();
  scr_obj_alloc_note();
  return c;
}

ScrCaught *scr_caught_retain(ScrCaught *c) {
  if (c) c->rc++;
  return c;
}

void scr_caught_release(ScrCaught *c) {
  if (!c) return;
  if (--c->rc == 0) {
    scr_cyc_dead(c);
    if (c->kind == SCR_EXC_STR) {
      scr_str_release((ScrStr *)c->payload);
    } else if (c->kind == SCR_EXC_REF || c->kind == SCR_EXC_OBJ ||
               c->kind == SCR_EXC_PRIMITIVE_REF) {
      c->release_fn(c->payload);
    }
    scr_obj_free_note();
    scr_cyc_free(c);
  } else {
    scr_cyc_released(c);
  }
}

void scr_rethrow(const ScrCaught *c) {
  switch (c->kind) {
  case SCR_EXC_F64: scr_throw_f64(c->f64); break;
  case SCR_EXC_BOOL: scr_throw_bool(c->b); break;
  case SCR_EXC_STR: scr_throw_str(scr_str_retain((ScrStr *)c->payload)); break;
  case SCR_EXC_REF:
    scr_throw_ref(c->retain_fn(c->payload), c->retain_fn, c->release_fn, c->trace_fn);
    break;
  case SCR_EXC_PRIMITIVE_REF:
    scr_throw_primitive_ref(c->retain_fn(c->payload), c->retain_fn, c->release_fn, c->trace_fn);
    break;
  case SCR_EXC_OBJ:
    scr_throw_obj(c->retain_fn(c->payload), c->retain_fn, c->release_fn, c->trace_fn);
    break;
  case SCR_EXC_NONE:
    break; /* unreachable: take() never stores NONE */
  case SCR_EXC_TERMINATE:
  case SCR_EXC_GENRET:
    /* The generator-return sentinel, stashed across an exception-path
     * finally (emitTryCatch): re-raising restores the bare kind — no
     * payload exists. */
    scr_exc_reset();
    scr_exc_kind = c->kind;
    SCR_EXC_RAISED();
    break;
  }
}

/* Explicit resource management's error merge: a SuppressedError whose
 * `error` is the disposal error and whose `suppressed` is the body error.
 * The snapshots wait in this table for the error's dyn view, so programs
 * that never read them link no checked-dynamic code. */
typedef struct ScrSuppressedEntry {
  const void *error_object;
  ScrCaught *error;
  ScrCaught *suppressed;
} ScrSuppressedEntry;
static SCR_TL ScrSuppressedEntry *scr_suppressed_entries = NULL;
static SCR_TL size_t scr_suppressed_len = 0;
static SCR_TL size_t scr_suppressed_cap = 0;

bool scr_exc_suppressed_values(const void *error_object, const ScrCaught **error,
                               const ScrCaught **suppressed) {
  for (size_t i = 0; i < scr_suppressed_len; i++) {
    if (scr_suppressed_entries[i].error_object != error_object) continue;
    *error = scr_suppressed_entries[i].error;
    *suppressed = scr_suppressed_entries[i].suppressed;
    return true;
  }
  return false;
}

void scr_exc_suppressed_forget(const void *error_object) {
  for (size_t i = 0; i < scr_suppressed_len; i++) {
    if (scr_suppressed_entries[i].error_object != error_object) continue;
    ScrSuppressedEntry entry = scr_suppressed_entries[i];
    scr_suppressed_entries[i] = scr_suppressed_entries[--scr_suppressed_len];
    scr_caught_release(entry.error);
    scr_caught_release(entry.suppressed);
    return;
  }
}

/* The collector's teardown: the snapshots are traced edges of the
 * SuppressedError (scr_error.c's scr_suppressed_trace), so the entry leaves
 * the table without releasing them — the collector releases exactly the
 * ones that are dead with the error, and a snapshot an outside reference
 * still holds survives. */
void scr_exc_suppressed_detach(const void *error_object) {
  for (size_t i = 0; i < scr_suppressed_len; i++) {
    if (scr_suppressed_entries[i].error_object != error_object) continue;
    scr_suppressed_entries[i] = scr_suppressed_entries[--scr_suppressed_len];
    return;
  }
}

void scr_exc_keep_first(ScrCaught *first) {
  if (first->kind == SCR_EXC_GENRET) {
    scr_caught_release(first);
    return;
  }
  ScrCaught *dropped = scr_exc_take();
  if (dropped) scr_caught_release(dropped);
  scr_rethrow(first);
  scr_caught_release(first);
}

void scr_exc_suppress(ScrCaught *suppressed) {
  if (suppressed->kind == SCR_EXC_GENRET) {
    /* A generator .return() is a return completion, not a thrown error.
     * A failing disposer replaces it directly. */
    scr_caught_release(suppressed);
    return;
  }
  ScrCaught *error = scr_exc_take();
  if (!error) {
    scr_rethrow(suppressed);
    scr_caught_release(suppressed);
    return;
  }
  static const char text[] = "An error was suppressed during disposal";
  ScrStr *message = scr_str_new(text, sizeof text - 1);
  ScrError *e = scr_error_new(SCR_ERR_SUPPRESSED, message);
  scr_str_release(message);
  if (scr_suppressed_len == scr_suppressed_cap) {
    size_t cap = scr_suppressed_cap ? scr_suppressed_cap * 2 : 4;
    ScrSuppressedEntry *entries = realloc(scr_suppressed_entries, cap * sizeof *entries);
    if (!entries) {
      fputs("scriptc: out of memory\n", stderr);
      abort();
    }
    scr_suppressed_entries = entries;
    scr_suppressed_cap = cap;
  }
  scr_suppressed_entries[scr_suppressed_len++] = (ScrSuppressedEntry){e, error, suppressed};
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

bool scr_caught_instanceof(const ScrCaught *c, size_t pre, size_t post) {
  if (c->kind != SCR_EXC_OBJ) return false;
  /* Every hierarchy class shares the rc+vt prefix; ScrError names it. */
  const ScrVt *vt = ((const ScrError *)c->payload)->vt;
  return pre <= vt->pre && vt->pre <= post;
}

bool scr_caught_is_object(const ScrCaught *c) {
  return c->kind == SCR_EXC_OBJ || c->kind == SCR_EXC_REF;
}

ScrStr *scr_caught_to_string(const ScrCaught *c) {
  switch (c->kind) {
  case SCR_EXC_F64: return scr_f64_to_scrstr(c->f64);
  case SCR_EXC_BOOL: return scr_bool_to_scrstr(c->b);
  case SCR_EXC_STR: return scr_str_retain((ScrStr *)c->payload);
  case SCR_EXC_OBJ:
    /* Error instances stringify by Error.prototype.toString — "name",
     * "name: message", or "Error" for the empty halves. This IS Node's
     * String(e): the stack is a property Node's console printing adds,
     * never part of toString. Non-Error hierarchy objects fall through. */
    if (scr_error_is(c->payload)) {
      return scr_error_to_string((ScrError *)c->payload);
    }
    /* fall through */
  case SCR_EXC_REF:
  case SCR_EXC_PRIMITIVE_REF:
#ifndef SCR_PLAIN_STACK
    if (scr_dyn_consumer_ops_acquire() != NULL && c->retain_fn == scr_dyn_consumer_ops_acquire()->retain_v)
      return scr_dyn_string_constructor(c->payload);
#endif
    /* Object.prototype.toString — exact for thrown class instances
     * without a toString override; thrown closures and union boxes print
     * this too where Node would vary. Thrown records and arrays arrive as
     * checked-dynamic values (above). */
    return scr_str_new("[object Object]", 15);
  case SCR_EXC_NONE:
  case SCR_EXC_TERMINATE:
  case SCR_EXC_GENRET: /* unreachable: take() never stores NONE/the sentinel */
    break;
  }
  return scr_str_new("", 0);
}

#ifdef SCR_LIB
/* An exception that escaped user code into a generated entry wrapper: the
 * host contract is that declared entries do not throw, so an escape is a
 * contract-shaped failure exactly like a trap. Render the same "Uncaught
 * ..." first line the executable epilogue prints (scr_exc_print_uncaught's
 * arms, buffer-writing), release the payload, and route the text through
 * the trap funnel — one failure channel at the boundary. The funnel
 * (scr_library.c) assembles the rendered line into the structured
 * trap-teaching form (code SC4013, the trapping entry's symbol) before
 * delivery; only the 0x01-led verbatim path below bypasses assembly. */
void scr_library_check_exc(void) {
  if (!scr_exc_pending()) return;
  static SCR_TL char buf[1024]; /* the message is copied out before the payload dies */
  /* The ratified verbatim rule: a thrown message that ALREADY begins with
   * the structured trap-teaching marker (0x01) is delivered exactly as
   * authored — no "Uncaught " prefix, no added newline — which is how a
   * facade-authored structured teaching rides the throw channel through to
   * the sink. Both throw idioms qualify: a thrown string, and an Error
   * whose .message starts with the marker. Everything else keeps the
   * baseline "Uncaught ..." shape below, whose first byte is printable —
   * the guarantee the marker's unambiguity rests on. */
  const ScrStr *marked = NULL;
  if (scr_exc_kind == SCR_EXC_STR) {
    marked = (const ScrStr *)scr_exc_payload;
  } else if (scr_exc_kind == SCR_EXC_OBJ && scr_error_is(scr_exc_payload)) {
    marked = ((const ScrError *)scr_exc_payload)->message;
  }
  if (marked != NULL && marked->len > 0 && (uint8_t)marked->data[0] == 0x01) {
    size_t take = marked->len > sizeof buf ? sizeof buf : marked->len;
    memcpy(buf, marked->data, take);
    scr_exc_reset(); /* the payload is released before the funnel poisons */
    scr_trap_len(buf, take);
  }
  size_t n = 0;
  const char prefix[] = "Uncaught ";
  memcpy(buf, prefix, sizeof prefix - 1);
  n = sizeof prefix - 1;
  const size_t cap = sizeof buf - 2; /* room for '\n' + NUL */
  switch (scr_exc_kind) {
  case SCR_EXC_F64:
    n += scr_f64_to_str(scr_exc_f64, buf + n);
    break;
  case SCR_EXC_BOOL: {
    const char *b = scr_exc_bool ? "true" : "false";
    size_t bl = strlen(b);
    memcpy(buf + n, b, bl);
    n += bl;
    break;
  }
  case SCR_EXC_STR: {
    const ScrStr *s = (const ScrStr *)scr_exc_payload;
    size_t take = s->len > cap - n ? cap - n : s->len;
    memcpy(buf + n, s->data, take);
    n += take;
    break;
  }
  case SCR_EXC_OBJ:
    if (scr_error_is(scr_exc_payload)) {
      ScrStr *s = scr_error_to_string((ScrError *)scr_exc_payload);
      size_t take = s->len > cap - n ? cap - n : s->len;
      memcpy(buf + n, s->data, take);
      n += take;
      scr_str_release(s);
      break;
    }
    /* fall through: non-Error hierarchy objects render like other refs */
  case SCR_EXC_REF:
  case SCR_EXC_PRIMITIVE_REF: {
    const char obj[] = "[object]";
    memcpy(buf + n, obj, sizeof obj - 1);
    n += sizeof obj - 1;
    break;
  }
  case SCR_EXC_NONE:
  case SCR_EXC_GENRET: { /* unreachable through the pending() gate */
    const char none[] = "(no exception)";
    memcpy(buf + n, none, sizeof none - 1);
    n += sizeof none - 1;
    break;
  }
  }
  buf[n++] = '\n';
  buf[n] = '\0';
  scr_exc_reset(); /* the payload is released before the funnel poisons */
  scr_trap(buf);
}
#endif /* SCR_LIB */

void scr_throw_f64(double v) {
  scr_exc_reset();
  scr_exc_kind = SCR_EXC_F64;
  scr_exc_f64 = v;
  SCR_EXC_RAISED();
}

void scr_throw_bool(bool v) {
  scr_exc_reset();
  scr_exc_kind = SCR_EXC_BOOL;
  scr_exc_bool = v;
  SCR_EXC_RAISED();
}

void scr_throw_str(ScrStr *v) {
  scr_exc_reset();
  scr_exc_kind = SCR_EXC_STR;
  scr_exc_payload = v; /* ownership moves in */
  SCR_EXC_RAISED();
}

void scr_throw_ref(void *v, void *(*retain)(void *), void (*release)(void *),
                    ScrTraceFn trace) {
  scr_exc_reset();
  scr_exc_kind = SCR_EXC_REF;
  scr_exc_payload = v; /* ownership moves in */
  scr_exc_retain_fn = retain;
  scr_exc_release_fn = release;
  scr_exc_trace_fn = trace;
  SCR_EXC_RAISED();
}

void scr_throw_primitive_ref(void *v, void *(*retain)(void *), void (*release)(void *),
                             ScrTraceFn trace) {
  scr_throw_ref(v, retain, release, trace);
  scr_exc_kind = SCR_EXC_PRIMITIVE_REF;
}

void scr_throw_ref_classified(void *v, void *(*retain)(void *), void (*release)(void *),
                              ScrTraceFn trace, bool object) {
  scr_throw_ref(v, retain, release, trace);
  if (!object) scr_exc_kind = SCR_EXC_PRIMITIVE_REF;
}

void scr_throw_obj(void *v, void *(*retain)(void *), void (*release)(void *),
                    ScrTraceFn trace) {
  scr_throw_ref(v, retain, release, trace);
  scr_exc_kind = SCR_EXC_OBJ;
}

/* The abnormal-exit code hint: main returns 1 after an uncaught throw or
 * a reported unhandled rejection, and the process 'exit' listeners (the
 * events unit's atexit, when linked) must see that code, like Node's.
 * Lives HERE so the unit is self-contained (the reporters below and in
 * scr_async.c both note it; scr_events.c reads it). */
static SCR_TL int scr_exit_code_hint = 0;
void scr_exit_code_note(int code) { scr_exit_code_hint = code; }
int scr_exit_code_hint_get(void) { return scr_exit_code_hint; }

SCR_TL int (*scr_uncaught_exception_hook)(bool from_promise) = NULL;
static SCR_TL bool scr_uncaught_handler_failed = false;

bool scr_exc_handle_uncaught(bool from_promise) {
#ifdef SCR_WORKERS
  /* Checkpoint, not just test: the unwind that brought control here may
   * have been a stop request the cell does not show yet. */
  if (scr_context_checkpoint()) return false;
#endif
  if (!scr_exc_pending()) return true;
  if (!scr_uncaught_exception_hook || scr_uncaught_handler_failed) return false;
  int result = scr_uncaught_exception_hook(from_promise);
  if (result < 0) scr_uncaught_handler_failed = true;
  return result > 0;
}

static bool scr_uncaught_print_dyn_primitive(const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_STR:
    fwrite(d->v.str->data, 1, d->v.str->len, stderr);
    return true;
  case SCR_DYN_NUM: {
    char buf[32];
    size_t len = scr_f64_to_str(d->v.num, buf);
    fwrite(buf, 1, len, stderr);
    return true;
  }
  case SCR_DYN_BOOL:
    fputs(d->v.b ? "true" : "false", stderr);
    return true;
  case SCR_DYN_NULL:
    fputs("null", stderr);
    return true;
  case SCR_DYN_UNDEF:
    fputs("undefined", stderr);
    return true;
  default:
    return false;
  }
}

/* An SC diagnostic code ("SC" and four digits) that `text` does not
 * already name as "[SCnnnn". */
static bool scr_uncaught_unnamed_sc_code(const ScrStr *code, const ScrStr *text) {
  if (code == NULL || code->len != 6 || code->data[0] != 'S' || code->data[1] != 'C') return false;
  for (size_t i = 2; i < 6; i++)
    if (code->data[i] < '0' || code->data[i] > '9') return false;
  for (size_t i = 0; i + 7 <= text->len; i++)
    if (text->data[i] == '[' && memcmp(text->data + i + 1, code->data, 6) == 0) return false;
  return true;
}

void scr_exc_print_uncaught(void) {
#ifdef SCR_WORKERS
  if (scr_context_checkpoint()) { scr_exc_clear(); return; }
  if (scr_context_report_error) {
    scr_exit_code_note(scr_uncaught_handler_failed ? 7 : 1);
    scr_context_report_error();
    return;
  }
#endif
  scr_exit_code_note(scr_uncaught_handler_failed ? 7 : 1);
  /* Settle stdout before the stderr line when both share an fd: the
   * runtime's own fragments, and — in a --stdout-buffering build — the
   * JavaScript-visible bytes it buffers. */
  scr_stdout_settle();
  fflush(stdout);
  /* An error thrown by Node island code: Node's own report (the throw
   * site's source line, the stack, the Node.js version). The island units
   * install the table; it is NULL in a program without them. */
  if (scr_ni_dyn_ops != NULL && scr_exc_kind == SCR_EXC_OBJ && scr_error_is(scr_exc_payload) &&
      scr_ni_dyn_ops->report_uncaught((ScrError *)scr_exc_payload)) {
    scr_exc_reset(); /* the payload counts as live until released */
    scr_exc_cell_changed();
    return;
  }
  fputs("Uncaught ", stderr);
  switch (scr_exc_kind) {
  case SCR_EXC_F64: {
    char buf[32];
    size_t len = scr_f64_to_str(scr_exc_f64, buf);
    fwrite(buf, 1, len, stderr);
    break;
  }
  case SCR_EXC_BOOL:
    fputs(scr_exc_bool ? "true" : "false", stderr);
    break;
  case SCR_EXC_STR: {
    const ScrStr *s = (const ScrStr *)scr_exc_payload;
    fwrite(s->data, 1, s->len, stderr);
    break;
  }
  case SCR_EXC_OBJ:
    /* Error instances (builtin or user subclass) render like Node's first
     * line: "name: message" (toString rules for the empty halves). Node
     * appends a stack trace; scriptc appends the frames the error captured
     * when it was created, which only builds that keep source frames have
     * (the compiler's observesStacks). */
    if (scr_error_is(scr_exc_payload)) {
      const ScrError *error = (const ScrError *)scr_exc_payload;
      ScrStr *s = scr_error_to_string((ScrError *)scr_exc_payload);
      fwrite(s->data, 1, s->len, stderr);
      /* A runtime refusal carries its scriptc diagnostic code on `code`;
       * name it unless the message already does, as deferred compile-time
       * refusals' "[SC1090 at file:line]" suffix does. */
      if (scr_uncaught_unnamed_sc_code(error->code, s))
        fprintf(stderr, " [%.*s]", (int)error->code->len, error->code->data);
      scr_str_release(s);
      scr_error_report_frames(error);
      break;
    }
    /* fall through: non-Error hierarchy objects render like other refs */
  case SCR_EXC_REF:
  case SCR_EXC_PRIMITIVE_REF:
    /* A checked-dynamic value (`throw v` with v: unknown) prints its
     * primitive the way Node's uncaught report does — a string's own
     * text, numbers/booleans/null/undefined by their names. */
#ifndef SCR_PLAIN_STACK
    if (scr_dyn_consumer_ops_acquire() != NULL && scr_exc_release_fn == scr_dyn_consumer_ops_acquire()->release_v &&
        scr_exc_payload != NULL &&
        scr_uncaught_print_dyn_primitive((const ScrDyn *)scr_exc_payload))
      break;
#endif
    fputs("[object]", stderr);
    break;
  case SCR_EXC_NONE: /* main only calls this when pending */
  case SCR_EXC_GENRET: /* unreachable: the trampoline consumes the sentinel */
  case SCR_EXC_TERMINATE:
    fputs("(no exception)", stderr);
    break;
  }
  fputc('\n', stderr);
  scr_exc_reset(); /* the payload counts as live until released */
  scr_exc_cell_changed();
}

#ifndef SCR_LIB
/* The uncaught settlement of a hosted callback (scr_ffi_queue.c's
 * scr_ffi_callback_settle): an escaped exception goes to the runtime's
 * uncaught machinery; unhandled, it ends the process like main's uncaught
 * path (report, exit listeners, the noted code). Returns whether an
 * exception was pending (it is then reported, or was delivered to an
 * uncaughtException handler). The async unit's loop callbacks call it too.
 * It lives in this always-linked unit: an FFI program need not link the
 * async/event units, and a library settle is the trap funnel's instead
 * (scr_ffi_callback_settle's SCR_LIB arm). */
bool scr_exc_settle_hosted(void) {
  if (!scr_exc_pending()) return false;
  if (scr_exc_handle_uncaught(false)) return true;
  scr_exc_print_uncaught();
  scr_process_exit((double)scr_exit_code_hint_get());
  return true; /* scr_process_exit does not return */
}
#endif
