// Each object literal in the list takes the one arm of `{ pinned } | { updatedAt } | ...` whose
// fields it writes. The method reached through an interface, with a field that has no layout of
// its own, gives the literals a checker context that fits every arm by width.
type Order = { title?: "asc" | "desc"; pinned?: "asc" | "desc"; updatedAt?: "asc" | "desc" };
interface Notes {
  list(options: { since?: Date | Record<string, unknown>; orderBy?: Order | readonly Order[] }): string;
}

const notes: Notes = {
  list: (options) => JSON.stringify(options.orderBy),
};
console.log(notes.list({ orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }] }));
console.log(notes.list({ orderBy: [{ title: "asc" }, { pinned: "desc" }, { title: "desc" }] }));
console.log(notes.list({ orderBy: { updatedAt: "asc" } }));

// Another arm that holds the same keys, by name or by an index signature, leaves the choice to
// the value: `{ a: 1 }` is the second arm.
type Either = { a: string } | { a: number; b?: string };
const show = (value: Either) => JSON.stringify(value);
console.log(show({ a: 1 }), show({ a: "x" }), show({ a: 2, b: "y" }));
type Scores = { a: string } | { [name: string]: number };
const score = (value: Scores) => JSON.stringify(value);
console.log(score({ a: 1 }), score({ a: "x" }));
