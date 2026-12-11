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
