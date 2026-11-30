'use strict';
exports.authorize = () => {
  throw new Error("denied");
};
const b = require("./b.js");
exports.value = b.mark;
