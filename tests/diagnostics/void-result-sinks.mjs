// A void-typed call's answer reaches every value sink: an argument, a
// template, a property read, a destructuring pattern, a spread, a native
// call and an await. Node answers what the callee returns.

/** @param {() => void} cb */
function call(cb) {
  return cb;
}
const identity = (x) => x;
const object = () => ({ a: 7, b: 9 });
const list = () => [10, 20];
const empty = () => {};

console.log("arg", identity(call(() => 42)()));
console.log("tmpl", `v=${call(() => 42)()}`, `u=${call(() => {})()}`);
console.log("boolean", Boolean(call(() => true)()), Boolean(call(() => false)()));
console.log("nullish", call(() => 42)() ?? "fallback", call(() => {})() ?? "fallback");
console.log("nullish-zero", call(() => 0)() ?? "fallback");
console.log("prop", call(object)().a);
console.log(
  "badprop",
  (() => {
    try {
      return call(empty)().a;
    } catch (error) {
      return error.constructor.name;
    }
  })(),
);
const { a } = call(object)();
console.log("destr", a);
function take(...xs) {
  return xs.join(",");
}
console.log("spread", take(...call(list)()));
console.log("native", JSON.stringify(call(object)()));
console.log("native-str", String(call(() => 42)()));

async function awaited() {
  console.log("await", await call(() => 42)());
  console.log("await-promise", await call(() => Promise.resolve(99))());
}
await awaited();
