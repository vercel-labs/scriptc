import assert from "node:assert";

const throwsValue = assert.throws;
const matchValue = assert.match;
const rejectsValue = assert.rejects;

function shown(error) {
  return [error.name, error.code, JSON.stringify(error.message), error.generatedMessage].join(" ");
}

function attempt(label, run) {
  try {
    run();
    console.log(label, "passed");
  } catch (error) {
    console.log(label, shown(error));
  }
}

attempt("bare", () => throwsValue(() => { throw new Error("x"); }));
attempt("bare-return", () => throwsValue(() => {}));
attempt("regex-miss", () => throwsValue(() => { throw new Error("boom"); }, /nope/));
attempt("shape-miss", () => throwsValue(() => { throw new TypeError("bad"); }, { name: "RangeError" }));
attempt("match", () => matchValue("abc", /b/));
attempt("match-miss", () => matchValue("abc", /z/));

console.log(typeof throwsValue, typeof matchValue, typeof rejectsValue);
console.log(throwsValue === assert.throws, matchValue === assert.match, rejectsValue === assert.rejects);
console.log(throwsValue.name, matchValue.name, rejectsValue.name);

const built = new assert.AssertionError({ message: "built", operator: "==" });
console.log(built instanceof assert.AssertionError, built instanceof Error, built.name, built.code, built.message);
console.log("rejects", await rejectsValue(async () => { throw new Error("later"); }, /lat/));
