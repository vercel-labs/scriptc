// Number() over a union of scalar arms converts statically: strings run
// ECMAScript StringToNumber, null is +0, undefined is NaN, booleans are
// 1/0, and numbers pass through.
function number(value: string | number | boolean | null | undefined): number {
  return Number(value)
}
const values: (string | number | boolean | null | undefined)[] = [
  "",
  " 12 ",
  "0x10",
  "0b101",
  "0o17",
  "1e3",
  "-0",
  "Infinity",
  "abc",
  5,
  -3.5,
  true,
  false,
  null,
  undefined,
]
for (const value of values) console.log(JSON.stringify(value), number(value))

function optional(raw: string | undefined): number {
  return raw === undefined ? NaN : Number(raw)
}
console.log("optional", optional(undefined), optional("7"))
