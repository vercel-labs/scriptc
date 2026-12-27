// A non-null asserted dictionary read bound to a local keeps its possible
// undefined: the numeric uses that follow compute NaN as Node does.
const raw: unknown = {};
const record = raw as Record<string, number>;
const value = record["missing"]!;
console.log(value + 1);
console.log(value * 2);
