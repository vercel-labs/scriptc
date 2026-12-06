const { Transform, Writable } = require("node:stream");
class T extends Writable {
  _write(chunk, enc, cb) { console.log("prototype write ran", String(chunk)); cb(); }
}
const t = new T();
const fn = function (chunk, enc, cb) { console.log("defined write ran", String(chunk)); cb(); };
Object.defineProperty(t, "_write", { get() { return fn; }, configurable: true });
console.log("read", typeof t._write, Object.prototype.hasOwnProperty.call(t, "_write"));
t.write("a", () => {
  console.log("wrote a");
  delete t._write;
  console.log("after", typeof t._write, Object.prototype.hasOwnProperty.call(t, "_write"), t._write === fn);
  t.write("b", () => {
    console.log("wrote b");
    t.end(() => { console.log("finish"); setTimeout(() => console.log("done"), 100); });
  });
});
