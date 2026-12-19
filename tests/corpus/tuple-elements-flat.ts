// `.flat()` over arrays and tuples whose elements are tuples: a tuple is
// the array it spells, so its positions flatten in order at every level of
// the depth, as Array.prototype.flat flattens one. Depth 0 leaves the same
// elements behind in a new array.
const pairs: [number, number][] = [[1, 2], [3, 4]];
const flatPairs = pairs.flat();
console.log("pairs", flatPairs.length, flatPairs.join(","), JSON.stringify(flatPairs));

// A hole in the receiver contributes no value.
const holed: [string, string][] = [];
holed[0] = ["a", "b"];
holed[2] = ["c", "d"];
const flatHoled = holed.flat();
console.log("holed", holed.length, flatHoled.length, flatHoled.join("-"));

// Positions of different types join the result's element type.
const rows: [string, number][] = [["x", 1], ["y", 2]];
const flatRows = rows.flat();
console.log("rows", flatRows.length, flatRows.join("/"), typeof flatRows[1], typeof flatRows[0]);

// A tuple of tuples flattens one level per depth step.
const grid: [[number, number], [number, number]][] = [
  [[1, 2], [3, 4]],
  [[5, 6], [7, 8]],
];
const oneLevel = grid.flat();
console.log("grid1", oneLevel.length, JSON.stringify(oneLevel));
console.log("grid2", grid.flat(2).join(","), grid.flat(3).join(","), grid.flat(2).length);

// A tuple receiver of two tuple types joins their positions in order.
const both: [[number, number], [string, string]] = [[1, 2], ["a", "b"]];
const joined = both.flat();
console.log("both", joined.length, joined.join("|"), typeof joined[0], typeof joined[2]);

// A position that holds an array or a tuple flattens a level further.
const wide: [string, [number, number]][] = [["a", [1, 2]], ["b", [3, 4]]];
const oneWide = wide.flat();
console.log("wide1", oneWide.length, oneWide[0], oneWide[2]);
console.log("wide2", wide.flat(2).join(","), wide.flat(2).length);

// An element that is a tuple in one arm and an array in the other flattens
// by what it holds.
const either: ([number, number] | number[])[] = [[1, 2], [3], [4, 5]];
console.log("either", either.flat().join(","), either.flat().length);

// Depth 0 copies the elements as they are; a hole is not an element, so the
// copy has none.
const copied = pairs.flat(0);
const holesCopied = holed.flat(0);
console.log("copy", copied.length, JSON.stringify(copied), 1 in holesCopied, holesCopied.length);

// A negative or zero depth copies, and a depth past the nesting stops there.
console.log("depth", pairs.flat(-1).length, pairs.flat(0).length, pairs.flat(9).length);
