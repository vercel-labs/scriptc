// A function-local class's on override runs in its own evaluation's lexical
// environment. A registration typed above the class cannot supply it, so the
// site is refused by name instead of silently registering past the override.
import { EventEmitter } from "node:events";
import * as events from "node:events";

function make(): EventEmitter {
  class Local extends EventEmitter {
    on(event: string, listener: () => void): this {
      console.log(`local ${event}`);
      return super.on(event, listener);
    }
  }
  return new Local();
}

const emitter = make();
emitter.on("x", () => console.log("x"));
emitter.emit("x");

// The same refusal reaches a namespace-qualified heritage: the index reads the
// `extends events.EventEmitter` spelling, not only a bare identifier.
function attach(): events.EventEmitter {
  class Local extends events.EventEmitter {
    on(event: string, listener: () => void): this {
      console.log(`namespaced ${event}`);
      return super.on(event, listener);
    }
  }
  return new Local();
}

const namespaced = attach();
namespaced.on("y", () => console.log("y"));
namespaced.emit("y");
