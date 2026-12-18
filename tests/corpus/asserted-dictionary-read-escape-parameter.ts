// A non-null asserted dictionary read passed to a typed parameter carries
// its undefined at run time; the callee computes NaN as Node does.
const raw: unknown = {};
const record = raw as Record<string, number>;
function twice(x: number): number {
  return x * 2;
}
console.log(twice(record["missing"]!));
