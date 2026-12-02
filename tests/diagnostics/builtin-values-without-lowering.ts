// Builtins without a lowered value refuse at compile time in TypeScript,
// including as object literal members.
function take(x: unknown): unknown {
  return x;
}

const inferred = { json: JSON };
const loose: any = { escape: escape };
const escaped: Record<string, unknown> = { unescape };
const list: any[] = [Array, parseInt];
console.log(inferred, loose, escaped, list, take(process));
