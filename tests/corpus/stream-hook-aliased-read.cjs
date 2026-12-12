// The only readers of the inline option hook are renamed destructured
// probes: `const { hasOwn: owns } = Object`, its default-valued form, and
// `const { get: getish } = Reflect`. Each must still force the readable
// shadow, so the hook's value and own-property presence match Node.
'use strict';
const { Writable } = require('stream');

const w = new Writable({
  write(chunk, enc, cb) {
    cb();
  },
});

const O = Object;
const { hasOwn: owns } = O;
const { hasOwn: ownsDefault = Object.hasOwn } = O;
const { get: getish } = Reflect;
console.log(owns(w, "_write"));
console.log(ownsDefault(w, "_write"));
console.log(typeof getish(w, "_write"));
