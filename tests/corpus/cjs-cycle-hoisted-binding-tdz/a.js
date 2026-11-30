'use strict';
exports.ready = later;
const b = require("./b.js");
exports.value = b.value;
function later() {
  return b;
}
