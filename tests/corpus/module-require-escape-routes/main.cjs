// The module object reaching code the analysis cannot follow: the install
// spelling is not enumerable (an aliased Reflect.set, an element spelling, a
// comma call, Object through ({}).constructor, an array destructuring
// target, a helper that defines the member), so every require site asks the
// module's effective member at run time and the guard answers. Node's
// require delegates to the module object's member, so all of these answer
// with it.
const guard = (id) => ({ readFileSync: () => `guard:${id}` });
const read = (id) => String(require(id).readFileSync("/etc/hostname"));

const set = Reflect.set;
set(module, "require", guard);
console.log("aliased-set", read("fs"));

Reflect["set"](module, "require", guard);
console.log("element-set", read("fs"));

(0, Reflect.set)(module, "require", guard);
console.log("comma-set", read("fs"));

const ObjectFromInstance = ({}).constructor;
ObjectFromInstance.defineProperty(module, "require", { value: guard, configurable: true, writable: true });
console.log("constructor-define", read("fs"));

[module.require] = [guard];
console.log("array-target", read("fs"));

const fns = [Reflect.set];
fns[0](module, "require", guard);
console.log("function-array", read("fs"));

Reflect.set.bind(null)(module, "require", guard);
console.log("bound", read("fs"));

Reflect.set?.call(null, module, "require", guard);
console.log("optional-call", read("fs"));

const install = (target, member, value) =>
  ObjectFromInstance.defineProperty(target, member, { value, configurable: true, writable: true });
install(module, "require", guard);
console.log("helper", read("fs"));

const holder = { module };
ObjectFromInstance.defineProperty(holder.module, "require", { value: guard, configurable: true, writable: true });
console.log("held", read("fs"));
