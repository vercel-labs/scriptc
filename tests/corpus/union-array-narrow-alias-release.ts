// A shared array viewed as both A[] and (A | B)[]: a B stored through the
// wide view is replaced (and popped) through the narrow view. The release
// dispatches on the array's element ops, so the B frees as a B — its string
// field is released. The sanitized lane's RC audit reports a leaked string
// when the narrow view frees it with A's static destructor. Differential vs
// Node.

interface A {
  a: number;
}
interface B {
  b: string;
}

const values: A[] = [{ a: 1 }, { a: 2 }];
const wide = values as (A | B)[];
console.log("same array:", (wide as unknown) === (values as unknown));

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
