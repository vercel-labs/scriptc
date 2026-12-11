// A direct-index window may not push its base past -2^53, where an int64
// base is no longer an exact double: the integer rebuild and the double
// lookup would place a key in different slots, and clear() could release a
// value whose index entry is still reachable. This window uses an odd
// cushion (131 keys), then clears and probes every key.
const K0 = -9007199254740992; // -2^53
const m = new Map<number, string>();
for (let i = 0; i < 131; i++) m.set(K0 + i, `v${i}`);
const first = m.get(K0);
const middle = m.get(K0 + 65);
const last = m.get(K0 + 130);
const beyond = m.has(K0 + 131);
const keys: number[] = [];
for (const k of m.keys()) keys.push(k);
m.delete(K0 + 65);
m.clear();
let stale = 0;
for (let i = 0; i < 131; i++) if (m.has(K0 + i)) stale++;
m.set(K0, "again");
console.log("exact-base", m.size, first, middle, last, beyond, keys.length, keys[0], keys[130], stale, m.get(K0));
