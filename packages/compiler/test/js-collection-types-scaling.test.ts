import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/* Two chains of collections that read each other in a reverse declaration
 * order, in one JavaScript file. The write chain decides one more map per
 * pass, and the lookup chain rejects one more map per round. Clearing every
 * candidate and running both again for each of those decisions made the
 * inference cubic in the map count: 180 maps per chain took 33 s, against
 * 3.5 s when a decision and a rejection reach only the candidates that read
 * the map that changed. */
const MAPS = 180;

function program(count: number): string {
  const lines: string[] = [];
  // Every map's value comes from the next map, and the last one holds a
  // constant, so a forward pass over the declarations decides one more map.
  for (let i = 0; i < count; i++) lines.push(`const w${i} = new Map();`);
  lines.push(`w${count - 1}.set("k", 1);`);
  for (let i = count - 2; i >= 0; i--) lines.push(`w${i}.set("k", w${i + 1}.get("k") ?? 0);`);
  lines.push(`console.log(w0.get("k") ?? 0);`);
  // Every map's lookup compares with the next map's value, which matches its
  // number key until that map is rejected; a forward validation pass rejects
  // only the seeded last map, and each round rejects the one before it.
  for (let i = 0; i < count; i++) lines.push(`const r${i} = new Map();`);
  for (let i = 0; i < count; i++) lines.push(`r${i}.set(0, 1);`);
  for (let i = 0; i < count - 1; i++) lines.push(`r${i}.has(r${i + 1}.get(0) ?? 0);`);
  lines.push(`r${count - 1}.has("seed");`);
  lines.push(`console.log(r0.size);`);
  return lines.join("\n") + "\n";
}

test("collections that read each other in reverse declaration order compile in bounded time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-scaling-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(entry, program(MAPS));
    const output = join(dir, "main.ir.json");
    const start = performance.now();
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    const elapsed = performance.now() - start;
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const types = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    const map = (key: string, value: string) =>
      JSON.stringify({ kind: "map", key: { kind: key }, value: { kind: value } });
    for (let i = 0; i < MAPS; i++) {
      // A map that reads a decided map keeps the type it proves.
      expect(types.get(`w${i}`), `w${i}`).toBe(map("string", "f64"));
      // The seeded map loses its type, and so does every map that read it.
      expect(types.get(`r${i}`), `r${i}`).toBe(map("dyn", "dyn"));
    }
    expect(elapsed).toBeLessThan(20_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
