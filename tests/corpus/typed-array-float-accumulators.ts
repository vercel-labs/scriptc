// Dot products and Math.fround multiply-accumulate loops over Float32Array
// and Float64Array: a fround-only accumulator is stored as a float, and the
// results must match Node bit for bit, including NaN, signed zero,
// infinities and subnormals.

const bitsView = new Float64Array(1);
const bitsWords = new Uint32Array(bitsView.buffer);
function bits(x: number): string {
  bitsView[0] = x;
  return bitsWords[1].toString(16).padStart(8, "0") + bitsWords[0].toString(16).padStart(8, "0");
}
// A NaN's sign and payload follow the hardware, so only its NaN-ness prints.
function show(label: string, x: number): void {
  if (x !== x) console.log(label, "NaN");
  else console.log(label, Object.is(x, -0) ? "-0" : String(x), bits(x));
}

function dot32(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function dot64(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function mac32(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s = Math.fround(s + Math.fround(a[i] * b[i]));
  return s;
}

// The accumulator starts at -0: an all-(-0) sum stays -0.
function macNegativeZero(a: Float32Array, b: Float32Array): number {
  let s = -0;
  for (let i = 0; i < a.length; i++) s = Math.fround(s + Math.fround(a[i] * b[i]));
  return s;
}

// A product kept in its own fround-only local, and a running maximum that is
// written only by Math.fround and float-exact literals.
function macWithTemps(a: Float32Array, b: Float32Array): number[] {
  let s = 0.5;
  let peak = -Infinity;
  for (let i = 0; i < a.length; i++) {
    const p = Math.fround(a[i] * b[i]);
    s = Math.fround(s + p);
    if (p > peak) peak = Math.fround(p);
    if (p !== p) peak = 0;
  }
  return [s, peak];
}

// Assignment in expression position, read inside and after the loop.
function macExpression(a: Float32Array): number {
  let s = 0;
  let last = 0;
  for (let i = 0; i < a.length; i++) last = (s = Math.fround(s + a[i])) * 2;
  return s + last;
}

// Not float-only: a literal that is not a float, so `s` keeps its double.
function macWideLiteral(a: Float32Array): number {
  let s = 0.1;
  for (let i = 0; i < a.length; i++) s = Math.fround(s + a[i]);
  return s;
}

// Not float-only: `++` writes a double.
function macIncrement(a: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s = Math.fround(s * a[i]);
    s++;
  }
  return s;
}

// Captured by a closure: keeps its boxed double.
function macCaptured(a: Float32Array): number {
  let s = 0;
  const add = (x: number): void => {
    s = Math.fround(s + x);
  };
  for (let i = 0; i < a.length; i++) add(a[i]);
  return s;
}

// Nested loops: a matrix-vector product into a Float32Array.
function matvec(m: Float32Array, v: Float32Array, out: Float32Array, rows: number): void {
  const cols = v.length;
  for (let r = 0; r < rows; r++) {
    let acc = 0;
    for (let c = 0; c < cols; c++) acc = Math.fround(acc + Math.fround(m[r * cols + c] * v[c]));
    out[r] = acc;
  }
}

let seed = 7;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648 - 0.5;
}

const n = 1031;
const a32 = new Float32Array(n);
const b32 = new Float32Array(n);
const a64 = new Float64Array(n);
const b64 = new Float64Array(n);
for (let i = 0; i < n; i++) {
  a32[i] = rnd() * 1000;
  b32[i] = rnd() / 1000;
  a64[i] = rnd() * 1e6;
  b64[i] = rnd() * 1e-6;
}
show("dot32", dot32(a32, b32));
show("dot64", dot64(a64, b64));
show("mac32", mac32(a32, b32));
const temps = macWithTemps(a32, b32);
show("temps.sum", temps[0]);
show("temps.peak", temps[1]);
show("expression", macExpression(a32));
show("wide-literal", macWideLiteral(a32));
show("increment", macIncrement(new Float32Array([0.5, 0.25, 3, 1e-3])));
show("captured", macCaptured(a32));

// Signed zeros.
const negZeros = new Float32Array([-0, -0, -0]);
const posOnes = new Float32Array([1, 2, 3]);
show("negzero.mac", macNegativeZero(negZeros, posOnes));
show("negzero.mac0", mac32(negZeros, posOnes));
show("negzero.dot32", dot32(negZeros, posOnes));
show("negzero.empty", macNegativeZero(new Float32Array(0), new Float32Array(0)));

// Subnormal floats: products underflow to subnormals or to zero in float
// and stay exact in double.
const tiny = new Float32Array([1e-45, 1.4e-45, 1e-40, 1.17549435e-38, -2.9e-39, 5e-24]);
const scale = new Float32Array([1, 3, 0.5, 0.5, 7, 3e-20]);
show("subnormal.mac", mac32(tiny, scale));
show("subnormal.dot32", dot32(tiny, scale));
const temps2 = macWithTemps(tiny, scale);
show("subnormal.temps", temps2[0]);
show("subnormal.peak", temps2[1]);

// Overflow: the float product is infinite, the double one is not.
const big = new Float32Array([3e38, 3e38, -3e38]);
const two = new Float32Array([2, 2, 2]);
show("overflow.mac", mac32(big, two));
show("overflow.dot32", dot32(big, two));
show("overflow.minus", mac32(new Float32Array([3e38, -3e38]), new Float32Array([2, 2])));

// NaN and infinities.
const special = new Float32Array([Infinity, 1, NaN, 2]);
const ones = new Float32Array([1, 1, 1, 1]);
show("nan.mac", mac32(special, ones));
show("nan.dot32", dot32(special, ones));
const temps3 = macWithTemps(special, ones);
show("nan.temps", temps3[0]);
show("nan.peak", temps3[1]);
show("inf.mac", mac32(new Float32Array([Infinity, 1]), ones));
show("inf-inf.mac", mac32(new Float32Array([Infinity, -Infinity]), new Float32Array([1, 1])));
show("inf-zero.mac", mac32(new Float32Array([Infinity]), new Float32Array([0])));
const nan64 = new Float64Array([1, NaN]);
show("nan.dot64", dot64(nan64, new Float64Array([1, 1])));

// Matrix-vector product.
const rows = 7;
const cols = 33;
const m = new Float32Array(rows * cols);
const v = new Float32Array(cols);
for (let i = 0; i < m.length; i++) m[i] = rnd() * 3;
for (let i = 0; i < cols; i++) v[i] = rnd() * 5;
const out = new Float32Array(rows);
matvec(m, v, out, rows);
for (let r = 0; r < rows; r++) show(`matvec[${r}]`, out[r]);

// Reads at loop counters of other typed arrays.
const i32 = new Int32Array([1, -2, 2147483647, -2147483648]);
const u32 = new Uint32Array([1, 4294967295, 7, 0]);
let mixed = 0;
for (let i = 0; i < i32.length; i++) mixed += i32[i] * 0.5 + u32[i];
show("int-elements", mixed);
