// A getter-table export destructured at a declaration is Node's snapshot of
// the getter's value at that read: a later reassignment of the module's
// backing binding shows through require(m).x, never through the
// destructured copy.
'use strict';
const m = require("./table.cjs");
const { count, bump } = m;
const { count: second, bump: secondBump } = require("./table.cjs");
const spread = { ...m };
console.log(count, second, spread.count);
bump();
console.log(count, second, spread.count, m.count);
secondBump();
console.log(count, second, spread.count, m.count);
console.log(secondBump === bump, typeof secondBump);
