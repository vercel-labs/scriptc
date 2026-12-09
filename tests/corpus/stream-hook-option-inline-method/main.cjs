const { Transform, Writable } = require("node:stream");
function show(label, s, key) {
  const a = s[key];
  const b = s[key];
  console.log(label, key, typeof a, a === b,
    Object.prototype.hasOwnProperty.call(s, key),
    Object.prototype.propertyIsEnumerable.call(s, key));
}
const t = new Transform({
  transform(chunk, enc, cb) { console.log("transform ran"); cb(null, chunk); },
  flush(cb) { console.log("flush ran"); cb(); },
});
show("t", t, "_transform");
show("t", t, "_flush");
t.resume();
t.on("finish", () => console.log("t finish"));
t.end("a");

const w = new Writable({
  write(chunk, enc, cb) { console.log("write ran", chunk.toString()); cb(); },
  writev(chunks, cb) { console.log("writev ran", chunks.length); cb(); },
  final(cb) { console.log("final ran"); cb(); },
});
show("w", w, "_write");
show("w", w, "_writev");
show("w", w, "_final");
w.cork();
w.write("b");
w.write("c");
w.uncork();
w.on("finish", () => console.log("w finish"));
w.end();
setTimeout(() => console.log("done"), 150);
