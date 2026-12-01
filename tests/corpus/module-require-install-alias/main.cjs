// The flow spellings: the module object reaches the write through a
// parameter, a nested function, a chain, a call's answer, or a computed key.
const guard = (id) => ({ readFileSync: () => `guard:${id}` });
const read = (id) => String(require(id).readFileSync("/etc/hostname"));
function install(m) { m.require = guard; }
install(module);
console.log("parameter", read("fs"));
function outer() {
  function inner() { const m = module; m.require = guard; }
  inner();
}
outer();
console.log("nested", read("fs"));
const a = module;
const b = a;
const c = b;
c.require = guard;
console.log("chain", read("fs"));
const make = () => module;
make().require = guard;
console.log("returned", read("fs"));
const key = "require";
module[key] = guard;
console.log("computed-module", read("fs"));
const alias = module;
alias[key] = guard;
console.log("computed-alias", read("fs"));
Reflect.set(alias, key, guard);
console.log("reflect-set-key", read("fs"));
