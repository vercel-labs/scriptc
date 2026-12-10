// A local alias of a standard-library numeric function is still that
// builtin: a missing asserted dictionary read passed through it converts
// with ToNumber exactly as Node's call computes NaN.
const table: { [k: number]: number } = { 0: -5, 1: 2.75 };
const abs: (x: number) => number = Math.abs;
const floor: (x: number) => number = Math.floor;
const sqrt: (x: number) => number = Math.sqrt;
const toNumber: (value?: unknown) => number = Number;
console.log(abs(table[0]!), abs(table[9]!));
console.log(floor(table[1]!), floor(table[9]!));
console.log(sqrt(table[1]!));
console.log(toNumber(table[9]!) + 1);
console.log(abs(table[1]!) + floor(table[1]!));
