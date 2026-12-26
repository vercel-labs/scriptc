// Object.groupBy and Map.groupBy walk their source array with the array
// iterator, so a hole reaches the callback as undefined and is stored in a
// group even though the group's element type does not admit it. Reading a
// group hands a callback that stored undefined, which the walk keeps as
// undefined instead of reading it as a number.
const items: number[] = [];
items[0] = 1;
items[2] = 3;
items[4] = 4;
const byKey = Map.groupBy(items, (n) => (n === undefined ? "hole" : n % 2 === 0 ? "even" : "odd"));
console.log("keys", [...byKey.keys()].join(","));

// A group of present values reads them as numbers.
const odd = byKey.get("odd")!;
console.log("odd", odd.length, odd.map((n) => (n === undefined ? "hole" : n.toFixed(1))).join(","));

// A group whose only element is the undefined a hole grouped.
const holes = byKey.get("hole")!;
console.log("holes", holes.length, holes.map((n) => (n === undefined ? "hole" : n.toFixed(1))).join(","));

// One group holding both a value and the stored undefined.
const mixed = Map.groupBy(items, () => "all").get("all")!;
console.log("mixed", mixed.length, mixed.map((n) => (n === undefined ? "hole" : n.toFixed(1))).join(","));
console.log("filtered", mixed.filter((n) => n !== undefined).length);

// The record-shaped result stores the same undefined.
const grouped: Partial<Record<string, number[]>> = Object.groupBy(items, () => "all");
const recorded = grouped["all"]!;
console.log(
  "record",
  recorded.length,
  recorded.map((n) => (n === undefined ? "hole" : n.toFixed(1))).join(","),
);

// A source with nothing missing groups no undefined: a number stays a number.
const dense: number[] = [5, 6];
const denseGroup = Map.groupBy(dense, () => "all").get("all")!;
console.log(
  "dense",
  denseGroup.length,
  denseGroup.map((n) => (n === undefined ? "hole" : n.toFixed(0))).join(","),
);
