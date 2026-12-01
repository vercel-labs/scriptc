// A bound function expression whose body returns another void call's answer:
// the inner call's value reaches the reader through both functions.
/** @returns {number} */
function next() {
  return 5;
}
/** @type {() => void} */
var step = function () {
  return next();
};
console.log(step());
