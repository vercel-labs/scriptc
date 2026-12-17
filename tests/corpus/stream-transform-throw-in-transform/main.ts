// A Transform whose transform function throws synchronously: Node calls
// _transform from _write without a try/catch, so the throw escapes to the
// caller of end() instead of becoming a stream error, and the write stays
// uncompleted.
import { Transform } from "node:stream";

const transform = new Transform({
  transform(chunk, encoding, callback) {
    console.log("transform");
    throw new Error("synct");
  },
});
transform.on("error", (error: Error) => console.log("error", error.message));
transform.on("close", () => console.log("close"));
transform.on("finish", () => console.log("finish"));
try {
  transform.end("x");
  console.log("end returned");
} catch (error: any) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("late"), 100);
