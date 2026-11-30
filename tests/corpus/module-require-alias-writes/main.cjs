// Node's require delegates to the module object's effective `require` member
// when a call runs. A program can install a replacement through an ALIAS of
// the module object — a binding, a parameter, a chain, a conditional, a
// value a function returns — or with Object.defineProperty / Object.assign.
// Every bare require after such a write answers the replacement.
const guard = (id) => ({ readFileSync: () => `guard:${id}`, mark: id });
const read = (id) => String(require(id).readFileSync("/etc/hostname"));

const alias = module;
alias.require = guard;
console.log("alias", read("fs"));

function install(m) { m.require = guard; }
install(module);
console.log("parameter", read("fs"));

const a = module;
const b = a;
b.require = guard;
console.log("chain", read("fs"));

function make() { const m = module; return m; }
const returned = make();
returned.require = guard;
console.log("returned", read("fs"));

const conditional = process.argv.length > 0 ? module : {};
conditional.require = guard;
console.log("conditional", read("fs"));

Object.defineProperty(alias, "require", { value: guard, configurable: true, writable: true });
console.log("define-property", read("fs"));

Object.assign(alias, { require: guard });
console.log("assign", read("fs"));

console.log("before", String(require("fs").readFileSync("/etc/hostname")).length > 0);
alias.require = guard;
console.log("after", read("fs"));

const mock = {};
mock.require = () => ({ mark: "mock" });
console.log("mock", mock.require().mark, typeof module.require);
