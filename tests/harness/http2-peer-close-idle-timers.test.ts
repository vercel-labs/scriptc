/* Darwin's runtime-loop HTTP/2 idle timers must match Node's socket timeout:
 * a peer-closed session drops them, while a graceful session.close() keeps
 * the session's own setTimeout for an open stream (Node emits 'timeout'
 * before the stream ends). The first test pins a prompt exit after a peer
 * close despite 60 s timers; the second pins the graceful-close timeout row
 * against the suite's Node (24.22.1 on the pinned lanes). The corpus
 * differential also compares both programs under Node and the native binary.
 */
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

async function compileProgram(program: string): Promise<{ binary: string; file: string }> {
  const file = join(repoRoot, program);
  const key = createHash("sha256")
    .update(program)
    .update(readFileSync(file))
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `http2-idle-timers-${key}`);
  mkdirSync(outDir, { recursive: true });
  const result = await compile(file, {
    outPath: join(outDir, "program"),
    outDir,
    sanitize: false,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  return { binary: result.binaryPath, file };
}

describe("http2 idle timers", () => {
  test(
    "the process exits promptly after the peer closes the session",
    { timeout: 120_000 },
    async () => {
      const { binary } = await compileProgram("tests/corpus/http2-peer-close-idle-timers.ts");
      const started = Date.now();
      const run = await execFileAsync(binary, [], {
        timeout: 20_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const elapsed = Date.now() - started;
      expect(run.stdout).toContain("session close");
      expect(run.stdout).toContain("closed");
      // With a 60 s idle timeout still armed this never returns; the fix
      // clears it, so the run is bounded by the program, not the timer.
      expect(elapsed).toBeLessThan(10_000);
    },
  );

  test(
    "a graceful close keeps the session timeout through an open stream (Node 24.22.1 row)",
    { timeout: 120_000 },
    async () => {
      const { binary, file } = await compileProgram(
        "tests/corpus/http2-graceful-close-open-stream-timeout.ts",
      );
      const [run, node] = await Promise.all([
        execFileAsync(binary, [], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }),
        execFileAsync(process.execPath, ["--experimental-strip-types", file], {
          timeout: 20_000,
          maxBuffer: 16 * 1024 * 1024,
        }),
      ]);
      // Node 24.22.1: calling close, session timeout, ending stream, client end.
      expect(node.stdout).toContain("session timeout");
      expect(run.stdout).toBe(node.stdout);
    },
  );
});
