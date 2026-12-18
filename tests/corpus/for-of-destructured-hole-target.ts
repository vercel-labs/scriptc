// A destructuring for-of head that stores into an array element position
// leaves the same holes as the direct form; a later for-of reads them as
// undefined.
const xs = [
  [1],
  [2],
];
const out: number[] = [];
for ([out[2]] of xs) {
}
console.log(out.length, out[0], out[2]);
for (const value of out) console.log(value);
