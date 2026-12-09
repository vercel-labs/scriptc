// @exit: 1
// A `let` alias of a builtin that a program later reassigns names whatever
// it holds at the call: the reassigned validator's checked boundary must see
// the missing value, as in Node, instead of a NaN from the builtin. A
// `let` nothing writes keeps the builtin's NaN.
const table: { [k: number]: number } = {};
const abs: (x: number) => number = Math.abs;
let stable: (x: number) => number = Math.abs;
let check: (x: number) => number = Math.abs;
check = (x: number): number => {
  if (typeof x !== "number") throw new TypeError("missing value");
  return x;
};
console.log(abs(table[0]!));
console.log(stable(table[0]!));
check(table[0]!);
console.log("unreachable");
