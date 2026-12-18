/* The emitter's text-part union (`string | Uint8Array | FileTextPart`) is
 * probed by a file-part guard. Reading the guard's field through a checked
 * cast (`(part as FileTextPart).file`) traps at run time on a byte part
 * ("not representable in the target union") instead of answering false —
 * the self-built compiler did exactly that when it emitted a large module.
 * The guard excludes the byte arm by its typed-array test instead; the
 * program below builds the union from all three arm kinds and must print
 * Node's lines. */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests", `text-part-guard-${process.pid}`);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const SOURCE = [
  "interface FilePart {",
  "  readonly file: string;",
  "  readonly offset: number;",
  "}",
  "type Part = string | Uint8Array | FilePart;",
  "",
  "function isFile(part: Part): part is FilePart {",
  '  return typeof part === "object" && part !== null && !(part instanceof Uint8Array);',
  "}",
  "",
  "const parts: Part[] = [",
  '  "abc",',
  "  new Uint8Array([100, 101, 102]),",
  '  { file: "x", offset: 0 },',
  "];",
  "for (const part of parts) console.log(isFile(part), typeof part);",
  "",
].join("\n");

test("a file-part guard answers false for a byte part instead of trapping", async () => {
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, SOURCE);
  const built = await compile(entry, {
    outDir: join(dir, "native"),
    outPath: join(dir, "native", "program"),
    backend: "llvm",
    sanitize,
  });
  expect(built.ok, JSON.stringify(built)).toBe(true);
  if (!built.ok) return;
  const native = await execFileAsync(built.binaryPath, [], { cwd: dir });
  expect(native.stdout).toBe("false string\nfalse object\ntrue object\n");
  expect(native.stderr).toBe("");
});
