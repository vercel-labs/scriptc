/** @returns {void} */
function answer() { return 42; }
/** @type {() => void} */
const first = () => answer();
/** @returns {void} */
function hop() { return first(); }
const last = () => hop();
console.log("chain", last());
