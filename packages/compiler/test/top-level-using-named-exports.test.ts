import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze, compile } from "../src/index.js";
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

test("only the top-level using bindings a value export lists stay undisposed", async () => {
  const dir = join(directory, "export-shapes");
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(
    entry,
    `${RESOURCE}using listed = new Res("listed");
using renamed = new Res("renamed");
using typeOnly = new Res("type-only");
using defaulted = new Res("defaulted");
export { listed };
export { renamed as alias };
export { type typeOnly };
export default defaulted;
console.log("body");
`,
  );
  const exe = join(dir, "main");
  const built = await compile(entry, {
    outputKind: "exe",
    outDir: dir,
    outPath: exe,
    sanitize: process.env["SCRIPTC_SAN"] === "1",
  });
  if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
  expect(execFileSync(exe, { encoding: "utf8" })).toBe(
    [
      "acquire listed",
      "acquire renamed",
      "acquire type-only",
      "acquire defaulted",
      "body",
      "dispose defaulted",
      "dispose type-only",
      "",
    ].join("\n"),
  );
}, 120_000);
