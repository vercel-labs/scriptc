/** @returns {void} */
function answer() { return 42; }
/** @type {() => void} */
const inner = () => answer();
const middle = () => inner();
const outer = () => middle();
const top = () => outer();
console.log("chain", top());
