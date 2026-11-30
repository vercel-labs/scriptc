// A `require.main` alias typed `unknown` still holds the live module view:
// a require policy installed through it is what later bare requires call.
const path = require("node:path");
/** @type {unknown} */
const mod = require.main;
Object.defineProperty(mod, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
const fs = require("fs");
console.log("policy", fs && fs.wrapped);
console.log("path", typeof path.join);
