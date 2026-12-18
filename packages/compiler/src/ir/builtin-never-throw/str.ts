import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the str module decided never to throw. */
export const strNeverThrow: readonly IrLibFn[] = ["str.codePointCount", "str.reverseCodePoints"];
