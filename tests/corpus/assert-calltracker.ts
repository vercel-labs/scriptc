// @normalize-pid
import assert from "node:assert";

const seen: string[] = [];
process.emitWarning = (warning: unknown, type: unknown, code: unknown, ctor: unknown) => {
  seen.push([warning, type, code, ctor].map((part) => typeof part).join(","));
  const maker = ctor as () => void, made = ctor as new () => { calls: unknown; prototype: object };
  try { maker(); } catch (error) { seen.push("bare:" + (error as Error).name); }
  try { maker.call(Object.create(made.prototype)); } catch (error) { seen.push("bound:" + (error as Error).name); }
  seen.push("new:" + typeof new made().calls);
};
const tracker = new assert.CallTracker();
function add(a: number, b: number): number { return a + b; }
const tracked = tracker.calls(add, 2);
console.log("forwarded:", tracked(1, 2), tracked(3, 4), tracked(5, 6), tracked.name, tracked.length);
let extra = 0;
const counted = tracker.calls(1, (extra = 7));
counted();
console.log("extra:", extra, counted.name === "" ? "(unnamed)" : counted.name);
const holder = { base: 10, track(a: number): number { return this.base + a; } };
const bound = tracker.calls(holder.track);
const receiver = bound.call(holder, 5);
tracker.reset(bound);
console.log("receiver:", receiver, tracker.getCalls(bound).length, tracker.report().length);
for (const bad of [0, 1.5, 1_000_000_000_000]) {
  try { tracker.calls(add, bad); } catch (error) { const err = error as NodeJS.ErrnoException; console.log("bad:", err.code, err.message); }
}
try { tracker.verify(); } catch (error) { const err = error as unknown as { name: string; code: string; message: string; "actual 0": number }; console.log("verify:", err.name, err.code, err["actual 0"], err.message); }
console.log("warnings:", seen.join("|"));
