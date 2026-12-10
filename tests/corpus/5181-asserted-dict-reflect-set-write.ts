// Reflect.set receives the callback table and replaces its builtin property.
// The object escapes to the call, which the scan cannot see into, so the
// property must not keep resolving to the numeric builtin: the missing
// asserted dictionary read is refused by checked extraction instead of being
// coerced to NaN. (Object.defineProperty on a plain object is a compile-time
// refusal, SC2020, so Reflect.set is the observable escape form.)
const table: { [k: number]: number } = {};
const ops = { read: Math.abs as unknown as (n: number) => string };
Reflect.set(ops, "read", (n: number): string => n.toFixed(1));
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
