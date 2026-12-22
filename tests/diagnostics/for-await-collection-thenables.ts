async function run(): Promise<void> {
  const pending = new Set<Promise<number>>([Promise.resolve(1)]);
  for await (const value of pending) console.log(value);
  const table = new Map<string, Promise<number>>([["a", Promise.resolve(2)]]);
  for await (const value of table.values()) console.log(value);
  const unknownValues = new Set<unknown>([1]);
  for await (const value of unknownValues) console.log(value);
  const numbers = new Set([1, 2]);
  let total = 0;
  for await (const value of numbers) total += value;
  console.log(total);
}

void run();
