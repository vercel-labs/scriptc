import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function emitLlvm(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-map-iterator-first-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const source = `
const m = new Map<string, number>();
m.set("a", 1);
m.set("b", 2);
const k = m.keys().next().value;
console.log(k);
`;

test("the first-key fold starts at the map's live head, not at index 0", async () => {
  const llvm = await emitLlvm(source);
  // The runtime keeps the end of the deleted prefix in the map header;
  // scr_map_iter_start answers the first live index without walking the
  // tombstones again. A FIFO drain reads the first key after every delete,
  // so starting from 0 is quadratic in the number of deletes.
  expect(llvm).toMatch(/call double @scr_map_iter_start\(ptr /);
  // The per-read scan must not begin at a literal zero.
  const fold = /^define internal double @sc_bf_[^(]*\([^]*?^}/m.exec(llvm)?.[0] ?? "";
  if (fold !== "") expect(fold).not.toMatch(/store double 0x0+, ptr %sc_l__x25_mapIterIx/);
});
