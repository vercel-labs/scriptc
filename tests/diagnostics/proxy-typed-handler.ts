// A handler already stored in typed record storage cannot be the native
// Proxy's untyped handler object: its traps expect typed arguments.
const counts = { hits: 1 };
const handler: { get(target: { hits: number }, key: string): number } = {
  get(target, key) {
    return key === "hits" ? target.hits * 2 : 0;
  },
};
const doubled = new Proxy(counts, handler);
console.log(doubled.hits);
