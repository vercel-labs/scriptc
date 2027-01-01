/* The escape census descends into an intersection's arms. Before the visited
 * guards ran ahead of that descent, N fields sharing one M-arm intersection
 * expanded it N times and the candidate list kept the duplicates; the walk is
 * now a graph traversal with one visit per type and mode. This test builds the
 * shape that multiplied: one wide intersection used by many fields, and checks
 * the module still compiles in one pass rather than N. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const FIELDS = 200;

function program(): string {
  const arms = Array.from({ length: 8 }, (_, i) => `  readonly a${i}: string;`).join("\n");
  const fields = Array.from(
    { length: FIELDS },
    (_, i) => `  readonly f${i}: Wide & { readonly tag${i}: number };`,
  ).join("\n");
  return `
interface Wide {
${arms}
}
interface Options {
${fields}
}
class Service {
  check(): string {
    return "original";
  }
}
function take(_options: Options): void {}
const wide: Wide = { a0: "", a1: "", a2: "", a3: "", a4: "", a5: "", a6: "", a7: "" };
take({ ...wide } as unknown as Options);
console.log(new Service().check());
`;
}

test("many fields sharing one wide intersection stay linear", { timeout: 240_000 }, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-wildcard-wide-")));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(entry, program());
  const outPath = join(dir, "main.ir.json");
  const started = Date.now();
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  const elapsed = Date.now() - started;
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const mod = deserializeModule(await readFile(outPath, "utf8"));
  expect(mod.functions.length).toBeGreaterThan(0);
  // One descent per type, not one per field: the cap keeps a regression to
  // the per-field expansion from passing quietly on a fast machine.
  expect(elapsed).toBeLessThan(120_000);
});
