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

// Optional reads answer undefined for a nullish receiver and the member for
// the never-nullish module global or a module-valued expression.
const absentModule = null;
let unsetModule;
console.log("optional null", absentModule?.load);
console.log("optional undefined", unsetModule?.load);
console.log("optional object", ({}).load);
console.log("optional module", typeof module?.load, typeof module?._compile);

function getOptionalMain() {
  console.log("optional receiver evaluated");
  return require.main;
}
console.log("optional typed", typeof getOptionalMain()?.load);

// An optional read of a receiver that cannot return: the receiver runs once
// and its exception escapes; the read never happens.
let throwingCalls = 0;
function throwingReceiver() {
  throwingCalls += 1;
  throw new Error("boom");
}
try {
  throwingReceiver()?.load;
} catch (error) {
  console.log("optional throwing caught", error.message);
}
console.log("optional throwing calls", throwingCalls);
try {
  throwingReceiver()?._compile;
} catch (error) {
  console.log("optional throwing compile caught", error.message);
}
console.log("optional throwing compile calls", throwingCalls);

// A literal nullish receiver answers undefined for every loading member.
console.log("optional literal null", null?.load, null?._compile, null?.require);
console.log("optional literal undefined", undefined?.load, undefined?._compile, undefined?.require);
