// assert.match and assert.doesNotMatch put the typed regex into the
// AssertionError's `expected` inside the runtime, so the regex reaches the
// dynamic tier without any literal boxed by the program. A method read
// through that value still answers the interned RegExp.prototype function,
// which Node's `typeof` also reports.

import assert from "node:assert";

function member(value) {
  return value.test;
}

function report(label, call) {
  try {
    call();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, error.code, typeof member(error.expected));
  }
}

report("match", () => assert.match("no", /^word$/));
report("doesNotMatch", () => assert.doesNotMatch("word", /^word$/));
