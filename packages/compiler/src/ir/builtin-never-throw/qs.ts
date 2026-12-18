import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the querystring module decided never to throw. */
export const qsNeverThrow: readonly IrLibFn[] = [
  // scr_qs_parse_dyn scans the query with the built-in decoder and builds the
  // null-prototype dictionary from the pairs. It calls no decoder the program
  // supplied (that is qs.parseDynCustom) and raises no error; a failed
  // allocation ends the process.
  "qs.parseDyn",
];
