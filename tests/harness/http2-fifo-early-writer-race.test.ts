/* The FIFO response setup must keep the early-writer fact it drains: a
 * writer that connects when the read side opens, writes nothing and closes
 * means EOF, not "a writer is still to come". The fixture repeats the race
 * many times; a lost fact makes a round spin on worker polls and never end,
 * so the response 'end' count drops and diverges from Node. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/http2-fifo-early-race/main.ts");

test(
  "a FIFO writer that leaves without writing ends every response",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-h2-fifo-race-"));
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
      const native = await execFileAsync(built.binaryPath, [], {
        encoding: "utf8",
        timeout: 120_000,
      });
      const node = await execFileAsync(process.execPath, ["--no-warnings", entry], {
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(native.stderr).toBe("");
      expect(native.stdout).toBe(node.stdout);
      expect(node.stdout.trim()).toBe("ended=40/40");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  { timeout: 300_000 },
);
