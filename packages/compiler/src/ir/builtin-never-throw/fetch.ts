import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the fetch module decided never to throw. */
export const fetchNeverThrow: readonly IrLibFn[] = [
  // The RequestInit dictionary allocates an object and stores the values it
  // was handed: no getter, conversion or program code runs.
  "fetch.requestInit",
  // The empty Headers builder allocates its pair list; the pairs' own
  // conversion (which can throw) is headersBuilderAdd's call.
  "fetch.headersBuilderNew",
];
