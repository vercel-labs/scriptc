// new Console reads inspectOptions.colors once per distinct stream: Node
// keys its options map by stream, so stderr defaulting to stdout, or the
// same stream object passed for both, is one entry and one read; two
// streams are two. A throwing getter's error leaves the constructor.
import { Console } from "node:console";
import { Writable } from "node:stream";

class Sink extends Writable {
  _write(_chunk: unknown, _encoding: string, done: () => void): void {
    done();
  }
}

let reads = 0;
const counted = (): object => ({
  get colors(): undefined {
    reads += 1;
    return undefined;
  },
});

function count(label: string, build: () => unknown): void {
  reads = 0;
  try {
    build();
    console.log(label, reads);
  } catch (error) {
    console.log(label, "threw", (error as Error).message, reads);
  }
}

const w = new Sink();
const other = new Sink();
const asWritable: Writable = w;

count("stdout only", () => new Console({ stdout: w, inspectOptions: counted() }));
count("same stream twice", () => new Console({ stdout: w, stderr: w, inspectOptions: counted() }));
count("same stream, wider type", () =>
  new Console({ stdout: w, stderr: asWritable, inspectOptions: counted() }),
);
count("two streams", () => new Console({ stdout: w, stderr: other, inspectOptions: counted() }));
count("process streams", () =>
  new Console({ stdout: process.stdout, stderr: process.stderr, inspectOptions: counted() }),
);
count("process.stdout only", () => new Console({ stdout: process.stdout, inspectOptions: counted() }));
count("beside colorMode", () =>
  new Console({ stdout: w, stderr: w, colorMode: true, inspectOptions: counted() }),
);
count("throwing getter", () =>
  new Console({
    stdout: w,
    inspectOptions: {
      get colors(): boolean {
        reads += 1;
        throw new Error("colors threw");
      },
    },
  }),
);
