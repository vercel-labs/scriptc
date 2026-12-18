// A Set method called on a Symbol receiver throws the brand-check TypeError
// that names the receiver by its descriptive string, as Node does, instead
// of the TypeError String() of a Symbol raises.
'use strict';

const cases = [
  ["union", () => Set.prototype.union.call(Symbol("x"), new Set())],
  ["intersection", () => Set.prototype.intersection.call(Symbol("described"), new Set([1]))],
  ["isSubsetOf", () => Set.prototype.isSubsetOf.call(Symbol(), new Set())],
  ["isDisjointFrom", () => Set.prototype.isDisjointFrom.call(Symbol.iterator, new Set())],
  ["difference number", () => Set.prototype.difference.call(1, new Set())],
];
for (const [label, run] of cases) {
  try {
    run();
    console.log(label, "returned");
  } catch (error) {
    console.log(label, error instanceof TypeError, error.name, error.message);
  }
}
