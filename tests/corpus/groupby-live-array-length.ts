// Object.groupBy / Map.groupBy walk their source array LIVE, as Node's array
// iterator does: every element the callback pushes is still visited, and one
// it pops is never reached, because the walk re-reads the array's length at
// each index instead of snapshotting it when the call starts. The callback's
// index parameter counts the elements the walk visited, so it follows that
// live length too.
const grown: number[] = [1, 2];
const seenGrown: number[] = [];
const byGrown = Map.groupBy(grown, (n, i) => {
  seenGrown.push(n * 10 + i);
  if (n < 3) grown.push(n + 2);
  return n % 2 === 0 ? "even" : "odd";
});
console.log("grow", grown.join(","), seenGrown.join(","));
console.log(
  "grow groups",
  byGrown.size,
  [...byGrown.keys()].join(","),
  (byGrown.get("odd") ?? []).join(","),
  (byGrown.get("even") ?? []).join(","),
);

// Shrinking the source ends the walk where Node's iterator would: after the
// two pops at n === 3 the index runs past the end, so 4, 5 and 6 are never
// grouped.
const shrunk: number[] = [1, 2, 3, 4, 5, 6];
const seenShrunk: number[] = [];
const byShrunk: Partial<Record<string, number[]>> = Object.groupBy(shrunk, (n, i) => {
  seenShrunk.push(i);
  if (n === 2) shrunk.pop();
  if (n === 3) {
    shrunk.pop();
    shrunk.pop();
  }
  return n % 2 === 0 ? "even" : "odd";
});
console.log("shrink", shrunk.join(","), seenShrunk.join(","));
console.log(
  "shrink groups",
  Object.keys(byShrunk).join(","),
  (byShrunk["odd"] ?? []).join(","),
  (byShrunk["even"] ?? []).join(","),
);

// The record-shaped result grows its source the same way the Map-shaped one
// does.
const filled: string[] = ["a"];
const byFilled: Partial<Record<string, string[]>> = Object.groupBy(filled, (s) => {
  if (filled.length < 3) filled.push(s + "!");
  return s === "a" ? "head" : "tail";
});
console.log("fill", filled.join(","), Object.keys(byFilled).join(","));
console.log((byFilled["head"] ?? []).join(","), (byFilled["tail"] ?? []).join(","));
