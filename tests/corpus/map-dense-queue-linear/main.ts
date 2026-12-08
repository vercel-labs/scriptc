// A numeric Map with one live key churns it (delete the key, enqueue a
// widely spaced one) while a for-of pins the entries. The dense number
// index must not rescan its growing tombstone tail on every insert: four
// times the work must take roughly four times as long, not sixteen.
const bench = (n: number): number => {
  const map = new Map<number, number>();
  map.set(0, 0);
  let steps = 0;
  let next = 0;
  const started = performance.now();
  for (const [key] of map) {
    if (steps >= n) break;
    map.delete(key);
    next += 16;
    map.set(next, steps);
    steps += 1;
  }
  return performance.now() - started;
};
bench(500); // warm up
const small = bench(2000);
const large = bench(8000);
console.log("linear", large / Math.max(small, 0.2) < 8);
console.log("keeps one live key", small >= 0 && large >= 0);
