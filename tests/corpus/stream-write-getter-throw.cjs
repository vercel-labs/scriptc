const { Writable } = require("node:stream");
const w = new Writable({ write(chunk, enc, cb) { console.log("fallback-write"); cb(); } });
Object.defineProperty(w, "_write", {
  configurable: true,
  get() {
    throw new Error("write getter boom");
  },
});
try {
  w.write("x");
  console.log("write-returned");
} catch (error) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("end"), 60);
