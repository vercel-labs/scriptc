// An annotated dictionary local carries the index value type, not a checked
// dynamic boundary: a non-null asserted read of a missing key still answers
// undefined at run time, so typeof, String and arithmetic observe it as Node
// does.
const record: Record<string, number> = { a: 1 };
const value = record["missing"]!;
console.log(typeof value, String(value), value + 1);
