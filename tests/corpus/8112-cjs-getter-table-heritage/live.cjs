// The getters run on every read: a mutable binding and a member expression
// in the table answer the module's current value at each access.
"use strict";
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var live_exports = {};
__export(live_exports, {
  count: () => count,
  label: () => label,
  bump: () => bump,
  metaTag: () => meta.tag
});
module.exports = live_exports;
var count = 1;
let label = "one";
var meta = { tag: "live" };
function bump() {
  count += 1;
  label = "many";
  meta.tag = "bumped";
}
