// Registration sites Node routes through an on override that the compiled
// form cannot reach: once() (Node's once registers through this.on), events.on
// and events.once (which register through the emitter's on()/once()), and an
// instance `on` method value whose holder's class overrides on (Node invokes
// the holder's override; the compiled slot's receiver ABI is that class). An
// explicit EventEmitter.prototype.on.call selects the base function, so it
// lowers.
import { EventEmitter, on, once } from "node:events";

class Forwarder extends EventEmitter {
  on(event: string, listener: () => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}

const f = new Forwarder();
f.once("once", () => console.log("once"));
f.on.call(new EventEmitter(), "call", () => console.log("call"));
void once(f, "awaited");
void on(f, "listened");
