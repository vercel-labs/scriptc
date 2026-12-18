import { Transform } from "node:stream";
const t: any = new Transform({
  transform(chunk: any, enc: any, cb: any) { cb(null, chunk); },
  flush(cb: any) { console.log("ctor flush"); cb(); },
});
const fn = function (cb: any) { console.log("defined flush"); cb(); };
Object.defineProperty(t, "_flush", { value: fn, writable: true, configurable: true });
console.log("read", t._flush === fn, typeof t._flush);
t.on("finish", () => console.log("finish"));
t.resume();
t.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 50);
