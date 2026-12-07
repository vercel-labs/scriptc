import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import { everyStmtList } from "../../ir/traverse.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function lowerProgram(source: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-receiver-")));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  await writeFile(entry, source);
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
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

/** Whether a signature adapter passes a dynamic receiver to the function value it calls. */
function adapterReadsReceiver(mod: IrModule): boolean {
  return mod.functions
    .filter((fn) => /%fn\.(?:adapt|variadic|exact)\./.test(fn.name))
    .some((fn) => expressions(fn).some((e) => e.kind === "libCall" && e.fn === "dyn.this"));
}

describe("receiver-free signature adapters", () => {
  test("a parameter default that reads `this` keeps the receiver in the adapter", async () => {
    const mod = await lowerProgram(`
const defaults = { factor: 3 };
function withDefault(this: { factor: number }, value: number = this.factor): number {
  return value;
}
console.log([1, 2].map(withDefault).join(","));
`);
    expect(adapterReadsReceiver(mod)).toBe(true);
  });

  test("a `this` read in a nested method's computed name keeps the enclosing receiver", async () => {
    const mod = await lowerProgram(`
function outer(this: { key: string }, value: number = Object.keys({ [this.key](): number { return 0; } }).length): number {
  return value;
}
console.log([1, 2].map(outer).join(","));
`);
    expect(adapterReadsReceiver(mod)).toBe(true);
  });

  test("a mutable binding reassigned to a receiver-reading function keeps the receiver", async () => {
    const mod = await lowerProgram(`
const base = 2;
let fold = (a: number, b: number): number => a + b + base;
fold = function (this: { factor: number }, a: number, b: number): number {
  return a + b + this.factor;
};
console.log([1, 2].reduce(fold, 0));
`);
    expect(adapterReadsReceiver(mod)).toBe(true);
  });

  test("a receiver-free capturing closure keeps a static adapter", async () => {
    const mod = await lowerProgram(`
const base = 2;
const fold = (a: number, b: number): number => a + b + base;
console.log([1, 2, 3].reduce(fold, 0));
`);
    expect(adapterReadsReceiver(mod)).toBe(false);
  });
});
