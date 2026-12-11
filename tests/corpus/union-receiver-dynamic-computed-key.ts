// A computed key the checker cannot name (a plain `string` value, asserted
// to an arm) can carry any member at run time: the union field call must
// keep the checked dispatch so the call binds the record, as Node does.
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

const dynamic: string = "run";
const a = {
  name: "a",
  a: 1,
  [dynamic]: function () {
    return this.name;
  },
} as WithA;
console.log(use(a));

const b = {
  name: "b",
  b: "x",
  [dynamic]() {
    return this.name.toUpperCase();
  },
} as WithB;
console.log(use(b));

