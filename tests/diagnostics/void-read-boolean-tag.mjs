/** @returns {void} */
function answer() { return 42; }
/** @type {(s: TemplateStringsArray) => void} */
const tag = () => answer();
console.log("b", Boolean(tag`x`));
