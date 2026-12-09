/* A non-null asserted numeric dictionary read passed to a function's number
 * parameter. Node performs no coercion at the call: a missing key reaches
 * the callee as undefined, so the callee's own checks (Number.isNaN, a
 * string conversion, typeof) observe the absence. A native number parameter
 * cannot hold undefined, and converting it to NaN would hand a validating
 * callee a number that passes — the read is refused at the slot instead
 * (v0.5.2's behaviour), and a present key still arrives as its number. */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const cacheDir = join(
  repoRoot,
  "node_modules/.cache/scriptc-tests/asserted-dict-number-argument",
  sanitize ? "san" : "plain",
);

async function runSource(name: string, source: string): Promise<string> {
  const outDir = join(cacheDir, name);
  mkdirSync(outDir, { recursive: true });
  const sourcePath = join(outDir, "main.ts");
  writeFileSync(sourcePath, source);
  const result = await compile(sourcePath, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    sanitize,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const run = await execFileAsync(result.binaryPath, [], { timeout: 30_000 });
  return run.stdout.trim();
}

const missing = `const table: { [k: number]: number } = {};
function validated(n: number): string {
  return Number.isNaN(n) ? "NaN" : "number:" + n;
}
try {
  console.log(validated(table[0]!));
} catch (error) {
  console.log("refused " + (error as { name?: string }).name);
}
`;

test("a missing asserted dictionary read is refused at a number parameter", async () => {
  expect(await runSource("missing", missing)).toBe("refused TypeError");
}, 120_000);

test("a missing asserted Map entry is refused at a number parameter", async () => {
  const source = `const entries = new Map<string, number>();
function read(key: string): number {
  return entries.get(key)!;
}
entries.set("a", 3);
console.log(read("a"));
try {
  console.log(read("b"));
} catch (error) {
  console.log("refused " + (error as { name?: string }).name);
}
`;
  expect(await runSource("map", source)).toBe("3\nrefused TypeError");
}, 120_000);

test("an alias of a program function still observes the missing value", async () => {
  const source = `const table: { [k: number]: number } = {};
const twice = (x: number): number => x * 2;
try {
  console.log(twice(table[0]!));
} catch (error) {
  console.log("refused " + (error as { name?: string }).name);
}
`;
  expect(await runSource("program-alias", source)).toBe("refused TypeError");
}, 120_000);

test("a present asserted dictionary read still reaches the parameter as a number", async () => {
  const source = `const table: { [k: number]: number } = { 0: 5 };
function validated(n: number): string {
  return Number.isNaN(n) ? "NaN" : "number:" + n;
}
console.log(validated(table[0]!));
`;
  expect(await runSource("present", source)).toBe("number:5");
}, 120_000);
