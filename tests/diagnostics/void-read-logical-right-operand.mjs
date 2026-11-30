/** @type {() => void} */
const value = () => 42;
const x = 0 || value();
console.log("x", x);
