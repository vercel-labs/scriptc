// Widely separated 64-bit keys: a 32-bit target must validate the key
// spread in 64 bits before narrowing it to size_t, and otherwise keep the
// map on the general (hashed) path rather than allocate a truncated table.
const FAR = 4503599627370496; // 2^52
const m = new Map<number, number>();
m.set(-FAR, -1);
m.set(0, 0);
m.set(FAR, 1);
const s = new Set<number>([-FAR, FAR, FAR - 1]);
m.delete(0);
let sum = 0;
for (const v of m.values()) sum += v;
console.log(
  "wide-spread",
  m.size,
  m.get(-FAR),
  m.get(FAR),
  m.has(0),
  sum,
  s.size,
  s.has(FAR - 1),
  [...m.keys()].join(","),
);
