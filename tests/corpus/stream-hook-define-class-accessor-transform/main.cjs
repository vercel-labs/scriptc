const { Transform, Writable } = require("node:stream");
class T extends Transform {
  _transform(chunk, enc, cb) { console.log("prototype transform ran", String(chunk)); cb(null, chunk); }
}
const t = new T();
const fn = function (chunk, enc, cb) { console.log("defined transform ran", String(chunk)); cb(null, chunk); };
Object.defineProperty(t, "_transform", { get() { return fn; }, configurable: true });
console.log("read", typeof t._transform, Object.prototype.hasOwnProperty.call(t, "_transform"));
t.resume();
t.write("a", () => {
  console.log("wrote a");
  delete t._transform;
  console.log("after", typeof t._transform, Object.prototype.hasOwnProperty.call(t, "_transform"), t._transform === fn);
  t.write("b", () => {
    console.log("wrote b");
    t.end(() => { console.log("finish"); setTimeout(() => console.log("done"), 100); });
  });
});
