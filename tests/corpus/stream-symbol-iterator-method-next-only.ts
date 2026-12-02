// A Readable subclass overrides [Symbol.asyncIterator] with a method whose
// answer carries its own [Symbol.asyncIterator]. Node calls the member once
// and steps the answer as it is; opening the answer again would call that
// member a second time. The extension property must not be observed.
import { Readable } from "node:stream";

let opens = 0;
let reopens = 0;

class Wrapped extends Readable {
  private pending: number[];
  constructor(chunks: number[]) {
    super({ objectMode: true });
    this.pending = chunks;
  }
  _read(): void {
    const next = this.pending.shift();
    this.push(next === undefined ? null : next);
  }
  [Symbol.asyncIterator](): any {
    opens += 1;
    let step = 0;
    return {
      next: async () =>
        step === 0
          ? ((step += 1), { value: 7, done: false })
          : { value: undefined, done: true },
      [Symbol.asyncIterator]() {
        reopens += 1;
        return this;
      },
    };
  }
}

async function collect(source: Readable): Promise<number[]> {
  const out: number[] = [];
  for await (const value of source) out.push(value as number);
  return out;
}

(async () => {
  const values = await collect(new Wrapped([1, 2, 3]));
  console.log("values", values.join(","), "opens", opens, "reopens", reopens);
})();
