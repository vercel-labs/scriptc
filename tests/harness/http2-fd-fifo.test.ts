/* respondWithFD over caller-opened FIFOs. Node's descriptor form cannot
 * read a FIFO (its positional read fails on a pipe), so there is no Node
 * oracle: the fixture states this runtime's contracts directly. An explicit
 * length is the byte budget, a borrowed descriptor stays open when the
 * response is cancelled, and a blocking descriptor is read outside the
 * event loop. In the sanitized lane it also runs under LeakSanitizer. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const file = join(repoRoot, "tests/fixtures/http2-fd-fifo/main.ts");

const expected = [
  'blocking body "z"',
  "blocking timer early true",
  'budget body "abcd"',
  "budget fd open true",
  "cancelled fd open true",
  "drained loop stall under 250 true",
  "wait child saw fifo false",
  "",
].join("\n");

describe.skipIf(process.platform === "win32")("respondWithFD over FIFOs", () => {
  test("keeps the length budget, descriptor ownership and the loop", async () => {
    const key = createHash("sha256")
      .update(file)
      .update(readFileSync(file))
      .update(sanitize ? "san" : "plain")
      .digest("hex")
      .slice(0, 16);
    const outDir = join(cacheDir, `http2-fd-fifo-${key}`);
    mkdirSync(outDir, { recursive: true });
    const result = await compile(file, {
      outPath: join(outDir, "program"),
      outDir,
      sanitize,
      backend: "llvm",
    });
    if (!result.ok) {
      throw new Error(
        "program failed to compile:\n" +
          result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
      );
    }
    const run = await execFileAsync(result.binaryPath, [], {
      env: sanitize ? { ...process.env, ASAN_OPTIONS: "detect_leaks=1" } : process.env,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    });
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(expected);
  }, 300_000);
});
