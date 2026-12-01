/* structuredClone's options from shapes the runtime's dictionary read
 * cannot answer faithfully: a class instance whose `transfer` is a getter
 * (the runtime cannot reach the class accessor), and a generator as the
 * transfer list (iterator reflection on a native generator is not
 * supported). Node answers both, so these cannot be corpus programs, which
 * match Node byte for byte; each is refused by name instead of being
 * answered with a silent "no transfer". */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const outDir = join(import.meta.dirname, "../../node_modules/.cache/scriptc-tests/clone-options");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runProgram(name: string, source: string): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), `scriptc-clone-options-${name}-`));
  try {
    mkdirSync(outDir, { recursive: true });
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const outPath = join(outDir, name);
    const result = await compile(entry, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const pending = execFileAsync(outPath, [], { encoding: "utf8" });
    pending.child.stdin?.end();
    const { stdout, stderr } = await pending;
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof e.code !== "number") throw err;
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.code };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a class instance's transfer getter is read once and transfers", async () => {
  const result = await runProgram(
    "class-options",
    `let calls = 0;
const buf = new ArrayBuffer(2);
class Options {
  get transfer(): any {
    calls++;
    return [buf];
  }
}
try {
  structuredClone(buf, new Options() as any);
  console.log("no throw", calls, (buf as any).detached);
} catch (e: any) {
  console.log("throw", calls, (buf as any).detached, JSON.stringify(e.message));
}
`,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("no throw 1 true\n");
});

test("a generator transfer list is refused by name", async () => {
  const result = await runProgram(
    "generator-list",
    `const buf = new ArrayBuffer(2);
function* gen(): any {
  yield buf;
}
try {
  structuredClone(buf, { transfer: gen() as any });
  console.log("no throw", (buf as any).detached);
} catch (e: any) {
  console.log("throw", JSON.stringify(e.message));
}
`,
  );
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("throw");
});
