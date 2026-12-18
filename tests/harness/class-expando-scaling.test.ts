/* An expando property of a class instance held in an untyped value answers
 * from the instance's property bag: the read, the presence checks and the
 * write beside them never build the instance's checked view or commit it
 * back, so the cost of one access does not grow with the number of instances
 * or with the work another access already did. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/class-expando-scaling/scale.ts");

test("a class instance's expando access does not rebuild its view", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-class-expando-"));
  try {
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: process.env["SCRIPTC_SAN"] === "1",
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, "scale"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    for (const count of [2_000, 8_000]) {
      const reads = 200_000;
      const run = spawnSync(built.binaryPath, [String(count), String(reads)], {
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      const line = JSON.parse(run.stdout.trim()) as {
        count: number;
        reads: number;
        total: number;
        ms: number;
      };
      expect(line.count).toBe(count);
      expect(line.reads).toBe(reads);
      expect(line.total).toBe(reads);
      expect(line.ms).toBeLessThan(800);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 240_000);
