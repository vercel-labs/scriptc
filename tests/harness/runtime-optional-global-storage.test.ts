/* A module binding inferred from a read the checker types without absence can
 * still hold undefined at run time: a `var` another function reads before the
 * declaration leaves the global's storage optional, and the copy carries that
 * read. The binding keeps the value, as Node does, so its storage is the
 * checked-dynamic slot a lexical binding's TDZ guard can hold: the union the
 * read lowers to is not a TDZ slot (the validator refuses it). */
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
  "../../node_modules/.cache/scriptc-tests/runtime-optional-global",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

test("a lexical copy of an optional var global keeps the read's absence", async () => {
  const source = [
    "var encoder = new TextEncoder();",
    "function peek(): void {",
    '  console.log("peek", encoder === undefined);',
    "}",
    "peek();",
    "const saved = encoder;",
    "encoder = new TextEncoder();",
    'console.log("saved", saved === encoder, saved.encode("ok").length);',
    "",
  ].join("\n");
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "scriptc-runtime-optional-"));
  const file = join(dir, "main.ts");
  writeFileSync(file, source);
  try {
    const outPath = join(outDir, "program");
    const result = await compile(file, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
    const node = await execFileAsync("node", [file], { encoding: "utf8" });
    expect(native.stdout).toBe(node.stdout);
    expect(native.stdout).toContain("saved false 2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
