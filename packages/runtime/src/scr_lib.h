/* scriptc runtime — the standard library: process, modules, performance
 * timing and node:fs (scr_lib.c). Included by scr_runtime.h, which says where
 * new declarations go. */
#ifndef SCR_LIB_H
#define SCR_LIB_H

#include <stdio.h> /* FILE in scr_fs_fopen */

#include "scr_exception.h"

typedef struct ScrBigInt ScrBigInt;

/* ── standard library: process + node:fs (scr_lib.c) ─────────────────
 * Called once at the top of main, right after scr_init: stashes argc/argv
 * (the interned process.argv array is built lazily on first read) and
 * registers an atexit cleanup that releases the library's interned values
 * BEFORE the RC audit runs (atexit is LIFO; scr_init registered the audit
 * earlier). scriptc argv shape: ["scriptc", argv[0], argv[1], ...] so
 * positions and length line up with Node's [node-path, script-path, ...args]
 * — the argv[0]/argv[1] VALUES diverge (see SEMANTICS.md).
 */
void scr_lib_init(int argc, char **argv);

/* +1 on the ONE interned argv array (identity and mutation semantics match
 * Node's stable process.argv). */
ScrArr *scr_process_argv(void);

/* CommonJS module graph introspection. Module values are process-lifetime
 * numeric handles into a registry populated by the generated program before
 * its entry initializer runs. Metadata arguments are borrowed; getters return
 * owned (+1) strings/arrays. Negative parent handles distinguish null (-1)
 * from undefined (-2); a cache miss is -1. */
void scr_module_registry_init(double count);
void scr_module_define(double module_id, ScrStr *filename, ScrStr *id,
                       ScrStr *path, ScrArr *paths, bool is_main);
void scr_module_enter(double module_id);
void scr_module_link(double parent_id, double child_id);
void scr_module_finish(double module_id);
void scr_module_fail(double module_id);
ScrStr *scr_module_filename(double module_id);
ScrStr *scr_module_id(double module_id);
ScrStr *scr_module_path(double module_id);
ScrArr *scr_module_paths(double module_id);
ScrArr *scr_module_children(double module_id);
/* The checked-dynamic Module object for a record, one per record (+1), and
 * its children as a fresh checked-dynamic array (+1). */
/** require.extensions / Module._extensions, one shared table per thread
 * (+1): the three handlers as function values, the object null-prototype. */
ScrDyn *scr_module_extensions(void);
ScrDyn *scr_module_dyn_object(double module_id);
ScrDyn *scr_module_dyn_children(double module_id);
/* module.parent as a checked-dynamic value (+1): null, undefined or the
 * parent's view, per the registry's absent markers. */
ScrDyn *scr_module_dyn_parent(double module_id);
/* A handle as its view, absent markers as undefined (+1). */
ScrDyn *scr_module_dyn_object_or_absent(double module_id);
/* The same for a checked-dynamic handle value (+1). */
ScrDyn *scr_module_dyn_of_value(ScrDyn *value);
/* The compiled prologue stores a module's exports value for that view. */
void scr_module_set_exports_dyn(double module_id, ScrDyn *value);
double scr_module_parent(double module_id);
bool scr_module_loaded(double module_id);
double scr_module_cache_get(ScrStr *filename);
bool scr_module_cache_has(ScrStr *filename);
ScrArr *scr_module_cache_keys(void);
/* require.cache as a value: the one cache object, shared with Module._cache. */
ScrDyn *scr_module_cache_object(void);
/* The one-time stripTypeScriptTypes experimental warning. */
void scr_module_strip_types_warning(void);

int scr_lib_arg_count(void);
const char *scr_lib_arg(int i);
/* Takes a leading `flag` argument out of process.argv, as Node keeps its
 * runtime flags out of it, and reports it in process.execArgv. Called
 * right after scr_lib_init, before process.argv is first read. True when
 * the flag was there. */
bool scr_lib_take_flag(const char *flag);
/* Takes a leading `name=value` argument out of process.argv the same way,
 * with *value (when not NULL) naming the text after the '='. True when the
 * option was there. */
bool scr_lib_take_flag_value(const char *name, const char **value);
/* process.execArgv: the flags scr_lib_take_flag* took, in order, or [] (+1,
 * fresh). */
ScrArr *scr_process_exec_argv(void);
/* process.allowedNodeEnvironmentFlags: one interned set of the option
 * names the compatibility target accepts in NODE_OPTIONS (+1 per read). */
ScrMap *scr_process_allowed_env_flags(void);
/* Private self-reexec marker parsed and removed from process.argv by
 * scr_lib_init. False in an ordinary parent invocation. */
bool scr_lib_fork_info(double *target, uintptr_t *read_handle,
                       uintptr_t *write_handle);
/* True only for a child_process call whose command and first argument both
 * resolve to this executable — Node's process.execPath/process.argv[1]
 * self-reexec shape. Child argv builders collapse that known script marker;
 * direct startup never filters user arguments. */
bool scr_lib_should_collapse_reexec_arg(ScrStr *cmd, ScrArr *args);
ScrStr *scr_process_platform(void); /* +1 interned ("darwin", "linux", ...) */
/* Whether OpenSSL, as Node 24 links it, names a digest `name` (its names,
 * aliases and object identifiers, case-insensitively). */
bool scr_digest_known(const char *name, size_t len);
/* SHA-1 over `data` (the RFC 6455 Sec-WebSocket-Accept hash): writes the
 * digest into `out` and answers its length, 20. */
size_t scr_sha1_digest(const unsigned char *data, size_t len, unsigned char out[32]);
ScrStr *scr_process_cwd(void);      /* +1 fresh (getcwd) */

/* Adds (or removes) a 'resize' listener on the process output stream of
 * `fd` (1 or 2). The runtime's own terminal-interface refresh listener
 * joins the program's listeners in the same order. */
void scr_stdio_resize_listen(double fd, ScrDyn *listener, bool remove);
bool scr_stdio_write(int fd, const void *data, size_t len);
bool scr_stdio_write_str(int fd, const ScrStr *s);
int scr_stdio_write_raw(int fd, const void *data, size_t len);
/* process.stdout/stderr.write(text) at an untyped call site: the write
 * method's one-string form, calling a replaced write and otherwise writing
 * the UTF-8 of `data` (borrowed). +1 true, or false after a failed write
 * queued the stream's error event. */
ScrDyn *scr_stdio_write_str_dyn(double fd, const ScrStr *data);
/* `flags` describes the chunk a patched write receives: SCR_STDIO_HOOK_WIDE
 * marks string bytes that may hold lone surrogates (they become U+FFFD when
 * they reach the stream itself), SCR_STDIO_HOOK_CONSOLE a console line
 * (Node's console passes its error handler as the second argument), and
 * SCR_STDIO_HOOK_BYTES a byte chunk (the replacement receives a Buffer). */
enum { SCR_STDIO_HOOK_WIDE = 1, SCR_STDIO_HOOK_CONSOLE = 2, SCR_STDIO_HOOK_BYTES = 4 };
extern SCR_TL bool (*scr_stdio_write_hook)(int fd, const void *data, size_t len, int flags);
/* A string chunk given as bytes (UTF-8, no lone surrogates): what
 * scr_stdio_write was for callers that write text. */
bool scr_stdio_write_text(int fd, const void *data, size_t len);
/* A worker created with the stdout or stderr option: answers true when it
 * took the bytes for fd 1 or 2 instead of the process descriptor. */
extern SCR_TL bool (*scr_stdio_capture)(int fd, const void *data, size_t len);
/* A worker created with the stdin option: process.stdin reads the chunks
 * the parent writes to worker.stdin instead of fd 0. The worker's event
 * dispatch queues them (scr_stdin_fed_push; NULL ends the input) and the
 * stdin service takes them (+1, or NULL with *ended set once the input
 * ended). scr_stdin_fed_attach (the worker unit) starts that dispatch
 * when process.stdin is first used; scr_stdin_fed_waiting (the events
 * unit) says whether process.stdin still wants data, which keeps the
 * worker's loop waiting on its mailbox. */
extern SCR_TL bool scr_stdin_fed;
extern SCR_TL void (*scr_stdin_fed_attach)(void);
extern SCR_TL bool (*scr_stdin_fed_waiting)(void);
void scr_stdin_fed_push(struct ScrBytes *chunk /* moves; NULL ends the input */);
struct ScrBytes *scr_stdin_fed_take(bool *ended);
void scr_stdin_fed_clear(void);
/* process.stdout/.stderr .write — raw bytes (no newline or formatting; data
 * borrowed), promptly visible and ordered with console output. Constantly
 * true (the synchronous runtime never queues backpressure). */
bool scr_process_stdout_write(const ScrStr *data);
bool scr_process_stderr_write(const ScrStr *data);
/* The first-class WritableStream write: fd is the stream value itself
 * (1 = stdout, 2 = stderr — process.stdout/stderr reads mint it). */
bool scr_proc_stream_write(double fd, const ScrStr *data);
/* getenv(3) behind process.env.<NAME>: +1 fresh string when the variable is
 * set, NULL when absent. The compiler wraps the result into the interned
 * `string | undefined` union type-directedly (the runtime knows no tags);
 * the name is borrowed. Never throws. */
ScrStr *scr_env_get(const ScrStr *name);
/* setenv(3) behind process.env.NAME = v: later env reads and spawned
 * children observe the write, like Node. Both borrowed. Never throws. */
void scr_env_set(const ScrStr *name, const ScrStr *value);
void scr_env_unset(const ScrStr *name); /* delete process.env.NAME */
/* The checked-dynamic env accessors (process.env[key], process.env[KEY] =
 * value, delete process.env[key]): Node's env object converts a string
 * key with ToString (symbol keys are ignored by get/delete and throw from
 * set) and every stored value with ToString. */
ScrStr *scr_env_get_dyn(const ScrDyn *key);
void scr_env_set_dyn(const ScrStr *name, const ScrDyn *value);
void scr_env_set_key_dyn(const ScrDyn *key, const ScrDyn *value);
void scr_env_unset_dyn(const ScrDyn *key);
/* The process environment's value for one UTF-8, NUL-terminated name, copied:
 * +1 for the caller to free, NULL when the variable is absent. The Win32
 * environment on Windows, getenv(3) elsewhere, so a worker that shares the
 * process environment reads what either thread wrote. Never throws. */
char *scr_env_process_copy(const char *name);
/* NODE_DEBUG as the process started (NULL when unset), for util.debuglog. */
const char *scr_node_debug_initial(void);
/* The whole environment as alternating [k, v, k, v, ...] strings in
 * environ order — the compiler's process.env snapshot builds its record
 * from this. +1 fresh array. Never throws. */
ScrArr *scr_env_pairs(void);
/* getpid(2) / getuid(2) — POSIX-only target, always answer. */
double scr_process_pid(void);
double scr_process_getuid(void);
double scr_process_getgid(void);
/* process.execPath: the running binary's own resolved absolute path
 * (_NSGetExecutablePath/readlink(/proc/self/exe) + realpath), interned on
 * first read; +1 per read. Node's value is the node executable's path —
 * SEMANTICS.md divergence 12 documents the difference. */
ScrStr *scr_process_exec_path(void);
/* process.arch: the binary's OWN architecture ("arm64", "x64") — Node's
 * answer for its own build on the same machine. +1 interned. */
ScrStr *scr_process_arch(void);
/* process.config (frozen, one per process; +1). */
ScrDyn *scr_process_config(void);
/* process.versions.node: the runtime's Node COMPATIBILITY TARGET — no
 * Node exists under a compiled binary, so this reports the version whose
 * semantics the runtime implements (SEMANTICS.md divergence 60). +1
 * interned. */
ScrStr *scr_process_versions_node(void);
ScrStr *scr_process_versions_openssl(void);
/* Stable native version dictionary (+1); node/openssl are compatibility
 * targets, matching the scalar getters above. */
ScrDyn *scr_process_versions(void);
/* process.kill with Node's exact semantics: int32 pid validation (the
 * ERR_INVALID_ARG_TYPE TypeError text), Node's signal-name table for the
 * named form (unknown names throw the ERR_UNKNOWN_SIGNAL TypeError),
 * signal 0 probes, kill(2) failure throws Node's `kill ESRCH`/`kill
 * EPERM` Error. Both return Node's constant true; the signal string is
 * borrowed. */
bool scr_process_kill(double pid, double signum);
bool scr_process_kill_named(double pid, const ScrStr *signal);
/* The checked-dynamic argument forms: Node's `pid != (pid | 0)` loose gate
 * and `sig === (sig | 0)` / `constants[sig]` signal resolution. */
bool scr_process_kill_sig_dyn(double pid, const ScrDyn *signal);
bool scr_process_kill_dyn(const ScrDyn *pid, const ScrDyn *signal);
/* fflush stdout, then _Exit((int)code): no atexit handlers run — the RC
 * audit is deliberately skipped (exiting mid-program leaves live values). */
void scr_process_exit(double code);
/* process.abort(): flush the program's output, then terminate by SIGABRT.
 * Node's stack-trace dump is not reproduced (it names Node's addresses). */
void scr_process_abort(void);
/* process.exit(value): the exitCode setter's conversion first (null and
 * undefined clear the code, a numeric string is Number()'d, anything else
 * that is not an integer number throws its validation error), then the
 * same exit sequence. */
void scr_process_exit_dyn(const ScrDyn *code);
/* Nonzero hands the address-space teardown after scr_process_exit to a
 * helper process (Linux, `--detached-exit`). scr_lib.c defines a weak 0;
 * the program object of such an executable defines it as 1. */
extern const unsigned char scr_detached_exit;
/* The heap census writer of a program built with SCRIPTC_HEAP_CENSUS
 * (heap-census.ts): that program's object defines it, and scr_lib.c calls
 * it at exit through a weak reference (programs on Linux only). */
void scr_census_write(void);
void scr_process_set_exit_code(double code);
double scr_process_exit_code_or_zero(void);
/* The writer and the presence test of programs that read process.exitCode:
 * the code reads undefined until an assignment (or a nonzero exit status
 * the runtime chose, such as an uncaught exception's 1). */
void scr_process_set_exit_code_tracked(double code);
/* The checked-dynamic exitCode write (Node's setter conversion:
 * null/undefined clear, a numeric string is Number()'d, everything else
 * must be an integer number in the safe range). */
void scr_process_set_exit_code_dyn(const ScrDyn *code);
void scr_process_set_exit_code_dyn_tracked(const ScrDyn *code);
bool scr_process_has_exit_code(void);
/* process._exiting: true once the exit sequence began (process.exit or
 * the exit-listener runner set the flag). Never throws. */
extern SCR_TL bool scr_process_in_exit;
bool scr_process_exiting(void);
/* umask(2): mask < 0 reads without setting; otherwise sets and answers
 * the previous mask. Never throws. */
double scr_process_umask(double mask);
/* process.umask(mask)'s parseFileMode gate (validateUint32, with Node's
 * ERR_OUT_OF_RANGE texts), and its checked-dynamic form (undefined reads;
 * null is rejected as undefined; an octal string is parseInt(., 8)). */
double scr_process_umask_chk(double mask);
double scr_process_umask_dyn(const ScrDyn *mask);
/* The process introspection statics (scr_lib.c; Node's units). uptime:
 * fractional seconds since the binary's load-time anchor. The CPU clocks
 * answer microseconds; the *_diff forms subtract a prior sample, and
 * scr_cpu_prev_validate throws Node's ERR_INVALID_ARG_VALUE RangeError
 * (user first, then system) for negative/non-finite prev fields.
 * rusage(idx) answers one resourceUsage() field by canonical index.
 * available/constrained memory are libuv's numbers (0 where the platform
 * has no answer). scr_active_resources (scr_async.c) walks the loop's
 * own bookkeeping — 'Timeout'/'Immediate' strings, +1. */
double scr_process_uptime(void);
/* perf_hooks performance.now(): fractional ms since process start (the
 * uptime anchor — Node's timeOrigin for a compiled program). */
double scr_perf_now(void);
/* perf_hooks event-loop metrics (scr_perf_loop.c). loop_mark records the
 * loop's start (the emitted main calls it before the loop runs, only in
 * programs that read the metric); loop_start answers it (0 before) and
 * idle_time the idle ms since. The eld_* family is monitorEventLoopDelay's
 * IntervalHistogram over a handle; eld_percentile expects 0 < p <= 100; eld_stat which: 0 min, 1 max, 2 mean, 3 stddev,
 * 4 count, 5 exceeds. */
void scr_perf_loop_mark(void);
/* Marks the loop's end for a program that never runs the loop (synchronous):
 * the emitted main calls it just before the exit listeners. */
void scr_perf_loop_end(void);
/* The loop's event-loop metrics hook (scr_async.c): `turn` runs once per loop
 * turn, `exit` once when the loop stops. scr_perf_loop_mark installs them in
 * programs that read the metrics; otherwise both stay NULL and the loop is
 * byte-identical. */
void scr_loop_set_metrics_hooks(void (*turn)(void), void (*exit)(void));
double scr_perf_loop_start(void);
double scr_perf_node_loop_start(void);
double scr_perf_loop_exit(void);
double scr_perf_loop_count(void);
double scr_perf_idle_time(void);
/* Histogram handles are refcounted checked-dynamic runtime objects (the
 * release frees the buckets), shared by monitorEventLoopDelay and
 * createHistogram, so a Histogram-typed value can be either. */
ScrDyn *scr_eld_new(double resolution);
bool scr_eld_enable(ScrDyn *handle);
bool scr_eld_disable(ScrDyn *handle);
void scr_eld_reset(ScrDyn *handle);
double scr_eld_percentile(ScrDyn *handle, double percentile);
double scr_eld_stat(ScrDyn *handle, double which);
/* perf_hooks histograms (createHistogram), scr_perf_loop.c. A histogram is
 * a handle; the options object is borrowed and validated as Node does. The
 * stat selectors are the same as the ELD ones (0 count, 1 min, 2 max,
 * 3 mean, 4 stddev, 5 exceeds); stat_big answers them as BigInt (count,
 * min, max, exceeds). Percentiles are 0 < p <= 100. The percentiles view
 * is rebuilt by scr_histo_percentiles_count and read by index. */
ScrDyn *scr_histo_new(ScrDyn *options);
void scr_histo_record_checked(ScrDyn *handle, double value);
void scr_histo_record_big(ScrDyn *handle, ScrBigInt *value);
void scr_histo_record_corrected_checked(ScrDyn *handle, double value, double expected);
void scr_histo_record_delta(ScrDyn *handle);
void scr_histo_reset(ScrDyn *handle);
void scr_histo_add(ScrDyn *handle, ScrDyn *other);
void scr_histo_subtract(ScrDyn *handle, ScrDyn *other);
double scr_histo_stat(ScrDyn *handle, double which);
ScrBigInt *scr_histo_stat_big(ScrDyn *handle, double which);
double scr_histo_ewma(ScrDyn *handle, double which);
double scr_histo_burn_rate(ScrDyn *handle, ScrDyn *slo_target);
double scr_histo_percentile(ScrDyn *handle, double percentile);
ScrBigInt *scr_histo_percentile_big(ScrDyn *handle, double percentile);
double scr_histo_count_at(ScrDyn *handle, double value);
double scr_histo_cdf(ScrDyn *handle, double value);
double scr_histo_ccdf(ScrDyn *handle, double value);
/* The distribution comparisons accept either histogram table and reject an
 * `other` that is not a Histogram with Node's ERR_INVALID_ARG_TYPE. */
double scr_histo_ks_test(ScrDyn *handle, ScrDyn *other);
double scr_histo_cohens_d(ScrDyn *handle, ScrDyn *other);
double scr_histo_cliffs_d(ScrDyn *handle, ScrDyn *other);
double scr_histo_mann_whitney_u(ScrDyn *handle, ScrDyn *other);
double scr_histo_mann_whitney_z(ScrDyn *handle, ScrDyn *other);
double scr_histo_mann_whitney_p(ScrDyn *handle, ScrDyn *other);
double scr_histo_percentiles_count(ScrDyn *handle);
/* histogram.linearBuckets(stepSize) / logBuckets(firstBucket, base): the
 * argument validation (which 0 stepSize, 1 firstBucket, 2 base) and the
 * per-thread bucket view the count rebuilds and the accessors read. */
double scr_histo_bucket_arg(ScrDyn *value, double which);
/* Set by the histogram unit the first time a thread builds a bucket map:
 * frees that thread's view as a worker thread exits (scr_worker.c). */
extern SCR_TL void (*scr_worker_bucket_exit)(void);
double scr_histo_linear_buckets_count(ScrDyn *handle, double step);
double scr_histo_log_buckets_count(ScrDyn *handle, double first, double base);
double scr_histo_buckets_key(double index);
double scr_histo_buckets_value(double index);
double scr_histo_percentiles_key(ScrDyn *handle, double index);
double scr_histo_percentiles_value(ScrDyn *handle, double index);
ScrBigInt *scr_histo_percentiles_value_big(ScrDyn *handle, double index);
double scr_histo_linear_view(ScrDyn *handle, ScrDyn *step_size);
double scr_histo_log_view(ScrDyn *handle, ScrDyn *first_bucket, ScrDyn *base);
double scr_histo_percentiles_at_view(ScrDyn *handle, ScrDyn *percentiles);
void scr_histo_dispose(ScrDyn *handle);
/* createSlidingWindowHistogram: a window of histogram chunks rotated by
 * chunkDuration (milliseconds) or recordsPerChunk; snapshot() merges the
 * window. */
ScrDyn *scr_sliding_new(ScrDyn *options);
void scr_sliding_record_checked(ScrDyn *handle, double value);
void scr_sliding_record_big(ScrDyn *handle, ScrBigInt *value);
void scr_sliding_reset(ScrDyn *handle);
ScrDyn *scr_sliding_snapshot(ScrDyn *handle);
/* Histogram inference: the confidence-interval and Welch readings lower
 * through selectors after their arguments are validated once. */
double scr_histo_confidence(ScrDyn *options);
double scr_histo_percentile_arg(ScrDyn *value);
void scr_histo_other_check(ScrDyn *other);
double scr_histo_mean_ci(ScrDyn *handle, double confidence, double which);
double scr_histo_welch(ScrDyn *handle, ScrDyn *other, double confidence, double which);
double scr_histo_percentile_ci(ScrDyn *handle, double percentile, double confidence, double which);
/* perf_hooks user timing (scr_perf.c): mark, measure, the getEntries
 * family and the clears take the call's dyn argument vector (borrowed)
 * and apply Node's validation and errors. mark and measure answer 1 and
 * the getters the entry count; the answered entries stay readable through
 * the scr_perf_entry_* accessors (index into the answer) until the next
 * timeline call. which: 0 getEntries, 1 getEntriesByName, 2
 * getEntriesByType. Accessor results are +1. */
double scr_perf_mark(ScrDyn *args);
/* new PerformanceMark(name, options?): Node's constructor — the mark
 * timings update, the global buffer does not — answers 1 with the new
 * entry readable through the accessors at index 0 (MAY THROW). */
double scr_perf_mark_new(ScrDyn *args);
double scr_perf_measure(ScrDyn *args);
double scr_perf_entries(ScrDyn *args, double which);
void scr_perf_clear_marks(ScrDyn *args);
void scr_perf_clear_measures(ScrDyn *args);
ScrStr *scr_perf_entry_name(double i);
ScrStr *scr_perf_entry_type(double i);
double scr_perf_entry_start(double i);
double scr_perf_entry_duration(double i);
ScrDyn *scr_perf_entry_detail(double i);
/* performance.markResourceTiming(timingInfo, ...): the PerformanceResourceTiming
 * entry for fetch's timing info (MAY THROW), buffered and observed like a
 * mark and readable through the accessors at index 0. clearResourceTimings
 * and setResourceTimingBufferSize read their call's dyn argument vector.
 * An entry's resource fields answer through resource_num/resource_str with
 * the selector order performance.ts defines (0/"" for marks and
 * measures). */
double scr_perf_resource_mark(ScrDyn *args);
void scr_perf_resource_clear(ScrDyn *args);
void scr_perf_resource_buffer_size(ScrDyn *args);
/* performance.addEventListener(type, listener[, options]) (MAY THROW, the
 * EventTarget argument checks) and the onresourcetimingbufferfull handler
 * attribute's assignment: both land in performance's EventTarget, which
 * dispatches 'resourcetimingbufferfull' when the resource buffer is full. */
void scr_perf_add_listener(ScrDyn *args);
void scr_perf_on_handler_set(ScrDyn *value);
double scr_perf_entry_resource_num(double i, double which);
double scr_perf_entry_resource_has(double i, double which);
ScrStr *scr_perf_entry_resource_str(double i, double which);
/* The entry objects themselves: entry_keep stores the program's object
 * for the last mark or measure (borrowed, retained), entry_ref answers
 * entry i's stored object (+1), so the getters return the same objects
 * mark() and measure() did. */
void scr_perf_entry_keep(ScrDyn *ref);
ScrDyn *scr_perf_entry_ref(double i);
/* perf_hooks PerformanceObserver (scr_perf.c). observer_new(args) is
 * Node's constructor over the call's checked-dynamic argument vector and
 * answers the observer handle (MAY THROW Node's callback type error). The
 * methods take the observer (or entry-list) handle and apply Node's
 * validation:
 * observe(obs, args) takes observe's dyn argument vector, take(obs) moves
 * the observer's buffered entries into the answer view and list_entries
 * (list, args, which) fills it from an entry list (which: 0 getEntries,
 * 1 getEntriesByName, 2 getEntriesByType), both answering a count the
 * scr_perf_entry_* accessors read; disconnect(obs). Buffered entries
 * reach an observer at the mark or measure that produced them and its
 * callback runs from an immediate, as Node's. observer_is(value, which)
 * is `value instanceof PerformanceObserver` (0) or
 * `PerformanceObserverEntryList` (1). */
ScrDyn *scr_perf_observer_new(ScrDyn *args);
/* performance.timerify(fn[, options]) (scr_perf.c): the argument vector,
 * +1 wrapped function. */
ScrDyn *scr_perf_timerify(ScrDyn *args);
void scr_perf_observer_observe(ScrDyn *observer, ScrDyn *args);
void scr_perf_observer_disconnect(ScrDyn *observer);
double scr_perf_observer_take(ScrDyn *observer);
double scr_perf_list_entries(ScrDyn *list, ScrDyn *args, double which);
/* The class tests for values whose static type is not the class (a union or
 * a checked-dynamic slot). scr_dyn_perf_handle_is(value, which) is
 * `value instanceof PerformanceObserver` (0) or
 * `PerformanceObserverEntryList` (1); scr_dyn_perf_entry_is(value, which)
 * is `instanceof PerformanceEntry` (0), `PerformanceMark` (1) or
 * `PerformanceMeasure` (2) through the entry prototypes the dyn core
 * installs, and scr_dyn_perf_entry_finish gives a converted entry row that
 * prototype. All three live in scr_json.c (the dyn core), which is linked
 * whether or not a program calls perf_hooks. */
bool scr_dyn_perf_handle_is(const ScrDyn *value, double which);
bool scr_dyn_perf_entry_is(const ScrDyn *value, double which);
void scr_dyn_perf_entry_finish(ScrDyn *object);
void scr_dyn_perf_entry_meta(ScrDyn *object, const ScrStr *name, const ScrStr *entry_type,
                             double start, double duration, ScrDyn *detail);
bool scr_dyn_perf_entry_is_instance(const ScrDyn *value);
uint64_t scr_hrtime_ns(void);
ScrDyn *scr_process_hrtime_value(void);
/* process.hrtime.bigint(): the same clock as a bigint (scr_lib.c). */
ScrBigInt *scr_process_hrtime_bigint(void);
double scr_cpu_user(void);
double scr_cpu_system(void);
double scr_cpu_user_diff(double prev);
double scr_cpu_system_diff(double prev);
double scr_thread_cpu_user(void);
double scr_thread_cpu_system(void);
double scr_thread_cpu_user_diff(double prev);
double scr_thread_cpu_system_diff(double prev);
void scr_cpu_prev_validate(double user, double system);
/* The checked-dynamic prev argument: Node validates only a truthy
 * prevValue (reading .user then .system), samples the clock once after,
 * and both field diffs subtract from that sample. `thread` selects the
 * per-thread clock. */
void scr_cpu_prev_prepare_dyn(const ScrDyn *prev, double thread);
double scr_cpu_usage_field(double which);
double scr_process_rusage(double idx);
double scr_available_memory(void);
double scr_constrained_memory(void);
/* process.memoryUsage(): take samples rss and the runtime heap once;
 * field(k) reads that sample (k: 0 rss, 1 heapTotal, 2 heapUsed,
 * 3 external, 4 arrayBuffers). heapTotal is the bytes the runtime heap
 * holds from the system, heapUsed the bytes in live allocations, and
 * external/arrayBuffers are 0 (byte storage lives in the same heap).
 * memoryUsage.rss() is the resident set alone. An unreadable resident
 * set throws Node's uv_resident_set_memory error. */
void scr_process_memory_usage_take(void);
double scr_process_memory_usage_field(double k);
double scr_process_rss(void);
/* The runtime heap's footprint (scr_alloc.c): bytes held from the system
 * and bytes in live allocations, for the calling thread's allocator plus
 * the system allocator where it reports them, plus the program-lifetime
 * region's chunks (compact class instances). */
void scr_heap_stats(double *total, double *used);
/* process.ppid: the parent's pid at the time of the read. */
double scr_process_ppid(void);
/* process.title: libuv's process title — argv[0] until set; a set
 * truncates to the original argument area (POSIX) and becomes the name
 * ps shows, or the console title (Windows). "node" without arguments
 * (library sessions). +1 / borrowed. */
ScrStr *scr_process_title(void);
void scr_process_set_title(const ScrStr *title);
/* process.title = value: Node's ToString conversion first (a symbol
 * throws its conversion TypeError). */
void scr_process_set_title_dyn(const ScrDyn *title);
/* process.argv0: the original argv[0] the binary was started with. +1. */
ScrStr *scr_process_argv0(void);
/* process.release: the stable { name, lts, sourceUrl, headersUrl[,
 * libUrl] } object of the compatibility target's release. +1. */
ScrDyn *scr_process_release(void);
/* process.features: the stable object of Node's feature flags, holding
 * the compiled binary's values. +1. */
ScrDyn *scr_process_features(void);
/* geteuid(2) / getegid(2) / getgroups(2) (with the effective gid added
 * when missing, like Node). Windows has no such members: the calls throw
 * the TypeError Node's missing member does. */
double scr_process_geteuid(void);
double scr_process_getegid(void);
ScrArr *scr_process_getgroups(void);
/* The credential setters node:internal/process/per_thread wraps
 * (setuid/seteuid/setgid/setegid/setgroups/initgroups): the checks are
 * Node's, a number is the id itself, a string is looked up by name, and a
 * failure throws Node's ERR_UNKNOWN_CREDENTIAL or ErrnoException. All
 * borrow the checked-dynamic argument. Windows/WASI have none of the
 * members, so the calls throw Node's missing-member TypeError. */
void scr_process_setuid(ScrDyn *id);
void scr_process_seteuid(ScrDyn *id);
void scr_process_setgid(ScrDyn *id);
void scr_process_setegid(ScrDyn *id);
void scr_process_setgroups(ScrDyn *groups);
void scr_process_initgroups(ScrDyn *user, ScrDyn *extra_group);
/* process.debugPort: the inspector port (9229 until written); the write
 * converts like Int32Value and throws Node's ERR_OUT_OF_RANGE outside
 * {0} ∪ [1024, 65535], keeping the old value. */
double scr_process_debug_port(void);
void scr_process_set_debug_port(ScrDyn *port);
/* process.sourceMapsEnabled: getter-only flag (false until
 * setSourceMapsEnabled(boolean) writes it; any other type throws Node's
 * ERR_INVALID_ARG_TYPE). */
bool scr_process_source_maps_enabled(void);
void scr_process_set_source_maps_enabled(ScrDyn *enabled);
/* node:module's source-map support (getSourceMapsSupport, setSourceMapsSupport,
 * findSourceMap): the thread's frozen { enabled, nodeModules, generatedCode }
 * record (+1), the setter it shares with process.setSourceMapsEnabled, and
 * findSourceMap's undefined answer. */
ScrDyn *scr_module_source_maps_support(void);
void scr_module_set_source_maps_support(ScrDyn *enabled, ScrDyn *options);
ScrDyn *scr_module_find_source_map(const ScrDyn *path);
ScrArr *scr_active_resources(void);
/* chdir(2) — throws Node's fs-shaped error on failure (syscall "chdir"). */
void scr_process_chdir(ScrStr *dir);
/* process.chdir(value): validateString first (Node's ERR_INVALID_ARG_TYPE
 * for a non-string), then the chdir above. */
void scr_process_chdir_dyn(const ScrDyn *dir);
/* net's process-wide happy-eyeballs attempt budget (default 250ms) — in
 * the core unit so the knob never links scr_net.c. Never throw. */
double scr_net_get_autosel_timeout(void);
void scr_net_set_autosel_timeout(double ms);
/* The checked-dynamic form: a non-number throws Node's ERR_INVALID_ARG_TYPE
 * ("The \"value\" argument must be of type number. Received type string
 * ('x')"), then the double form's validateInt32 ladder runs. */
void scr_net_set_autosel_timeout_dyn(const ScrDyn *value);
/* net's process-wide autoSelectFamily default (true, Node's). The setter
 * takes Node's validateBoolean over a checked-dynamic argument and throws
 * ERR_INVALID_ARG_TYPE catchably. */
bool scr_net_get_default_autosel(void);
void scr_net_set_default_autosel(const ScrDyn *value);

/* Synchronous fs, utf8-only (paths and contents are ScrStr bytes). All
 * ScrStr arguments are BORROWED; string/array results return +1. On
 * failure every function except scr_fs_exists THROWS through the exception
 * cell (scr_throw_str) a CATCHABLE string formatted like Node's common
 * error messages ("ENOENT: no such file or directory, open 'x'") and
 * returns a dummy (false/NULL) — callers are compiler-emitted pending
 * checks. scr_fs_exists mirrors Node's existsSync: errors become false,
 * never a throw. */
ScrStr *scr_fs_read_file(ScrStr *path);
/* fs.promises.readFile's text form: the same read with Node's
 * ERR_FS_FILE_TOO_LARGE guard over an oversized regular file. */
ScrStr *scr_fs_read_file_checked(ScrStr *path);
/* Node's kIoMaxLength guard for a whole-file read: false with
 * ERR_FS_FILE_TOO_LARGE pending when the descriptor's regular file is
 * larger. */
bool scr_fs_read_size_ok(int fd, bool remaining);
/* realpath(3) (+1 fresh); failures throw with Node's realpathSync
 * spelling (syscall "lstat"). */
ScrStr *scr_fs_realpath(ScrStr *path);
ScrStr *scr_fs_realpath_promise(ScrStr *path);
void scr_fs_write_file(ScrStr *path, ScrStr *data);
/* writeFileSync(fd, data): a write(2) loop over the whole string at the
 * descriptor's current offset; the descriptor stays open (closeSync owns
 * it). Errors carry the fd operation's errno shape. */
void scr_fs_write_file_fd(double fd, ScrStr *data);
/* The descriptor form over a checked data argument (string or view):
 * scr_fs_bytes_write.c's entry writes the string or the view's bytes. */
void scr_fs_write_file_fd_data(double fd, const ScrDyn *data);
void scr_fs_append_file(ScrStr *path, ScrStr *data);
/* One write(2) of raw bytes at `position` (-1: the current offset), with
 * the fd validation and errno shape the other fd writes report. */
double scr_fs_write_mem(double fd, const void *data, size_t length, double position);
bool scr_fs_exists(ScrStr *path);
/* existsSync over a statically typed byte path: the bytes decode as a string
 * and the probe runs on it, the conversion the value form also does. */
bool scr_fs_exists_bytes(ScrBytes *path);
void scr_fs_mkdir(ScrStr *path);
/* Files only, like Node's rmSync without `recursive` (a directory throws an
 * EISDIR-coded error; use scr_fs_rmdir for empty directories). */
void scr_fs_rm(ScrStr *path);
void scr_fs_rmdir(ScrStr *path);
ScrArr *scr_fs_readdir(ScrStr *path); /* names (byte order on POSIX, as libuv sorts), no "."/".." */
/* fs.readdirSync(path, { encoding: "buffer" }): the same names as Buffers. */
ScrArr *scr_fs_readdir_bytes(ScrStr *path);
/* fs.readdirSync(path, { encoding }): the same names decoded with that
 * encoding (utf8 is scr_fs_readdir itself). */
ScrArr *scr_fs_readdir_encoded(ScrStr *path, ScrStr *encoding);
/* fs.promises.readdir(path, { recursive: true }) — the async walk's
 * depth-first order, each entry's path relative to the base. */
ScrArr *scr_fs_readdir_recursive_async(ScrStr *path);
ScrArr *scr_fs_readdir_recursive(ScrStr *path); /* relative paths of every entry below path, Node's queue order */

/* The fs option forms (same throw discipline). mkdir_recursive is Node's
 * recursive algorithm (existing-dir target is a no-op; errors report
 * Node's errno at Node's path). rm_opts is rmSync with the recursive/
 * force booleans: force swallows ENOENT, recursive removes trees
 * post-order, a directory without recursive keeps the EISDIR wording
 * divergence. mkdtemp appends the six X's and returns the created path
 * (+1). access takes the F_OK/R_OK/W_OK/X_OK bits. read_fd is a read(2)
 * loop to EOF (Node's readFileSync(fd) shape — the stdin pattern);
 * failures throw Node's no-path message ("EBADF: bad file descriptor,
 * read"). */
void scr_fs_mkdir_recursive(ScrStr *path);
void scr_fs_rm_opts(ScrStr *path, bool recursive, bool force);
/* The maxRetries/retryDelay form: retries EBUSY/EMFILE/ENFILE/ENOTEMPTY/
 * EPERM failures up to maxRetries times with Node's linear backoff
 * (retryDelay ms longer per try); everything else throws immediately. */
void scr_fs_rm_opts_retry(ScrStr *path, bool recursive, bool force, double max_retries, double retry_delay);
bool scr_fs_rm_retry_options_ok(double max_retries, double retry_delay);
ScrStr *scr_fs_mkdtemp(ScrStr *prefix);
ScrStr *scr_fs_mkdtemp_async(ScrStr *prefix); /* the callback and promise error path */
/* fsPromises.mkdtempDisposable(prefix[, options]) and
 * fs.mkdtempDisposableSync(prefix[, options]): the created directory plus
 * `path`, `remove()` and the disposal hook the object carries. The promise
 * form settles a rejection for a failed mkdtemp; the sync form throws. */
typedef struct ScrMkdtempResult ScrMkdtempResult;
ScrMkdtempResult *scr_mkdtemp_result_retain(ScrMkdtempResult *r);
void scr_mkdtemp_result_release(ScrMkdtempResult *r);
void *scr_mkdtemp_result_retain_v(void *p);
void scr_mkdtemp_result_release_v(void *p);
ScrMkdtempResult *scr_fs_mkdtemp_disposable_sync(ScrStr *prefix); /* +1 */
ScrPromise *scr_fsp_mkdtemp_disposable(ScrStr *prefix);           /* +1 */
ScrStr *scr_mkdtemp_result_path(ScrMkdtempResult *r);             /* +1 */
ScrPromise *scr_mkdtemp_result_remove(ScrMkdtempResult *r);       /* +1 */
void scr_mkdtemp_result_remove_sync(ScrMkdtempResult *r);
void scr_fs_access(ScrStr *path, double mode);
ScrStr *scr_fs_read_fd(double fd);

/* The wider sync fs slice (same throw discipline; `.code` stamped like
 * the rest). unlink/chmod/chown wrap the syscalls 1:1. copyfile copies
 * contents into a created-or-truncated destination carrying the SOURCE's
 * mode; its errors quote both paths ("copyfile 'src' -> 'dest'", Node's
 * shape). write_file_mode is writeFileSync(p, data, { mode }) — the mode
 * applies at creation only. The mkdir *_mode twins take mkdirSync's
 * explicit mode (the recursive walk passes it to every directory it
 * creates). */
void scr_fs_unlink(ScrStr *path);
void scr_fs_chmod(ScrStr *path, double mode);
/* chmodSync/chmod with a `string | number` mode the compiler routed by its
 * static type: the string form parses Node's octal mode at run time. */
void scr_fs_chmod_str_mode(ScrStr *path, ScrStr *mode);
void scr_fs_fchmod_str_mode(double fd, ScrStr *mode);
void scr_fs_chown(ScrStr *path, double uid, double gid);
void scr_fs_lchown(ScrStr *path, double uid, double gid);
void scr_fs_fchown(double fd, double uid, double gid);
/* Node's argument checks, shared by the sync, promise and callback forms
 * (the callback forms throw them at the call). False with the error
 * thrown. */
bool scr_fs_owner_id_valid(double id, const char *name);
bool scr_fs_access_mode_valid(double mode);
bool scr_fs_truncate_len_valid(double length);
/* parseFileMode's numeric and octal-string arms (scr_fs_parse_file_mode in
 * scr_bytes_io.c layers the nullish/default handling on top). False with
 * the error thrown; a passing mode reaches *out as Node's `value + 0`. */
bool scr_fs_mode_number_valid(double mode, const char *name, double *out);
bool scr_fs_mode_octal(const ScrStr *text, const char *name, double *out);
/* stringToFlags' numeric arm: validateInt32 over the raw open(2) bits. */
bool scr_fs_flags_number_valid(double flags, double *out);
void scr_fs_truncate(ScrStr *path, double length);
void scr_fs_copyfile(ScrStr *src, ScrStr *dest);
/* copyFileSync(src, dest, mode): libuv's copyfile flag bits (EXCL 1,
 * FICLONE 2, FICLONE_FORCE 4); out-of-range modes throw Node's RangeError. */
void scr_fs_copyfile_flags(ScrStr *src, ScrStr *dest, double mode);
/* The two-path form of scr_fs_throw: "ENOENT: no such file or directory,
 * copyfile 'src' -> 'dest'", with path and dest own properties. */
void scr_fs_throw2(int e, const char *op, const ScrStr *src, const ScrStr *dest);
/* The error shapes Node's native fs bindings throw besides the libuv one
 * (scr_fs_throw): a THROW_ERR_* coded Error ("Error: message", own `code`,
 * no "[code]" in its name); an ErrnoException from a std::error_code
 * ("EEXIST, File exists 'path'", positive errno, keys errno, code, path,
 * syscall); and internal/errors.js's SystemError ("<prefix>: <syscall>
 * returned <errno name> (<message>) <path>", named SystemError, keys code,
 * info, errno, syscall, path). */
void scr_fs_throw_native_coded(const char *code, const char *message, size_t length);
void scr_fs_throw_errno_exception(int e, const char *syscall, const ScrStr *path);
void scr_fs_throw_system_error(const char *code, const char *prefix, int e, const char *syscall,
                               const ScrStr *message, const ScrStr *path);
void scr_fs_rename(ScrStr *oldpath, ScrStr *newpath);
/* The callback rename worker uses the non-throwing syscall seam off the
 * runtime thread, then materializes any Node-shaped Error back on the main
 * thread. raw returns 0 on success or a positive errno value on failure. */
int scr_fs_rename_raw(const ScrStr *oldpath, const ScrStr *newpath);
void scr_fs_rename_error(int error, const ScrStr *oldpath, const ScrStr *newpath);
void scr_fs_write_file_mode(ScrStr *path, ScrStr *data, double mode);
/* writeFileSync(path, data, { mode, flag }): `exclusive` is "wx" (O_EXCL). */
void scr_fs_write_file_flags(ScrStr *path, ScrStr *data, double mode, double exclusive);
/* writeFileSync(p, data, { encoding, mode, flag }) and appendFileSync's
 * three-argument form: the string data encoded with `encoding` (an empty
 * name is utf8) and written through Node's open(2) flag table, or the
 * bytes of a Buffer/TypedArray argument written the same way (their
 * encoding name is validated and otherwise ignored, as in Node). */
void scr_fs_write_file_options(ScrStr *path, ScrStr *data, ScrStr *encoding, double mode,
                               ScrStr *flags);
void scr_fs_append_file_options(ScrStr *path, ScrStr *data, ScrStr *encoding, double mode,
                                ScrStr *flags);
void scr_fs_write_file_bytes_options(ScrStr *path, const ScrBytes *data, ScrStr *encoding,
                                     double mode, ScrStr *flags);
void scr_fs_append_file_bytes_options(ScrStr *path, const ScrBytes *data, ScrStr *encoding,
                                      double mode, ScrStr *flags);
/* The same two writes over a checked data argument: the string arm encodes
 * with `encoding`; the view arm writes the bytes as they are. */
void scr_fs_write_file_data_options(ScrStr *path, const ScrDyn *data, ScrStr *encoding,
                                    double mode, ScrStr *flags);
void scr_fs_append_file_data_options(ScrStr *path, const ScrDyn *data, ScrStr *encoding,
                                     double mode, ScrStr *flags);
/* The same option writes with a `mode` and/or a `flag` whose static type the
 * call site did not pin down: parseFileMode's and stringToFlags' ladders over
 * the dynamic values (octal string, open(2) bits, nullish or falsy default),
 * validated in Node's encoding, flag, mode order. */
void scr_fs_write_file_options_dyn_mode(ScrStr *path, ScrStr *data, ScrStr *encoding,
                                        const ScrDyn *mode, const ScrDyn *flags);
void scr_fs_append_file_options_dyn_mode(ScrStr *path, ScrStr *data, ScrStr *encoding,
                                         const ScrDyn *mode, const ScrDyn *flags);
void scr_fs_write_file_bytes_options_dyn_mode(ScrStr *path, const ScrBytes *data, ScrStr *encoding,
                                              const ScrDyn *mode, const ScrDyn *flags);
void scr_fs_append_file_bytes_options_dyn_mode(ScrStr *path, const ScrBytes *data,
                                               ScrStr *encoding, const ScrDyn *mode,
                                               const ScrDyn *flags);
void scr_fs_write_file_data_options_dyn_mode(ScrStr *path, const ScrDyn *data, ScrStr *encoding,
                                             const ScrDyn *mode, const ScrDyn *flags);
void scr_fs_append_file_data_options_dyn_mode(ScrStr *path, const ScrDyn *data, ScrStr *encoding,
                                              const ScrDyn *mode, const ScrDyn *flags);
void scr_fs_mkdir_mode(ScrStr *path, double mode);
void scr_fs_mkdir_recursive_mode(ScrStr *path, double mode);
/* mkdirSync's resolved options object: the mode parses under
 * "options.mode", `recursive` selects Node's walk, and the result is the
 * first directory created (+1) in the recursive form, NULL otherwise (or
 * on failure, the exception pending). */
ScrStr *scr_fs_mkdir_obj_number(ScrStr *path, double mode, bool recursive);
ScrStr *scr_fs_mkdir_obj_octal(ScrStr *path, ScrStr *mode, bool recursive);
/* The statement forms of the same calls: the first created directory is
 * released by the runtime. */
void scr_fs_mkdir_obj_number_void(ScrStr *path, double mode, bool recursive);
void scr_fs_mkdir_obj_octal_void(ScrStr *path, ScrStr *mode, bool recursive);
/* mkdirSync's top-level mode forms in value position: never recursive, so
 * the answer is undefined (NULL). */
ScrStr *scr_fs_mkdir_mode_value(ScrStr *path, double mode);
ScrStr *scr_fs_mkdir_str_value(ScrStr *path, ScrStr *mode);
/* mkdirSync(p, "700"): the bare octal option. */
void scr_fs_mkdir_mode_octal(ScrStr *path, ScrStr *mode);
/* The same walk, answering the first directory created (+1) or NULL
 * when the path already existed (or on failure, the exception pending). */
ScrStr *scr_fs_mkdir_recursive_first(ScrStr *path, double mode);

/* Sequentially consistent integer operations and shared Int32 wait queues. */
typedef struct ScrBytes ScrBytes;
ScrStr *scr_atomics_wait(ScrBytes *, double, double, double);
double scr_atomics_notify(ScrBytes *, double, double);
double scr_atomics_op(ScrBytes *, double, double, double, double);
double scr_atomics_op_dyn(const ScrDyn *, double, double, double, double);
ScrStr *scr_atomics_wait_dyn(const ScrDyn *, double, double, double);
double scr_atomics_notify_dyn(const ScrDyn *, double, double);

/* Atomics.waitAsync over an Int32Array on shared storage. The first call
 * registers the waiter and answers 2 (pending; the promise is handed over by
 * scr_atomics_wait_async_promise), 1 (timed out immediately) or 0 (not
 * equal); it answers -1 with an exception pending for a bad receiver or
 * index. The event loop settles pending waiters one turn at a time. */
double scr_atomics_wait_async(ScrBytes *, double, double, double);
double scr_atomics_wait_async_dyn(const ScrDyn *, double, double, double);
bool scr_atomics_waitasync_pending(void);
double scr_atomics_waitasync_deadline(void);
int scr_atomics_waitasync_pollfd(void);
void scr_wait_async_wake(int wake_fd);
void scr_atomics_waitasync_settle(void);
void scr_atomics_waitasync_teardown(void);

/* isatty(3) over an fd (0/1/2): a real boolean — false where Node's
 * non-TTY streams expose undefined (SEMANTICS.md). stdin_destroy is a
 * documented no-op. */
bool scr_process_is_tty(double fd);
bool scr_process_is_tty_value(const ScrDyn *fd);
void scr_process_stdin_destroy(void);

/* The three terminal states Node's setRawMode names, in libuv's
 * UV_TTY_MODE_* order. */
typedef enum {
  SCR_STDIN_MODE_COOKED = 0,
  SCR_STDIN_MODE_RAW = 1,
  SCR_STDIN_MODE_IO = 2,
} ScrStdinMode;

/* Enter one of the three states on stdin's terminal, throwing Node's
 * catchable TypeError on a non-TTY stdin. */
bool scr_process_stdin_set_raw_mode(bool raw);
/* The same call for each argument shape the compiler keeps apart: a boolean,
 * a string value ('raw'/'io', else Node's ERR_INVALID_ARG_VALUE), and an
 * untyped value (a string as above, anything else by truthiness). */
void scr_process_stdin_set_raw_mode_bool(bool raw);
void scr_process_stdin_set_raw_mode_named(const ScrStr *mode);
void scr_process_stdin_set_raw_mode_value(const ScrDyn *mode);
/* The mode the last TTY setRawMode call set (process.stdin.isRaw). */
bool scr_process_stdin_raw(void);
/* The same mode as readStream.rawMode names it, or -1 on a non-TTY stdin. */
double scr_process_stdin_raw_mode(void);
/* That mode's name ('raw' or 'io') as a fresh string, +1. */
ScrStr *scr_process_stdin_raw_mode_name(void);
/* Put the terminal back in the mode it had before the first raw entry
 * (libuv's uv_tty_reset_mode): at process exit and on process.exit(). */
void scr_process_stdin_restore_mode(void);

/* Terminal width for process.stdout/stderr.columns (fd 1/2):
 * ioctl(TIOCGWINSZ), -1 when the fd is not a TTY or the ioctl refuses —
 * the emitter wraps a non-negative width into the `number | undefined`
 * union's number arm and -1 into its undefined arm (Node's non-TTY
 * `.columns` is undefined). Never throws. */
double scr_process_columns(double fd);
/* Terminal height; same optional-number sentinel contract as columns. */
double scr_process_rows(double fd);

/* Stats values (statSync/lstatSync and their fs.promises twins): an immutable
 * snapshot of stat(2). scr_fs_stat follows symlinks; scr_fs_lstat does not.
 * Both THROW like the other sync calls. */
typedef struct ScrStats ScrStats;
typedef struct ScrFileHandle ScrFileHandle;
typedef struct ScrPromise ScrPromise; /* full section further down */

ScrStats *scr_fs_stat(ScrStr *path);  /* +1, or throws */
ScrStats *scr_fs_lstat(ScrStr *path); /* +1, or throws; NO follow (lstat) */
/* { throwIfNoEntry }: +1, or throws; with false, NULL when the entry is
 * missing (ENOENT/ENOTDIR) */
ScrStats *scr_fs_stat_probe(ScrStr *path, bool no_follow, bool throw_if_no_entry);
ScrStats *scr_fs_stat_opts(ScrStr *path, const ScrDyn *options, bool no_follow);
ScrStats *scr_fs_fstat(double fd); /* +1, or throws */
void scr_fs_fchmod(double fd, double mode);
void scr_fs_fsync(double fd);
void scr_fs_fdatasync(double fd);
void scr_fs_ftruncate(double fd, double length);
void scr_fs_utimes(ScrStr *path, double atime, double mtime, bool nofollow);
void scr_fs_invalid_path(const ScrDyn *value, const ScrStr *path);
void scr_fs_invalid_named_path(const ScrDyn *value, const ScrStr *path, const char *name);
/* A string path argument: false after throwing Node's ERR_INVALID_ARG_VALUE
 * when it holds a null byte (`name` is the argument's name). */
bool scr_fs_path_ok(const ScrStr *path, const char *name);
/* scr_fs_path_ok as a statement: getValidatedPath's null-byte check on a
 * path the call validates before converting a later URL path. */
void scr_fs_check_path(ScrStr *path, ScrStr *name);
void scr_fs_futimes(double fd, double atime, double mtime);
void scr_fs_link(ScrStr *source, ScrStr *dest);
void scr_fs_symlink(ScrStr *target, ScrStr *destination, int kind);
int scr_fs_symlink_infer(ScrStr *absolute);
ScrBytes *scr_fs_readlink_bytes(ScrStr *path);
void scr_fs_link_checked(const ScrDyn *existing, const ScrDyn *destination);
void scr_fs_symlink_checked(const ScrDyn *target, const ScrDyn *destination, const ScrDyn *type);
void scr_fs_symlink_promise_checked(const ScrDyn *target, const ScrDyn *destination, const ScrDyn *type);
ScrDyn *scr_fs_readlink_checked(const ScrDyn *path, const ScrDyn *options, bool promise);
ScrDyn *scr_fs_readlink_dyn(const ScrDyn *path, const ScrDyn *options);
ScrDyn *scr_fs_statfs(ScrStr *path, bool bigint);
ScrDyn *scr_fs_statfs_checked(const ScrDyn *path, const ScrDyn *options);
ScrPromise *scr_fsp_statfs(const ScrDyn *path, const ScrDyn *options);
ScrStr *scr_fs_readlink_str(const ScrDyn *path, const ScrDyn *options);
ScrBytes *scr_fs_readlink_buffer(const ScrDyn *path, const ScrDyn *options);
ScrPromise *scr_fsp_link(const ScrDyn *existing, const ScrDyn *destination);
ScrPromise *scr_fsp_symlink(const ScrDyn *target, const ScrDyn *destination, const ScrDyn *type);
ScrPromise *scr_fsp_readlink_dyn(const ScrDyn *path, const ScrDyn *options);
ScrPromise *scr_fsp_readlink_str(const ScrDyn *path, const ScrDyn *options);
ScrPromise *scr_fsp_readlink_buffer(const ScrDyn *path, const ScrDyn *options);
ScrStats *scr_stats_retain(ScrStats *s);
void scr_stats_release(ScrStats *s);
void *scr_stats_retain_v(void *p);
void scr_stats_release_v(void *p);
bool scr_stats_is_file(ScrStats *s);
bool scr_stats_is_dir(ScrStats *s);
bool scr_stats_is_symlink(ScrStats *s); /* lstat snapshots only */
double scr_stats_dev(ScrStats *s);
double scr_stats_ino(ScrStats *s);
double scr_stats_size(ScrStats *s);
double scr_stats_blocks(ScrStats *s); /* allocated size in 512-byte units */
double scr_stats_nlink(ScrStats *s);
double scr_stats_atime_ms(ScrStats *s); /* ms with the sub-second fraction */
double scr_stats_mtime_ms(ScrStats *s); /* ms with the ns fraction */
double scr_stats_ctime_ms(ScrStats *s); /* ms with the ns fraction */
double scr_stats_birthtime_ms(ScrStats *s);
double scr_stats_mode(ScrStats *s);
double scr_stats_uid(ScrStats *s);
double scr_stats_gid(ScrStats *s);
double scr_stats_rdev(ScrStats *s);
double scr_stats_blksize(ScrStats *s);
/* The type tests Node derives from mode (false on Windows for FIFOs, block
 * devices and sockets). */
bool scr_stats_is_block_device(ScrStats *s);
bool scr_stats_is_character_device(ScrStats *s);
bool scr_stats_is_fifo(ScrStats *s);
bool scr_stats_is_socket(ScrStats *s);
/* The Date fields' time values: the *Ms value rounded, as Node's
 * dateFromMs does. */
double scr_stats_atime(ScrStats *s);
double scr_stats_mtime(ScrStats *s);
double scr_stats_ctime(ScrStats *s);
double scr_stats_birthtime(ScrStats *s);
/* BigIntStats members (scr_stats_bigint.c): every number member of Stats
 * as a bigint (+1), the `*Ns` nanosecond members, and the Date fields'
 * time values from the truncated `*Ms` member. */
ScrBigInt *scr_stats_big_dev(ScrStats *s);
ScrBigInt *scr_stats_big_mode(ScrStats *s);
ScrBigInt *scr_stats_big_nlink(ScrStats *s);
ScrBigInt *scr_stats_big_uid(ScrStats *s);
ScrBigInt *scr_stats_big_gid(ScrStats *s);
ScrBigInt *scr_stats_big_rdev(ScrStats *s);
ScrBigInt *scr_stats_big_blksize(ScrStats *s);
ScrBigInt *scr_stats_big_ino(ScrStats *s);
ScrBigInt *scr_stats_big_size(ScrStats *s);
ScrBigInt *scr_stats_big_blocks(ScrStats *s);
ScrBigInt *scr_stats_big_atime_ns(ScrStats *s);
ScrBigInt *scr_stats_big_mtime_ns(ScrStats *s);
ScrBigInt *scr_stats_big_ctime_ns(ScrStats *s);
ScrBigInt *scr_stats_big_birthtime_ns(ScrStats *s);
ScrBigInt *scr_stats_big_atime_ms(ScrStats *s);
ScrBigInt *scr_stats_big_mtime_ms(ScrStats *s);
ScrBigInt *scr_stats_big_ctime_ms(ScrStats *s);
ScrBigInt *scr_stats_big_birthtime_ms(ScrStats *s);
double scr_stats_big_atime(ScrStats *s);
double scr_stats_big_mtime(ScrStats *s);
double scr_stats_big_ctime(ScrStats *s);
double scr_stats_big_birthtime(ScrStats *s);
/* fstat without throwing: +1, or NULL with *error set to the errno. */
ScrStats *scr_stats_of_fd(int fd, int *error);
/* stat(2) following symlinks without throwing (the fs.watchFile poll):
 * +1, or NULL with *error set to the errno. */
ScrStats *scr_stats_poll_path(ScrStr *path, int *error);
/* The all-zero snapshot a failed poll reports (Node's kZeroStats). +1. */
ScrStats *scr_stats_zero(void);
/* Node's Stats (or BigIntStats) object for the snapshot: own fields in the
 * binding's order, lazy Date accessors and the type tests on the
 * prototypes. Borrows s; +1. */
ScrDyn *scr_stats_dyn(ScrStats *s, bool bigint);
/* fs.readdir's callback form: one Dirent value (+1) over borrowed name and
 * parent strings and its UV_DIRENT kind; its prototype answers the is*()
 * probes. */
ScrDyn *scr_dirent_dyn(ScrStr *name, ScrStr *parent, double kind);
/* A checked-dynamic Stats object back into the snapshot the typed members
 * read: +1, or NULL with the checked conversion's TypeError pending. The
 * `_opt` form answers NULL (no exception) for the dynamic undefined a
 * suppressed missing entry answers. */
ScrStats *scr_stats_from_dyn(const ScrDyn *object);
/* `x instanceof fs.Stats` over a checked-dynamic value: true exactly for the
 * Stats object the stat calls answer (BigIntStats is a class of its own). */
bool scr_stats_is_dyn(const ScrDyn *value);
ScrStats *scr_stats_from_dyn_opt(const ScrDyn *object);

/* fs/promises: the SAME sync operations, minting an already-settled
 * promise — success fulfills, failure REJECTS with the would-be thrown
 * error (catchable at the await, like Node). The syscall blocks the loop:
 * I/O never interleaves with timers/other fibers (SEMANTICS.md). Implemented in
 * scr_async.c beside the promise machinery (the runtime unit tests link
 * scr_lib.c without the fiber slice). */
ScrPromise *scr_fsp_read_file(ScrStr *path);
ScrPromise *scr_fsp_write_file(ScrStr *path, ScrStr *data);
ScrPromise *scr_fsp_write_file_mode(ScrStr *path, ScrStr *data, double mode);
ScrPromise *scr_fsp_write_file_flags(ScrStr *path, ScrStr *data, double mode, double exclusive);
ScrPromise *scr_fsp_mkdir(ScrStr *path);
ScrPromise *scr_fsp_mkdir_mode(ScrStr *path, double mode);
ScrPromise *scr_fsp_mkdir_recursive(ScrStr *path);
ScrPromise *scr_fsp_mkdir_recursive_mode(ScrStr *path, double mode);
ScrPromise *scr_fsp_unlink(ScrStr *path);
ScrPromise *scr_fsp_chmod(ScrStr *path, double mode);
ScrPromise *scr_fsp_chown(ScrStr *path, double uid, double gid);
ScrPromise *scr_fsp_lchown(ScrStr *path, double uid, double gid);
ScrPromise *scr_fsp_access(ScrStr *path, double mode);
ScrPromise *scr_fsp_append_file(ScrStr *path, ScrStr *data);
ScrPromise *scr_fsp_append_file_bytes(ScrStr *path, ScrBytes *data);
ScrPromise *scr_fsp_write_file_bytes(ScrStr *path, ScrBytes *data);
ScrPromise *scr_fsp_write_file_flags_bytes(ScrStr *path, ScrBytes *data, double mode,
                                           double exclusive);
ScrPromise *scr_fsp_write_file_data(ScrStr *path, const ScrDyn *data);
ScrPromise *scr_fsp_append_file_data(ScrStr *path, const ScrDyn *data);
ScrPromise *scr_fsp_write_file_flags_data(ScrStr *path, const ScrDyn *data, double mode,
                                          double exclusive);
ScrPromise *scr_fsp_copyfile(ScrStr *src, ScrStr *dest);
ScrPromise *scr_fsp_copyfile_flags(ScrStr *src, ScrStr *dest, double mode);
ScrPromise *scr_fsp_mkdtemp(ScrStr *prefix);
ScrPromise *scr_fsp_read_file_encoded(ScrStr *path, ScrStr *encoding);
ScrPromise *scr_fsp_rmdir(ScrStr *path);
ScrPromise *scr_fsp_truncate(ScrStr *path, double length);
ScrPromise *scr_fsp_utimes(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime);
ScrPromise *scr_fsp_lutimes(const ScrDyn *path, const ScrDyn *atime, const ScrDyn *mtime);
ScrPromise *scr_fsp_readdir(ScrStr *path);
/* The same listing behind already-settled promises: the names decoded with
 * the record's encoding, the names as Buffers, and the recursive walk. */
ScrPromise *scr_fsp_readdir_encoded(ScrStr *path, ScrStr *encoding);
ScrPromise *scr_fsp_readdir_bytes(ScrStr *path);
ScrPromise *scr_fsp_readdir_recursive(ScrStr *path);
ScrPromise *scr_fsp_rm(ScrStr *path);
ScrPromise *scr_fsp_rm_opts(ScrStr *path, bool recursive, bool force);
ScrPromise *scr_fsp_rm_opts_retry(ScrStr *path, bool recursive, bool force, double max_retries,
                                  double retry_delay);
ScrPromise *scr_fsp_stat(ScrStr *path);
ScrPromise *scr_fsp_realpath(ScrStr *path);
ScrPromise *scr_fsp_lstat(ScrStr *path);
ScrPromise *scr_fsp_stat_opts(ScrStr *path, const ScrDyn *options);
ScrPromise *scr_fsp_lstat_opts(ScrStr *path, const ScrDyn *options);
typedef struct ScrDir ScrDir; /* fs.Dir, declared with its operations in scr_os.h */
ScrPromise *scr_fsp_opendir(ScrStr *path, double buffer_size);
ScrPromise *scr_dir_close_promise(ScrDir *d);
ScrPromise *scr_fsp_rename(ScrStr *oldpath, ScrStr *newpath);
ScrPromise *scr_fsp_open(ScrStr *path, ScrStr *flags, double mode);
ScrPromise *scr_file_handle_close_promise(ScrFileHandle *h);
ScrPromise *scr_file_handle_utimes_promise(ScrFileHandle *h, const ScrDyn *atime, const ScrDyn *mtime);
ScrPromise *scr_file_handle_read_file_promise(ScrFileHandle *h, ScrStr *encoding);
ScrPromise *scr_file_handle_read_file_bytes_promise(ScrFileHandle *h, ScrStr *encoding);
ScrPromise *scr_file_handle_write_file_promise(ScrFileHandle *h, ScrStr *data, ScrStr *encoding);
ScrPromise *scr_file_handle_write_file_bytes_promise(ScrFileHandle *h, ScrBytes *data, ScrStr *encoding);
ScrPromise *scr_file_handle_write_file_data_promise(ScrFileHandle *h, const ScrDyn *data,
                                                    ScrStr *encoding);
ScrPromise *scr_file_handle_stat_promise(ScrFileHandle *h);
ScrPromise *scr_file_handle_stat_opts_promise(ScrFileHandle *h, const ScrDyn *options);
/* The pending exception as a rejected promise (never NULL). */
ScrPromise *scr_promise_rejected_pending(void);

/* Raw fd operations for worker-pool steps (scr_lib.c): no runtime state
 * and no exceptions; each answers its result or -errno. A negative
 * position uses the current file offset. flags are native open(2) bits. */
int scr_fs_raw_open(const char *path, int flags, int mode);
int64_t scr_fs_raw_read(int fd, void *data, size_t length, double position);
int64_t scr_fs_raw_write(int fd, const void *data, size_t length, double position);
int scr_fs_raw_fsync(int fd);
int scr_fs_raw_close(int fd);

/* open(2), stat(2) and fopen(3) over a runtime path (scr_lib.c). Runtime
 * strings are UTF-8, and the Windows CRT reads a narrow path in the active
 * ANSI code page: a runtime unit that calls open or stat directly reaches
 * another file there when the path is not ASCII. errno is set as the libc
 * call sets it. */
#ifdef _WIN32
struct stat;
int scr_sys_open(const char *path, int flags, int mode);
int scr_sys_stat(const char *path, struct stat *st);
#else
#define scr_sys_open(path, flags, mode) open((path), (flags), (mode))
#define scr_sys_stat(path, st) stat((path), (st))
#endif
FILE *scr_fs_fopen(const ScrStr *path, const char *mode);

/* Shared executable worker pool. `work` runs on one of four native worker
 * threads and must not touch runtime RC/exception state; `after` and
 * `destroy` run on the main runtime thread. WASI runs `work` on a later
 * loop turn. The payload is owned by the submission until destroy. */
typedef void (*ScrWorkFn)(void *payload);
void scr_work_submit(void *payload, ScrWorkFn work, ScrWorkFn after,
                     ScrWorkFn destroy);
/* A job whose work already ran on the main runtime thread: `after` runs on
 * the next loop turn, as a pool job's completion does, and `destroy`
 * follows it. */
void scr_work_submit_done(void *payload, ScrWorkFn after, ScrWorkFn destroy);

/* fs.rename: the syscall is submitted to a native worker immediately and
 * its error-first callback fires on a later event-loop turn through an
 * emitted, program-shaped adapter. Both paths and the callback are borrowed
 * at entry; the callback MOVES into the operation. err is borrowed and NULL
 * on success. */
typedef void (*ScrFsRenameFn)(ScrClosure *cb, ScrError *err);
void scr_fs_rename_async(ScrStr *oldpath, ScrStr *newpath,
                         ScrClosure *cb /*moves*/, ScrFsRenameFn fn);
void scr_fs_rename_thunk0(ScrClosure *cb, ScrError *err);

#endif /* SCR_LIB_H */
