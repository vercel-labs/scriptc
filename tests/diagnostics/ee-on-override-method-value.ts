// Reading `on` as a value has to answer the function the override replaces,
// which a compiled class keeps as a registration slot rather than a method
// value; the read is refused by name instead of answering undefined.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    console.log(`base ${event}`);
    return super.on(event, listener);
  }
}

const emitter = new Base();
const on = emitter.on;
on.call(emitter, "x", () => console.log("x"));
emitter.emit("x");

// The bracket spelling reads the same member, so it is refused the same way.
const keyed = new Base();
const bracketRead = keyed["on"];
bracketRead.call(keyed, "y", () => console.log("y"));
keyed.emit("y");
