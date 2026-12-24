import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

/** Compiles one JavaScript source and runs the binary, answering what the
 * program printed. */
async function run(source: string): Promise<{ stdout: string; stderr: string; code: number }> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-process-object-frozen-"));
  const entry = join(outDir, "main.mjs");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return { stdout: "", stderr: "", code: -1 };
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: failed.code ?? -1 };
  }
}

test("a held process object cannot be redefined, and each attempt throws where it is made", async () => {
  const { stdout, stderr, code } = await run(`const attempt = (label, write) => {
  let outcome = "no error";
  try {
    write();
  } catch (error) {
    outcome = error.constructor.name;
  }
  console.log(label, outcome);
};
const pass = (value) => value;
const held = pass(process);
const pid = process.pid;
const tick = process.nextTick;
attempt("defineProperty pid", () => {
  Object.defineProperty(held, "pid", { value: 1 });
});
attempt("defineProperty platform", () => {
  Object.defineProperty(held, "platform", { value: "other", configurable: true });
});
attempt("replace nextTick", () => {
  held.nextTick = () => {};
});
attempt("new key", () => {
  held.added = 1;
});
console.log("pid", held.pid === pid, process.pid === pid);
console.log("platform", held.platform === process.platform);
console.log("nextTick", held.nextTick === tick, process.nextTick === tick);
console.log("added", "added" in held, Object.isFrozen(held));
`);
  expect(stderr).toBe("");
  expect(stdout).toBe(
    [
      "defineProperty pid TypeError",
      "defineProperty platform TypeError",
      "replace nextTick TypeError",
      "new key TypeError",
      "pid true true",
      "platform true",
      "nextTick true true",
      "added false true",
      "",
    ].join("\n"),
  );
  expect(code).toBe(0);
});
