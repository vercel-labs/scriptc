// A getter whose body discards a void call's result observes nothing: the
// call runs for its effect and the getter answers its own value.
/** @returns {void} */
function effect() {
  return 42;
}
const o = { get g() { effect(); return 1; } };
console.log("getter", o.g);
