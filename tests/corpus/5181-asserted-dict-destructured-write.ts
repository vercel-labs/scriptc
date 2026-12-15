// An array-destructuring assignment writes a callback table's property. The
// alias scan must treat any write form as opening the object, not just a
// plain assignment: read as a plain use, the property keeps resolving to the
// numeric builtin and the missing asserted dictionary read is coerced to NaN
// before the replacement callback can observe the absence.
const table: { [k: number]: number } = {};
const ops = { read: Math.abs as unknown as (n: number) => string };
[ops.read] = [(n: number): string => n.toFixed(1)];
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
