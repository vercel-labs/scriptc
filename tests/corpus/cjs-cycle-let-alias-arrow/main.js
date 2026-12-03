'use strict';
const a = require("./a.js");
console.log("after", typeof a.cb(), a.cb());
