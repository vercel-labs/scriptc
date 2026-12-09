// A Writable subclass whose constructor sets no _writev: corked chunks run
// the hook a define put on the instance, as a value and as a getter.
import { Writable } from "node:stream";

class W extends Writable {
  constructor() {
    super({ write(chunk: any, enc: any, cb: any) { cb(); } });
  }
}

const w: any = new W();
const dataWritev = function (chunks: any, cb: any) {
  console.log("data writev", chunks.length);
  cb();
};
Object.defineProperty(w, "_writev", { value: dataWritev, configurable: true, writable: true });
console.log("data read", w._writev === dataWritev);
w.cork();
w.write("a");
w.write("b");
w.on("finish", () => console.log("data finish"));
w.uncork();
w.end();

const g: any = new W();
const getterWritev = function (chunks: any, cb: any) {
  console.log("getter writev", chunks.length);
  cb();
};
Object.defineProperty(g, "_writev", { get() { return getterWritev; }, configurable: true });
console.log("getter read", g._writev === getterWritev);
g.cork();
g.write("c");
g.write("d");
g.on("finish", () => console.log("getter finish"));
g.uncork();
g.end();

setTimeout(() => console.log("done"), 200);
