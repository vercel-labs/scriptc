// A binding the program writes can hold another function by the time the
// call runs: the read is refused by name.
/** @type {() => void} */
let answer = function () {
  return 42;
};
answer = function () {
  return 7;
};
console.log(answer());
