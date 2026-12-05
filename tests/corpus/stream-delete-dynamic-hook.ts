import { Writable } from "node:stream";
const w = new Writable({
  write(chunk, enc, cb) {
    console.log("write", String(chunk));
    cb();
  },
  writev(chunks, cb) {
    console.log("writev", chunks.length);
    cb();
  },
});
const dyn: any = w;
delete dyn._writev;
w.cork();
w.write("a");
w.write("b");
w.on("finish", () => console.log("finish"));
w.uncork();
w.end();
setTimeout(() => console.log("end"), 100);
