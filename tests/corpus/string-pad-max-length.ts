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

// The pending check must follow every emission, including where the call is
// not a statement of its own: an operand, a loop body, a template literal, a
// call argument, a conditional, a method chain, an object literal and an
// async frame all reach the surrounding catch, as they do under Node.
const HUGE = 2 ** 53;

function report(label: string, error: unknown): void {
  const e = error as Error;
  console.log(label, e.name, e.message);
}

try {
  console.log("top start", "a".padStart(1e300).length);
} catch (error) {
  report("top start", error);
}
try {
  console.log("top end", "a".padEnd(1e300).length);
} catch (error) {
  report("top end", error);
}

function padInFunction(width: number): string {
  return "a".padEnd(width);
}

try {
  console.log("function", padInFunction(1e300).length);
} catch (error) {
  report("function", error);
}

for (let i = 0; i < 3; i++) {
  try {
    console.log("loop", i, "a".padStart(1e300).length);
  } catch (error) {
    report("loop", error);
  }
}

try {
  console.log("expression", "a".padStart(1e300).length + 1);
} catch (error) {
  report("expression", error);
}
try {
  console.log("template", `x${"a".padEnd(1e300)}y`);
} catch (error) {
  report("template", error);
}
try {
  console.log("argument", String("a".padStart(HUGE)).length);
} catch (error) {
  report("argument", error);
}
try {
  console.log("conditional", "a".padEnd(1e300) ? "taken" : "empty");
} catch (error) {
  report("conditional", error);
}
try {
  console.log("chain", "a".padStart(1e300).toUpperCase().length);
} catch (error) {
  report("chain", error);
}
try {
  console.log("object", { value: "a".padEnd(1e300) }.value.length);
} catch (error) {
  report("object", error);
}

async function padAsync(width: number, atStart: boolean): Promise<string> {
  return atStart ? "a".padStart(width) : "a".padEnd(width);
}

try {
  console.log("async start", (await padAsync(HUGE, true)).length);
} catch (error) {
  report("async start", error);
}
try {
  console.log("async end", (await padAsync(HUGE, false)).length);
} catch (error) {
  report("async end", error);
}
