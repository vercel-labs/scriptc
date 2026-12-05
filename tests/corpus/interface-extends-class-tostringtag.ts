/* An interface that extends a class with `get [Symbol.toStringTag]()` is that
 * class's instance when it adds nothing, and a checked view of the instance
 * when it adds fields. The symbol getter is the class's protocol method, not
 * a record member that blocks the type. */
class Element {
  get [Symbol.toStringTag](): string {
    return "Element";
  }
  id = "e";
}
interface SVGPathElement extends Element {
  d: string;
}
class Path extends Element {
  d = "M0";
}
function read(el: SVGPathElement): string {
  return el.d + " " + el.id + " " + String(el[Symbol.toStringTag]);
}
console.log(read(new Path()));
