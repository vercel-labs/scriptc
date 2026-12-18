// A generic alias of a homogeneous rest tuple: the rest layout does not
// depend on the instantiation.
type Generic<T> = [...T[]];

const a: Generic<string> = [];
let b;
b = a[0];
console.log("generic", b === undefined, b);
