// Overriding on() in the forwarding shape: the override runs for every
// registration — direct calls, this.on from a method, and calls through a
// base-typed binding (a plain EventEmitter alongside stays on the runtime
// path) — super.on reaches the real listener registry and answers the
// receiver, and what it registered fires on emit. addListener is Node's
// alias of the BASE on function, so it does not dispatch through the
// override, and off() removes what the override registered.
import { EventEmitter } from "node:events";

class ForwardingEmitter extends EventEmitter {
  registrations = 0;
  on(event: string, listener: () => void): this {
    this.registrations++;
    console.log(`registered ${event}`);
    const receiver = super.on(event, listener);
    console.log("same receiver", receiver === this);
    return receiver;
  }
  subscribe(event: string, listener: () => void): this {
    return this.on(event, listener);
  }
}

function register(e: EventEmitter, event: string, listener: () => void): EventEmitter {
  return e.on(event, listener);
}

const plain = new EventEmitter();
plain.on("message", () => console.log("plain received"));
plain.emit("message");

const events = new ForwardingEmitter();
const heard = (): void => console.log("received");
const chained = events.on("message", heard);
console.log("chain is the instance", chained === events);
events.emit("message");

// this.on inside a method dispatches through the override too.
events.subscribe("tick", () => console.log("tick"));
events.emit("tick");

// addListener is the base on function in Node: no override line, and the
// listener still registers.
events.addListener("added", () => console.log("added fired"));
events.emit("added");

// A base-typed binding still reaches the override on the instance.
const viaBase = register(events, "base", () => console.log("base received"));
console.log("base chain is the instance", viaBase === events);
events.emit("base");

// EventEmitter.prototype.on.call selects the BASE function: the override does
// not run, and the listener still reaches the runtime registry.
const direct = new ForwardingEmitter();
EventEmitter.prototype.on.call(direct, "direct", () => console.log("direct received"));
direct.emit("direct");
console.log("direct registrations", direct.registrations);

// off() removes the listener the override registered.
events.off("message", heard);
events.emit("message");

// A subclass override's super.on walks the prototype chain: the nearest
// override above answers first, then the runtime registers.
class Middle extends ForwardingEmitter {
  on(event: string, listener: () => void): this {
    console.log(`middle ${event}`);
    return super.on(event, listener);
  }
}
const middle = new Middle();
middle.on("chain", () => console.log("chain received"));
middle.emit("chain");

console.log("registrations", events.registrations, events instanceof EventEmitter);
console.log("middle registrations", middle.registrations);
