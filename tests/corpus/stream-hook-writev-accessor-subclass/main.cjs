const { Writable } = require("node:stream");
class W extends Writable {
  constructor() {
    super({ write(chunk, enc, cb) { cb(); } });
  }
}
let reads = 0;
const w = new W();
Object.defineProperty(w, "_writev", {
  configurable: true,
  get() {
    reads++;
    const tag = reads;
    console.log("get", tag);
    return function (chunks, cb) {
      console.log("writer", tag, chunks.length);
      cb();
    };
  },
});
w.cork();
w.write("a");
w.write("b");
w.on("finish", () => console.log("finish gets", reads));
w.uncork();
w.end();
setTimeout(() => console.log("done"), 100);
