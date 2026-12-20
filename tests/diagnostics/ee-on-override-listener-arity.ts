// One vtable slot serves every on override in a chain, and a call through it
// supplies exactly the override's declared listener parameters. A base-typed
// registration may pass any listener the base signature admits, but a
// listener with more required parameters than the descendant override's
// listener type has no conversion to that slot ABI.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {
  on(event: string, listener: (n: number) => void): this {
    return super.on(event, listener);
  }
}

class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    return this;
  }
}

function attach(target: EventEmitter): EventEmitter {
  return target.on("count", (n: number, label: string) => {
    console.log(n, label);
  });
}

console.log(attach(new Derived()));
