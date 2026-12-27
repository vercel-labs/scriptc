/* The lenient cast path's fit probe assigns the typed record inside its
 * catch region. An assignment alone moves the conversion result out of
 * temporary cleanup; only a declaration registers the local's slot for
 * scope cleanup, so the record and everything it holds would leak on every
 * return. The probe must therefore emit a varDecl for the record slot. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("the cast probe declares the typed record's slot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-cast-slot-"));
  try {
    const entry = join(dir, "main.ts");
    const irPath = join(dir, "main.ir");
    writeFileSync(
      entry,
      `interface Envelope { module: { kind: string } }
function moduleOf(text: string): unknown {
  const env = JSON.parse(text) as Partial<Envelope>;
  return env.module;
}
console.log(moduleOf('{"module":{"kind":"x"}}') === undefined);
`,
    );
    const result = await compile(entry, { outDir: dir, outPath: irPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const ir = readFileSync(irPath, "utf8");
    expect(ir).toMatch(/"kind":"varDecl","localId":"%castRecord\.\d+"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
