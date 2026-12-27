async function sumSet(source: Set<number>): Promise<number> {
  let total = 0;
  for await (const value of source) total += value;
  return total;
}

async function run(): Promise<void> {
  const numbers = new Set([1, 2, 3]);
  console.log("set", await sumSet(numbers));
  let total = 0;
  for await (const value of numbers.values()) total += value * 10;
  console.log("values", total);
  total = 0;
  for await (const [first, second] of numbers.entries()) total += first === second ? 1 : 0;
  console.log("entries", total);
  const table = new Map<string, number>([
    ["a", 1],
    ["b", 2],
  ]);
  total = 0;
  for await (const [key, value] of table) {
    total += value;
    console.log("entry", key);
  }
  for await (const key of table.keys()) total += key.length;
  console.log("keys", total);
  for await (const value of table.values()) total += value;
  console.log("mapValues", total);
  const chars: string[] = [];
  for await (const char of "a\u{1F600}b") chars.push(char);
  console.log("string", chars.length, chars.join("|"));
  const growing = new Set([1, 2]);
  total = 0;
  for await (const value of growing) {
    if (value === 1) growing.add(4);
    total += value;
  }
  console.log("live", total, [...growing].join(","));
  total = 0;
  for await (const value of numbers) {
    total += value;
    if (value === 2) break;
  }
  console.log("break", total);
  const rows = new Set([{ name: "first" }, { name: "second" }]);
  for await (const row of rows) console.log("row", row.name);
  const pairs = new Map([["x", 1]]);
  let joined = "";
  for await (const letter of new Set(["p", "q"])) {
    for await (const value of pairs.values()) joined += `${letter}${value}`;
  }
  console.log("nested", joined);
  async function* repeat(source: Set<number>): AsyncGenerator<number, void, void> {
    for await (const value of source) yield value * 2;
  }
  total = 0;
  for await (const value of repeat(numbers)) total += value;
  console.log("generator", total);
  const empty = new Map<string, number>();
  total = 0;
  for await (const [, value] of empty) total += value;
  console.log("empty", total, [...empty.keys()].length);
}

void run();
