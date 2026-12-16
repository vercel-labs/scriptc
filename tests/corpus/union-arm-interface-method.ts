// A method reached through an interface, whose options hold a field with no
// layout of its own, builds its argument from the literal's own type: each
// list element takes the arm of `{ pinned } | { updatedAt }` whose keys it
// writes, though its context is the one record with every key optional.
type Order = { title?: "asc" | "desc"; pinned?: "asc" | "desc"; updatedAt?: "asc" | "desc" };
interface Notes {
  list(options: {
    since?: Date | Record<string, unknown>;
    orderBy?: Order | readonly Order[];
  }): string;
}

const notes: Notes = {
  list: (options) => JSON.stringify(options.orderBy),
};
console.log(notes.list({ orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }] }));
console.log(notes.list({ orderBy: [{ title: "asc" }, { pinned: "desc" }, { title: "desc" }] }));
console.log(notes.list({ orderBy: { updatedAt: "asc" } }));
console.log(notes.list({ since: new Date(0), orderBy: [{ pinned: "asc" }] }));
