// Node 24's maximum string length is 0x1fffffe8 (2^29 - 24) UTF-16 units.
// padStart and padEnd refuse a target past it with the catchable RangeError
// "Invalid string length" instead of aborting the process. Every case
// continues after the catch: a call whose pending exception the compiler
// does not test would let the error escape the try, and the "after catch"
// line would never print. The two limit edges pin the exact last admitted
// length.
function attempt(label: string, build: () => string): void {
  try {
    const built = build();
    console.log(label, "ok", built.length);
  } catch (error) {
    const e = error as Error;
    console.log(label, e.name, e.message);
  }
}

attempt("pad-start-31", () => "x".padStart(2 ** 31));
attempt("pad-end-53", () => "x".padEnd(2 ** 53));
attempt("pad-start-astral", () => "x".padStart(2 ** 40, "\u{1F600}"));
attempt("pad-ok", () => "x".padStart(5, "ab"));
attempt("pad-edge", () => "x".padStart(2 ** 29 - 24, "a"));
attempt("pad-edge1", () => "x".padStart(2 ** 29 - 23, "a"));
attempt("pad-end-ok", () => "y".padEnd(4, "ab"));

try {
  const padded = "x".padStart(2 ** 31);
  console.log("caught", "no throw", padded.length);
} catch (error) {
  console.log("caught", (error as Error).name, (error as Error).message);
}
console.log("after catch");
