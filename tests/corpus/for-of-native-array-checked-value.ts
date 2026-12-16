// for...of over a typed array held as a checked-dynamic value: the loop
// reads the live array, so pushes, truncation and element writes made
// through the typed reference during the loop show, as they do in Node.

function walk(source: any, typed: string[] | null): string[] {
  const seen: string[] = [];
  for (const item of source) {
    seen.push(String(item));
    if (typed !== null && item === "b") typed.push("pushed");
    if (typed !== null && item === "c") typed[typed.length - 1] = "rewritten";
  }
  return seen;
}

const letters: string[] = ["a", "b", "c"];
console.log(walk(letters, letters).join(","));
console.log(letters.join(","));

const numbers: number[] = [1, 2, 3, 4];
const held: any = numbers;
const sums: number[] = [];
let total = 0;
for (const value of held) {
  total += value;
  sums.push(total);
  if (value === 2) numbers.length = 3;
}
console.log(sums.join(","), numbers.length);

const empty: string[] = [];
console.log(walk(empty, null).length);

const nested: number[][] = [[1, 2], [3]];
const rows: any = nested;
const flat: number[] = [];
for (const row of rows) {
  for (const cell of row) flat.push(cell);
  if (flat.length === 2) nested.push([4, 5]);
}
console.log(flat.join(","));

let early = "";
for (const item of letters as any) {
  if (item === "b") break;
  early += item;
}
console.log(early, letters.length);
