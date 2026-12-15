// Object.assign receives the callback table and replaces its builtin
// property. Passing the object to a call is an escape: the scan cannot see
// what the callee writes, so the property must not keep resolving to the
// numeric builtin, and the missing asserted dictionary read must refuse
// instead of becoming NaN.
const table: { [k: number]: number } = {};
const ops = { read: Math.abs as unknown as (n: number) => string };
Object.assign(ops, { read: (n: number): string => n.toFixed(1) });
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
