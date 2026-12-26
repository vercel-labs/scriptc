/* A static table's immutability proof watches the declaring class and its
 * descendants. The proof used to find them by enumerating every class the
 * program declares and asking isSubclassOf, so T tables × C classes — and a
 * program with many tables and many unrelated classes was quadratic in
 * unrelated source. The descendants now come from the class tree. This builds
 * that shape (owners first, then the unrelated bulk) and requires it to
 * compile in one pass. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../../index.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const OWNERS = 120;
const UNRELATED = 1200;

test("table proofs do not visit unrelated classes", async () => {
  const owners = Array.from(
    { length: OWNERS },
    (_, i) => `class Table${i} {\n  static readonly Tag = ${String(i)};\n  static Table = { [tag]: ${String(i)} };\n}`,
  ).join("\n");
  const unrelated = Array.from(
    { length: UNRELATED },
    (_, i) => `class Other${i} { value = ${String(i)}; }`,
  ).join("\n");
  const uses = Array.from({ length: OWNERS }, (_, i) => `console.log(Table${i}.Table[tag]);`).join("\n");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-symbol-fields-scale-"));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(entry, `const tag = Symbol.for("scaling.tag");\n${owners}\n${unrelated}\n${uses}\n`);
  const built = await compile(entry, {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  expect(built.ok).toBe(true);
}, 60_000);
