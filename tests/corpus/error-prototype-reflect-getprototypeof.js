// A prototype reached through Reflect.getPrototypeOf is an error prototype
// like any other: an object inheriting it is an Error instance, so the
// instanceof test must walk the prototype chain rather than trust the error
// marker alone. The program uses no other reflection call, so only the
// Reflect.getPrototypeOf source can tell the fast path that such an object
// may exist.
const proto = Reflect.getPrototypeOf(new TypeError("boom"));
const clone = { __proto__: proto };
console.log(clone instanceof Error, clone instanceof TypeError);
console.log(String(clone instanceof RangeError), clone instanceof RangeError);
