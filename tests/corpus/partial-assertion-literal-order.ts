// A partial `as` assertion keeps the literal's own key order: the view
// enumerates the keys the literal wrote, in the order it wrote them, even
// when the asserted type's values keep more than one order elsewhere.
interface Span {
  from: number;
  to: number;
  step: number;
}

function filled(): Span {
  const partial = { to: 3, from: 4 } as Span;
  partial.step = 1;
  return partial;
}

function ordinary(): Span {
  return { from: 1, to: 2, step: 5 };
}

console.log(Object.keys(filled()).join(","), JSON.stringify(filled()));
console.log(Object.keys(ordinary()).join(","), JSON.stringify(ordinary()));
