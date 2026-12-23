/* A function answers the undefined an early cyclic binding still holds when
 * its return reads that binding through an immediately-invoked closure: the
 * closure has no symbol, so the call graph cannot carry the fact to the
 * function above it, and the declared return type has to widen through the
 * enclosing function or the return throws on the way out. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrFunction, IrType } from "../src/ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** Two modules in a cycle whose reader `b.ts` answers through `body`. */
async function compiledReader(body: string): Promise<IrFunction> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-cycle-return-")));
  dirs.push(dir);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "a.ts"),
    `import { touch } from "./b.ts";\n\nexport var a: number = touch() as number;\n\nexport function readA(): number {\n  return a;\n}\n`,
  );
  await writeFile(
    join(dir, "b.ts"),
    `import { a, readA } from "./a.ts";\n\nexport function touch(): number {\n  ${body}\n}\n`,
  );
  await writeFile(join(dir, "main.ts"), `import { a } from "./a.ts";\nconsole.log(a);\n`);
  const result = await compile(join(dir, "main.ts"), {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
  const touch = mod.functions.find((fn) => /(^|[%.])touch$/.test(fn.name));
  if (touch === undefined) throw new Error("no touch() in the module");
  return touch;
}

const admitsUndefined = (type: IrType): boolean =>
  type.kind === "union" || type.kind === "undefinedT" || type.kind === "dyn";

test("a return through an immediately-invoked closure widens the enclosing answer", async () => {
  const touch = await compiledReader("return (() => a)() as number;");
  expect(admitsUndefined(touch.returnType)).toBe(true);
});

test("a return that reads the early binding directly still widens", async () => {
  const touch = await compiledReader("return readA();");
  expect(admitsUndefined(touch.returnType)).toBe(true);
});
