// An A[] widened to (A | B)[] and stored into through the wide name: the
// conversion copies, so the narrow array keeps A's layout and a read through
// it is never another arm's bytes. Each view releases what it holds, the
// wide copy's B as a B, and the sanitized lane's RC audit stays clean.
// Differential vs Node for every value both representations agree on.

interface A {
  a: number;
}
interface B {
  b: string;
}

const values: A[] = [{ a: 1 }, { a: 2 }];
// The wide view stores another arm, so this conversion copies: the narrow
// array never holds a B, and a read through it keeps A's layout.
const wide = values as (A | B)[];
console.log("wide length:", wide.length, "values length:", values.length);

// Replace a value through the wide view, then through the narrow view: the
// replaced B must be released by its own element ops.
wide[0] = { b: "wide arm ".repeat(8) };
console.log("stored:", typeof (wide[0] as B).b);
values[0] = { a: 3 };
console.log("replaced:", values[0]!.a, (wide[1] as A).a);

// A second B replaced through the narrow view at the tail, then dropped by a
// discarded pop (the array is packed).
wide[1] = { b: "popped arm ".repeat(6) };
values.pop();
console.log("after pop:", values.length);
