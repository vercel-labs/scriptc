// A JavaScript member the checker types `void` (inferred from the function
// the object is built with) still answers whatever the function the program
// later stores there returns. A binding that held one void-typed member call
// and is later reassigned another keeps the value the reassignment answered,
// as Node does.
"use strict";

function noop() {}

var first = { f: noop };
var second = { f: noop };
second.f = function () {
  return "second";
};

function read() {
  var held = first.f();
  if (held) console.log("held", held);
  held = second.f();
  return held;
}

console.log("read", read());
