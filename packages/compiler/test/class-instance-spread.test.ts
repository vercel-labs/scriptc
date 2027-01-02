import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function compileSource(source: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-class-spread-"));
  try {
    const entry = join(directory, "main.ts");
    writeFileSync(entry, source);
    return await compile(entry, {
      outDir: directory,
      outPath: join(directory, "program.ir"),
      outputKind: "ir",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function diagnostics(result: Awaited<ReturnType<typeof compileSource>>): string[] {
  return result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`);
}

test("a class instance spread into its inferred record compiles", async () => {
  const result = await compileSource(`
class Point { x = 1; y = 2; }
const point = new Point();
const copy = { ...point };
console.log(copy.x, copy.y);
`);
  expect(diagnostics(result)).toEqual([]);
});

test("an error spread completed by the literal's later fields compiles", async () => {
  const result = await compileSource(`
const err = new Error("boom");
const formatted = { ...err, name: err.name, message: err.message };
console.log(formatted.name, formatted.message);
`);
  expect(diagnostics(result)).toEqual([]);
});

test("a bare error spread keeps its refusal", async () => {
  const result = await compileSource(`
const err = new Error("boom");
const copy = { ...err };
console.log(copy);
`);
  expect(diagnostics(result)).toContainEqual(
    expect.stringMatching(/^SC1090: object spread of 'Error' sources/),
  );
});

test("a class spread cannot fill a required field it does not copy", async () => {
  const result = await compileSource(`
class A { x = 1; }
const a = new A();
const b = { ...a } as { x: number; z: string };
console.log(b.x, b.z);
`);
  expect(diagnostics(result)).toContainEqual(
    expect.stringMatching(/^SC1090: object spread of 'A' sources/),
  );
});

test("an instantiated generic class spreads its instantiated fields", async () => {
  const result = await compileSource(`
class Box<T> { value: T; constructor(value: T) { this.value = value; } }
const copy = { ...new Box(1) };
console.log(copy.value);
`);
  expect(diagnostics(result)).toEqual([]);
});

test("a field made non-enumerable refuses the spread that counted on it", async () => {
  const result = await compileSource(`
class A { x = 1; }
const a = new A();
Object.defineProperty(a, "x", { enumerable: false });
const b = { ...a };
console.log(b);
`);
  expect(diagnostics(result)).toContainEqual(
    expect.stringMatching(
      /^SC1090: object spread of 'A' sources where 'x' may not stay enumerable/,
    ),
  );
});

test("a field another contributor supplies survives a non-enumerable class field", async () => {
  const result = await compileSource(`
class A { x = 1; }
const a = new A();
Object.defineProperty(a, "x", { enumerable: false });
const b = { ...a, x: 2 };
console.log(b.x);
`);
  expect(diagnostics(result)).toEqual([]);
});

test("each instantiation of a generic spread judges its own class", async () => {
  const source = (enumerable: boolean) => `
class A { x = 1; }
class B { x = 2; }
const a = new A();
${enumerable ? "" : 'Object.defineProperty(a, "x", { enumerable: false });'}
function copyOf<T extends { x: number }>(value: T): void {
  const copy: { x: number; y: number } = { y: 0, ...value };
  console.log(copy.x);
}
copyOf(new B());
copyOf(a);
`;
  expect(diagnostics(await compileSource(source(true)))).toEqual([]);
  expect(diagnostics(await compileSource(source(false)))).toEqual([
    expect.stringMatching(
      /^SC1090: object spread of 'A' sources where 'x' may not stay enumerable/,
    ),
  ]);
});

test("an error subclass that declares message or stack keeps its refusal", async () => {
  const source = (field: string) => `
class E extends Error { ${field} }
const e = new E("boom");
const copy = { ...e, name: e.name, message: e.message };
console.log(copy.message);
`;
  expect(diagnostics(await compileSource(source('name = "E";')))).toEqual([]);
  for (const field of ['message = "override";', 'stack = "custom";'])
    expect(diagnostics(await compileSource(source(field)))).toContainEqual(
      expect.stringMatching(/^SC1090: object spread of 'E' sources/),
    );
});

test("Object.keys of an error compiles", async () => {
  const result = await compileSource(`
const err = new Error("boom");
console.log(Object.keys(err), Object.values(err), Object.entries(err));
`);
  expect(diagnostics(result)).toEqual([]);
});
