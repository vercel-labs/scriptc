// A loop whose second access is indexed by a value read from the first
// array: the read's element range proves the derived index in bounds, so one
// guard covers both accesses. The count is a parameter, so the read itself
// needs that guard (a loop to `src.length` proves the read statically
// instead). The short dest makes the guard fail there, and the checked copy
// must still match Node: writes past the end are ignored.

function fold(src: Uint8Array, dst: Uint8Array): number {
  let acc = 0;
  for (let i = 0; i < 64; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    dst[at] = (dst[at] + v) & 255;
    acc = (acc + dst[at]) | 0;
  }
  return acc;
}

const src = new Uint8Array(64);
for (let i = 0; i < src.length; i++) src[i] = (i * 37 + 5) & 255;
const wide = new Uint8Array(64 * 8);
console.log("wide", fold(src, wide), wide[0], wide[63], wide[600]);

// The same loop over a destination too short for its derived indices: the
// guard fails and every out-of-range store is ignored exactly as in Node.
const short = new Uint8Array(24);
console.log("short", fold(src, short), short.join(","));

// A loop to a parameter keeps the derived index unchecked only when the
// guard can bound the counter, so this one stays checked per access.
function foldDyn(src: Uint8Array, dst: Uint8Array, n: number): number {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const v = src[i];
    const at = ((v % 16) * 4 + i) | 0;
    acc = (acc + dst[at]) | 0;
  }
  return acc;
}
console.log("dyn", foldDyn(src, wide, src.length), foldDyn(src, short, src.length));

// Signed elements keep JS `%` (the sign follows the dividend), so the derived
// index range starts below zero and stays checked.
function signed(src: Int8Array, dst: Int16Array): number {
  let acc = 0;
  for (let i = 0; i < 32; i++) {
    const v = src[i];
    const at = (v % 7) * 2 + i;
    dst[at] = (dst[at] + v) | 0;
    acc = (acc + dst[at]) | 0;
  }
  return acc;
}
const s8 = new Int8Array(32);
for (let i = 0; i < s8.length; i++) s8[i] = i * 11 - 170;
console.log("signed", signed(s8, new Int16Array(256)));

// A read the loop does not prove keeps the checked path for both accesses.
function unproven(src: Uint8Array, dst: Uint8Array, k: number): number {
  let acc = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i + k];
    const at = (v % 16) * 4 + i;
    dst[at] = v;
    acc = (acc + dst[at]) | 0;
  }
  return acc;
}
const d = new Uint8Array(512);
console.log("unproven", unproven(src, d, 1), d[10], d[300]);
