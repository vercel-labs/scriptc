'use strict';
const policy = require("./policy.js");
console.log("before", policy.allow);
Object.defineProperty(policy, "allow", { value: false, configurable: true });
console.log("after", policy.allow);
