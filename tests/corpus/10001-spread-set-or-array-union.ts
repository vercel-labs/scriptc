// A `Map.get(k) ?? []` whose value is a Set types the spread source as a
// union of a Set and an array. Node.js spreads whichever the map holds;
// the literal drains the value at run time and checks each element.
const sets = new Map<string, Set<string>>([
  ["a", new Set(["x", "y"])],
  ["b", new Set<string>()],
]);
for (const key of ["a", "b", "missing"]) {
  const values = [...(sets.get(key) ?? [])].sort();
  console.log(key, values.length, values.join(","));
}
// The same shape over numbers, and with an undefined arm from an optional.
const groups = new Map<string, Set<number>>([["odd", new Set([1, 3])]]);
const optional: Set<number> | undefined = groups.get("even");
console.log([...(optional ?? [])].length);
console.log([...(groups.get("odd") ?? [])].join("+"));
