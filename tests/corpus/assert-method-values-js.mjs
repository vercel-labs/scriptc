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
attempt("match", () => matchValue("abc", /b/));

console.log(typeof throwsValue, typeof matchValue, typeof rejectsValue);
console.log(throwsValue === assert.throws, matchValue === assert.match, rejectsValue === assert.rejects);
console.log(throwsValue.name, matchValue.name, rejectsValue.name);

console.log("rejects", await rejectsValue(async () => { throw new Error("later"); }, /lat/));
