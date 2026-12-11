/* A regex capture that did not participate reads as undefined at runtime,
 * though the checker types the group string. An unannotated `let` storing
 * one must widen to `string | undefined`; under --strict a `string` slot
 * threw "undefined is not representable in the target union" at run time.
 * The compiled program must print what Node prints. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const directory = mkdtempSync(join(tmpdir(), "scriptc-strict-capture-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const source = `
const m = /a(b)?/.exec("a");
let g;
g = m![1] || m![2];
console.log(g === undefined ? "undefined" : g);

const hit = /a(b)/.exec("ab");
let h;
h = hit![1] || hit![2];
console.log(h === undefined ? "undefined" : h);
`;

test("an untyped let holds an unmatched regex capture under --strict", async () => {
  const entry = join(directory, "main.ts");
  const binary = join(directory, "app");
  writeFileSync(entry, source);
  const node = await execFileAsync(process.execPath, [entry], { encoding: "utf8" });
  const built = await execFileAsync(
    process.execPath,
    [cli, "build", entry, "--strict", "-o", binary],
    { cwd: directory, encoding: "utf8", maxBuffer: 1 << 24 },
  );
  expect(built.stderr).not.toContain("SC6107");
  const native = await execFileAsync(binary, [], { encoding: "utf8" });
  expect(native.stdout).toBe(node.stdout);
  expect(native.stdout).toBe("undefined\nb\n");
});
