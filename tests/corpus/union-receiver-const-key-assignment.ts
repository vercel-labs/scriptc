// A receiver-reading function assigned through a const-keyed element access
// (`late[key] = function () { return this.name }`) stores it under `run`,
// exactly as a property access does, so the later union field call binds
// the record.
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
const late: WithA = { name: "late", a: 1 };
late[key] = function () {
  return this.name;
};
console.log(use(late));

// Through an alias of the constant key.
const alias = key;
const later: WithB = { name: "later", b: "x" };
later[alias] = function () {
  return this.name.toUpperCase();
};
console.log(use(later));

// A key typed as a union of two literal members: the write lands on one of
// them, so both names keep the checked dispatch.
interface Both extends Named {
  run2?: () => string;
}
interface Other extends Named {
  run2?: () => string;
  c: string;
}
type Two = Both | Other;
function use2(value: Two): string {
  return value.run2 ? value.run2() : "none";
}
const pick = "run2" as "run" | "run2";
const both: Both = { name: "both" };
both[pick] = function () {
  return this.name.repeat(2);
};
console.log(use2(both));
