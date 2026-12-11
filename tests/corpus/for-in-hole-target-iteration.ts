// The same hole tracking for a for-in head that stores keys into an array
// element: a later for-of reads the missing indexes as undefined.
const source = { a: 0, b: 1, c: 2, d: 3 };
const out: string[] = [];
for (out[3] in source) {
}
console.log(out.length, out[0], out[3]);
for (const value of out) console.log(value);
