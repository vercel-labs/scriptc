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
