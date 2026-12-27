/* scriptc runtime — child_process (scr_child.c). Included by scr_runtime.h,
 * which says where new declarations go. */
#ifndef SCR_CHILD_H
#define SCR_CHILD_H

#include "scr_lib.h"

/* ── child_process (scr_child.c) ─────────────────────────────────────
 * The synchronous slice: spawnSync as posix_spawn + piped utf8 capture +
 * waitpid — blocks until the child is reaped (no zombie can outlive the
 * call). NEVER throws: spawn failure (nonexistent binary, EACCES) is data
 * — has_status false and empty outputs — like Node's `error` property
 * (Node types stdout/stderr null there; divergence in SEMANTICS.md).
 * A signal-killed child also has no status (Node's status: null).
 * `encoding` names the call's encoding option (a Buffer encoding name;
 * "" = the unencoded form, whose string reads answer the raw bytes). The
 * STRING reads of stdout/stderr decode the capture through it; the Buffer
 * reads (scr_spawn_res_*_bytes) always answer the captured bytes. */
typedef struct ScrSpawnRes ScrSpawnRes;

ScrSpawnRes *scr_spawn_sync(ScrStr *cmd, ScrArr *args, ScrStr *encoding); /* +1, never throws */
/* The options form (cp.spawnSyncOpts): timeout_ms > 0 sends killsignal
 * (a signal NAME; "" = SIGTERM) at the deadline and the result carries
 * error: ETIMEDOUT + the signal — never a throw. stdio modes: stdin 0 =
 * /dev/null, 2 = inherit; stdout/stderr 0 = capture, 1 = ignore, 2 =
 * inherit (non-captured outputs read "" — the documented stance). */
ScrSpawnRes *scr_spawn_sync_opts(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                  ScrStr *killsignal, double in_mode,
                                  double out_mode, double err_mode, ScrStr *encoding);
/* scr_spawn_sync_opts with an `env` option: [k,v,...] pairs replace the
 * child's environment (NULL inherits the parent's). */
ScrSpawnRes *scr_spawn_sync_env(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                ScrStr *killsignal, double in_mode, double out_mode,
                                double err_mode, ScrArr *env_pairs, ScrStr *encoding);
/* The cwd/input/shell forms (cp.spawnSyncExt / cp.spawnSyncExtEnv): the
 * options entry with the child started in `cwd` (NULL or "" = the
 * parent's directory), `input` written to its stdin (has_input false
 * leaves fd 0 to the stdio mode — "input: undefined" is an ABSENT option,
 * "" pipes an empty stdin), and `shell` running the command line through
 * /bin/sh -c (cmd.exe /d /s /c on Windows) — the compiler emits it with
 * an empty args list only, because Node warns DEP0190 for unescaped
 * separate shell arguments.
 * Built only into programs that name these entries
 * (SCR_CHILD_CP_OPTIONS: the compiler's childOptionExt feature), so the
 * default object stays byte identical. */
ScrSpawnRes *scr_spawn_sync_ext(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                 ScrStr *killsignal, double in_mode, double out_mode,
                                 double err_mode, ScrStr *cwd, ScrStr *input,
                                 bool has_input, bool shell, ScrStr *encoding);
ScrSpawnRes *scr_spawn_sync_ext_env(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                     ScrStr *killsignal, double in_mode, double out_mode,
                                     double err_mode, ScrStr *cwd, ScrStr *input,
                                     bool has_input, bool shell, ScrArr *env_pairs,
                                     ScrStr *encoding);
/* spawnSync's options through the checked-dynamic boundary
 * (cp.spawnSyncDynamic): Node's steps over a value the compiler cannot read
 * member by member, in Node's order and with Node's errors. +1, or NULL with
 * the exception pending. */
ScrSpawnRes *scr_spawn_sync_dynamic(ScrStr *cmd, ScrArr *args, const ScrDyn *options);
/* The runtime-string stdio entry: the compiler proved the value is
 * "pipe" | "ignore" | "inherit" by type; the mode mapping happens here. */
ScrSpawnRes *scr_spawn_sync_stdio_str(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                       ScrStr *killsignal, ScrStr *stdio,
                                       ScrStr *encoding);
/* execFileSync/execSync behind one entry: posix_spawn(p) + piped utf8
 * capture + waitpid with Node's exact error shapes — non-zero exit or
 * signal death throws Error("Command failed: <cmd>[\n<stderr>]"), spawn
 * failure throws "spawnSync <file> ENOENT", a timeout SIGTERMs the child
 * and throws "spawnSync <file> ETIMEDOUT" (messages only — Node's
 * status/stdout/stderr error properties don't exist, SEMANTICS.md).
 * shell=true runs /bin/sh -c (args must be ["-c", cmd]); has_input false
 * means the input option is ABSENT (stdin from /dev/null — Node's model
 * for an undefined member), true feeds the bytes to a stdin pipe ("" is
 * the pipe with immediate EOF); cwd "" inherits; has_env false inherits
 * environ, true REPLACES it with the [k,v,...] pairs; timeout_ms <= 0
 * disables; stdout_mode 1 captures / 0 ignores / 2 inherits the parent's
 * fd, plus bit 4 = the CHILD'S STDIN inherits (stdio "inherit"; the
 * flag rides stdout_mode because the signature predates it); stderr_mode
 * 0 captures AND echoes to the parent stderr after completion (Node's
 * no-stdio-option default), 1 captures only, 2 ignores, 3 inherits.
 * Result is the captured utf8 stdout (+1) — "" when nothing captures
 * (Node answers null there; discarded results cannot tell). A failure's
 * error carries Node's status, signal, output, pid, stdout and stderr.
 * `encoding` is the encoding option's canonical Buffer encoding name: the
 * result and those error outputs decode the captured bytes through it (the
 * compiler validates the name; an unknown one reads as utf8). All args
 * borrowed. */
ScrStr *scr_exec_sync(ScrStr *cmd, ScrArr *args, bool shell, ScrStr *input,
                       bool has_input, ScrStr *cwd, bool has_env, ScrArr *env_pairs,
                       double timeout_ms, double stdout_mode, double stderr_mode,
                       ScrStr *encoding);
/* The unencoded form (cp.execSyncBytes): the same call with Node's Buffer
 * result and Buffer error outputs (+1). */
ScrBytes *scr_exec_sync_bytes(ScrStr *cmd, ScrArr *args, bool shell, ScrStr *input,
                              bool has_input, ScrStr *cwd, bool has_env, ScrArr *env_pairs,
                              double timeout_ms, double stdout_mode, double stderr_mode);
/* The promisified-execFile/exec capture (cp.execCapture; shell as for
 * scr_exec_sync — the /bin/sh -c argv): the same core in the
 * async shape — both streams captured (no echo), Node's ASYNC error
 * messages on the throw paths ("Command failed: <cmd>\n<stderr>" with the
 * unconditional newline, "spawn <file> <ERR>" with .code, timeouts as
 * ordinary SIGTERM command failures), each error with Node's code, killed,
 * signal, cmd, stdout and stderr properties. +1 ScrSpawnRes on success
 * (stdout + stderr; status unused). All args borrowed. */
/* cp.maxBuffer: the program's maxBuffer for the capturing call that
 * follows (scr_spawn_sync*, scr_exec_sync, scr_exec_capture,
 * scr_exec_file*). A negative or NaN value throws Node's ERR_OUT_OF_RANGE;
 * `arm` makes it the next capture's limit, else the call only validates.
 * Without it a capture has Node's default, 1024 * 1024. */
void scr_child_max_buffer(double max_buffer, bool arm);
ScrSpawnRes *scr_exec_capture(ScrStr *cmd, ScrArr *args, bool shell, ScrStr *cwd,
                               bool has_env, ScrArr *env_pairs, double timeout_ms);
ScrSpawnRes *scr_spawn_res_retain(ScrSpawnRes *r);
void scr_spawn_res_release(ScrSpawnRes *r);
void *scr_spawn_res_retain_v(void *p);
void scr_spawn_res_release_v(void *p);
bool scr_spawn_res_has_status(ScrSpawnRes *r);
double scr_spawn_res_status(ScrSpawnRes *r);
/* Node's result.pid: the child's id, 0 when the spawn itself failed. */
double scr_spawn_res_pid(ScrSpawnRes *r);
ScrStr *scr_spawn_res_stdout(ScrSpawnRes *r); /* +1, decoded per encoding */
ScrStr *scr_spawn_res_stderr(ScrSpawnRes *r); /* +1, decoded per encoding */
/* The captured bytes, undecoded (whatever the encoding option): the Buffer
 * reads and the capture memo work from these. +1. */
ScrStr *scr_spawn_res_stdout_raw(ScrSpawnRes *r);
ScrStr *scr_spawn_res_stderr_raw(ScrSpawnRes *r);
/* The Buffer captures (spawnSync without an encoding option): the same
 * bytes as a bytes<u8> value, carrying the Buffer brand Node's capture has
 * (+1). All three entries live in scr_child_capture.c, a unit linked only
 * by programs that read a capture, so scr_child.c keeps its layout and no
 * always-linked unit names an optional one. */
ScrBytes *scr_spawn_res_stdout_bytes(ScrSpawnRes *r);
ScrBytes *scr_spawn_res_stderr_bytes(ScrSpawnRes *r);
/* The Buffer behind one capture (NULL = the stream was not piped): the
 * one-Buffer-per-capture memo the accessors above answer from. +1. */
ScrBytes *scr_spawn_res_capture_bytes(ScrStr *capture);
/* result.signal — the termination signal's name when a signal killed the
 * child (a timeout's killSignal included), the null arm otherwise; the
 * emitter wraps type-directedly over the has/get pair like status. */
bool scr_spawn_res_has_signal(ScrSpawnRes *r);
ScrStr *scr_spawn_res_signal(ScrSpawnRes *r); /* +1; has_signal only */
/* Node's `error` property: +1 %Error ("spawnSync <file> ENOENT", `code`
 * stamped) when the spawn itself failed, NULL otherwise (the undefined
 * arm — the emitter wraps type-directedly, the envGet convention). */
ScrError *scr_spawn_res_error(ScrSpawnRes *r);
/* The result in the checked-dynamic tree: a HANDLE boxed by REFERENCE
 * (identity, no copy), installing the tag's ops on first use. The typed
 * slot reads it back through the tag check — a plain object that merely
 * looks like a spawn result is not one and throws. Borrows (+1 out). */
ScrDyn *scr_spawn_res_to_dyn(ScrSpawnRes *r);

/* argv construction shared by spawnSync and spawn: a NULL-terminated
 * vector borrowing the strings (alive while cmd/args are); free() the
 * vector only. */
char **scr_child_argv(ScrStr *cmd, ScrArr *args);
/* Node's shell form command line: [file, ...args].join(' '), the string a
 * shell runs with -c. Reports DEP0190 once when the argument list is not
 * empty. +1. */
ScrStr *scr_child_shell_command(ScrStr *cmd, ScrArr *args);

/* The asynchronous child: spawn starts it immediately (stdio all on
 * /dev/null — the compiler fences everything but { stdio: "ignore" })
 * and registers it with the event loop, which sweeps waitpid(WNOHANG) at
 * quiescence (scr_children_poll) and fires listeners at reap; between
 * turns the loop's sleep waits on a kqueue PROC filter, so an exit wakes
 * it immediately (scr_children_wait; ~1ms polling is the fallback). "exit"
 * fires once with the code (or none — signal death → the null arm);
 * "error" fires ONLY for spawn failure, and with no listener registered
 * it prints the error and exits 1 (Node's unhandled-'error' behavior).
 * Listener callbacks MOVE in and are released when the child settles; a
 * listener registered after settling is released and never fires. The
 * adapters bridge the runtime's fixed firing ABI to the callback's
 * compiled shape: exit_thunk0/err_thunk0 ignore the payload (zero-param
 * listeners), err_thunk_error constructs the %Error instance, and the
 * `(code: number | null)` shape is compiler-emitted (union tags are
 * program data). */
typedef struct ScrChild ScrChild;
/* A piped child-output stream (child.stdout / child.stderr — stdio mode
 * 3): refcounted like the child; 'data' fires one Buffer chunk per
 * read(2) (≤64KB, consumer-driven — no listener, no read: the pipe is
 * the buffer), 'end' fires once at EOF and always BEFORE the child's
 * own 'exit' (Node's pinned ordering; the settle path drains first). A
 * flowing stream (data consumer, not yet EOF) keeps the loop alive. */
typedef struct ScrChildStream ScrChildStream;
/* A piped child-input writer (child.stdin — stdio mode 3 on fd 0).
 * write copies borrowed string/bytes data into a nonblocking queue and
 * returns false once buffered data reaches the stream high-water mark;
 * drain fires when that queue empties. end closes after queued data and
 * then fires finish; destroy closes immediately without finish. Errors
 * are asynchronous and use the child error adapters. */
typedef struct ScrChildWriter ScrChildWriter;
/* The data adapter: the chunk arrives BORROWED (multiple listeners see
 * the same chunk); adapters retain what they keep. */
typedef void (*ScrChildStreamDataFn)(ScrClosure *cb, ScrBytes *chunk);
typedef void (*ScrChildStreamDataStrFn)(ScrClosure *cb, ScrStr *chunk);
/* signal_name: the termination signal's name (static storage) when a
 * signal killed the child, NULL otherwise — Node's second exit-listener
 * parameter; zero/one-param adapters ignore it. */
typedef void (*ScrChildExitFn)(ScrClosure *cb, bool has_code, double code,
                               const char *signal_name);
typedef void (*ScrChildErrFn)(ScrClosure *cb, ScrStr *msg);
/* execFile's fixed runtime firing ABI. error/stdout/stderr arrive as +1
 * values and MOVE through the compiler-emitted adapter into the callback
 * (or are released there when the callback omits a suffix). */
typedef void (*ScrExecFileFn)(ScrClosure *cb, ScrError *error,
                              ScrStr *stdout_value, ScrStr *stderr_value);
/* JSON IPC callback ABIs. Message values are borrowed checked-dynamic
 * trees; send errors are +1 and move through the adapter (NULL = success). */
typedef void (*ScrIpcMessageFn)(ScrClosure *cb, ScrDyn *message);
typedef void (*ScrIpcSendFn)(ScrClosure *cb, ScrError *error);

/* The credentials a worker's exec drops to before it starts: the settings'
 * int32 values, or absent when the program left them out. */
typedef struct {
  bool has_uid;
  int uid;
  bool has_gid;
  int gid;
} ScrCredentials;

ScrChild *scr_spawn(ScrStr *cmd, ScrArr *args); /* +1, never throws */
ScrChild *scr_fork(double target, ScrArr *args, double in_mode,
                   double out_mode, double err_mode, bool has_env,
                   ScrArr *env_pairs, ScrStr *cwd); /* +1 */
/* cluster.fork's launch: scr_fork with the worker's credentials dropped
 * before the exec, so the worker's first instruction runs as creds asks. A
 * drop the child cannot make throws Node's spawn error (the errno uv_spawn
 * answers with) and answers NULL; a started child is owned by the caller. */
ScrChild *scr_fork_cred(ScrArr *args, double in_mode, double out_mode,
                        double err_mode, bool has_env, ScrArr *env_pairs,
                        ScrStr *cwd, const ScrCredentials *creds);
/* The options form (cp.spawnOpts): PER-SLOT stdio modes — 0 = ignore
 * (/dev/null), 1 = inherit, 2 = fd (out/err only: out_fd/err_fd dup2
 * into the child's slot, the openSync daemon-log idiom), 3 = pipe
 * (stdin's write end becomes child.stdin; out/err read ends become the
 * child.stdout/stderr streams);
 * detached = POSIX_SPAWN_SETSID (own session/process group); shell runs
 * the complete command through /bin/sh -c or cmd.exe /d /s /c; env
 * REPLACES the child environment when has_env ([k,v,...] pairs); cwd ""
 * = inherit. */
ScrChild *scr_spawn_opts(ScrStr *cmd, ScrArr *args, double in_mode,
                          double out_mode, double err_mode, double out_fd,
                          double err_fd, bool detached, bool shell, bool has_env,
                         ScrArr *env_pairs, ScrStr *cwd);
/* Runtime options use the same spawn core; validation and explicit
 * unsupported-option refusals throw before starting a child. Borrows. */
ScrChild *scr_spawn_dynamic(ScrStr *cmd, ScrArr *args, const ScrDyn *options);
/* cp.spawnArmed: the options core plus Node's spawn-side options
 * (SCR_CHILD_CP_OPTIONS). After the launch checks (validateTimeout,
 * validateAbortSignal, sanitizeKillSignal — the errors throw before any
 * process starts), timeout_ms > 0 arms Node's timer: at the deadline the
 * runtime sends killSignal (SIGTERM without one) and leaves the pipes
 * alone, unlike exec's timer. signal's abort sends the same signal and
 * emits Node's AbortError (code ABORT_ERR, cause signal.reason) once,
 * right after 'spawn' when the signal was already aborted. `add` is
 * scr_events_add_abort_listener, NULL when the program cannot pass a
 * signal. kill_signal and signal may be NULL or a checked-dynamic
 * undefined; timeout_ms 0 = no timer. Borrows. */
ScrChild *scr_spawn_armed(ScrStr *cmd, ScrArr *args, double in_mode, double out_mode,
                          double err_mode, double out_fd, double err_fd, bool detached,
                          bool shell, bool has_env, ScrArr *env_pairs, ScrStr *cwd,
                          double timeout_ms, const ScrDyn *kill_signal, ScrDyn *signal,
                          ScrAbortAddFn add);
/* cp.checkArgs: Node's argument checks for the launch that follows it
 * (normalizeSpawnArguments, normalizeExecArgs). A NUL in the file or
 * command, an argument, cwd ("" = absent) or an environment key or value
 * ([k,v,...] pairs, empty = inherit), or an empty file, throws
 * ERR_INVALID_ARG_VALUE. form: 0 = cmd is the file and args its arguments;
 * 1 = exec's shell launch, args[1] is the command; 2 = execFile's shell
 * launch, args[1] is the file; 3 = fork, no file, args follow the module
 * path. Borrows. */
void scr_child_check_args(double form, ScrStr *cmd, ScrArr *args, ScrArr *env_pairs, ScrStr *cwd);
/* Node's ERR_INVALID_SYNC_FORK_INPUT for an asynchronous launch's stdio
 * entry, with util.inspect's rendering of the value in the message. Never
 * returns; borrows. */
void scr_child_stdio_invalid(ScrStr *value);
void scr_child_on_spawn(ScrChild *child, ScrClosure *cb); /* moves zero-argument callback */
/* The callback slice: file + args, default options. The returned child has
 * all three stdio slots piped; stdout/stderr are captured internally and
 * the callback moves into the child registry until settlement. With shell
 * (exec), args is ["-c", command] for /bin/sh and failure messages show
 * the command, as for scr_exec_sync. */
ScrChild *scr_exec_file(ScrStr *cmd, ScrArr *args, ScrClosure *cb /*moves*/,
                        ScrExecFileFn fn, bool shell);
/* The same with the `cwd` option: the child starts in cwd (NULL or "" =
 * the parent's directory). Built only into programs that name it
 * (SCR_CHILD_CP_OPTIONS), like the spawnSync cwd/input entries. */
ScrChild *scr_exec_file_cwd(ScrStr *cmd, ScrArr *args, ScrClosure *cb /*moves*/,
                            ScrExecFileFn fn, bool shell, ScrStr *cwd);
/* The same with `env`, `timeout` and `killSignal`, the rest of Node's
 * exec/execFile option surface for the callback form (SCR_CHILD_CP_OPTIONS).
 * env_pairs REPLACES the environment when has_env (an empty list with
 * has_env is Node's `env: {}` — an empty environment), cwd NULL or "" =
 * the parent's directory, timeout_ms 0 = no deadline. Node's
 * validateTimeout runs here (a non-integer, negative or NaN value throws
 * ERR_OUT_OF_RANGE; a value past 2^31-1 warns TimeoutOverflowWarning and
 * becomes 1ms, as setTimeout does), then the killSignal name resolves
 * ("" = SIGTERM; unknown names throw ERR_UNKNOWN_SIGNAL). At the deadline
 * the runtime destroys the capture streams and sends the signal, Node's
 * exec/execFile kill(); the callback still reports the exit's own status. */
ScrChild *scr_exec_file_opts(ScrStr *cmd, ScrArr *args, ScrClosure *cb /*moves*/,
                             ScrExecFileFn fn, bool shell, ScrStr *cwd, bool has_env,
                             ScrArr *env_pairs, double timeout_ms, ScrStr *kill_signal,
                             const ScrDyn *signal, bool has_signal, ScrAbortAddFn add);
ScrChild *scr_child_retain(ScrChild *c);
void scr_child_release(ScrChild *c);
void *scr_child_retain_v(void *p);
void scr_child_release_v(void *p);
void scr_child_on_exit(ScrChild *c, ScrClosure *cb /*moves*/, ScrChildExitFn fn);
void scr_child_on_close(ScrChild *c, ScrClosure *cb /*moves*/, ScrChildExitFn fn);
void scr_child_on_error(ScrChild *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn);
/* remove-by-identity (child.off/removeListener): the listener is
 * borrowed, compared by pointer, never retained. */
void scr_child_off_spawn(ScrChild *c, ScrClosure *cb);
void scr_child_off_exit(ScrChild *c, ScrClosure *cb);
void scr_child_off_close(ScrChild *c, ScrClosure *cb);
void scr_child_off_error(ScrChild *c, ScrClosure *cb);
bool scr_child_ipc_present(ScrChild *c);
bool scr_child_ipc_connected(ScrChild *c);
/* node:cluster's internal protocol messages ({ cmd: "NODE_CLUSTER" })
 * travel on the same channel as user messages but are delivered to the
 * cluster unit instead of the program's 'message' listeners. The hooks are
 * installed once by scr_cluster_init; without them every message is a user
 * message, so a program that never names cluster keeps this unit's default
 * path. */
typedef bool (*ScrClusterIsInternalFn)(const ScrDyn *message);
typedef void (*ScrClusterDispatchFn)(ScrChild *child, ScrDyn *message);
void scr_child_set_cluster_hooks(ScrClusterIsInternalFn is_internal,
                                 ScrClusterDispatchFn dispatch);
typedef void (*ScrClusterListeningFn)(const char *address, double port, bool udp, bool v6, double fd);
extern SCR_TL ScrClusterListeningFn scr_cluster_listening_hook;
/* ChildProcess.stdio's length: 3 slots, plus the IPC slot of a forked
 * child (whose entry is null), as Node's own stdio array reports. */
double scr_child_stdio_len(ScrChild *c);
/* ChildProcess.stdio's one array per child: the compiler builds it on the
 * first read, stores it here, and answers it (+1) on every later read. */
bool scr_child_stdio_cached(ScrChild *c);
ScrArr *scr_child_stdio_cached_array(ScrChild *c); /* +1, or NULL */
void scr_child_stdio_store(ScrChild *c, ScrArr *array); /* retains */
/* subprocess.channel: the Control object (+1), undefined when the child
 * has no IPC channel, null once the channel is disconnected. The handle's
 * methods move the channel's keep-alive state, not the child's. */
ScrDyn *scr_child_channel(ScrChild *c);
void scr_child_channel_ref(ScrChild *c);
void scr_child_channel_unref(ScrChild *c);
bool scr_child_ipc_send(ScrChild *c, ScrStr *json);
bool scr_child_ipc_send_cb(ScrChild *c, ScrStr *json,
                           ScrClosure *cb /*moves*/, ScrIpcSendFn fn);
void scr_child_ipc_disconnect(ScrChild *c);
void scr_child_ipc_on_message(ScrChild *c, ScrClosure *cb /*moves*/,
                              ScrIpcMessageFn fn, bool once);
void scr_child_ipc_on_disconnect(ScrChild *c, ScrClosure *cb /*moves*/,
                                 bool once);
double scr_process_fork_target(double target_count);
bool scr_process_ipc_connected(void);
/* Whether this fork child opened its channel (process.send's presence in
 * a program with fork targets; disconnecting keeps it). */
bool scr_process_ipc_open(void);
bool scr_process_ipc_send(ScrStr *json);
bool scr_process_ipc_send_cb(ScrStr *json, ScrClosure *cb /*moves*/,
                             ScrIpcSendFn fn);
void scr_process_ipc_disconnect(void);
/* node:cluster's idempotent close, without process.disconnect's
 * ERR_IPC_DISCONNECTED for a channel that is already disconnected. */
void scr_process_ipc_close(void);
void scr_process_ipc_on_message(ScrClosure *cb /*moves*/,
                                ScrIpcMessageFn fn, bool once);
void scr_process_ipc_on_disconnect(ScrClosure *cb /*moves*/, bool once);
/* process.off / removeListener on the channel's listeners: the closure is
 * borrowed, and a missing channel is a no-op. */
void scr_process_ipc_off_message(ScrClosure *cb /*borrowed*/);
void scr_process_ipc_off_disconnect(ScrClosure *cb /*borrowed*/);
/* process.channel (Node's Control): undefined without a channel, null once
 * it is gone, else the cached object with ref()/unref(). +1. */
ScrDyn *scr_process_channel_value(void);
void scr_child_exit_thunk0(ScrClosure *cb, bool has_code, double code,
                            const char *signal_name);
void scr_child_err_thunk0(ScrClosure *cb, ScrStr *msg);
void scr_child_err_thunk_error(ScrClosure *cb, ScrStr *msg);
/* The stream surface: child.stdout/stderr answer +1 handles (NULL when
 * the slot was not piped — Node's null); listeners MOVE in and release
 * at EOF/exit-cleanup (post-'end' registrations release immediately and
 * never fire, the stdin rule). The runtime-provided data adapters cover
 * zero-param, Buffer, and string shapes; setEncoding uses the shared
 * StringDecoder core so split multibyte sequences remain intact.
 * Union-param listeners get compiler-emitted Buffer adapters. */
ScrChildStream *scr_child_stream_retain(ScrChildStream *s);
void scr_child_stream_release(ScrChildStream *s);
void *scr_child_stream_retain_v(void *p);
void scr_child_stream_release_v(void *p);
ScrChildStream *scr_child_stdout(ScrChild *c); /* +1, or NULL */
ScrChildStream *scr_child_stderr(ScrChild *c); /* +1, or NULL */
void scr_child_stream_on_data(ScrChildStream *s, ScrClosure *cb /*moves*/,
                               ScrChildStreamDataFn fn, bool once);
void scr_child_stream_on_data_str(ScrChildStream *s, ScrClosure *cb /*moves*/,
                                   ScrChildStreamDataStrFn fn, bool once);
void scr_child_stream_on_end(ScrChildStream *s, ScrClosure *cb /*moves*/, bool once);
ScrChildStream *scr_child_stream_set_encoding(ScrChildStream *s, ScrStr *enc); /* +1 */
/* pause(), resume(), isPaused() and readableFlowing: the entries of
 * scr_child.c's SCR_CHILD_STREAM_FLOW build (scr_child_flow.h), which a
 * program that calls one of them links in place of the default build. */
ScrChildStream *scr_child_stream_pause(ScrChildStream *s);  /* +1 */
ScrChildStream *scr_child_stream_resume(ScrChildStream *s); /* +1 */
bool scr_child_stream_is_paused(ScrChildStream *s);
double scr_child_stream_flowing(ScrChildStream *s); /* 0 false, 1 true, -1 null */
void scr_child_stream_thunk0(ScrClosure *cb, ScrBytes *chunk);
void scr_child_stream_thunk_bytes(ScrClosure *cb, ScrBytes *chunk);
void scr_child_stream_thunk_str(ScrClosure *cb, ScrStr *chunk);
ScrChildWriter *scr_child_writer_retain(ScrChildWriter *w);
void scr_child_writer_release(ScrChildWriter *w);
void *scr_child_writer_retain_v(void *p);
void scr_child_writer_release_v(void *p);
ScrChildWriter *scr_child_stdin(ScrChild *c); /* +1, or NULL */
bool scr_child_writer_write_string(ScrChildWriter *w, const ScrStr *data);
bool scr_child_writer_write_bytes(ScrChildWriter *w, const ScrBytes *data);
void scr_child_writer_end(ScrChildWriter *w);
void scr_child_writer_destroy(ScrChildWriter *w);
bool scr_child_writer_writable(ScrChildWriter *w);
void scr_child_writer_on_drain(ScrChildWriter *w, ScrClosure *cb /*moves*/, bool once);
void scr_child_writer_on_finish(ScrChildWriter *w, ScrClosure *cb /*moves*/, bool once);
void scr_child_writer_on_error(ScrChildWriter *w, ScrClosure *cb /*moves*/,
                               ScrChildErrFn fn, bool once);
/* The lifecycle members, Node's exact shapes (pinned by the corpus):
 * pid is undefined (has_pid false) exactly on spawn failure; exitCode is
 * null while running / after a signal death, the code after a normal
 * exit, -errno once a spawn failure settled; killed flips on any
 * successful kill() send (signal 0 included); kill answers false after
 * the reap or on spawn failure and throws the Unknown-signal TypeError
 * on bad names (may-throw); unref() drops the child from the loop's
 * keep-alive set (reffed_pending is the loop's liveness half; teardown
 * releases whatever the loop never reaped so the RC audit stays clean). */
bool scr_child_has_pid(ScrChild *c);
double scr_child_pid(ScrChild *c);
bool scr_child_has_exit_code(ScrChild *c);
double scr_child_exit_code(ScrChild *c);
bool scr_child_has_signal_code(ScrChild *c);
ScrStr *scr_child_signal_code(ScrChild *c); /* returns +1 */
bool scr_child_killed(ScrChild *c);
/* spawnfile / spawnargs: the file the child was started from and the file
 * followed by the arguments Node reports (a shell spawn reports the shell
 * and its invocation). Both answer +1 references. */
ScrStr *scr_child_spawnfile(ScrChild *c);
ScrArr *scr_child_spawnargs(ScrChild *c);
bool scr_child_kill(ScrChild *c, const ScrStr *signal);
bool scr_child_kill_num(ScrChild *c, double signum);
/* ChildProcess[Symbol.dispose](): sends SIGTERM while `killed` is false,
 * Node's dispose method; answers nothing. */
void scr_child_dispose(ScrChild *c);
void scr_child_unref(ScrChild *c);
void scr_child_ref(ScrChild *c);
/* Installs ChildProcess's checked-dynamic handle identity bridge. Emitted
 * programs call this only when the child_process surface is present. */
void scr_child_dyn_install(void);
/* Installs the builder of a failed spawn's 'error' object (errno, code,
 * syscall, path, spawnargs; one object for every listener). Called once at
 * start by a program that can register an 'error' listener on a child. */
void scr_child_error_event_install(void);
/* The installed builder (+1 error), NULL in a program that cannot register
 * an 'error' listener on a child. Read by the settle path. */
extern ScrError *(*scr_child_spawn_error_hook)(ScrChild *c);
void scr_child_on_dyn(ScrChild *child, ScrStr *event, ScrDyn *listener); /* borrowed */
/* Own properties JavaScript adds to a child (scr_dyn_handle_props.c,
 * linked only by programs that add them). scr_dyn_handle_props_install is
 * declared in scr_blob.h with the other handle entries. */
ScrDyn *scr_dyn_define_property_hp(ScrDyn *target, ScrDyn *key, ScrDyn *descriptor);
ScrDyn *scr_dyn_get_own_property_descriptor_hp(ScrDyn *target, ScrDyn *key);
ScrPromise *scr_dyn_promise_resolve_hp(ScrDyn *value, ScrDyn *reader);
void scr_child_on_dyn_hp(ScrChild *child, ScrStr *event, ScrDyn *listener);
/* Optional native-stream bridge. The table avoids a stream dependency
 * in programs that only use the child-process surface. */
/* readable/writable take the stream's class name (the constructor name
 * Node reports: Socket for child stdio, ReadableWorkerStdio and
 * WritableWorkerStdio for worker stdio). */
typedef struct ScrChildStreamOps {
  ScrStream *(*readable)(const char *cls);
  ScrStream *(*writable)(const char *cls, ScrClosure *, ScrStreamChunkInv, ScrClosure *,
      ScrStreamPlainInv);
  void *(*retain)(void *);
  void (*release)(void *);
  ScrTraceFn trace;
  bool (*push)(ScrStream *, ScrBytes *);
  bool (*end)(ScrStream *);
  void (*write_done)(ScrStream *, ScrError *);
  void (*final_done)(ScrStream *, ScrError *);
  /* Whether a chunk pushed now reaches a consumer of the Readable the parent
   * holds: it is flowing (a 'data' listener or resume()), a 'readable'
   * listener is attached, or a read was asked for. A holder that also
   * forwards the stream's bytes elsewhere pushes only while it does, so an
   * unread stream cannot grow without bound. NULL when the stream unit is
   * not linked. */
  bool (*wanted)(ScrStream *);
  /* Fails the bridged stream with an error no pending write owns: the pipe
   * failed after a write the writer accepted left bytes queued. The callee
   * keeps the error's reference. */
  void (*fail)(ScrStream *, ScrError *);
  /* Whether the bridged stream has closed (its 'close' was emitted or it was
   * destroyed): the child's 'close' waits for the stdio streams it holds, as
   * Node's maybeClose does. */
  bool (*closed)(ScrStream *);
  /* Resumes a bridged stream no consumer holds, so a child that exited
   * still reaches EOF and 'end' (Node's flushStdio). */
  void (*flush)(ScrStream *);
  /* Registers `cb` as the stream's first 'close' listener (the callee takes
   * the closure's reference). The stream unit owns the emitter call, so a
   * program that only spawns children does not link the events unit. */
  void (*on_close)(ScrStream *, ScrClosure *);
} ScrChildStreamOps;
extern const ScrChildStreamOps scr_stream_child_ops;
ScrDyn *scr_stream_dyn_view(ScrStream *stream); /* borrowed; +1 live method/property view */
void scr_child_dyn_streams_install(const ScrChildStreamOps *ops,
    ScrDyn *(*readable_box)(void *), ScrDyn *(*writable_box)(void *));
/* ── a child process a Node island made (the SCR_NODE_ISLANDS build) ─────
 * An island's ChildProcess that enters a native ChildProcess slot is held
 * as a ScrChild with no state of its own: its `island` member names the
 * island's object, and every entry point that takes a child, one of its
 * output streams or its input writer hands such a value to the table
 * below, which calls the island object's own member (scr_node_island_child.c,
 * linked only into programs with both Node islands and child_process). The
 * guards exist only in the SCR_NODE_ISLANDS build of scr_child.c and
 * scr_child_lifecycle.c, which programs with Node islands select; every
 * other program keeps the default objects. `island` is the same kind of
 * pointer for all three handles. */
enum {
  SCR_CHILD_EV_SPAWN = 0,
  SCR_CHILD_EV_EXIT,
  SCR_CHILD_EV_CLOSE,
  SCR_CHILD_EV_ERROR,
  SCR_CHILD_EV_MESSAGE,
  SCR_CHILD_EV_DISCONNECT,
  SCR_CHILD_EV_DATA,     /* a stream's 'data', chunks as Buffers */
  SCR_CHILD_EV_DATA_STR, /* a stream's 'data', chunks as strings */
  SCR_CHILD_EV_END,
  SCR_CHILD_EV_DRAIN,
  SCR_CHILD_EV_FINISH,
  SCR_CHILD_EV_WRITE_ERROR, /* the writer's 'error' */
};
enum {
  SCR_CHILD_PROP_PID = 0,
  SCR_CHILD_PROP_EXIT_CODE,
  SCR_CHILD_PROP_SIGNAL_CODE,
  SCR_CHILD_PROP_KILLED,
  SCR_CHILD_PROP_CONNECTED,
  SCR_CHILD_PROP_CHANNEL, /* created with an IPC channel */
  SCR_CHILD_PROP_SPAWNFILE,
  SCR_CHILD_PROP_WRITABLE, /* the writer's */
  SCR_CHILD_PROP_PAUSED,   /* a readable's isPaused() */
  SCR_CHILD_PROP_FLOWING,  /* a readable's readableFlowing: a number, 1 or 0; null is "no value" */
};
typedef struct ScrChildIslandOps {
  /* The handle that names `island` is being freed. */
  void (*drop)(void *island);
  /* Fills the child's three stdio handles from the island's (once). */
  void (*stdio)(ScrChild *child);
  /* emitter.on / once(event, listener): `fn` is the entry point's adapter
   * for `event` (NULL where the listener takes no argument). Moves cb. */
  void (*on)(void *island, int event, ScrClosure *cb, void *fn, bool once);
  void (*off)(void *island, int event, ScrClosure *cb); /* borrows cb */
  void (*on_dyn)(void *island, ScrStr *event, ScrDyn *listener);
  bool (*number)(void *island, int prop, double *value); /* false: null or undefined */
  bool (*boolean)(void *island, int prop);
  ScrStr *(*string)(void *island, int prop); /* +1; NULL: null or undefined */
  /* subprocess.channel as the island's own Control object (+1), undefined
   * when the child has none, null after a disconnect. */
  ScrDyn *(*channel)(void *island);
  ScrArr *(*spawnargs)(void *island);        /* +1 */
  bool (*kill)(void *island, const ScrStr *signal, double signum); /* signal NULL: the number */
  void (*call)(void *island, const char *method); /* a method without arguments or result */
  bool (*send)(void *island, ScrStr *json, ScrClosure *cb, ScrIpcSendFn fn); /* moves cb */
  void (*set_encoding)(void *island, ScrStr *encoding);
  bool (*write)(void *island, const ScrStr *text, const ScrBytes *bytes); /* one of the two */
  /* The general stream representation's writes into the writer: the
   * stream's write or final completes when the island's callback runs. */
  void (*bridge_write)(void *island, ScrStream *stream, ScrBytes *chunk,
                       const ScrChildStreamOps *stream_ops);
  void (*bridge_final)(void *island, ScrStream *stream, const ScrChildStreamOps *stream_ops);
  /* ChildProcess.stdio's length on the island's own object (3, or 4 for a
   * fork's IPC slot): read from the object's array, never synthesized. */
  double (*stdio_len)(void *island);
  /* ChildProcess.stdio's one array per child, as the compiler's cache keeps
   * it: the island's handle answers whether it stored one, that array (+1)
   * once it did, and the store itself (retains). The island's own object
   * keeps Node's array; this is the compiled program's view of it. */
  bool (*stdio_cached)(void *island);
  ScrArr *(*stdio_array)(void *island);                /* +1, or NULL */
  void (*stdio_store)(void *island, ScrArr *array);    /* retains */
} ScrChildIslandOps;
/* Defined by the SCR_NODE_ISLANDS build of scr_child.c; set with the first
 * island child a program adopts. */
extern const ScrChildIslandOps *scr_child_island_ops;
ScrChild *scr_child_island_new(void *island);             /* +1 */
ScrChildStream *scr_child_stream_island_new(void *island); /* +1 */
ScrChildWriter *scr_child_writer_island_new(void *island); /* +1 */
bool scr_children_reffed_pending(void);
void scr_children_teardown(void);
/* Node's signal-name table (scr_lib.c), shared with child.kill: the
 * resolved signal number, or -1 for names outside the table. */
int scr_signal_from_name(const ScrStr *signal);
int scr_signal_from_name_ci(const ScrStr *signal);
/* The reverse walk (spawnSync's result.signal): Node's spelling for the
 * host number, NULL outside the table. Static storage. */
const char *scr_signal_name(int sig);
/* The loop's half: pending() joins the exhaustion test (a live child
 * keeps the process alive, like Node); poll() reaps and fires. wait()
 * takes the loop's quiescent sleep while children are pending — it blocks
 * on the child watch (kqueue on BSD, pidfd epoll on Linux) up to
 * max_wait_ms (the next timer deadline), so a
 * child's NOTE_EXIT wakes the loop immediately; it returns false (and the
 * loop falls back to the ~1ms polling cap) when it can't wake for every
 * pending child: non-kqueue platforms, spawn failures awaiting their
 * first-pass settle, or a child whose exit filter could not be armed. */
bool scr_children_pending(void);
/* Work already queued in userspace: dispatch can progress without another
 * pipe/exit notification. Connected channels and blocked writes are not ready. */
bool scr_children_ready(void);
bool scr_children_failed_pending(void);
void scr_children_poll(void);
bool scr_children_wait(double max_wait_ms);
/* The loop reaches the functions above through this table. The child
 * unit installs it with the first spawned child or IPC channel, so
 * programs that never create either do not link the unit. */
typedef struct ScrLoopChildren {
  bool (*pending)(void);
  bool (*ready)(void);
  bool (*reffed_pending)(void);
  bool (*failed_pending)(void);
  /* The earliest exec/execFile timeout deadline among running children
   * (ms on the loop's clock), or -1 while none waits: the loop wakes for
   * it, and it keeps the loop alive like Node's un-unref'd timeout timer
   * even when the child itself is unref'd. */
  double (*next_deadline)(void);
  void (*poll)(void);
  bool (*wait)(double max_wait_ms);
  int (*wake_fd)(void);
  void (*teardown)(void);
} ScrLoopChildren;
void scr_loop_set_children(const ScrLoopChildren *hooks);

#endif /* SCR_CHILD_H */
