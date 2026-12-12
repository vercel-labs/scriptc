// A JavaScript ancestor's `on` override may answer a replacement object for a
// runtime-selected event while a derived override discards that result and
// answers its own receiver. The registration keeps the ancestor's result ABI,
// so the replacement never reaches a derived-class guard.
import { EventEmitter } from "node:events";

const make = (value) => value;

class PickingEmitter extends EventEmitter {
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new PickingEmitter());
    return this;
  }
}

class Derived extends PickingEmitter {
  on(event, listener) {
    super.on(event, listener);
    return this;
  }
}

const derived = new Derived();
const kept = derived.on("hello", () => console.log("hello fired"));
console.log("kept is derived", kept === derived);
derived.emit("hello");

const swapped = derived.on("swap", () => console.log("swap fired"));
console.log("swapped is derived", swapped === derived);
console.log("swapped is picking", swapped instanceof PickingEmitter);
console.log("listeners", derived.listenerCount("hello"), derived.listenerCount("swap"));
derived.emit("swap");
