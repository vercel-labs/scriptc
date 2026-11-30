// A tagged template in statement position observes nothing: its tag may
// answer a value and the program still prints only the tag's own output.
/** @returns {void} */
function effect() {
  return 42;
}
/** @type {(s: TemplateStringsArray) => void} */
const tag = () => effect();
tag`ab`;
console.log("done");
