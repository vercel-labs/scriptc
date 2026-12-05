// A literal nullish receiver short-circuits the optional chain: every step
// answers undefined, and a receiver expression with side effects still runs
// once before the guard. Node's own answers are mirrored below.
console.log("null member", null?.foo, null?.load);
console.log("undefined member", undefined?.foo, undefined?.load);
console.log("null element", null?.["foo"]);
console.log("undefined element", undefined?.["foo"]);
console.log("null call", null?.());
console.log("undefined call", undefined?.());
console.log("null tail", null?.foo.bar);
console.log("effect", (console.log("receiver ran"), null)?.foo);

const nullish = null;
const unset = undefined;
console.log("variables", nullish?.foo, unset?.foo);
console.log("narrowed", unset === undefined, unset?.foo);
