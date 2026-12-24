// A guarded fast copy keeps a loop's own integers in i32 slots of their own.
// A postfix `d--` stores one less than the value the expression yields, so a
// divisor that reaches zero through it keeps the checked remainder: x % 0 is
// NaN in Node, never a native integer division by zero.

function postfixDivisor(src: Uint8Array, dst: Uint8Array, out: Float64Array): void {
  for (let i = 0; i < 64; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    dst[at] = v;
    let d = (v % 15) + 1;
    const yielded = d--;
    out[i] = (1000 % d) + yielded - d;
  }
}

function prefixDivisor(src: Uint8Array, dst: Uint8Array, out: Float64Array): void {
  for (let i = 0; i < 64; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    dst[at] = v;
    let d = (v % 15) + 1;
    const stored = --d;
    out[i] = (1000 % d) + stored - d;
  }
}

function compoundDivisor(src: Uint8Array, dst: Uint8Array, out: Float64Array): void {
  for (let i = 0; i < 64; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    dst[at] = v;
    let d = (v % 15) + 1;
    d -= 1;
    out[i] = 1000 % d;
  }
}

function nonzeroDivisor(src: Uint8Array, dst: Uint8Array, out: Float64Array): void {
  for (let i = 0; i < 64; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    dst[at] = v;
    let d = (v % 13) + 2;
    const yielded = d--;
    out[i] = (1000 % d) + yielded - d;
  }
}

const src = new Uint8Array(64);
for (let i = 0; i < src.length; i++) src[i] = i * 7;
const dst = new Uint8Array(64 * 8);
const out = new Float64Array(64);
postfixDivisor(src, dst, out);
console.log("postfix", out[0], out[1], out[13], out[15], out[30], out[63]);
console.log("nans", Number.isNaN(out[0]), Number.isNaN(out[15]));
prefixDivisor(src, dst, out);
console.log("prefix", out[0], out[1], out[13], out[15], out[30], out[63]);
compoundDivisor(src, dst, out);
console.log("compound", out[0], out[1], out[13], out[15], out[30], out[63]);
nonzeroDivisor(src, dst, out);
console.log("nonzero", out[0], out[1], out[13], out[15], out[30], out[63]);

// The same loop over a destination too short for its derived indices: the
// guard fails, and the checked copy must answer what Node does.
const short = new Uint8Array(24);
postfixDivisor(src, short, out);
console.log("short", out[0], out[1], out[15], short[0], short[23]);
