// The explicit `s[Symbol.asyncIterator]()` call reads the member through the
// property (running a getter) and calls what it answered; the loop then opens
// that answer once, as Node's GetIterator does. The stream itself must not be
// consumed directly.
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
  get [Symbol.asyncIterator](): any {
    console.log("getter");
    return () => {
      let step = 0;
      const values = [1, 3];
      return {
        next: async () =>
          step < values.length
            ? { value: values[step++], done: false }
            : { value: undefined, done: true },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    };
  }
}

function open(source: Readable): any {
  return source[Symbol.asyncIterator]();
}

(async () => {
  const source = new Odd([1, 2, 3, 4]) as unknown as Readable;
  const out: number[] = [];
  let opened: any;
  try {
    opened = open(source);
  } catch (error) {
    console.log("open error", (error as Error).message);
  }
  console.log("opened", typeof opened);
  try {
    for await (const value of opened) out.push(value);
  } catch (error) {
    console.log("error", (error as Error).message);
  }
  console.log("odd", out.join(","));
})();
