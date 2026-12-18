/* An Array subclass's method read as a value asks whether an own property
 * shadows the method. The answer used to rebuild the whole array view for
 * every read, so reading one method 200 times over a 200000-element
 * instance cost one copy of the array per read (~21 s sanitized); the live
 * array's own tables answer it directly. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/array-subclass-method-read/scale.ts");

test("an Array subclass's method-value read does not copy the array", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-array-method-read-"));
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
    for (const count of [50_000, 200_000]) {
      const run = spawnSync(built.binaryPath, [String(count), "200"], {
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      const line = JSON.parse(run.stdout.trim()) as {
        count: number;
        reads: number;
        found: number;
        ms: number;
      };
      expect(line.count).toBe(count);
      expect(line.found).toBe(200);
      // The per-read copy took 5 s and 21 s at these sizes.
      expect(line.ms).toBeLessThan(800);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 240_000);
