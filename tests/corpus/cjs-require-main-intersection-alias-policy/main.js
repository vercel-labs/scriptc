// A require.main alias typed as an intersection with `object` still holds
// the live module view.
/** @type {object & {x?: number}} */
const mod = require.main;
Object.defineProperty(mod, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
console.log("policy", require("fs").wrapped);
