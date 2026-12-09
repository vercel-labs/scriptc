import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the str module decided never to throw: counting and
 * reversing a string's code points reads the argument's bytes and allocates,
 * runs no program code and raises nothing. */
export const strNeverThrow: readonly IrLibFn[] = ["str.codePointCount", "str.reverseCodePoints"];
