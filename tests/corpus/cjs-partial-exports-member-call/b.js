'use strict';
const a = require("./a.js");
try {
  console.log("call", a.fn());
} catch (error) {
  console.log("call threw", error.name);
}
