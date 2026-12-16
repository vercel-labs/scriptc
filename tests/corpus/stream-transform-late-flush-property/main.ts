// A Transform held as `any` with a flush assigned after construction: the
// hook is an own property, so reading it answers the same function, and
// deleting it removes the hook — the configured flush must not come back.
import { Transform } from "node:stream";

const transform: any = new Transform({
  transform(chunk: any, encoding: any, callback: any) {
    callback(null, chunk);
  },
  flush(callback: any) {
    console.log("constructor flush");
    callback();
  },
});
const late = function (callback: any) {
  console.log("late flush");
  callback();
};
transform._flush = late;
console.log("same", transform._flush === late);
delete transform._flush;
console.log("gone", transform._flush === undefined);
transform.on("finish", () => console.log("finish"));
transform.resume();
transform.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
