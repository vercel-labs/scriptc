// A union whose string arm alone declares the method. The call dispatches on
// the arm's runtime tag and runs the string method table, as Node does; the
// object arm does not declare the member, so calling there is Node's
// "<callee> is not a function" TypeError. Lowering the whole receiver as one
// checked-dynamic call instead would throw on the string arm, because the
// dynamic tier cannot run a primitive's own prototype methods.
/** @param {boolean} flag @returns {string | {name: string}} */
function pick(flag) {
  return flag ? "text" : { name: "x" };
}
console.log(pick(true).toUpperCase());
const other = pick(false);
try {
  other.toUpperCase();
} catch (e) {
  console.log("object", e.name, e.message);
}
