// A function assigned to _write, _writev, _transform or _final on a stream
// subclass instance is the own property Node reads: it runs, reads back, and
// a delete removes it so the class's prototype hook runs again.
const { Writable, Transform } = require("node:stream");

class W extends Writable {
  _write(chunk, enc, cb) {
    console.log("proto write", String(chunk));
    cb();
  }
}
const w = new W();
const wf = function (chunk, enc, cb) {
  console.log("own write", String(chunk));
  cb();
};
w._write = wf;
console.log("w identity", w._write === wf);
w.write("a", () => {
  delete w._write;
  console.log("w after typeof", typeof w._write, "own", Object.prototype.hasOwnProperty.call(w, "_write"));
  w.write("b", () => console.log("w done"));
});

class V extends Writable {
  _write(chunk, enc, cb) { cb(); }
  _writev(chunks, cb) {
    console.log("proto writev", chunks.length);
    cb();
  }
}
const v = new V();
const vf = function (chunks, cb) {
  console.log("own writev", chunks.length);
  cb();
};
v._writev = vf;
console.log("v identity", v._writev === vf);
v.cork();
v.write("1");
v.write("2");
v.uncork();
v.cork();
v.write("3");
v.write("4");
setTimeout(() => {
  delete v._writev;
  console.log(
    "v after typeof",
    typeof v._writev,
    "own",
    Object.prototype.hasOwnProperty.call(v, "_writev"),
  );
  v.cork();
  v.write("5");
  v.write("6");
  v.uncork();
}, 50);

class X extends Transform {
  _transform(chunk, enc, cb) {
    console.log("proto transform", String(chunk));
    cb(null, chunk);
  }
}
const x = new X();
const xf = function (chunk, enc, cb) {
  console.log("own transform", String(chunk));
  cb(null, chunk);
};
x._transform = xf;
console.log("x identity", x._transform === xf);
x.resume();
x.write("a", () => {
  delete x._transform;
  console.log(
    "x after typeof",
    typeof x._transform,
    "own",
    Object.prototype.hasOwnProperty.call(x, "_transform"),
  );
  x.write("b", () => console.log("x done"));
});

class F extends Writable {
  _final(cb) {
    console.log("proto final");
    cb();
  }
}
const f1 = new F();
const ff = function (cb) {
  console.log("own final");
  cb();
};
f1._final = ff;
console.log("f identity", f1._final === ff);
delete f1._final;
console.log(
  "f after typeof",
  typeof f1._final,
  "own",
  Object.prototype.hasOwnProperty.call(f1, "_final"),
);
f1.end(() => {
  const f2 = new F();
  f2._final = ff;
  f2.end(() => console.log("f2 done"));
});

setTimeout(() => console.log("done"), 300);
