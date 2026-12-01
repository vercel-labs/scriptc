'use strict';
const a = require("./a.js");
exports.check = () => {
  console.log("plain", a.first, "paren", (a).first, "opt", (a)?.first, "comma", (0, a).first, "index", a["first"]);
};
// m1795850300
// n1795850308
// r1795850316
// c1795852080
// x1795855708
// e1795859333
// g1795859346
// h1795859385
// k1795861140
// o1795862954
