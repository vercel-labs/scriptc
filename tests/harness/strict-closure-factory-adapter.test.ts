/* A factory that returns its inner closures in an object literal stores
 * them at the object's declared signatures. The lowered closure's return can
 * carry a wider union than the slot (an array element read carries
 * undefined), so a signature adapter re-tags the result. When the closure
 * never reads `this`, calling it needs no dynamic receiver; the adapter must
 * stay static under --strict (SC6107 named %fn.adapt...impl at the return
 * before). The compiled program must print what Node prints. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const directory = mkdtempSync(join(tmpdir(), "scriptc-closure-factory-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const source = `
function createTypeahead(options: { timeout?: number } = {}) {
  const timeout = options.timeout ?? 500;
  let query = "";
  function find(values: readonly string[], labelOf: (value: string) => string, current: string, key: string): string | null {
    if (key.length === 0) return null;
    query = key;
    const at = values.indexOf(current);
    for (let step = 0; step < values.length; step++) {
      const value = values[(Math.max(0, at) + step) % values.length];
      if (labelOf(value).startsWith(query)) return value;
    }
    return null;
  }
  function reset(): void {
    query = "";
  }
  return { find, reset, timeout };
}
const typeahead = createTypeahead();
const found = typeahead.find(["a", "b"], (value) => value, "", "a");
typeahead.reset();
console.log(found, typeahead.timeout);

function createArrows(base: number) {
  const add = (n: number): number => base + n;
  const zero = (): number => base;
  return { add, zero };
}
const arrows = createArrows(10);
console.log(arrows.add(5), arrows.zero());
`;

test("a closure factory's adapters stay static when the closures ignore this", async () => {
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
