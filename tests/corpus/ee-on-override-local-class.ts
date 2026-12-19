// A function-local class may override `on` in the forwarding shape: the
// registration through the class value dispatches to the override, whose body
// runs in the evaluation that declared the class (the captured `tag`), and its
// `super.on` forward reaches the runtime listener registry that `emit` reads.
// Each call of the factory makes a fresh class, so both evaluations register
// their own listeners.
import { EventEmitter } from "node:events";

function attach(tag: string): void {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      console.log(`${tag} on ${event}`);
      return super.on(event, listener);
    }
  }
  const local = new Local();
  local.on("greet", () => console.log(`${tag} greeted`));
  local.emit("greet");
  local.on("second", () => console.log(`${tag} second`));
  local.emit("second");
}

attach("first");
attach("twice");
