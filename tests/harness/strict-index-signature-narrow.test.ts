/* A guard on an index-signature member narrows the member at that
 * reference; the next read in the same expression must use the checker's
 * narrowed type. `Array.isArray(sandbox.ports) ? sandbox.ports.filter(...)`
 * lowered the second read as the raw index value and crashed the compiler
 * (SC9001: expected array, got union). The compiled program must print what
 * Node prints, under --strict too. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const directory = mkdtempSync(join(tmpdir(), "scriptc-index-narrow-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const source = `
type J = string | number | boolean | null | J[] | { [key: string]: J };
function arr(m: { [key: string]: J }): number {
  if (Array.isArray(m.ports)) return m.ports.filter((p): p is number => typeof p === "number").length;
  if (Array.isArray(m["extra"])) return m["extra"].length;
  return 0;
}
function typ(m: { [key: string]: string | number }): string {
  if (typeof m.name === "string") return m.name.toUpperCase();
  return "none";
}
type A = { a: number };
type B = { b: string };
function intype(m: { [key: string]: A | B }): number {
  if ("a" in m.value) return m.value.a.toFixed(1).length;
  return m.value.b.length;
}
type D = { kind: "a"; a: number } | { kind: "b"; b: string };
function disc(m: { [key: string]: D }): string {
  if (m.item.kind === "a") return m.item.a.toFixed(1);
  return m.item.b.toUpperCase();
}
function inst(m: { [key: string]: Date | string }): number {
  if (m.stamp instanceof Date) return m.stamp.getTime();
  return m.stamp.length;
}
console.log(arr({ ports: ["a", 1, "b"], extra: ["x", "y"] }));
console.log(typ({ name: "ok" }));
console.log(intype({ value: { a: 12.5 } }), intype({ value: { b: "hi" } }));
console.log(disc({ item: { kind: "a", a: 3 } }), disc({ item: { kind: "b", b: "yo" } }));
console.log(inst({ stamp: new Date(0) }), inst({ stamp: "abcd" }));
`;

test("index-signature members narrowed by a guard lower as the narrowed type", async () => {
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
