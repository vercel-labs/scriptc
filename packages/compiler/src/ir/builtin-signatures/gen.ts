import { DYN, VOID } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The gen builtin call slots: the generator runtime's own hooks, which the
 * frontend calls where no generator method stands for them. */
export const genSignatures = defineLibFnSignatures({
  /** `yield*` parks the delegated step's IteratorResult object on the
   * GENERATOR just before the suspension that answers with it, so an untyped
   * consumer resumes with that object instead of a record of its value
   * (15.5.5 hands the delegate's object through unchanged). The step is a
   * dyn value the delegation loop still holds (borrowed); the runtime keeps
   * its own reference, and the next resume drops it. */
  "gen.parkDelegateResult": { argTypes: [DYN], result: VOID },
});
