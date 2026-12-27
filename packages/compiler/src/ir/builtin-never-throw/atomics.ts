import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the atomics module decided never to throw. */
export const atomicsNeverThrow: readonly IrLibFn[] = [
  // scr_atomics_wait_async_promise moves the promise the pending
  // Atomics.waitAsync stored into the caller's record and clears the slot: a
  // reference move, with no error and no program code.
  "atomics.waitAsyncPromise",
];
