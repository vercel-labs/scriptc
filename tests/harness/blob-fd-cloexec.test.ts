/* fs.openAsBlob holds its descriptor for the Blob's whole life, so the open
 * itself has to carry close-on-exec. Setting FD_CLOEXEC with a later fcntl
 * leaves a window: a child spawned from another thread in that window
 * inherits the file. The check runs the open under strace and reads the
 * openat that names the payload. Linux only; skipped when strace is absent. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const entry = join(repoRoot, "tests/fixtures/blob-fd-cloexec/main.ts");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/blob-fd-cloexec");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let binary = "";
let dir = "";
let payload = "";

async function hasStrace(): Promise<boolean> {
  try {
    await execFileAsync("strace", ["--version"]);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform !== "linux")("fs.openAsBlob's descriptor", () => {
  beforeAll(async () => {
    mkdirSync(outDir, { recursive: true });
    const result = await compile(entry, { outPath: join(outDir, "main"), outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    binary = result.binaryPath;
    dir = mkdtempSync(join(tmpdir(), "scriptc-blob-cloexec-"));
    payload = join(dir, "payload.bin");
    writeFileSync(payload, "hello");
  }, 600_000);

  afterAll(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  test("is opened close-on-exec, not flagged afterwards", async () => {
    if (!(await hasStrace())) return; // no tracer on this host: nothing to read
    const log = join(dir, "strace.log");
    await execFileAsync(
      "strace",
      ["-f", "-s", "4096", "-e", "trace=openat", "-o", log, binary, payload],
      {
        timeout: 60_000,
        // LeakSanitizer cannot run under a tracer; the trace is the check.
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
      },
    );
    const lines = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.includes(payload));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain("O_CLOEXEC");
  }, 120_000);
});
