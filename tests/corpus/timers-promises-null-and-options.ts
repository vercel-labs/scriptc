// timers/promises setTimeout/setImmediate options: a `null` resolve value
// settles as null, the shorthand `{ ref }` option is the same as `{ ref: ref }`,
// and the options object's properties evaluate in the order the source writes
// them — `{ signal, ref }` runs the signal expression first.
import { setImmediate, setTimeout as sleep, scheduler } from "node:timers/promises";

const a = await sleep(1, null);
const b = await setImmediate(null);
console.log(a === null, b === null);

// The unref'd timer settles only because the held one keeps the loop alive.
const ref = false;
const held = sleep(20, "held");
console.log(await sleep(1, "ok", { ref }), await held);

const order: string[] = [];
const ac = new AbortController();
await sleep(1, "ord", {
  signal: (order.push("signal"), ac.signal),
  ref: (order.push("ref"), true),
});
console.log(order.join(","));

const waited: string[] = [];
await scheduler.wait(1, {
  signal: (waited.push("signal"), ac.signal),
  ref: (waited.push("ref"), true),
});
console.log(waited.join(","));

// A `ref` that may be undefined takes Node's default (true) on the undefined
// arm, keeps `false` on the other, and evaluates once.
let refReads = 0;
function maybeRef(unref: boolean): boolean | undefined {
  refReads++;
  return unref ? false : undefined;
}
const optional = maybeRef(false);
console.log(await sleep(1, "tick", { ref: optional }));
{
  const ref = maybeRef(false);
  console.log(await sleep(1, "tick", { ref }));
}
const heldAgain = sleep(20, "held");
console.log(await sleep(1, "unref", { ref: maybeRef(true) }), await heldAgain);
console.log(await sleep(1, "signal", { signal: ac.signal, ref: maybeRef(false) }), refReads);

// A dynamic (`any`) `ref` evaluates once, defaults `undefined` to `true`,
// and keeps `false` on the non-undefined branch.
let dynReads = 0;
function getDynRef(unref: boolean): any {
  dynReads++;
  return unref ? false : undefined;
}
{
  const ref = getDynRef(false);
  console.log(await sleep(1, "dyn-tick", { ref }));
}
console.log(await sleep(1, "dyn-call", { ref: getDynRef(false) }));
const heldDyn = sleep(20, "held");
console.log(await sleep(1, "dyn-unref", { ref: getDynRef(true) }), await heldDyn);
{
  const ref = getDynRef(false);
  console.log(await sleep(1, "dyn-signal", { signal: ac.signal, ref }), dynReads);
}
