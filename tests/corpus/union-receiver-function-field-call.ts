// A call through a function-valued field that every arm of a union of
// records declares (`options.generation ? options.generation() : -1`) reads
// the field and calls the value, as Node does — statically, not through the
// checked-dynamic union method dispatch. Differential vs Node.

type ItemsOptions = {
  items: () => readonly string[];
  generation?: () => number;
};

type EntriesOptions = {
  entries: () => readonly string[];
  generation?: () => number;
};

type Options = ItemsOptions | EntriesOptions;

function generationOf(options: Options): number {
  return options.generation ? options.generation() : -1;
}

function namesOf(options: Options): number {
  const list = "items" in options ? options.items() : options.entries();
  return list.length;
}

console.log(generationOf({ items: () => ["a"], generation: () => 3 }));
console.log(generationOf({ entries: () => ["a", "b"] }));
console.log(namesOf({ items: () => ["a", "b", "c"] }));
console.log(namesOf({ entries: () => [] }));

// The member read runs before the argument list: a call whose arguments
// would throw still throws only after the field was read.
let reads = 0;
type Counted = { next: () => number; other?: () => number } | { next: () => number; other?: () => number };
const counter: Counted = {
  next: () => {
    reads += 1;
    return reads;
  },
};
function use(value: Counted): number {
  return value.next ? value.next() : -1;
}
console.log(use(counter), use(counter), reads);

// The field is read from the value the receiver held at the call site.
const late: ItemsOptions = { items: () => [] };
function callLate(options: Options): number {
  return options.generation ? options.generation() : -1;
}
console.log(callLate(late));

// A field whose call signature declares a `this` parameter. `value.run()`
// calls the function with the record as its receiver in JavaScript, so a
// function that reads `this` sees the arm's own members. The static field
// call reads the function value and calls it with no receiver, so this shape
// keeps the checked union dispatch, which passes the boxed record.
interface Named {
  name: string;
  run?: (this: { name: string }) => string;
}
interface WithA extends Named {
  a: number;
}
interface WithB extends Named {
  b: number;
}
function label(value: WithA | WithB): string {
  return value.run ? value.run() : "?";
}
const withA: WithA = {
  name: "a",
  a: 1,
  run: function (this: { name: string }) {
    return this.name;
  },
};
const withB: WithB = {
  name: "b",
  b: 2,
  run: function (this: { name: string }) {
    return this.name.toUpperCase();
  },
};
console.log(label(withA), label(withB), label({ name: "c", a: 3 }));
