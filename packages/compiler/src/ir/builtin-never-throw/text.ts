import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the text module decided never to throw. */
export const textNeverThrow: readonly IrLibFn[] = [
  // scr_text_encode_into_str writes the two counts of the typed encodeInto
  // into the slots the compiler allocated: the walk runs no program code, a
  // destination that is not a u8 byte view ends the process at the entry's
  // own check, and running out of memory ends it too. The call reports no
  // error the emitter could deliver.
  "text.encodeIntoStr",
  // The decoder state object and its property flags: an object allocation
  // and a truthiness test, no program code and no error the emitter could
  // deliver.
  "text.decoderState",
  "text.decoderFlagValue",
  // scr_str_includes searches two borrowed byte strings for a substring; it
  // runs no program code (both arguments are STRING) and raises nothing.
  "string.includes",
  // scr_dyn_new_obj allocates the empty streaming state the constructor
  // stores: it runs no program code and raises no catchable error.
  "text.decoderState",
  // scr_dyn_truthy applies JavaScript's ToBoolean to the option value; it
  // calls no valueOf/toString and raises nothing.
  "text.decoderFlagValue",
];
