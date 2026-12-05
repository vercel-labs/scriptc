// A Transform subclass whose constructor sets no _transform: a define after
// construction is the transform Node calls, as a value and as a getter.
import { Transform } from "node:stream";

class T extends Transform {
  constructor() {
    super({});
  }
}

const t: any = new T();
const dataTransform = function (chunk: any, enc: any, cb: any) {
  console.log("data transform", chunk.toString());
  cb(null, chunk);
};
Object.defineProperty(t, "_transform", { value: dataTransform, configurable: true, writable: true });
console.log("data read", t._transform === dataTransform);
t.resume();
t.on("finish", () => console.log("data finish"));
t.end("a");

const g: any = new T();
const getterTransform = function (chunk: any, enc: any, cb: any) {
  console.log("getter transform", chunk.toString());
  cb(null, chunk);
};
Object.defineProperty(g, "_transform", { get() { return getterTransform; }, configurable: true });
console.log("getter read", g._transform === getterTransform);
g.resume();
g.on("finish", () => console.log("getter finish"));
g.end("b");

setTimeout(() => console.log("done"), 200);
