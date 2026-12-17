// A union written into a field of the arm an assertion or a satisfies
// target names keeps the conversions the wider layout allowed: a union
// value, a fresh record that fits one arm of the field union, and a
// discriminant-routed union convert as they do on the wider layout.
type Inner = { a: number } | { b: string };
type Entry = { v?: Inner } | { note?: string };
type EntryWide = { v?: Inner };

function describe(entry: Entry): string {
  return `${Object.keys(entry).join("+")}:${JSON.stringify(entry)}`;
}
function pickInner(useA: boolean): Inner {
  return useA ? { a: 1 } : { b: "x" };
}

// A union value converts into the field of the arm the keys name.
console.log(describe({ v: pickInner(true) } as EntryWide));
console.log(describe({ v: pickInner(false) } satisfies EntryWide));

// A fresh record that fits exactly one arm of the field union still lands
// in that arm when the wider operand names the key it is written under.
const one: Entry = { v: { a: 2 } } as EntryWide;
console.log(describe(one));

// A discriminant routes the value at the property, not only as a whole.
type Leaf = { kind: "num"; n: number } | { kind: "txt"; s: number };
type Holder = { leaf?: Leaf } | { other?: number };
type HolderWide = { leaf?: Leaf };

function holder(value: Holder): string {
  return JSON.stringify(value);
}
function pickLeaf(useNum: boolean): Leaf {
  return useNum ? { kind: "num", n: 1 } : { kind: "txt", s: 2 };
}
console.log(holder({ leaf: pickLeaf(false) } as HolderWide));
console.log(holder({ leaf: pickLeaf(true) } satisfies HolderWide));
console.log(holder({ leaf: { kind: "txt", s: 3 } } as HolderWide));

// The keys the literal writes still pick its arm when the wider layout
// names more keys than it writes.
type Counted = { count?: number } | { total?: number };
type CountedWide = { count?: number; total?: number };

function counted(value: Counted): string {
  return JSON.stringify(value);
}
console.log(counted({ count: 3 } as CountedWide));
console.log(counted({ total: 4 } satisfies CountedWide));

// The assertion, not the arm's layout, converts a value that only the
// asserted field type admits. A union value under a key whose asserted field
// type is one record of that union keeps the asserted layout, so the
// assertion's checked conversion still converts it.
type Rec = { a: number };
type MaybeRec = { a: number } | { b: string };
type RecEntry = { rec?: Rec } | { note?: string };
type RecEntryWide = { rec?: Rec };

function maybeRec(useA: boolean): MaybeRec {
  return useA ? { a: 6 } : { b: "r" };
}
function takeRec(entry: RecEntry): string {
  return JSON.stringify(entry);
}
console.log(takeRec({ rec: maybeRec(true) } as RecEntryWide));
