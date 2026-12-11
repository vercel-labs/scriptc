// A standard error subclass passed where a parameter is typed Error keeps its
// own class prototype: the checked-dynamic edge answers the runtime kind, and
// a program subclass keeps the class it was constructed as.
function proto(value: Error): unknown {
  return Object.getPrototypeOf(value);
}
class MyTypeError extends TypeError {
  m(): number {
    return 1;
  }
}
const typeError = new TypeError("t");
const rangeError = new RangeError("r");
const plain = new Error("e");
const derived = new MyTypeError("m");
console.log(proto(typeError) === TypeError.prototype, proto(typeError) === Error.prototype);
console.log(proto(rangeError) === RangeError.prototype, proto(rangeError) === Error.prototype);
console.log(proto(plain) === Error.prototype);
console.log(proto(derived) === MyTypeError.prototype, proto(derived) === TypeError.prototype);
console.log(
  Object.getPrototypeOf(typeError) === TypeError.prototype,
  Object.getPrototypeOf(derived) === MyTypeError.prototype,
);
