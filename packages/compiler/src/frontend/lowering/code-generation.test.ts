import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

async function lower(source: string, name = "main.js"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-code-generation-"));
  try {
    const entry = join(dir, name),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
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

function everyExpression(mod: IrModule): IrExpr[] {
  return mod.functions.flatMap(expressions);
}

function globalReads(mod: IrModule): IrExpr[] {
  return everyExpression(mod).filter((e) => e.kind === "libCall" && e.fn === "global.native");
}

function refusals(mod: IrModule): IrExpr[] {
  return everyExpression(mod).filter((e) => e.kind === "libCall" && e.fn === "error.nodeThrow");
}

function dynamicCalls(mod: IrModule): IrExpr[] {
  return everyExpression(mod).filter((e) => e.kind === "dynCall");
}

test("the immediate probe call answers the global object", async () => {
  const mod = await lower('const globalObject = Function("return this")();');
  expect(globalReads(mod)).toHaveLength(1);
  expect(refusals(mod)).toHaveLength(0);
  // The answer is a value, not a synthesized function: nothing is lifted.
  expect(mod.functions.some((fn) => fn.name.startsWith("%dyn.ReturnThis"))).toBe(false);
});

test("the constructed probe and the body's whitespace answer the same value", async () => {
  const mod = await lower(`
    const direct = Function("return this")();
    const spaced = Function("  return this;  ")();
    const constructed = new Function("return this")();
    const parenthesized = (Function("return this"))();
    console.log(direct === spaced, constructed === direct, parenthesized === direct);
  `);
  expect(globalReads(mod)).toHaveLength(4);
  expect(refusals(mod)).toHaveLength(0);
});

test("the probe call keeps its arguments' effects and their order", async () => {
  const mod = await lower(`
    const log = [];
    const answer = Function("return this")(log.push("first"), log.push("second"));
    console.log(typeof answer, log.join(","));
  `);
  expect(globalReads(mod)).toHaveLength(1);
  expect(refusals(mod)).toHaveLength(0);
  // The sequence holds the arguments in source order, then the global read.
  const text = JSON.stringify(mod);
  expect(text.indexOf("first")).toBeGreaterThan(-1);
  expect(text.indexOf("second")).toBeGreaterThan(text.indexOf("first"));
  expect(text.indexOf("global.native")).toBeGreaterThan(text.indexOf("second"));
});

test("a computed callee keeps Node's refusal", async () => {
  const mod = await lower(
    'const answer = (typeof process === "object" ? Function : Object)("return this")();',
  );
  // The conditional names the constructor only at run time, so the call is a
  // run-time call of whatever the program computed, not a probe answer.
  expect(globalReads(mod)).toHaveLength(0);
  expect(dynamicCalls(mod).length).toBeGreaterThan(0);
});

test("a probe whose result escapes keeps Node's EvalError", async () => {
  for (const source of [
    'const f = Function("return this"); f();',
    'const f = Function("return this"); const o = { f }; o.f();',
    'function pass(value) { return value; } pass(Function("return this"))();',
    'Function("return this").call({});',
    'new Function("return this");',
    'const body = "return this"; Function(body)();',
    'Function("return 1")();',
    'new Function("return this; return 1")();',
    'Function("var x = 1; return x")();',
  ]) {
    const mod = await lower(source);
    expect(globalReads(mod), source).toHaveLength(0);
    expect(refusals(mod).length, source).toBeGreaterThan(0);
  }
});
