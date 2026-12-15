/* h2 off("timeout", cb) removes the callback from the timeout list and
 * releases the list's reference. The call must not also hand the runtime an
 * owned reference it never releases: that leaks the closure and everything
 * it captured on every removal. The fixture runs many add/remove cycles
 * whose callbacks each capture a fresh buffer and asserts live-bytes growth
 * stays flat. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/http2-timeout-off/off-no-leak.ts");

test("off('timeout') releases the callback over many cycles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-h2-off-leak-"));
  try {
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: process.env["SCRIPTC_SAN"] === "1",
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, "program"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const run = await execFileAsync(built.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("sink=");
    expect(run.stdout.trim().split("\n").at(-1)).toBe("grew=false");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
