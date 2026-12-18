const { Transform, Writable } = require("node:stream");
class T extends Writable {
  _write(chunk, enc, cb) { cb(); }
  _writev(chunks, cb) { console.log("prototype writev ran", chunks.length); cb(); }
}
const t = new T();
const fn = function (chunks, cb) { console.log("defined writev ran", chunks.length); cb(); };
Object.defineProperty(t, "_writev", { get() { return fn; }, configurable: true });
console.log("read", typeof t._writev, Object.prototype.hasOwnProperty.call(t, "_writev"));
t.cork();
t.write("1");
t.write("2");
t.uncork();
t.cork();
t.write("3");
t.write("4");
t.uncork();
setTimeout(() => {
  console.log("wrote batch");
  delete t._writev;
  console.log("after", typeof t._writev, Object.prototype.hasOwnProperty.call(t, "_writev"), t._writev === fn);
  t.cork();
  t.write("5");
  t.write("6");
  t.uncork();
  t.end(() => { console.log("finish"); setTimeout(() => console.log("done"), 100); });
}, 100);
