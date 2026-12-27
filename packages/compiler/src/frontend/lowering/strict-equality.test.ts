/* Strict equality and Object.is across distinct unions with Date arms
 * compare the (Date, Date) arm pair by reference identity. The lifted
 * equality helper must hold a `===` over the two date payloads instead of
 * refusing the comparison. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-strict-equality-"));
  try {
    const entry = join(dir, "main.ts"),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function expressions(fn: IrFunction): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList(fn.body, {
    stmt: () => true,
    expr: (e) => {
      found.push(e);
      return true;
    },
  });
  return found;
}

/** The operand kind pairs of every `===` in the module, as `left/right`. */
function identityComparisons(mod: IrModule): string[] {
  const pairs: string[] = [];
  for (const e of mod.functions.flatMap(expressions))
    if (e.kind === "bin" && e.op === "===") pairs.push(`${e.left.type.kind}/${e.right.type.kind}`);
  return pairs;
}

test("Date arms in distinct unions compare by reference identity", async () => {
  const mod = await lower(`
const d1 = new Date(1000);
const d2 = new Date(1000);
const a: Date | string = Math.random() >= 0 ? d1 : "x";
const b: Date | number = Math.random() >= 0 ? d1 : 0;
const c: Date | number = Math.random() >= 0 ? d2 : 0;
console.log(a === b, a !== b, a === c, Object.is(a, b), Object.is(a, c));
`);
  expect(identityComparisons(mod)).toContain("date/date");
});

test("Date arms compare beside related class arms", async () => {
  const mod = await lower(`
class Base {
  n = 1;
}
class Child extends Base {
  m = 2;
}
const d = new Date(5);
const x: Base | Child | Date = Math.random() >= 0 ? new Child() : d;
const y: Child | Date = Math.random() >= 0 ? new Child() : d;
console.log(x === y, x !== y, Object.is(x, y));
`);
  const pairs = identityComparisons(mod);
  expect(pairs).toContain("date/date");
  expect(pairs).toContain("object/object");
});
