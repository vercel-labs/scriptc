// The hook a stream reads at finalization is the instance's: assigning it
// after construction replaces the configured one, as Node does.
import { Transform } from "node:stream";

const t: any = new Transform({
  transform(chunk: any, enc: any, cb: any) {
    cb(null, chunk);
  },
});
t._final = function (cb: any) {
  console.log("late final");
  cb();
};
t.on("finish", () => console.log("finish"));
t.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
