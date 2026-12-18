// Two partial assertions of the same asserted type share an interned literal
// shape but write their keys in different orders. The value a view keeps is
// the literal's object, whose order the source shape's declared order cannot
// answer for the second literal, so both sites keep the named refusal.
interface Span {
  from: number;
  to: number;
  step: number;
}

function forward(): Span {
  const partial = { from: 1, to: 2 } as Span;
  partial.step = 3;
  return partial;
}

function backward(): Span {
  const partial = { to: 4, from: 5 } as Span;
  partial.step = 6;
  return partial;
}

console.log(Object.keys(forward()).join(","), JSON.stringify(backward()));
