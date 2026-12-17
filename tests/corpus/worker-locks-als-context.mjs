// A lock callback runs in the AsyncLocalStorage context of the request()
// call that queued it, as Node's wrapped callback does: two concurrent
// requests made under different stores each read their own store inside the
// granted callback, and a callback that awaits keeps that store across the
// suspension instead of reading the event loop's ambient one.
import { AsyncLocalStorage } from "node:async_hooks";
import { locks } from "node:worker_threads";

const als = new AsyncLocalStorage();
const seen = [];
const request = (label, store) =>
  als.run(store, () =>
    locks.request("als-context", () => {
      seen.push(`${label}:${als.getStore()}`);
      return label;
    }),
  );

const [one, two] = await Promise.all([request("one", "store-one"), request("two", "store-two")]);
console.log("results", one, two);
console.log("seen", seen.join(","));

const ordered = [];
const slow = als.run("store-slow", () =>
  locks.request("als-await", async () => {
    ordered.push(`before:${als.getStore()}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    ordered.push(`after:${als.getStore()}`);
    return "slow";
  }),
);
console.log("slow", await slow);
console.log("ordered", ordered.join(","));

// The store outside every request() is not what the callbacks see.
console.log("outer", String(als.getStore()), String(als.getStore()) === "store-two");
