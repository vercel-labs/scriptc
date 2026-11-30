// A void-typed producer's answer survives a dynamic (unannotated) parameter's
// call-through, the function-prototype shapes and the Number converter.

/** @type {() => void} */
const value = () => 42;

function guard(check) {
  return check({ path: "/admin" });
}
console.log("dynparam", guard(value) ? "denied" : "allowed");

/** @type {() => void} */
const asyncValue = async () => 42;
function asyncGuard(check) {
  return check({ path: "/admin" });
}
asyncGuard(asyncValue).then((v) => console.log("dynasync", v ? "denied" : "allowed"));

console.log("call", value.call(null));
console.log("apply", value.apply(null));
const bound = value.bind(null);
console.log("bindcall", bound());
const box = {
  get f() {
    return value;
  },
};
console.log("getter", box.f());
console.log("opt", value?.());
const holder = { m: value };
const taken = holder.m;
console.log("method", taken());
function through(fn) {
  return fn();
}
console.log("wrapper", through(value));
console.log("number", Number(value()));
