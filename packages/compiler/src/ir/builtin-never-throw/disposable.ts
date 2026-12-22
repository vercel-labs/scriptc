import type { IrLibFn } from "../builtin-signatures.js";

export const disposableNeverThrow: readonly IrLibFn[] = [
  "disposable.asyncStackNew",
  "disposable.asyncStackIs",
];
