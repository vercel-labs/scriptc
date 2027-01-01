// Object.assign with a source that is not an object literal writes keys it
// cannot name, but the target's type admits no class instance: the unrelated
// Counter class must stay static.
class Counter {
  count = 0;
  bump(): number {
    this.count += 1;
    return this.count;
  }
  get value(): number {
    return this.count * 2;
  }
}

interface Rule {
  owner: string;
  enabled: boolean;
}

function apply(rule: Rule | undefined, fields: Pick<Rule, "owner">): Rule | undefined {
  if (rule) Object.assign(rule, fields);
  return rule;
}

const rule: Rule = { owner: "before", enabled: true };
console.log(JSON.stringify(apply(rule, { owner: "after" })));
console.log(JSON.stringify(apply(undefined, { owner: "x" })));
const counter = new Counter();
console.log(counter.bump(), counter.bump(), counter.value);
