// An argument error names the value it rejected by reading its
// Symbol.toStringTag. A getter there can drop the last reference to the
// value while the error message is still being built.
'use strict';
const zlib = require('node:zlib');

let level = {
  get [Symbol.toStringTag]() {
    options.level = null;
    return 123;
  },
};
const options = { level };
level = null;

try {
  zlib.deflateSync(Buffer.from('x'), options);
} catch (err) {
  console.log(err.name, err.code);
  console.log(err.message);
}
console.log('done');
