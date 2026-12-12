// An object-destructuring assignment writes a callback table's property.
// The alias scan must treat an object-pattern target like an array-pattern
// target: read as a plain use, the property keeps resolving to the numeric
// builtin and the missing asserted dictionary read is coerced to NaN before
// the replacement callback can observe the absence.
const table: { [k: number]: number } = {};
const ops = { read: Math.abs as unknown as (n: number) => string };
({ read: ops.read } = { read: (n: number): string => n.toFixed(1) });
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
