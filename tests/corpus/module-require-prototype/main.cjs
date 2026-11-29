// Node's require delegates to the module object's effective `require` when
// it runs, and the member is normally inherited from the Module prototype.
// A program can replace the whole prototype — Object.setPrototypeOf,
// Reflect.setPrototypeOf, module.__proto__ = … (refused by the compiler) —
// or hand it a chain built with Object.create; every require after that
// answers through the new chain.
// Before the prototype is replaced the loader still answers.
console.log("top", typeof require("node:fs").readFileSync);

const policy = (id) => ({ marker: `proto:${id}` });
Object.setPrototypeOf(module, { require: policy });
console.log("member", module.require("fs").marker);
console.log("bare", require("fs").marker, require("path").marker);
console.log("typeof", typeof module.require);

const chain = Object.create({ require: (id) => ({ marker: `chain:${id}` }) });
Reflect.setPrototypeOf(module, chain);
console.log("reflect", module.require("fs").marker, require("fs").marker);

Object.setPrototypeOf(module, {});
try {
  require("fs");
} catch (error) {
  console.log("empty", error.name, JSON.stringify(error.message));
}
console.log("empty-typeof", typeof module.require);

// A site before the replacement still answers the loader: the write-order
// analysis keeps the static answer there.
Object.setPrototypeOf(module, { require: (id) => ({ marker: `second:${id}` }) });
console.log("loader-first", typeof require("node:fs").readFileSync);

// A prototype install inside a function is unordered: a reader that may run
// before or after it answers the loader first and the replacement later.
function install() {
  Object.setPrototypeOf(module, { require: (id) => ({ marker: `late:${id}` }) });
}
function reader() {
  return typeof require("node:fs").readFileSync;
}
console.log("early", reader());
install();
console.log("late", reader(), require("node:fs").marker);
