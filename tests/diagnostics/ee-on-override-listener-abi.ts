// One vtable slot serves every on override in a chain, so each override must
// declare the inherited listener representation: a derived override that
// declares a different function signature would receive the base call's
// listener ABI as the wrong type.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}

class Narrow extends Base {
  on(event: string, listener: (n: number) => void): this {
    console.log(event, listener);
    return this;
  }
}

console.log(new Narrow());
