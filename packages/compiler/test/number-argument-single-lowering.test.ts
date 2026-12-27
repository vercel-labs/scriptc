/* The number-parameter ToNumber probe must lower its argument exactly once.
 * Lowering it a second time through lowerExprExpecting declared its hidden
 * locals twice, and a lowering that declares locals cannot be kept as an
 * operand: every enclosing numeric call doubled its work, so a chain around
 * a field increment (`step(step(… x.n++))`) took exponential compile time
 * and could re-run the increment. This pins a 30-level chain: it must
 * compile promptly and run the increment once. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const LEVELS = 30;

function nestedSource(): string {
  let expression = "x.n++";
  for (let level = 0; level < LEVELS; level++) expression = `step(${expression})`;
  return `function step(v: number): number {
  return v + 1;
}
const x = { n: 0 };
console.log(${expression}, x.n);
`;
}

test.skipIf(process.platform === "win32")(
  "a deeply nested number argument lowers once and increments once",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-number-argument-"));
    try {
      const entry = join(dir, "main.ts");
      writeFileSync(entry, nestedSource());
      const started = performance.now();
      const built = await compile(entry, {
        outDir: dir,
        outPath: join(dir, "program"),
        sanitize: process.env["SCRIPTC_SAN"] === "1",
      });
      const elapsed = performance.now() - started;
      if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
      // The exponential re-lowering took ~55 s at 20 levels; 30 levels must
      // stay far below that. CI machines vary, so allow a wide margin.
      expect(elapsed).toBeLessThan(30_000);
      const result = spawnSync(built.binaryPath, [], { timeout: 30_000 });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout.toString()).toBe(`${LEVELS} 1\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
