// A registration through an on override stores the override's listener type
// in the runtime registry, while the listener keeps the parameters it
// declares: one that names fewer than the slot ignores the surplus arguments,
// exactly as in Node, so a no-argument emit still runs it. A rest listener
// absorbs them the same way.
import { EventEmitter } from "node:events";

class Forwarder extends EventEmitter {
  on(event: string, listener: (n: number) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}

// A base-typed registration dispatches through the override.
const forwarder = new Forwarder();
function attach(target: EventEmitter): void {
  target.on("quiet", () => console.log("quiet listener"));
}
attach(forwarder);
console.log(forwarder.emit("quiet"));

// A direct registration dispatches through it too.
const direct = new Forwarder();
direct.on("direct", () => console.log("direct listener"));
direct.emit("direct");

// A rest listener absorbs every argument, none of which this emit supplies.
// Assigned to a variable it is boxed; an inline rest expression in this
// position remains refused (SC1090) rather than stored through the override's
// fixed listener slot.
const rest = new Forwarder();
const anyArgs = (...args: unknown[]): void => console.log("rest arguments", args.length);
rest.on("rest", anyArgs);
rest.emit("rest");

// A listener that names the slot's parameter receives it.
const counted = new Forwarder();
counted.on("counted", (n: number) => console.log("counted", n));
counted.emit("counted", 5);

// A fixed slot with an untyped first parameter and a typed second one: a
// no-argument listener still runs when the emit supplies nothing, because the
// slot's checks belong to the override, not to the listener.
class TwoSlot extends EventEmitter {
  on(event: string, listener: (a: unknown, b: number) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}
function attachTwoSlot(target: EventEmitter): void {
  target.on("two-slot", () => console.log("two-slot listener"));
}
const twoSlot = new TwoSlot();
attachTwoSlot(twoSlot);
console.log(twoSlot.emit("two-slot"));

// An unused optional slot checks nothing a dynamic caller supplies: the
// listener ignores the surplus argument exactly as it does in Node.
class OptionalSlot extends EventEmitter {
  on(event: string, listener: (n?: number) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}
function attachOptional(target: EventEmitter): void {
  target.on("optional", () => console.log("optional listener"));
}
const optional = new OptionalSlot();
attachOptional(optional);
console.log(optional.emit("optional", "ignored"));

// A no-argument listener held at a one-parameter type, then registered
// through an override whose slot adds only an untyped parameter: the relay
// forwards the first argument unchanged to the one-parameter view, and the
// listener behind it ignores it, so a no-argument emit still runs it.
class Relay extends EventEmitter {
  on(event: string, listener: (n: number, extra: unknown) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}
const relayed = (): void => console.log("relayed listener");
const heldOne: (n: number) => void = relayed;
function attachRelay(target: EventEmitter, name: string): void {
  target.on(name, heldOne);
}
const relay = new Relay();
attachRelay(relay, "relayed");
console.log(relay.emit("relayed"));
