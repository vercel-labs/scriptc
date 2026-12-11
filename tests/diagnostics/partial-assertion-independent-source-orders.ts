// The partial assertion's literal shape tracks key orders of its own,
// because ordinary literals elsewhere build that shape in two orders. The
// hidden order slot the view answers is an index into the asserted type's
// table, not the source shape's, so the two spaces need not agree: the site
// keeps the named refusal rather than enumerating in the wrong order.
interface Triple {
  a: number;
  b: number;
  c: number;
}

function sourceValues(): { a: number; c: number }[] {
  const first = { a: 1, c: 2 };
  const second = { c: 3, a: 4 };
  return [first, second];
}

function targets(): Triple[] {
  const first: Triple = { a: 1, b: 2, c: 3 };
  const second: Triple = { a: 4, c: 5, b: 6 };
  return [first, second];
}

function filled(): Triple {
  const partial = { c: 8, a: 7 } as Triple;
  partial.b = 9;
  return partial;
}

console.log(
  Object.keys(filled()).join(","),
  sourceValues().map((value) => Object.keys(value).join(",")).join(" "),
  targets().map((value) => Object.keys(value).join(",")).join(" "),
);
