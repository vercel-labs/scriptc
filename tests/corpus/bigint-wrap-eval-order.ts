// A fused BigInt expression evaluates its operands left to right: a
// BigInt(number) call that writes a variable runs before a later read of it,
// in exact trees, in fixed-width trees and under a mask.
let x = 1n;
function bump(): number {
  x = 100n;
  return 5;
}
console.log("exact", (BigInt(bump()) + x).toString(), x.toString());

let y = 1n;
function bumpY(): number {
  y = 50n;
  return 3;
}
console.log("asUintN", BigInt.asUintN(64, BigInt(bumpY()) + y).toString(), y.toString());

let z = 1n;
function bumpZ(): number {
  z = 7n;
  return 4;
}
console.log("mask", ((BigInt(bumpZ()) + z) & 0xffn).toString(), z.toString());

// One tree with two BigInt(number) slots: the call runs first, then the read
// of the bigint it wrote, then the plain read of the number it wrote.
let q = 1n;
let k = 2;
function step(n: number): number {
  q = q + BigInt(n);
  k = k + 1;
  return n;
}
const mixed = BigInt(step(2)) + q * BigInt(k);
console.log("mixed", mixed.toString(), q.toString(), k.toString());

// A leaf too wide for the i64 path still takes the exact fallback with the
// same evaluation order: the call writes a wide value before the tree reads it.
let w = 1n;
function widen(): number {
  w = (1n << 100n) + 3n;
  return 2;
}
console.log("fallback", (BigInt(widen()) + w).toString(), w.toString());
