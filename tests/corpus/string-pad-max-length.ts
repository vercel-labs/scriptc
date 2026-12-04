// A padStart/padEnd target past Node's maximum string length (0x1fffffe8
// UTF-16 code units) throws the catchable RangeError "Invalid string
// length" instead of an uncatchable out-of-memory abort. Node is the oracle
// for every line, including each message.
const MAX_UNITS = 0x1fffffe8;

function show(label: string, build: () => string): void {
  try {
    const built = build();
    console.log(label, "built", built.length);
  } catch (error) {
    const e = error as Error;
    console.log(label, e.name, e.message);
  }
}

for (const width of [2 ** 30, 2 ** 53, 1e300, Infinity]) {
  show(`padStart ${width}`, () => "a".padStart(width));
  show(`padEnd ${width}`, () => "a".padEnd(width));
}

show("padStart at cap", () => "a".padStart(MAX_UNITS + 1));
show("padEnd at cap", () => "a".padEnd(MAX_UNITS + 1));
show("padStart 2**29", () => "a".padStart(2 ** 29));
show("padEnd 2**29", () => "a".padEnd(2 ** 29));

show("huge empty fill", () => "a".padStart(2 ** 53, ""));

show("normal start", () => "abc".padStart(6, "-"));
show("normal end", () => "abc".padEnd(6, "xy"));
show("normal astral", () => "abc".padEnd(8, "😀"));
show("normal truncation", () => "abc".padStart(4, "😀"));
show("normal empty fill", () => "abc".padStart(10, ""));
show("normal under", () => "abcdef".padStart(3, "-"));
show("normal default", () => "ab".padEnd(5));
