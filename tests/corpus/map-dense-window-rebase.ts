// Number-keyed Map/Set direct-index windows: a sliding key window moves the
// runtime's direct index base, so the inlined entry lookups must follow it.
// Covers a base far from zero, a window crossing zero, deletes and
// re-inserts, iteration order, same-size reads, clear and reuse, and the
// SameValueZero edge (-0 is stored as +0, NaN is one key).
const m = new Map<number, number>();
let sum = 0;
for (let i = 0; i < 60000; i++) {
  m.set(i + 1000000, i);
  if (i >= 700) m.delete(i - 700 + 1000000);
  if (i % 512 === 0) for (const v of m.values()) sum += v % 13;
}
sum += (m.get(1000000 + 59999) ?? 0) + (m.get(1000000 + 59000) ?? 0);
console.log("map", sum, m.size, m.has(1000000 + 59999), m.has(1000000));

const st = new Set<number>();
let hits = 0;
for (let i = 0; i < 60000; i++) {
  st.add(i - 30000);
  if (i >= 500) st.delete(i - 500 - 30000);
  if (st.has(i - 250 - 30000)) hits++;
}
console.log("set", hits, st.size, st.has(29999), st.has(-30000));

const order = new Map<number, number>();
for (let k = -5; k <= 5; k++) order.set(k, k * k);
order.delete(0);
order.delete(-5);
order.set(-5, 99);
console.log("order", [...order.keys()].join(","), order.size, order.get(-5), order.has(0), order.get(4));

const edge = new Set<number>();
edge.add(-0);
edge.add(0);
edge.add(NaN);
edge.add(NaN);
edge.add(1);
console.log("edge", edge.size, [...edge].map((v) => (Number.isNaN(v) ? "NaN" : String(v))).join(","));

const mixed = new Map<number, string>();
for (const k of [3, -2, 1000000, 1000001, -0, 0, 2.5]) mixed.set(k, String(k));
mixed.delete(3);
mixed.set(3, "again");
mixed.delete(1000000);
mixed.set(NaN, "nan");
console.log(
  "mixed",
  [...mixed.keys()].map((k) => (Number.isNaN(k) ? "NaN" : String(k))).join(","),
  mixed.size,
  mixed.get(-0),
  mixed.has(0),
  mixed.get(2.5),
  mixed.get(NaN),
);

const reuse = new Map<number, number>();
for (let i = 0; i < 5000; i++) reuse.set(i, i);
reuse.clear();
for (let i = -100; i < 100; i++) reuse.set(i * 3, i);
console.log("reuse", reuse.size, reuse.get(-300), reuse.get(297), reuse.has(1));

// A tiny fractional key must not alias the base of a large direct-index
// window (subtracting 2^52 would round 1e-300 onto the base).
const far = new Map<number, number>();
far.set(4503599627370496, 1);
far.set(4503599627370497, 2);
far.set(1e-300, 3);
console.log("far", far.size, far.get(4503599627370496), far.get(4503599627370497), far.get(1e-300));
