import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the num module decided never to throw. The digit forms
 * trap on an out-of-range digit count, which aborts rather than raising a
 * catchable exception. */
export const numNeverThrow: readonly IrLibFn[] = [
  "num.f64ShortestDigits",
  "num.f32ShortestDigits",
  "num.f64FixedEven",
  "num.f64ExpEven",
];
