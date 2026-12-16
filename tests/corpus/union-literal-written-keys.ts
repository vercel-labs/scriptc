// A list of records headed for a union with no discriminant: the element's
// written keys pick its arm, and the keys the options type carries but the
// literal never writes stay out of the value.
type Order =
  | { title?: "asc" | "desc" }
  | { pinned?: "asc" | "desc" }
  | { updatedAt?: "asc" | "desc" };

interface Options {
  orderBy?: Order[];
  cursor?: Date | Record<string, unknown>;
}

function find(options: Options): string {
  return JSON.stringify(options);
}

console.log(find({ orderBy: [{ pinned: "desc" }, { updatedAt: "asc" }] }));
console.log(find({ orderBy: [{ title: "asc" }, { pinned: "desc", title: "desc" }] }));
console.log(find({ orderBy: [{ pinned: "desc" }], cursor: { fields: [] } }));

const single: Order = { pinned: "desc" };
console.log(JSON.stringify(single));

// A written value still decides between ambiguous layouts.
const counted: { a: string } | { a: number; b?: string } = { a: 1 };
console.log(JSON.stringify(counted));
const keyed: { a: string } | { [name: string]: number } = { a: 1 };
console.log(JSON.stringify(keyed));

// A field written as `undefined` is the key left out, as the union reads it.
type Summary =
  | { written: number; errors: string[]; ignored: number }
  | { written: number; ignored: number };
function summarize(errors: string[]): Summary {
  return { written: 1, errors: errors.length > 0 ? errors : undefined, ignored: 2 };
}
console.log(JSON.stringify(summarize([])), JSON.stringify(summarize(["e1"])));
