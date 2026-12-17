// @normalize-pid
'use strict';
const b = require("./b.js");
const a = require("./a.js");
console.log("b", b.replaced, b.early);
console.log("a", a.same(b), a.earlyIs("b-early"), a.view);
