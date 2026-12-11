/* `instanceof` against a class declared `extends Array` inside a function.
 * Every evaluation of the class creates its own class, so the declaration's
 * class descriptor alone cannot tell two evaluations apart: the test also
 * compares the class value the instance carries (`%classEnvironment`) with
 * the class value of the test's evaluation. A module-level class keeps the
 * declaration test. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrExpr, IrModule } from "../src/ir/ir.js";

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-array-instanceof-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    return module;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The expression kinds and library calls a module's functions use. */
function facts(module: IrModule): {
  instanceOf: string[];
  dynIsClass: number;
  dynIsClassValue: number;
  classEnvironmentReads: number;
} {
  const out = {
    instanceOf: [] as string[],
    dynIsClass: 0,
    dynIsClassValue: 0,
    classEnvironmentReads: 0,
  };
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    const node = value as Record<string, unknown>;
    if (node["kind"] === "instanceOf" && typeof node["className"] === "string")
      out.instanceOf.push(node["className"]);
    if (node["kind"] === "libCall" && node["fn"] === "array.dynIsClass") out.dynIsClass += 1;
    if (node["kind"] === "libCall" && node["fn"] === "array.dynIsClassValue")
      out.dynIsClassValue += 1;
    if (node["kind"] === "fieldGet" && String(node["field"]).startsWith("%classEnvironment:"))
      out.classEnvironmentReads += 1;
    for (const child of Object.values(node)) walk(child);
  };
  for (const fn of module.functions) walk(fn.body);
  return out;
}

const LOCAL = `
function make() {
  class Rec extends Array<number> {
    tag = "r";
  }
  const rec = new Rec();
  return {
    rec,
    Rec,
    is: (value: Rec) => value instanceof Rec,
    any: (value: any) => value instanceof Rec,
  };
}
const a = make();
console.log(a.is(a.rec), a.any(a.rec));
`;

test("a function-local Array subclass's instanceof compares the carried class value", async () => {
  const module = await lower(LOCAL);
  const seen = facts(module);
  // The array arm: the declaration test and the class value the instance
  // carries.
  expect(seen.instanceOf.length).toBeGreaterThan(0);
  expect(seen.classEnvironmentReads).toBeGreaterThan(0);
  // The checked-dynamic arm: the class value of the test's evaluation, not
  // the class name alone.
  expect(seen.dynIsClassValue).toBeGreaterThan(0);
  expect(seen.dynIsClass).toBe(0);
});

test("a class value held in a property compares the same class value", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {
    tag = "r";
  }
  return { rec: new Rec(), Rec };
}
const a = make();
const b = make();
console.log(a.rec instanceof a.Rec, a.rec instanceof b.Rec);
`);
  const seen = facts(module);
  expect(seen.instanceOf.length).toBeGreaterThan(0);
  expect(seen.classEnvironmentReads).toBeGreaterThan(0);
});

test("a module-level Array subclass keeps the declaration test", async () => {
  const module = await lower(`
class Numbers extends Array<number> {
  tag = "n";
}
const numbers = new Numbers();
const any: any = numbers;
console.log(numbers instanceof Numbers, any instanceof Numbers);
`);
  const seen = facts(module);
  expect(seen.instanceOf.length).toBeGreaterThan(0);
  // No per-evaluation class value exists to compare.
  expect(seen.classEnvironmentReads).toBe(0);
  expect(seen.dynIsClassValue).toBe(0);
  expect(seen.dynIsClass).toBeGreaterThan(0);
});
