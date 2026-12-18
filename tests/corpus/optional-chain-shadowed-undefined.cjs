// A module-level function named `undefined` shadows the intrinsic global:
// reading it as a value gives the function, and an optional call on it
// calls the function instead of short-circuiting (Node's answers below).
function undefined() {
  return 42;
}
console.log("optional call", undefined?.());
const held = undefined;
console.log("held call", held?.());
console.log("parenthesized", (undefined)?.());
