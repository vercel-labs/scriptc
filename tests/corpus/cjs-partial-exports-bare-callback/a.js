'use strict';
const b = require("./b.js");
exports.view = b.early;
exports.same = (other) => b === other;
exports.earlyIs = (value) => b.early === value;
