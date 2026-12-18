// A constructor that returns an object replaces the freshly built receiver
// (whose prototype was the function's `prototype`), so the returned object
// is not an instance of the function. A plain constructor beside it keeps
// the receiver its prototype made.

function Box() {
  return { tag: "returned" };
}
Box.prototype = { fromPrototype: true };

const made = new Box();
console.log(made.tag, made.fromPrototype, made instanceof Box);

function Point() {
  this.x = 1;
}

const point = new Point();
console.log(point.x, point instanceof Point);
