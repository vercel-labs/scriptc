import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the process module decided never to throw. */
export const processNeverThrow: readonly IrLibFn[] = [
  // Reads the monotonic clock and boxes it into one bigint; only an
  // out-of-memory allocation failure stops it, and that traps.
  "process.hrtimeBigInt",
  "process.finalization",
  // Builds the flags object once from constants and retains it.
  "process.features",
  // scr_cpu_usage_field reads the number cpuDynPrepare just stored; the
  // validation already ran, so the read cannot raise.
  "process.cpuDynField",
  // The capture-callback flag and the two process flags are plain reads
  // of thread-local state; no allocation and no program code runs.
  "process.hasUncaughtCapture",
  "process.debugPort",
  "process.sourceMapsEnabled",
  // Reads the fork channel registry and answers undefined, null or the
  // retained Control object; a plain process has no channel.
  "process.channel",
  // The stream object a descriptor the program already holds names: a cache
  // lookup and a retain, with no allocation, coercion or program code. The
  // cursor methods use it to reach the same object process.stdio answers.
  "process.stdioOf",
  // process.stdin.ref()/unref(): plain thread-local flag writes that keep
  // the loop's stdin keep-alive in step with Node's handle refcount. No
  // allocation, coercion or program code runs.
  "stdin.ref",
  "stdin.unref",
  // The retained frozen config object (built once in scr_process_config);
  // a plain read that cannot raise.
  "process.configValue",
  // process.off('message'|'disconnect', listener): the entry leaves the
  // channel's list, or a process without a channel answers without one.
  "process.offMessage",
  "process.offDisconnect",
  // Reads of descriptor state: the descriptor a stream object names, whether
  // it is a terminal, and the terminal's dimensions. Plain reads of the
  // runtime's stream state and ioctl answers; no allocation, coercion or
  // program code runs.
  "process.stdioFdOf",
  "process.isTTYOf",
  "process.columnsOf",
  "process.rowsOf",
  "process.stdinRawMode",
  // Registers a resize (SIGWINCH) handler for a descriptor; the list grows
  // with realloc, whose failure aborts, and no JS value is coerced.
  "stdio.onResize",
  // Stores the decoder's encoding: a retain of the string and the release
  // of the previous one; the encoding was validated by the caller.
  "stdin.setEncoding",
  // Registers a data listener in the stdin list: the entry is copied into the
  // list and the list grows with realloc, whose failure ends the process. The
  // callback runs when a chunk arrives, not in this call.
  "stdin.onDataDyn",
];
