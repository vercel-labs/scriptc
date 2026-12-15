import { Transform } from "node:stream";
const t: any = new Transform({
  transform(chunk: any, enc: any, cb: any) { cb(null, chunk); },
  flush(cb: any) { console.log("ctor flush"); cb(); },
});
Object.defineProperty(t, "_flush", {
  get() {
    console.log("getter");
    return function (cb: any) { console.log("accessor flush"); cb(); };
  },
  configurable: true,
});
console.log("read type", typeof t._flush);
t.on("finish", () => console.log("finish"));
t.resume();
t.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 50);
