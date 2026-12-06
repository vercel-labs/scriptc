import { arrayOf, BOOL, DYN, VOID } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The abort builtin call slots.
 *
 * The signal and controller handles stay checked-dynamic values (their
 * identity, reason and listener state are the runtime's), but the fixed
 * member surface is a typed native call: the runtime validates the
 * receiver and answers the member's declared type, so these rows are
 * static ops rather than dynamic property reads and invokes. */
export const abortSignatures = defineLibFnSignatures({
  "abort.controllerNew": { argTypes: [], result: DYN },
  "abort.signalIs": { argTypes: [DYN], result: BOOL },
  "abort.timeout": { argTypes: [DYN], result: DYN },
  "abort.now": { argTypes: [DYN], result: DYN },
  "abort.any": { argTypes: [DYN], result: DYN },
  /** AbortSignal.any over an array literal of signals: a native array of
   * dyn elements, so a typed call never builds a checked-dynamic array. */
  "abort.anyArray": { argTypes: [arrayOf(DYN)], result: DYN },
  /** AbortController.signal: +1 AbortSignal handle, or NULL with Node's
   * TypeError pending for a receiver that is not a controller. */
  "abort.controllerSignal": { argTypes: [DYN], result: DYN },
  /** AbortController.abort(reason?): `reason` is dyn undefined for the
   * default AbortError. */
  "abort.controllerAbort": { argTypes: [DYN, DYN], result: VOID },
  /** AbortSignal accessors: `aborted` is the bool, `reason` (+1) the
   * abort reason or undefined, and `onabort` (+1) the handler value. */
  "abort.signalAborted": { argTypes: [DYN], result: BOOL },
  "abort.signalReason": { argTypes: [DYN], result: DYN },
  "abort.signalOnAbort": { argTypes: [DYN], result: DYN },
  "abort.signalOnAbortSet": { argTypes: [DYN, DYN], result: VOID },
  /** AbortSignal.throwIfAborted(): throws the reason when aborted. */
  "abort.signalThrowIfAborted": { argTypes: [DYN], result: VOID },
  /** The EventTarget methods on a signal: the listener arguments cross as
   * dyn values so functions and listener objects keep identity, and
   * `options` is dyn undefined when omitted. */
  "abort.signalAddEventListener": { argTypes: [DYN, DYN, DYN, DYN], result: VOID },
  "abort.signalRemoveEventListener": { argTypes: [DYN, DYN, DYN, DYN], result: VOID },
  "abort.signalDispatchEvent": { argTypes: [DYN, DYN], result: BOOL },
});
