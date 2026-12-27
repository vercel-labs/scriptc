// `...(items && { items })` where `items` is an optional value that is not a
// record (`number[] | undefined`): every arm of the condition but undefined is
// a reference, which is always truthy, so the `&&` yields the record or
// nothing at all. The leaf contributes only the keys it writes; the enclosing
// literal's other required fields (`tag` here) come from its own properties,
// wherever the spread sits in source order.
function record(o: { tag: string; items?: number[] }) {
  console.log(Object.keys(o).join(","), JSON.stringify(o));
}

function emit(items?: number[]) {
  record({ tag: "demo", ...(items && { items }) });
  record({ ...(items && { items }), tag: "demo" });
}

emit();
emit([]);
emit([1, 2]);

// The same rule for the other reference-typed conditions whose only falsy arm
// is undefined: a Map, an array of records and a Date.
function refs(map?: Map<string, number>, list?: { n: number }[], when?: Date) {
  record({ tag: "map", ...(map && { items: [...map.values()] }) });
  record({ tag: "list", ...(list && { items: list.map((entry) => entry.n) }) });
  record({ tag: "date", ...(when && { items: [when.getTime()] }) });
}

refs();
refs(new Map([["a", 1]]), [{ n: 2 }, { n: 3 }], new Date(0));

// The conditional spelling of the same omission.
function asked(items?: number[]) {
  record({ tag: "asked", ...(items ? { items } : {}) });
}

asked();
asked([]);
asked([4]);

// A conditional spread that OVERWRITES a field of a target which requires it:
// the carrier supplies every required field the context names, so it is built
// against the right layout and keeps the ordinary record copy. The stored
// values are a plain record and an accessor record, which that copy carries
// and a checked-dynamic fallback cannot.
function overwrite(cond?: number[]) {
  const plain = { n: 1 };
  const accessor = { get n() { return 4; } };
  const copied = { k: plain, ...(cond && { k: plain }) };
  const kept = { k: accessor, ...(cond && { k: accessor }) };
  console.log(copied.k.n, kept.k.n, Object.keys(copied).join(","), Object.keys(kept).join(","));
}

overwrite();
overwrite([1]);

// The same overwrite where the CARRIER supplies a required METHOD, and where
// the target also requires an `unknown` sibling the spanning literal never
// repeats: a method is a written key like any other, and a required `unknown`
// slot may be left out of a literal, so both keep the record copy.
function methodCarrier(cond?: number[]) {
  const accessor = { get n() { return 4; } };
  const initial = { k: accessor, n() { return 2; } };
  const out: typeof initial = { ...initial, ...(cond && { k: accessor, n() { return 7; } }) };
  console.log(out.k.n, out.n(), Object.keys(out).join(","));
}

function unknownSibling(cond?: number[]) {
  const initial = { get n() { return 4; } };
  const next = { get n() { return 7; } };
  const out: { marker: unknown; k: typeof initial } = {
    marker: 1,
    k: initial,
    ...(cond && { k: next }),
  };
  console.log(out.marker, out.k.n, Object.keys(out).join(","));
}

methodCarrier();
methodCarrier([]);
unknownSibling();
unknownSibling([1]);

// A carrier that also writes a key its context lacks (`extra`): the carrier
// builds at its OWN shape, so the context's `tag` never reaches it and the
// ordinary copy keeps the spread. The `satisfies` target is what lets the
// extra key through.
function extraKey(cond?: number[]) {
  const initial = { get n() { return 4; } };
  const next = { get n() { return 7; } };
  const out = { tag: "a", k: initial, ...(cond && { k: next, extra: 1 }) } satisfies {
    tag: string;
    k: typeof initial;
  };
  console.log(out.k.n, out.extra, Object.keys(out).join(","));
}

extraKey();
extraKey([]);
