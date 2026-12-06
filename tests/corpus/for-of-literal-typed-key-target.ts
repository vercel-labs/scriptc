// A loop-head target whose key is a literal-typed constant names the same
// property a syntactic literal does: it updates the declared field (with its
// type validation), not an overflow entry shadowing it.
interface Bag {
  x: number;
  [key: string]: number | string;
}
const bag: Bag = { x: 1 };
const key = "x" as const;
const next: number[] = [5];
for (bag[key] of next) {
}
console.log(Object.keys(bag).join(","), bag.x);
const other: Bag = { x: 2 };
const otherKey: "x" = "x";
for (other[otherKey] of next) {
}
console.log(Object.keys(other).join(","), other.x);
