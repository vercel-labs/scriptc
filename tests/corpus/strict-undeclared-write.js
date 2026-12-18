// A strict-mode write to a name nothing declares evaluates the right-hand
// side, then throws Node's ReferenceError at the assignment (PutValue on an
// unresolvable reference); a compound assignment throws at its GetValue,
// before its operand evaluates.
const seen = [];
try {
  undeclaredTarget = (seen.push("rhs"), 1);
} catch (e) {
  seen.push(`${e.name}: ${e.message}`);
}
try {
  undeclaredTarget += (seen.push("operand"), 1);
} catch (e) {
  seen.push(`${e.name}: ${e.message}`);
}
console.log(seen.join("|"));

// A strict write to an undeclared name the program already published on the
// global object updates that property (Node resolves the reference through
// the global environment); only an absent name throws.
globalThis.somePublishedName = "initial";
try {
  somePublishedName = "updated";
  console.log("published", globalThis.somePublishedName);
} catch (e) {
  console.log("published threw", e.name, e.message);
}
