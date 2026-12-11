// @requires-libnode
// A class EXPRESSION bound to a const crosses and constructs like a
// declaration's class: the island's `new C(7)` builds the program's class.
const { make } = require("island-ctor-pkg");

const A = class {
  constructor(n) {
    this.v = n;
  }
};

const a = make(A);
console.log("made", a.v, a instanceof A);
