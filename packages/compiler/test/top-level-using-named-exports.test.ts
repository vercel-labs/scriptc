import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import { takeValueExportSpecifierReads } from "../src/frontend/lowering/lower-stmts.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-using-named-exports-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const RESOURCE = `class Res {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
    console.log("acquire " + name);
  }
  [Symbol.dispose](): void {
    console.log("dispose " + this.name);
  }
}
`;

/** `bindings` top-level `using` declarations, the first `specifiers` of them
 * exported by value under other names in one clause. */
function program(bindings: number, specifiers: number): string {
  const lines = [RESOURCE];
  for (let index = 0; index < bindings; index++)
    lines.push(`using res${index} = new Res("res${index}");`);
  const exported: string[] = [];
  for (let index = 0; index < specifiers; index++) exported.push(`res${index} as alias${index}`);
  lines.push(`export { ${exported.join(", ")} };`);
  return lines.join("\n");
}

/** The export specifiers lowering read for a program of this size. */
function specifiersRead(bindings: number, specifiers: number): number {
  const dir = join(directory, `bindings-${bindings}-specifiers-${specifiers}`);
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, program(bindings, specifiers));
  takeValueExportSpecifierReads();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((item) => `${item.code}: ${item.message}`)).toEqual([]);
  return takeValueExportSpecifierReads();
}

test("value export lookups stay linear in using bindings and export specifiers", () => {
  const base = specifiersRead(400, 200);
  const moreBindings = specifiersRead(1600, 200);
  const moreSpecifiers = specifiersRead(400, 400);
  expect(base).toBeGreaterThan(0);
  expect(moreBindings).toBe(base);
  expect(moreSpecifiers).toBeGreaterThan(base);
  expect(moreSpecifiers).toBeLessThanOrEqual(base * 2.5);
}, 120_000);
