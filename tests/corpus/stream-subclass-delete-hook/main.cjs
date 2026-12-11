// Deleting a hook on a stream subclass instance: a constructor option's own
// property, an absent hook, a defined own value, and the prototype hook the
// delete falls back to.
const { Transform } = require("node:stream");
function asAny(v) { return v; }

class SetFlush extends Transform {
  constructor() {
    super({
      transform(chunk, enc, cb) { cb(null, chunk); },
      flush(cb) { console.log("set flush ran"); cb(); },
    });
  }
}
const s = new SetFlush();
console.log("set own", Object.prototype.hasOwnProperty.call(s, "_flush"), typeof s._flush);
delete s._flush;
console.log("set after", typeof s._flush, s._flush === undefined, Object.prototype.hasOwnProperty.call(s, "_flush"));
s.resume();
s.on("finish", () => console.log("set finish"));
s.end("a");

class NoFlush extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const n = new NoFlush();
console.log("absent own", Object.prototype.hasOwnProperty.call(n, "_flush"), typeof n._flush);
delete n._flush;
console.log("absent after", typeof n._flush, Object.prototype.hasOwnProperty.call(n, "_flush"));
n.resume();
n.on("finish", () => console.log("absent finish"));
n.end("b");

class ProtoFlush extends Transform {
  constructor() {
    super({
      transform(chunk, enc, cb) { cb(null, chunk); },
      flush(cb) { console.log("option flush ran"); cb(); },
    });
  }
  _flush(cb) { console.log("prototype flush ran"); cb(); }
}
const p = new ProtoFlush();
console.log("proto own", Object.prototype.hasOwnProperty.call(p, "_flush"), typeof p._flush);
delete p._flush;
console.log("proto after", typeof p._flush, Object.prototype.hasOwnProperty.call(p, "_flush"));
p.resume();
p.on("finish", () => console.log("proto finish"));
p.end("c");

class Defined extends Transform {
  constructor() { super({ transform(chunk, enc, cb) { cb(null, chunk); } }); }
}
const d = new Defined();
const own = function (cb) { console.log("defined flush ran"); cb(); };
Object.defineProperty(asAny(d), "_flush", { value: own, configurable: true });
console.log("defined own", Object.prototype.hasOwnProperty.call(d, "_flush"), typeof d._flush);
delete d._flush;
console.log("defined after", typeof d._flush, Object.prototype.hasOwnProperty.call(d, "_flush"));
d.resume();
d.on("finish", () => console.log("defined finish"));
d.end("e");

setTimeout(() => console.log("done"), 200);
