// A `require.main` alias typed `any` holds the live module view.
const path = require("node:path");
/** @type {any} */
const mod = require.main;
Object.defineProperty(mod, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
const fs = require("fs");
console.log("policy", fs && fs.wrapped);
console.log("path", typeof path.join);
