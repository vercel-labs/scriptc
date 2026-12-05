// parseInt over a slice parses the UTF-16 range in place; these are the
// boundary shapes the range mapper must agree with String#slice/#substring.

function p(text: string, start: number, end?: number, radix = 10): string {
  const piece = end === undefined ? text.slice(start) : text.slice(start, end);
  return piece + "=" + parseInt(piece, radix);
}

function q(text: string, start: number, end?: number, radix = 10): string {
  const piece = end === undefined ? text.substring(start) : text.substring(start, end);
  return piece + "=" + parseInt(piece, radix);
}

console.log(parseInt("123,456".slice(0, 3), 10));
console.log(parseInt("123,456".slice(4), 10));
console.log(parseInt(" 42 ".slice(1, 4), 10));
console.log(parseInt("12é34".slice(0, 2), 10));
console.log(parseInt("12é34".slice(2, 3), 10));
console.log(parseInt("12é34".slice(3), 10));
console.log(parseInt("\u{1f600}12".slice(2), 10));
console.log(parseInt("0x1f".slice(2), 16));
console.log(parseInt("0x1f".slice(0), 0));
console.log(parseInt("abc".slice(-2), 10));
console.log(parseInt("abc".slice(1.9, 2.9), 10));
console.log(parseInt("abc".substring(2, 0), 10));
console.log(parseInt("", 10));
console.log(p("value=99", 6));
console.log(q("value=99", 0, 5));

// A substring range that splits an astral pair still follows substring's
// clamp-and-swap bounds; the fallback must not take slice semantics.
const astral = "1\u{1f600}2";
console.log(parseInt(astral.substring(-1, 2), 10));
console.log(parseInt(astral.substring(2, 0), 10));
console.log(parseInt(astral.substring(-5, 2), 10));
console.log(parseInt(astral.substring(3, 1), 10));
console.log(parseInt(astral.slice(-1, 2), 10));
