import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the wrapper module decided never to throw. */
export const wrapperNeverThrow: readonly IrLibFn[] = [
  // scr_js_wrapper_install_constructors records the program's compiled
  // constructor for one wrapper kind and seeds the prototype the runtime
  // built, whose members it filled itself. The first install for a kind
  // stands, and no program code runs.
  "wrapper.installConstructors",
];
