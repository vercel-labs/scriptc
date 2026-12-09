const { Transform, Writable } = require("node:stream");
const t = new Writable();
const fn = function (chunk, enc, cb) { console.log("defined write ran", String(chunk)); cb(); };
Object.defineProperty(t, "_write", { get() { return fn; }, configurable: true });
console.log("read", typeof t._write, Object.prototype.hasOwnProperty.call(t, "_write"));
t.write("a", () => {
  console.log("written");
  delete t._write;
  console.log("after", Object.prototype.hasOwnProperty.call(t, "_write"));
  setTimeout(() => console.log("done"), 100);
});
t.end();
