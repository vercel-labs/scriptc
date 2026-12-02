// A Readable subclass answers [Symbol.asyncIterator] from a getter. Node's
// GetIterator reads the member (running the getter) and calls what it
// answered, so a for-await over a Readable-typed value must run the getter's
// function instead of consuming the stream's own chunks directly.
import { Readable } from "node:stream";

class Odd extends Readable {
  private pending: number[];
  constructor(chunks: number[]) {
    super({ objectMode: true });
    this.pending = chunks;
  }
  _read(): void {
    const next = this.pending.shift();
    this.push(next === undefined ? null : next);
  }
  // @ts-expect-error -- an accessor override is exactly the shape under test
  get [Symbol.asyncIterator](): () => AsyncIterator<number> {
    console.log("getter");
    return () => {
      let step = 0;
      const values = [1, 3];
      return {
        next: async () =>
          step < values.length
            ? { value: values[step++], done: false }
            : { value: undefined, done: true },
      };
    };
  }
}

async function collect(source: Readable): Promise<number[]> {
  const out: number[] = [];
  for await (const value of source) out.push(value as number);
  return out;
}

(async () => {
  const source = new Odd([1, 2, 3, 4]) as unknown as Readable;
  console.log("odd", (await collect(source)).join(","));
})();
