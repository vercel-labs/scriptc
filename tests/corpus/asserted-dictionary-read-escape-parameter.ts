// A non-null asserted dictionary read passed to a typed number parameter: a
// present value reaches the callee as its number. A missing value is refused
// at run time — the native slot cannot hold the undefined Node passes
// through, and converting it to NaN would hand a validating callee a number
// (see tests/harness/asserted-dict-number-argument.test.ts).
const record = { a: 5 } as Record<string, number>;
function twice(x: number): number {
  return x * 2;
}
console.log(twice(record["a"]!));
