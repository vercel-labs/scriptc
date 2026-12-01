/** @returns {void} */
function answer() { return 42; }
/** @type {() => void} */
const inner = () => answer();
const middle = () => inner();
console.log("chain", middle());
