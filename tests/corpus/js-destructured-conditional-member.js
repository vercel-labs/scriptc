// An unannotated JavaScript binding destructured out of a checked-dynamic
// value keeps what the read answers, not the type the checker infers from the
// program's writes: a member one branch assigns (`if (flag) a.isInt = true`)
// still types as a required field, so the object that took the other branch
// reads back `undefined` where a required-boolean slot would throw. Node's
// output is the oracle: the same pattern reaches it through zod 4's
// `aggregateChecks` destructuring (#5642).
function aggregate(flag) {
  const agg = {};
  if (flag) agg.isInt = true;
  return agg;
}

// Function-local pattern.
function local(flag) {
  const { isInt } = aggregate(flag);
  console.log(typeof isInt, isInt ? "integer" : "number");
  if (isInt) console.log("set");
  return isInt ? "integer" : "number";
}
console.log(local(false));
console.log(local(true));

// Module-level pattern, read through a truthiness test, a strict comparison
// and a defaulted sibling element.
const { isInt } = aggregate(false);
console.log(typeof isInt, isInt === true, isInt ? "integer" : "number");

const { isInt: set, format = "none" } = aggregate(true);
console.log(typeof set, set === true, format, set ? "integer" : "number");

// The same pattern over a parameter, a nested pattern and a call whose answer
// the checker types from an object literal it can see.
function unwrap(source) {
  const { checks: { exclusiveMinimum } = {} } = source;
  return exclusiveMinimum ? "bounded" : "unbounded";
}
console.log(unwrap({ checks: {} }), unwrap({ checks: { exclusiveMinimum: 1 } }));

// A member the object always assigns keeps its inferred slot: the pattern
// still reads the value it was given.
function always() {
  const agg = { isInt: false };
  agg.isInt = true;
  return agg;
}
const { isInt: alwaysSet } = always();
console.log(typeof alwaysSet, alwaysSet, alwaysSet ? "integer" : "number");

// A closure created ABOVE the pattern captures the binding first, so the
// lowering predeclares its temporal-dead-zone box: that box holds what the
// pattern binds, so the captured read answers undefined after the
// declaration and throws its ReferenceError before it.
function captured(flag) {
  const text = () => (isInt ? "integer" : "number");
  const { isInt } = aggregate(flag);
  return text();
}
console.log(captured(false), captured(true));

function capturedBeforeInit(flag) {
  const peek = () => typeof isInt + ":" + (isInt ? "integer" : "number");
  let before;
  try {
    before = peek();
  } catch (error) {
    before = error instanceof ReferenceError ? "tdz:" + error.name : "other";
  }
  const { isInt } = aggregate(flag);
  return before + "|" + peek();
}
console.log(capturedBeforeInit(false));
