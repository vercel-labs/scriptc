import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the js module decided never to throw: `typeof` reads a
 * value's kind and answers an immortal static string, running no program
 * code. */
export const jsNeverThrow: readonly IrLibFn[] = ["js.typeof"];
