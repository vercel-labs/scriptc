import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the str module decided never to throw. The code-point
 * and raw-byte reads answer sentinels for out-of-range indices. */
export const strNeverThrow: readonly IrLibFn[] = [
  "str.cmpBytes",
  "str.cpLen",
  "str.cpAtIndex",
  "str.cpCodeAtIndex",
  "str.cpSlice",
  "str.cpIndexOf",
  "str.fromCodePoint",
  "str.byteAt",
  "str.byteSlice",
  "str.runeAtByte",
  "str.fromBytesRaw",
  "str.toBytesRaw",
];
