// A Transform subclass whose constructor sets only transform (no flush):
// a define after construction is the flush Node runs at finalization, as a
// value and as a getter.
import { Transform } from "node:stream";

class T extends Transform {
  constructor() {
    super({
      transform(chunk: any, enc: any, cb: any) {
        cb(null, chunk);
      },
    });
  }
}

const t: any = new T();
const dataFlush = function (cb: any) {
  console.log("data flush");
  cb();
};
Object.defineProperty(t, "_flush", { value: dataFlush, configurable: true, writable: true });
console.log("data read", t._flush === dataFlush);
t.resume();
t.on("finish", () => console.log("data finish"));
t.end("a");

const g: any = new T();
const getterFlush = function (cb: any) {
  console.log("getter flush");
  cb();
};
Object.defineProperty(g, "_flush", { get() { return getterFlush; }, configurable: true });
console.log("getter read", g._flush === getterFlush);
g.resume();
g.on("finish", () => console.log("getter finish"));
g.end("b");

setTimeout(() => console.log("done"), 200);
