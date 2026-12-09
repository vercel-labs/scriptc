// Object.prototype.propertyIsEnumerable on a stream subclass hook answers the
// descriptor's enumerable flag, not merely whether the hook exists: an
// assignment is enumerable, a bare define is not, and enumerable: true is.
const { Transform } = require("node:stream");
function asAny(v) { return v; }
function hook(cb) { cb(); }

class T extends Transform {
  constructor() {
    super({ transform(chunk, enc, cb) { cb(null, chunk); } });
  }
}

const assigned = new T();
assigned._flush = hook;
const assignedKey = asAny("_flush");
console.log(
  "assign",
  "own",
  Object.prototype.hasOwnProperty.call(assigned, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(assigned, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(assigned, assignedKey),
  "keys",
  Object.keys(assigned).includes("_flush"),
);

const bare = new T();
Object.defineProperty(asAny(bare), "_flush", { value: hook });
const bareKey = asAny("_flush");
console.log(
  "define-default",
  "own",
  Object.prototype.hasOwnProperty.call(bare, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(bare, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(bare, bareKey),
  "keys",
  Object.keys(bare).includes("_flush"),
);

const enumerableTrue = new T();
Object.defineProperty(asAny(enumerableTrue), "_flush", { value: hook, enumerable: true });
const trueKey = asAny("_flush");
console.log(
  "define-enumerable-true",
  "own",
  Object.prototype.hasOwnProperty.call(enumerableTrue, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(enumerableTrue, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(enumerableTrue, trueKey),
  "keys",
  Object.keys(enumerableTrue).includes("_flush"),
);

const enumerableFalse = new T();
Object.defineProperty(asAny(enumerableFalse), "_flush", { value: hook, enumerable: false });
const falseKey = asAny("_flush");
console.log(
  "define-enumerable-false",
  "own",
  Object.prototype.hasOwnProperty.call(enumerableFalse, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(enumerableFalse, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(enumerableFalse, falseKey),
  "keys",
  Object.keys(enumerableFalse).includes("_flush"),
);

const accessor = new T();
Object.defineProperty(asAny(accessor), "_flush", { get() { return hook; } });
const accessorKey = asAny("_flush");
console.log(
  "accessor-default",
  "own",
  Object.prototype.hasOwnProperty.call(accessor, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(accessor, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(accessor, accessorKey),
  "keys",
  Object.keys(accessor).includes("_flush"),
);

const absent = new T();
const absentKey = asAny("_flush");
console.log(
  "absent",
  "own",
  Object.prototype.hasOwnProperty.call(absent, "_flush"),
  "literal",
  Object.prototype.propertyIsEnumerable.call(absent, "_flush"),
  "dynamic",
  Object.prototype.propertyIsEnumerable.call(absent, absentKey),
  "keys",
  Object.keys(absent).includes("_flush"),
);
