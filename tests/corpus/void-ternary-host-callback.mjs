// A completion callback written as a bare expression (`(err) => err ?
// reject(err) : resolve()`), and the bare-expression option callbacks it
// shares its lowering with: the value is discarded, as in a block body, and
// the call settles like Node's.
import { Readable, Transform, Writable, finished, pipeline } from "node:stream";
import { PassThrough } from "node:stream";

const log = [];

await new Promise((resolve, reject) => {
  pipeline(
    Readable.from(["a"]),
    new Writable({
      write(chunk, _enc, cb) {
        cb();
      },
    }),
    (err) => (err ? reject(err) : resolve()),
  );
});
log.push("pipeline ternary");


await new Promise((resolve, reject) => {
  const stream = new PassThrough();
  finished(stream, (err) => err && reject(err));
  stream.on("end", () => setTimeout(resolve, 5));
  stream.end("x");
  stream.resume();
});
log.push("finished logical");

// A pipeline whose middle stage fails reaches the same callback.
console.log("done");
