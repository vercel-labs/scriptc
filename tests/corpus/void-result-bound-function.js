// A function expression bound to a variable no code writes: the binding keeps
// the function it was initialized with, so a read of its void-typed result
// sees what the function answers.
/** @type {() => void} */
var answer = function () {
  return 42;
};
console.log(answer());
