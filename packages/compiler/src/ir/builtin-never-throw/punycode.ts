import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the punycode module decided never to throw. */
export const punycodeNeverThrow: readonly IrLibFn[] = [
  // scr_punycode_warn_deferred latches the module's first load and queues the
  // DEP0040 report on the next tick: it returns before any report runs, so
  // the call itself delivers no error.
  "punycode.warnDeferred",
];
