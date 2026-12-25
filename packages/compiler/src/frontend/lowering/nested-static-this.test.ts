/* A static method reads `this` from its call, as Node's does, whether the
 * class sits at module scope or inside a method: an inherited static method
 * answers for the subclass it was called on (`Sub.policy()` reads Sub's own
 * override), and a class made in a factory never captures the factory
 * instance, whose `this` belongs to the enclosing method. This pins the
 * receiver read in the lowered body. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrFunction, IrModule } from "../../ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const MAIN = `class Factory {
  tag = "factory";

  make() {
    class Policy {
      static tag = "policy";

      static describe(): string {
        return this.tag;
      }
    }
    return Policy;
  }
}

const P = new Factory().make();
console.log(P.describe());
`;

/** Whether the body reads `this` from the call, as a method's receiver. */
function readsCallThis(value: unknown): boolean {
  return JSON.stringify(value).includes('"fn":"dyn.this"');
}

/** The class values a body names, by lowercase className. */
function classNamesIn(value: unknown): string[] {
  return [...new Set(JSON.stringify(value).matchAll(/"className":"([^"]+)"/g))].map(
    (match) => match[1]!,
  );
}

test("a static method of a class made inside a method reads its call's receiver", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-nested-static-this-")));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(entry, MAIN);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  const mod: IrModule = deserializeModule(await readFile(outPath, "utf8"));
  const describe = mod.functions.find((fn: IrFunction) => fn.name.includes("_describe"));
  expect(describe).toBeDefined();
  // The receiver is the class the method was called on, so a subclass that
  // overrides `tag` is what the body reads; a captured class value or the
  // enclosing factory's `this` would answer for the wrong class.
  expect(readsCallThis(describe!.body)).toBe(true);
  expect(classNamesIn(describe!.body)).not.toContain("Factory");
});
