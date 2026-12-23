// Node parity for the host-operation fixture: the same handler counts and
// settlements the C probe performs, through setHostOperationHandler.
import { setHostOperationHandler } from "@scriptc/experimental";
import { drain, run } from "./lib.ts";

let clipboardCalls = 0;
let resolveFirst: ((value: Uint8Array) => void) | undefined;

setHostOperationHandler("clipboard.read", () => {
  clipboardCalls++;
  if (clipboardCalls === 1) {
    return new Promise<Uint8Array>((resolve) => {
      resolveFirst = resolve;
    });
  }
  if (clipboardCalls === 2) return Promise.reject(new Error("nope"));
  if (clipboardCalls === 3) {
    return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
  }
  return Promise.resolve(new Uint8Array([0]));
});
setHostOperationHandler("http.request", () => Promise.resolve(new Uint8Array([9])));

const pending = run();
await new Promise<void>((resolve) => setTimeout(resolve, 0));
resolveFirst?.(new Uint8Array([7]));
await pending;
drain();
