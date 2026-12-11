/* Darwin's runtime-loop HTTP/2 idle timers must match Node's socket timeout:
 * a peer-closed session drops them, while a graceful session.close() keeps
 * the session's own setTimeout for an open stream (Node emits 'timeout'
 * before the stream ends). The first test pins a prompt exit after a peer
 * close despite 60 s timers; the second pins the graceful-close timeout row
 * against the suite's Node (24.22.1 on the pinned lanes). The corpus
 * differential also compares both programs under Node and the native binary.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import * as net from "node:net";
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

/** Run a server fixture, send a raw net peer's HTTP/2 preface and FIN, and
 * resolve when the process exits; the fixture closes its server from the
 * session 'close' event, so a session the peer left alive keeps it up. */
async function peerFinExit(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string }> {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no PORT line: ${stdout}${stderr}`)), 10_000);
    const check = (): void => {
      const match = /PORT (\d+)/.exec(stdout);
      if (match !== null) {
        clearTimeout(timer);
        child.stdout.off("data", check);
        resolve(Number(match[1]));
      }
    };
    child.stdout.on("data", check);
    check();
  });
  const peer = net.connect(port, "127.0.0.1", () => {
    peer.write("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n");
    setTimeout(() => peer.end(), 30);
  });
  peer.on("error", () => {});
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not exit (${stdout}${stderr})`));
    }, timeoutMs);
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      peer.destroy();
      resolve(exitCode);
    });
  });
  return { code, stdout };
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

  test(
    "a peer GOAWAY with an unfinished upload keeps the session timeout (Node 24.22.1 row)",
    { timeout: 120_000 },
    async () => {
      const { binary, file } = await compileProgram(
        "tests/corpus/http2-goaway-unfinished-upload-timeout.ts",
      );
      const [run, node] = await Promise.all([
        execFileAsync(binary, [], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }),
        execFileAsync(process.execPath, ["--experimental-strip-types", file], {
          timeout: 20_000,
          maxBuffer: 16 * 1024 * 1024,
        }),
      ]);
      // Node 24.22.1: the session timeout still fires; the server timeout does not.
      expect(node.stdout).toContain("session timeout");
      expect(node.stdout).not.toContain("server timeout");
      expect(run.stdout).toBe(node.stdout);
    },
  );

  test(
    "a peer FIN with no streams releases the session promptly (Node 24.22.1 row)",
    { timeout: 120_000 },
    async () => {
      const { binary, file } = await compileProgram(
        "tests/corpus/http2-peer-fin-no-streams-released.ts",
      );
      const [run, node] = await Promise.all([
        execFileAsync(binary, [], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }),
        execFileAsync(process.execPath, ["--experimental-strip-types", file], {
          timeout: 20_000,
          maxBuffer: 16 * 1024 * 1024,
        }),
      ]);
      expect(node.stdout).toContain("destroyed=true");
      expect(run.stdout).toBe(node.stdout);
    },
  );

  test(
    "a peer FIN with no streams lets the server process exit promptly (Node 24.22.1 row)",
    { timeout: 120_000 },
    async () => {
      const { binary } = await compileProgram("tests/fixtures/http2/peer-fin-server-exit.ts");
      const native = await peerFinExit(binary, [], 10_000);
      const node = await peerFinExit(
        process.execPath,
        [
          "--experimental-strip-types",
          join(repoRoot, "tests/fixtures/http2/peer-fin-server-exit.ts"),
        ],
        10_000,
      );
      expect(native.code).toBe(0);
      expect(native.stdout).toContain("server closed");
      expect(node.code).toBe(0);
      const stripPort = (out: string): string => out.replace(/PORT \d+/g, "PORT");
      expect(stripPort(native.stdout)).toBe(stripPort(node.stdout));
    },
  );
});
