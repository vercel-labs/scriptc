// A stream built from a dynamic options record answers its hook reads from
// the option it was constructed with.
import { Writable } from "node:stream";

function makeOptions(): any {
  const options: Record<string, any> = {
    write(chunk: unknown, enc: unknown, cb: () => void) {
      cb();
    },
    writev(chunks: unknown, cb: () => void) {
      cb();
    },
  };
  return options;
}

const w = new Writable(makeOptions());
const first = w._writev;
const second = w._writev;
console.log(typeof first, first === second, Object.prototype.hasOwnProperty.call(w, "_writev"));
w.on("finish", () => console.log("finish"));
w.end("x");
setTimeout(() => console.log("done"), 50);
