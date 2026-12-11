/* console.trace with a program's own Error.prepareStackTrace: scriptc-only.
 *
 * The differential corpus pins the native stack format a program gets while
 * Error.prepareStackTrace holds its default (or no callable value). A
 * program's own formatter is a format native code cannot run, so every point
 * that would format a stack refuses it by name instead of formatting without
 * it: an Error's `stack`, the `stack` Error.captureStackTrace installs on
 * another object, and console.trace's frames. These pin the trace's two
 * properties beyond the direct refusal the runtime test checks: the pending
 * exception reaches the surrounding `catch` through the global console.trace
 * intrinsic, and the check runs where Node reads the formatter. That point is
 * after the heading formats, so program code in a `%s` toString can install
 * or restore the formatter first.
 *
 * SCRIPTC_SAN=1 builds these with ASan + the RC audit like every harness lane.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Compiles an inline program and runs the binary, tolerating nonzero exit. */
async function compileAndRun(source: string): Promise<RunResult> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-console-trace-"));
  const entry = join(outDir, "main.mjs");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return { stdout: "", stderr: "", exitCode: 1 };
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", exitCode: failed.code ?? 1 };
  }
}

test("the console.trace intrinsic's formatter refusal reaches a surrounding catch", async () => {
  // The refusal is a throwable Error: the catch runs, the statements after
  // the trace in the same `try` do not, and no pending exception survives.
  const { stdout, stderr, exitCode } = await compileAndRun(`const saved = Error.prepareStackTrace;
Error.prepareStackTrace = () => "custom";
try {
  console.trace("inside");
  console.log("after trace");
} catch (error) {
  console.log("caught", error.message.startsWith("Error.prepareStackTrace as a formatter"));
}
Error.prepareStackTrace = saved;
console.log("after try");
`);
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  expect(stdout).toBe("caught true\nafter try\n");
});

test("a formatter a %s toString installs refuses the trace; one it restores prints the frames", async () => {
  // Node formats console.trace's arguments before it reads the formatter, so
  // program code in the heading is what decides the format. An instance
  // Console with colorMode set formats every console.trace argument in the
  // runtime (console.instTraceArgs), where the heading runs before the check.
  const { stdout, stderr, exitCode } = await compileAndRun(`import { Console } from "node:console";
const out = new Console({ stdout: process.stdout, stderr: process.stderr, colorMode: false });
const saved = Error.prepareStackTrace;

// The heading's own toString installs a formatter: the frames are refused
// rather than printed under the native format the call started with.
try {
  out.trace("%s", {
    toString() {
      Error.prepareStackTrace = () => "custom";
      return "installed";
    },
  });
  console.log("installed printed");
} catch (error) {
  console.log("installed refused", error.message.startsWith("Error.prepareStackTrace as a formatter"));
}

// The heading's own toString restores the default: the frames print natively
// rather than being refused for the formatter the call started with.
Error.prepareStackTrace = () => "custom";
out.trace("%s", {
  toString() {
    Error.prepareStackTrace = saved;
    return "restored";
  },
});
Error.prepareStackTrace = saved;
console.log("restored done");
`);
  expect(stdout).toBe("installed refused true\nrestored done\n");
  expect(exitCode).toBe(0);
  // The native trace: the heading, then at least one frame line.
  expect(stderr.startsWith("Trace: restored\n")).toBe(true);
  expect(stderr.split("\n").length).toBeGreaterThan(2);
});
