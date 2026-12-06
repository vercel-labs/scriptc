const { Transform, Writable } = require("node:stream");
const t = new Writable();
const fn = function (cb) { console.log("defined final ran"); cb(); };
Object.defineProperty(t, "_final", { get() { return fn; }, configurable: true });
console.log("read", typeof t._final, Object.prototype.hasOwnProperty.call(t, "_final"));
t.end();
t.on("finish", () => {
  console.log("finish");
  delete t._final;
  console.log("after", Object.prototype.hasOwnProperty.call(t, "_final"));
  const u = new Writable();
  Object.defineProperty(u, "_final", { get() { return fn; }, configurable: true });
  delete u._final;
  u.end();
  u.on("finish", () => { console.log("clean finish"); setTimeout(() => console.log("done"), 100); });
});
