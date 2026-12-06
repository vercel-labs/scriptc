// @exit: 1
// A closed class-backed protocol retires its checked fallback. A unit
// receiver still answers Node's member-read TypeError, here before the
// call and without the dynamic tier.
interface Op {
  apply(n: number): number;
}

class Add implements Op {
  apply(n: number): number {
    return n + 1;
  }
}

const op = undefined as unknown as Op;
console.log(op.apply(1));
