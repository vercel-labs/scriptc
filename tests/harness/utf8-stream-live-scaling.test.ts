/* fs.Utf8Stream keeps a list of the live streams so the exit hook can break
 * their listener edges. Freeing a stream used to unlink it by walking that
 * list from the head, so letting n streams with deferred open failures
 * clean up cost O(n^2): ~50 ms at 4000 streams and ~6 s at 32000 before the
 * list was doubly linked, while the fixed list grows linearly. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/utf8-stream-live/scale.mts");
const SMALL = 4_000;
const LARGE = 32_000;
const REPEATS = 3;

test("Utf8Stream deferred-failure cleanup is linear in the live streams", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-utf8-live-"));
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
    const sample = (count: number): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let attempt = 0; attempt < REPEATS; attempt++) {
        const run = spawnSync(built.binaryPath, [String(count), dir], {
          encoding: "utf8",
          timeout: 60_000,
        });
        expect(run.error).toBeUndefined();
        expect(run.status, run.stderr).toBe(0);
        const line = JSON.parse(run.stdout.trim()) as { count: number; ms: number };
        expect(line.count).toBe(count);
        best = Math.min(best, line.ms);
      }
      return best;
    };
    const small = sample(SMALL);
    const large = sample(LARGE);
    // The ratio is the assertion: quadratic unlinking grows ~64x from 4000 to
    // 32000 (measured ~120x with the harness's fixed wait), while linear
    // cleanup grows ~8x. Twenty times plus a generous additive slack for a
    // slow or noisy machine separates the two without pinning wall time.
    expect(large).toBeLessThan(20 * small + 200);
    // A hang or a pathological blow-up still fails rather than running on.
    expect(large).toBeLessThan(60_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
