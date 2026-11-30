// A `require.main` alias typed `Object` (the library interface) still holds
// the live module view.
const path = require("node:path");
/** @type {Object} */
const mod = require.main;
Object.defineProperty(mod, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
const fs = require("fs");
console.log("policy", fs && fs.wrapped);
console.log("path", typeof path.join);
