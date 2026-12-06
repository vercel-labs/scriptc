// @normalize-pid
// The generated message of multi-argument assert.fail inspects an array
// element by element, reading each element when it prints it: an earlier
// element's getter that replaces a later element makes that later element
// print its new value.
'use strict';
const assert = require('node:assert');

const items = [
  {
    get first() {
      items[1] = 'late';
      return 1;
    },
  },
  'early',
];

try {
  assert.fail(items, 0);
} catch (err) {
  console.log(JSON.stringify(err.message));
}
console.log('done');
