// A closed interface stores its values as the native union of the classes
// that implement it: fields, parameters, returns, arrays and inherited
// implementations all flow through it, and a call dispatches on the tag.
interface Op {
  apply(n: number): number;
}

class Add implements Op {
  by: number;
  constructor(by: number) {
    this.by = by;
  }
  apply(n: number): number {
    return n + this.by;
  }
}

class Mul implements Op {
  by: number;
  constructor(by: number) {
    this.by = by;
  }
  apply(n: number): number {
    return n * this.by;
  }
}

class Sub extends Add {
  override apply(n: number): number {
    return n - this.by;
  }
}

class Holder {
  op: Op;
  constructor(op: Op) {
    this.op = op;
  }
  run(n: number): number {
    return this.op.apply(n);
  }
}

function pick(flag: boolean): Op {
  return flag ? new Add(2) : new Mul(3);
}

function applyTwice(op: Op, n: number): number {
  return op.apply(op.apply(n));
}

const held = new Holder(new Add(1));
console.log(held.run(10));
held.op = new Mul(4);
console.log(held.run(10));
console.log(pick(true).apply(5), pick(false).apply(5));
console.log(applyTwice(new Add(7), 3), applyTwice(new Sub(2), 10));

const ops: Op[] = [new Add(1), new Mul(2), new Sub(3)];
let total = 0;
for (const op of ops) total += op.apply(5);
console.log(total);
