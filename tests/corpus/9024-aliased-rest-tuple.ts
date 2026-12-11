// Type aliases of homogeneous and prefixed rest tuples keep their rest
// positions absent-capable.
type Rest = [...string[]];
type Prefix = [string, ...string[]];

const a: Rest = [];
let b;
b = a[0];
console.log("homogeneous", b === undefined, b);

const c: Prefix = ["c"];
let d;
d = c[1];
console.log("prefix", d === undefined, d);
