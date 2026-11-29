'use strict';
const a = require("./a.js");
try {
  console.log("early", typeof a.ready());
} catch (error) {
  console.log("early threw", error.name);
}
exports.value = "b-value";
