// assert.ifError through every VALUE route: a stored function, a function
// passed as an argument, a destructured method, and Reflect.apply/call/bind.
// The runtime renders a non-Error value with util.inspect's defaults, which
// needs the inspect unit's optional table installed; the compiler selects
// that install from the value read itself, not only from a direct call.
const assert = require("node:assert");
const payload = { m: new Map([["k", 1]]), d: new Date(0) };
function message(fn, arg) {
  try {
    fn(arg);
  } catch (e) {
    return e.message;
  }
  return "no throw";
}
const stored = assert.ifError;
const { ifError } = require("node:assert");
const bound = assert.ifError.bind(undefined);
console.log("direct " + message((v) => assert.ifError(v), payload));
console.log("stored " + message(stored, payload));
console.log("destructured " + message(ifError, payload));
console.log("arg " + message(assert.ifError, payload));
console.log("apply " + message((v) => Reflect.apply(assert.ifError, undefined, [v]), payload));
console.log("call " + message((v) => assert.ifError.call(undefined, v), payload));
console.log("bind " + message(bound, payload));
