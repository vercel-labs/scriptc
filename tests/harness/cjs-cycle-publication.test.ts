/* A function published before a CommonJS require is exact through the
 * cycle: the compiled callee reads the binding that is still in its TDZ, so
 * Node and the native binary throw the same ReferenceError at the same
 * statement. This pins the runtime parity the frontend's admission rule
 * (program.ts's cycle-exact call) depends on; the unit row lives in
 * packages/compiler/src/frontend/program.test.ts.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

async function run(command: string, args: string[]): Promise<Outcome> {
  try {
    const result = await execFileAsync(command, args, { encoding: "utf8" });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string; stderr?: string };
    return {
      status: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

test("a function published through a CommonJS cycle throws Node's TDZ ReferenceError natively", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-cjs-cycle-publication-"));
  const entry = join(dir, "main.cjs");
  try {
    writeFileSync(
      entry,
      'exports.read = read;\nconst dep = require("./dep.cjs");\nfunction read() { return dep.value; }\n',
    );
    writeFileSync(
      join(dir, "dep.cjs"),
      'const main = require("./main.cjs");\nexports.value = main.read();\n',
    );
    const result = await compile(entry, {
      backend: "llvm",
      outDir: dir,
      outPath: join(dir, "program"),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    const node = await run(process.execPath, ["--no-warnings", entry]);
    const native = await run(result.binaryPath, []);
    // Both fail on the uncaught TDZ read, at the same statement, with no
    // stdout before it.
    expect(node.stdout).toBe("");
    expect(native.stdout).toBe("");
    expect(node.status).not.toBe(0);
    expect(native.status).toBe(node.status);
    expect(node.stderr).toMatch(/ReferenceError: Cannot access 'dep' before initialization/);
    expect(native.stderr).toMatch(/ReferenceError: Cannot access 'dep' before initialization/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
