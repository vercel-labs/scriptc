import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the array module decided never to throw. */
export const arrayNeverThrow: readonly IrLibFn[] = [
  // `value instanceof C` for a function-local class that extends Array: a
  // class-descriptor comparison and, for a live instance, a read of the
  // class value the instance carries. No allocation, no program code.
  "array.dynIsClassValue",
];
