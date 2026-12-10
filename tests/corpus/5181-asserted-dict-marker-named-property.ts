// A callback table property spelled like one of the scan's own markers,
// called through a literal element access. Element accesses must resolve
// through the receiver's type to the property's declaration and the scan
// status, never through a marker string: otherwise the property keeps
// resolving to the builtin it first held and the missing asserted dictionary
// read becomes NaN instead of refusing. The name is just a name.
const table: { [k: number]: number } = {};
const ops = { "unknown-key-write": Math.abs as unknown as (n: number) => string };
ops["unknown-key-write"] = (n: number): string => n.toFixed(1);
try {
  console.log(ops["unknown-key-write"](table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
