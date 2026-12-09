// Cloning a number-keyed Map/Set must carry the direct-index base: a clone
// indexes from the copied keys, not from zero or uninitialized bytes. Covers
// every clone entry point (constructor copy, key-only Set copy,
// structuredClone, spread/entries construction), a large window, the small
// 0/1 case, a deleted key, and independence of the copies.
const BIG = 4503599627370496;
const dense = new Map<number, number>();
dense.set(BIG, 1);
dense.set(BIG + 1, 2);
dense.set(BIG + 2, 3);
dense.delete(BIG + 1);

const copy = new Map(dense);
const clone = structuredClone(dense);
const spread = new Map([...dense]);
const entries = new Map(dense.entries());
console.log(
  "map",
  dense.size,
  copy.size,
  copy.get(BIG),
  copy.get(BIG + 2),
  copy.has(BIG + 1),
  clone.get(BIG + 1) ?? -1,
  spread.get(BIG + 1),
  entries.get(BIG + 2),
  [...copy.keys()].join(","),
);

copy.set(BIG, 99);
copy.set(7, 70);
console.log("independence", dense.get(BIG), copy.get(BIG), copy.get(7), dense.size, copy.size);

const setDense = new Set<number>([BIG, BIG + 1, BIG + 2]);
setDense.delete(BIG + 1);
const setCopy = new Set(setDense);
const setClone = structuredClone(setDense);
const setSpread = new Set([...setDense]);
console.log(
  "set",
  setCopy.size,
  setCopy.has(BIG + 2),
  setCopy.has(BIG + 1),
  setClone.has(BIG),
  setSpread.size,
  [...setCopy].join(","),
);

const small = new Map<number, string>([[0, "a"], [1, "b"]]);
const smallCopy = new Map(small);
const smallClone = structuredClone(small);
smallCopy.set(1, "changed");
console.log("small", small.get(1), smallCopy.get(1), smallClone.get(1), [...smallCopy.keys()].join(","));

const neg = new Map<number, number>([[-3, 1], [-2, 2], [-1, 3]]);
const negCopy = new Map(neg);
console.log("neg", negCopy.size, negCopy.get(-3), negCopy.get(-1), [...negCopy.keys()].join(","));
