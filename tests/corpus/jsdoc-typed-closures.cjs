/** @type {() => number} */
var outer = function () {
  return function () { return 1; };
};

/** @param {number} n */
exports.withParam = function (n = 3) {
  return function () { return n; };
};

/** @type {(x: number) => number} */
var double = (x) => x * 2;

exports.mapped = function () {
  return double(3);
};

console.log(outer()(), exports.withParam(2)(), exports.withParam()(), exports.mapped());
