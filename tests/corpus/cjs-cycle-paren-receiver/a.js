'use strict';
exports.first = 1;
const b = require("./b.js");
module.exports = { first: 2 };
b.check();
