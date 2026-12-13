import { BOOL, DYN } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The disposable builtin call slots. */
export const disposableSignatures = defineLibFnSignatures({
  /** DisposableStack (scr_symbol.c): a new stack handle; whether a value is
   * one; and `stack.use(value)` for a class instance, registering the
   * compiler's disposal function for it. The last throws Node's
   * ReferenceError on a disposed stack. */
  "disposable.stackNew": { argTypes: [], result: DYN },
  "disposable.stackIs": { argTypes: [DYN], result: BOOL },
  "disposable.stackUseCallback": { argTypes: [DYN, DYN, DYN], result: BOOL },
  /** AsyncDisposableStack (scr_async_disposable.c): the same three slots for
   * the async stack, whose `use` registers the async disposal method of its
   * resource. */
  "disposable.asyncStackNew": { argTypes: [], result: DYN },
  "disposable.asyncStackIs": { argTypes: [DYN], result: BOOL },
  "disposable.asyncStackUseCallback": { argTypes: [DYN, DYN, DYN], result: BOOL },
  "disposable.asyncStackUseFallback": { argTypes: [DYN, DYN, DYN], result: BOOL },
});
