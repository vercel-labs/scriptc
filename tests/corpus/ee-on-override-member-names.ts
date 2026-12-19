// An `on` override declared with a quoted name ("on" or 'on'), a computed
// string literal (["on"]) or a computed constant ([K] with K = "on") is the
// same JS property as the identifier spelling: registrations through an
// ancestor EventEmitter reference dispatch to the override, and the
// override's super.on (or super["on"]) forward reaches the real registry.
import { EventEmitter } from "node:events";

const K = "on";

class DoubleQuoted extends EventEmitter {
  registrations = 0;
  "on"(event: string, listener: () => void): this {
    this.registrations++;
    console.log(`double-quoted registered ${event}`);
    return super.on(event, listener);
  }
}

class SingleQuoted extends EventEmitter {
  'on'(event: string, listener: () => void): this {
    console.log(`single-quoted registered ${event}`);
    return super.on(event, listener);
  }
}

class ComputedLiteral extends EventEmitter {
  ["on"](event: string, listener: () => void): this {
    console.log(`computed literal registered ${event}`);
    return super["on"](event, listener);
  }
}

class ComputedConstant extends EventEmitter {
  [K](event: string, listener: () => void): this {
    console.log(`computed constant registered ${event}`);
    return super.on(event, listener);
  }
}

// A deeper identifier-named override below a quoted one shares its slot.
class DeeperIdentifier extends DoubleQuoted {
  on(event: string, listener: () => void): this {
    console.log(`deeper registered ${event}`);
    return super.on(event, listener);
  }
}

function register(e: EventEmitter, event: string): EventEmitter {
  return e.on(event, () => console.log(`fired ${event}`));
}

const emitters: EventEmitter[] = [
  new DoubleQuoted(),
  new SingleQuoted(),
  new ComputedLiteral(),
  new ComputedConstant(),
  new DeeperIdentifier(),
  new EventEmitter(),
];
for (const e of emitters) {
  const chained = register(e, "x");
  console.log("chain is the instance", chained === e);
  e.emit("x");
}

const direct = new DoubleQuoted();
direct.on("y", () => console.log("direct y"));
direct.emit("y");
console.log("registrations", direct.registrations);

const computed = new ComputedLiteral();
computed.on("z", () => console.log("direct z"));
computed.emit("z");
console.log("listener count", computed.listenerCount("z"));
