/* Two facts the corpus cannot see in a program's output: whether a
 * call-only alias made the compiler lower an erased instance it never
 * needs, and which JavaScript name a compiled instance answers. The corpus
 * pins the behavior both ways (`tests/corpus/local-generic-arrow-value.ts`);
 * these pin the lowering itself.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { IrModule } from "../../ir/ir.js";
import { compile } from "../../index.js";

/** The IR module of `source`, as the frontend lowered it. */
async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-generic-fns-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: output,
      outputKind: "ir",
      tier: "static-only",
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    }
    return JSON.parse(await readFile(output, "utf8")) as IrModule;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The module's function names. */
function names(module: IrModule): string[] {
  return module.functions.map((fn) => fn.name);
}

test("a call-only alias keeps the binding call-only: no erased instance, no stored value", async () => {
  const module = await lower(`
function frame(): number {
  const id = <T>(x: T): T => x;
  const alias = id;
  return alias(2);
}
console.log(frame());
`);
  // One instance, the call's: the alias registers the target, and its own
  // declaration name is no read of it (bindingReadAsValue's isDeclaredName).
  // Counting that name as an escape would store a value the program never
  // asks for: an erased instance plus its lifted forwarder.
  expect(names(module).filter((name) => name.startsWith("id%l"))).toHaveLength(1);
  expect(names(module).filter((name) => name.includes("%named%value"))).toEqual([]);
});

test("a value read still stores one function object for the frame", async () => {
  const module = await lower(`
function make(): { id: <T>(x: T) => T } {
  const id = <T>(x: T): T => x;
  return { id };
}
console.log(make().id(1));
`);
  // The read in the object literal IS a value use, so the declaration keeps
  // its store: the erased instance and the forwarder the read answers.
  expect(names(module).filter((name) => name.includes("%named%value"))).toHaveLength(1);
});

test("a named function expression keeps its own name, not the binding's", async () => {
  const module = await lower(`
function frame(): (x: number) => number {
  let n = 0;
  const original = function inner<T>(x: T): T {
    n = n + 1;
    return x;
  };
  return original;
}
console.log(frame()(1));
`);
  // Writing the captured `n` puts the value in the environment form, whose
  // value is a closure over the instance itself: `.name` comes from that
  // function's displayName (LlEmitter.closureNames), and Node answers
  // 'inner' for `const original = function inner() {}`. The frame keeps the
  // binding's name in sourceName.
  const [instance] = module.functions.filter((fn) => fn.name.startsWith("original%l"));
  expect(instance).toBeDefined();
  expect(instance!.sourceName).toBe("original");
  expect(instance!.displayName).toBe("inner");
});
