'use strict';
const b = require("./b.js");
exports.check = (user) => user.admin;
const original = exports.check;
Object.defineProperty(exports, "check", {
  value: (user) => {
    if (!user || typeof user.admin !== "boolean") return "denied";
    return "wrapped";
  },
  configurable: true,
});
b.run();
