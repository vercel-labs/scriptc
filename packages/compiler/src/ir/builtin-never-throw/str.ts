import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the str module decided never to throw. */
export const strNeverThrow: readonly IrLibFn[] = [
  // Canary's string helpers.
  "str.codePointCount",
  "str.reverseCodePoints",
  // Code-point and raw-byte reads answer sentinels for out-of-range indices.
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
