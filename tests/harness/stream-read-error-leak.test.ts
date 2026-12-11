/* A Readable whose _read throws: each read turns the exception into the
 * stream's error. The error taken from the exception is owned by the read
 * path and must be released after the stream takes it; otherwise every
 * failing read leaks the error and whatever it retains. The sanitized
 * binary's RC audit catches that (10000 leaked strings and objects at exit
 * without the release), and LSan stays clean once the audit passes. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/corpus/stream-read-throws-many/main.ts");

test("a throwing read hook releases its error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-read-throw-"));
  try {
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: true,
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, "program"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const run = spawnSync(built.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.error).toBeUndefined();
    expect(run.stdout.trim()).toBe("errors 10000");
    expect(run.stderr).not.toContain("RC AUDIT FAILED");
    expect(run.stderr).not.toContain("detected memory leaks");
    expect(run.status, run.stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
