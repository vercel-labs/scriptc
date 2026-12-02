// esbuild's getter-table export shape, installed by naming the table:
// `__export(T, {...})` defines one enumerable getter per entry on T, and
// `module.exports = T` makes those entries the module's exports. Node
// answers the getters per read, exactly like `exports.name = value`.
"use strict";
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var table_exports = {};
__export(table_exports, {
  BaseClient: () => BaseClient,
  greet: () => greet,
  VERSION: () => VERSION
});
module.exports = table_exports;
const VERSION = "1.2.3";
class BaseClient {
  constructor(label) {
    this.label = label;
  }
  hello() {
    return "base " + this.label;
  }
}
function greet(name) {
  return "hi " + name + " " + VERSION;
}
