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
import type { IrModule } from "../src/ir/ir.js";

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
  hasInstanceCalls: number;
} {
  const out = {
    instanceOf: [] as string[],
    dynIsClass: 0,
    dynIsClassValue: 0,
    classEnvironmentReads: 0,
    hasInstanceCalls: 0,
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
    if (node["kind"] === "libCall" && node["fn"] === "bytes.instanceOf") out.hasInstanceCalls += 1;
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

test("the right operand is evaluated before the class test", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {}
  return { rec: new Rec(), Rec };
}
const a = make();
function classValue() {
  return a.Rec;
}
const plain: number[] = [];
console.log(plain instanceof classValue());
`);
  // The class value lowers into a local declared ahead of the test, so its
  // side effects and exceptions happen even when the instance is not of the
  // class.
  const text = JSON.stringify(module.functions);
  expect(text).toContain('"localId":"%instanceofClass');
  const order = module.functions.flatMap((fn) => {
    const ids: string[] = [];
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      const node = value as Record<string, unknown>;
      if (node["kind"] === "varDecl" && typeof node["localId"] === "string")
        ids.push(node["localId"]);
      for (const child of Object.values(node)) walk(child);
    };
    walk(fn.body);
    return ids;
  });
  const valueIndex = order.findIndex((id) => id.startsWith("%instanceofValue"));
  const classIndex = order.findIndex((id) => id.startsWith("%instanceofClass"));
  expect(valueIndex).toBeGreaterThanOrEqual(0);
  expect(classIndex).toBeGreaterThan(valueIndex);
});

test("a constructor stored in a binding compares the carried class value", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {}
  return { rec: new Rec(), Rec };
}
const K = make().Rec;
const value: any = make().rec;
console.log(value instanceof K);
`);
  const seen = facts(module);
  expect(seen.dynIsClassValue).toBeGreaterThan(0);
});

test("reading .constructor on a factory-returned instance reads the carried class value", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {
    tag = "r";
  }
  return new Rec();
}
const rec = make();
console.log(rec.constructor.name);
`);
  const seen = facts(module);
  expect(seen.classEnvironmentReads).toBeGreaterThan(0);
});

test("a static Symbol.hasInstance hook answers before the class test", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {
    static [Symbol.hasInstance](value: unknown) {
      return false;
    }
  }
  return { rec: new Rec(), Rec };
}
const a = make();
console.log(a.rec instanceof a.Rec, (a.rec as any) instanceof a.Rec);
`);
  const seen = facts(module);
  // Node asks the constructor's hook first; the test goes through the
  // checked-dynamic instance test that calls it.
  expect(seen.hasInstanceCalls).toBeGreaterThan(0);
});

test("a plain array typed as the subclass answers Array for its constructor", async () => {
  const module = await lower(`
function make() {
  class Rec extends Array<number> {
    tag = "r";
  }
  const parsed = JSON.parse("[1,2,3]") as Rec;
  const real = new Rec();
  return { parsed, real };
}
const a = make();
console.log(a.parsed.constructor === a.real.constructor);
`);
  const text = JSON.stringify(module.functions);
  // The subclass layout read is guarded by the runtime class test, and a
  // plain array answers the global Array constructor.
  expect(text).toContain("dyn.arrayConstructor");
  expect(text).toContain('"kind":"ternary"');
});

test("a module-level class test evaluates the right operand", async () => {
  const module = await lower(`
class Mod extends Array<number> {}
function pick() {
  return Mod;
}
const plain: number[] = [];
console.log(plain instanceof pick());
`);
  // The class value lowers into a local ahead of the test, so its side
  // effects happen for a module-level class too.
  expect(JSON.stringify(module.functions)).toContain('"localId":"%instanceofClass');
});
