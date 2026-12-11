/** @type {() => void} */
const value = () => 42;
function guard() { return Boolean(value()); }
const checks = { guard };
console.log(checks.guard() ? "denied" : "allowed");
