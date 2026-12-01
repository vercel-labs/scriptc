import type { SecureContext } from "node:tls";

const map = new Map<string, number>();
console.log(`empty: ${String(map.keys().next().value)}`);
console.log(`empty values: ${String(map.values().next().value)}`);
map.set("a", 1);
map.set("b", 2);
console.log(`first key: ${String(map.keys().next().value)}`);
console.log(`first value: ${String(map.values().next().value)}`);
map.delete("a");
map.set("a", 3);
console.log(`after delete/re-add: ${String(map.keys().next().value)}`);
map.delete("b");
console.log(`after delete first: ${String(map.keys().next().value)}`);
map.clear();
console.log(`cleared: ${String(map.values().next().value)}`);

// The shape portless reaches: a map whose value type is an opaque native
// handle has no boxed iterator, but the first key is still typed.
const contexts = new Map<string, SecureContext>();
console.log(`handles empty: ${String(contexts.keys().next().value)}`);

// A FIFO drain leaves tombstones ahead of the live head; the first key and
// value follow the live head across deletion, growth and clear.
const queue = new Map<number, number>();
for (let i = 0; i < 1000; i++) queue.set(i, i);
for (let i = 0; i < 500; i++) queue.delete(i);
console.log(`after half drain: ${String(queue.keys().next().value)} ${String(queue.values().next().value)} ${queue.size}`);
queue.delete(500);
console.log(`after next delete: ${String(queue.keys().next().value)}`);
queue.clear();
queue.set(7, 70);
console.log(`rebuilt: ${String(queue.keys().next().value)} ${String(queue.values().next().value)}`);

// Non-simple receivers keep the checked receiver read: an array index, a call
// result, a conditional, a record property and an optional chain.
const maps: Map<string, number>[] = [new Map([["slot", 9]])];
console.log(`array receiver: ${String(maps[0].keys().next().value)} ${String(maps[0].values().next().value)}`);
const makeMap = (): Map<string, number> => new Map([["made", 4]]);
console.log(`call receiver: ${String(makeMap().keys().next().value)}`);
const left = new Map([["left", 1]]);
const right = new Map([["right", 2]]);
const chooseLeft = true;
console.log(`conditional receiver: ${String((chooseLeft ? left : right).values().next().value)}`);
const holder = { queue: new Map([["held", 3]]) };
console.log(`record receiver: ${String(holder.queue.keys().next().value)}`);
const maybe: Map<string, number> | undefined = new Map([["opt", 5]]);
const noMap = (): Map<string, number> | undefined => undefined;
console.log(`optional receiver: ${String(maybe?.keys().next().value)} ${String(noMap()?.keys().next().value)}`);
const missing: Map<string, number>[] = [];
try {
  missing[0].keys();
  console.log("missing receiver: no throw");
} catch (error) {
  console.log(`missing receiver: ${(error as Error).name}`);
}
