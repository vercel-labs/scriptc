// A regex match result's own named keys: index, input and groups are own,
// where groups is own even for a pattern with no named group; indices is
// absent without the `d` flag, which this runtime refuses. `in` also sees
// the array's prototype. A result whose metadata is still deferred answers
// the same as one that has been materialized.
const keys = ["map", "missing", "indices", "index", "input", "groups", "0", "1", "2"];

function report(label: string, match: any): void {
  for (const key of keys) console.log(label, "own", key, Object.hasOwn(match, key));
  for (const key of keys) console.log(label, "in", key, key in match);
}

report("named", /(a)(?<word>b)?/.exec("ab")!);
report("plain", /(a)/.exec("a")!);
const materialized: any = /(a)(?<word>b)?/.exec("ab")!;
void materialized.groups;
report("materialized", materialized);
