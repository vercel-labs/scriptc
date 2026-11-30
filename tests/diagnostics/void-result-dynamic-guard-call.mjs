/** @type {() => void} */
const value = () => 42;
function guard(check) { return check({ path: "/admin" }); }
console.log("bare", guard(value) ? "denied" : "allowed");
console.log("call", value.call(null));
console.log("apply", value.apply(null));
const bound = value.bind(null);
console.log("bind", bound());
console.log("opt", value?.());
