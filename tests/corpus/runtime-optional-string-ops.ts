// Runtime-optional strings (a RegExp capture, an unchecked index read) in
// numeric and relational uses: an absent value converts to NaN and every
// relational comparison with it is false; a present value keeps its
// string's own behaviour.
function capture(m: RegExpMatchArray): number { return +m[1]; }
const xs = ["12", "", "0x10", " 1 ", "abc"];
function at(i: number): string | undefined { return xs[i]; }
for (let i = 0; i < 6; i++) {
  const s = at(i);
  if (s !== undefined) {
    console.log(i, s, s >= "0" && s <= "9", +s);
  } else {
    console.log(i, "absent");
  }
}
for (const text of ["12", "x", " 7 ", ""]) {
  const m = text.match(/^(\d+)$/);
  if (m) console.log(text, capture(m));
  else console.log(text, "nomatch");
}
