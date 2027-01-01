// A recursive union that holds itself through a bare array arm: `Tree` is
// `number | Tree[]`, so `Array.isArray(tree)` passes a `Tree` value as a call
// argument. #5611: deciding whether that value keeps its identity walked the
// union's own arms until the stack overflowed, which crashed the compiler on
// hosts that run it without stack checks. The walk now stops at the type it
// entered, and the program still answers like Node.
type Tree = number | Tree[];
function count(tree: Tree): number {
  return Array.isArray(tree) ? tree.length : tree;
}
console.log(count([1, 2, 3]), count(7), count([[1], [2]]));

// The same knot with a JSON-shaped union: an array arm repeats the union, an
// index-signature arm holds it, and `typeof` narrows it.
type Json = null | number | Json[] | { [key: string]: Json };
function kind(json: Json): string {
  if (json === null) return "null";
  if (typeof json === "number") return "number";
  if (Array.isArray(json)) return "array";
  return Object.keys(json).join(",");
}
const parsed = JSON.parse('[1, {"a": null}]') as Json[];
console.log(parsed.length, kind(null), kind(1), kind([]), kind({ a: 1 }));
