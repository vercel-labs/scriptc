// The hook a stream reads at finalization is the instance's: assigning it
// after construction replaces the configured one, as Node does.
import { Transform } from "node:stream";

const t: any = new Transform({
  transform(chunk: any, enc: any, cb: any) {
    cb(null, chunk);
  },
});
t._flush = function (cb: any) {
  console.log("late flush");
  cb();
};
t.on("data", (c: any) => console.log("data", c.toString()));
t.on("finish", () => console.log("finish"));
t.on("end", () => console.log("end"));
t.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
