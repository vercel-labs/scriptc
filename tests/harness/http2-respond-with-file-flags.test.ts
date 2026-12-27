/* respondWithFile's runtime-owned descriptor is opened close-on-exec and
 * non-blocking, and a directory is refused instead of streamed. The
 * close-on-exec check spawns a child from the statCheck callback while the
 * descriptor is open and scans the child's own descriptor table: a descriptor
 * without FD_CLOEXEC is inherited and names the payload path. The FIFO check
 * runs the loop with no writer in sight before one connects, which only
 * turns if the open did not park the event-loop thread. Needs a native
 * toolchain; the descriptor-table check is Linux-only, and both are skipped
 * on Windows, where mkfifo does not exist. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fifoEntry = join(repoRoot, "tests/fixtures/http2-respond-with-file-fifo/main.ts");
const cloexecEntry = join(repoRoot, "tests/fixtures/http2-respond-with-file-cloexec/main.ts");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/http2-respond-with-file-flags");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let fifoBinary = "";
let cloexecBinary = "";
let dir = "";

async function build(entry: string, name: string): Promise<string> {
  const result = await compile(entry, { outPath: join(outDir, name), outDir, sanitize });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return result.binaryPath;
}

async function run(program: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(program, args, { encoding: "utf8", timeout: 60_000 });
  return stdout;
}

describe.skipIf(process.platform === "win32")("respondWithFile file sources", () => {
  beforeAll(async () => {
    mkdirSync(outDir, { recursive: true });
    fifoBinary = await build(fifoEntry, "fifo");
    cloexecBinary = await build(cloexecEntry, "cloexec");
    dir = mkdtempSync(join(tmpdir(), "scriptc-h2-file-"));
  }, 900_000);

  afterAll(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  test.skipIf(process.platform !== "linux")(
    "the opened descriptor is close-on-exec",
    async () => {
      const payload = join(dir, "body.txt");
      writeFileSync(payload, "hello\n");
      const expected = await run(process.execPath, [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        cloexecEntry,
        payload,
      ]);
      const actual = await run(cloexecBinary, [payload]);
      expect(actual).toBe(expected);
      expect(actual).toBe('inherited false\nbody "hello\\n" 0\n');
    },
    120_000,
  );

  test("a FIFO does not park the event loop before its writer", async () => {
    const fifo = join(dir, "pipe");
    await execFileAsync("mkfifo", [fifo]);
    const expected = await run(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      fifoEntry,
      fifo,
    ]);
    const actual = await run(fifoBinary, [fifo]);
    expect(actual).toBe(expected);
    expect(actual).toContain("next turn\n");
    expect(actual).toContain('body "hello\\n"\n');
  }, 120_000);
});
