const { Transform, Writable } = require("node:stream");
const t = new Transform({ transform(c, e, cb) { cb(null, c); } });
const fn = function (cb) { console.log("defined flush ran"); cb(); };
Object.defineProperty(t, "_flush", { get() { return fn; }, configurable: true });
console.log("read", typeof t._flush, Object.prototype.hasOwnProperty.call(t, "_flush"));
t.resume();
t.on("finish", () => {
  console.log("finish");
  delete t._flush;
  console.log("after", Object.prototype.hasOwnProperty.call(t, "_flush"));
  const u = new Transform({ transform(c, e, cb) { cb(null, c); } });
  Object.defineProperty(u, "_flush", { get() { return fn; }, configurable: true });
  delete u._flush;
  u.resume();
  u.on("finish", () => { console.log("clean finish"); setTimeout(() => console.log("done"), 100); });
  u.end("b");
});
t.end("a");
