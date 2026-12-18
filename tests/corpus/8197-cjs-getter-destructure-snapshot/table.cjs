"use strict";
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var table_exports = {};
__export(table_exports, {
  count: () => count,
  bump: () => bump,
  label: () => label
});
module.exports = table_exports;
var count = 1;
let label = "one";
function bump() {
  count += 1;
  label = label + "!";
}
