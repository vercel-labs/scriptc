'use strict';
// Module.prototype's loading members read as function values from the module
// object, from a typed module-valued expression and from a plain-object
// receiver, and a receiver that throws before the read keeps its exception.
console.log("load", typeof module.load);
console.log("compile", typeof module._compile);
console.log("shape", module.load.length, module._compile.length, JSON.stringify(module.load.name));
console.log("identity", module.load === module.load, module._compile === module._compile);

function getMain() {
  console.log("receiver evaluated");
  return require.main;
}
console.log("typed", typeof getMain().load);

function getThrowing() {
  throw new Error("boom");
}
try {
  const value = getThrowing().load;
  console.log("read", typeof value);
} catch (error) {
  console.log("caught", error.message);
}

console.log("plain", typeof ({}).load);
const alias = module;
console.log("alias", typeof alias._compile);
