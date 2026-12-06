// A tuple is an array at run time. Flattening the elements of a nested
// value-or-array slot spreads the tuples that slot contributes, and a deeper
// depth keeps spreading them instead of leaving the tuples nested in the
// result.
const tuples: (string | [string, string][])[] = [
  "a",
  [
    ["x", "y"],
    ["z", "w"],
  ],
];
console.log(JSON.stringify(tuples.flat(1)), JSON.stringify(tuples.flat(2)));
console.log(JSON.stringify(tuples.flat(0)));

const mixed: (string | ([string, string] | string[])[])[] = [
  "a",
  [
    ["x", "y"],
    ["z"],
  ],
];
console.log(JSON.stringify(mixed.flat(2)));

const sparseTuple: ([number, number] | number[])[] = [
  [1, 2],
  [3, 4, 5],
];
console.log(JSON.stringify(sparseTuple.flat(2)));
