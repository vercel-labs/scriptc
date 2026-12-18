// @normalize-pid
// The generated message of the multi-argument assert.fail inspects both
// operands. A getter reached during that inspection drops the last reference
// to the object the inspector is walking; the walk must still finish on
// storage it holds.
'use strict';
const assert = require('node:assert');

const outer = {
  inner: {
    get a() {
      delete outer.inner;
      return 1;
    },
  },
};

try {
  assert.fail(outer, 0);
} catch (err) {
  console.log(err.name);
  console.log(JSON.stringify(err.message));
}
console.log('done');
