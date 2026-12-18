const { Writable } = require("node:stream");
let reads = 0;
const w = new Writable({ write(chunk, enc, cb) { cb(); } });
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
