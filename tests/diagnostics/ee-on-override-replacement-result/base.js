// An inherited JavaScript `on` override declares the polymorphic `this` result
// and may answer a replacement object for a runtime-selected event.
import { EventEmitter } from "node:events";

const make = (value) => value;

export class PickingEmitter extends EventEmitter {
  /** @returns {this} */
  on(event, listener) {
    super.on(event, listener);
    if (event === "swap") return make(new PickingEmitter());
    return this;
  }
}
