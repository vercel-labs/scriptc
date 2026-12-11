// A function's own `prototype` is a writable data property: replacing it
// changes what `new` installs and what `instanceof` walks from the
// assignment on. Objects made before the replacement keep the prototype
// they were given.

function Point() {
  this.x = 0;
}

const first = new Point();
console.log(first instanceof Point);

Point.prototype = { kind: "custom" };
const second = new Point();
console.log(first instanceof Point, second instanceof Point, second.kind);

console.log(
  Object.getPrototypeOf(first) === Point.prototype,
  Object.getPrototypeOf(second) === Point.prototype,
);
