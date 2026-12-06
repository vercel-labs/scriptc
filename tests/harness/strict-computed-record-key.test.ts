/* A computed write into a typed record whose key is an array element read:
 * the read carries the element's undefined arm in storage (a hole, or a
 * missing index), though the checker types the key string. The record key
 * conversion used the dynamic tier's ToPropertyKey (dyn.toStringCoerce) for
 * that union, making the whole function SC6107 under --strict even though
 * every key arm has a static spelling. The compiled program must print what
 * Node prints, including a hole's "undefined" key. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const directory = mkdtempSync(join(tmpdir(), "scriptc-record-key-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const source = `
type AgentValue = string | number | boolean | readonly string[];
function redact(state: Record<string, AgentValue>, keys: string[]): Record<string, AgentValue> {
  const out: Record<string, AgentValue> = {};
  for (const name of keys) {
    out[name] = "[redacted]";
  }
  return out;
}
const good = ["a", "b"];
console.log(redact({ a: "1", b: 2 }, good));
const sparse: string[] = [];
sparse.length = 1;
console.log(redact({}, sparse));
`;

test("a computed record key with an optional string stays static under --strict", async () => {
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
});
