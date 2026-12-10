// @exit: 1
// A property of a const object literal that the program reassigns to its
// own validator is a program callee: the validator's checked boundary must
// see the missing value instead of a NaN the builtin would have produced.
const table: { [k: number]: number } = { 0: 3 };
const ops = { abs: Math.abs as (x: number) => number };
console.log(ops.abs(table[0]!));
ops.abs = (x: number): number => {
  if (typeof x !== "number") throw new TypeError("missing value");
  return x;
};
ops.abs(table[9]!);
console.log("unreachable");
