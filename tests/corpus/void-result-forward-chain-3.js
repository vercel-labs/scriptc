/** @returns {void} */
function answer() { return 42; }
/** @type {() => void} */
const inner = () => answer();
const middle = () => inner();
const outer = () => middle();
console.log("chain", outer());
