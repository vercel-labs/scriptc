// An accessor-defined hook on a stream subclass instance: a constructor
// option's own property, an absent hook, and a getter that answers a value
// the machinery does not call.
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
const gfn = function (cb) { console.log("getter flush ran"); cb(); };
Object.defineProperty(asAny(s), "_flush", {
  get() { console.log("set getter read"); return gfn; },
  configurable: true,
});
console.log("set read", typeof s._flush, s._flush === gfn, Object.prototype.hasOwnProperty.call(s, "_flush"));
s.resume();
s.on("finish", () => console.log("set finish"));
s.end("a");

class NoFlush extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const n = new NoFlush();
Object.defineProperty(asAny(n), "_flush", {
  get() { console.log("absent getter read"); return gfn; },
  configurable: true,
});
console.log("absent read", typeof n._flush, n._flush === gfn, Object.prototype.hasOwnProperty.call(n, "_flush"));
n.resume();
n.on("finish", () => console.log("absent finish"));
n.end("b");

class Five extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const f = new Five();
Object.defineProperty(asAny(f), "_flush", {
  get() { console.log("five getter read"); return 5; },
  configurable: true,
});
console.log("five read", f._flush, Object.prototype.hasOwnProperty.call(f, "_flush"));
f.resume();
f.on("finish", () => console.log("five finish"));
f.end("c");

setTimeout(() => console.log("done"), 200);
