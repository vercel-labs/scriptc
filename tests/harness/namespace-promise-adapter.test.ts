/* A function whose result is a `Promise<module namespace>` reaches an untyped
 * slot as a Promise of a checked value. The adapter that maps the promise
 * declares the slots the identity-sharing wrapper needs, and those slots
 * belong to the adapter's own function: the wrapper becomes its body, so a
 * declaration in the caller's function leaves the body reading locals its
 * function never declares. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const outDir = join(
  import.meta.dirname,
  "../../node_modules/.cache/scriptc-tests/namespace-promise-adapter",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

test("a lazy namespace loader adapts inside the adapter's own function", async () => {
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ns-promise-"));
  writeFileSync(
    join(dir, "loader.mjs"),
    ["export async function load(read) {", "  return read();", "}", ""].join("\n"),
  );
  writeFileSync(
    join(dir, "chunk.mjs"),
    [
      'console.log("chunk evaluated");',
      'export const value = "chunk loaded";',
      "export function greet(name) {",
      "  return `hello ${name}`;",
      "}",
      "",
    ].join("\n"),
  );
  const file = join(dir, "main.ts");
  writeFileSync(
    file,
    [
      'import { load } from "./loader.mjs";',
      "async function main(): Promise<void> {",
      '  const pending = load(() => import("./chunk.mjs"));',
      "  const ns = await pending;",
      "  console.log(ns.value);",
      '  console.log(ns.greet("world"));',
      "}",
      "main();",
      "",
    ].join("\n"),
  );
  try {
    const outPath = join(outDir, "program");
    const result = await compile(file, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir });
    const node = await execFileAsync("node", [file], { encoding: "utf8", cwd: dir });
    expect(native.stdout).toBe(node.stdout);
    expect(native.stdout).toContain("hello world");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
