const table = new Map([["a", 1]]);
const items = new Set([1, 2]);
Object.defineProperty(Map.prototype, Symbol.asyncIterator, {
  configurable: true,
  writable: true,
  value: async function* () {
    yield ["hook", 9];
  },
});
Object.defineProperty(Set.prototype, Symbol.asyncIterator, {
  configurable: true,
  writable: true,
  value: async function* () {
    yield 7;
  },
});

let total = 0;
for (const [key, value] of table) total += value + key.length;
for (const value of items) total += value;
for (const entry of [...table]) total += entry[1];
console.log("sync", total, [...items].join(","), table.size, items.size);
