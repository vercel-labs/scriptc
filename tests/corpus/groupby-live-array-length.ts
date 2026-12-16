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

// A hole is visited as undefined, as Node's array iterator reads it: the
// callback receives undefined and the group stores it as an element.
const sparse: number[] = [];
sparse[0] = 1;
sparse[2] = 3;
sparse[4] = 4;
const seenSparse: string[] = [];
const bySparse = Map.groupBy(sparse, (n) => {
  seenSparse.push(String(n));
  return n === undefined ? "hole" : n % 2 === 0 ? "even" : "odd";
});
console.log("sparse", sparse.length, seenSparse.join(","), [...bySparse.keys()].join(","));
console.log(
  "sparse groups",
  (bySparse.get("hole") ?? []).map(String).join(","),
  (bySparse.get("hole") ?? []).length,
  (bySparse.get("odd") ?? []).map(String).join(","),
);

// A callback that punches a hole at a later position leaves the length
// where it was, so the walk still reaches that index and visits the hole as
// undefined. (Cutting the length and restoring it is the typed form of
// `delete punched[2]`: both leave index 2 a hole at an unchanged length.)
const punched: number[] = [1, 2, 3, 4];
const seenPunched: string[] = [];
const byPunched: Partial<Record<string, number[]>> = Object.groupBy(punched, (n, i) => {
  seenPunched.push(`${i}:${String(n)}`);
  if (i === 0) {
    const kept = punched[3];
    punched.length = 2;
    punched[3] = kept;
  }
  return n === undefined ? "hole" : "value";
});
console.log("punched", punched.length, 2 in punched, seenPunched.join(","));
console.log(
  "punched groups",
  Object.keys(byPunched).join(","),
  (byPunched["value"] ?? []).join(","),
  (byPunched["hole"] ?? []).map(String).join(","),
  (byPunched["hole"] ?? []).length,
);

// A dense array keeps the element itself through the walk.
const dense: number[] = [5, 6, 7];
const byDense = Map.groupBy(dense, (n) => (n > 5 ? "big" : "small"));
console.log("dense", (byDense.get("big") ?? []).join(","), (byDense.get("small") ?? []).join(","));

// One callback shared by a source that can hand it a hole and sources that
// never do: the sparse call widens its parameter to `number | undefined`, and
// the Set, generator and dense-array calls accept it too, because every
// element they deliver is present and converts into that parameter.
function sharedKey(n: number | undefined, i: number): string {
  return n === undefined ? `hole@${i}` : n % 2 === 0 ? "even" : "odd";
}
const sharedSparse: number[] = [];
sharedSparse[0] = 1;
sharedSparse[2] = 4;
const fromSparseShared = Map.groupBy(sharedSparse, sharedKey);
const fromSetShared = Map.groupBy(new Set([2, 3]), sharedKey);
const fromDenseShared: number[] = [5, 6];
const fromArrayShared = Map.groupBy(fromDenseShared, sharedKey);
function* sharedSource(): Generator<number> {
  yield 7;
  yield 8;
}
const fromGeneratorShared = Map.groupBy(sharedSource(), sharedKey);
const sharedRecord: Partial<Record<string, number[]>> = Object.groupBy(new Set([9, 10]), sharedKey);
console.log(
  "shared keys",
  [...fromSparseShared.keys()].join(","),
  [...fromSetShared.keys()].join(","),
  [...fromArrayShared.keys()].join(","),
  [...fromGeneratorShared.keys()].join(","),
  Object.keys(sharedRecord).join(","),
);
console.log(
  "shared groups",
  (fromSparseShared.get("hole@1") ?? []).map(String).join(","),
  (fromSetShared.get("even") ?? []).join(","),
  (fromArrayShared.get("odd") ?? []).join(","),
  (fromGeneratorShared.get("even") ?? []).join(","),
  (sharedRecord["odd"] ?? []).join(","),
);

// The same sharing where the sparse call is what widens an unannotated
// parameter: the Set call still accepts the callback it shares with it.
const inferredKey = (n: number) => (n === undefined ? "hole" : n % 2 === 0 ? "even" : "odd");
const inferredSparse: number[] = [];
inferredSparse[1] = 3;
const fromInferredSparse = Map.groupBy(inferredSparse, inferredKey);
const fromInferredSet = Map.groupBy(new Set([1, 2]), inferredKey);
console.log(
  "shared widened keys",
  [...fromInferredSparse.keys()].join(","),
  [...fromInferredSet.keys()].join(","),
  (fromInferredSparse.get("hole") ?? []).length,
  (fromInferredSet.get("even") ?? []).join(","),
);
