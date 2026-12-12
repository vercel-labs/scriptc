// A generic class's hook bodies lower once per instantiation; the shadow
// caches must not share captures between Box<number> and Box<string>.
import { Writable } from "node:stream";

class Box<T> {
  value: T;
  constructor(value: T) {
    this.value = value;
  }
  make(): Writable {
    const value = this.value;
    return new Writable({
      write(_chunk: any, _enc: any, cb: any) {
        const inner = new Writable({
          write(_c2: any, _e2: any, cb2: any) {
            console.log("inner", String(value));
            cb2();
          },
        });
        inner.write("in");
        inner.end();
        cb();
      },
    });
  }
}

const a: Writable = new Box<number>(7).make();
const b: Writable = new Box<string>("s").make();
void (a as any)["_write"];
void (b as any)["_write"];
a.write("a");
a.end();
b.write("b");
b.end();
