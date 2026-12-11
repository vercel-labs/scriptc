import { Transform } from "node:stream";
class Custom extends Transform {
  _transform(chunk: any, enc: any, cb: any) {
    cb(null, chunk);
  }
  _flush(cb: any) {
    console.log("prototype flush");
    cb();
  }
}
const t: any = new Custom();
const own = function (cb: any) { console.log("own flush"); cb(); };
t._flush = own;
console.log("read", t._flush === own, typeof t._flush);
t.on("finish", () => console.log("finish"));
t.resume();
t.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 50);
