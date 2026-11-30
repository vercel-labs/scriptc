// The timer functions and process.nextTick as values in TypeScript: one
// interned function per name in the runtime, so identity holds across the
// module and global spellings, and .name/.length are Node's. A value called
// later runs what the direct call runs.
import * as timers from "node:timers";

const setNow = timers.setImmediate;
const setGlobal = globalThis.setImmediate;
console.log(typeof setNow, setNow.name, setNow.length);
console.log(setNow === setGlobal, timers.setImmediate === setNow);
console.log(timers.clearImmediate.name, timers.clearImmediate.length);
console.log(typeof globalThis.clearImmediate, typeof globalThis.setTimeout);
console.log(typeof globalThis.setInterval, typeof globalThis.clearTimeout);
console.log(typeof globalThis.clearInterval, typeof process.nextTick);
console.log(process.nextTick.name, process.nextTick.length);

const tick = process.nextTick;
tick((a: string, b: number) => console.log("tick", a, b), "one", 2);
setGlobal((x: string) => console.log("immediate", x), "arg");
timers.setTimeout(() => console.log("timeout ran"), 1);

const clear = timers.clearImmediate;
const cleared = timers.setImmediate(() => console.log("never"));
clear(cleared);
console.log("sync end");
