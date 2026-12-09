const { Transform, Writable } = require("node:stream");
const tf = function (chunk, enc, cb) { cb(null, chunk); };
const fl = function (cb) { console.log("flush ran"); cb(); };
const t = new Transform({ transform: tf, flush: fl });
console.log("transform", typeof t._transform, t._transform === tf,
  Object.prototype.hasOwnProperty.call(t, "_transform"));
console.log("flush", typeof t._flush, t._flush === fl,
  Object.prototype.hasOwnProperty.call(t, "_flush"));
const wr = function (chunk, enc, cb) { cb(); };
const wv = function (chunks, cb) { console.log("writev ran"); cb(); };
const fi = function (cb) { console.log("final ran"); cb(); };
const w = new Writable({ write: wr, writev: wv, final: fi });
console.log("write", typeof w._write, w._write === wr,
  Object.prototype.hasOwnProperty.call(w, "_write"));
console.log("writev", typeof w._writev, w._writev === wv,
  Object.prototype.hasOwnProperty.call(w, "_writev"));
console.log("final", typeof w._final, w._final === fi,
  Object.prototype.hasOwnProperty.call(w, "_final"));
t.resume();
t.on("finish", () => console.log("finish"));
t.end("a");
w.on("finish", () => console.log("wfinish"));
w.end("b");
setTimeout(() => console.log("done"), 100);
