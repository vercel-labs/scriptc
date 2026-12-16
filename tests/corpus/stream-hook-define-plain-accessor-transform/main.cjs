const { Transform, Writable } = require("node:stream");
const t = new Transform();
const fn = function (chunk, enc, cb) { console.log("defined transform ran", String(chunk)); cb(null, chunk); };
Object.defineProperty(t, "_transform", { get() { return fn; }, configurable: true });
console.log("read", typeof t._transform, Object.prototype.hasOwnProperty.call(t, "_transform"));
t.resume();
t.on("finish", () => {
  console.log("finish");
  delete t._transform;
  console.log("after", Object.prototype.hasOwnProperty.call(t, "_transform"));
  setTimeout(() => console.log("done"), 100);
});
t.write("a");
t.end();
