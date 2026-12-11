// Reflective reads of an inline Writable option hook. Node stores the option
// method as an own property on the instance, so Reflect.get/Reflect.has,
// Object.hasOwn and hasOwnProperty.call all observe it; the compiler must
// keep the readable shadow when these forms are the only readers.
'use strict';
const { Writable } = require('stream');

const w = new Writable({
  write(chunk, enc, cb) {
    cb();
  },
});

console.log(typeof w._write);
console.log(typeof Reflect.get(w, "_write"));
console.log(Reflect.get(w, "_write") !== undefined);
console.log(Reflect.has(w, "_write"));
console.log(Object.hasOwn(w, "_write"));
console.log(Object.prototype.hasOwnProperty.call(w, "_write"));

// An aliased reflective getter is the same read.
const get = Reflect.get;
console.log(typeof get(w, "_write"));
console.log(w.hasOwnProperty("_write"));

// Object.hasOwn is a presence query: it must see an accessor-defined hook
// without running its getter.
const accessor = new Writable({
  write(chunk, enc, cb) {
    cb();
  },
});
let reads = 0;
Object.defineProperty(accessor, "_write", {
  configurable: true,
  enumerable: true,
  get() {
    reads += 1;
    return () => {};
  },
});
const hasOwn = Object.hasOwn(accessor, "_write");
const hasOwnProto = Object.prototype.hasOwnProperty.call(accessor, "_write");
console.log(hasOwn, hasOwnProto, reads);

// A renamed destructured probe still names the extracted property.
const O = Object;
const { hasOwn: owns } = O;
console.log(owns(w, "_write"));
const { hasOwn: ownsDefault = Object.hasOwn } = O;
console.log(ownsDefault(w, "_write"));
