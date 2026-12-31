// `.flat()` skips a tuple's elided position as it skips an array hole: nothing
// is stored there, while an explicitly written undefined is a present element
// and contributes one. Both share the position's type, so the walk tests the
// slot before it appends.
const rows: [number, string | undefined, number][] = [
  [1, , 3],
  [4, undefined, 6],
  [7, "x", 9],
];
const flatRows = rows.flat();
console.log("rows", flatRows.length, flatRows.join(","), JSON.stringify(flatRows));
console.log("rows-value", flatRows[1], flatRows[3] === undefined ? "undefined" : "value");

// A hole two levels down leaves nothing at that level either.
type Inner = [number, number | undefined, number];
const grid: [Inner, Inner][] = [
  [[1, , 3], [4, 5, 6]],
  [[7, undefined, 9], [10, 11, 12]],
];
console.log("grid1", grid.flat().length, JSON.stringify(grid.flat()));
console.log("grid2", grid.flat(2).length, grid.flat(2).join(","));

// A tuple position that holds an array still walks that array's own holes.
const arrays: [(number | undefined)[], number | undefined][] = [[[1, , 3], undefined]];
const flatArrays = arrays.flat();
console.log("arrays", flatArrays.length, JSON.stringify(flatArrays));

// A depth that stops at the row copies it, and the hole stays a hole.
const copied = rows.slice(0, 2).flat(0);
console.log("copy", copied.length, 1 in copied[0]!, copied.length);
