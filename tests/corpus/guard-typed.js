// @deferred-fences: 2
// A JS caller hands a value outside a declared parameter type; the callee's
// WebIDL-style check throws a TypeError, so both sides report TypeError.
/** @param {number} n */
function takesNumber(n) {
  if (typeof n !== "number") throw new TypeError("needs a number");
  return n;
}
try {
  takesNumber("s");
} catch (e) {
  console.log("number", e.name);
}
/** @param {{ a: number }} o */
function takesRecord(o) {
  if (typeof o !== "object" || o === null) throw new TypeError("needs an object");
  return o.a;
}
try {
  takesRecord(7);
} catch (e) {
  console.log("record", e.name);
}
/** @param {number | string} v */
function takesUnion(v) {
  if (typeof v !== "number" && typeof v !== "string") throw new TypeError("needs a number or string");
  return v;
}
try {
  takesUnion(true);
} catch (e) {
  console.log("union", e.name);
}
