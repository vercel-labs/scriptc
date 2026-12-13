// assert.ifError used ONLY as a value: stored, destructured, passed to a
// function that calls it. Nothing in the program reads it in a call
// position, so nothing else selects the inspect unit; the value read itself
// has to link the unit that installs the rendering table Node uses.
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

console.log("stored " + message(stored, payload));
console.log("destructured " + message(ifError, payload));
console.log("passed " + message((v) => stored(v), payload));
