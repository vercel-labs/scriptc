/* A fresh-source lenient cast builds a typed record whose reads branch on
 * the fit flag. The record's slot must be declared so its scope cleanup
 * releases it: without the declaration the assigned conversion result is
 * moved out of temporary cleanup and every call leaks the record and what
 * it holds. The sanctioned lane's runtime carries the RC audit
 * (scr_obj_live_count); a live object at exit prints "scriptc RC AUDIT
 * FAILED" and exits 99. The audit runtime builds on Linux with the pinned
 * toolchain; elsewhere the test is skipped rather than silently passing. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const program = join(import.meta.dirname, "../../../tests/corpus/cast-fresh-record-lifetime.ts");

test.skipIf(process.platform !== "linux")(
  "the cast record's slot is released on every return",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-cast-lifetime-"));
    try {
      const built = await compile(program, {
        outDir: dir,
        outPath: join(dir, "program"),
        sanitize: true,
      });
      if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
      const run = spawnSync(built.binaryPath, [], { timeout: 120_000 });
      expect(run.status, run.stderr.toString()).toBe(0);
      expect(run.stderr.toString()).not.toMatch(/RC AUDIT FAILED/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
