const { Transform } = require("node:stream");
const fn = function (cb) { console.log("flush ran"); cb(); };
const t = new Transform({ transform(chunk, enc, cb) { cb(null, chunk); } });
Object.defineProperty(t, "_flush", { value: fn });
console.log("before", typeof t._flush, t._flush === fn);
delete t._flush;
console.log("after", typeof t._flush, t._flush === fn);
console.log("own after", Object.prototype.hasOwnProperty.call(t, "_flush"));
t.on("finish", () => console.log("finish"));
t.resume();
t.end("a");
setTimeout(() => console.log("done"), 150);

const fn2 = function (cb) { console.log("configurable flush ran"); cb(); };
const u = new Transform({ transform(chunk, enc, cb) { cb(null, chunk); } });
Object.defineProperty(u, "_flush", { value: fn2, configurable: true });
delete u._flush;
console.log("configurable after", typeof u._flush,
  Object.prototype.hasOwnProperty.call(u, "_flush"));
u.on("finish", () => console.log("finish2"));
u.resume();
u.end("b");
setTimeout(() => console.log("done2"), 300);
