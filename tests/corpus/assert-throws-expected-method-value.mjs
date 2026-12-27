// assert.throws and assert.rejects with a regex put that regex in the
// AssertionError's `expected` inside the runtime, so the value reaches the
// dynamic tier without a literal boxed by the program. A method read through
// it answers the interned RegExp.prototype function.

import assert from "node:assert";

function member(value) {
  return value.test;
}

try {
  assert.throws(() => {
    throw new Error("no");
  }, /^word$/);
} catch (error) {
  console.log("throws", error.code, typeof member(error.expected));
}

try {
  await assert.rejects(async () => {
    throw new Error("no");
  }, /^word$/);
} catch (error) {
  console.log("rejects", error.code, typeof member(error.expected));
}
