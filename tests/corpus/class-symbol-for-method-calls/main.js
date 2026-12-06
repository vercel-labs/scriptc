'use strict';
// Every spelling of a registry key (Symbol.for) is one property: a call
// through the literal spelling from inside the class, from outside, through
// a module-scope binding of the same name, a value read and `in` all see
// the method.
class Lit {
  [Symbol.for("ours.lit")]() {
    return "lit";
  }
  call() {
    return this[Symbol.for("ours.lit")]();
  }
}
console.log(new Lit().call());

const TAG = Symbol.for("ours.tag");
class Tagged {
  [TAG]() {
    return "tag";
  }
}
const tagged = new Tagged();
console.log(tagged[Symbol.for("ours.tag")]());
console.log(tagged[TAG]());
console.log("in", Symbol.for("ours.tag") in tagged, Symbol.for("ours.absent") in tagged);

class Outer {
  [Symbol.for("ours.out")]() {
    return "out";
  }
}
const outer = new Outer();
console.log(outer[Symbol.for("ours.out")]());
console.log("read", typeof outer[Symbol.for("ours.out")]);
const fn = outer[Symbol.for("ours.out")];
console.log("value", fn.call(outer));
console.log("in", Symbol.for("ours.out") in outer, Symbol.for("ours.absent") in outer);
