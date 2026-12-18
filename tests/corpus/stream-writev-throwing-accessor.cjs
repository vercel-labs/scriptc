// The first _writev read selects the batch and a later read throws: the
// throw reaches the caller, and no native invoker runs without a callee.
const { Writable } = require("node:stream");
const w = new Writable({ write(chunk, enc, cb) { cb(); } });
let reads = 0;
Object.defineProperty(w, "_writev", {
  configurable: true,
  get() {
    reads++;
    if (reads === 1) {
      return function (chunks, cb) {
        cb();
      };
    }
    throw new Error("getter boom");
  },
});
w.cork();
w.write("a");
w.write("b");
try {
  w.uncork();
  console.log("uncork returned");
} catch (error) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("done", reads), 50);
