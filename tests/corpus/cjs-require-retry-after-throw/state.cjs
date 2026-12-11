'use strict';

// The count lives in this module's closure: a module-level binding of the
// throwing module would reset with every evaluation, and the repeated
// requires must observe one shared number.
let attempts = 0;

function bump() {
  attempts += 1;
  return attempts;
}

function count() {
  return attempts;
}

module.exports = { bump, count };
