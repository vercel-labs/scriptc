// An interface implemented by a method and by a callback field. Both are
// valid receivers of a protocol call: the method has a native arm, and the
// callback field must keep the checked fallback (removing it would turn the
// field call into a nullish-receiver TypeError).
interface Op {
  apply(n: number): number;
}

class Doubler implements Op {
  apply(n: number): number {
    return n * 2;
  }
}

class PlusOne implements Op {
  apply = (n: number): number => n + 1;
}

function run(op: Op, n: number): number {
  return op.apply(n);
}

const doubler = new Doubler();
const plusOne = new PlusOne();
console.log(run(doubler, 3), run(plusOne, 3));

const ops: Op[] = [doubler, plusOne];
let total = 0;
for (const op of ops) total += op.apply(1);
console.log(total);
