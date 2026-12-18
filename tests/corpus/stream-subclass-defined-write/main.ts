// A Writable subclass whose constructor sets no _write: a define after
// construction is the hook Node runs, as a data property and as a getter.
import { Writable } from "node:stream";

class W extends Writable {
  constructor() {
    super({});
  }
}

const w: any = new W();
const dataWrite = function (chunk: any, enc: any, cb: any) {
  console.log("data write", chunk.toString());
  cb();
};
Object.defineProperty(w, "_write", { value: dataWrite, configurable: true, writable: true });
console.log("data read", w._write === dataWrite);
w.on("finish", () => console.log("data finish"));
w.end("a");

const g: any = new W();
const getterWrite = function (chunk: any, enc: any, cb: any) {
  console.log("getter write", chunk.toString());
  cb();
};
Object.defineProperty(g, "_write", {
  get() {
    console.log("write getter");
    return getterWrite;
  },
  configurable: true,
});
console.log("getter read", g._write === getterWrite);
g.on("finish", () => console.log("getter finish"));
g.end("b");

setTimeout(() => console.log("done"), 200);
