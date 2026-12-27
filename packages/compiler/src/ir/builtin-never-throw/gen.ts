import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the gen module decided never to throw. */
export const genNeverThrow: readonly IrLibFn[] = [
  // scr_gen_park_delegate_result retains the delegate's step in the running
  // generator's slot and drops the suspension before it: no program code
  // runs.
  "gen.parkDelegateResult",
];
