// A type assertion is erased at run time, so `[...bytes] as Words` is the
// array the spread builds: the pattern reads the positions it needs, binds
// the missing ones to undefined, and drops the surplus ones.
type Words = [number, number];

function read(label: string, bytes: Uint32Array): void {
  const [x, y] = [...bytes] as Words;
  console.log(label, x, y);
}

read("exact", new Uint32Array([10, 20]));
read("surplus", new Uint32Array([12, 13, 14]));
read("short", new Uint32Array([15]));
read("empty", new Uint32Array(0));

const bytes8 = new Uint8Array([7, 8, 9, 10]);
const [a, b, c] = [...bytes8] as [number, number, number];
console.log("uint8", a, b, c);

const [first, second = -1] = [...new Uint32Array([5])] as Words;
console.log("default", first, second);

const wide = new Float64Array([1.5, 2.5]);
const [m, n] = [...wide] as Words;
console.log("float64", m, n);

// A union of number-indexed containers spreads as numbers on both arms.
function readUnion(label: string, source: Uint32Array | number[]): void {
  const [p, q] = [...source] as Words;
  console.log(label, p, q);
}

readUnion("union short", new Uint32Array([21]));
readUnion("union array short", [22]);
readUnion("union pair", new Uint32Array([23, 24]));

// Both arms of the join build arrays, and `!` is erased like the assertion.
const useSpread = true;
const [r, s] = (useSpread ? [...new Uint32Array([31, 32])] : [33, 34]) as Words;
console.log("ternary", r, s);
const [t, u] = ([...new Uint32Array([41])] as Words)!;
console.log("nonnull", t, u);

// The wrapper sits on the ARM too: parentheses and `!` are erased there
// exactly as on the value, so the arm still builds the array the spread
// makes, and the pattern reads it by position.
const [g, h] = (useSpread ? ([...new Uint32Array([51, 52])]) : [53, 54]) as Words;
console.log("paren arm", g, h);
const [i, j] = (useSpread ? [...new Uint32Array([61])]! : [62, 63]) as Words;
console.log("nonnull arm", i, j);

// An explicit undefined is a stored element, so the default fires on it.
const [v, w = 5] = [...new Uint32Array([15]), undefined] as [number, number | undefined];
console.log("undefined", v, w);
