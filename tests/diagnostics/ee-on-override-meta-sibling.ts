// A base-typed receiver whose class chain carries an `on`-overriding
// descendant and a separate `emit`-overriding sibling descendant. The
// dispatch helper's no-`on`-override fallback registers through the runtime's
// any-name bridge, which fires 'newListener' inside the runtime past that emit
// override; Node's base `on` fires it through `this.emit`, so the override
// would run. Registering a meta listener (literal or runtime name) on the
// base type is rejected at lowering, exactly as the plain registration path
// rejects it. A non-meta name still lowers, since no observable listener sees
// the internal meta emission.
import { EventEmitter } from "node:events";

class Base extends EventEmitter {}

class OnForwarder extends Base {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}

class EmitForwarder extends Base {
  emit(event: string, ...args: unknown[]): boolean {
    return super.emit(event, ...args);
  }
}

const onForwarder = new OnForwarder();
const emitForwarder = new EmitForwarder();

function registerMeta(target: Base): void {
  target.on("newListener", () => {});
}

function registerDynamic(target: Base, name: string): void {
  target.on(name, () => {});
}

function registerPlain(target: Base): void {
  target.on("message", () => console.log("still lowers"));
}

registerMeta(onForwarder);
registerMeta(emitForwarder);
registerDynamic(onForwarder, "removeListener");
registerPlain(onForwarder);
