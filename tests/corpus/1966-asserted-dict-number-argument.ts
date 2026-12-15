// A present numeric dictionary read passed to a number parameter keeps its
// number, and the arithmetic and standard-library uses of a possibly missing
// read still convert it the way Node's ToNumber does (undefined is NaN).
const table: { [k: number]: number } = { 0: 5, 1: 7, 2: 0 };
function typed(n: number): string {
  if (Number.isNaN(n)) return "NaN";
  return "number:" + n;
}
function double(n: number): number {
  return n * 2;
}
console.log(typed(table[0]!), typed(table[1]!));
console.log(double(table[2]!) + 1);
console.log(Number.isNaN(table[9]! + 1), table[9]! + 1);
console.log(Math.abs(table[9]!), Math.max(table[1]!, table[2]!));
const shown = String(table[9]!);
console.log(typeof shown + "/" + shown);
let total = 0;
for (let i = 0; i < 3; i++) total += table[i]!;
console.log(total);
