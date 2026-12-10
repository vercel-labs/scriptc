// A numeric builtin stored in a const object literal's property is still
// that builtin while nothing writes the property: a missing asserted
// dictionary read passed through it converts with ToNumber as Node does.
const table: { [k: number]: number } = { 0: -4, 1: 2.5 };
const ops = { abs: Math.abs, floor: Math.floor, sqrt: Math.sqrt };
console.log(ops.abs(table[0]!), ops.abs(table[9]!));
console.log(ops.floor(table[1]!), ops.floor(table[9]!));
console.log(ops.sqrt(table[1]!), ops.sqrt(table[9]!));
