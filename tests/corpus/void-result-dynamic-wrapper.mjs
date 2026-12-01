/** @type {() => void} */
const value = () => 42;
function through(fn) { return fn(); }
console.log("wrapper", through(value), through(value) ? "denied" : "allowed");
