// A receiver-reading value stored under a computed key the checker can name:
// `const key = "run"` gives the property the name `run`, so calling
// value.run() on the union must bind the record exactly as an uncomputed
// member does.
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

const key = "run";
const a: WithA = {
  name: "a",
  a: 1,
  [key]: function () {
    return this.name;
  },
};
console.log(use(a));

// The same constant key as a computed method declaration.
const b: WithB = {
  name: "b",
  b: "x",
  [key]() {
    return this.name.toUpperCase();
  },
};
console.log(use(b));

// A const key through an alias keeps the checker's literal name too.
const alias = key;
const c: WithA = {
  name: "c",
  a: 2,
  [alias]: function () {
    return this.name + "!";
  },
};
console.log(use(c));
