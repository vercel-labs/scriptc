"use strict";

const events = [];
function note(what) {
  events.push(what);
  return what;
}

function comma(fn) {
  var lane = 1 & -1;
  lane = fn;
  const text = (note("comma"), lane + "");
  return "comma " + events.join(",") + " " + text;
}
function parenthesized(fn) {
  var lane = 1 & -1;
  lane = fn;
  const text = ((note("paren")), (lane + ""));
  return "paren " + events.join(",") + " " + text;
}
function conditional(fn, flag) {
  var lane = 1 & -1;
  lane = fn;
  const text = flag ? (note("then"), lane + "") : (note("else"), lane + "");
  return "cond " + events.join(",") + " " + text;
}
function logical(fn) {
  var lane = 1 & -1;
  lane = fn;
  const text = (note("logical"), lane + "") || "fallback";
  return "logical " + events.join(",") + " " + text;
}
function assigned(fn) {
  var lane = 1 & -1;
  lane = fn;
  let held = "";
  const text = (held = note("assigned"), lane + "");
  return "assigned " + events.join(",") + " " + held + " " + text;
}
function throwing(fn) {
  var lane = 1 & -1;
  lane = fn;
  const boom = () => {
    throw new Error("initializer boom");
  };
  try {
    const text = (boom(), lane + "");
    return "no throw " + text;
  } catch (error) {
    return "threw " + error.message;
  }
}

const fn = () => "value";
console.log(comma(fn));
console.log(parenthesized(fn));
console.log(conditional(fn, true));
console.log(conditional(fn, false));
console.log(logical(fn));
console.log(assigned(fn));
console.log(throwing(fn));
