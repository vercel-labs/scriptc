// A for-of head that stores into an array element past the end leaves holes.
// A later for-of over that array reads the missing indexes as undefined, as
// Node does: the element ABI alone is not proof every index is present.
const xs = [1, 2, 3];
const out: number[] = [];
for (out[3] of xs) {
}
console.log(out.length, out[0], out[3]);
for (const value of out) console.log(value);
