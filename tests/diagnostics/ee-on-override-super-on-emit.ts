// A class that overrides both on and emit: Node's base on fires
// 'newListener' through this.emit, so the emit override runs. The compiled
// any-name registration behind super.on fires meta events inside the runtime,
// past that override, so the forward is rejected.
import { EventEmitter } from "node:events";

class Both extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
  emit(event: string, ...args: unknown[]): boolean {
    return super.emit(event, ...args);
  }
}

const b = new Both();
b.on("newListener", () => {});
b.on("x", () => {});
