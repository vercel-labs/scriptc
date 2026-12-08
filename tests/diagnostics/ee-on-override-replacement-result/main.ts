// A derived class inherits a JavaScript `on` override that may answer a
// replacement object. The call site is typed as the derived class, so a used
// result would need a subclass downcast of a value that may not be the
// receiver; the site is refused by name instead.
import { PickingEmitter } from "./base.js";

class Derived extends PickingEmitter {}

const derived = new Derived();
const swapped = derived.on("swap", () => console.log("swap fired"));
console.log("swapped is derived", swapped instanceof Derived);
derived.emit("swap");
