// A Transform whose flush function throws: Node's prefinish catches the
// throw and completes the flush with it, so the stream emits 'error' and
// 'close' and never 'finish', instead of the throw surfacing as an uncaught
// error.
import { Transform } from "node:stream";

const stream = new Transform({
  transform(chunk, encoding, callback) {
    callback(null, chunk);
  },
  flush(callback) {
    console.log("flush called");
    throw new Error("flush threw");
  },
});
stream.on("error", (error: Error) => console.log("error", error.message));
stream.on("close", () => console.log("close"));
stream.on("finish", () => console.log("finish"));
stream.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
