// A method of the callback table replaces its builtin property through
// `this`. The object-binding scan sees only reads of the binding, so the
// scan must also open the object when a member that receives it as `this`
// mentions `this`: otherwise the property keeps resolving to the numeric
// builtin and the missing asserted dictionary read becomes NaN.
const table: { [k: number]: number } = {};
const ops = {
  read: Math.abs as unknown as (n: number) => string,
  replace() {
    this.read = (n: number): string => n.toFixed(1);
  },
};
ops.replace();
try {
  console.log(ops.read(table[0]!));
} catch (error) {
  console.log("caught " + (error as Error).name);
}
