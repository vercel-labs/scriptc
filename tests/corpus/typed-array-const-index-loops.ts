// The loop3/loop4 access shapes: an index built from an integer expression,
// once held in a loop-body const and once written inline, with a clamped
// store. Both must keep Node's exact values (including ignored writes past
// the end and ties in Uint8ClampedArray stores).

const N = 512;
const src = new Uint8ClampedArray(N);
const px = new Uint8ClampedArray(N);
for (let i = 0; i < N; i++) src[i] = (i * 7) & 255;

let sink = 0;
for (let i = 0; i < N; i++) {
  const v = src[i];
  const y = v % 100;
  const at = y * 4 + i;
  px[at] = Math.min(255, px[at] + 3);
  sink += at;
}
for (let i = 0; i < N; i++) {
  const v = src[i];
  px[(v % 100) * 4 + i] = Math.min(255, px[(v % 100) * 4 + i] + 3);
  sink += 1;
}
console.log("sink " + sink + " px " + px[0] + "," + px[511] + "," + px[999]);

// Clamped stores round to nearest-even and clamp in order: fractional,
// negative and NaN-producing right-hand sides exercise the store path.
function clamped(values: Float64Array, out: Uint8ClampedArray): void {
  for (let i = 0; i < values.length; i++) {
    const half = i * 0.5;
    out[i] = values[i] + half;
    out[i + 1] = Math.min(255, values[i] * 2 - half);
    out[i + 2] = values[i] / 0;
  }
}
const clampedOut = new Uint8ClampedArray(9);
clamped(new Float64Array([0.5, 1.5, 2.5, 254.6, -0.5]), clampedOut);
console.log("clamped " + Array.from(clampedOut).join(","));
