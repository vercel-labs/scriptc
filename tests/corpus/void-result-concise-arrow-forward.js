// A concise arrow that forwards a void-typed call answers that call's value
// in Node: the arrow's own return keeps it, so the reader sees 42.
/** @returns {void} */
function answer() {
  return 42;
}
/** @type {() => void} */
const wrapper = () => answer();
console.log("v", wrapper());
