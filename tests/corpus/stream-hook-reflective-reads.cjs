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
