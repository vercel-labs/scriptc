// A function-valued field whose property signature has no `this` parameter
// but whose assigned value reads `this`: JavaScript calls `value.run()` with
// `value` as the receiver, so the method sees the arm's own members. The
// static field call passes no receiver, so this shape keeps the checked
// union dispatch.
interface Named {
  name: string;
  run?: () => string;
}
interface WithA extends Named {
  a: number;
}
interface WithB extends Named {
  b: string;
}
type Value = WithA | WithB;
function use(value: Value): string {
  return value.run ? value.run() : "none";
}
const a: WithA = {
  name: "a",
  a: 1,
  run() {
    return this.name;
  },
};
const b: WithB = { name: "b", b: "x" };
console.log(use(a), use(b));

// A non-arrow function expression spelling `this` is the same shape.
interface Reader {
  size: number;
  describe?: () => string;
}
interface Small extends Reader {
  small: true;
}
interface Large extends Reader {
  large: true;
}
type Sized = Small | Large;
const small: Small = {
  size: 1,
  small: true,
  describe: function () {
    return String(this.size);
  },
};
console.log(small.describe ? small.describe() : "none");

// An arrow keeps its lexical receiver and stays on the static field call.
const arrow: Small = {
  size: 2,
  small: true,
  describe: () => "arrow",
};
console.log(arrow.describe ? arrow.describe() : "none");

// A function assigned to the field after the object is built is the
// member's value when the call runs: the receiver is the object.
const late: WithA = { name: "late", a: 2 };
late.run = function () {
  return this.name;
};
console.log(use(late));
const lateB: WithB = { name: "bee", b: "x" };
lateB["run"] = function () {
  return this.name;
};
console.log(use(lateB));
