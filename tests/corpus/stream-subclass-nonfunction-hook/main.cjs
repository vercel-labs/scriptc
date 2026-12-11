// A non-function hook value on a stream subclass instance: it reads back as
// the value, the machinery calls no hook, and a delete restores the
// constructor/prototype behaviour.
const { Transform } = require("node:stream");
function asAny(v) { return v; }

class SetFlush extends Transform {
  constructor() {
    super({
      transform(chunk, enc, cb) { cb(null, chunk); },
      flush(cb) { console.log("option flush ran"); cb(); },
    });
  }
}
const s = new SetFlush();
Object.defineProperty(asAny(s), "_flush", { value: 5, configurable: true });
console.log("set read", s._flush, Object.prototype.hasOwnProperty.call(s, "_flush"));
s.resume();
s.on("finish", () => console.log("set finish"));
s.end("a");

class NoFlush extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const n = new NoFlush();
n._flush = 5;
console.log("absent read", n._flush, Object.prototype.hasOwnProperty.call(n, "_flush"));
n.resume();
n.on("finish", () => console.log("absent finish"));
n.end("b");

class Defined extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const d = new Defined();
Object.defineProperty(asAny(d), "_flush", { value: 7, configurable: true });
console.log("delete read", d._flush, Object.prototype.hasOwnProperty.call(d, "_flush"));
delete d._flush;
console.log("delete after", d._flush, Object.prototype.hasOwnProperty.call(d, "_flush"));
d.resume();
d.on("finish", () => console.log("delete finish"));
d.end("c");

setTimeout(() => console.log("done"), 200);
