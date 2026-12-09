// Node registers a once() wrapper through `this.on` and a
// prependOnceListener() wrapper through `this.prependListener`. Only the
// class that actually declares the method it calls sees the registration:
// a plain base-class instance never runs a subclass's override, and an
// override of `on` alone does not intercept prependOnceListener.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {}
class Overriding extends Base {
  onCalls = 0;
  on(name: string | symbol, listener: (...args: any[]) => void): this {
    this.onCalls++;
    return super.on(name, listener);
  }
}

// A plain base-class instance beside a subclass that overrides on(): its
// once() registers and fires, and the subclass's override is not involved.
const base = new Base();
const untypedBase = base as any;
let baseFired = 0;
untypedBase.once("base", () => {
  baseFired++;
});
base.emit("base");
base.emit("base");
console.log("base fired=" + baseFired);

// An emitter overriding only on(): prependOnceListener registers through
// prependListener, so the on override never runs and the wrapper fires once.
const overriding = new Overriding();
const untypedOverriding = overriding as any;
let prependFired = 0;
untypedOverriding.prependOnceListener("prepend", () => {
  prependFired++;
});
overriding.emit("prepend");
overriding.emit("prepend");
console.log("prepend fired=" + prependFired + " onCalls=" + overriding.onCalls);
