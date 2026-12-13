// A Writable whose writev function throws synchronously: like _write, the
// call is not wrapped, so a corked batch that throws on _writev lets the
// throw escape to the caller of end() and the write stays uncompleted.
import { Writable } from "node:stream";

const writable = new Writable({
  writev(chunks, callback) {
    console.log("writev", chunks.length);
    throw new Error("syncv");
  },
});
writable.on("error", (error: Error) => console.log("error", error.message));
writable.on("close", () => console.log("close"));
writable.on("finish", () => console.log("finish"));
writable.cork();
writable.write("a");
writable.write("b");
try {
  writable.end("c");
  console.log("end returned");
} catch (error: any) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("late"), 100);
