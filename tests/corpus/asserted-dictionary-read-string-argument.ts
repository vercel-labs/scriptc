// A non-null asserted dictionary read passed to a string parameter keeps
// compiling: the comparison string is a string slot, so the read's undefined
// arm converts there instead of the read being refused as a value of type
// 'string' inside String.prototype.localeCompare's lowering.
type Row = { line: number; cells: { [column: string]: string }; width: number };

const rows: Row[] = [
  { line: 1, cells: { name: "pear" }, width: 1 },
  { line: 2, cells: { name: "apple" }, width: 2 },
  { line: 3, cells: { name: "fig" }, width: 3 },
];

function compare(left: Row, right: Row): number {
  return left.cells["name"]!.localeCompare(right.cells["name"]!);
}

const sorted = [...rows].sort(compare).map((row) => row.line);
console.log("sorted", sorted.join(","));
console.log("compare", Math.sign(compare(rows[0]!, rows[1]!)));
console.log("equal", rows[1]!.cells["name"]!.localeCompare(rows[1]!.cells["name"]!));
