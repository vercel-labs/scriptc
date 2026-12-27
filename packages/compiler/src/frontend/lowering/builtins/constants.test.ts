/* fs.constants is built from the target's libc macros, so a name this
 * platform lacks reads as undefined while the declarations type every
 * member as a number. The read keeps its dynamic origin and the absent
 * arm, so `typeof` and `??` answer at run time instead of a checked
 * conversion throwing before the guard runs (O_SYMLINK is Darwin's,
 * O_NOFOLLOW and O_NONBLOCK are missing on Windows). */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { IrModule } from "../../../ir/ir.js";
import { compile, deserializeModule } from "../../../index.js";

async function compileIr(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-fs-constants-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every record in the module with the given `kind`, in source order. */
function records(module: IrModule, kind: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record["kind"] === kind) found.push(record);
    for (const value of Object.values(record)) if (value !== record["loc"]) visit(value);
  };
  visit(module);
  return found;
}

function armsOf(module: IrModule, type: unknown): { kind: string }[] {
  const union = type as { kind: string; unionId?: string };
  return (module.unions ?? []).find((each) => each.id === union.unionId)?.arms ?? [];
}

test("typeof an fs.constants member is a run-time test, not a checked read", async () => {
  const module = await compileIr(`
import { constants } from "node:fs";
console.log(typeof constants.O_SYMLINK);
`);
  // Node answers "number" where the platform has the member and
  // "undefined" where it does not, so the answer is the read's kind.
  expect(records(module, "libCall").some((call) => call["fn"] === "js.typeof")).toBe(true);
  expect(records(module, "strLit").some((lit) => lit["value"] === "number")).toBe(false);
  // The narrowing guard traps; the read must not carry one.
  expect(records(module, "unionNarrow")).toEqual([]);
});

test("?? on an fs.constants member sees the platform's absence", async () => {
  const module = await compileIr(`
import { constants } from "node:fs";
const b: number = constants.O_SYMLINK ?? 0;
console.log(b);
`);
  const nullish = records(module, "nullish")[0]!;
  // The left side is the checked read as `number | undefined`, so the
  // default is the answer where the platform lacks the member.
  const left = nullish["left"] as { kind: string; type: unknown };
  expect(left.kind).toBe("dynCheck");
  expect(
    armsOf(module, left.type)
      .map((arm) => arm.kind)
      .sort(),
  ).toEqual(["f64", "undefinedT"]);
  expect(records(module, "unionNarrow")).toEqual([]);
});
