import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the js module decided never to throw: `typeof` reads a
 * value's tag, or its cell's kind, and runs no compiled program code. */
export const jsNeverThrow: readonly IrLibFn[] = ["js.typeof"];
