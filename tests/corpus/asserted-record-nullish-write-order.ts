// A member write through an assertion to any whose receiver may be nullish
// evaluates the right-hand side first, as Node does: the value's side
// effects run and its exception wins over the write's own TypeError.
type Bag = { name: string };

function rhs(log: string[]): number {
  log.push("rhs");
  return 1;
}

function write(value: Bag | undefined, log: string[]): void {
  (value as any).extra = rhs(log);
}

function writeThrowing(value: Bag | undefined): void {
  (value as any).extra = (() => {
    throw new RangeError("rhs boom");
  })();
}

const log: string[] = [];
try {
  write(undefined, log);
} catch (error) {
  console.log((error as Error).name + ": " + (error as Error).message);
}
console.log("log:", log.join(","));

try {
  writeThrowing(undefined);
} catch (error) {
  console.log((error as Error).name + ": " + (error as Error).message);
}
