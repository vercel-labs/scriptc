// Generators stepped through untyped values: the dynamic dispatch reads
// the member off the capsule and resumes through the type-specialized
// helper. A valueless first .next() never converts into a typed next
// channel — the input of the first step is dropped, as JavaScript does —
// and a supplied value reaches the yield once the generator is suspended
// at it.
function* gen(): Generator<number, number, number> {
  const a: number = yield 1;
  const b: number = yield a * 10;
  return a + b;
}
const iter: unknown = gen();
const r1 = (iter as any).next();
console.log("first", r1.value, r1.done);
const r2 = (iter as any).next(4);
console.log("second", r2.value, r2.done);
const r3 = (iter as any).next(2);
console.log("third", r3.value, r3.done);

// A valueless step on a done generator is dropped like any input.
function* gen3(): Generator<number, number, number> {
  const a: number = yield 1;
  return a;
}
const iter3: unknown = gen3();
(iter3 as any).next();
(iter3 as any).next(9);
const done = (iter3 as any).next(5);
console.log("done-step", done.value, done.done);
