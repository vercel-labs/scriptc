/* URLPattern's parser checked every new capture name against every preceding
 * part, so a component with N distinct groups was O(N^2) at construction —
 * including when the constructor then rejects the pattern. Measured
 * 0.36/0.98/2.53/10.45/45.6 ms for n=200/800/1600/3200/6400 here, and
 * 0.91 s / 16.7 s for the duplicate-at-the-end pattern at n=25k/100k. The
 * name set is now an open-addressing hash set; the duplicate name at the
 * end still produces Node's exact TypeError, and the parser is linear. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/urlpattern-capture-names/main.ts");

test("URLPattern capture-name validation is linear in the number of groups", async () => {
  const dir = mkdtempSync(
    join(process.platform === "win32" ? tmpdir() : "/tmp", "scriptc-urlpattern-names-"),
  );
  try {
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: process.env["SCRIPTC_SAN"] === "1",
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, process.platform === "win32" ? "urlpattern.exe" : "urlpattern"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    for (const n of [25_000, 100_000]) {
      const run = spawnSync(built.binaryPath, [String(n)], {
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      const row = JSON.parse(run.stdout.trim()) as { n: number; result: string; ms: number };
      expect(row.n).toBe(n);
      expect(row.result).toBe("TypeError: Failed to construct URLPattern");
      // Quadratic parsing takes seconds at n=100k; linear parsing, a few
      // milliseconds (the bound leaves room for sanitized builds).
      expect(row.ms, `${n} capture names`).toBeLessThan(5_000);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
