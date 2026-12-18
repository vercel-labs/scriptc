// Spread pushes, spread unshifts and splice insertions all store a value
// through the wide view, so the conversion copies: every arm the program
// inserts is the one it reads back through the union. Differential vs Node
// for the values both representations agree on.
interface A {
  a: number;
}

interface B {
  b: string;
}

function label(entry: A | B): string {
  return "b" in entry ? entry.b : String(entry.a);
}

const values: A[] = [{ a: 1 }];
const wide = values as (A | B)[];
const more: B[] = [{ b: "x" }, { b: "y" }];
wide.push(...more);
wide.unshift(...more);
wide.splice(1, 0, ...more);
console.log(wide.length);
console.log(wide.map(label).join(","));
