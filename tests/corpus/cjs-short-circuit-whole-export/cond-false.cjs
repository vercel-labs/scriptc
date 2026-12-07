"use strict";
// The condition is false, so the write never runs and module.exports stays the
// wrapper's initial exports object.
const enabled = false;
enabled &&
  ((module.exports = function () {
    return "never";
  }),
  Object.defineProperty(module.exports, "__esModule", { value: !0 }));
