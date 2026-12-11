/* A local initialized from an index-signature Json field keeps the hidden
 * undefined arm in storage. tsc narrows the local at later uses after a
 * typeof guard that exits (throw, continue, break, return), so the use must
 * read the narrowed arm instead of the whole union. Under --strict the
 * unstripped union fell to the dynamic tier (SC6107 at `sum += size`). Both
 * the plain binding and the destructuring spelling must stay static and
 * print what Node prints. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const directory = mkdtempSync(join(tmpdir(), "scriptc-index-flow-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const source = `
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
function afterThrow(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") throw new Error("size");
    sum += size;
  }
  return sum;
}
function afterContinue(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") continue;
    sum += size;
  }
  return sum;
}
function afterBreak(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") break;
    sum += size;
  }
  return sum;
}
function afterReturn(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const { size } = item;
    if (typeof size !== "number") return sum;
    sum += size;
  }
  return sum;
}
const items = [{ size: 1 }, { size: "x" }, { size: 2.5 }];
console.log(afterContinue(items), afterBreak(items), afterReturn(items));
console.log(afterThrow([{ size: 1 }, { size: 2.5 }]));
`;

test("index-signature locals use the flow-narrowed type after exit guards", async () => {
  const entry = join(directory, "main.ts");
  const binary = join(directory, "app");
  writeFileSync(entry, source);
  const node = await execFileAsync(process.execPath, [entry], { encoding: "utf8" });
  const built = await execFileAsync(
    process.execPath,
    [cli, "build", entry, "--strict", "-o", binary],
    { cwd: directory, encoding: "utf8", maxBuffer: 1 << 24 },
  );
  expect(built.stderr).not.toContain("SC6107");
  const native = await execFileAsync(binary, [], { encoding: "utf8" });
  expect(native.stdout).toBe(node.stdout);
});
