'use strict';
const a = require("./a.js");
try {
  console.log("cb", a.cb());
} catch (error) {
  console.log("cb threw", error.name, JSON.stringify(error.message));
}
exports.field = "field";
