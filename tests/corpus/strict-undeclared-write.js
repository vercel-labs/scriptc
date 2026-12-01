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
