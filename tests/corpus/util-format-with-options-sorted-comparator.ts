// formatWithOptions with a sorted comparator: the comparator is a function
// the inspect unit calls back into, over objects with two or more properties
// so it orders a real entry list rather than one entry.
import { formatWithOptions } from "node:util";

const descending = (a: string, b: string) => b.localeCompare(a);
const ascending = (a: string, b: string) => a.localeCompare(b);
const rows = [
  { b: 2, a: 1 },
  { d: 4, c: 3 },
];
console.log(formatWithOptions({ sorted: descending }, "%o", rows));
console.log(formatWithOptions({ sorted: ascending }, rows));
console.log(formatWithOptions({ sorted: true }, "%o", [{ b: 1, a: 2 }, { a: 1, b: 2 }]));
