import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

/** `results.data = []` in untyped JS types the write slot `never[]`; the
 * receiver is a checked-dynamic array of rows. The filter must stay on the
 * checked-dynamic tree: adopting the slot's f64 element extracts every
 * survivor as a number ("expected number at $, got array"). */
const SOURCE = `'use strict';
function parseRows() {
  var data = [];
  data.push(['a', '1']);
  data.push(['b', '2']);
  return { data: data, errors: [], meta: {} };
}
var results = { data: [], errors: [], meta: {} };
results = parseRows();
results.data = results.data.filter(function (row) { return row.length > 0; });
console.log(results.data.length, results.data[0][0]);
`;

async function loweredFunctions(source: string): Promise<{ name: string; tier: string }[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dyn-filter-empty-slot-"));
  try {
    const entry = join(dir, "main.js");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod = deserializeModule(await readFile(outPath, "utf8"));
    return mod.functions.map((fn) => ({ name: fn.name, tier: fn.tier }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a dynamic filter assigned to an empty-literal slot does not extract f64 elements", async () => {
  const functions = await loweredFunctions(SOURCE);
  const dynFilterHelpers = functions.filter((fn) => fn.name.startsWith("%dyn.filter"));
  expect(dynFilterHelpers).toEqual([]);
  // A filter that adopted the slot's element would lift a specialized helper.
  // Before the fix this test's program lowered `%dyn.filter.<n>` returning
  // array<f64> and threw on its first kept row.
  for (const fn of functions) expect(fn.name.startsWith("%dyn.filter")).toBe(false);
});
