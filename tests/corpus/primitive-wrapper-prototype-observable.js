const text = new String("x");
const prototype = Object.getPrototypeOf(1n);
console.log(
  "observable",
  Object.prototype.hasOwnProperty.call(prototype, "constructor"),
  prototype.constructor === BigInt,
  String(text),
);
