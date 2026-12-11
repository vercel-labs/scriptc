// Node 24's maximum string length is 0x1fffffe8 (2^29 - 24) UTF-16 units.
// repeat refuses a result past it with the catchable RangeError "Invalid
// string length" — including counts whose BYTE product wraps a 64-bit size
// (2^63 copies of "ab" wrap to zero bytes, which used to copy the source
// into a zero-capacity buffer). The two limit edges pin the exact last
// admitted length, and every case continues after the catch.
function attempt(label: string, build: () => string): void {
  try {
    const built = build();
    console.log(label, "ok", built.length);
  } catch (error) {
    const e = error as Error;
    console.log(label, e.name, e.message);
  }
}

attempt("repeat-wrap", () => "ab".repeat(2 ** 63));
attempt("repeat-wrap2", () => "ab".repeat(2 ** 62));
attempt("repeat-astral", () => "\u{1F600}".repeat(2 ** 40));
attempt("repeat-ok", () => "ab".repeat(3));
attempt("repeat-edge", () => "a".repeat(2 ** 29 - 24));
attempt("repeat-edge1", () => "a".repeat(2 ** 29 - 23));
attempt("repeat-count", () => "ab".repeat(-1));
attempt("repeat-infinity", () => "ab".repeat(Infinity));
console.log("after all attempts");
