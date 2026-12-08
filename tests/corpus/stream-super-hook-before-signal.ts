import { Writable } from "node:stream";
class Before extends Writable {
  constructor(signal: AbortSignal) {
    super({
      write(chunk, enc, cb) {
        cb();
      },
      signal,
    });
  }
}
class After extends Writable {
  constructor(signal: AbortSignal) {
    super({
      signal,
      write(chunk, enc, cb) {
        cb();
      },
    });
  }
}
const controller = new AbortController();
const before = new Before(controller.signal);
console.log("before-constructed", before.writable);
before.on("finish", () => console.log("before-finish"));
before.end("x");
const after = new After(controller.signal);
console.log("after-constructed", after.writable);
after.on("finish", () => console.log("after-finish"));
after.end("y");
setTimeout(() => console.log("end"), 100);
