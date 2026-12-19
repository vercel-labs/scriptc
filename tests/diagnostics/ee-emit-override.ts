// The emit-override fences: only the FORWARDING SHAPE lowers — a rest
// parameter doing anything else names the rule; `on` has its own forwarding
// shape (ee-on-override-*, ee-on-override-registration), every other
// EventEmitter member keeps the surface fence, and meta-event registration
// fences while any comparable class overrides emit (the runtime fires meta
// events internally, past the override). An `on` override compiles as a
// registration slot that every registration site dispatches through
// (including on() calls on a base-typed receiver), while once() (Node
// registers through this.on) and an instance `on`/`once` method value still
// fence.
import { EventEmitter, on, once } from "node:events";

class Peeker extends EventEmitter {
  emit(event: string, ...args: unknown[]): boolean {
    console.log(args.length); // reads the rest parameter — not a forward
    return super.emit(event, ...args);
  }
}

class Wrapped extends EventEmitter {
  addListener(event: string, listener: (...a: unknown[]) => void): this {
    return super.addListener(event, listener);
  }
}

class Fine extends EventEmitter {
  emit(event: string, ...args: unknown[]): boolean {
    return super.emit(event, ...args);
  }
}

class Forwards extends EventEmitter {
  on(event: string, listener: (...a: unknown[]) => void): this {
    return super.on(event, listener);
  }
}

class GenericOn extends EventEmitter {
  on<T>(event: string, listener: (...a: unknown[]) => void): this {
    return super.on(event, listener);
  }
}

const f = new Fine();
f.on("newListener", (name: string) => console.log("meta", name));
f.emit("x");
const w = new Forwards();
w.once("x", () => {});
const base: EventEmitter = w;
base.on("x", () => {});
const holder: EventEmitter = w;
holder.on.call(w, "x", () => {});
EventEmitter.prototype.once.call(w, "x", () => {});
on(w, "x");
once(w, "x");
console.log(new Peeker());
console.log(new Wrapped());
