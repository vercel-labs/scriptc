/* scriptc runtime — console (scr_console.c). Included by scr_runtime.h, which
 * says where new declarations go. */
#ifndef SCR_CONSOLE_H
#define SCR_CONSOLE_H

#include "scr_http2.h"

/* ── console ──────────────────────────────────────────────────────────── */

/* Build-time stdout policy (`--stdout-buffering`): the program object defines
 * scr_stdout_buffering = 1, overriding the runtime's weak 0. When it is set
 * and fd 1 is not a terminal, JavaScript-visible stdout bytes stay in the
 * runtime's buffer until the buffer fills or the runtime settles them at an
 * observable boundary — a stderr write, the event loop's sleep, a blocking
 * stdin read, process.kill, process.exit, an uncaught exception, or exit. */
extern const unsigned char scr_stdout_buffering;
/* Submit buffered JavaScript-visible stdout. A no-op when the build did not
 * opt in or stdout is a terminal. */
void scr_stdout_settle(void);

enum {
  SCR_ARG_F64,  /* a number argument: inspect rendering (-0 prints "-0") */
  SCR_ARG_STR,  /* a string, verbatim */
  SCR_ARG_BOOL, /* true / false */
  SCR_ARG_NUM,  /* a number inside a string concatenation: String() rendering
                 * (-0 prints "0") — scr_console_*_parts only */
  SCR_ARG_KIND = 0xff,
  SCR_ARG_GLUE = 0x100, /* flag: this part continues the previous argument
                         * (no separating space) — scr_console_*_parts only */
};

typedef struct {
  int tag; /* SCR_ARG_KIND bits, optionally | SCR_ARG_GLUE */
  union {
    double f;
    ScrStr *s;
    bool b;
  } v;
} ScrLogArg;

/* Space-joined args + '\n', submitted before return. Borrows string args. */
void scr_console_log(size_t n, const ScrLogArg *args);
/* One whole line on fd 1 (log) or fd 2 (error), inspected and formatted the
 * way console.log/console.error format a lone string argument: the emitted
 * `console.log(<string>)` form, which skips the argument vector. Borrows. */
void scr_console_log_str(ScrStr *s);
void scr_console_error_str(ScrStr *s);
/* The global console output member's diagnostics channel: publishes the
 * call's own argument array (spreads already expanded) on console.<member>
 * (0 log, 1 info, 2 debug, 3 warn, 4 error) when it has subscribers, before
 * the line is written. The diagnostics_channel unit supplies the publisher
 * through a weak slot; a program that never imports it pays one null check. */
void scr_console_publish_args(double member, ScrDyn *args);
/* The diagnostics_channel unit installs its console publisher here the first
 * time it creates a channel: a program that never imports
 * diagnostics_channel has no subscribers and keeps the null check. */
void scr_console_set_channel_publisher(void (*publisher)(double member, ScrDyn *args));
/* Whether console.<member> (0 log .. 4 error) has a subscriber. False when
 * the diagnostics_channel unit never installed its probe. */
bool scr_console_channel_active(double member);
void scr_console_set_channel_active(bool (*active)(double member));
/* A private copy of a console argument pack, each element retained: a
 * channel subscriber can mutate the published array from a formatted
 * value's hook while the line is formatted. */
ScrDyn *scr_console_snapshot_pack(ScrDyn *pack);
/* The stderr twin (console.error AND console.warn — one stream in Node):
 * identical formatting, with stdout settled first so merged (2>&1) output
 * keeps source order. */
void scr_console_error(size_t n, const ScrLogArg *args);
/* The same lines where the compiler passed a string-concatenation argument
 * (template literal, `"a" + n`) as its parts — glued with SCR_ARG_GLUE and
 * numbers as SCR_ARG_NUM — so the joined string is never materialized.
 * Separate entry points: programs using these tags cannot link against a
 * runtime that does not understand them. */
void scr_console_log_parts(size_t n, const ScrLogArg *args);
void scr_console_error_parts(size_t n, const ScrLogArg *args);
/* console.trace: "Trace" (then ": " and the formatted arguments) on stderr
 * followed by the frames the call captured. The frames are scriptc's own
 * function and file text (SEMANTICS.md divergence 11), as an uncaught
 * Error's report has them; the line before them is Node's. Borrows. */
void scr_console_trace(size_t n, const ScrLogArg *args);
void scr_console_trace_parts(size_t n, const ScrLogArg *args);
/* A Console instance's line on fd 1 or 2, without the global console's
 * group indentation, under the instance's ignoreErrors. */
void scr_console_write_fd(int fd, size_t n, const ScrLogArg *args, bool ignore_errors);
/* The global console's line rewrite while a group is open (scr_console.c;
 * installed by scr_console_group): the indented heap copy of a rendered
 * line, its length in *used. */
extern SCR_TL char *(*scr_console_indenter)(const char *line, size_t *used);

/* The global console's remaining members (scr_console_native.c). Arguments
 * are borrowed; string results are +1. */
ScrStr *scr_console_label(ScrDyn *label);
void scr_console_count(ScrStr *label);
ScrStr *scr_console_count_reset(ScrDyn *label);
ScrStr *scr_console_time(ScrStr *label);
ScrStr *scr_console_time_end(ScrStr *label);
ScrStr *scr_console_time_log(ScrStr *label);
void scr_console_group(double delta);

/* The same members on a Console instance: the instance owns its counters,
 * timers and group indentation, and every line goes to the instance's own
 * stdout/stderr target (kWriteToConsole). count prints "label: n";
 * countReset answers the warning text for an unknown (or non-string) label,
 * "" otherwise; time answers the duplicate-label warning text or "";
 * timeEnd/timeLog answer the formatted elapsed time, or "" for an unknown
 * label. group adds (+1) or removes (-1) one indentation step of the
 * instance's groupIndentationWidth. clear writes the cursor-home and
 * erase-down sequences when the instance's stdout is a terminal. table
 * renders and prints Node's table for a dyn value whose cells the instance's
 * stdout receives. trace prints "Trace[: text]" and the captured frames to
 * the instance's stderr. An argument that is not a Console instance throws
 * the "no lowering" boundary like the other instance entries. */
void scr_console_inst_count(ScrDyn *console, ScrStr *label);
ScrStr *scr_console_inst_count_reset(ScrDyn *console, ScrDyn *label);
ScrStr *scr_console_inst_time(ScrDyn *console, ScrStr *label);
ScrStr *scr_console_inst_time_end(ScrDyn *console, ScrStr *label);
ScrStr *scr_console_inst_time_log(ScrDyn *console, ScrStr *label);
void scr_console_inst_group(ScrDyn *console, double delta);
void scr_console_inst_clear(ScrDyn *console);
void scr_console_inst_table(ScrDyn *console, ScrDyn *data, ScrDyn *properties);
void scr_console_inst_trace(ScrDyn *console, ScrStr *text);
void scr_console_clear(void);
void scr_console_table(ScrDyn *data, ScrDyn *properties);
ScrStr *scr_console_dir_dyn(ScrDyn *value, double depth);
ScrStr *scr_console_dir_hidden(ScrDyn *value, double depth);
/* console.table's cell rendering (scr_inspect.c): Node's _inspect — depth
 * 0 (-1 for objects that are not arrays and hold more than two enumerable
 * keys), maxArrayLength 3, breakLength Infinity, then the console's own
 * inspectOptions and colorMode answer. +1, or NULL with the exception
 * pending. */
ScrStr *scr_insp_table_cell(ScrDyn *value, ScrDyn *inspect_options, int colors_mode);
/* Node's getStringWidth over UTF-8 text (the non-ICU tables). */
size_t scr_insp_display_width(const char *data, size_t len);
/* process.emitWarning(message) with the default Warning type, emitted on
 * the next tick like Node's; an empty message emits nothing
 * (scr_async_dyn.c). Borrows. */
void scr_process_emit_warning_text(ScrStr *message);

bool scr_fetch_web_is(const ScrDyn *value, const ScrStr *name);
bool scr_fetch_stream_is(const ScrDyn *value);

#endif /* SCR_CONSOLE_H */
