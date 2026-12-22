import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function emit(source: string): Promise<string> {
  const outDir = await mkdtemp(join(tmpdir(), "scriptc-class-inspect-keys-"));
  try {
    const entry = join(outDir, "main.ts"),
      outPath = join(outDir, "program.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { entry, outDir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    return readFile(outPath, "utf8");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

const setKeyLines = (llvm: string): string[] =>
  llvm.split("\n").filter((line) => line.includes("@scr_dyn_typed_class_set_key"));

test("a program that registers no custom inspect hook writes no class type keys", async () => {
  const plain = await emit(`
class Box {
  value = 1;
  getValue(): number { return this.value; }
}
function hasMember(input: unknown): boolean {
  return typeof input === "object" && input !== null && "getValue" in input;
}
console.log(hasMember(new Box()));
`);
  expect(plain.match(/_cops/g)?.length ?? 0, "class ops table").toBeGreaterThan(0);
  expect(setKeyLines(plain)).toEqual([]);
});

test("a class with a custom inspect hook has its type key written", async () => {
  const custom = await emit(`
import { inspect } from "node:util";
class Tagged {
  value = 1;
  [inspect.custom](): string {
    return "Tagged";
  }
}
function render(value: unknown): string { return inspect(value); }
console.log(render(new Tagged()));
`);
  expect(setKeyLines(custom)).toEqual([
    "declare void @scr_dyn_typed_class_set_key(ptr, ptr)",
    expect.stringContaining("call void @scr_dyn_typed_class_set_key(ptr @"),
  ]);
});
