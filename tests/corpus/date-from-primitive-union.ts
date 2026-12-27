// `new Date(v)` over a Date | number | string union constructs per arm:
// a Date copies its time value, a string parses, a number is TimeClip'd.
// The argument is evaluated once.
type DateInput = Date | number | string;
function toDate(value: DateInput): Date { return new Date(value); }
let calls = 0;
function once(value: DateInput): DateInput { calls++; return value; }
const values: DateInput[] = [0, 1700000000000, "2020-01-02T03:04:05Z", "not a date", NaN, new Date(1234)];
for (const value of values) {
  const date = toDate(once(value));
  console.log(Number.isNaN(date.getTime()) ? "NaN" : date.getTime(), calls);
}
console.log(new Date(once("1999-12-31T23:59:59Z")).getTime(), calls);
