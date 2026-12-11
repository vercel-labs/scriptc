'use strict';
const net = require('node:net');

// A port validation error is rendered from a stack description of the
// number. The error message path must not retain or release that stack
// value as if it were heap-managed.
function attempt(label, fn) {
  try {
    fn();
    console.log(label, 'no throw');
  } catch (err) {
    console.log(label, err.name, err.code);
    console.log(err.message);
  }
}

attempt('net -1', () => net.connect(-1, '127.0.0.1'));
attempt('net 70000', () => net.connect(70000, '127.0.0.1'));
console.log('done');
