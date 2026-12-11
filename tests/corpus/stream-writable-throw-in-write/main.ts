// A Writable whose write function throws synchronously: Node calls _write
// from doWrite without a try/catch, so the throw escapes to the caller of
// end() instead of becoming a stream error. The write is left uncompleted,
// so no 'error', 'close' or 'finish' follows.
import { Writable } from "node:stream";

const writable = new Writable({
  write(chunk, encoding, callback) {
    console.log("write");
    throw new Error("sync");
  },
});
writable.on("error", (error: Error) => console.log("error", error.message));
writable.on("close", () => console.log("close"));
writable.on("finish", () => console.log("finish"));
try {
  writable.end("x");
  console.log("end returned");
} catch (error: any) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("late"), 100);
