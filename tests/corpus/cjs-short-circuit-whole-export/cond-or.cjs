"use strict";
// `||` stores the write when the left operand is falsy.
const enabled = false;
enabled ||
  ((module.exports = function () {
    return "or";
  }),
  (module.exports.marker = 7));
