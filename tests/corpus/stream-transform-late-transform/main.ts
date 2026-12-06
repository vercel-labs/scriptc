// The hook a stream reads at finalization is the instance's: assigning it
// after construction replaces the configured one, as Node does.
import { Transform } from "node:stream";

const t: any = new Transform({
  transform(chunk: any, enc: any, cb: any) {
    console.log("early transform");
    cb(null, chunk);
  },
});
t._transform = function (chunk: any, enc: any, cb: any) {
  console.log("late transform");
  cb(null, chunk);
};
t.on("data", (c: any) => console.log("data", c.toString()));
t.on("finish", () => console.log("finish"));
t.end("x");
setTimeout(() => console.log("late"), 100);
