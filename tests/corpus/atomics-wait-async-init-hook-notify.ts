// A PROMISE init hook runs while the waitAsync result promise is created,
// before the waiter is registered (Node's order): its Atomics.notify finds
// nothing to wake and returns 0, and the wait then expires.
import { createHook } from "node:async_hooks";

const cells = new Int32Array(new SharedArrayBuffer(16));
let ran = false;
const hook = createHook({
  init(_id: number, type: string) {
    if (type !== "PROMISE" || ran) return;
    ran = true;
    console.log("notify", Atomics.notify(cells, 0, 1));
  },
});
hook.enable();
const waited = Atomics.waitAsync(cells, 0, 0, 10);
hook.disable();
const keepAlive = setTimeout(() => {}, 100);
if (waited.async) console.log("resolved", await waited.value);
clearTimeout(keepAlive);
