// A prototype reached through Reflect.getPrototypeOf (directly or through an
// alias) is an error prototype like any other: an object inheriting it is an
// Error instance, so the instanceof test must walk the prototype chain rather
// than trust the error marker alone. The program uses no other reflection
// call, so only these sources can tell the fast path that such an object may
// exist.
const getProto = Reflect.getPrototypeOf;
const proto = getProto(new TypeError("boom"));
const clone = { __proto__: proto };
console.log(clone instanceof Error, clone instanceof TypeError);
console.log(String(clone instanceof RangeError), clone instanceof RangeError);

// Object.getPrototypeOf saved in a variable behaves the same.
const objectGetProto = Object.getPrototypeOf;
const rangeProto = objectGetProto(new RangeError("range"));
const rangeClone = { __proto__: rangeProto };
console.log(rangeClone instanceof Error, rangeClone instanceof RangeError);
