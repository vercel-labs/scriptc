// An on override with a JavaScript body may return a replacement value
// instead of the receiver: Node hands that value to the call site, and the
// compiled registration returns the override's own result too.
import { EventEmitter } from "node:events";

// The untyped identity keeps the inferred method type assignable to the base
// (a plain `new Replacing()` would infer a non-polymorphic return).
const make = (value) => value;

class Replacing extends EventEmitter {
  on(name, cb) {
    super.on(name, cb);
    return make(new Replacing());
  }
}

const receiver = new Replacing();
const result = receiver.on("x", () => console.log("x fired"));
console.log("replacement", result !== receiver, result instanceof Replacing);
receiver.emit("x");
