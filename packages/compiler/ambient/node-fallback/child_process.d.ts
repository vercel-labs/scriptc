/// <reference path="./stream.d.ts" />

/* node:child_process — the synchronous slice: spawnSync(command, args?)
 * runs the child to completion (posix_spawn + waitpid) with stdout/stderr
 * captured as UTF-8 bytes. The capture's TYPE is Node's: a string when the
 * options carry a string encoding, a Buffer without one
 * (`SpawnSyncReturns<Buffer>` in @types/node); reading the Buffer form is
 * the bytes<u8> Buffer reads fs uses. `status` is the exit code, or null
 * when the child died to a signal OR could not be spawned at all
 * (nonexistent binary, permission denied). A spawn failure is DATA on the
 * result, never a throw: `error` is the Error Node builds ("spawnSync
 * <file> ENOENT", `code` stamped, or ETIMEDOUT after a timeout kill) and
 * both outputs are "" (or an empty Buffer) where Node types them null
 * (SEMANTICS.md). */
declare module "child_process" {
  import type { Readable, Writable } from "stream";

  /* T is the capture type the options select. The default keeps a bare
   * `SpawnSyncReturns` annotation meaning the string form, as before. */
  export interface SpawnSyncReturns<T = string> {
    /* Node's result.pid: the child's id, 0 when the spawn itself failed. */
    readonly pid: number;
    readonly status: number | null;
    readonly stdout: T;
    readonly stderr: T;
    /* The termination signal's name ("SIGTERM", ...) when a signal
     * killed the child (a timeout's killSignal included), null otherwise
     * — Node's shape. */
    readonly signal: string | null;
    /* Node's spawn-failure carrier: a real Error ("spawnSync <file>
     * ENOENT", `code` stamped) when the spawn itself failed — status is
     * null and both outputs "" (or an empty Buffer) then — or ETIMEDOUT
     * after a timeout kill; undefined otherwise. */
    readonly error?: Error;
  }
  /* The supported options: encoding ("utf8"/"utf-8" — the only form that
   * makes stdout/stderr strings, exactly Node), timeout (ms — sends
   * killSignal at the deadline and the result carries error: ETIMEDOUT +
   * the signal, never a throw), killSignal (a signal NAME literal),
   * stdio ("ignore"/"inherit"/"pipe" or a 3-tuple of those — captures
   * read "" / an empty Buffer for non-piped streams), env (replaces the
   * child's environment), cwd (the child's directory), input (the string
   * piped to its stdin — `| undefined` means the option is absent, ""
   * pipes an empty stdin), shell (the complete command line in
   * `command`, with a statically empty args list, run by /bin/sh -c),
   * and windowsHide (a POSIX no-op).
   * The shell form takes no separate args: Node warns DEP0190 because it
   * concatenates them unescaped, and a native build has no warning
   * channel, so the compiler REFUSES `shell: true` with a non-empty args
   * list. */
  export interface SpawnSyncOptions {
    /* The capture's decoding. A Buffer encoding name makes stdout/stderr
     * the decoded strings; "buffer", null and an absent option keep
     * Node's Buffer capture. Any BufferEncoding spelling is accepted
     * (Node's own tables), and a value typed BufferEncoding is read at
     * the call. */
    encoding?: BufferEncoding | "buffer" | null;
    timeout?: number;
    killSignal?: string;
    /* Node's 1 MiB default bounds the combined stdout+stderr capture:
     * past it the child is killed and `error.code` is ENOBUFS, with a
     * null status (Node's spawnSync reading). The typed options record
     * does not carry maxBuffer — pass the options inline to set it. */
    maxBuffer?: number;
    /* null is Node's default (every slot piped); a null/undefined tuple
     * entry is the default "pipe" for that slot. */
    stdio?:
      | "pipe"
      | "ignore"
      | "inherit"
      | null
      | ("pipe" | "ignore" | "inherit" | null | undefined)[];
    env?: { [k: string]: string | undefined };
    cwd?: string;
    /* Piped to the child's stdin. undefined is an ABSENT option (no
     * pipe, fd 0 is /dev/null or inherited per stdio); "" is an EMPTY
     * stdin, which the child reads as immediate EOF — Node's reading. */
    input?: string | undefined;
    windowsHide?: boolean;
    /* Node's shell form: the complete command line in `command`, with
     * an empty args list, runs through /bin/sh -c, so quoting and
     * operators follow the shell's rules. A non-empty args list with
     * shell: true is a compile error (Node warns DEP0190 for unescaped
     * shell arguments). */
    shell?: boolean;
  }
  /* The Buffer form's named options type (@types/node's
   * SpawnSyncOptionsWithBufferEncoding): "buffer" and null both ask for
   * the unencoded capture. A TYPED value of this type is not a lowered
   * options record — pass the options inline. */
  export type SpawnSyncOptionsWithBufferEncoding = Omit<SpawnSyncOptions, "encoding"> & {
    encoding?: "buffer" | null;
  };
  export function spawnSync(
    command: string,
    args: string[] | undefined,
    options: SpawnSyncOptions & { encoding: BufferEncoding },
  ): SpawnSyncReturns<string>;
  export function spawnSync(
    command: string,
    args?: string[],
    options?: SpawnSyncOptions,
  ): SpawnSyncReturns<Buffer>;

  /* The named options interface for the string-encoding spawnSync form —
   * @types/node's SpawnSyncOptionsWithStringEncoding, narrowed to the
   * honestly-implemented members (killSignal keeps the inline literal
   * form). VALUES of this type are a real record (type-mapper.ts
   * interns the shape), so a typed const or a runner function's options
   * parameter flows to spawnSync at runtime with its members read at the
   * call. */
  export interface SpawnSyncOptionsWithStringEncoding {
    encoding: BufferEncoding;
    cwd?: string;
    /* A REPLACEMENT environment; an absent member inherits ours. */
    env?: { [key: string]: string | undefined };
    input?: string;
    stdio?:
      | "pipe"
      | "ignore"
      | "inherit"
      | null
      | ("pipe" | "ignore" | "inherit" | null | undefined)[];
    timeout?: number;
    windowsHide?: boolean;
    /* Read at the call. The call then takes the command-line form only:
     * a statically non-empty args list is a compile error (Node warns
     * DEP0190 for unescaped shell arguments). */
    shell?: boolean;
  }

  /* The asynchronous slice: spawn with stdio "ignore"/"inherit"/fd/"pipe"
   * tuples (piped stdin is writable through child.stdin; piped stdout/stderr
   * deliver through child.stdout/stderr) and the terminal events. "exit"
   * fires once with the exit code, or
   * null when the child died to a signal; "error" fires ONLY when the
   * child could not be spawned at all (Node's split: a spawn failure
   * emits "error" and never "exit"). "close" fires after exit/error and
   * every piped stdio handle reaches EOF. Exit/close listeners may take
   * Node's code and signal parameters. `on`/`once` return void here (Node
   * returns the child; chaining is fenced). The event loop keeps the process
   * alive until every spawned child is reaped, like Node — reaping polls at
   * loop quiescence (SEMANTICS.md documents the divergence). An "error"
   * event with no registered listener prints the error and exits 1,
   * exactly the unhandled-'error' EventEmitter behavior. */
  /* The piped child stdin is the node:stream Writable Node's typings give
   * it, so it flows into any Writable slot and back. Members the direct
   * handle does not lower (the underscored hooks, cork, an encoding, a
   * third argument) typecheck and need the general stream
   * representation. */
  export interface ChildStdin extends Writable {}

  /* The piped child output is the node:stream Readable Node's typings
   * give it. The direct handle delivers one chunk per pipe read (a
   * Buffer, or a string after setEncoding); the rest of the Readable
   * surface typechecks and needs the general stream representation to
   * lower. */
  export interface ChildStdout extends Readable {}

  /* Node's IPC Control object: the channel's own keep-alive switch,
   * independent of the ChildProcess ref()/unref() pair above. */
  export interface Control {
    ref(): void;
    unref(): void;
  }

  export interface ChildProcess extends Disposable {
    ref(): void;
    on(event: "spawn", listener: () => void): this;
    once(event: "spawn", listener: () => void): this;
    /* The exit listener may also take Node's second parameter — the
     * terminating signal's name, null for a normal exit. */
    on(event: "exit", listener: (code: number | null, signal: string | null) => void): this;
    on(event: "close", listener: (code: number | null, signal: string | null) => void): this;
    on(event: "error", listener: (err: Error) => void): this;
    once(event: "exit", listener: (code: number | null, signal: string | null) => void): this;
    once(event: "close", listener: (code: number | null, signal: string | null) => void): this;
    once(event: "error", listener: (err: Error) => void): this;
    /* The message listener takes Node's second parameter, the handle sent
     * with the message: always undefined here, because handle transfer has
     * no lowering. */
    on(event: "message", listener: (message: any, sendHandle?: any) => void): this;
    on(event: "disconnect", listener: () => void): this;
    once(event: "message", listener: (message: any, sendHandle?: any) => void): this;
    once(event: "disconnect", listener: () => void): this;
    /* off/removeListener remove by FUNCTION IDENTITY — pass the same
     * function value (a const binding) that was registered. */
    off(event: "spawn", listener: () => void): this;
    off(event: "exit", listener: (code: number | null, signal: string | null) => void): this;
    off(event: "close", listener: (code: number | null, signal: string | null) => void): this;
    off(event: "error", listener: (err: Error) => void): this;
    removeListener(event: "spawn", listener: () => void): this;
    removeListener(
      event: "exit",
      listener: (code: number | null, signal: string | null) => void,
    ): this;
    removeListener(
      event: "close",
      listener: (code: number | null, signal: string | null) => void,
    ): this;
    removeListener(event: "error", listener: (err: Error) => void): this;
    /* EventEmitter's removal and counting, as Node's class (which extends
     * EventEmitter and inherits them) answers: no argument clears every
     * event, a name clears that event, and listenerCount answers the live
     * count for it. */
    removeAllListeners(event?: string): this;
    listenerCount(event: string, listener?: (...args: any[]) => void): number;
    /* The lifecycle members, Node's exact shapes: pid is undefined exactly
     * when the spawn failed; exitCode is null while running, the code
     * after a normal exit, null for a signal death, and -errno once a
     * spawn failure's "error" event has fired; kill resolves signal names
     * through Node's table (unknown names throw the Unknown signal
     * TypeError), answers true when the signal was sent, false once the
     * child was reaped (or never spawned), and sets `killed` on success;
     * unref() drops the child from the event loop's keep-alive set (it is
     * still reaped while the loop runs for other reasons — SEMANTICS.md
     * has the reap story). */
    readonly pid: number | undefined;
    readonly exitCode: number | null;
    /* signalCode is the signal that terminated the child, null while it
     * runs, after a normal exit, and after a spawn failure. */
    readonly signalCode: string | null;
    readonly killed: boolean;
    /* spawnfile is the file the child was started from and spawnargs that
     * file followed by its arguments, both as Node reports them: a shell
     * spawn names the shell and its invocation. */
    readonly spawnfile: string;
    readonly spawnargs: string[];
    kill(signal?: string | number): boolean;
    unref(): void;
    /* The IPC channel: undefined when the child has none (every spawn),
     * the Control object with a fork, and null once it disconnects. */
    readonly channel?: Control | null;
    readonly connected: boolean;
    /* send(message[, sendHandle[, options]][, callback]). A sendHandle
     * (a net.Socket, net.Server or dgram.Socket transferred over the
     * channel) has no lowering, so the sendHandle slot takes only null
     * (Node treats null and undefined alike); a non-nullish one is refused
     * where it is written. A function in the sendHandle or options slot is
     * the callback, as Node's own argument shuffling decides. The options
     * slot takes a record; keepOpen only matters with a transferred handle,
     * so the record is accepted and has no effect. */
    send(
      message: object,
      sendHandleOrCallback?: null | ((error: Error | null) => void),
      optionsOrCallback?: object | null | ((error: Error | null) => void),
      callback?: (error: Error | null) => void,
    ): boolean;
    disconnect(): void;
    [Symbol.dispose](): void;
    /* The piped streams — non-null exactly when the matching stdio slot
     * was "pipe" (Node's shape; the node:stream classes, narrowed to the
     * members the direct handles deliver). */
    readonly stdin: ChildStdin | null;
    readonly stdout: ChildStdout | null;
    readonly stderr: ChildStdout | null;
    /* Node's stdio array: the piped handles at their slots — the same
     * objects as stdin/stdout/stderr, so `child.stdio[1] === child.stdout`
     * — and null for every slot that is not a pipe. A forked child has a
     * fourth, IPC slot, which Node reports as null too, so the array's
     * length is the child's stdio slot count: 3 for spawn and the
     * exec/execFile children, 4 for a fork. */
    readonly stdio: (ChildStdin | ChildStdout | null)[];
  }
  export interface SpawnOptions {
    /* The 3-tuple form admits number fds in the stdout/stderr slots —
     * openSync results dup2'd into the child (the daemon-log idiom
     * ["ignore", logFd, logFd]) — and "pipe" there too (child.stdout/
     * child.stderr streams); "pipe" in the stdin slot exposes
     * child.stdin. A fourth "ipc" slot opens a channel: the child gets
     * process.send through it, and the ChildProcess exposes send,
     * disconnect, connected, and the message and disconnect events. */
    stdio?:
      | "ignore"
      | "inherit"
      | "pipe"
      | null
      | ("ignore" | "inherit" | "pipe" | "ipc" | number | null | undefined)[];
    /* detached gives the child its own session and process group
     * (POSIX_SPAWN_SETSID); env REPLACES the child environment; cwd
     * sets its working directory; windowsHide is a POSIX no-op; shell
     * runs the complete command string through /bin/sh or cmd.exe (with
     * an empty args list — a non-empty one is a compile error, because
     * Node warns DEP0190 for unescaped shell arguments). */
    detached?: boolean;
    env?: { [k: string]: string | undefined };
    cwd?: string;
    windowsHide?: boolean;
    shell?: boolean;
    /* spawn's deadline and cancellation. timeout kills the child with
     * killSignal (SIGTERM without one) that many milliseconds after the
     * launch; an absent, nullish or non-positive timeout arms no timer.
     * killSignal is a signal name in any case (or a signal number).
     * signal's abort kills the child the same way and emits an AbortError
     * (code ABORT_ERR) with the signal's reason as its cause. */
    timeout?: number;
    killSignal?: string | number;
    signal?: AbortSignal;
  }
  export function spawn(command: string, args?: string[], options?: SpawnOptions): ChildProcess;
  export function spawn(command: string, options?: SpawnOptions): ChildProcess;

  export function fork(
    modulePath: string | URL,
    args?: string[],
    options?: {
      cwd?: string;
      env?: { [k: string]: string | undefined };
      execArgv?: string[];
      silent?: boolean;
      stdio?:
        | "pipe"
        | "ignore"
        | "inherit"
        | null
        | ("pipe" | "ignore" | "inherit" | "ipc" | null | undefined)[];
      serialization?: "json" | "advanced";
      windowsHide?: boolean;
    },
  ): ChildProcess;

  /* The synchronous exec pair: execFileSync runs a file directly (no
   * shell), execSync runs a command through /bin/sh -c. Both capture
   * stdout and THROW on a non-zero exit / signal death — the Error's
   * message is Node's "Command failed: <cmd>" (with the captured stderr
   * appended). The result is Node's: a Buffer without an encoding option
   * ("buffer"/null included) and the decoded string with a Buffer
   * encoding name. Supported options: encoding (any BufferEncoding
   * spelling, or a value typed BufferEncoding read at the call), cwd, env
   * (REPLACES the child environment), input (fed to stdin), timeout (ms —
   * SIGTERMs the child, then throws ETIMEDOUT), stdio ("pipe"/"ignore" or
   * a 3-tuple of those — the default captures stderr AND echoes it to the
   * parent, like Node), and maxBuffer. Node's status/stdout/stderr error
   * properties are not carried (SEMANTICS.md). */
  interface ExecSyncOptions {
    encoding?: BufferEncoding | "buffer" | null;
    cwd?: string;
    env?: { [k: string]: string | undefined };
    input?: string;
    timeout?: number;
    stdio?: "pipe" | "ignore" | "inherit" | ("pipe" | "ignore" | "inherit")[];
    maxBuffer?: number;
    killSignal?: string;
    windowsHide?: boolean;
    /* Runs the complete command line through /bin/sh -c; it takes an
     * empty args list (Node warns DEP0190 for unescaped shell args). */
    shell?: boolean;
  }
  /* The named options interface for the string-encoding exec form —
   * @types/node's ExecFileSyncOptionsWithStringEncoding, narrowed to the
   * honestly-implemented members. VALUES of this type are a real record
   * (type-mapper.ts interns the shape), so a typed const or a runner function's
   * options parameter flows to execFileSync at runtime — the windows-ca
   * command-runner idiom. */
  export interface ExecFileSyncOptionsWithStringEncoding {
    encoding: BufferEncoding;
    cwd?: string;
    input?: string;
    timeout?: number;
    stdio?: "pipe" | "ignore" | "inherit" | ("pipe" | "ignore" | "inherit")[];
    maxBuffer?: number;
    windowsHide?: boolean;
  }
  /* The Buffer form's named options type (@types/node's
   * ExecSyncOptionsWithBufferEncoding): "buffer" and null ask for the
   * unencoded capture. A TYPED value of this type is not a lowered
   * options record — pass the options inline. */
  export type ExecSyncOptionsWithBufferEncoding = Omit<ExecSyncOptions, "encoding"> & {
    encoding?: "buffer" | null;
  };
  export function execFileSync(
    file: string,
    args: string[] | undefined,
    options: ExecSyncOptions & { encoding: BufferEncoding },
  ): string;
  export function execFileSync(file: string, args?: string[], options?: ExecSyncOptions): Buffer;
  export function execSync(command: string): Buffer;
  export function execSync(
    command: string,
    options: ExecSyncOptions & { encoding: BufferEncoding },
  ): string;
  export function execSync(command: string, options?: ExecSyncOptions): Buffer;
  /* The async pair's options: both captures are decoded as utf8, so the
   * encoding member keeps the utf8-only type (a non-utf8 name fences).
   * `env` REPLACES the child environment, `timeout` is an unsigned-integer
   * deadline in milliseconds that destroys the capture streams and sends
   * `killSignal` (a signal name from Node's table, matched without case;
   * SIGTERM when absent), and `maxBuffer` bounds the capture. */
  export interface ExecAsyncOptions extends Omit<ExecSyncOptions, "encoding"> {
    encoding?: "utf8" | "utf-8";
    /* Aborts the call: the callback receives an AbortError with empty
     * captures, as @types/node's CommonExecOptions.signal does. */
    signal?: AbortSignal;
  }
  export type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;
  /* The callback form starts an asynchronous child and captures utf8
   * stdout/stderr. The no-callback overload remains for util.promisify's
   * static target recognition; reached no-callback calls still fence. */
  export function execFile(file: string, callback: ExecFileCallback): ChildProcess;
  export function execFile(
    file: string,
    args: string[] | null,
    callback: ExecFileCallback,
  ): ChildProcess;
  export function execFile(
    file: string,
    args: string[] | null,
    options: ExecAsyncOptions,
    callback: ExecFileCallback,
  ): ChildProcess;
  export function execFile(
    file: string,
    args?: string[] | null,
    options?: ExecAsyncOptions,
  ): unknown;
  /* The async shell form. The callback forms lower like execFile's, with
   * the command line run by /bin/sh -c, and util.promisify recognizes it
   * statically, as it does execFile; reached calls without a callback
   * fence at their site. */
  export function exec(
    command: string,
    options?: ExecAsyncOptions | ((error: Error | null, stdout: string, stderr: string) => void),
    callback?: (error: Error | null, stdout: string, stderr: string) => void,
  ): ChildProcess;
}

declare module "node:child_process" {
  export * from "child_process";
}
