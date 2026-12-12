// A callback table's property is named `read` and first holds a numeric
// builtin, then the program reassigns it. The alias scan behind the callee
// classification must record the write by property identity: a write to a
// property spelled `read` is not the scan's own read marker. Read as the
// marker, the write goes unrecorded, the property still resolves to the
// builtin, and the missing asserted dictionary read is coerced to NaN before
// the rewritten callback's own guard can observe the absence.
const table: { [k: number]: number } = {};
const ops = { read: Math.abs as unknown as (n: number) => string };
ops.read = (n: number): string => n.toFixed(1);
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
