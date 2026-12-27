/* A directive prologue's "use strict" is the literal as written, not the
 * string it denotes (ECMA-262 §11.2.1): `"\u0075se strict"` denotes the same
 * string and still opens a sloppy file, where Node's undeclared write creates
 * a global. The lowering's strictness classification has to read the same
 * source text the early-error pass reads, or the write lowers as the
 * strict-mode ReferenceError Node never throws here. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/** The lowered IR of a CommonJS entry, or the diagnostic codes that kept it
 * from lowering. */
async function compileCjs(source: string): Promise<{ codes: string[]; ir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-prologue-text-"));
  try {
    const entry = join(dir, "main.cjs"),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) return { codes: result.diagnostics.map((diag) => diag.code), ir: "" };
    return { codes: [], ir: await readFile(outPath, "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an escaped prologue leaves the file sloppy, so its undeclared write keeps SC1091", async () => {
  const compiled = await compileCjs('"\\u0075se strict";\nundeclaredWrite = 1;\n');
  expect(compiled.codes).toContain("SC1091");
  expect(compiled.ir).toBe("");
});

test("a prologue written out is strict, so its undeclared write lowers to the global read", async () => {
  const compiled = await compileCjs('"use strict";\nundeclaredWrite = 1;\n');
  expect(compiled.codes).toEqual([]);
  expect(/"fn":"global\.undefRead"/.test(compiled.ir)).toBe(true);
});
