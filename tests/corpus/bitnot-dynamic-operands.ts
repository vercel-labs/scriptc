// `~` over checked-dynamic values: ToInt32 of a number (truncation toward
// zero, then the complement), the numeric strings and objects with a valueOf
// that ToNumber reads, a BigInt's own complement, and undefined, null and
// booleans as ToInt32 of their numbers. A throwing valueOf, a Symbol and a
// BigInt mixed with a number report the same TypeError Node does.

function label(value: any): string {
  if (typeof value === "bigint") return `${String(value)}n`;
  if (typeof value === "object" && value !== null) return (value as { tag?: string }).tag ?? "object";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

function show(value: any): string {
  try {
    const result: any = ~value;
    return `${typeof result} ${String(result)}`;
  } catch (error) {
    const thrown = error as Error;
    return `${thrown.name}: ${thrown.message}`;
  }
}

const values: any[] = [
  0,
  -0,
  1,
  -1,
  5,
  -5,
  3.7,
  -3.7,
  0.5,
  -0.5,
  2147483647,
  -2147483648,
  2147483648,
  -2147483649,
  4294967296,
  9007199254740991,
  1e21,
  -1e21,
  0 / 0,
  1 / 0,
  -1 / 0,
  "12",
  "-3.9",
  "",
  " ",
  " 0x10 ",
  "abc",
  "1e3",
  5n,
  -1n,
  0n,
  { tag: "valueOf 41", valueOf: () => 41 },
  { tag: "valueOf 7n", valueOf: () => 7n },
  { tag: "valueOf -2.9", valueOf: () => -2.9 },
  { tag: "valueOf '6'", valueOf: () => "6" },
  { tag: "toString 9", toString: () => "9" },
  {
    tag: "valueOf throws",
    valueOf: () => {
      throw new TypeError("complement refused");
    },
  },
  undefined,
  null,
  true,
  false,
  Symbol("s"),
];

for (const value of values) console.log(label(value), "=>", show(value));

// A loop carries the untyped accumulator across iterations, which is where the
// inline fast path lives.
let acc: any = 3;
for (let i = 0; i < 6; i++) acc = ~acc;
console.log("loop", acc, typeof acc);

// `~~value` is the truncation idiom: two complements in one expression.
let truncated: any = 3.7;
const text: any = "8.9";
const big: any = 123n;
console.log("double", ~~truncated, typeof ~~truncated, ~~text, ~~big);
