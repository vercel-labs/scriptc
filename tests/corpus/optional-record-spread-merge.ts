// A record that may be absent, spread into an index-signature record: the
// nullish source spreads nothing, a present one copies its declared fields in
// its own order, and a later contributor overwrites a key where it stands.
type Row = { id: number; score: number; note?: string };
type Entry = { [key: string]: number | string };

function merge(row: Row | undefined, extra: Entry): Entry {
  return { ...row, ...extra };
}

const rows: Row[] = [
  { id: 1, score: 10 },
  { id: 2, score: 20, note: "marked" },
];

function report(merged: Entry): void {
  console.log(Object.keys(merged).join(","), JSON.stringify(merged), merged["id"]);
}

report(merge(rows.find((r) => r.id === 9), { tag: "t" }));
report(merge(rows.find((r) => r.id === 1), { tag: "t" }));
report(merge(rows.find((r) => r.id === 2), { tag: "t" }));

// The record side last: its keys overwrite the earlier contributor's where
// they already stand, and its own order follows the others.
const recordFirst = { tag: "t", id: 7 };
report({ ...recordFirst, ...rows.find((r) => r.id === 2) });
report({ ...recordFirst, ...rows.find((r) => r.id === 9) });

// An explicit property after the spread, and a source given as a parameter.
function withExplicit(row: Row | undefined): Entry {
  return { ...row, tag: "own", score: 99 };
}
report(withExplicit(rows.find((r) => r.id === 1)));
report(withExplicit(rows.find((r) => r.id === 8)));

// The absent source evaluates once and contributes nothing at all.
let calls = 0;
function maybeRow(present: boolean): Row | undefined {
  calls++;
  return present ? { id: 3, score: 30 } : undefined;
}
report({ ...maybeRow(true), seen: calls });
report({ ...maybeRow(false), seen: calls });

// A source shape built from a value JavaScript parsed: its own keys, in the
// order the value holds them, are what the copy writes.
const parsed = JSON.parse('{"id": 5, "score": 50}') as Row;
report({ ...parsed, tag: "parsed" });
