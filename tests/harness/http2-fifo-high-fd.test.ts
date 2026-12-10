/* A FIFO response whose descriptor is at or above FD_SETSIZE must still
 * make progress: the old select-based readiness check could only fall back
 * to a permanent retry for those descriptors, so a client holding enough
 * low fds stalled the response forever. The fixture holds 1100 descriptors
 * before the response, then expects the writer's bytes and the end. The
 * process is started through sh so the soft fd limit can be raised to the
 * hard one where the host's default is lower. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/http2-fifo-high-fd/main.ts");

test("a FIFO source above FD_SETSIZE still delivers and ends", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-h2-high-fd-"));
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
    const run = spawnSync(
      "/bin/sh",
      ["-c", 'ulimit -n 4096 2>/dev/null; exec "$1"', "sh", built.binaryPath],
      { encoding: "utf8", timeout: 120_000 },
    );
    expect(run.error).toBeUndefined();
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe('fds=1100 body="hi" ended=true');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
