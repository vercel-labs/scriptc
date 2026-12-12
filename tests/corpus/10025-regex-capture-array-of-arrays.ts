// A regex split inside a string[][]: the inner array's iteration reads the
// unmatched group as undefined, as Node does, even though the outer array's
// element type says a plain string array.
export {}

const rows: string[][] = ["b".split(/(a)?(b)/)]
for (const row of rows) {
  row.forEach((part) => console.log(part === undefined ? "undefined" : part.length))
}
