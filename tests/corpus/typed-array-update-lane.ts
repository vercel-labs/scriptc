// An element-wise update over Int32Array views: the lane lowering converts
// in-range lanes with vector i32 truncations and leaves a group with an
// out-of-range lane to the scalar loop. Covers factors past 2^53, NaN and
// the infinities, fractional and out-of-range bases, a non-zero start, and
// views of one buffer that overlap or are disjoint.
const values = new Int32Array(80);
const out = new Int32Array(80);
const edges = [0, 1, -1, 2147483647, -2147483648, 16777216, -16777216, 46341, -46341, 123456789, -987654321, 999, -999, 5, -5, 3000000, -3000000, 2, -2, 77];
for (let i = 0; i < values.length; i++) values[i] = edges[i % edges.length];

for (const factor of [0, 1, -1, 3.5, -2.5, 2147483648, -2147483648, 1e10, 1e16, 1e300, NaN, Infinity, -Infinity, 0.0001]) {
  for (let i = 0; i < out.length; i++) out[i] = i * 7 - 100;
  for (let i = 0; i < 32; i++) out[3 + i] += factor * values[5 + i];
  console.log(String(factor), Array.from(out).join(","));
}

for (const base of [0.5, -1, 70, 1000000]) {
  for (let i = 0; i < out.length; i++) out[i] = i;
  for (let i = 0; i < 32; i++) out[base + i] += 3 * values[i];
  console.log("base", String(base), Array.from(out).join(","));
}

for (let i = 0; i < out.length; i++) out[i] = i;
for (let i = 1; i < 13; i++) out[2 + i] += 1000003 * values[1 + i];
console.log("start", Array.from(out).join(","));

for (let i = 0; i < out.length; i++) out[i] = i * 3 - 5;
for (let i = 0; i < 24; i++) out[2 + i] += 3 * out[3 + i];
console.log("overlap", Array.from(out).join(","));

const buffer = new ArrayBuffer(400);
const left = new Int32Array(buffer, 0, 50);
const right = new Int32Array(buffer, 16, 50);
for (let i = 0; i < left.length; i++) left[i] = (i * 11) % 23 - 7;
for (let i = 0; i < 20; i++) left[1 + i] += 5 * right[1 + i];
console.log("views", Array.from(left).join(","));

const apart = new ArrayBuffer(800);
const low = new Int32Array(apart, 0, 20);
const high = new Int32Array(apart, 200, 20);
for (let i = 0; i < low.length; i++) low[i] = i - 4;
for (let i = 0; i < high.length; i++) high[i] = i * 2 + 1;
for (let i = 0; i < 12; i++) low[2 + i] += 7 * high[3 + i];
console.log("disjoint", Array.from(low).join(","), Array.from(high).join(","));
