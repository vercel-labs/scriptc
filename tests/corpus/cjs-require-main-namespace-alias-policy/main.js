// A require.main alias typed as the node:module namespace still holds the
// live module view: a policy installed through it answers later requires.
/** @type {typeof import("node:module") | undefined} */
const mod = require.main;
Object.defineProperty(mod, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
console.log("policy", require("fs").wrapped);
