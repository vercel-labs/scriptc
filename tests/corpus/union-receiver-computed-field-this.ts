// A function-valued field declared under a COMPUTED LITERAL property name
// (`["run"]: function () { … }`, `["run"]() { … }`) reads `this`: calling
// `value.run()` binds the record, so the member keeps the checked union
// dispatch exactly like an uncomputed name does.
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

// A computed double-quoted property name holding a function expression.
const a: WithA = {
  name: "a",
  a: 1,
  ["run"]: function () {
    return this.name;
  },
};
console.log(use(a));

// A computed method declaration.
const b: WithB = {
  name: "b",
  b: "x",
  ["run"]() {
    return this.name;
  },
};
console.log(use(b));

// A computed single-quoted name and a template literal name.
const c: WithA = {
  name: "c",
  a: 2,
  ['run']: function () {
    return this.name.toUpperCase();
  },
};
console.log(use(c));
const key = "run";
const d: WithB = {
  name: "d",
  b: "y",
  [`run`]() {
    return this.name + "!";
  },
};
console.log(use(d));

// A computed name that is not a literal keeps the checked dispatch and
// still binds the record.
const e: WithA = {
  name: "e",
  a: 3,
  [key]: function () {
    return this.name.repeat(2);
  },
};
console.log(use(e));
