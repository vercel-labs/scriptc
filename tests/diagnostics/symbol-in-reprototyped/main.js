// A symbol-keyed `in` check on an instance whose class prototype the program
// replaces: the member lives on the prototype, which the replacement takes
// away, so the answer is a run-time fact and the check refuses (Node answers
// false here).
'use strict';
class C {
  [Symbol.for("k")]() {
    return "m";
  }
}
const c = new C();
console.log(Symbol.for("k") in c);
Object.setPrototypeOf(c, null);
console.log(Symbol.for("k") in c);
