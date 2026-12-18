import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/** Interfaces sharing bases: each extends the previous three, so a walk of
 * the base graph without remembering an answer visits an exponential number
 * of paths. */
function diamondDag(levels: number): string {
  const lines = ["interface I0 { f(): number; }"];
  for (let i = 1; i <= levels; i++) {
    const bases = [i - 1, i - 2, i - 3]
      .filter((base) => base >= 0)
      .map((base) => `I${base}`)
      .join(", ");
    lines.push(`interface I${i} extends ${bases} {}`);
  }
  lines.push(`function use(value: I${levels}): number { return value.f(); }`);
  lines.push(`console.log(use({ f: () => 41 } as I${levels}));`);
  return lines.join("\n");
}

test("a diamond-heavy interface DAG lowers in linear time", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-interface-dag-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, diamondDag(24));
    const started = Date.now();
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    const elapsed = Date.now() - started;
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    // Each level extends the previous three, so the base graph has millions
    // of paths from the leaf to the root; the member-presence walk remembers
    // its answer per symbol, so it (and this program) stays linear.
    expect(elapsed).toBeLessThan(10_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
