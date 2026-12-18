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
// An immediate and a timeout from the main module have no fixed mutual
// order: Node 24.22.1 flips them between runs (31 timeout-first / 19
// immediate-first in 50 runs), and scriptc's binary is always
// immediate-first. Print the two results in a fixed order once both have
// run, so the row checks both callbacks without betting on the race.
const ran: string[] = [];
const both = (): void => {
  if (ran.length === 2) console.log(ran.sort().join(","));
};
setGlobal((x: string) => {
  ran.push("immediate " + x);
  both();
}, "arg");
timers.setTimeout(() => {
  ran.push("timeout ran");
  both();
}, 1);

const clear = timers.clearImmediate;
const cleared = timers.setImmediate(() => console.log("never"));
clear(cleared);
console.log("sync end");
