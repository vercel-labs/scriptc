/* The mutable-buffer views registry keeps each owner's views in a list, and
 * its dispose observer used to find the freed view by scanning that list.
 * A program that merely mentions the WebAssembly API arms the registry, and
 * dropping N subarray views in creation order (the list's tail first) was
 * O(N^2): measured 45/182/1277/7185 ms for n=5k/10k/20k/40k here (the same
 * program without the WebAssembly mention: 0/1/2/3 ms). With the backward
 * link, unlinking is O(1) and 200k drops take ~80 ms.
 * The bound is deliberately loose for sanitized builds; the old scan missed
 * it by orders of magnitude. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/buffer-view-teardown/main.ts");

test("buffer view teardown is linear in the number of dropped views", async () => {
  const dir = mkdtempSync(
    join(process.platform === "win32" ? tmpdir() : "/tmp", "scriptc-view-teardown-"),
  );
  try {
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: process.env["SCRIPTC_SAN"] === "1",
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, process.platform === "win32" ? "teardown.exe" : "teardown"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const run = spawnSync(built.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const rows = run.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { n: number; count: number; wasm: string; ms: number });
    expect(rows.map((row) => [row.n, row.count, row.wasm])).toEqual([
      [50_000, 50_000, "object"],
      [200_000, 200_000, "object"],
    ]);
    for (const row of rows) {
      // A quadratic teardown takes minutes at these sizes; a linear one, a
      // few milliseconds (the bound leaves room for sanitized builds).
      expect(row.ms, `${row.n} views`).toBeLessThan(5_000);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
