// `.flat(depth)` over tuple rows where only the run time knows the depth:
// the depth's ToIntegerOrInfinity picks the walk, so zero, negative and NaN
// depths copy the rows and a positive depth flattens that many levels, as
// Array.prototype.flat does.
const pairs: [number, number][] = [[1, 2], [3, 4]];
const depths: number[] = [0, -1, NaN, 0.5, 1, 1.9, 2, 9, Infinity, -Infinity];
for (const depth of depths) {
  const flat = pairs.flat(depth);
  console.log("pairs", depth, flat.length, JSON.stringify(flat));
}

// The copy skips holes, and a walk skips them at every level.
const holed: [string, string][] = [];
holed[1] = ["a", "b"];
holed[3] = ["c", "d"];
for (const depth of [0, 1]) {
  const flat = holed.flat(depth);
  console.log("holed", depth, flat.length, 0 in flat, JSON.stringify(flat));
}

// A tuple of tuples: each depth below the nesting stops at its level.
const grid: [[number, number], [number, number]][] = [
  [[1, 2], [3, 4]],
  [[5, 6], [7, 8]],
];
for (const depth of [0, 1, 2, 3]) console.log("grid", depth, JSON.stringify(grid.flat(depth)));

// A depth from a string, a boolean, or undefined converts as flat converts it.
const text: string = process.argv.length > 99 ? "0" : "1";
const yes: boolean = process.argv.length < 99;
const missing: number | undefined = process.argv.length > 99 ? 0 : undefined;
console.log("text", JSON.stringify(pairs.flat(text as unknown as number)));
console.log("bool", JSON.stringify(pairs.flat(yes as unknown as number)));
console.log("undefined", JSON.stringify(pairs.flat(missing)));

// The receiver evaluates before the depth.
const order: string[] = [];
const traced = (): [number, number][] => (order.push("receiver"), pairs);
const depthOf = (): number => (order.push("depth"), 1);
console.log("order", traced().flat(depthOf()).length, order.join(","));

// Rows with no positions leave no values: a fresh empty array.
const empties: [][] = [[], []];
const none = empties.flat();
console.log("empty", none.length, JSON.stringify(none), none !== (empties as unknown));
let evaluated = 0;
const counted = (): [][] => (evaluated++, empties);
console.log("empty-evaluated", counted().flat().length, evaluated);
const wrapped: [[]][] = [[[]], [[]]];
const unwrapped = wrapped.flat(2);
console.log("wrapped", JSON.stringify(wrapped.flat()), unwrapped.length, JSON.stringify(unwrapped));

// A tuple holding an array of a union flattens through the array's
// elements, which may be either arm.
const mixed: [(number | string)[]][] = [[[1, "a"]], [["b", 2]]];
console.log("mixed1", JSON.stringify(mixed.flat()));
console.log("mixed2", JSON.stringify(mixed.flat(2)));

// A position that may be undefined keeps its present undefined.
const maybe: [number, number | undefined][] = [[1, undefined], [2, 3]];
const flatMaybe = maybe.flat();
console.log("maybe", flatMaybe.length, 1 in flatMaybe, flatMaybe[1] === undefined);

// A checked-dynamic position the depth looks inside flattens at run time.
const rec: Record<string, unknown> = { a: [1, [2]], b: "x" };
for (const depth of [1, 2, 3, 0]) console.log("dyn", depth, JSON.stringify(Object.entries(rec).flat(depth)));
console.log("dyn-literal", JSON.stringify(Object.entries(rec).flat(2)));
const shared = { id: 7 };
const holder: Record<string, unknown> = { s: shared };
console.log("dyn-identity", Object.entries(holder).flat(3)[1] === shared);
