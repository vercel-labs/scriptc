/* A class declared inside a method lowers its static methods inside that
 * method, so a static method's `this` must be its own class value: it used to
 * capture the enclosing method's receiver, and a policy class made in a
 * factory then answered for the factory instance. This pins the receiver's
 * type in the lowered body. */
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

function classNamesIn(value: unknown): string[] {
  return [...new Set(JSON.stringify(value).matchAll(/"className":"([^"]+)"/g))].map(
    (match) => match[1]!,
  );
}

test("a static method of a class made inside a method reads its own class", async () => {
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
  // `this` is the class the method is defined on, never the factory instance
  // whose method declared the class.
  expect(classNamesIn(describe!.body)).not.toContain("Factory");
  expect(classNamesIn(describe!.body).some((name) => name.includes("Policy"))).toBe(true);
});
