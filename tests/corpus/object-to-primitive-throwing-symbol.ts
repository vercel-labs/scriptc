class ThrowingPrimitive {
  [Symbol.toPrimitive](hint: string): string {
    if (hint === "number") throw new Error("boom-number");
    throw new Error(`boom-${hint}`);
  }
}
const throwing = new ThrowingPrimitive();
const attempts: Record<string, () => unknown> = {
  number: () => Number(throwing),
  unary: () => +throwing,
  concat: () => throwing + "",
  loose: () => (throwing as unknown) == 1,
  string: () => String(throwing),
};
for (const label of Object.keys(attempts)) {
  try {
    console.log(label, attempts[label]!());
  } catch (error) {
    console.log(`${label} threw`, (error as Error).message);
  }
}
