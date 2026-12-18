// A SystemError's constructor is Node's internal NodeError class: a function
// value whose `prototype` is the object a caught instance inherits from, and
// which itself inherits from SystemError's constructor, which inherits from
// Error. `error instanceof error.constructor` is the check serializers and
// type sniffers make, and it must not throw.
import os from "node:os";

let error;
try {
  os.setPriority(999999, 0);
} catch (caught) {
  error = caught;
}
const ctor = error.constructor;
const nodeProto = Object.getPrototypeOf(error);
console.log("names", error.name, ctor.name);
console.log("constructor", typeof ctor, ctor.length, typeof ctor.prototype);
console.log("instance", error instanceof ctor, error instanceof Error);
console.log("prototype", nodeProto === ctor.prototype, ctor.prototype.constructor === ctor);
const system = Object.getPrototypeOf(ctor);
console.log("system", system.name, error instanceof system);
console.log(
  "chain",
  Object.getPrototypeOf(ctor.prototype) === system.prototype,
  Object.getPrototypeOf(system.prototype) === Error.prototype,
);
console.log("class graph", Object.getPrototypeOf(ctor) === system, Object.getPrototypeOf(system) === Error);
console.log("tag", Object.prototype.toString.call(error));
