/* A process stream is a typed handle, and a member it does not declare reads
 * through the dynamic class-dispatch helper, whose parameter is a checked
 * value. The handle's fd scalar boxes to the stream object Node answers the
 * read from, on the named path as well as the computed one: `typeof
 * process.stdin.setRawMode` is "undefined" off a TTY, and the named read must
 * not reach the helper with the typed handle. */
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
  "../../node_modules/.cache/scriptc-tests/process-stream-member-probe",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

test("a named read of a stream member the handle lacks boxes the receiver", async () => {
  const source = [
    "console.log(typeof process.stdin.setRawMode, Boolean(process.stdin.setRawMode));",
    "console.log(typeof process.stdout.columns, typeof process.stdout.isTTY);",
    'console.log("probe done");',
    "",
  ].join("\n");
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "scriptc-stream-member-"));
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
    expect(native.stdout).toContain("probe done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
