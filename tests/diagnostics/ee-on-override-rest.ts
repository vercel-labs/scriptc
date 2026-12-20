// An on override declares exactly (event, listener): a rest listener list
// has no single listener value to register (Node's on takes one).
import { EventEmitter } from "node:events";

class RestListeners extends EventEmitter {
  on(event: string, ...listeners: (() => void)[]): this {
    for (const listener of listeners) console.log(listener.name);
    return this;
  }
}

console.log(new RestListeners());
