import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the traceback module decided never to throw: capture only
 * walks the frames the runtime already holds. */
export const tracebackNeverThrow: readonly IrLibFn[] = ["traceback.capture"];
