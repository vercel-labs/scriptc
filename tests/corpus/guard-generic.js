// A JS caller hands a wrong-typed value to a generic typed function; the
// callee's WebIDL-style check throws a TypeError, so both sides report
// TypeError (the guard for the instantiated parameter boundary too).
/** @template T @param {T} v */
function echo(v) {
  if (typeof v !== "string") throw new TypeError("needs a string");
  return v;
}
try {
  echo(5);
} catch (e) {
  console.log("generic", e.name);
}
console.log(echo("ok"));
