// An on override's event parameter must be annotated `string`: symbol event
// names have no lowering, so the override is rejected at class collection.
import { EventEmitter } from "node:events";

class Widened extends EventEmitter {
  on(event: string | symbol, listener: () => void): this {
    console.log(event);
    return super.on(event, listener);
  }
}

console.log(new Widened());
