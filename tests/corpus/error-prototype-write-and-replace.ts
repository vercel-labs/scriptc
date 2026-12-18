// A standard error subclass's prototype is one object: a write the program
// makes to TypeError.prototype reaches instances, and Object.setPrototypeOf
// replaces the instance's prototype with the replacement object.
const typeError = new TypeError("boom");
(TypeError.prototype as any).custom = 42;
console.log("write", Reflect.get(typeError, "custom"));
console.log("identity", Object.getPrototypeOf(typeError) === TypeError.prototype);

const rangeError = new RangeError("range");
const replacement = { tag: "replacement" };
Object.setPrototypeOf(rangeError, replacement);
console.log(
  "replaced",
  Object.getPrototypeOf(rangeError) === replacement,
  Reflect.get(rangeError, "tag"),
);
Object.setPrototypeOf(rangeError, null);
console.log("nulled", Object.getPrototypeOf(rangeError));

const plain = new Error("plain");
console.log("plain", plain.name, Object.getPrototypeOf(plain) === Error.prototype);
