// A Writable subclass whose constructor sets no _final: a define after
// construction is the final Node runs at end, as a value and as a getter.
import { Writable } from "node:stream";

class W extends Writable {
  constructor() {
    super({ write(chunk: any, enc: any, cb: any) { cb(); } });
  }
}

const w: any = new W();
const dataFinal = function (cb: any) {
  console.log("data final");
  cb();
};
Object.defineProperty(w, "_final", { value: dataFinal, configurable: true, writable: true });
console.log("data read", w._final === dataFinal);
w.on("finish", () => console.log("data finish"));
w.end("a");

const g: any = new W();
const getterFinal = function (cb: any) {
  console.log("getter final");
  cb();
};
Object.defineProperty(g, "_final", { get() { return getterFinal; }, configurable: true });
console.log("getter read", g._final === getterFinal);
g.on("finish", () => console.log("getter finish"));
g.end("b");

setTimeout(() => console.log("done"), 200);
