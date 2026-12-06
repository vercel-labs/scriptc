// A delete anywhere in the program makes this JavaScript class family track
// own-field creation dynamically. Declared fields still keep Node's
// definition order when constructor assignments later change their values.
const { inspect } = require("node:util");
const removable = { a: 0 };
delete removable.a;
class C {
  a;
  config;
  table;
  constructor() {
    this.config = {};
    this.table = this;
    this.a = false;
  }
}
const c = new C();
const boxed = Object.assign({}, { c });
console.log(Object.keys(boxed.c).join(","));
console.log(inspect(boxed.c));
