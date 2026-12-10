const buffer = new ArrayBuffer(8);
const bits = new DataView(buffer);
bits.setUint32(0, 1, true);
bits.setUint32(4, 0x7ff00000, true);
const signaling = bits.getFloat64(0, true);

const one = new Uint8ClampedArray(1);
const singles: number[] = [];
for (const v of [signaling, -signaling, NaN, -0, 0.5, 1.5, 2.5, 254.5, 255.5, Infinity, -Infinity]) {
  one[0] = v;
  singles.push(one[0]!);
}
console.log("single " + singles.join(","));

const values = new Float64Array([
  signaling,
  -signaling,
  NaN,
  0,
  -0,
  0.5,
  1.5,
  2.5,
  254.5,
  255.5,
  Infinity,
  -Infinity,
]);
const out = new Uint8ClampedArray(values.length);
for (let i = 0; i < values.length; i++) out[i] = values[i]!;
console.log("loop " + out.join(","));

const negatives = new Float64Array([-signaling, -1, -0.5, -1e300]);
const clamped = new Uint8ClampedArray(negatives.length);
for (let i = 0; i < negatives.length; i++) clamped[i] = negatives[i]!;
console.log("negative " + clamped.join(","));

console.log("quiet " + (signaling !== signaling) + " " + (signaling > 0) + " " + (signaling < 0));
