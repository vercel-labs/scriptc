// Node 24 caps a string at 0x1fffffe8 (2^29 - 24) UTF-16 code units. A
// repeat() past the cap throws the catchable RangeError "Invalid string
// length"; a count whose product still fits builds. Node is the oracle for
// every line, including each message.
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

for (const size of [1, 2, 1024, 65536]) {
  const receiver = "a".repeat(size);
  show(`size ${size} count 2**28`, () => receiver.repeat(2 ** 28));
  show(`size ${size} count 2**53`, () => receiver.repeat(2 ** 53));
  show(`size ${size} count 2**54/size`, () => receiver.repeat(2 ** 54 / size));
  show(`size ${size} count MAX_SAFE`, () => receiver.repeat(Number.MAX_SAFE_INTEGER));
  show(`size ${size} count at cap`, () => receiver.repeat(Math.floor(MAX_UNITS / size) + 1));
}

// A receiver's UTF-16 length, not its byte length, decides the limit.
show("astral count 2**28", () => "😀".repeat(2 ** 28));
show("astral count at cap", () => "😀".repeat(MAX_UNITS / 2 + 1));
show("accented count at cap", () => "é".repeat(MAX_UNITS + 1));

show("normal three", () => "ab".repeat(3));
show("normal one", () => "ab".repeat(1));
show("normal empty", () => "".repeat(2 ** 53));
show("normal zero", () => "ab".repeat(0));
