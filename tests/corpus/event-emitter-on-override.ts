// Overriding EventEmitter.on in the forwarding shape: the override runs on
// every call that dispatches to it and super.on registers the listener with
// the runtime's emitter semantics.
import { EventEmitter } from "node:events";

class ForwardingEmitter extends EventEmitter {
  override on(event: string, listener: () => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}

const events = new ForwardingEmitter();
events.on("message", () => console.log("received"));
events.emit("message");
events.on("other", () => console.log("other received"));
events.emit("other");
console.log(events.eventNames().join(","));
