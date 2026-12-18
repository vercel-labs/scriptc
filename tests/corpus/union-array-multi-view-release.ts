// One array type viewed as two different record unions. A shared array has
// one element-ops descriptor, so the two views cannot share one array: each
// conversion keeps its copy (and reports it), and every element the views
// push is released through the right destructor.
// Differential vs Node, and the sanitized lane's RC audit must stay clean.
interface A {
  a: number;
}
interface B {
  b: string;
}
interface C {
  c: boolean;
}
function firstView(xs: (A | B)[]): void {
  xs.push({ b: "b" });
}
function secondView(xs: (A | C)[]): void {
  xs.push({ c: true });
}
const values: A[] = [{ a: 1 }, { a: 2 }];
firstView(values);
secondView(values);
console.log("done");
