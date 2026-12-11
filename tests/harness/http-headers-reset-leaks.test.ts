/* Promoting req.headers (a per-name write with no assigned object) makes the
 * parsed view the assigned object, and the null assignment that follows drops
 * it again. Promotion retains the view for the override slot while the cached
 * view keeps the reference it was built with, so both slots hold a reference
 * to the same object; a reset that releases only one leaks it (and the request
 * it points back at) on every round.
 *
 * The sanitized lanes otherwise run with detect_leaks=0, so the row below runs
 * the program with LeakSanitizer explicitly on (Linux only: Apple's ASan has
 * no LeakSanitizer) and the runtime's RC audit reports any live objects at
 * exit. The plain-lane row checks the resident set stays flat over 100,000
 * rounds, which a leaked reference per reset cannot do. */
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
const program = "tests/corpus/http-headers-promote-reset.ts";
const rounds = 100_000;

describe.skipIf(!sanitize || process.platform !== "linux")(
  "promoted and reset request headers under LeakSanitizer",
  () => {
    test(program + " reports no leaks", { timeout: 300_000 }, async () => {
      const file = join(repoRoot, program);
      const key = createHash("sha256")
        .update(file)
        .update(readFileSync(file))
        .update("san")
        .digest("hex")
        .slice(0, 16);
      const outDir = join(cacheDir, `http-headers-reset-leaks-${key}`);
      mkdirSync(outDir, { recursive: true });
      const result = await compile(file, {
        outPath: join(outDir, "program"),
        outDir,
        sanitize: true,
        backend: "llvm",
      });
      if (!result.ok) {
        throw new Error(
          "program failed to compile:\n" +
            result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
        );
      }
      const run = await execFileAsync(result.binaryPath, [], {
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=1" },
        maxBuffer: 16 * 1024 * 1024,
      }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error);
      expect(run.stderr).toBe("");
      expect("code" in run ? run.code : 0).toBe(0);
      const expected = await execFileAsync(
        process.execPath,
        ["--no-warnings", "--experimental-strip-types", file],
        {
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      expect(run.stdout).toBe(expected.stdout);
    });
  },
);

test.skipIf(sanitize)(
  "promoting and resetting request headers 100,000 times keeps memory flat",
  { timeout: 600_000 },
  async () => {
    const file = join(repoRoot, program);
    const key = createHash("sha256")
      .update(file)
      .update(readFileSync(file))
      .update("plain-memory")
      .digest("hex")
      .slice(0, 16);
    const outDir = join(cacheDir, `http-headers-reset-memory-${key}`);
    mkdirSync(outDir, { recursive: true });
    const result = await compile(file, {
      outPath: join(outDir, "program"),
      outDir,
      backend: "llvm",
    });
    expect(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    const peak = async (count: number): Promise<number> => {
      const { stdout } = await execFileAsync(result.binaryPath, [], {
        env: {
          ...process.env,
          SCRIPTC_HEADERS_ROUNDS: String(count),
          SCRIPTC_HEADERS_RSS: "1",
        },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 300_000,
      });
      expect(stdout).toContain(`rounds ${count}`);
      const match = /maxrss (\d+)/.exec(stdout);
      expect(match).not.toBeNull();
      return Number(match![1]);
    };
    const small = await peak(10_000);
    const large = await peak(rounds);
    // Ten times the rounds must not add roughly 90 MB: the bug leaks one
    // promoted object (with its ~1 KiB payload) per reset, so the 90,000
    // extra rounds between these two runs leak about 90 MB. A flat run
    // differs by allocator reuse noise only.
    expect(large).toBeLessThan(small + 32 * 1024);
    expect(large).toBeLessThan(160 * 1024);
  },
);
