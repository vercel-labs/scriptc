// `Math.sign` answers NaN for NaN, so a NaN-coded read that stands for a
// missing element keeps NaN through it: two missing elements have signs that
// are not equal, and a sign is NaN rather than undefined.
// The same reads through `Math.imul` and `Math.clz32` answer integers for
// every input, NaN included, and stay equal to each other.

const present = new Int32Array([5, -3, 0, 7]);
const missing = new Int32Array(2);
const chars = new Uint8Array([40, 41, 0, 126]);

function equalSigns(values: Int32Array, i: number, j: number): boolean {
  let a = values[i];
  let b = values[j];
  a = Math.sign(values[i]);
  b = Math.sign(values[j]);
  return a === b;
}

function showSign(values: Int32Array, i: number): string {
  let sign = values[i];
  sign = Math.sign(values[i]);
  return String(sign);
}

function signProduct(values: Int32Array, i: number, j: number): number {
  let a = values[i];
  let b = values[j];
  a = Math.sign(values[i]);
  b = Math.sign(values[j]);
  return a * b;
}

function equalProducts(values: Uint8Array, i: number, j: number): boolean {
  let a = values[i];
  let b = values[j];
  a = Math.imul(values[i], 3);
  b = Math.imul(values[j], 3);
  return a === b;
}

function leadingZeros(values: Uint8Array, i: number): number {
  return Math.clz32(values[i]);
}

console.log("signs missing", equalSigns(missing, 9, 10), equalSigns(missing, 9, 9));
console.log("signs present", equalSigns(present, 0, 0), equalSigns(present, 0, 1), equalSigns(present, 2, 2));
console.log("signs chars", showSign(present, 9), showSign(present, 1), showSign(present, 2));
console.log("products", signProduct(present, 9, 10), signProduct(present, 0, 1), signProduct(present, 3, 9));
console.log("imul", equalProducts(chars, 9, 10), equalProducts(chars, 0, 0), equalProducts(chars, 0, 1));
console.log("clz32", leadingZeros(chars, 9), leadingZeros(chars, 2), leadingZeros(chars, 0));
