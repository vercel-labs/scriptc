// Object.getPrototypeOf on a DOMException answers its own prototype object,
// which carries the code accessor (and name/message), not Error.prototype.
const error = new DOMException("m", "NotFoundError");
const prototype = Object.getPrototypeOf(error);
console.log("own", prototype !== Error.prototype);
const descriptor = Object.getOwnPropertyDescriptor(prototype, "code");
console.log("accessor", descriptor !== undefined && typeof descriptor.get === "function");
console.log("instance", error.name, error.code);
