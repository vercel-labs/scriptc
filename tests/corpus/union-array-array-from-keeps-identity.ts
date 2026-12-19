// A wide view that only reads keeps the source array's identity: Array.from
// copies the array without storing into it, so the narrow name and the union
// view are still the same array and its elements are the same objects.
// Differential vs Node.
interface A {
  a: number;
}

interface B {
  b: string;
}

const values: A[] = [{ a: 1 }, { a: 2 }];
const wide = values as (A | B)[];
const copy = Array.from(wide);
console.log((wide as unknown) === (values as unknown));
console.log(copy.length, copy[0] === values[0], copy[1] === values[1]);
console.log((copy[0] as A).a + (copy[1] as A).a);
