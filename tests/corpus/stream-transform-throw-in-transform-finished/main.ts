// @exit: 1
// A Transform whose transform function throws synchronously, with a
// finished() callback attached: the throw still escapes to the caller of
// end() (here top level), so the process ends with an uncaught error and
// the finished callback never runs.
import { Transform, finished } from "node:stream";

const transform = new Transform({
  transform(chunk, encoding, callback) {
    console.log("transform");
    throw new Error("synct");
  },
});
finished(transform, () => console.log("finished"));
transform.end("x");
console.log("end returned");
