const { Transform, Writable } = require("node:stream");
class T extends Writable {
  _final(cb) { console.log("prototype final ran"); cb(); }
}
const t = new T();
const fn = function (cb) { console.log("defined final ran"); cb(); };
Object.defineProperty(t, "_final", { get() { return fn; }, configurable: true });
console.log("read", typeof t._final, Object.prototype.hasOwnProperty.call(t, "_final"));
t.end();
t.on("finish", () => {
  console.log("finish");
  const u = new T();
  Object.defineProperty(u, "_final", { get() { return fn; }, configurable: true });
  delete u._final;
  console.log("after", typeof u._final, Object.prototype.hasOwnProperty.call(u, "_final"), u._final === fn);
  u.end();
  u.on("finish", () => { console.log("prototype finish"); setTimeout(() => console.log("done"), 100); });
});
