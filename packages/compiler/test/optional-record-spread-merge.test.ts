// A record that may be absent, spread into an index-signature record: the
// nullish source spreads nothing at all. Its fields cannot be given empty
// values (they are required), so the merge helper takes the `Row | undefined`
// union and copies the record's keys only when the value holds it
// (lowerIndexMergeHelper). The absent-source lowering used to build an empty
// record LITERAL of the record's shape, which the validator rejects: a
// recordLit must initialize every field of its shape.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

type Node = { kind?: unknown; [key: string]: unknown };

/** Every IR node of `kind` under `root`. */
function nodesOf(root: unknown, kind: string, found: Node[] = []): Node[] {
  if (Array.isArray(root)) for (const item of root) nodesOf(item, kind, found);
  else if (root !== null && typeof root === "object") {
    const node = root as Node;
    if (node.kind === kind) found.push(node);
    for (const value of Object.values(node)) nodesOf(value, kind, found);
  }
  return found;
}

async function compileToIr(source: string): Promise<{ module: unknown; ir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-optional-record-spread-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const ir = await readFile(outPath, "utf8");
    return { module: deserializeModule(ir), ir };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const SOURCE = `type Row = { id: number; label: string };
type Entry = { [key: string]: string | number };
const rows: Row[] = [{ id: 1, label: "one" }];
function merge(row: Row | undefined): Entry {
  return { ...row, tag: "t" };
}
console.log(JSON.stringify(merge(rows.find((r) => r.id === 9))));
console.log(JSON.stringify(merge(rows.find((r) => r.id === 1))));
`;

test("a maybe-absent record spreads into an index-signature record", async () => {
  const { module } = await compileToIr(SOURCE);
  expect(validateModule(module as never)).toEqual([]);
  // Every record literal initializes every field of its shape.
  const shapes = new Map(
    ((module as { records: { id: string; fields: unknown[] }[] }).records ?? []).map((record) => [
      record.id,
      record,
    ]),
  );
  for (const literal of nodesOf(module, "recordLit")) {
    const type = literal.type as { shapeId?: string };
    const shape = type.shapeId === undefined ? undefined : shapes.get(type.shapeId);
    if (shape === undefined) continue;
    const fields = literal.fields as { name: string; overflow?: true }[];
    expect(fields.filter((field) => field.overflow !== true).length).toBe(shape.fields.length);
  }
});

test("the merge helper takes the union, not an empty record of the shape", async () => {
  const { ir } = await compileToIr(SOURCE);
  expect(ir).toContain("%rec.merge");
  // The helper's source parameter carries the record arm and the undefined
  // arm; nothing builds an empty Row.
  const module = JSON.parse(ir) as { functions: { name: string; params: { type: Node }[] }[] };
  const helper = module.functions.find((fn) => fn.name.startsWith("%rec.merge"));
  expect(helper).toBeDefined();
  expect(helper!.params.some((param) => param.type["kind"] === "union")).toBe(true);
});
