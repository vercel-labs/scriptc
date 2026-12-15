const { Transform, Writable } = require("node:stream");
class T extends Transform {
  constructor() { super({ transform(c, e, cb) { cb(null, c); } }); }
  _flush(cb) { console.log("prototype flush ran"); cb(); }
}
const t = new T();
const fn = function (cb) { console.log("defined flush ran"); cb(); };
Object.defineProperty(t, "_flush", { get() { return fn; }, configurable: true });
console.log("read", typeof t._flush, Object.prototype.hasOwnProperty.call(t, "_flush"));
t.resume();
t.on("finish", () => {
  console.log("finish");
  const u = new T();
  Object.defineProperty(u, "_flush", { get() { return fn; }, configurable: true });
  delete u._flush;
  console.log("after", typeof u._flush, Object.prototype.hasOwnProperty.call(u, "_flush"), u._flush === fn);
  u.resume();
  u.on("finish", () => { console.log("prototype finish"); setTimeout(() => console.log("done"), 100); });
  u.end("b");
});
t.end("a");
