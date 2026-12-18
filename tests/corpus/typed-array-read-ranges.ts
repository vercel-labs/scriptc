// Typed-array reads the loop condition proves in bounds carry their
// element's integer range, so their consumers stay integer; reads the
// proof does not cover answer NaN exactly as before. Both loops below are
// ordinary `i < a.length` scans (no loop versioning needed).

function sumU8(src: Uint8Array): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    acc = (acc + v) | 0;
  }
  return acc;
}

function sumClamped(src: Uint8ClampedArray): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    acc = (acc + v) | 0;
  }
  return acc;
}

// Signed and wide elements: the read's range is what makes `%` and `>>>`
// integer operations without converting the double back.
function mixSigned(src: Int8Array, wide: Uint32Array): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    acc = (acc + ((v % 7) * 3 + (wide[i] % 1000))) | 0;
  }
  return acc;
}

function mix16(src: Int16Array, wide: Uint16Array): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    const w = wide[i];
    acc = (acc + v * 3 - w + (v & 255) + (w >>> 3)) | 0;
  }
  return acc;
}

function mix32(src: Int32Array, wide: Uint32Array): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    acc = (acc + (v ^ wide[i])) | 0;
  }
  return acc;
}

// A proven-in-bounds read used as an index: the element's range bounds the
// index instead of the read round-tripping through a double.
function histogram(data: Uint8Array, bins: Int32Array): number {
  for (let i = 0; i < data.length; i++) bins[data[i] & 7] = bins[data[i] & 7] + 1;
  let acc = 0;
  for (let b = 0; b < bins.length; b++) acc = (acc + bins[b] * (b + 1)) | 0;
  return acc;
}

const data = new Uint8Array(24);
for (let i = 0; i < data.length; i++) data[i] = (i * 37 + 11) & 255;
console.log("u8", sumU8(data));
const clamped = new Uint8ClampedArray(12);
for (let i = 0; i < clamped.length; i++) clamped[i] = i * 60 - 100;
console.log("u8c", sumClamped(clamped));
const signed = new Int8Array(16);
const wide32 = new Uint32Array(16);
for (let i = 0; i < 16; i++) {
  signed[i] = i * 17 - 130;
  wide32[i] = 4294900000 + i * 12345;
}
console.log("i8/u32", mixSigned(signed, wide32));
const s16 = new Int16Array(9);
const u16 = new Uint16Array(9);
for (let i = 0; i < 9; i++) {
  s16[i] = i * 7000 - 30000;
  u16[i] = 65535 - i * 4096;
}
console.log("i16/u16", mix16(s16, u16));
const s32 = new Int32Array(10);
const u32 = new Uint32Array(10);
for (let i = 0; i < 10; i++) {
  s32[i] = (i * 2654435761) | 0;
  u32[i] = i * 400000000;
}
console.log("i32/u32", mix32(s32, u32));
console.log("histogram", histogram(data, new Int32Array(8)));

// Out-of-bounds and fractional reads are untouched: undefined becomes NaN,
// NaN arithmetic stays NaN, and `| 0` turns it into 0.
function beyond(a: Uint8Array): string {
  const seen: string[] = [];
  for (let i = a.length - 1; i <= a.length; i++) seen.push(String(a[i]));
  seen.push(String(a[a.length + 1] + 1));
  seen.push(String((a[a.length] + 0.5) | 0));
  seen.push(String(a[0.5]));
  seen.push(String(a[-1]));
  return seen.join(" ");
}
console.log("beyond", beyond(new Uint8Array([7, 8, 9])));

// The read feeds a store index in the same loop: the store still checks its
// own bounds.
function reindex(src: Uint8Array, dst: Uint8Array): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const at = src[i] % 10;
    dst[at] = dst[at] + 1;
    acc = (acc + dst[at]) | 0;
  }
  return acc;
}
const src = new Uint8Array(20);
const dst = new Uint8Array(10);
for (let i = 0; i < src.length; i++) src[i] = i * 11;
console.log("reindex", reindex(src, dst), dst.join(","));

// A local alias of the array keeps the same proof.
function viaAlias(src: Uint8Array): number {
  const local = src;
  let acc = 0;
  for (let i = 0; i < local.length; i++) acc = (acc + local[i] * 2) | 0;
  return acc;
}
console.log("alias", viaAlias(new Uint8Array([1, 2, 3, 250])));
