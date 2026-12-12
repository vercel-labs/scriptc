// Storing super.on(event, listener) in an on override: the checker types the
// expression as the derived `this`, so the local holds that view while the
// forward still walks the prototype chain (each override above answers in
// turn) and the registration reaches the runtime under the original event
// name.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    console.log(`base ${event}`);
    return super.on(event, listener);
  }
}

class Derived extends Base {
  on(event: string, listener: () => void): this {
    console.log(`derived ${event}`);
    const forwarded = super.on(event, listener);
    console.log("same receiver", forwarded === this);
    return forwarded;
  }
}

class Further extends Derived {
  on(event: string, listener: () => void): this {
    const forwarded = super.on(event, listener);
    console.log("further same receiver", forwarded === this);
    return forwarded;
  }
}

const heard = (): void => console.log("greet fired");
const derived = new Derived();
const chained = derived.on("greet", heard);
console.log("chain is the instance", chained === derived);
derived.emit("greet");
derived.off("greet", heard);
derived.emit("greet");

const further = new Further();
const deepChained = further.on("deep", () => console.log("deep fired"));
console.log("deep chain is the instance", deepChained === further);
further.emit("deep");
console.log("count", further.listenerCount("deep"));
