/* Node's default 'warning' listener: process starts with one (listenerCount
 * 1, listeners()[0] is a function), it prints the report, and removing it —
 * by identity or with removeAllListeners — silences the default report for
 * good (a later process.on adds only the program's listener). The
 * differential corpus cannot compare the report itself because it carries
 * the process id; this probe masks it and compares stderr with Node. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const source = `async function main() {
  const listeners = process.listeners("warning");
  console.log("default", process.listenerCount("warning"), listeners.length, typeof listeners[0]);
  process.emitWarning("printed", "CustomWarning", "W1");
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.removeListener("warning", listeners[0]);
  console.log("removed", process.listenerCount("warning"));
  process.emitWarning("silent", "CustomWarning", "W2");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const seen = [];
  process.on("warning", (warning) => seen.push(warning.message));
  console.log("readded", process.listenerCount("warning"));
  process.emitWarning("heard", "CustomWarning", "W3");
  await new Promise((resolve) => setTimeout(resolve, 20));
  console.log("seen", seen.join(","));
}
void main();
`;

async function runBoth(): Promise<{ native: RunResult; node: RunResult }> {
  const key = createHash("sha256")
    .update(source)
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `process-warning-default-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, "main.cjs");
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, "main"),
    outDir,
    sanitize,
    backend: "llvm",
    optimization: "dev",
  });
  if (!result.ok) {
    throw new Error(
      "warning listener program failed to compile:\n" +
        result.diagnostics
          .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
          .join("\n"),
    );
  }
  // The default listener exists only without NODE_NO_WARNINGS=1; the
  // harness environment must not decide that for the probe.
  const env = { ...process.env };
  delete env.NODE_NO_WARNINGS;
  const run = async (cmd: string, args: string[]): Promise<RunResult> => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, { encoding: "utf8", env });
      return { stdout, stderr, exitCode: 0 };
    } catch (error) {
      const failed = error as { code?: unknown; stdout?: string; stderr?: string };
      if (typeof failed.code !== "number") throw error;
      return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", exitCode: failed.code };
    }
  };
  return {
    native: await run(result.binaryPath, []),
    node: await run(process.execPath, [file]),
  };
}

/** The report's process id differs between the two runs; everything else
 * must match. */
function maskPid(stderr: string): string {
  return stderr.replace(/\(node:\d+\)/g, "(node:PID)");
}

describe(`process 'warning' default listener (${sanitize ? "sanitized" : "plain"})`, () => {
  test("the startup listener prints until removed, then the report is silent", async () => {
    const { native, node } = await runBoth();
    expect(native.exitCode).toBe(0);
    expect(native.stdout).toBe("default 1 1 function\nremoved 0\nreadded 1\nseen heard\n");
    expect(native.stdout).toBe(node.stdout);
    expect(maskPid(native.stderr)).toBe(maskPid(node.stderr));
    expect(maskPid(native.stderr)).toContain("[W1] CustomWarning: printed");
    expect(maskPid(native.stderr)).not.toContain("silent");
    expect(maskPid(native.stderr)).not.toContain("heard");
  }, 60_000);
});
