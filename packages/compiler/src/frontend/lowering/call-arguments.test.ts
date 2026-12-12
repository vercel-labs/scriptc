/* A fixed tuple spread has a compile-time argument count, so completion
 * flattens it into the callee's positional slots. The operand's evaluation
 * rides on the FIRST field's IR (a hidden tuple local the later fields read),
 * so a call whose parameters run out before the tuple does must still run it:
 * JavaScript evaluates every argument, then drops the surplus. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function build(files: Record<string, string>): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-call-arguments-")));
  dirs.push(dir);
  const entry = join(dir, "main.mjs");
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

/** Every expression `fn`'s body holds, at any depth. */
function expressionsOf(fn: IrFunction): IrExpr[] {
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

/** The calls `fn`'s body makes to `callee`. */
function callsTo(fn: IrFunction, callee: string): (IrExpr & { kind: "call" })[] {
  return expressionsOf(fn).filter(
    (e): e is IrExpr & { kind: "call" } => e.kind === "call" && e.callee === callee,
  );
}

/** The deferred fences this module carries: a JavaScript source reports an
 * unsupported construct at the statement that runs it, not at build time. */
function fences(mod: IrModule): string[] {
  const found: string[] = [];
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: (s) => {
        if (s.kind === "runtimeFence") found.push(s.message);
        return true;
      },
      expr: () => true,
    });
  return found;
}

/** Calls to `name` anywhere in the module (a surplus operand may sit in the
 * module initializer rather than in a function). */
function moduleCalls(mod: IrModule, callee: string): (IrExpr & { kind: "call" })[] {
  return mod.functions.flatMap((fn) => callsTo(fn, callee));
}

/** The statement kinds one argument's IR holds, in order. */
function statementKinds(arg: IrExpr): { stmt: string; init?: string; expr?: string }[] {
  if (arg.kind !== "seqExpr") return [];
  return arg.stmts.map((s) =>
    s.kind === "varDecl"
      ? { stmt: "varDecl", init: s.init.kind }
      : s.kind === "exprStmt"
        ? { stmt: "exprStmt", expr: s.expr.kind }
        : { stmt: s.kind },
  );
}

const PAIR = `/** @returns {[number, number]} */
function pair(tag) {
  seen.push(tag);
  return [1, 2];
}
const seen = [];
`;

test("a surplus fixed tuple spread into a call still evaluates its operand", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
${PAIR}
console.log(one(7, ...pair("t")));
`,
  });
  // The operand's call survives: it is no longer dropped with the surplus field.
  const pairs = moduleCalls(mod, "pair");
  expect(pairs.length).toBe(1);
  // One native slot: the value 7, staged, then the tuple the surplus spread
  // reads. The call itself receives only the parameter the callee names.
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "one",
  )[0]!;
  expect(call.args.length).toBe(1);
  expect(statementKinds(call.args[0]!)).toEqual([
    { stmt: "varDecl", init: "dynFrom" },
    { stmt: "varDecl", init: "call" },
  ]);
});

test("a surplus fixed tuple spread into `new` still evaluates its operand", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
class Box { constructor(a) { this.a = a; } }
${PAIR}
console.log(new Box(7, ...pair("t")).a);
`,
  });
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const news = mod.functions.flatMap((fn) =>
    expressionsOf(fn).filter((e) => e.kind === "new" || e.kind === "newValue"),
  );
  expect(news.length).toBe(1);
  const args = news[0]!.kind === "new" ? news[0]!.args : [];
  expect(args.length).toBe(1);
  expect(statementKinds(args[0]!)).toEqual([
    { stmt: "varDecl", init: "dynFrom" },
    { stmt: "varDecl", init: "call" },
  ]);
});

test("a surplus tuple spread over a name leaves the parameter alone", async () => {
  // The operand is a plain read of a tuple binding: nothing observable is
  // left to run, so the surplus field drops without staging anything.
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
/** @type {[number, number]} */
const t = [1, 2];
console.log(one(7, ...t));
`,
  });
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "one",
  )[0]!;
  expect(call.args.length).toBe(1);
  expect(call.args[0]!.kind).toBe("dynFrom");
});

test("a tuple spread that fills a parameter still evaluates its operand once", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
function two(a, b) { return a + b; }
${PAIR}
console.log(two(7, ...pair("t")));
`,
  });
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "two",
  )[0]!;
  expect(call.args.length).toBe(2);
});

test("a callee that names no parameter has no slot, so the surplus fences", async () => {
  // A constructor with no parameter at all: the completed `new` carries no
  // argument to run the operand from. The build reports the named fence
  // instead of dropping the operand's effect.
  const mod = await build({
    "main.mjs": `'use strict';
class Empty { constructor() { this.n = 0; } }
${PAIR}
console.log(new Empty(...pair("t")).n);
`,
  });
  expect(fences(mod).join("\n")).toContain("surplus arguments with side effects");
});

test("an effectful surplus source argument still fences by name", async () => {
  // A surplus source argument the completion lowers itself keeps its refusal:
  // the fix is about the values a tuple spread hands over pre-lowered.
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
${PAIR}
console.log(one(7, pair("t")));
`,
  });
  expect(fences(mod).join("\n")).toContain("surplus arguments with side effects");
});
