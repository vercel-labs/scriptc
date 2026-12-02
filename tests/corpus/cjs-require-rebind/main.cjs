"use strict";

var table = require("./table.cjs");
var key = "value";
console.log(table[key], table.read(), table === require("./table.cjs"));
table = { value: "replaced" };
console.log(table.value, table.read === undefined);

"legacy" !== process.env.REBIND_SKIP &&
  (function () {
    var cond = require("./cond.cjs");
    var k = "format";
    var before = cond[k];
    cond = {
      stack: function (cb) {
        return cb();
      },
    };
    console.log(before, cond.stack(function () { return "ok"; }));
  })();
