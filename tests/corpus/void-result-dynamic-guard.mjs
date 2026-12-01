/** @type {() => void} */
const value = () => 42;
function guard(check) { return check({ path: "/admin" }); }
console.log("bare", guard(value) ? "denied" : "allowed");
