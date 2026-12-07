// A logical pair folds on a literal left operand only when the binding is a
// const or a local the file never writes. A callback can write a parameter,
// a member, or a mutable binding through an untyped alias between the
// checker's narrowing and the pair, so those pairs keep the ordinary
// lowering (and its refusal when no operand representation fits).
const constant = false;
function constHelper(): string {
  console.log("const helper ran");
  return "x";
}
console.log("const", constant && constHelper());

let neverWritten = 0;
function localHelper(): string {
  console.log("local helper ran");
  return "y";
}
console.log("local", neverWritten && localHelper());

const outer = false;
const middle = outer;
const inner = middle;
console.log("nested", inner && localHelper());

// A member whose declared type is a union lowers through the union; the
// callback's write selects the other operand at run time.
const gate: { open: "yes" | "" } = { open: "yes" };
function closeGate(): void {
  gate.open = "";
}
if (gate.open === "yes") {
  closeGate();
  console.log("member", gate.open && "granted");
}
