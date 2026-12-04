// Each standard error class answers its own prototype object: identity with
// the class's prototype read, the ordinary-object tag, its own non-enumerable
// constructor/name/message, and Error.prototype as the parent.
const error = new Error("e");
const typeError = new TypeError("t");
const rangeError = new RangeError("r");
const syntaxError = new SyntaxError("s");
const referenceError = new ReferenceError("f");
const evalError = new EvalError("v");
const uriError = new URIError("u");
console.log("error", Object.getPrototypeOf(error) === Error.prototype);
for (const [label, proto] of [
  ["typeerror", Object.getPrototypeOf(typeError)],
  ["rangeerror", Object.getPrototypeOf(rangeError)],
  ["syntaxerror", Object.getPrototypeOf(syntaxError)],
  ["referenceerror", Object.getPrototypeOf(referenceError)],
  ["evalerror", Object.getPrototypeOf(evalError)],
  ["urierror", Object.getPrototypeOf(uriError)],
] as [string, any][]) {
  console.log(
    label,
    Object.prototype.toString.call(proto),
    Object.getOwnPropertyNames(proto).join(","),
    Object.getPrototypeOf(proto) === Error.prototype,
    proto.constructor.name,
  );
}
console.log(
  Object.getPrototypeOf(typeError) === TypeError.prototype,
  Object.getPrototypeOf(rangeError) === RangeError.prototype,
  Object.getPrototypeOf(syntaxError) === SyntaxError.prototype,
  Object.getPrototypeOf(referenceError) === ReferenceError.prototype,
  Object.getPrototypeOf(evalError) === EvalError.prototype,
  Object.getPrototypeOf(uriError) === URIError.prototype,
);
