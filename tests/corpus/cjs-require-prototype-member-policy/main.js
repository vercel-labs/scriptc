// A require policy installed on the Module PROTOTYPE — reached through
// Object.getPrototypeOf(module) — answers every later require: the member is
// inherited, so no own member and no prototype identity changes.
const wrapper = (id) => ({ wrapped: id });
Object.defineProperty(Object.getPrototypeOf(module), "require", {
  value: wrapper,
  configurable: true,
});
const fs = require("fs");
console.log("policy", fs && fs.wrapped, typeof fs.unlinkSync);
