// A regex result passed as an array parameter keeps its non-participating
// capture groups' undefined: reads through the parameter take the checked
// path and throw Node's TypeError (or bind undefined) instead of aborting.
function at(parts: string[], index: number): number {
  try {
    return parts[index].length;
  } catch (error) {
    console.log("threw", (error as Error).message);
    return -1;
  }
}

function iterate(parts: readonly string[]): void {
  for (const part of parts) console.log("value", String(part));
}

function twice(parts: string[]): void {
  iterate(parts);
}

const m = /(a)?(b)/.exec("b")!;
console.log(at(m, 0), at(m, 1), at(m, 2));
twice(m);
