// An explicit `s[Symbol.asyncIterator](arg)` head evaluates the member read,
// then the argument, then the call. The dispatch path that runs a replaced
// member or a getter-answered member must pass the argument through: its
// side effects and value are part of the call Node makes.
import { Readable } from "node:stream";

let order: string[] = [];

function argument(value: number): number {
  order.push("arg");
  return value;
}

function iteratorOf(values: number[], check: (value: number) => void): any {
  let step = 0;
  return {
    next: async () => {
      if (step === 0) check(0);
      return step < values.length
        ? { value: values[step++], done: false }
        : { value: undefined, done: true };
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

class Base extends Readable {
  private pending: number[];
  constructor(chunks: number[]) {
    super({ objectMode: true });
    this.pending = chunks;
  }
  _read(): void {
    const next = this.pending.shift();
    this.push(next === undefined ? null : next);
  }
}

// A program-replaced member on a Readable subclass instance: the call's
// argument still evaluates and reaches the replaced function.
const replacedSource = new Base([1, 2, 3]);
const replacedAny = replacedSource as any;
replacedAny[Symbol.asyncIterator] = (limit: any) => {
  order.push(`member:${String(limit)}`);
  return iteratorOf([1, 3], () => {
    if (limit !== 7) order.push("bad-arg");
  });
};
order = [];
const replacedOut: number[] = [];
// @ts-expect-error -- the declared member takes no argument; the runtime function does.
for await (const value of replacedSource[Symbol.asyncIterator](argument(7))) {
  replacedOut.push(value as number);
}
console.log("replaced", replacedOut.join(","), order.join(","));

// A getter-answered member: the getter runs before the argument, and the
// function it answers receives it.
class Accessor extends Readable {
  private pending: number[];
  constructor(chunks: number[]) {
    super({ objectMode: true });
    this.pending = chunks;
  }
  _read(): void {
    const next = this.pending.shift();
    this.push(next === undefined ? null : next);
  }
  // @ts-expect-error -- an accessor override is the shape under test.
  get [Symbol.asyncIterator](): any {
    order.push("get");
    return (limit: number) => {
      order.push(`call:${String(limit)}`);
      return iteratorOf([2, 4], () => {
        if (limit !== 9) order.push("bad-arg");
      });
    };
  }
}

const accessorSource = new Accessor([1, 2, 3]);
order = [];
const accessorOut: number[] = [];
for await (const value of accessorSource[Symbol.asyncIterator](argument(9))) {
  accessorOut.push(value as number);
}
console.log("accessor", accessorOut.join(","), order.join(","));
