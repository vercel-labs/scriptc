'use strict';
exports.cb = () => b.field;
exports.call = () => b.fn();
exports.after = () => b.field;
exports.plain = () => b;
const b = require("./b.js");

