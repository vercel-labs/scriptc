// A strict function's this is the raw receiver: undefined for a plain call,
// the primitive itself for call/apply, no boxing.
"use strict";
function strictWho() {
  return this;
}
console.log(strictWho() === undefined, strictWho.call(7) === 7, strictWho.call(null) === null);
const obj = {
  m() {
    return this;
  },
};
console.log(obj.m.call("x") === "x", typeof obj.m(), obj.m() === obj);
