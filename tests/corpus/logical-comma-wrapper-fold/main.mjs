// A comma expression's value is its right operand; the fold looks through
// the comma (and parentheses, `as`/`satisfies` and `!`) to the binding that
// produces the value, so a writable binding is not folded on a stale literal
// flow type. The comma's left still runs for its effects.
const constant = false;
function constHelper() {
  console.log("const helper ran");
  return "x";
}
console.log("const", (0, constant) && constHelper());

let neverWritten = 0;
function localHelper() {
  console.log("local helper ran");
  return "y";
}
console.log("local", (0, neverWritten) && localHelper());

let effects = 0;
function touch() {
  effects += 1;
  return effects;
}
console.log("left runs", (touch(), neverWritten) && localHelper(), effects);

// A member read under a comma lowers through the member's type; the
// callback's write selects the other operand at run time.
const gate = { open: "yes" };
function closeGate() {
  gate.open = "";
}
closeGate();
console.log("member", (0, gate.open) && "granted");
