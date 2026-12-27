import { arrayOf, STRING } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The traceback builtin call slots. `traceback.capture` reads the running
 * source frames (scr_traceback.c); a module that calls it carries the
 * compiler's frame-push instrumentation. */
export const tracebackSignatures = defineLibFnSignatures({
  "traceback.capture": { argTypes: [], result: arrayOf(STRING) },
});
