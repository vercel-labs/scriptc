import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

// Int32 contracts: a public parameter converts a plain number with ToInt32
// (`| 0`) at the call, an object-type member converts on store, and
// `as Int32` is accepted on an integer literal. The conversion is the
// contract's semantics, so these programs print the `| 0` value where Node
// would pass the raw number; the test asserts the conversion, not Node.
const contract = `import type { Int32 } from "@scriptc/types";\n`;

// Inside the repository's cache directory, so `@scriptc/types` resolves
// from the repo's node_modules like the corpus programs' imports do.
const base = join(import.meta.dirname, "../..", "node_modules/.cache");
mkdirSync(base, { recursive: true });

async function build(source: string) {
  const outDir = mkdtempSync(join(base, "int32-boundaries-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  return { result, outDir };
}

async function run(source: string): Promise<string> {
  const { result } = await build(source);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return "";
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

const VALUES = `[2 ** 31, -1.5, NaN, -0, Infinity, -Infinity, 4294967297, -2147483649, 7]`;

test("a plain number passed to an Int32 parameter converts with ToInt32", async () => {
  const stdout = await run(`${contract}
function echo(n: Int32): number {
  let seen = n;
  if (seen === 12345) seen = 0;
  return seen;
}
const values = ${VALUES};
for (const v of values) console.log(echo(v), v | 0);
`);
  const lines = stdout.trim().split("\n");
  expect(lines).toHaveLength(9);
  for (const line of lines) {
    const [converted, explicit] = line.split(" ");
    expect(converted).toBe(explicit);
  }
});

test("an inlined Int32 parameter keeps the conversion", async () => {
  const stdout = await run(`${contract}
function echo(n: Int32): number {
  return n;
}
const values = ${VALUES};
for (const v of values) console.log(echo(v), v | 0);
`);
  const lines = stdout.trim().split("\n");
  expect(lines).toHaveLength(9);
  for (const line of lines) {
    const [converted, explicit] = line.split(" ");
    expect(converted).toBe(explicit);
  }
});

test("an Int32 object-type member converts every store", async () => {
  const stdout = await run(`${contract}
type Style = { id: Int32; name: string };
const style: Style = { id: 2 ** 31, name: "a" };
console.log(style.id, style.name);
style.id = 2.9;
console.log(style.id);
style.id = -0;
console.log(style.id);
`);
  expect(stdout).toBe("-2147483648 a\n2\n0\n");
});

test("out-of-range integer literals stored into an Int32 member convert", async () => {
  const stdout = await run(`${contract}
type Style = { id: Int32; name: string };
const a: Style = { id: 2147483648, name: "a" };
const b: Style = { id: 0xffffffff, name: "b" };
const c: Style = { id: 2147483647, name: "c" };
const d: Style = { id: 0x7fffffff, name: "d" };
const e: Style = { id: 0x80000000, name: "e" };
console.log(a.id, b.id, c.id, d.id, e.id);
`);
  expect(stdout).toBe("-2147483648 -1 2147483647 2147483647 -2147483648\n");
});

test("an Int32 member override after a spread converts", async () => {
  const stdout = await run(`${contract}
type Style = { id: Int32; name: string };
const base: Style = { id: 1, name: "a" };
const overridden: Style = { ...base, id: 2147483648 };
const copied: Style = { ...base };
console.log(overridden.id, overridden.name, copied.id, copied.name);
`);
  expect(stdout).toBe("-2147483648 a 1 a\n");
});

test("as Int32 is accepted on an integer literal", async () => {
  const stdout = await run(`${contract}
const a = 5 as Int32;
const b = -3 as Int32;
const c = (0x20) as Int32;
console.log(a, b, c);
`);
  expect(stdout).toBe("5 -3 32\n");
});

test("as Int32 on a literal outside the 32-bit range is refused", async () => {
  for (const literal of ["2147483648", "0xffffffff", "4294967296", "-2147483649"]) {
    const { result } = await build(`${contract}const a = ${literal} as Int32;\nconsole.log(a);\n`);
    expect(result.ok, literal).toBe(false);
    if (result.ok) continue;
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("SC7002");
  }
  const accepted = await run(`${contract}
console.log((2147483647 as Int32), (-2147483648 as Int32));
`);
  expect(accepted).toBe("2147483647 -2147483648\n");
});

test("as Int32 on a non-integer literal is refused", async () => {
  const { result } = await build(`${contract}const a = 1.5 as Int32;\nconsole.log(a);\n`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
  expect(codes).toContain("SC7002");
});

test("a value that is not a number is refused for an Int32 parameter", async () => {
  const { result } = await build(`${contract}
function echo(n: Int32): number {
  let seen = n;
  if (seen === 1) seen = 0;
  return seen;
}
console.log(echo("5" as any));
`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  // Either the contract check or the typed-call lowering refuses it; both
  // keep a non-number out of the parameter.
  expect(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === "SC7002" || diagnostic.code === "SC1090",
    ),
  ).toBe(true);
});

test("a module array containing -0 is not an int32 source", async () => {
  const { result } = await build(`${contract}
const m = [-0, 1];
let x: Int32 = Math.min(...m);
console.log(Object.is(x, -0), 1 / x);
`);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  // -0 is a distinct value Node keeps through Math.min; Int32 cannot
  // represent it, so the array is refused as a source instead of being
  // converted to 0.
  expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("SC7002");
});

test("a module array of int32s stays a Math.min/Math.max source", async () => {
  const stdout = await run(`${contract}
const m = [3, 5];
let lo: Int32 = Math.min(...m);
let hi: Int32 = Math.max(...m);
console.log(lo, hi);
`);
  expect(stdout).toBe("3 5\n");
});

test("an unsigned right shift is not a proven Int32 member value", async () => {
  const stdout = await run(`${contract}
type S = { id: Int32 };
const x = -1;
const a: S = { id: x >>> 0 };
const b: S = { id: x >>> 1 };
console.log(a.id, b.id);
`);
  // `-1 >>> 0` is 4294967295 in JavaScript; Int32 stores ToInt32, so the
  // member converts it (-1). `-1 >>> 1` is 2147483647, already an int32.
  expect(stdout).toBe("-1 2147483647\n");
});

test("a plain record keeps the unsigned shift's value", async () => {
  const stdout = await run(`
const x = -1;
const o = { id: x >>> 0 };
console.log(o.id);
`);
  expect(stdout).toBe("4294967295\n");
});
