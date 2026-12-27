import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function irOf(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-local-array-"));
  await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.ok ? undefined : result.diagnostics)).toBe(true);
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an Array subclass declared inside a function compiles and builds species results", async () => {
  const mod = await irOf(`
function make(): number[] {
  class Numbers extends Array<number> {
    tag = "n";
    constructor(length = 0) {
      super(length);
    }
  }
  const a = new Numbers(0);
  a.push(1, 2, 3);
  const mapped = a.map((x) => x * 2);
  return mapped.length > 0 ? a : [];
}
console.log(make().length);
`);
  const species = mod.functions.find((fn) => fn.name.endsWith(".species"));
  expect(species, "the local class has no species thunk").toBeDefined();
  // The receiver, the length and the with-length flag.
  expect(species!.params.length).toBe(3);
  // A function-local class is constructed from the class value stored on the
  // receiver, not by name.
  expect(JSON.stringify(species!.body)).toContain('"newValue"');
  expect(JSON.stringify(species!.body)).toContain("%classEnvironment:");
});
