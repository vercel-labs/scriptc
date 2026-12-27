import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the int module decided never to throw. The conversions
 * are register operations (saturating float conversion, bitcasts) or fixed
 * arithmetic; the text conversion traps on a radix the producer validates,
 * which aborts rather than raising a catchable exception. */
export const intNeverThrow: readonly IrLibFn[] = [
  "int.i64ToU64",
  "int.u64ToI64",
  "int.i64ToF64",
  "int.u64ToF64",
  "int.f64ToI64",
  "int.f64ToU64",
  "int.f64BitsToU64",
  "int.u64BitsToF64",
  "int.i64ToBigInt",
  "int.u64ToBigInt",
  "int.bigIntToI64",
  "int.bigIntToU64",
  "int.i64ToString",
  "int.u64ToString",
];
