const table = new Map<string, number>([["a", 1]]);
const items = new Set<number>([1]);
const numbers: number[] = [1];

(Map.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncIterator] = async function* (): AsyncGenerator<[string, number]> {
  yield ["b", 2];
};
(Set.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncIterator] = async function* (): AsyncGenerator<number> {
  yield 9;
};
Object.defineProperty(Array.prototype, Symbol.asyncIterator, {
  configurable: true,
  writable: true,
  value: async function* (): AsyncGenerator<number> {
    yield 4;
  },
});

async function run(): Promise<void> {
  let total = 0;
  for await (const [, value] of table) total += value;
  for await (const value of items) total += value;
  for await (const value of numbers) total += value;
  console.log(total);
}

void run();
export {};
