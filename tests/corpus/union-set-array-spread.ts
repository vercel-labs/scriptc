// A union of same-element iterables spreads by the value's own arm: arrays
// copy in order, Sets drain in insertion order, and nullish arms throw as
// they do under Node.
function names(values: Set<string> | string[]): string[] {
  return [...values];
}
console.log(names(new Set(["a", "b"])).join(","), names(["c", "d"]).join(","));
