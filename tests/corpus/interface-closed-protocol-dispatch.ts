// A class-backed interface used only with compiled class instances: every
// value is a capsule of a class the dispatch has an arm for, so the checked
// fallback is unreachable. Field assignment, a factory and a call argument
// all flow the interface value through static code.
interface Op {
  apply(n: number): number;
}

class Add implements Op {
  amount: number;
  constructor(amount: number) {
    this.amount = amount;
  }
  apply(n: number): number {
    return n + this.amount;
  }
}

class Mul implements Op {
  factor: number;
  constructor(factor: number) {
    this.factor = factor;
  }
  apply(n: number): number {
    return n * this.factor;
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
console.log(applyTwice(new Add(7), 3), applyTwice(new Mul(2), 3));
