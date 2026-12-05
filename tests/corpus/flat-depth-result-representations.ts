// Flattening the same value-or-array receiver at depth 1 and at a deeper
// depth asks for two different result representations: the depth-1 result can
// take the primitive `(T | undefined)[]` form while an intermediate level
// keeps the union form. Each helper is keyed by its own result type, so the
// two calls never share a return representation.
const values: (string | string[] | undefined)[] = ["a", ["b", "c"], undefined];
console.log(JSON.stringify(values.flat()));
console.log(JSON.stringify(values.flat(2)));

const numbers: (number | number[] | undefined)[] = [1, [2, 3], undefined];
console.log(JSON.stringify(numbers.flat()), JSON.stringify(numbers.flat(3)));

const mixed: (string | number | (string | number)[] | undefined)[] = [
  "a",
  1,
  [2, "b"],
  undefined,
];
console.log(JSON.stringify(mixed.flat()), JSON.stringify(mixed.flat(2)));
