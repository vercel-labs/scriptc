'use strict';
const a = require("./a.js");
try {
  console.log("read", (a.authorize(), a).value);
} catch (error) {
  console.log("threw", error.name, error.message);
}
