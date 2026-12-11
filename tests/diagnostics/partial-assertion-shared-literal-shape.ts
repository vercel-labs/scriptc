// The partial literal's interned shape is shared with an ordinary literal,
// whose construction would leave the hidden order slot uninitialized: a
// shape cannot take the slot for some of its literals only, so the assertion
// keeps the named refusal.
interface Span {
  from: number;
  to: number;
  step: number;
}

function ordered(): Span[] {
  const forward: Span = { from: 1, to: 2, step: 3 };
  const backward: Span = { to: 4, from: 5, step: 6 };
  return [forward, backward];
}

const plain = { from: 1, to: 2 };

function filled(): Span {
  const partial = { from: 7, to: 8 } as Span;
  partial.step = 9;
  return partial;
}

console.log(plain.from, ordered().map((s) => Object.keys(s).join(",")).join(" "), filled().step);
