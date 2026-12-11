// A readonly rest tuple through a type alias, plain and labeled.
type ReadonlyRest = readonly [string, ...string[]];
type LabeledRest = readonly [first: string, ...rest: string[]];

const a: ReadonlyRest = ["a"];
let b;
b = a[1];
console.log("readonly", b === undefined, b);

const c: LabeledRest = ["c"];
let d;
d = c[1];
console.log("labeled", d === undefined, d);
