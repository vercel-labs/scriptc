'use strict';
const a = require("./a.js");
try {
  console.log("early", a.read());
} catch (error) {
  console.log("early threw", error.name, JSON.stringify(error.message));
}
exports.value = "v";
