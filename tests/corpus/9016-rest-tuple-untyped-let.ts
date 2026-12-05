// A tuple's rest positions can be absent even though the checker types the
// read as the element type. An untyped let storing one keeps undefined: a
// homogeneous rest tuple (`[...string[]]`) can be empty, and a tuple-typed
// rest parameter can receive fewer arguments than its fixed prefix.
const t: [...string[]] = [];
let a;
a = t[0];
console.log(a === undefined, a);

function f(...xs: [string, ...string[]]) {
  let b;
  b = xs[0];
  console.log(b === undefined, b);
}
(f as (...xs: string[]) => void)();
