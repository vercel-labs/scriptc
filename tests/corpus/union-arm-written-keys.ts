// An object literal headed for a union of records with no discriminant
// takes the arm whose field names are exactly the keys it writes, so a
// fresh entry checked against a wider all-optional layout still lands in
// its own arm and carries only the keys it wrote.
type SortOrder = "asc" | "desc";
type OrderBy = { title?: SortOrder } | { pinned?: SortOrder } | { updatedAt?: SortOrder };
type OrderByFields = { title?: SortOrder; pinned?: SortOrder; updatedAt?: SortOrder };

function describe(entry: OrderBy): string {
  return `${Object.keys(entry).join("+")}:${JSON.stringify(entry)}`;
}
function list(entries: OrderBy[]): string {
  return entries.map(describe).join(" | ");
}
function single(entry: OrderBy): string {
  return describe(entry);
}

// Checked against the wider all-optional record, each element still takes
// the arm its written keys name.
console.log(list([{ pinned: "desc" }, { updatedAt: "asc" }] satisfies OrderByFields[]));
console.log(single({ pinned: "desc" } as OrderByFields));

// The same layouts reach an annotated binding through the wider checker
// context: the initializer builds in the arm's layout, not the wider one.
const pinnedList: OrderBy[] = [{ pinned: "desc" }, { updatedAt: "asc" }] satisfies OrderByFields[];
console.log(list(pinnedList));
const pinnedOne: OrderBy = { pinned: "desc" } as OrderByFields;
console.log(single(pinnedOne));

// When the keys do not single out one arm, the value decides as before.
type ValueDecides = { a?: string } | { a?: number; b?: string };
function valueDecides(value: ValueDecides): string {
  return JSON.stringify(value);
}
console.log(valueDecides({ a: 1 }));

type Indexed = { a?: string } | { [name: string]: number };
function indexed(value: Indexed): string {
  return JSON.stringify(value);
}
console.log(indexed({ a: 1 }));
